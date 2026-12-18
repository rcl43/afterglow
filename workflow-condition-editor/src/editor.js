// Workflow condition editor: open a classic workflow, edit its check and wait
// conditions and its "Record fields change" list, and save it back safely.
// No XSLT and none of the legacy designer's dialogs.

import { readWorkflow, applyEdits, normalize, primaryEntityExpr, relatedEntityExpr, describeEntityRef, decodeText } from "./lib/xaml.js";
import { fieldKind, operatorsFor, operatorLabel, valueCount, makeValue, valueInput, describeValue } from "./lib/catalog.js";
import { parseTriggerList, formatTriggerList, sameTriggerList } from "./lib/triggers.js";
import { saveWorkflow, ConflictError } from "./lib/save.js";
import { normalizeId, listWorkflows, workflowApi, tableMetadata, searchRecords } from "./lib/dataverse.js";
import { readLaunchId } from "./lib/launch.js";

const $ = (id) => document.getElementById(id);
const ui = {
  app: $("app"),
  title: $("title"),
  subtitle: $("subtitle"),
  picker: $("picker"),
  filter: $("workflow-filter"),
  list: $("workflow-list"),
  open: $("open"),
  editor: $("editor"),
  notice: $("notice"),
  triggerOther: $("trigger-other"),
  triggerOn: $("trigger-on"),
  triggerFields: $("trigger-fields"),
  triggerSummary: $("trigger-summary"),
  triggerFilter: $("trigger-filter"),
  triggerList: $("trigger-list"),
  steps: $("steps"),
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
  primary: null, // tableMetadata(primary table)
  tables: new Map(), // logical name -> metadata (loaded)
  work: new Map(), // "step:branch" -> { root, original }
  trigger: [], // column names
  dirty: false,
  busy: false,
};

// ---------------------------------------------------------------- status and busy

function setStatus(text, isError = false) {
  ui.status.textContent = text || "";
  ui.status.classList.toggle("error", Boolean(isError));
}

function setBusy(busy, text) {
  state.busy = busy;
  ui.app.setAttribute("aria-busy", String(busy));
  for (const b of [ui.save, ui.discard, ui.open]) b.disabled = busy || ((b === ui.save || b === ui.discard) && !state.dirty);
  if (text !== undefined) setStatus(text);
}

