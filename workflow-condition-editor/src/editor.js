// Workflow condition editor: open a classic workflow, edit its check and wait
// conditions and its "Record fields change" list, and save it back safely.
// No XSLT and none of the legacy designer's dialogs.

import { readWorkflow, applyEdits, normalize, primaryEntityExpr, relatedEntityExpr, describeEntityRef, decodeText } from "./lib/xaml.js";
import { fieldKind, operatorsFor, operatorLabel, valueCount, makeValue, valueInput, describeValue } from "./lib/catalog.js";
import { parseTriggerList, formatTriggerList, sameTriggerList } from "./lib/triggers.js";
import { saveWorkflow, ConflictError } from "./lib/save.js";
import { normalizeId, listWorkflows, workflowApi, tableMetadata, searchRecords } from "./lib/dataverse.js";
import { readLaunchId } from "./lib/launch.js";
import { readOutline, tablesInOutline, describeTarget } from "./lib/steps.js";
import { fieldEdits, EditableStepKinds } from "./lib/stepedits.js";

const $ = (id) => document.getElementById(id);
const ui = {
  app: $("app"),
  title: $("title"),
  subtitle: $("subtitle"),
  headerActions: $("header-actions"),
  picker: $("picker"),
  filter: $("workflow-filter"),
  list: $("workflow-list"),
  editor: $("editor"),
  notice: $("notice"),
  triggerOther: $("trigger-other"),
  triggerOn: $("trigger-on"),
  triggerFields: $("trigger-fields"),
  triggerSummary: $("trigger-summary"),
  triggerChosen: $("trigger-chosen"),
  triggerFilter: $("trigger-filter"),
  triggerList: $("trigger-list"),
  steps: $("steps"),
  saveTools: $("save-tools"),
  pending: $("pending"),
  save: $("save"),
  discard: $("discard"),
  download: $("download"),
  other: $("other"),
  status: $("status"),
};

const state = {
  workflows: [],
  row: null, // the workflow as opened
  wf: null, // readWorkflow(row.xaml)
  outline: [], // readOutline(wf): every step, in order, for display
  primary: null, // tableMetadata(primary table)
  tables: new Map(), // logical name -> metadata (loaded)
  work: new Map(), // "step:branch" -> { root, original, changed }
  stepWork: new Map(), // Create/Update step number -> { kind, table, rows, changed }
  trigger: [], // column names
  dirty: false,
  busy: false,
};

// ---------------------------------------------------------------- small DOM helper

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";
/** A small padlock, for parts that are shown but not edited. */
function lockIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", "M8 1.5a3 3 0 0 0-3 3V6H4a1 1 0 0 0-1 1v6.5a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-1V4.5a3 3 0 0 0-3-3Zm-2 3a2 2 0 1 1 4 0V6H6V4.5Z");
  svg.append(path);
  return svg;
}

// ---------------------------------------------------------------- status and busy

function setStatus(text, tone = "") {
  ui.status.textContent = text || "";
  ui.status.classList.toggle("error", tone === "error" || tone === true);
  ui.status.classList.toggle("done", tone === "done");
}

function setBusy(busy, text) {
  state.busy = busy;
  ui.app.setAttribute("aria-busy", String(busy));
  ui.save.disabled = busy || !state.dirty;
  ui.discard.disabled = busy || !state.dirty;
  if (text !== undefined) setStatus(text);
}

function pendingCount() {
  let n = 0;
  for (const w of state.work.values()) if (w.changed) n += 1;
  for (const w of state.stepWork.values()) if (w.changed) n += 1;
  if (state.row && !sameTriggerList(state.trigger.join(","), state.row.triggeronupdateattributelist)) n += 1;
  return n;
}

function markDirty() {
  state.dirty = true;
  ui.save.disabled = state.busy;
  ui.discard.disabled = state.busy;
  const n = pendingCount();
  ui.pending.textContent = n ? `${n} unsaved ${n === 1 ? "change" : "changes"}` : "";
}

function clearDirty() {
  state.dirty = false;
  ui.pending.textContent = "";
  ui.save.disabled = true;
  ui.discard.disabled = true;
}

async function guarded(task) {
  if (state.busy) return;
  try {
    await task();
  } catch (error) {
    setBusy(false);
    setStatus(error && error.message ? error.message : String(error), "error");
  }
}

window.addEventListener("beforeunload", (event) => {
  if (state.dirty) event.preventDefault();
});

// ---------------------------------------------------------------- picking a workflow

async function showPicker() {
  ui.editor.hidden = true;
  ui.headerActions.hidden = true;
  ui.saveTools.hidden = true;
  ui.picker.hidden = false;
  ui.title.textContent = "Workflow conditions";
  ui.subtitle.replaceChildren(el("span", {}, "Edit the conditions and trigger fields of a classic workflow."));
  if (!state.workflows.length) {
    setBusy(true, "Loading classic workflows…");
    state.workflows = await listWorkflows();
    setBusy(false, "");
  }
  fillPicker();
  ui.filter.focus();
}

function statusPill(statecode) {
  return statecode === 1 ? el("span", { class: "pill on" }, "Activated") : el("span", { class: "pill" }, "Draft");
}

