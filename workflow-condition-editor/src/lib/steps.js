// Reads every step of a classic workflow into an outline, for display only.
//
// The condition editor only ever rewrites the evaluation activities of a condition
// branch (see xaml.js). Everything here is read-only: it describes the steps so
// people can see what each branch does, in the order the designer shows them.
//
// How the designer stores the steps it can add (verified against ~100 real workflows):
//
//   Create record    Sequence "CreateStepN: desc"
//                      EvaluateExpression / GetEntityProperty -> variables
//                      SetEntityProperty Attribute=... Value=[var] (one per field)
//                      CreateEntity EntityName=table
//   Update record    Sequence "UpdateStepN: desc", same as Create but UpdateEntity,
//                      whose Entity says which record: CreatedEntities("primaryEntity#Temp"),
//                      CreatedEntities("related_<lookup>#<table>#Temp") or a record created earlier
//   Send email       Sequence "SendEmailStepN: desc", fields of an email, then SendEmail
//   Assign record    Sequence "AssignStepN: desc", builds an EntityReference, then AssignEntity
//   Change status    SetState "SetStateStepN: desc" with State and Status literals
//   Stop workflow    Sequence "StopWorkflowStepN: desc", TerminateWorkflow with Succeeded or Canceled
//   Child workflow   Sequence "ChildWorkflowStepN: desc", StartChildWorkflow WorkflowId=...
//   Custom step      Composite "CustomActivityStepN: desc" around an ActivityReference
//                      whose AssemblyQualifiedName is the custom activity's class
//   Perform action   Composite "InvokeSdkMessageStepN: desc"
//   Conditions       ConditionSequence (see xaml.js); each branch's Then is a Composite
//                      holding the steps above, nested to any depth.

import { elements, activityName, keyed, bracketVar, WPT, parseVbArray, decodeText } from "./xaml.js";

const BUILT_IN = "Microsoft.Crm.Workflow.Activities.";

export const StepTitles = Object.freeze({
  Create: "Create record",
  Update: "Update record",
  Assign: "Assign record",
  SetState: "Change status",
  SendEmail: "Send email",
  StopWorkflow: "Stop workflow",
  ChildWorkflow: "Start child workflow",
  CustomActivity: "Custom step",
  InvokeSdkMessage: "Perform action",
  Stage: "Stage",
});

/** "UpdateStep3: Mark parent" -> { kind: "Update", number: 3, description: "Mark parent" }. */
export function parseStepName(displayName) {
  const m = /^([A-Za-z]+?)Step(\d+)(?::\s*([\s\S]*))?$/.exec(String(displayName || "").trim());
  if (!m) return null;
  return { kind: m[1], number: Number(m[2]), description: decodeText(m[3] || "").trim() };
}

/**
 * Builds the outline from readWorkflow(xaml)'s result.
 * Returns Node[] where Node is one of
 *   { type: "condition", step, label, wait, branches: [{ branch, steps: Node[] }] }
 *       step and branch are indexes into wf.steps / step.branches, so the editor
 *       can put its condition editor in place.
 *   { type: "stage", number, description, steps: Node[] }
 *   { type: "action", kind, title, number, description, table, target, fields, details }
 *       target: Target (see describeTarget); fields: [{ attribute, value: Value }]
 *       details: [{ label, value: Value }]
 * Value is one of the condition values from xaml.js ({ kind: "literal" | "lookup" | "field" })
 * or { kind: "firstOf", items }, { kind: "expression", op, items }, { kind: "unknown", text }.
 */
export function readOutline(wf) {
  const root = wf.doc.documentElement;
  const body = elements(root).find((c) => c.localName === "Workflow");
  if (!body) return [];
  const stepIndex = new Map(wf.steps.map((s) => [s.element, s.index]));
  return walk(elements(body), { wf, stepIndex });
}

function walk(children, ctx) {
  const nodes = [];
  for (const child of children) {
    const node = readNode(child, ctx);
    if (Array.isArray(node)) nodes.push(...node);
    else if (node) nodes.push(node);
  }
  return nodes;
}

