// Reads and writes the conditions inside a classic workflow's XAML.
//
// Pure functions over DOM documents: they use only DOMParser and XMLSerializer
// (no XSLT), so they run in Chrome 158+ / Edge 159+ and in Node tests with jsdom.
//
// How the classic designer stores a "Check condition" or "Wait condition" step
// (verified against about 100 real classic workflows exported from Dataverse):
//
//   ConditionSequence  (Wait = False for check conditions, True for wait conditions)
//     Variables:  ConditionBranchStepN_condition, ConditionBranchStepN_1, _2, ...
//     Activities: for each branch ("If", then each "Otherwise, if", then "Otherwise"):
//       - the activities that evaluate the branch's condition:
//           GetEntityProperty            reads a field into a variable
//           EvaluateExpression           builds a literal value (CreateCrmType)
//           EvaluateCondition            field <operator> values -> Boolean variable
//           EvaluateLogicalCondition     Boolean And/Or Boolean -> Boolean variable
//       - ConditionBranch, whose Condition argument is [ConditionBranchStepN_condition]
//         and whose "Then" holds the steps to run.
//
// Clauses joined with And/Or are a left fold: ((a Or b) And c). Variables are numbered
// in a fixed order (see writeExpression) and this module numbers them the same way, so
// a branch we rewrite looks like one the designer saved.
//
// Only the evaluation activities and the branch's own variables are ever rewritten.
// Everything else in the document, including the steps inside each branch, is kept
// node for node.

export const XAML_NS = "http://schemas.microsoft.com/winfx/2006/xaml";
const ACTIVITY_PREFIX = "Microsoft.Crm.Workflow.Activities.";
const REQUIRED_PREFIXES = ["x", "s", "sco", "mxs", "mxsq", "mxswa"];

/** WorkflowPropertyType values we can write, with the .NET type the designer gives each. */
export const LiteralTypes = Object.freeze({
  String: "x:String",
  OptionSetValue: "mxs:OptionSetValue",
  Boolean: "x:Boolean",
  Integer: "x:Int32",
  Decimal: "x:Decimal",
  Float: "x:Double",
  Money: "mxs:Money",
  DateTime: "s:DateTime",
});

// ---------------------------------------------------------------- small helpers

const elements = (node) => Array.from(node.childNodes).filter((n) => n.nodeType === 1);
const xKey = (el) => el.getAttributeNS(XAML_NS, "Key") || el.getAttribute("x:Key");

function activityName(el) {
  if (el.localName !== "ActivityReference") return el.localName;
  const aqn = el.getAttribute("AssemblyQualifiedName") || "";
  return aqn.startsWith(ACTIVITY_PREFIX) ? aqn.slice(ACTIVITY_PREFIX.length).split(",")[0] : aqn.split(",")[0];
}

/** The <X.Arguments> or <X.Properties> child of an activity. */
function part(el, suffix) {
  return elements(el).find((c) => c.localName === `${el.localName}.${suffix}`) || null;
}

/** Keyed children (x:Key) of an activity's Arguments or Properties, as a Map. */
function keyed(el, suffix) {
  const map = new Map();
  const p = part(el, suffix);
  if (p) for (const c of elements(p)) if (xKey(c)) map.set(xKey(c), c);
  return map;
}

/** "[Name]" -> "Name"; anything else -> null. */
function bracketVar(text) {
  const m = /^\[([A-Za-z_][A-Za-z0-9_]*)\]$/.exec(String(text || "").trim());
  return m ? m[1] : null;
}

function referenceLiteral(argEl) {
  const lit = argEl && Array.from(argEl.getElementsByTagNameNS("*", "ReferenceLiteral"))[0];
  if (!lit) return null;
  return lit.getAttribute("Value") || null;
}

// ---------------------------------------------------------------- VB array literals

/**
 * Parses the designer's argument arrays, e.g.
 *   [New Object() { Microsoft.Xrm.Sdk.Workflow.WorkflowPropertyType.OptionSetValue, "1", "Picklist" }]
 * into tokens: { str } for VB strings ("" is an escaped quote), { id } for names.
 */