function fillPicker() {
  const text = ui.filter.value.trim().toLowerCase();
  const rows = state.workflows.filter((w) => !text || `${w.name} ${w.primaryentity}`.toLowerCase().includes(text));
  ui.list.replaceChildren(
    ...rows.map((w) =>
      el(
        "li",
        {},
        el(
          "button",
          { type: "button", onclick: () => guarded(() => openWorkflow(w.workflowid)) },
          el("span", { class: "name" }, w.name),
          el("span", { class: "table" }, `${w.primaryentity}${w.mode === 1 ? " · real-time" : ""}`),
          statusPill(w.statecode),
        ),
      ),
    ),
  );
  if (!rows.length) {
    ui.list.append(el("li", { class: "empty" }, state.workflows.length ? "No workflows match." : "You can't see any classic workflows in this environment."));
  }
}

ui.filter.addEventListener("input", fillPicker);
ui.filter.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    const first = ui.list.querySelector("button");
    if (first) first.click();
  }
});
ui.other.addEventListener("click", () =>
  guarded(async () => {
    if (state.dirty) {
      setStatus("Save or discard your changes first.", "error");
      return;
    }
    await showPicker();
  }),
);

// ---------------------------------------------------------------- opening

async function openWorkflow(id) {
  if (!id) return;
  setBusy(true, "Opening the workflow…");
  const row = await workflowApi.get(normalizeId(id));
  row.workflowid = normalizeId(id);
  if (row.category !== 0 || row.type !== 1) throw new Error("That isn't a classic workflow definition. Pick a workflow from the Processes list.");

  const wf = readWorkflow(row.xaml);
  const outline = readOutline(wf);
  const primary = await tableMetadata(row.primaryentity);
  state.tables.set(primary.logicalName, primary);
  await loadTables([...new Set([...tablesUsed(wf), ...tablesInOutline(outline)])]);

  state.row = row;
  state.wf = wf;
  state.outline = outline;
  state.primary = primary;
  state.trigger = parseTriggerList(row.triggeronupdateattributelist);
  state.work = new Map();
  wf.steps.forEach((step, s) =>
    step.branches.forEach((branch, b) => {
      if (branch.kind === "condition" || branch.kind === "empty") {
        state.work.set(`${s}:${b}`, { original: branch.expr, root: toUi(branch.expr), changed: false });
      }
    }),
  );
  state.stepWork = new Map();
  if (wf.editable) collectFieldSteps(outline);
  clearDirty();

  ui.picker.hidden = true;
  ui.editor.hidden = false;
  ui.headerActions.hidden = false;
  ui.saveTools.hidden = false;
  ui.title.textContent = row.name;
  ui.subtitle.replaceChildren(
    el("span", { class: "pill" }, primary.displayName),
    statusPill(row.statecode),
    el("span", { class: "pill" }, row.mode === 1 ? "Real-time" : "Background"),
  );
  showNotice();
  renderTrigger();
  renderSteps();
  setBusy(false, "");
}

function showNotice() {
  const notes = [];
  if (!state.wf.editable) notes.push(state.wf.problem);
  if (state.row.statecode === 1) {
    notes.push(
      state.row.mode === 1
        ? "This real-time workflow is active. Saving deactivates it for a moment, so records changed during the save won't run it."
        : "This workflow is active. Saving deactivates it, saves, and activates it again. Records changed during those few seconds queue normally.",
    );
  }
  ui.notice.textContent = notes.join(" ");
  ui.notice.hidden = !notes.length;
}

function tablesUsed(wf) {
  const tables = new Set();
  const walk = (node) => {
    if (!node) return;
    if (node.type === "group") node.items.forEach(walk);
    else if (node.type === "logical") [node.left, node.right].forEach(walk);
    else if (node.table) {
      tables.add(node.table);
      for (const v of node.values) if (v.kind === "lookup" || v.kind === "field") tables.add(v.table);
    }
  };
  for (const step of wf.steps) for (const b of step.branches) walk(b.expr);
  return [...tables];
}

async function loadTables(names) {
  const missing = names.filter((n) => !state.tables.has(n));
  const results = await Promise.allSettled(missing.map((n) => tableMetadata(n)));
  results.forEach((r, i) => {
    if (r.status === "fulfilled") state.tables.set(missing[i], r.value);
  });
}

// ---------------------------------------------------------------- trigger fields

function setTrigger(list) {
  state.trigger = list;
  markDirty();
  renderTrigger();
}

function renderTrigger() {
  const { row, primary } = state;
  const others = [];
  if (row.triggeroncreate) others.push("a record is created");
  if (row.triggerondelete) others.push("a record is deleted");
  ui.triggerOther.textContent = others.length ? `Also starts when ${others.join(" or ")}. Change that in the classic designer.` : "";
  ui.triggerOther.hidden = !others.length;
  ui.triggerOn.checked = state.trigger.length > 0 || !ui.triggerFields.hidden;
  ui.triggerFields.hidden = !ui.triggerOn.checked;

  ui.triggerChosen.replaceChildren(
    ...state.trigger.map((name) => {
      const c = primary.column(name);
      const label = c ? c.label : name;
      return el(
        "span",
        { class: "chip", title: name },
        el("span", {}, label),
        el("button", { type: "button", "aria-label": `Remove ${label}`, textContent: "✕", onclick: () => setTrigger(state.trigger.filter((n) => n !== name)) }),
      );
    }),
  );

  const unknown = state.trigger.filter((n) => !primary.column(n));
  const n = state.trigger.length;
  ui.triggerSummary.textContent =
    (n ? `Starts when ${n === 1 ? "this column changes" : `any of these ${n} columns change`}.` : "Pick at least one column.") +
    (unknown.length ? ` Not found in ${primary.displayName}: ${unknown.join(", ")}.` : "");
  renderTriggerList();
}

