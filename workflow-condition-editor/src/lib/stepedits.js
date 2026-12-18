// Changes the fields a Create record or Update record step sets.
//
// The designer stores each field the step sets as
//   EvaluateExpression  CreateCrmType <type> "value" ...  -> StepN_k   (the value)
//   SetEntityProperty   Attribute=<field> Entity=<the step's record> Value=[StepN_k]
// before the step's final CreateEntity or UpdateEntity. A lookup value takes two
// EvaluateExpressions: the record's ID (a Guid, labelled "Key") and then the
// EntityReference that uses it. Values copied from other fields or calculated use
// GetEntityProperty and other EvaluateExpression operators instead.
//
// An edit lists the fields the step should set, in order:
//   { number, fields: [{ attribute, keep: true } | { attribute, value }] }
// where value is a literal or lookup value from catalog.makeValue. Kept fields are
// left node for node. Removed or replaced fields lose their SetEntityProperty and
// any activities and variables only they used. New values get new variables
// numbered after the step's highest one, as the designer does.

import {
  elements,
  activityName,
  keyed,
  bracketVar,
  parseVbArray,
  LiteralTypes,
  WPT,
  xml,
  vbString,
  vbArray,
  versionOf,
  fragment,
  indentOf,
  indentLines,
  removeWithIndent,
  closingWhitespace,
  variableXml,
  ACTIVITY_PREFIX,
} from "./xaml.js";
import { readOutline, varOf } from "./steps.js";

export const EditableStepKinds = Object.freeze(["Create", "Update"]);

/** The Sequence element of Create/Update step number N, with what we need to edit it. */
export function findFieldStep(doc, number) {
  const re = new RegExp(`^(Create|Update)Step${Number(number)}(:|$)`);
  const seq = Array.from(doc.getElementsByTagNameNS("*", "Sequence")).find((el) => re.test(el.getAttribute("DisplayName") || ""));
  if (!seq) return null;
  const kind = re.exec(seq.getAttribute("DisplayName"))[1];
  const kids = elements(seq);
  const final = kids.find((c) => c.localName === (kind === "Create" ? "CreateEntity" : "UpdateEntity"));
  if (!final) return null;
  const variables = kids.find((c) => c.localName === "Sequence.Variables") || null;
  return { seq, kind, final, variables, prefix: `${kind}Step${Number(number)}`, entity: final.getAttribute("Entity"), table: final.getAttribute("EntityName") };
}

/** Variables an activity reads. */
function inputsOf(el) {
  const name = activityName(el);
  if (el.localName === "SetEntityProperty") return [varOf(el.getAttribute("Value"))].filter(Boolean);
  if (name === "ConvertCrmXrmTypes") {
    const v = keyed(el, "Arguments").get("Value");
    return [varOf(v && v.textContent)].filter(Boolean);
  }
  if (name === "EvaluateExpression") {
    const p = keyed(el, "Arguments").get("Parameters");
    if (!p || p.localName === "Null" || !p.textContent.trim()) return [];
    try {
      return parseVbArray(p.textContent).filter((t) => t.id && !t.id.startsWith(WPT) && !t.id.includes(".")).map((t) => t.id);
    } catch {
      return [];
    }
  }
  return [];
}

/** The variable an activity writes, if it is one of the step's value producers. */
function outputOf(el) {
  const name = activityName(el);
  if (name === "GetEntityProperty") return bracketVar(el.getAttribute("Value"));
  if (name === "EvaluateExpression" || name === "ConvertCrmXrmTypes") {
    const r = keyed(el, "Arguments").get("Result");
    return r && bracketVar(r.textContent);
  }
  return null;
}

function closure(starts, producers) {
  const seen = new Set();
  const stack = [...starts];
  while (stack.length) {
    const v = stack.pop();
    if (seen.has(v)) continue;
    seen.add(v);
    const p = producers.get(v);
    if (p) stack.push(...inputsOf(p));
  }
  return seen;
}

function literalXml(value, out, version, targetType) {
  const aqn = `${ACTIVITY_PREFIX}EvaluateExpression, Microsoft.Crm.Workflow, ${version}`;
  return `<mxswa:ActivityReference AssemblyQualifiedName="${xml(aqn)}" DisplayName="EvaluateExpression">
  <mxswa:ActivityReference.Arguments>
    <InArgument x:TypeArguments="x:String" x:Key="ExpressionOperator">CreateCrmType</InArgument>
    <InArgument x:TypeArguments="s:Object[]" x:Key="Parameters">${xml(vbArray(value))}</InArgument>
    <InArgument x:TypeArguments="s:Type" x:Key="TargetType">
      <mxswa:ReferenceLiteral x:TypeArguments="s:Type" Value="${xml(targetType)}" />
    </InArgument>
    <OutArgument x:TypeArguments="x:Object" x:Key="Result">[${out}]</OutArgument>
  </mxswa:ActivityReference.Arguments>
</mxswa:ActivityReference>`;
}