function collection(el, key) {
  return keyed(el, "Properties").get(key) || null;
}

function readNode(el, ctx) {
  const name = activityName(el);
  if (name === "ConditionSequence") return readCondition(el, ctx);
  const step = parseStepName(el.getAttribute("DisplayName"));

  if (name === "Composite") {
    const activities = collection(el, "Activities");
    const kids = activities ? elements(activities) : [];
    if (step && step.kind === "CustomActivity") return readCustom(el, step, kids);
    if (step && step.kind === "InvokeSdkMessage") return action(step, { details: [] });
    const steps = walk(kids, ctx);
    if (step && step.kind === "Stage") return { type: "stage", number: step.number, description: step.description, steps };
    return steps;
  }
  if (el.localName === "Sequence" && step) return readSequence(el, step);
  if (el.localName === "SetState" && step) return readSetState(el, step);
  if (el.localName === "Sequence" || el.localName === "Parallel") return walk(elements(el).filter((c) => !c.localName.includes(".")), ctx);
  return null; // Persist, Assign, Postpone and other plumbing
}

function readCondition(el, ctx) {
  const index = ctx.stepIndex.get(el);
  const step = ctx.wf.steps[index];
  const activities = collection(el, "Activities");
  const branchEls = activities ? elements(activities).filter((c) => activityName(c) === "ConditionBranch") : [];
  const branches = branchEls.map((b, i) => {
    const then = collection(b, "Then");
    const otherwise = collection(b, "Else");
    const steps = [];
    if (then && then.localName !== "Null") steps.push(...walk([then], ctx));
    if (otherwise && otherwise.localName !== "Null") steps.push(...walk([otherwise], ctx));
    return { branch: i, steps };
  });
  return { type: "condition", step: index, label: step ? step.label : "", wait: step ? step.wait : false, branches };
}

function action(step, extra) {
  return {
    type: "action",
    kind: step.kind,
    title: StepTitles[step.kind] || splitWords(step.kind),
    number: step.number,
    description: step.description,
    table: null,
    target: null,
    fields: [],
    details: [],
    ...extra,
  };
}

const splitWords = (s) => s.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase());

// ---------------------------------------------------------------- values

/** Every variable produced inside a step, so SetEntityProperty values can be traced. */
function producers(el) {
  const map = new Map();
  for (const node of el.getElementsByTagName("*")) {
    const name = activityName(node);
    let out = null;
    if (name === "GetEntityProperty") out = bracketVar(node.getAttribute("Value"));
    else if (name === "EvaluateExpression" || name === "ConvertCrmXrmTypes") {
      const r = keyed(node, "Arguments").get("Result");
      out = r && bracketVar(r.textContent);
    }
    if (out && !map.has(out)) map.set(out, node);
  }
  return map;
}

/** "[Var]" or "[DirectCast(Var, Type)]" -> "Var". */
export function varOf(text) {
  const t = String(text || "").trim();
  const plain = bracketVar(t);
  if (plain) return plain;
  const m = /^\[DirectCast\(([A-Za-z_][A-Za-z0-9_]*),[^\]]*\)\]$/.exec(t);
  return m ? m[1] : null;
}

function resolve(name, made, depth = 0) {
  if (!name) return { kind: "unknown", text: "" };
  const el = made.get(name);
  if (!el || depth > 20) return { kind: "unknown", text: name };
  const kind = activityName(el);
  if (kind === "GetEntityProperty") {
    return { kind: "field", entity: el.getAttribute("Entity"), table: el.getAttribute("EntityName"), attribute: el.getAttribute("Attribute") };
  }
  const a = keyed(el, "Arguments");
  if (kind === "ConvertCrmXrmTypes") return resolve(varOf(a.get("Value") && a.get("Value").textContent), made, depth + 1);

  const op = (a.get("ExpressionOperator") && a.get("ExpressionOperator").textContent.trim()) || "";
  const params = a.get("Parameters");
  let tokens = [];
  try {
    if (params && params.localName !== "Null" && params.textContent.trim()) tokens = parseVbArray(params.textContent);
  } catch {
    return { kind: "unknown", text: params.textContent.trim() };
  }
  if (op === "CreateCrmType") return literal(tokens, made, depth);
  const items = tokens.map((t) => (t.str !== undefined ? { kind: "literal", type: "String", args: [t.str] } : t.id.startsWith(WPT) ? { kind: "unknown", text: t.id.slice(WPT.length) } : resolve(t.id, made, depth + 1)));
  if (op === "SelectFirstNonNull") return items.length === 1 ? items[0] : { kind: "firstOf", items };
  return { kind: "expression", op, items };
}