export function parseVbArray(text) {
  const m = /^\[New Object\(\) \{(.*)\}\]$/s.exec(String(text || "").trim());
  if (!m) throw new Error(`Unexpected argument list: ${text}`);
  const tokens = [];
  const src = m[1];
  const re = /\s*(?:"((?:[^"]|"")*)"|([A-Za-z_][A-Za-z0-9_.]*))\s*(,|$)/gy;
  let pos = 0;
  if (!src.trim()) return tokens;
  while (pos < src.length) {
    re.lastIndex = pos;
    const t = re.exec(src);
    if (!t) throw new Error(`Unexpected argument list: ${text}`);
    tokens.push(t[1] !== undefined ? { str: t[1].replace(/""/g, '"') } : { id: t[2] });
    pos = re.lastIndex;
    if (t[3] === "") break;
  }
  return tokens;
}

const vbString = (s) => `"${String(s).replace(/"/g, '""')}"`;
const vbArray = (items) => `[New Object() { ${items.join(", ")} }]`;
const WPT = "Microsoft.Xrm.Sdk.Workflow.WorkflowPropertyType.";

// ---------------------------------------------------------------- text values

/**
 * The designer HTML-encodes some characters inside literal strings (a comma is
 * stored as &#44;, an apostrophe as &#39;). These two turn that into plain text and back.
 */
export function decodeText(s) {
  return String(s ?? "")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function encodeText(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/,/g, "&#44;")
    .replace(/\u00a0/g, "&#160;");
}

// ---------------------------------------------------------------- entities

/** Describes a GetEntityProperty Entity expression for display. */
export function describeEntityRef(expr) {
  const m = /^\[InputEntities\("([^"]+)"\)\]$/.exec(expr || "");
  if (!m) return { kind: "other", label: expr };
  if (m[1] === "primaryEntity") return { kind: "primary", key: m[1] };
  const r = /^related_([a-z0-9_]+)#([a-z0-9_]+)$/i.exec(m[1]);
  if (r) return { kind: "related", key: m[1], lookup: r[1], table: r[2] };
  return { kind: "other", key: m[1], label: m[1] };
}

export const primaryEntityExpr = () => '[InputEntities("primaryEntity")]';
export function relatedEntityExpr(lookupAttribute, table) {
  if (!/^[a-z0-9_]+$/i.test(lookupAttribute) || !/^[a-z0-9_]+$/i.test(table)) throw new Error("Unknown related table.");
  return `[InputEntities("related_${lookupAttribute}#${table}")]`;
}

// ---------------------------------------------------------------- namespaces

/**
 * Workflow XAML declares CLR namespaces such as
 *   xmlns:mva="clr-namespace:Microsoft.VisualBasic.Activities;assembly=System.Activities, Version=4.0.0.0, ..."
 * Those values contain spaces, so they aren't valid URIs. Older browser XML parsers
 * accepted that; newer ones (Edge and WebView2 from late 2026) refuse the whole
 * document. So before parsing, spaces in namespace declarations become %20, and the
 * original text is put back when writing. Returns { text, restore } where restore maps
 * each changed value back to the original.
 */