function setXml(step, attribute, out, targetType) {
  return `<mxswa:SetEntityProperty Attribute="${xml(attribute)}" Entity="${xml(step.entity)}" EntityName="${xml(step.table)}" Value="[${out}]">
  <mxswa:SetEntityProperty.TargetType>
    <InArgument x:TypeArguments="s:Type">
      <mxswa:ReferenceLiteral x:TypeArguments="s:Type" Value="${xml(targetType)}" />
    </InArgument>
  </mxswa:SetEntityProperty.TargetType>
</mxswa:SetEntityProperty>`;
}

/** Activities and variables that set one field to a fixed value. */
function writeField(step, attribute, value, alloc, version) {
  if (value.kind === "lookup") {
    if (!/^[0-9a-f-]{36}$/.test(value.id) || !/^[a-z0-9_]+$/.test(value.table)) throw new Error("Pick a record.");
    const ref = alloc();
    const id = alloc();
    return [
      literalXml([`${WPT}Guid`, vbString(value.id), vbString("Key")], id, version, "mxs:EntityReference"),
      literalXml([`${WPT}EntityReference`, vbString(value.table), vbString(value.name || ""), id, vbString("Lookup")], ref, version, "mxs:EntityReference"),
      setXml(step, attribute, ref, "mxs:EntityReference"),
    ];
  }
  if (value.kind !== "literal" || !LiteralTypes[value.type]) throw new Error("That value can't be set here.");
  const out = alloc();
  const targetType = LiteralTypes[value.type];
  return [literalXml([`${WPT}${value.type}`, ...value.args.map(vbString)], out, version, targetType), setXml(step, attribute, out, targetType)];
}