function literal(tokens, made, depth) {
  const type = tokens[0] && tokens[0].id && tokens[0].id.startsWith(WPT) ? tokens[0].id.slice(WPT.length) : "";
  if (type === "EntityReference") {
    // { EntityReference, "table", "name", <guid variable>, "Lookup" }
    // The Assign step wraps that once more: { EntityReference, <reference variable>, "Owner" }.
    if (tokens[1] && tokens[1].id) return resolve(tokens[1].id, made, depth + 1);
    const [, table, label, idVar] = tokens;
    const id = idVar && idVar.id ? resolve(idVar.id, made, depth + 1) : null;
    return { kind: "lookup", table: table && table.str, name: label && label.str, id: id && id.kind === "literal" ? id.args[0] : "" };
  }
  return { kind: "literal", type, args: tokens.slice(1).map((t) => (t.str !== undefined ? t.str : t.id)) };
}

// ---------------------------------------------------------------- targets

/**
 * Which record a step works on, from an Entity expression:
 *   { kind: "primary", entity }                      the record the workflow runs on
 *   { kind: "related", entity, lookup, table }       a record its lookup points to
 *   { kind: "created", number }                      a record created by step N
 *   { kind: "other", text }
 * entity is the InputEntities(...) form the condition editor uses, so labels match.
 */