function renderTriggerList() {
  const text = ui.triggerFilter.value.trim().toLowerCase();
  const chosen = new Set(state.trigger);
  const columns = state.primary.columns.filter(
    (c) => !c.attributeOf && c.attributeType !== "Virtual" && c.attributeType !== "Uniqueidentifier" && (c.validForUpdate || chosen.has(c.name)),
  );
  ui.triggerList.replaceChildren();
  for (const c of columns) {
    if (text && !`${c.label} ${c.name}`.toLowerCase().includes(text)) continue;
    const box = el("input", { type: "checkbox", checked: chosen.has(c.name) });
    box.addEventListener("change", () => setTrigger(box.checked ? [...state.trigger, c.name] : state.trigger.filter((n) => n !== c.name)));
    ui.triggerList.append(el("label", {}, box, el("span", {}, c.label), el("span", { class: "name" }, c.name)));
  }
  if (!ui.triggerList.childNodes.length) ui.triggerList.append(el("p", { class: "empty" }, "No columns match."));
}

ui.triggerOn.addEventListener("change", () => {
  ui.triggerFields.hidden = !ui.triggerOn.checked;
  if (!ui.triggerOn.checked) setTrigger([]);
  else renderTrigger();
});
ui.triggerFilter.addEventListener("input", renderTriggerList);

// ---------------------------------------------------------------- condition model for the UI

/** XAML expression -> editable tree: root is always a group. */
function toUi(expr) {
  const clone = (node) => {
    if (node.type === "group") return { type: "group", op: node.op, nested: Boolean(node.nested), items: node.items.map(clone) };
    const field = fieldOf(node);
    return {
      ...node,
      values: node.values.slice(),
      inputs: node.values.map((v) => (v.kind === "field" ? null : valueInput(field, v))),
      touched: false,
      error: "",
    };
  };
  if (!expr) return { type: "group", op: "And", items: [] };
  const root = clone(expr);
  return root.type === "group" ? root : { type: "group", op: "And", items: [root] };
}

/** Editable tree -> XAML expression. Throws (and marks the clause) if something is missing. */
function fromUi(root) {
  let firstError = null;
  const build = (node) => {
    if (node.type === "group") {
      const items = node.items.map(build).filter(Boolean);
      if (!items.length) return null;
      if (items.length === 1) return items[0];
      return { type: "group", op: node.op, items };
    }
    node.error = "";
    if (!node.touched) return node;
    try {
      const field = fieldOf(node);
      if (!node.attribute || !field) throw new Error("Pick a field.");
      const kind = fieldKind(field.attributeType);
      if (!kind) throw new Error("This field type can't be used here.");
      if (!node.operator) throw new Error("Pick an operator.");
      const count = valueCount(node.operator, kind);
      let values = [];
      if (count === "one") values = [makeValue({ kind, attributeType: field.attributeType }, node.inputs[0])];
      if (count === "many") {
        const inputs = node.inputs.filter((v) => v !== "" && v !== null && v !== undefined);
        if (!inputs.length) throw new Error(kind === "lookup" ? "Pick a record." : "Pick a value.");
        values = inputs.map((v) => makeValue({ kind, attributeType: field.attributeType }, v));
      }
      return { type: "clause", entity: node.entity, table: node.table, attribute: node.attribute, operator: node.operator, values };
    } catch (error) {
      node.error = error.message;
      firstError = firstError || error;
      return null;
    }
  };
  const expr = build(root);
  if (firstError) throw firstError;
  return expr;
}

function fieldOf(clause) {
  const meta = state.tables.get(clause.table);
  return meta ? meta.column(clause.attribute) : null;
}

// ---------------------------------------------------------------- rendering conditions

function renderSteps() {
  ui.steps.replaceChildren();
  if (!state.outline.length) {
    ui.steps.append(el("section", { class: "step" }, el("p", { class: "hint" }, "This workflow has no steps.")));
    return;
  }
  for (const node of state.outline) ui.steps.append(renderNode(node, false));
}

function renderNode(node, nested) {
  if (node.type === "condition") return renderCondition(node, nested);
  if (node.type === "stage") {
    return el(
      "section",
      { class: "stage", "aria-label": node.description || `Stage ${node.number}` },
      el("h3", { class: "stage-title" }, node.description || `Stage ${node.number}`),
      ...node.steps.map((n) => renderNode(n, nested)),
    );
  }
  return renderAction(node, nested);
}