export function escapeNamespaces(xmlText) {
  const restore = new Map();
  const text = String(xmlText).replace(/(\sxmlns(?::[A-Za-z_][\w.-]*)?\s*=\s*)(["'])([^"']*)\2/g, (all, head, quote, value) => {
    if (!value.includes(" ")) return all;
    const safe = value.replace(/ /g, "%20");
    restore.set(safe, value);
    return `${head}${quote}${safe}${quote}`;
  });
  return { text, restore };
}

export function restoreNamespaces(xmlText, restore) {
  if (!restore || !restore.size) return xmlText;
  return String(xmlText).replace(/(\sxmlns(?::[A-Za-z_][\w.-]*)?\s*=\s*)(["'])([^"']*)\2/g, (all, head, quote, value) =>
    restore.has(value) ? `${head}${quote}${restore.get(value)}${quote}` : all,
  );
}

// ---------------------------------------------------------------- reading

/**
 * Parses workflow XAML. Returns { doc, steps, editable, problem }.
 * steps: one per ConditionSequence, in document order:
 *   { index, element, displayName, wait, branches: [Branch] }
 * Branch:
 *   { index, element, name, label, kind, expr, reason, evals }
 *   kind: "condition" (editable), "empty" (no condition yet; editable),
 *         "otherwise" (the final Otherwise branch), "timeout" (wait timeout),
 *         "unsupported" (shown read-only, with reason)
 */
export function readWorkflow(xaml) {
  const original = String(xaml ?? "").replace(/^\uFEFF/, "");
  if (!original.trim()) throw new Error("Dataverse returned an empty definition for this workflow, so there's nothing to edit.");
  const { text, restore } = escapeNamespaces(original);
  const doc = new DOMParser().parseFromString(text, "application/xml");
  const error = doc.getElementsByTagName("parsererror")[0];
  if (error) {
    const detail = (error.textContent || "").replace(/\s+/g, " ").trim().slice(0, 240);
    throw new Error(`The workflow definition isn't valid XAML (${original.length} characters, starting "${original.slice(0, 40)}"). The parser said: ${detail}`);
  }
  if (!doc.documentElement || doc.documentElement.localName !== "Activity") {
    throw new Error(`The workflow definition isn't classic workflow XAML: its root element is <${doc.documentElement ? doc.documentElement.nodeName : "none"}>, not <Activity>.`);
  }
  const root = doc.documentElement;
  const missing = REQUIRED_PREFIXES.filter((p) => !root.lookupNamespaceURI(p));
  const problem = missing.length ? `The XAML doesn't declare the namespaces the designer uses (${missing.join(", ")}), so it can only be viewed.` : null;

  const steps = [];
  const all = Array.from(doc.getElementsByTagNameNS("*", "ActivityReference")).filter((el) => activityName(el) === "ConditionSequence");
  all.forEach((element, index) => steps.push(readStep(element, index)));
  return { doc, steps, editable: !problem, problem, restore };
}

function readStep(element, index) {
  const args = keyed(element, "Arguments");
  const props = keyed(element, "Properties");
  const wait = (args.get("Wait") && args.get("Wait").textContent.trim()) === "True";
  const activities = props.get("Activities");
  const branches = [];
  let pending = [];
  if (activities) {
    for (const child of elements(activities)) {
      if (activityName(child) === "ConditionBranch") {
        branches.push(readBranch(child, pending, branches.length));
        pending = [];
      } else {
        pending.push(child);
      }
    }
  }
  const displayName = element.getAttribute("DisplayName") || "";
  return { index, element, displayName, label: stepLabel(displayName), wait, branches, variables: props.get("Variables") || null };
}

/** "ConditionStep4: Number >= Maximum" -> "Number >= Maximum"; "ConditionStep1" -> "". */
function stepLabel(displayName) {
  const m = /^[A-Za-z]+Step\d+:?\s*(.*)$/s.exec(displayName);
  return m ? m[1] : displayName;
}

function readBranch(element, evals, index) {
  const name = element.getAttribute("DisplayName") || "";
  const args = keyed(element, "Arguments");
  const props = keyed(element, "Properties");
  const description = props.get("Description") && props.get("Description").localName === "String" ? props.get("Description").textContent : "";
  const conditionVar = bracketVar(args.get("Condition") && args.get("Condition").textContent);
  const branch = { index, element, name, description, kind: "unsupported", expr: null, reason: "", evals, conditionVar };

  if (/^WaitTimeoutStep\d+$/.test(name)) return { ...branch, kind: "timeout", reason: "Wait timeouts can't be edited here." };
  if (!/^[A-Za-z]+Step\d+$/.test(name)) return { ...branch, reason: "This branch isn't laid out the way the designer saves it." };

  if (conditionVar !== `${name}_condition`) {
    // The designer's final "Otherwise" branch has Condition="[True]" and no real test.
    return { ...branch, kind: "otherwise", reason: "" };
  }
  if (!evals.length) return { ...branch, kind: "empty" };
  try {
    const expr = parseEvaluation(name, evals, conditionVar);
    return { ...branch, kind: "condition", expr };
  } catch (error) {
    return { ...branch, reason: error.message };
  }
}

/** Builds the expression tree for one branch from its evaluation activities. */
function parseEvaluation(name, evals, conditionVar) {
  const producers = new Map();
  for (const el of evals) {
    const kind = activityName(el);
    let out = null;
    if (kind === "GetEntityProperty") out = bracketVar(el.getAttribute("Value"));
    else if (["EvaluateExpression", "EvaluateCondition", "EvaluateLogicalCondition"].includes(kind)) {
      const r = keyed(el, "Arguments").get("Result");
      out = r && bracketVar(r.textContent);
    } else {
      throw new Error(`The condition uses a ${kind} step, which this editor can't change.`);
    }
    if (!out) throw new Error("The condition has a step with no result.");
    if (!out.startsWith(`${name}_`)) throw new Error("The condition uses values from other steps, which this editor can't change.");
    if (producers.has(out)) throw new Error("The condition writes the same variable twice.");
    producers.set(out, el);
  }
  const used = new Set();
  const take = (v) => {
    const el = producers.get(v);
    if (!el) throw new Error(`The condition uses ${v}, which comes from outside the condition. This editor can't change it.`);
    if (used.has(v)) throw new Error("The condition reuses a value, which this editor can't change.");
    used.add(v);
    return el;
  };

  const readBool = (v) => {
    const el = take(v);
    const kind = activityName(el);
    const a = keyed(el, "Arguments");
    if (kind === "EvaluateLogicalCondition") {
      const op = a.get("LogicalOperator").textContent.trim();
      if (op !== "And" && op !== "Or") throw new Error(`Unknown logical operator ${op}.`);
      return { type: "logical", op, left: readBool(bracketVar(a.get("LeftOperand").textContent)), right: readBool(bracketVar(a.get("RightOperand").textContent)) };
    }
    if (kind !== "EvaluateCondition") throw new Error("Unexpected step in the condition.");
    const operator = a.get("ConditionOperator").textContent.trim();
    const operandVar = bracketVar(a.get("Operand") && a.get("Operand").textContent);
    const operand = take(operandVar);
    if (activityName(operand) !== "GetEntityProperty") throw new Error("The condition tests a value from an earlier step, which this editor can't change.");
    const params = a.get("Parameters");
    let values = [];
    if (params && params.localName !== "Null") values = parseVbArray(params.textContent).map((t) => {
      if (!t.id || t.id.includes(".")) throw new Error("Unexpected value in the condition.");
      return readValue(t.id);
    });
    return { type: "clause", ...readGet(operand), operator, values };
  };

  const readGet = (el) => {
    if (referenceLiteral(el)) throw new Error("The condition converts a field to another type, which this editor can't change.");
    return { entity: el.getAttribute("Entity"), table: el.getAttribute("EntityName"), attribute: el.getAttribute("Attribute") };
  };

  const readValue = (v) => {
    const el = take(v);
    const kind = activityName(el);
    if (kind === "GetEntityProperty") return { kind: "field", ...readGet(el) };
    if (kind !== "EvaluateExpression") throw new Error("Unexpected value in the condition.");
    const a = keyed(el, "Arguments");
    if (a.get("ExpressionOperator").textContent.trim() !== "CreateCrmType") throw new Error("The condition uses a calculated value, which this editor can't change.");
    const tokens = parseVbArray(a.get("Parameters").textContent);
    const type = tokens[0] && tokens[0].id && tokens[0].id.startsWith(WPT) ? tokens[0].id.slice(WPT.length) : null;
    const targetType = referenceLiteral(a.get("TargetType"));
    if (type === "EntityReference") {
      // { EntityReference, "table", "name", <guid variable>, "Lookup" }
      const [, table, label, idVar, tail] = tokens;
      if (tokens.length !== 5 || !table.str || label.str === undefined || !idVar.id || !tail.str) throw new Error("Unexpected lookup value in the condition.");
      const g = take(idVar.id);
      const ga = keyed(g, "Arguments");
      const gt = parseVbArray(ga.get("Parameters").textContent);
      if (activityName(g) !== "EvaluateExpression" || !gt[0] || gt[0].id !== `${WPT}Guid` || gt.length !== 3) throw new Error("Unexpected lookup value in the condition.");
      return { kind: "lookup", table: table.str, name: label.str, id: gt[1].str, idLabel: gt[2].str, tail: tail.str, targetType };
    }
    if (!type || !LiteralTypes[type] || tokens.slice(1).some((t) => t.str === undefined)) throw new Error(`The condition uses a ${type || "calculated"} value, which this editor can't change.`);
    return { kind: "literal", type, args: tokens.slice(1).map((t) => t.str), targetType };
  };

  const tree = readBool(conditionVar);
  if (used.size !== producers.size) throw new Error("The condition has extra steps this editor doesn't understand.");
  return toGroups(tree);
}

/** Binary And/Or tree -> groups with lists of items (left-nested runs of one operator are flattened). */
export function toGroups(node) {
  if (node.type !== "logical") return node;
  const left = toGroups(node.left);
  const items = left.type === "group" && left.op === node.op && !left.nested ? [...left.items] : [left];
  const right = toGroups(node.right);
  items.push(right.type === "group" ? { ...right, nested: true } : right);
  return { type: "group", op: node.op, items };
}

/** Groups -> binary tree (left fold), the shape the designer writes. */
export function toBinary(node) {
  if (node.type !== "group") return node;
  if (!node.items.length) throw new Error("A group has no conditions.");
  return node.items.map(toBinary).reduce((left, right) => ({ type: "logical", op: node.op, left, right }));
}

// ---------------------------------------------------------------- writing

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Writes the evaluation activities and variables for one branch.
 * Returns { activities: [xml string], variables: [{ name, bool }] }.
 *
 * Numbering, matching the designer: the branch's result is NAME_condition; every
 * other variable is NAME_1, NAME_2, ... handed out depth first: an And/Or takes a
 * number for its left side, writes the left side, then takes one for its right side.
 * A clause takes one for the field, then one per value (and a lookup value takes
 * one more for its ID). Activities come out in the order the values are needed.
 */
export function writeExpression(name, expr, version) {
  const aqn = (activity) => `${ACTIVITY_PREFIX}${activity}, Microsoft.Crm.Workflow, ${version}`;
  const variables = [{ name: `${name}_condition`, bool: true }];
  const activities = [];
  let next = 1;
  const alloc = (bool) => {
    const v = `${name}_${next++}`;
    variables.push({ name: v, bool });
    return v;
  };

  const get = (ref, out) =>
    `<mxswa:GetEntityProperty Attribute="${xml(ref.attribute)}" Entity="${xml(ref.entity)}" EntityName="${xml(ref.table)}" Value="[${out}]">
  <mxswa:GetEntityProperty.TargetType>
    <InArgument x:TypeArguments="s:Type">
      <mxswa:ReferenceLiteral x:TypeArguments="s:Type">
        <x:Null />
      </mxswa:ReferenceLiteral>
    </InArgument>
  </mxswa:GetEntityProperty.TargetType>
</mxswa:GetEntityProperty>`;

  const create = (params, targetType, out) =>
    `<mxswa:ActivityReference AssemblyQualifiedName="${aqn("EvaluateExpression")}" DisplayName="EvaluateExpression">
  <mxswa:ActivityReference.Arguments>
    <InArgument x:TypeArguments="x:String" x:Key="ExpressionOperator">CreateCrmType</InArgument>
    <InArgument x:TypeArguments="s:Object[]" x:Key="Parameters">${xml(vbArray(params))}</InArgument>
    <InArgument x:TypeArguments="s:Type" x:Key="TargetType">
${
  targetType
    ? `      <mxswa:ReferenceLiteral x:TypeArguments="s:Type" Value="${xml(targetType)}" />`
    : `      <mxswa:ReferenceLiteral x:TypeArguments="s:Type">
        <x:Null />
      </mxswa:ReferenceLiteral>`
}
    </InArgument>
    <OutArgument x:TypeArguments="x:Object" x:Key="Result">[${out}]</OutArgument>
  </mxswa:ActivityReference.Arguments>
</mxswa:ActivityReference>`;

  const value = (v) => {
    const out = alloc(false);
    if (v.kind === "field") {
      activities.push(get(v, out));
    } else if (v.kind === "lookup") {
      const idVar = alloc(false);
      activities.push(create([`${WPT}Guid`, vbString(v.id), vbString(v.idLabel || "UniqueIdentifier")], "s:Guid", idVar));
      activities.push(create([`${WPT}EntityReference`, vbString(v.table), vbString(v.name), idVar, vbString(v.tail || "Lookup")], v.targetType || null, out));
    } else if (v.kind === "literal") {
      if (!LiteralTypes[v.type]) throw new Error(`Can't write a ${v.type} value.`);
      activities.push(create([`${WPT}${v.type}`, ...v.args.map(vbString)], v.targetType || LiteralTypes[v.type], out));
    } else {
      throw new Error("Unknown value.");
    }
    return out;
  };

  const bool = (node, out) => {
    if (node.type === "logical") {
      const left = alloc(true);
      bool(node.left, left);
      const right = alloc(true);
      bool(node.right, right);
      activities.push(`<mxswa:ActivityReference AssemblyQualifiedName="${aqn("EvaluateLogicalCondition")}" DisplayName="EvaluateLogicalCondition">
  <mxswa:ActivityReference.Arguments>
    <InArgument x:TypeArguments="mxsq:LogicalOperator" x:Key="LogicalOperator">${node.op === "Or" ? "Or" : "And"}</InArgument>
    <InArgument x:TypeArguments="x:Boolean" x:Key="LeftOperand">[${left}]</InArgument>
    <InArgument x:TypeArguments="x:Boolean" x:Key="RightOperand">[${right}]</InArgument>
    <OutArgument x:TypeArguments="x:Boolean" x:Key="Result">[${out}]</OutArgument>
  </mxswa:ActivityReference.Arguments>
</mxswa:ActivityReference>`);
      return;
    }
    if (node.type !== "clause") throw new Error("Unknown condition.");
    if (!/^[A-Za-z]+$/.test(node.operator)) throw new Error("Unknown operator.");
    const operand = alloc(false);
    activities.push(get(node, operand));
    const params = node.values.map(value);
    const paramXml = params.length
      ? `<InArgument x:TypeArguments="s:Object[]" x:Key="Parameters">${xml(vbArray(params))}</InArgument>`
      : `<x:Null x:Key="Parameters" />`;
    activities.push(`<mxswa:ActivityReference AssemblyQualifiedName="${aqn("EvaluateCondition")}" DisplayName="EvaluateCondition">
  <mxswa:ActivityReference.Arguments>
    <InArgument x:TypeArguments="mxsq:ConditionOperator" x:Key="ConditionOperator">${node.operator}</InArgument>
    ${paramXml}
    <InArgument x:TypeArguments="x:Object" x:Key="Operand">[${operand}]</InArgument>
    <OutArgument x:TypeArguments="x:Boolean" x:Key="Result">[${out}]</OutArgument>
  </mxswa:ActivityReference.Arguments>
</mxswa:ActivityReference>`);
  };

  bool(toBinary(expr), `${name}_condition`);
  return { activities, variables };
}

const variableXml = (v) =>
  v.bool ? `<Variable x:TypeArguments="x:Boolean" Default="False" Name="${v.name}" />` : `<Variable x:TypeArguments="x:Object" Name="${v.name}" />`;

/** "Version=9.0.0.0, Culture=neutral, PublicKeyToken=..." from an activity. */
function versionOf(el) {
  const aqn = el.getAttribute("AssemblyQualifiedName") || "";
  const m = /,\s*Microsoft\.Crm\.Workflow,\s*(Version=.*)$/.exec(aqn);
  if (!m) throw new Error("Can't tell which workflow runtime version this XAML targets.");
  return m[1];
}

/** Parses XAML fragments with the document's own namespace declarations and returns the nodes. */
function fragment(doc, xmlText) {
  const root = doc.documentElement;
  const decls = Array.from(root.attributes)
    .filter((a) => a.name === "xmlns" || a.name.startsWith("xmlns:"))
    .map((a) => `${a.name}="${xml(a.value)}"`)
    .join(" ");
  const parsed = new DOMParser().parseFromString(`<wrap ${decls}>${xmlText}</wrap>`, "application/xml");
  if (parsed.getElementsByTagName("parsererror").length) throw new Error("Couldn't build the condition XAML.");
  return elements(parsed.documentElement).map((n) => doc.importNode(n, true));
}

function indentOf(el) {
  const prev = el.previousSibling;
  if (prev && prev.nodeType === 3) {
    const m = /\n([ \t]*)$/.exec(prev.data);
    if (m) return m[1];
  }
  return "";
}

const indentLines = (text, indent) => text.split("\n").map((l, i) => (i ? indent + l : l)).join("\n");

/** Removes an element and the whitespace that indents it. */
function removeWithIndent(el) {
  const prev = el.previousSibling;
  if (prev && prev.nodeType === 3 && !prev.data.trim()) prev.remove();
  el.remove();
}

/**
 * Replaces a branch's condition with expr in the document (in place).
 * branch must come from readWorkflow on the same document.
 */
export function replaceBranchCondition(step, branch, expr) {
  if (branch.kind !== "condition" && branch.kind !== "empty") throw new Error("This branch can't be edited.");
  const doc = step.element.ownerDocument;
  const version = versionOf(step.element);
  const { activities, variables } = writeExpression(branch.name, expr, version);

  // 1. Evaluation activities: drop the old ones, insert the new ones before the branch.
  const indent = indentOf(branch.element);
  for (const el of branch.evals) removeWithIndent(el);
  const parent = branch.element.parentNode;
  const ws = branch.element.previousSibling;
  const before = ws && ws.nodeType === 3 && !ws.data.trim() ? ws : branch.element;
  for (const node of fragment(doc, activities.map((a) => indentLines(a, indent)).join(""))) {
    parent.insertBefore(doc.createTextNode(`\n${indent}`), before);
    parent.insertBefore(node, before);
  }

  // 2. The branch's result variable.
  const condArg = keyed(branch.element, "Arguments").get("Condition");
  condArg.textContent = `[${branch.name}_condition]`;

  // 3. Variables: drop this branch's, put the new ones where the old ones were.
  const vars = step.variables;
  if (!vars) throw new Error("The condition step has no variable list.");
  const mine = new RegExp(`^${branch.name}_(condition|\\d+)$`);
  const all = elements(vars);
  const old = all.filter((v) => mine.test(v.getAttribute("Name") || ""));
  const varIndent = old.length ? indentOf(old[0]) : all.length ? indentOf(all[0]) : `${indentOf(vars)}  `;
  // New variables go where the old ones were, or at the end of the list.
  const anchor = old.length ? old[old.length - 1].nextElementSibling : null;
  for (const v of old) removeWithIndent(v);
  let varBefore = anchor ? anchor.previousSibling && anchor.previousSibling.nodeType === 3 ? anchor.previousSibling : anchor : closingWhitespace(vars);
  if (!varBefore) {
    varBefore = doc.createTextNode(`\n${indentOf(vars)}`);
    vars.appendChild(varBefore);
  }
  for (const node of fragment(doc, variables.map(variableXml).join(""))) {
    vars.insertBefore(doc.createTextNode(`\n${varIndent}`), varBefore);
    vars.insertBefore(node, varBefore);
  }
}

/** The trailing whitespace node of an element (before its end tag), or null. */
function closingWhitespace(el) {
  const last = el.lastChild;
  return last && last.nodeType === 3 && !last.data.trim() ? last : null;
}

/**
 * Serializes the document back to XAML text. Empty elements are written "<a />" like
 * the designer does ("/>" can only be a tag end here: the serializer escapes ">" in text
 * and attribute values).
 */
export function writeWorkflow(doc) {
  return new XMLSerializer().serializeToString(doc).replace(/([^ ])\/>/g, "$1 />");
}

/**
 * Applies edits and returns the new XAML, checking that every edited branch reads
 * back exactly as intended. edits: [{ step: index, branch: index, expr }]
 */
/**
 * Applies condition edits ({ step, branch, expr }) and, optionally, other edits:
 * more = { apply(wf), check(wfAfter) } (see stepedits.js). Reads the result back and
 * throws if anything doesn't come out as intended, so nothing wrong is ever saved.
 */
export function applyEdits(xaml, edits, more = null) {
  const wf = readWorkflow(xaml);
  if (!wf.editable) throw new Error(wf.problem);
  for (const { step, branch, expr } of edits) {
    const s = wf.steps[step];
    const b = s && s.branches[branch];
    if (!b) throw new Error("A condition you edited is no longer in the workflow.");
    replaceBranchCondition(s, b, expr);
  }
  if (more) more.apply(wf);
  const out = keepDeclaration(xaml, restoreNamespaces(keepRootTag(xaml, writeWorkflow(wf.doc)), wf.restore));
  const check = readWorkflow(out);
  for (const { step, branch, expr } of edits) {
    const b = check.steps[step] && check.steps[step].branches[branch];
    if (!b || b.kind !== "condition" || JSON.stringify(normalize(b.expr)) !== JSON.stringify(normalize(expr))) {
      throw new Error("The edited condition didn't read back the same. Nothing was saved.");
    }
  }
  if (check.steps.length !== wf.steps.length) throw new Error("The edit changed the number of condition steps. Nothing was saved.");
  if (more) more.check(check);
  return out;
}

/**
 * Browsers may reorder the root element's attributes when serializing (Chrome writes
 * the xmlns declarations before x:Class). We never change the root element, so put
 * its original start tag back.
 */
function keepRootTag(original, out) {
  const tag = /<Activity\b[^<>]*>/;
  const before = tag.exec(String(original));
  return before && tag.test(out) ? out.replace(tag, () => before[0]) : out;
}

/** Keeps the original <?xml ...?> declaration (Dataverse stores one), which the serializer drops. */
function keepDeclaration(original, out) {
  const decl = /^\uFEFF?(<\?xml[^?]*\?>)/.exec(String(original));
  return decl && !out.startsWith("<?xml") ? decl[1] + out : out;
}

/** Comparable form of an expression: binary tree, defaults filled in. */
export function normalize(expr) {
  const n = (node) => {
    if (node.type === "logical") return { op: node.op, left: n(node.left), right: n(node.right) };
    return {
      entity: node.entity,
      table: node.table,
      attribute: node.attribute,
      operator: node.operator,
      values: node.values.map((v) =>
        v.kind === "literal"
          ? { kind: v.kind, type: v.type, args: v.args, targetType: v.targetType || LiteralTypes[v.type] }
          : v.kind === "lookup"
            ? { kind: v.kind, table: v.table, name: v.name, id: v.id, idLabel: v.idLabel || "UniqueIdentifier", tail: v.tail || "Lookup", targetType: v.targetType || null }
            : { kind: v.kind, entity: v.entity, table: v.table, attribute: v.attribute },
      ),
    };
  };
  return n(toBinary(expr));
}

// Small readers shared with steps.js (which shows the rest of the workflow, read-only).
export { elements, activityName, keyed, bracketVar, WPT };

// Writer helpers shared with stepedits.js.
export { xml, vbString, vbArray, versionOf, fragment, indentOf, indentLines, removeWithIndent, closingWhitespace, variableXml, ACTIVITY_PREFIX };