function markDirty() {
  state.dirty = true;
  ui.save.disabled = state.busy;
  ui.discard.disabled = state.busy;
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

window.addEventListener("beforeunload", (event) => {
  if (state.dirty) event.preventDefault();
});

// ---------------------------------------------------------------- picking a workflow

async function showPicker() {
  ui.editor.hidden = true;
  ui.picker.hidden = false;
  ui.title.textContent = "Workflow conditions";
  ui.subtitle.textContent = "Edit the conditions and trigger fields of a classic workflow.";
  if (!state.workflows.length) {
    setBusy(true, "Loading classic workflows…");
    state.workflows = await listWorkflows();
    setBusy(false, state.workflows.length ? "" : "You can't see any classic workflows in this environment.");
  }
  fillPicker();
  ui.filter.focus();
}

function fillPicker() {
  const text = ui.filter.value.trim().toLowerCase();
  ui.list.replaceChildren();
  for (const w of state.workflows) {
    if (text && !`${w.name} ${w.primaryentity}`.toLowerCase().includes(text)) continue;
    const status = w.statecode === 1 ? "Activated" : "Draft";
    const mode = w.mode === 1 ? ", real-time" : "";
    ui.list.append(new Option(`${w.name} (${w.primaryentity}, ${status}${mode})`, w.workflowid));
  }
  if (ui.list.options.length) ui.list.selectedIndex = 0;
}

ui.filter.addEventListener("input", fillPicker);
ui.open.addEventListener("click", () => guarded(() => openWorkflow(ui.list.value)));
ui.list.addEventListener("dblclick", () => guarded(() => openWorkflow(ui.list.value)));
ui.list.addEventListener("keydown", (e) => {
  if (e.key === "Enter") guarded(() => openWorkflow(ui.list.value));
});
ui.other.addEventListener("click", () =>
  guarded(async () => {
    if (state.dirty) {
      setStatus("Save or discard your changes first.", true);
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
  const primary = await tableMetadata(row.primaryentity);
  state.tables.set(primary.logicalName, primary);
  await loadTables(tablesUsed(wf));

  state.row = row;
  state.wf = wf;
  state.primary = primary;
  state.trigger = parseTriggerList(row.triggeronupdateattributelist);
  state.work = new Map();
  wf.steps.forEach((step, s) =>
    step.branches.forEach((branch, b) => {
      if (branch.kind === "condition" || branch.kind === "empty") {
        state.work.set(`${s}:${b}`, { original: branch.expr, root: toUi(branch.expr) });
      }
    }),
  );
  state.dirty = false;

  ui.picker.hidden = true;
  ui.editor.hidden = false;
  ui.title.textContent = row.name;
  const status = row.statecode === 1 ? "Activated" : "Draft";
  ui.subtitle.textContent = `${primary.displayName} · ${status} · ${row.mode === 1 ? "Real-time" : "Background"}`;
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

function renderTrigger() {
  const { row, primary } = state;
  const others = [];
  if (row.triggeroncreate) others.push("Record is created");
  if (row.triggerondelete) others.push("Record is deleted");
  ui.triggerOther.textContent = others.length ? `Also starts when: ${others.join(", ")} (change these in the classic designer).` : "";
  ui.triggerOn.checked = state.trigger.length > 0;
  ui.triggerFields.hidden = !ui.triggerOn.checked;
  renderTriggerList();

  const unknown = state.trigger.filter((n) => !primary.column(n));
  ui.triggerSummary.textContent =
    (state.trigger.length ? `Starts when any of these ${state.trigger.length} columns change.` : "Pick at least one column.") +
    (unknown.length ? ` Not found in ${primary.displayName}: ${unknown.join(", ")}.` : "");
}

function renderTriggerList() {
  const text = ui.triggerFilter.value.trim().toLowerCase();
  const chosen = new Set(state.trigger);
  const columns = state.primary.columns.filter((c) => !c.attributeOf && c.attributeType !== "Virtual" && c.attributeType !== "Uniqueidentifier" && (c.validForUpdate || chosen.has(c.name)));
  ui.triggerList.replaceChildren();
  // Checked columns first, then the rest.
  const sorted = [...columns.filter((c) => chosen.has(c.name)), ...columns.filter((c) => !chosen.has(c.name))];
  for (const c of sorted) {
    if (text && !`${c.label} ${c.name}`.toLowerCase().includes(text)) continue;
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = chosen.has(c.name);
    box.addEventListener("change", () => {
      state.trigger = box.checked ? [...state.trigger, c.name] : state.trigger.filter((n) => n !== c.name);
      markDirty();
      renderTrigger();
    });
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = c.name;
    label.append(box, ` ${c.label} `, name);
    ui.triggerList.append(label);
  }
}

ui.triggerOn.addEventListener("change", () => {
  if (!ui.triggerOn.checked) state.trigger = [];
  ui.triggerFields.hidden = !ui.triggerOn.checked;
  markDirty();
  renderTrigger();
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

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c !== null && c !== undefined) node.append(c);
  return node;
}

function renderSteps() {
  ui.steps.replaceChildren();
  if (!state.wf.steps.length) {
    ui.steps.append(el("p", { class: "muted" }, "This workflow has no check or wait conditions."));
    return;
  }
  state.wf.steps.forEach((step, s) => {
    const box = el("div", { class: "step" });
    box.append(
      el("div", { class: "step-title" }, el("h3", {}, step.label || (step.wait ? "Wait condition" : "Check condition")), el("span", { class: "tag" }, step.wait ? "Wait" : "Check")),
    );
    let conditionIndex = 0;
    step.branches.forEach((branch, b) => {
      const head = branchTitle(step, branch, conditionIndex);
      if (branch.kind === "condition" || branch.kind === "empty" || branch.kind === "unsupported") conditionIndex += 1;
      const wrap = el("div", { class: "branch" }, el("div", { class: "branch-head" }, head));
      const work = state.work.get(`${s}:${b}`);
      if (work && state.wf.editable) {
        wrap.append(renderGroup(work.root, work, true));
      } else if (work) {
        wrap.append(el("p", { class: "readonly" }, summarize(work.original)));
      } else if (branch.kind === "otherwise") {
        wrap.append(el("p", { class: "readonly" }, "Runs when none of the conditions above are true."));
      } else {
        wrap.append(el("p", { class: "readonly" }, `${branch.reason} It is left exactly as it is.`));
      }
      box.append(wrap);
    });
    ui.steps.append(box);
  });
}

function branchTitle(step, branch, n) {
  if (branch.kind === "timeout") return "Timeout";
  if (branch.kind === "otherwise") return "Otherwise";
  if (step.wait) return n === 0 ? "Wait until" : "Or wait until";
  return n === 0 ? "If" : "Otherwise, if";
}

function summarize(expr) {
  if (!expr) return "No condition yet.";
  if (expr.type === "group") return expr.items.map((i) => (i.type === "group" ? `(${summarize(i)})` : summarize(i))).join(` ${expr.op.toUpperCase()} `);
  const field = fieldOf(expr);
  const values = expr.values.map(valueLabel(field)).join(", ");
  return `${entityLabel(expr.entity)}: ${field ? field.label : expr.attribute} ${operatorLabel(expr.operator)}${values ? ` ${values}` : ""}`;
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
  const box = el("div", { class: `group${isRoot ? "" : " nested"}` });
  const head = el("div", { class: "group-head" });
  if (group.items.length > 1 || !isRoot) {
    const op = el("select", { "aria-label": "Join conditions with" }, new Option("All of these (AND)", "And"), new Option("Any of these (OR)", "Or"));
    op.value = group.op;
    op.addEventListener("change", () => {
      group.op = op.value;
      changed(work);
    });
    head.append(op);
  }
  if (!isRoot) {
    head.append(
      el("button", {
        type: "button",
        class: "link",
        textContent: "Remove group",
        onclick: () => {
          removeNode(work.root, group);
          changed(work, true);
        },
      }),
    );
  }
  if (head.childNodes.length) box.append(head);
  if (isRoot && !group.items.length) box.append(el("p", { class: "readonly" }, "No condition yet. Add a row to define one."));
  for (const item of group.items) box.append(item.type === "group" ? renderGroup(item, work, false) : renderClause(item, work));
  box.append(
    el(
      "div",
      { class: "actions" },
      el("button", { type: "button", textContent: "Add row", onclick: () => addClause(group, work) }),
      el("button", {
        type: "button",
        textContent: "Add group",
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
  work.changed = true;
  markDirty();
  if (redraw) renderSteps();
}

function renderClause(clause, work) {
  const row = el("div", { class: "clause" });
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

  row.append(entity, fieldSelect);

  if (clause.attribute) {
    const op = el("select", { "aria-label": "Operator" });
    for (const o of operatorsFor(kind, clause.operator)) op.append(new Option(operatorLabel(o), o));
    op.value = clause.operator;
    op.addEventListener("change", () => {
      const before = valueCount(clause.operator, kind);
      clause.operator = op.value;
      clause.touched = true;
      if (valueCount(op.value, kind) === "none") clause.inputs = [];
      changed(work, before !== valueCount(op.value, kind));
    });
    row.append(op, renderValues(clause, work, field, kind));
  }

  row.append(
    el("button", {
      type: "button",
      class: "icon",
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

function renderValues(clause, work, field, kind) {
  const box = el("span", { class: "values" });
  const count = valueCount(clause.operator, kind);
  if (count === "none") return box;

  // Comparisons with another field are kept as they are until the row is changed.
  if (!clause.touched && clause.values.some((v) => v.kind === "field")) {
    box.append(el("span", { class: "readonly", title: "Compares with another field. Change the row to compare with a value instead." }, clause.values.map(valueLabel(field)).join(", ")));
    return box;
  }

  const touch = (redraw = false) => {
    clause.touched = true;
    changed(work, redraw);
  };

  if (kind === "option" || kind === "boolean") {
    const select = el("select", { multiple: count === "many", "aria-label": "Value" });
    if (count !== "many") select.append(new Option("Select a value", ""));
    for (const o of (field && field.options) || []) select.append(new Option(o.label, String(o.value)));
    const chosen = new Set(clause.inputs.map(String));
    for (const o of select.options) o.selected = chosen.has(o.value);
    select.addEventListener("change", () => {
      clause.inputs = [...select.selectedOptions].map((o) => o.value).filter(Boolean);
      touch();
    });
    box.append(select);
    return box;
  }

  if (kind === "lookup") {
    for (const v of clause.inputs) {
      if (!v) continue;
      box.append(
        el(
          "span",
          { class: "chip" },
          v.name || v.id,
          el("button", {
            type: "button",
            "aria-label": `Remove ${v.name || v.id}`,
            textContent: "✕",
            onclick: () => {
              clause.inputs = clause.inputs.filter((x) => x !== v);
              touch(true);
            },
          }),
        ),
      );
    }
    if (count === "many" || !clause.inputs.length) box.append(lookupSearch(field, (record) => {
      clause.inputs = count === "many" ? [...clause.inputs, record] : [record];
      touch(true);
    }));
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
    if (kind !== "text") input.inputMode = "decimal";
  }
  input.addEventListener("input", () => {
    clause.inputs = [input.value];
    touch();
  });
  box.append(input);
  return box;
}

function lookupSearch(field, onPick) {
  const targets = (field && field.targets) || [];
  const wrap = el("span", { class: "values" });
  const target = el("select", { "aria-label": "Table" });
  for (const t of targets) target.append(new Option(t, t));
  if (targets.length > 1) wrap.append(target);
  const input = el("input", { type: "search", placeholder: "Search records", "aria-label": "Search records" });
  const results = el("select", { "aria-label": "Matching records", hidden: true });
  let timer = null;
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try {
        const rows = await searchRecords(target.value || targets[0], input.value);
        results.replaceChildren(new Option(rows.length ? `${rows.length} found: pick one` : "No matches", ""));
        for (const r of rows) results.append(new Option(r.name || r.id, JSON.stringify(r)));
        results.hidden = false;
      } catch (error) {
        setStatus(error.message, true);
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
        setStatus("A condition can't be empty. Add a row, or remove the condition step in the classic designer.", true);
      }
      continue;
    }
    if (!work.original || JSON.stringify(normalize(expr)) !== JSON.stringify(normalize(work.original))) edits.push({ step, branch, expr });
  }
  if (invalid) {
    renderSteps();
    if (!ui.status.textContent) setStatus("Some rows need a field, an operator or a value. They are marked below.", true);
    return;
  }

  const changes = {};
  if (edits.length) changes.xaml = applyEdits(row.xaml, edits);
  const trigger = formatTriggerList(state.trigger);
  if (!sameTriggerList(trigger, row.triggeronupdateattributelist)) {
    if (ui.triggerOn.checked && !trigger) {
      setStatus("Pick at least one column for Record fields change, or clear that option.", true);
      return;
    }
    changes.triggeronupdateattributelist = trigger;
  }
  if (!Object.keys(changes).length) {
    state.dirty = false;
    setBusy(false, "Nothing to save.");
    return;
  }

  setBusy(true);
  try {
    const result = await saveWorkflow(workflowApi, row.workflowid, row, changes, (t) => setStatus(t));
    state.dirty = false;
    await openWorkflow(row.workflowid);
    setStatus(result.reactivated ? "Saved and activated again." : "Saved. The workflow is a draft, so activate it when you're ready.");
  } catch (error) {
    setBusy(false);
    if (error instanceof ConflictError) setStatus(error.message, true);
    else throw error;
  }
}

ui.discard.addEventListener("click", () =>
  guarded(async () => {
    state.dirty = false;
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