/** A check or wait condition: the editor for each branch, then the steps that branch runs. */
function renderCondition(node, nested) {
  const s = node.step;
  const step = state.wf.steps[s];
  const branches = el("div", { class: "branches" });
  let conditionIndex = 0;
  step.branches.forEach((branch, b) => {
    const title = branchTitle(step, branch, conditionIndex);
    if (branch.kind !== "otherwise" && branch.kind !== "timeout") conditionIndex += 1;
    const work = state.work.get(`${s}:${b}`);
    let body;
    if (work && state.wf.editable) body = renderGroup(work.root, work, true);
    else if (work) body = readonly(summarize(work.original));
    else if (branch.kind === "otherwise") body = el("p", { class: "hint" }, "Runs when none of the conditions above are true.");
    else body = readonly(`${branch.reason} It is left exactly as it is.`);
    const inner = (node.branches[b] && node.branches[b].steps) || [];
    branches.append(
      el(
        "div",
        { class: `branch${work && work.changed ? " edited" : ""}` },
        el("div", { class: "branch-label" }, el("span", {}, title), work && work.changed ? el("span", { class: "edited-tag" }, "Edited") : null),
        body,
        el("div", { class: "then-label" }, "Then"),
        inner.length
          ? el("div", { class: "then-steps" }, ...inner.map((n) => renderNode(n, true)))
          : el("p", { class: "hint then-empty" }, "No steps."),
      ),
    );
  });
  return el(
    "section",
    { class: `step${nested ? " nested" : ""}`, "aria-label": step.label || "Condition" },
    el(
      "div",
      { class: "step-head" },
      el("span", { class: `kind${step.wait ? " wait" : ""}` }, step.wait ? "Wait condition" : "Check condition"),
      el("h3", {}, step.label || "Untitled step"),
    ),
    branches,
  );
}

const ACTION_TONE = { Create: "create", Update: "update", Assign: "update", SetState: "update", SendEmail: "message", StopWorkflow: "stop", ChildWorkflow: "call", CustomActivity: "call", InvokeSdkMessage: "call" };

/** Any other step, read-only: what it does, to which record, and the values it sets. */
function renderAction(node, nested) {
  const facts = [];
  const target = targetText(node);
  if (target) facts.push([node.kind === "Create" || node.kind === "SendEmail" ? "Creates" : "Record", target]);
  for (const d of node.details) {
    const field = d.attribute && tableColumn(node.table, d.attribute);
    facts.push([d.label, actionValue(d.value, field)]);
  }
  const work = state.stepWork.get(node.number);
  if (!work) {
    for (const f of node.fields) {
      const column = tableColumn(f.table || node.table, f.attribute);
      facts.push([column ? column.label : f.attribute, actionValue(f.value, column), f.attribute]);
    }
  }
  const list = el("dl", { class: "facts" });
  for (const [label, text, name] of facts) {
    const value = String(text);
    list.append(
      el("dt", name && name !== label ? { title: name } : {}, label),
      el("dd", value.length > 240 ? { title: value } : {}, value.length > 240 ? `${value.slice(0, 240)}…` : value),
    );
  }
  return el(
    "section",
    { class: `step action${nested ? " nested" : ""}${work && work.changed ? " edited" : ""}`, "aria-label": node.title },
    el(
      "div",
      { class: "step-head" },
      el("span", { class: `kind act ${ACTION_TONE[node.kind] || "other"}` }, node.title),
      el("h3", {}, node.description || node.title),
      work
        ? work.changed
          ? el("span", { class: "edited-tag" }, "Edited")
          : null
        : el("span", { class: "view-only", title: "Shown for reference. Change this step in the classic designer." }, lockIcon(), "View only"),
    ),
    facts.length ? list : work ? null : el("p", { class: "hint" }, "No details to show for this step."),
    work ? renderFieldRows(node, work) : null,
  );
}

// ---------------------------------------------------------------- Create and Update step fields

/** Sets up editing for every Create and Update step whose table we know. */
function collectFieldSteps(nodes) {
  for (const n of nodes) {
    if (n.type === "condition") n.branches.forEach((b) => collectFieldSteps(b.steps));
    else if (n.type === "stage") collectFieldSteps(n.steps);
    else if (EditableStepKinds.includes(n.kind) && n.table && state.tables.has(n.table)) {
      state.stepWork.set(n.number, {
        kind: n.kind,
        table: n.table,
        changed: false,
        rows: n.fields.map((f) => {
          const column = tableColumn(n.table, f.attribute);
          const fixed = isFixedValue(f.value) && column && fieldKind(column.attributeType);
          return { attribute: f.attribute, table: n.table, original: f.value, operator: "Set", inputs: fixed ? [valueInput(column, f.value)] : [], values: [], touched: false, editable: Boolean(fixed), error: "" };
        }),
      });
    }
  }
}

const FIXED_TYPES = new Set(["String", "OptionSetValue", "Boolean", "Integer", "Decimal", "Float", "Money", "DateTime"]);
const isFixedValue = (v) => (v.kind === "literal" && FIXED_TYPES.has(v.type)) || (v.kind === "lookup" && Boolean(v.id));

function canSet(column, kind) {
  if (!column || column.attributeOf || !fieldKind(column.attributeType)) return false;
  if (column.name === "statecode") return false;
  return kind === "Create" ? column.validForCreate !== false : column.validForUpdate !== false;
}