export function describeTarget(expr) {
  const m = /^\[(?:InputEntities|CreatedEntities)\("([^"]+)"\)(?:\.Id)?\]$/.exec(String(expr || "").trim());
  if (!m) return { kind: "other", text: expr || "" };
  const key = m[1].replace(/#Temp$/, "");
  if (key === "primaryEntity") return { kind: "primary", entity: '[InputEntities("primaryEntity")]' };
  const r = /^related_([a-z0-9_]+)#([a-z0-9_]+)$/i.exec(key);
  if (r) return { kind: "related", entity: `[InputEntities("${key}")]`, lookup: r[1], table: r[2] };
  const c = /^([A-Za-z]+)Step(\d+)_localParameter$/.exec(key);
  if (c) return { kind: "created", number: Number(c[2]), step: c[1] };
  return { kind: "other", text: key };
}

// ---------------------------------------------------------------- steps

function readSequence(el, step) {
  const made = producers(el);
  const kids = elements(el);
  const find = (local) => kids.find((c) => c.localName === local) || null;
  const fields = (entityExpr) =>
    kids
      .filter((c) => c.localName === "SetEntityProperty" && (!entityExpr || c.getAttribute("Entity") === entityExpr))
      .map((c) => ({ attribute: c.getAttribute("Attribute"), table: c.getAttribute("EntityName"), value: resolve(varOf(c.getAttribute("Value")), made) }));

  switch (step.kind) {
    case "Create":
    case "Update":
    case "SendEmail": {
      const last = find(step.kind === "Create" ? "CreateEntity" : step.kind === "Update" ? "UpdateEntity" : "SendEmail");
      if (!last) break;
      const entity = last.getAttribute("Entity");
      const table = last.getAttribute("EntityName") || (step.kind === "SendEmail" ? "email" : null);
      return action(step, { table, target: step.kind === "Update" ? describeTarget(entity) : null, fields: fields(entity) });
    }
    case "Assign": {
      const assign = find("AssignEntity");
      if (!assign) break;
      return action(step, {
        table: assign.getAttribute("EntityName"),
        target: describeTarget(assign.getAttribute("Entity")),
        details: [{ label: "New owner", value: resolve(varOf(assign.getAttribute("Owner")), made) }],
      });
    }
    case "StopWorkflow": {
      const stop = find("TerminateWorkflow");
      if (!stop) break;
      const status = /OperationStatus\.(\w+)/.exec(stop.getAttribute("Exception") || "");
      const details = [{ label: "Status", value: { kind: "literal", type: "String", args: [status && status[1] === "Succeeded" ? "Succeeded" : "Canceled"], plain: true } }];
      const reason = resolve(varOf(stop.getAttribute("Reason")), made);
      if (!(reason.kind === "literal" && !reason.args[0])) details.push({ label: "Message", value: reason });
      return action(step, { details });
    }
    case "ChildWorkflow": {
      const child = find("StartChildWorkflow");
      if (!child) break;
      return action(step, {
        table: child.getAttribute("EntityName"),
        target: describeTarget(child.getAttribute("EntityId")),
        details: [{ label: "Workflow id", value: { kind: "literal", type: "String", args: [child.getAttribute("WorkflowId") || ""], plain: true } }],
        workflowId: child.getAttribute("WorkflowId") || "",
      });
    }
    default:
      break;
  }
  // A step we don't describe in detail: still show it, with any fields it sets.
  return action(step, { fields: fields(null) });
}

function readSetState(el, step) {
  const option = (suffix) => {
    const p = elements(el).find((c) => c.localName === `SetState.${suffix}`);
    const o = p && Array.from(p.getElementsByTagNameNS("*", "OptionSetValue")).find((x) => x.hasAttribute("Value"));
    return o ? o.getAttribute("Value") : null;
  };
  const table = el.getAttribute("EntityName");
  const details = [];
  const state = option("State");
  const status = option("Status");
  if (state !== null) details.push({ label: "Status", attribute: "statecode", value: { kind: "literal", type: "OptionSetValue", args: [state] } });
  if (status !== null) details.push({ label: "Status reason", attribute: "statuscode", value: { kind: "literal", type: "OptionSetValue", args: [status] } });
  return action(step, { table, target: describeTarget(el.getAttribute("Entity")), details });
}

function readCustom(el, step, kids) {
  const made = producers(el);
  const custom = kids.find((c) => c.localName === "ActivityReference" && !(c.getAttribute("AssemblyQualifiedName") || "").startsWith(BUILT_IN));
  if (!custom) return action(step, {});
  const aqn = custom.getAttribute("AssemblyQualifiedName") || "";
  const [className, assembly] = aqn.split(",").map((s) => s.trim());
  const args = keyed(custom, "Arguments");
  const inputs = [];
  const outputs = [];
  for (const [key, arg] of args) {
    if (arg.localName === "OutArgument") outputs.push(key);
    else if (arg.localName === "InArgument") inputs.push({ attribute: key, value: resolve(varOf(arg.textContent), made) });
  }
  return action(step, {
    fields: inputs,
    details: [
      { label: "Activity", value: { kind: "literal", type: "String", args: [className + (assembly ? ` (${assembly})` : "")], plain: true } },
      ...(outputs.length ? [{ label: "Outputs", value: { kind: "literal", type: "String", args: [outputs.join(", ")], plain: true } }] : []),
    ],
    className,
  });
}

/** Every table an outline refers to, so the page can load labels for them. */
export function tablesInOutline(nodes, into = new Set()) {
  for (const n of nodes) {
    if (n.type === "condition") n.branches.forEach((b) => tablesInOutline(b.steps, into));
    else if (n.type === "stage") tablesInOutline(n.steps, into);
    else {
      if (n.table) into.add(n.table);
      if (n.target && n.target.table) into.add(n.target.table);
      const add = (v) => {
        if (!v) return;
        if (v.kind === "field" || v.kind === "lookup") v.table && into.add(v.table);
        if (v.items) v.items.forEach(add);
      };
      n.fields.forEach((f) => add(f.value));
      n.details.forEach((d) => add(d.value));
    }
  }
  return into;
}

