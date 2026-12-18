// Talks to the Dynamics 365 report server pages without the legacy viewer UI.
//
// THIS IS THE ONLY UNSUPPORTED PART OF THE TOOL. There is no public API for running
// SSRS reports in Dataverse online. These functions read and post the same pages the
// legacy report viewer uses, from the user's own browser session:
//
//   1. GET  /crmreports/viewer/viewer.aspx?action=run&id={report}
//      An HTML page with a form that posts to /CRMReports/rsviewer/reportviewer.aspx.
//      Its hidden fields (signature included) are posted back unchanged, plus our own
//      CRM_Filter (the pre-filter the broken XSLT control used to build).
//   2. POST that form. The answer is the SSRS ReportViewer page: its parameter
//      controls and, in its start-up script, the "ExportUrlBase" for this session.
//   3. To change parameters, post the ReportViewer page's own ASP.NET form back.
//   4. GET ExportUrlBase + format (PDF, EXCELOPENXML, WORDOPENXML) for the file.
//
// Everything here is pure parsing of HTML strings (DOMParser, no XSLT, no eval), so
// it can be unit tested. The network calls live in pane.js.

export const Formats = Object.freeze([
  { id: "PDF", label: "PDF (view here)", extension: "pdf", mime: "application/pdf", inline: true },
  { id: "EXCELOPENXML", label: "Excel (download)", extension: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  { id: "WORDOPENXML", label: "Word (download)", extension: "docx", mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" },
]);

export function viewerPath(reportId) {
  return `/crmreports/viewer/viewer.aspx?action=run&id=%7b${encodeURIComponent(reportId)}%7d`;
}

function parseHtml(html) {
  return new DOMParser().parseFromString(String(html ?? ""), "text/html");
}

/** `href` resolved against `base`; refuses anything that leaves base's origin. */
export function resolveSameOrigin(href, base) {
  const url = new URL(href, base);
  if (url.origin !== new URL(base).origin) throw new Error("The report server pointed to another site.");
  return url.href;
}

/**
 * Name/value pairs a browser would submit for a form, using the controls' markup
 * defaults (ReportViewer sends its controls disabled and enables them by script, so
 * `disabled` is ignored on purpose). Buttons are left out.
 */
function formFields(form) {
  const fields = [];
  for (const el of Array.from(form.querySelectorAll("input, select, textarea"))) {
    const name = el.getAttribute("name");
    if (!name) continue;
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (["submit", "button", "image", "reset", "file"].includes(type)) continue;
    if (el.tagName === "SELECT") {
      const opts = Array.from(el.querySelectorAll("option"));
      const chosen = opts.filter((o) => o.hasAttribute("selected"));
      const picks = chosen.length ? chosen : el.hasAttribute("multiple") ? [] : opts.slice(0, 1);
      for (const o of picks) fields.push([name, o.getAttribute("value") ?? o.textContent]);
    } else if (type === "checkbox" || type === "radio") {
      if (el.hasAttribute("checked")) fields.push([name, el.getAttribute("value") ?? "on"]);
    } else if (el.tagName === "TEXTAREA") {
      fields.push([name, el.textContent]);
    } else {
      fields.push([name, el.getAttribute("value") ?? ""]);
    }
  }
  return fields;
}

/** Dynamics' own error text from an error page or redirect, if the page is one. */
export function serverMessage(html) {
  const text = String(html ?? "");
  const redirect = /errorhandler\.aspx\?([^"'<>\s]*)/i.exec(text);
  if (redirect) {
    const q = new URLSearchParams(redirect[1].replace(/&amp;/g, "&"));
    const parts = [q.get("Parm0"), q.get("Parm1")].filter(Boolean);
    return parts.length ? parts.join(" ").replace(/\s+/g, " ").trim() : `The report server returned error ${q.get("ErrorCode") || "(no code)"}.`;
  }
  const doc = parseHtml(text);
  const msg = doc.querySelector("#ErrorMessage, .ms-crm-Error-Header, #errorMessage");
  if (msg && msg.textContent.trim()) return msg.textContent.replace(/\s+/g, " ").trim();
  return null;
}

/** A short plain-text summary of a page that wasn't what we expected. */
export function pageSummary(html, max = 300) {
  const doc = parseHtml(html);
  for (const el of Array.from(doc.querySelectorAll("script, style, noscript"))) el.remove();
  const text = (doc.body ? doc.body.textContent : "").replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * Step 1: the launch form on viewer.aspx. Returns { action, fields } where action is
 * the absolute URL to post to and fields the pairs to post (with CRM_Filter present).
 */
export function readLaunchForm(html, pageUrl) {
  const doc = parseHtml(html);
  const form = Array.from(doc.querySelectorAll("form")).find((f) =>
    /\/reportviewer\.aspx$/i.test((f.getAttribute("action") || "").split("?")[0]),
  );
  if (!form) {
    throw new Error(serverMessage(html) || pageSummary(html) || "The report viewer page had no run form.");
  }
  const fields = formFields(form).filter(([n]) => n !== "CRM_Filter");
  return { action: resolveSameOrigin(form.getAttribute("action"), pageUrl), fields };
}

/** Form body for step 1, with the pre-filter set (or the report's default kept when filter is null). */
export function launchBody(launch, filter) {
  const body = new URLSearchParams();
  for (const [n, v] of launch.fields) body.append(n, v);
  if (filter != null) body.append("CRM_Filter", filter);
  return body;
}

function postBackTarget(el) {
  const js = `${el.getAttribute("onchange") || ""} ${el.getAttribute("onclick") || ""}`;
  const m = /__doPostBack\(\s*\\?['"]([^'"\\]+)/.exec(js);
  return m ? m[1] : null;
}

function labelText(doc, el) {
  const id = el.getAttribute("id");
  if (!id) return "";
  const label = Array.from(doc.querySelectorAll("label")).find((l) => l.getAttribute("for") === id);
  return label ? label.textContent.trim() : "";
}

/**
 * Step 2/3: what the ReportViewer page offers. Returns
 *   { action, fields, exportBase, submit, parameters }
 * - action/fields: the page's ASP.NET form, for posting back.
 * - exportBase: absolute ExportUrlBase (append a format id), or null if the page has none.
 * - submit: the View Report button [name, value], or null when the report has no visible parameters.
 * - parameters: [{ label, controls }] with controls of kind select | text | radio | checkbox,
 *   each carrying its form `name`, current value/checked state, options, and
 *   `postBack` (the event target when changing it must refresh dependent parameters).
 */
export function readReportViewer(html, pageUrl) {
  const doc = parseHtml(html);
  const form = doc.querySelector("form");
  if (!form) throw new Error(serverMessage(html) || pageSummary(html) || "The report server returned an empty page.");

  const m = /"ExportUrlBase"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(String(html));
  const exportBase = m ? resolveSameOrigin(JSON.parse(`"${m[1]}"`), pageUrl) : null;

  const parameters = [];
  for (const labelCell of Array.from(doc.querySelectorAll("td.ParamLabelCell"))) {
    const entry = labelCell.nextElementSibling;
    if (!entry || !entry.classList.contains("ParamEntryCell")) continue;
    const controls = [];
    for (const el of Array.from(entry.querySelectorAll("input, select, textarea"))) {
      const name = el.getAttribute("name");
      if (!name) continue;
      const type = (el.getAttribute("type") || "text").toLowerCase();
      const postBack = postBackTarget(el);
      if (el.tagName === "SELECT") {
        const options = Array.from(el.querySelectorAll("option")).map((o) => ({
          value: o.getAttribute("value") ?? o.textContent,
          text: o.textContent.trim(),
          selected: o.hasAttribute("selected"),
        }));
        controls.push({ kind: "select", name, options, multiple: el.hasAttribute("multiple"), postBack });
      } else if (type === "radio" || type === "checkbox") {
        controls.push({
          kind: type,
          name,
          value: el.getAttribute("value") ?? "on",
          checked: el.hasAttribute("checked"),
          label: labelText(doc, el),
          postBack,
        });
      } else if (["hidden", "submit", "button", "image", "reset"].includes(type) || el.hasAttribute("readonly")) {
        continue;
      } else {
        controls.push({ kind: "text", name, value: el.tagName === "TEXTAREA" ? el.textContent : el.getAttribute("value") ?? "", postBack });
      }
    }
    if (controls.length) parameters.push({ label: labelCell.textContent.replace(/\s+/g, " ").trim(), controls });
  }

  const button = doc.querySelector("td.SubmitButtonCell input[type=submit], td.SubmitButtonCell input[type=button]");
  const submit = button && button.getAttribute("name") ? [button.getAttribute("name"), button.getAttribute("value") || ""] : null;

  if (!exportBase && !parameters.length) {
    throw new Error(serverMessage(html) || pageSummary(html) || "The report server didn't return a report.");
  }
  return {
    action: resolveSameOrigin(form.getAttribute("action") || pageUrl, pageUrl),
    fields: formFields(form),
    exportBase,
    submit,
    parameters,
  };
}

/**
 * Step 3: the body that posts the ReportViewer form back with the user's choices.
 * `values` is a Map(name -> string | string[] | boolean):
 *   - select/text: the value (array for multi-select)
 *   - radio: the chosen value for the group's name
 *   - checkbox: true/false, keyed by the box's name
 * With `eventTarget` it refreshes dependent parameters; without it, it presses View Report.
 */
export function postBackBody(viewer, values, eventTarget = null) {
  const controls = new Map();
  for (const p of viewer.parameters) for (const c of p.controls) controls.set(c.name, c);
  const body = new URLSearchParams();
  const done = new Set();
  for (const [name, value] of viewer.fields) {
    if (!values.has(name)) {
      body.append(name, value);
      continue;
    }
    if (done.has(name)) continue;
    done.add(name);
    emit(body, name, values.get(name), controls.get(name));
  }
  // Controls the user set that weren't in the submitted defaults (an unticked box, an unselected list).
  for (const [name, value] of values) {
    if (!done.has(name) && !viewer.fields.some(([n]) => n === name)) emit(body, name, value, controls.get(name));
  }
  if (eventTarget) {
    body.set("__EVENTTARGET", eventTarget);
    body.set("__EVENTARGUMENT", "");
  } else if (viewer.submit) {
    body.append(viewer.submit[0], viewer.submit[1]);
  }
  return body;
}

function emit(body, name, value, control) {
  if (control && control.kind === "checkbox") {
    if (value === true) body.append(name, control.value);
    return;
  }
  for (const v of Array.isArray(value) ? value : [value]) body.append(name, String(v));
}

/** Step 4: the export address for a format. */
export function exportUrl(viewer, formatId) {
  if (!viewer.exportBase) throw new Error("The report hasn't run yet.");
  if (!Formats.some((f) => f.id === formatId)) throw new Error(`Unknown format ${formatId}.`);
  return viewer.exportBase + encodeURIComponent(formatId);
}

/** True when the bytes look like the requested format rather than an HTML error page. */
export function looksLikeFormat(formatId, bytes) {
  const head = String.fromCharCode(...Array.from(bytes.slice(0, 4)));
  return formatId === "PDF" ? head === "%PDF" : head.startsWith("PK");
}

/** A safe download file name from the report name. */
export function downloadName(reportName, formatId) {
  const format = Formats.find((f) => f.id === formatId);
  const base =
    String(reportName || "Report")
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100) || "Report";
  return `${base}.${format ? format.extension : "bin"}`;
}