function renderFieldRows(node, work) {
  const box = el("div", { class: "set-fields" });
  for (const row of work.rows) {
    const column = tableColumn(work.table, row.attribute);
    const kind = column ? fieldKind(column.attributeType) : null;
    let value;
    if (row.editable && kind) value = renderValues(row, work, column, kind);
    else {
      value = el("span", { class: "values fixed-value" }, el("span", {}, actionValue(row.original, column)));
      if (kind && canSet(column, work.kind)) {
        value.append(
          el("button", {
            type: "button",
            class: "quiet",
            textContent: "Use a fixed value",
            onclick: () => {
              Object.assign(row, { editable: true, inputs: [], touched: true });
              changed(work, true);
            },
          }),
        );
      }
    }
    box.append(
      el(
        "div",
        { class: `set-row${row.error ? " invalid" : ""}` },
        el("span", { class: "set-label", title: row.attribute }, column ? column.label : row.attribute),
        value,
        el("button", {
          type: "button",
          class: "remove",
          title: "Stop setting this field",
          "aria-label": `Stop setting ${column ? column.label : row.attribute}`,
          textContent: "✕",
          onclick: () => {
            work.rows = work.rows.filter((r) => r !== row);
            changed(work, true);
          },
        }),
        row.error ? el("span", { class: "error" }, row.error) : null,
      ),
    );
  }
  if (!work.rows.length) box.append(el("p", { class: "hint" }, node.kind === "Create" ? "Sets no fields." : "Changes no fields."));

  const meta = state.tables.get(work.table);
  const add = el("select", { class: "add-field", "aria-label": "Set another field" }, new Option("+ Set another field", ""));
  const taken = new Set(work.rows.map((r) => r.attribute));
  if (meta) for (const c of meta.columns) if (!taken.has(c.name) && canSet(c, work.kind)) add.append(new Option(c.label, c.name));
  add.addEventListener("change", () => {
    if (!add.value) return;
    work.rows.push({ attribute: add.value, table: work.table, original: null, operator: "Set", inputs: [], values: [], touched: true, editable: true, error: "" });
    changed(work, true);
  });
  if (add.options.length > 1) box.append(el("div", { class: "row-actions" }, add));
  return box;
}

/** The field edits to save, or null if a row needs attention (rows are marked). */
function collectFieldEdits() {
  const edits = [];
  let invalid = false;
  for (const [number, work] of state.stepWork) {
    if (!work.changed) continue;
    const fields = [];
    for (const row of work.rows) {
      row.error = "";
      if (!row.touched) {
        fields.push({ attribute: row.attribute, keep: true });
        continue;
      }
      const column = tableColumn(work.table, row.attribute);
      try {
        const kind = column && fieldKind(column.attributeType);
        if (!kind) throw new Error("This field type can't be set here.");
        if (kind !== "lookup" && (row.inputs[0] === undefined || row.inputs[0] === "") && kind !== "text") throw new Error("Enter a value, or remove the row.");
        fields.push({ attribute: row.attribute, value: makeValue({ kind, attributeType: column.attributeType }, row.inputs[0]) });
      } catch (error) {
        row.error = error.message.replace(" in a condition", "");
        invalid = true;
      }
    }
    edits.push({ number, fields });
  }
  return invalid ? null : edits;
}

function tableName(table) {
  const meta = table && state.tables.get(table);
  return meta ? meta.displayName : table || "";
}

function tableColumn(table, attribute) {
  const meta = table && state.tables.get(table);
  return (meta && meta.column(attribute)) || null;
}

function targetText(node) {
  if (node.kind === "Create" || node.kind === "SendEmail") return node.table ? `A new ${tableName(node.table)}` : "";
  const t = node.target;
  if (!t) return "";
  if (t.kind === "primary") return `This ${tableName(node.table || state.primary.logicalName)}`;
  if (t.kind === "related") return entityLabel(t.entity);
  if (t.kind === "created") return `The ${tableName(node.table) || "record"} created in step ${t.number}`;
  return t.text;
}

const EXPRESSION_LABELS = { Add: "plus", Subtract: "minus", Multiply: "times", Divide: "divided by" };

/** Text for a value a step sets: a fixed value, another field, or something calculated. */
function actionValue(v, field) {
  if (!v) return "";
  switch (v.kind) {
    case "literal": {
      if (v.plain) return v.args[0] || "";
      if (v.type === "String" || v.type === "Memo") return plainText(decodeText(v.args[0] || "")) || "(empty)";
      if (v.type === "OptionSetValue" && !(field && field.options)) return v.args[0];
      return describeValue({ ...v, type: v.type === "Memo" ? "String" : v.type }, field);
    }
    case "lookup":
      return `${decodeText(v.name || "") || v.id}${v.table ? ` (${tableName(v.table)})` : ""}`;
    case "field": {
      const column = tableColumn(v.table, v.attribute);
      return `${column ? column.label : v.attribute} from ${fieldSource(v)}`;
    }
    case "firstOf":
      return v.items.map((i) => actionValue(i, field)).join(", or else ");
    case "expression": {
      if (v.op === "Concat") return v.items.map((i) => (i.kind === "field" ? `{${actionValue(i)}}` : actionValue(i, field))).join("");
      if (v.op === "RetrieveCurrentTime" || v.op === "Now") return "The time the workflow runs";
      if (EXPRESSION_LABELS[v.op] && v.items.length === 2) return `${actionValue(v.items[0], field)} ${EXPRESSION_LABELS[v.op]} ${actionValue(v.items[1], field)}`;
      return `${v.op}(${v.items.map((i) => actionValue(i, field)).join(", ")})`;
    }
    default:
      return "A value worked out when the workflow runs";
  }
}