/** Rewrites the fields one Create/Update step sets. */
export function setStepFields(doc, edit) {
  const step = findFieldStep(doc, edit.number);
  if (!step) throw new Error(`Step ${edit.number} is no longer a Create or Update step in this workflow.`);
  const builtIn = Array.from(doc.getElementsByTagNameNS("*", "ActivityReference")).find((el) => (el.getAttribute("AssemblyQualifiedName") || "").startsWith(ACTIVITY_PREFIX));
  if (!builtIn) throw new Error("Can't tell which workflow runtime version this XAML targets.");
  const version = versionOf(builtIn);
  const kids = elements(step.seq);
  const sets = new Map();
  for (const c of kids) if (c.localName === "SetEntityProperty" && c.getAttribute("Entity") === step.entity) sets.set(c.getAttribute("Attribute"), c);
  const producers = new Map();
  for (const c of kids) {
    const out = outputOf(c);
    if (out) producers.set(out, c);
  }

  const seen = new Set();
  for (const f of edit.fields) {
    if (!/^[a-z0-9_]+$/i.test(f.attribute || "")) throw new Error("Unknown field.");
    if (seen.has(f.attribute)) throw new Error(`A step can set ${f.attribute} only once.`);
    seen.add(f.attribute);
    if (f.keep && !sets.has(f.attribute)) throw new Error(`Step ${edit.number} no longer sets ${f.attribute}.`);
  }
  const keep = new Set(edit.fields.filter((f) => f.keep).map((f) => f.attribute));
  const dropped = [...sets.keys()].filter((a) => !keep.has(a));

  // New variable numbers continue after the step's highest one.
  const mine = new RegExp(`^${step.prefix}_(\\d+)$`);
  let next = 1;
  for (const v of step.variables ? elements(step.variables) : []) {
    const m = mine.exec(v.getAttribute("Name") || "");
    if (m) next = Math.max(next, Number(m[1]) + 1);
  }
  for (const name of producers.keys()) {
    const m = mine.exec(name);
    if (m) next = Math.max(next, Number(m[1]) + 1);
  }
  const added = [];
  const alloc = () => {
    const v = `${step.prefix}_${next++}`;
    added.push(v);
    return v;
  };

  // 1. New and replaced fields: replaced ones go where the old one was, new ones last.
  const indent = indentOf(step.final);
  const insert = (xmlTexts, before) => {
    const anchor = before.previousSibling && before.previousSibling.nodeType === 3 && !before.previousSibling.data.trim() ? before.previousSibling : before;
    for (const node of fragment(doc, xmlTexts.map((t) => indentLines(t, indent)).join(""))) {
      step.seq.insertBefore(doc.createTextNode(`\n${indent}`), anchor);
      step.seq.insertBefore(node, anchor);
    }
  };
  for (const f of edit.fields) {
    if (f.keep) continue;
    insert(writeField(step, f.attribute, f.value, alloc, version), sets.get(f.attribute) || step.final);
  }

  // 2. Drop the old SetEntityProperty of removed and replaced fields, and whatever only they used.
  const droppedVars = closure(dropped.flatMap((a) => inputsOf(sets.get(a))), producers);
  for (const a of dropped) removeWithIndent(sets.get(a));
  const liveStarts = [];
  for (const c of elements(step.seq)) {
    if (outputOf(c) || c.localName.includes(".")) continue;
    liveStarts.push(...inputsOf(c));
    if (c.localName === "SetEntityProperty") continue;
    // Anything else in the step that mentions a variable keeps it alive.
    const text = new XMLSerializer().serializeToString(c);
    for (const v of droppedVars) if (new RegExp(`\\b${v}\\b`).test(text)) liveStarts.push(v);
  }
  const live = closure(liveStarts, producers);
  const unused = [...droppedVars].filter((v) => !live.has(v) && producers.has(v));
  for (const v of unused) removeWithIndent(producers.get(v));

  // 3. Variables: remove the unused ones, add the new ones at the end.
  let vars = step.variables;
  if (vars) for (const v of elements(vars)) if (unused.includes(v.getAttribute("Name"))) removeWithIndent(v);
  if (added.length) {
    if (!vars) {
      const [node] = fragment(doc, "<Sequence.Variables></Sequence.Variables>");
      const first = step.seq.firstChild;
      step.seq.insertBefore(node, first);
      step.seq.insertBefore(doc.createTextNode(`\n${indentOf(step.final)}`), node);
      vars = node;
    }
    const varIndent = elements(vars).length ? indentOf(elements(vars)[0]) : `${indent}  `;
    let before = closingWhitespace(vars);
    if (!before) {
      before = doc.createTextNode(`\n${indent}`);
      vars.appendChild(before);
    }
    for (const node of fragment(doc, added.map((name) => variableXml({ name })).join(""))) {
      vars.insertBefore(doc.createTextNode(`\n${varIndent}`), before);
      vars.insertBefore(node, before);
    }
  }
}

function sameValue(a, b) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "lookup") return a.table === b.table && a.id === b.id && (a.name || "") === (b.name || "");
  if (a.kind === "literal") return a.type === b.type && JSON.stringify(a.args) === JSON.stringify(b.args);
  return JSON.stringify(a) === JSON.stringify(b);
}

function fieldSteps(outline, into = new Map()) {
  for (const n of outline) {
    if (n.type === "condition") n.branches.forEach((b) => fieldSteps(b.steps, into));
    else if (n.type === "stage") fieldSteps(n.steps, into);
    else into.set(n.number, n);
  }
  return into;
}

/**
 * Edits for applyEdits(xaml, conditionEdits, fieldEdits(edits)): writes each step's
 * fields, then reads the result back and checks every step is as intended.
 */
export function fieldEdits(edits) {
  let before = null;
  return {
    apply(wf) {
      before = fieldSteps(readOutline(wf));
      for (const e of edits) setStepFields(wf.doc, e);
    },
    check(wf) {
      const after = fieldSteps(readOutline(wf));
      if (after.size !== before.size) throw new Error("The edit changed the number of steps. Nothing was saved.");
      for (const e of edits) {
        const was = before.get(e.number);
        const now = after.get(e.number);
        const bad = () => new Error(`Step ${e.number} didn't read back the same. Nothing was saved.`);
        if (!was || !now || now.fields.length !== e.fields.length) throw bad();
        const byName = new Map(now.fields.map((f) => [f.attribute, f.value]));
        for (const f of e.fields) {
          const got = byName.get(f.attribute);
          const want = f.keep ? was.fields.find((x) => x.attribute === f.attribute).value : f.value;
          if (!got || JSON.stringify(got) !== JSON.stringify(f.keep ? want : got) || (!f.keep && !sameValue(got, want))) throw bad();
        }
      }
    },
  };
}
