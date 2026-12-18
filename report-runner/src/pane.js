// The Run report pane: pick a report, pick what to run it on, fill in its
// parameters, and show the result. No XSLT and no legacy viewer UI.

import { Visibility, reportListFetch, uniqueReports, prefilterTables, recordPrefilter, viewPrefilter, normalizeId } from "./lib/fetchxml.js";
import { Formats, viewerPath, readLaunchForm, launchBody, readReportViewer, postBackBody, exportUrl, looksLikeFormat, downloadName, serverMessage, pageSummary } from "./lib/viewer.js";
import { hostXrm, clientUrl, apiGet, fetchRows, tableInfo, userLanguage, getPage, postForm, getFile } from "./lib/dataverse.js";
import { readLaunch } from "./lib/context.js";

const PANE_RESOURCE = "afg_/reportrunner/pane.html";

const $ = (id) => document.getElementById(id);
const ui = {
  app: $("app"),
  context: $("context-line"),
  expand: $("expand"),
  setup: $("setup"),
  report: $("report"),
  description: $("report-description"),
  scopeNote: $("scope-note"),
  scopeRecordsLabel: $("scope-records-label"),
  format: $("format"),
  run: $("run"),
  parameters: $("parameters"),
  parameterList: $("parameter-list"),
  view: $("view"),
  back: $("back"),
  status: $("status"),
  output: $("output"),
  frame: $("viewer"),
  openTab: $("open-tab"),
  download: $("download"),
  again: $("again"),
};

const state = {
  launch: readLaunch(window.location.search, safeSessionStorage()),
  table: null, // tableInfo()
  reports: [],
  report: null, // { reportid, name, description, defaultfilter, tables }
  viewer: null, // readReportViewer() result
  file: null, // { url, name, format }
  busy: false,
};