function fieldSource(v) {
  const t = describeTarget(v.entity);
  if (t.kind === "created") return `the ${tableName(v.table) || "record"} created in step ${t.number}`;
  if (t.kind === "primary") return `this ${tableName(v.table)}`;
  return entityLabel(t.entity || v.entity);
}

/** Email bodies are stored as HTML; show them as text. */
function plainText(text) {
  if (!/<[a-z!/]/i.test(text)) return text;
  const doc = new DOMParser().parseFromString(text, "text/html");
  return (doc.body.textContent || "").replace(/\s+/g, " ").trim();
}

function readonly(text) {
  return el("p", { class: "readonly" }, lockIcon(), el("span", {}, text));
}

function branchTitle(step, branch, n) {
  if (branch.kind === "timeout") return "Timeout";
  if (branch.kind === "otherwise") return "Otherwise";
  if (step.wait) return n === 0 ? "Wait until" : "Or wait until";
  return n === 0 ? "If" : "Otherwise, if";
}

function summarize(expr) {
  if (!expr) return "No condition yet.";
  if (expr.type === "group") return expr.items.map((i) => (i.type === "group" ? `(${summarize(i)})` : summarize(i))).join(` ${expr.op.toLowerCase()} `);
  const field = fieldOf(expr);
  const values = expr.values.map(valueLabel(field)).join(", ");
  return `${entityLabel(expr.entity)}: ${field ? field.label : expr.attribute} ${operatorLabel(expr.operator).toLowerCase()}${values ? ` ${values}` : ""}`;
}

/** Text for a value; another field shows as "the value of <field> (<table>)". */
function valueLabel(field) {
  return (v) => {
    if (v.kind !== "field") return describeValue(v, field);
    const other = fieldOf(v);
    return `the value of ${other ? other.label : v.attribute} (${entityLabel(v.entity)})`;
  };
}

function entityLabel(expr) {
  const ref = describeEntityRef(expr);
  if (ref.kind === "primary") return state.primary.displayName;
  if (ref.kind === "related") {
    const r = state.primary.related.find((x) => x.lookup === ref.lookup && x.table === ref.table);
    const t = state.tables.get(ref.table);
    return `${r ? r.label : ref.lookup} (${t ? t.displayName : ref.table})`;
  }
  return ref.label || expr;
}

function renderGroup(group, work, isRoot) {
  const box = el("div", { class: isRoot ? "group" : `group nested ${group.op.toLowerCase()}` });
  if (group.items.length > 1 || !isRoot) {
    const op = el("select", { "aria-label": "How rows combine" }, new Option("all", "And"), new Option("any", "Or"));
    op.value = group.op;
    op.addEventListener("change", () => {
      group.op = op.value;
      changed(work, true);
    });
    box.append(
      el(
        "div",
        { class: "group-head" },
        el("span", {}, "Match"),
        op,
        el("span", {}, "of these"),
        el("span", { class: "spacer" }),
        isRoot
          ? null
          : el("button", {
              type: "button",
              class: "quiet",
              textContent: "Remove group",
              onclick: () => {
                removeNode(work.root, group);
                changed(work, true);
              },
            }),
      ),
    );
  }
  if (isRoot && !group.items.length) box.append(el("p", { class: "hint" }, "No condition yet. Add a row to define one."));
  group.items.forEach((item, i) => {
    if (i > 0) box.append(el("span", { class: `join ${group.op.toLowerCase()}`, "aria-hidden": "true" }, group.op === "And" ? "and" : "or"));
    box.append(item.type === "group" ? renderGroup(item, work, false) : renderClause(item, work));
  });
  box.append(
    el(
      "div",
      { class: "row-actions" },
      el("button", { type: "button", class: "add", textContent: "+ Add row", onclick: () => addClause(group, work) }),
      el("button", {
        type: "button",
        class: "add",
        textContent: "+ Add group",
        onclick: () => {
          group.items.push({ type: "group", op: group.op === "And" ? "Or" : "And", nested: true, items: [newClause()] });
          changed(work, true);
        },
      }),
    ),
  );
  return box;
}

function newClause() {
  return { type: "clause", entity: primaryEntityExpr(), table: state.primary.logicalName, attribute: "", operator: "", values: [], inputs: [], touched: true, error: "" };
}

function addClause(group, work) {
  group.items.push(newClause());
  changed(work, true);
}

function removeNode(group, target) {
  const i = group.items.indexOf(target);
  if (i >= 0) {
    group.items.splice(i, 1);
    return true;
  }
  return group.items.some((item) => item.type === "group" && removeNode(item, target));
}

/** Marks the branch changed and, for structural changes, redraws. */
function changed(work, redraw = false) {
  const first = !work.changed;
  work.changed = true;
  markDirty();
  if (redraw || first) renderStepsKeepFocus();
}

/** Redraws, then puts focus back on the control that had it (same position in the page). */
function renderStepsKeepFocus() {
  const active = document.activeElement;
  const all = [...ui.steps.querySelectorAll("input, select, button")];
  const index = all.indexOf(active);
  renderSteps();
  if (index >= 0) {
    const again = [...ui.steps.querySelectorAll("input, select, button")][index];
    if (again && again.tagName === active.tagName) {
      again.focus();
      if (again.tagName === "INPUT" && active.value !== undefined && typeof again.setSelectionRange === "function" && again.type === "text") {
        const end = again.value.length;
        again.setSelectionRange(end, end);
      }
    }
  }
}

function renderClause(clause, work) {
  const row = el("div", { class: `clause${clause.error ? " invalid" : ""}` });
  const meta = state.tables.get(clause.table);
  const field = fieldOf(clause);
  const kind = field ? fieldKind(field.attributeType) : null;

  // Which table: this record or a related one.
  const entity = el("select", { class: "entity", "aria-label": "Table" });
  entity.append(new Option(state.primary.displayName, primaryEntityExpr()));
  for (const r of state.primary.related) entity.append(new Option(`${r.label} (${r.table})`, relatedEntityExpr(r.lookup, r.table)));
  if (![...entity.options].some((o) => o.value === clause.entity)) entity.append(new Option(entityLabel(clause.entity), clause.entity));
  entity.value = clause.entity;
  entity.addEventListener("change", () =>
    guarded(async () => {
      const ref = describeEntityRef(entity.value);
      clause.entity = entity.value;
      clause.table = ref.kind === "related" ? ref.table : state.primary.logicalName;
      Object.assign(clause, { attribute: "", operator: "", inputs: [], values: [], touched: true });
      await loadTables([clause.table]);
      changed(work, true);
    }),
  );

  // Field.
  const fieldSelect = el("select", { class: "field", "aria-label": "Field" }, new Option("Select a field", ""));
  if (meta) for (const c of meta.columns) if (!c.attributeOf && fieldKind(c.attributeType)) fieldSelect.append(new Option(c.label, c.name));
  if (clause.attribute && ![...fieldSelect.options].some((o) => o.value === clause.attribute)) fieldSelect.append(new Option(field ? field.label : clause.attribute, clause.attribute));
  fieldSelect.value = clause.attribute;
  fieldSelect.addEventListener("change", () => {
    const f = meta && meta.column(fieldSelect.value);
    Object.assign(clause, { attribute: fieldSelect.value, inputs: [], values: [], touched: true });
    clause.operator = f ? operatorsFor(fieldKind(f.attributeType))[0] : "";
    changed(work, true);
  });

  // Operator.
  const op = el("select", { class: "op", "aria-label": "Operator", disabled: !clause.attribute, title: clause.operator ? operatorLabel(clause.operator) : "" });
  if (clause.attribute) for (const o of operatorsFor(kind, clause.operator)) op.append(new Option(operatorLabel(o), o));
  else op.append(new Option("Operator", ""));
  op.value = clause.operator;
  op.addEventListener("change", () => {
    const before = valueCount(clause.operator, kind);
    clause.operator = op.value;
    clause.touched = true;
    if (valueCount(op.value, kind) === "none") clause.inputs = [];
    changed(work, before !== valueCount(op.value, kind));
  });

  row.append(entity, fieldSelect, op, clause.attribute ? renderValues(clause, work, field, kind) : el("span", { class: "values" }));
  row.append(
    el("button", {
      type: "button",
      class: "remove",
      title: "Remove this row",
      "aria-label": "Remove this row",
      textContent: "✕",
      onclick: () => {
        removeNode(work.root, clause);
        changed(work, true);
      },
    }),
  );
  if (clause.error) row.append(el("span", { class: "error" }, clause.error));
  return row;
}

function chip(label, onRemove) {
  return el("span", { class: "chip" }, el("span", {}, label), el("button", { type: "button", "aria-label": `Remove ${label}`, textContent: "✕", onclick: onRemove }));
}