function safeSessionStorage() {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function setStatus(text, isError = false) {
  ui.status.textContent = text || "";
  ui.status.classList.toggle("error", Boolean(isError));
}

function setBusy(busy, text) {
  state.busy = busy;
  ui.app.setAttribute("aria-busy", String(busy));
  for (const b of [ui.run, ui.view, ui.back, ui.download, ui.again]) b.disabled = busy;
  if (text !== undefined) setStatus(text);
}

async function guarded(task) {
  if (state.busy) return;
  try {
    await task();
  } catch (error) {
    setBusy(false);
    setStatus(error && error.message ? error.message : String(error), true);
  }
}

// ---------- start-up

async function start() {
  for (const f of Formats) ui.format.append(new Option(f.label, f.id));
  const { launch } = state;

  if (launch.mode === "pane" && hostXrm() && hostXrm().Navigation) ui.expand.hidden = false;

  const language = await userLanguage();
  let fetchXml;
  if (launch.table) {
    state.table = await tableInfo(launch.table);
    ui.context.textContent = describeLaunch();
    fetchXml = reportListFetch({
      objectTypeCode: state.table.objectTypeCode,
      visibility: launch.source === "form" ? Visibility.Forms : Visibility.Lists,
      languageId: language,
    });
  } else {
    ui.context.textContent = "Reports";
    fetchXml = reportListFetch({ visibility: Visibility.ReportsArea, languageId: language });
  }

  state.reports = uniqueReports(await fetchRows("reports", fetchXml));
  ui.app.setAttribute("aria-busy", "false");
  if (!state.reports.length) {
    setStatus(launch.table ? `No reports are set up for ${state.table.displayCollectionName}.` : "You don't have any reports to run.");
    return;
  }
  for (const r of state.reports) ui.report.append(new Option(r.name, normalizeId(r.reportid)));
  ui.setup.hidden = false;
  setStatus("");
  await chooseReport(ui.report.value);
}

function describeLaunch() {
  const { launch, table } = state;
  const n = launch.ids.length;
  if (launch.source === "form") return `${table.displayName}: this record`;
  if (n) return `${table.displayCollectionName}: ${n} selected`;
  return `${table.displayCollectionName}: no rows selected`;
}

// ---------- step 1: report and scope

async function chooseReport(reportId) {
  const summary = state.reports.find((r) => normalizeId(r.reportid) === reportId);
  ui.description.textContent = (summary && summary.description) || "";
  setBusy(true, "Reading the report…");
  const row = await apiGet(`reports(${normalizeId(reportId)})?$select=name,defaultfilter`);
  let tables = [];
  try {
    tables = prefilterTables(row.defaultfilter);
  } catch {
    tables = [];
  }
  state.report = { reportid: reportId, name: row.name, defaultfilter: row.defaultfilter, tables };
  updateScopes();
  setBusy(false, "");
}

function updateScopes() {
  const { launch, report } = state;
  const canFilter = Boolean(launch.table && report.tables.some((t) => t.table === launch.table));
  const radios = Object.fromEntries(Array.from(document.querySelectorAll('input[name="scope"]')).map((r) => [r.value, r]));

  const n = launch.ids.length;
  ui.scopeRecordsLabel.textContent = launch.source === "form" ? "This record" : n === 1 ? "The selected record" : `The ${n} selected records`;
  radios.records.disabled = !(canFilter && n > 0);
  radios.records.parentElement.hidden = !launch.table;
  radios.view.disabled = !(canFilter && launch.viewFetchXml);
  radios.view.parentElement.hidden = launch.source === "form" || !launch.table;

  let note = "";
  if (launch.table && !canFilter) note = `This report isn't set up to be filtered on ${state.table.displayCollectionName}, so it runs with its own default filter.`;
  else if (launch.table && launch.source !== "form" && n === 0 && !launch.viewFetchXml) note = "Select rows in the grid to run on them.";
  ui.scopeNote.textContent = note;
  ui.scopeNote.hidden = !note;

  const preferred = !radios.records.disabled ? "records" : !radios.view.disabled ? "view" : "default";
  radios[preferred].checked = true;
}

function selectedScope() {
  const r = document.querySelector('input[name="scope"]:checked');
  return r ? r.value : "default";
}

function buildFilter(scope) {
  const { launch, report, table } = state;
  if (scope === "records") {
    return recordPrefilter(report.defaultfilter, { table: launch.table, primaryIdAttribute: table.primaryIdAttribute, ids: launch.ids });
  }
  if (scope === "view") {
    return viewPrefilter(report.defaultfilter, { table: launch.table, viewFetchXml: launch.viewFetchXml });
  }
  return null; // keep the report's default filter
}

// ---------- step 2: launch the report server session

async function runReport() {
  const filter = buildFilter(selectedScope());
  setBusy(true, "Starting the report…");
  const base = clientUrl();
  const launchPage = await getPage(base + viewerPath(state.report.reportid));
  const launch = readLaunchForm(launchPage.html, launchPage.url);
  const answer = await postForm(launch.action, launchBody(launch, filter));
  state.viewer = readReportViewer(answer.html, answer.url);

  if (state.viewer.parameters.length && state.viewer.submit) {
    renderParameters();
    ui.setup.hidden = true;
    ui.parameters.hidden = false;
    setBusy(false, "Check the parameters, then choose View report.");
    return;
  }
  await exportReport();
}

// ---------- step 3: parameters

function renderParameters() {
  ui.parameterList.replaceChildren();
  state.viewer.parameters.forEach((p, i) => {
    const wrap = document.createElement("div");
    wrap.className = "param";
    const heading = document.createElement("span");
    heading.className = "param-label";
    heading.style.fontWeight = "600";
    heading.textContent = p.label;
    wrap.append(heading);
    const inline = document.createElement("div");
    inline.className = "inline";
    p.controls.forEach((c, j) => {
      const id = `p${i}_${j}`;
      if (c.kind === "select") {
        const sel = document.createElement("select");
        sel.id = id;
        sel.name = c.name;
        sel.multiple = c.multiple;
        sel.setAttribute("aria-label", p.label);
        for (const o of c.options) {
          const opt = new Option(o.text, o.value, o.selected, o.selected);
          sel.append(opt);
        }
        if (!c.multiple && !c.options.some((o) => o.selected) && sel.options.length) sel.selectedIndex = 0;
        hookPostBack(sel, c);
        wrap.append(sel);
      } else if (c.kind === "text") {
        const input = document.createElement("input");
        input.type = "text";
        input.id = id;
        input.name = c.name;
        input.value = c.value;
        input.setAttribute("aria-label", p.label);
        hookPostBack(input, c);
        wrap.append(input);
      } else {
        const label = document.createElement("label");
        label.className = "choice";
        const input = document.createElement("input");
        input.type = c.kind;
        input.id = id;
        input.name = c.name;
        input.value = c.value;
        input.checked = c.checked;
        hookPostBack(input, c);
        const text = document.createElement("span");
        text.textContent = c.label || (c.kind === "checkbox" ? "Yes" : c.value);
        label.append(input, text);
        inline.append(label);
      }
    });
    if (inline.childElementCount) wrap.append(inline);
    ui.parameterList.append(wrap);
  });
}

function hookPostBack(el, control) {
  if (!control.postBack) return;
  el.addEventListener("change", () => guarded(() => refreshParameters(control.postBack)));
}

function currentValues() {
  const values = new Map();
  for (const p of state.viewer.parameters) {
    for (const c of p.controls) {
      const els = Array.from(ui.parameterList.querySelectorAll(`[name="${CSS.escape(c.name)}"]`));
      if (!els.length) continue;
      if (c.kind === "select") {
        const sel = els[0];
        values.set(c.name, sel.multiple ? Array.from(sel.selectedOptions).map((o) => o.value) : sel.value);
      } else if (c.kind === "text") {
        values.set(c.name, els[0].value);
      } else if (c.kind === "radio") {
        const on = els.find((e) => e.checked);
        if (on) values.set(c.name, on.value);
      } else if (c.kind === "checkbox") {
        values.set(c.name, els[0].checked);
      }
    }
  }
  return values;
}

async function refreshParameters(eventTarget) {
  setBusy(true, "Updating parameters…");
  const answer = await postForm(state.viewer.action, postBackBody(state.viewer, currentValues(), eventTarget));
  state.viewer = readReportViewer(answer.html, answer.url);
  renderParameters();
  setBusy(false, "");
}

async function viewReport() {
  setBusy(true, "Running the report…");
  const answer = await postForm(state.viewer.action, postBackBody(state.viewer, currentValues()));
  state.viewer = readReportViewer(answer.html, answer.url);
  await exportReport();
}

// ---------- step 4: render or download

async function exportReport(formatId = ui.format.value) {
  setBusy(true, "Running the report…");
  const format = Formats.find((f) => f.id === formatId);
  const file = await getFile(exportUrl(state.viewer, format.id));
  if (!looksLikeFormat(format.id, file.bytes)) {
    const text = new TextDecoder().decode(file.bytes.slice(0, 200000));
    throw new Error(serverMessage(text) || pageSummary(text) || "The report server didn't return the report.");
  }
  if (state.file) URL.revokeObjectURL(state.file.url);
  const url = URL.createObjectURL(new Blob([file.bytes], { type: format.mime }));
  state.file = { url, name: downloadName(state.report.name, format.id), format };

  ui.setup.hidden = true;
  ui.parameters.hidden = true;
  ui.output.hidden = false;
  if (format.inline) {
    ui.frame.hidden = false;
    ui.frame.src = url;
    ui.openTab.hidden = false;
    setBusy(false, "");
  } else {
    ui.frame.hidden = true;
    ui.frame.removeAttribute("src");
    ui.openTab.hidden = true;
    saveFile();
    setBusy(false, `Downloaded ${state.file.name}.`);
  }
}

function saveFile() {
  if (!state.file) return;
  const a = document.createElement("a");
  a.href = state.file.url;
  a.download = state.file.name;
  document.body.append(a);
  a.click();
  a.remove();
}

function reset() {
  ui.output.hidden = true;
  ui.parameters.hidden = true;
  ui.frame.removeAttribute("src");
  ui.setup.hidden = false;
  setStatus("");
}

function openLarger() {
  const xrm = hostXrm();
  if (!xrm || !state.launch.raw) return;
  const data = JSON.stringify({ ...JSON.parse(state.launch.raw), mode: "dialog" });
  xrm.Navigation.navigateTo(
    { pageType: "webresource", webresourceName: PANE_RESOURCE, data },
    { target: 2, position: 1, width: { value: 90, unit: "%" }, height: { value: 90, unit: "%" }, title: "Run report" },
  );
}

// ---------- wiring

ui.report.addEventListener("change", () => guarded(() => chooseReport(ui.report.value)));
ui.setup.addEventListener("submit", (e) => {
  e.preventDefault();
  guarded(runReport);
});
ui.parameters.addEventListener("submit", (e) => {
  e.preventDefault();
  guarded(viewReport);
});
ui.back.addEventListener("click", reset);
ui.again.addEventListener("click", reset);
ui.download.addEventListener("click", saveFile);
ui.openTab.addEventListener("click", () => state.file && window.open(state.file.url, "_blank", "noopener"));
ui.expand.addEventListener("click", openLarger);

guarded(start);