function renderValues(clause, work, field, kind) {
  const box = el("span", { class: "values" });
  const count = valueCount(clause.operator, kind);
  if (count === "none") return box;

  // Comparisons with another field are kept as they are until the row is changed.
  if (!clause.touched && clause.values.some((v) => v.kind === "field")) {
    box.append(el("span", { class: "fixed", title: "Compares with another field. Change the row to compare with a value instead." }, clause.values.map(valueLabel(field)).join(", ")));
    return box;
  }

  const touch = (redraw = false) => {
    clause.touched = true;
    changed(work, redraw);
  };

  if (kind === "option" || kind === "boolean") {
    const options = (field && field.options) || [];
    if (count === "many") {
      const chosen = clause.inputs.map(String);
      for (const v of chosen) {
        const o = options.find((x) => String(x.value) === v);
        box.append(chip(o ? o.label : v, () => {
          clause.inputs = clause.inputs.filter((x) => String(x) !== v);
          touch(true);
        }));
      }
      const add = el("select", { "aria-label": "Add a value" }, new Option(chosen.length ? "Add another" : "Select values", ""));
      for (const o of options) if (!chosen.includes(String(o.value))) add.append(new Option(o.label, String(o.value)));
      add.addEventListener("change", () => {
        if (!add.value) return;
        clause.inputs = [...chosen, add.value];
        touch(true);
      });
      if (add.options.length > 1) box.append(add);
      return box;
    }
    const select = el("select", { "aria-label": "Value" }, new Option("Select a value", ""));
    for (const o of options) select.append(new Option(o.label, String(o.value)));
    select.value = clause.inputs[0] !== undefined ? String(clause.inputs[0]) : "";
    select.addEventListener("change", () => {
      clause.inputs = select.value ? [select.value] : [];
      touch();
    });
    box.append(select);
    return box;
  }

  if (kind === "lookup") {
    for (const v of clause.inputs) {
      if (!v) continue;
      box.append(chip(v.name || v.id, () => {
        clause.inputs = clause.inputs.filter((x) => x !== v);
        touch(true);
      }));
    }
    if (count === "many" || !clause.inputs.length) {
      box.append(
        lookupSearch(field, clause.inputs.find(Boolean)?.table, (record) => {
          clause.inputs = count === "many" ? [...clause.inputs, record] : [record];
          touch(true);
        }),
      );
    }
    return box;
  }

  const input = el("input", { "aria-label": "Value" });
  if (kind === "datetime") {
    input.type = "datetime-local";
    const iso = clause.inputs[0];
    if (iso) {
      const d = new Date(iso);
      if (!Number.isNaN(d.getTime())) input.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
  } else {
    input.type = "text";
    input.value = clause.inputs[0] ?? "";
    input.placeholder = kind === "text" ? "Text" : "Number";
    if (kind !== "text") input.inputMode = "decimal";
  }
  input.addEventListener("input", () => {
    clause.inputs = [input.value];
    touch();
  });
  box.append(input);
  return box;
}

function lookupSearch(field, preferred, onPick) {
  const targets = (field && field.targets) || [];
  const wrap = el("span", { class: "lookup" });
  const target = el("select", { "aria-label": "Record type" });
  for (const t of targets) target.append(new Option(t, t));
  if (preferred && targets.includes(preferred)) target.value = preferred;
  if (targets.length > 1) wrap.append(target);
  const input = el("input", { type: "search", placeholder: "Search records", "aria-label": "Search records" });
  const results = el("select", { "aria-label": "Matching records", hidden: true });
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const rows = await searchRecords(target.value || targets[0], input.value);
        results.replaceChildren(new Option(rows.length ? `${rows.length} found, pick one` : "No matches", ""));
        for (const r of rows) results.append(new Option(r.name || r.id, JSON.stringify(r)));
        results.hidden = false;
      } catch (error) {
        setStatus(error.message, "error");
      }
    }, 300);
  });
  results.addEventListener("change", () => {
    if (results.value) onPick(JSON.parse(results.value));
  });
  wrap.append(input, results);
  return wrap;
}

// ---------------------------------------------------------------- save, discard, download

ui.save.addEventListener("click", () => guarded(save));

async function save() {
  const { row } = state;
  const edits = [];
  let invalid = false;
  let message = "Some rows need a field, an operator or a value. They are marked below.";
  for (const [key, work] of state.work) {
    if (!work.changed) continue;
    const [step, branch] = key.split(":").map(Number);
    let expr;
    try {
      expr = fromUi(work.root);
    } catch {
      invalid = true;
      continue;
    }
    if (!expr) {
      if (work.original) {
        invalid = true;
        message = "A condition can't be empty. Add a row, or remove the condition step in the classic designer.";
      }
      continue;
    }
    if (!work.original || JSON.stringify(normalize(expr)) !== JSON.stringify(normalize(work.original))) edits.push({ step, branch, expr });
  }
  const stepEdits = collectFieldEdits();
  if (!stepEdits) {
    invalid = true;
    message = "Some fields need a value. They are marked below.";
  }
  if (invalid) {
    renderSteps();
    setStatus(message, "error");
    return;
  }

  const changes = {};
  if (edits.length || stepEdits.length) changes.xaml = applyEdits(row.xaml, edits, stepEdits.length ? fieldEdits(stepEdits) : null);
  const trigger = formatTriggerList(state.trigger);
  if (!sameTriggerList(trigger, row.triggeronupdateattributelist)) {
    if (ui.triggerOn.checked && !trigger) {
      setStatus("Pick at least one column for Record fields change, or clear that option.", "error");
      return;
    }
    changes.triggeronupdateattributelist = trigger;
  }
  if (!Object.keys(changes).length) {
    clearDirty();
    setBusy(false, "Nothing to save.");
    return;
  }

  setBusy(true);
  try {
    const result = await saveWorkflow(workflowApi, row.workflowid, row, changes, (t) => setStatus(t));
    clearDirty();
    await openWorkflow(row.workflowid);
    setStatus(result.reactivated ? "Saved and activated again." : "Saved. The workflow is a draft, so activate it when you're ready.", "done");
  } catch (error) {
    setBusy(false);
    if (error instanceof ConflictError) setStatus(error.message, "error");
    else throw error;
  }
}

ui.discard.addEventListener("click", () =>
  guarded(async () => {
    clearDirty();
    await openWorkflow(state.row.workflowid);
    setStatus("Changes discarded.");
  }),
);

ui.download.addEventListener("click", () => {
  if (!state.row) return;
  const blob = new Blob([state.row.xaml], { type: "application/xml" });
  const a = el("a", { href: URL.createObjectURL(blob), download: `${decodeText(state.row.name).replace(/[\\/:*?"<>|]+/g, "_")}.xaml` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});

// ---------------------------------------------------------------- start

guarded(async () => {
  const id = readLaunchId(window.location.search);
  if (id) await openWorkflow(id);
  else await showPicker();
});
