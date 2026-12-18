import "./dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readWorkflow, applyEdits, writeExpression, parseVbArray, decodeText, encodeText, normalize, relatedEntityExpr, primaryEntityExpr } from "../src/lib/xaml.js";
import { makeValue } from "../src/lib/catalog.js";

const SAMPLE = readFileSync(new URL("./fixtures/account-conditions.xaml", import.meta.url), "utf8");
const VERSION = "Version=9.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35";

// Same document, ignoring indentation and "<a></a>" vs "<a />".
function canon(xml) {
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  const strip = (n) => {
    for (const c of Array.from(n.childNodes)) {
      if (c.nodeType === 3 && !c.data.trim()) c.remove();
      else if (c.nodeType === 1) strip(c);
    }
  };
  strip(doc);
  return new XMLSerializer().serializeToString(doc);
}

const kinds = (wf) => wf.steps.map((s) => s.branches.map((b) => b.kind));
const allConditions = (wf) => wf.steps.flatMap((s, step) => s.branches.map((b, branch) => ({ step, branch, b }))).filter((x) => x.b.kind === "condition");
const varNames = (step) => Array.from(step.variables.getElementsByTagNameNS("*", "Variable")).map((v) => v.getAttribute("Name"));

test("reads check conditions, wait conditions and what it can't edit", () => {
  const wf = readWorkflow(SAMPLE);
  assert.equal(wf.editable, true);
  assert.deepEqual(kinds(wf), [["condition", "condition", "condition", "otherwise"], ["condition"], ["unsupported"]]);
  assert.equal(wf.steps[0].wait, false);
  assert.equal(wf.steps[1].wait, true);
  assert.equal(wf.steps[0].label, "Active or on hold, with a primary contact email");
  assert.match(wf.steps[2].branches[0].reason, /comes from outside the condition/);
});

test("turns the designer's And/Or chain into groups", () => {
  const { expr } = readWorkflow(SAMPLE).steps[0].branches[0];
  // (status = Active OR status in (On hold, Waiting)) AND primary contact's email contains data
  assert.equal(expr.type, "group");
  assert.equal(expr.op, "And");
  const [either, email] = expr.items;
  assert.equal(either.op, "Or");
  assert.deepEqual(either.items.map((c) => [c.attribute, c.operator, c.values.map((v) => v.args[0])]), [
    ["statuscode", "Equal", ["1"]],
    ["statuscode", "Equal", ["100000001", "100000002"]],
  ]);
  assert.equal(email.type, "clause");
  assert.equal(email.entity, relatedEntityExpr("primarycontactid", "contact"));
  assert.equal(email.table, "contact");
  assert.equal(email.operator, "NotNull");
  assert.deepEqual(email.values, []);
});

test("reads lookup, field-to-field and text values", () => {
  const wf = readWorkflow(SAMPLE);
  const owner = wf.steps[0].branches[1].expr;
  assert.deepEqual(owner.values, [{ kind: "lookup", table: "team", name: "Sales&#160;Team", id: "7e77912e-f822-e911-a97f-000d3a233e06", idLabel: "UniqueIdentifier", tail: "Lookup", targetType: null }]);
  assert.equal(decodeText(owner.values[0].name), "Sales\u00a0Team");

  const revenue = wf.steps[0].branches[2].expr;
  assert.equal(revenue.operator, "GreaterEqual");
  assert.deepEqual(revenue.values, [{ kind: "field", entity: primaryEntityExpr(), table: "account", attribute: "creditlimit" }]);

  const name = wf.steps[1].branches[0].expr;
  assert.equal(name.operator, "Contains");
  assert.equal(decodeText(name.values[0].args[0]), "Contoso, Ltd");
});

test("writing every condition back unchanged gives the same XAML", () => {
  const edits = allConditions(readWorkflow(SAMPLE)).map(({ step, branch, b }) => ({ step, branch, expr: b.expr }));
  assert.equal(edits.length, 4);
  assert.equal(canon(applyEdits(SAMPLE, edits)), canon(SAMPLE));
});

test("numbers variables the way the designer does", () => {
  const { activities, variables } = writeExpression("ConditionBranchStep2", readWorkflow(SAMPLE).steps[0].branches[0].expr, VERSION);
  assert.deepEqual(
    variables.map((v) => `${v.name}:${v.bool ? "bool" : "obj"}`),
    ["_condition:bool", "_1:bool", "_2:bool", "_3:obj", "_4:obj", "_5:bool", "_6:obj", "_7:obj", "_8:obj", "_9:bool", "_10:obj"].map((s) => `ConditionBranchStep2${s}`),
  );
  assert.equal(activities.length, 11);
});

test("edits one branch and leaves the rest of the workflow alone", () => {
  const wf = readWorkflow(SAMPLE);
  const status = { kind: "option", attributeType: "Status" };
  const expr = {
    type: "group",
    op: "Or",
    items: [
      { type: "clause", entity: primaryEntityExpr(), table: "account", attribute: "statuscode", operator: "NotEqual", values: [makeValue(status, "2")] },
      { type: "clause", entity: primaryEntityExpr(), table: "account", attribute: "name", operator: "BeginsWith", values: [makeValue({ kind: "text" }, 'Fabrikam, "East"')] },
      { type: "clause", entity: primaryEntityExpr(), table: "account", attribute: "revenue", operator: "GreaterThan", values: [makeValue({ kind: "money" }, "1000.50")] },
    ],
  };
  const out = applyEdits(SAMPLE, [{ step: 0, branch: 0, expr }]);
  const after = readWorkflow(out);

  assert.deepEqual(kinds(after), kinds(wf));
  assert.deepEqual(normalize(after.steps[0].branches[0].expr), normalize(expr));
  assert.equal(decodeText(after.steps[0].branches[0].expr.items[1].values[0].args[0]), 'Fabrikam, "East"');

  // Other branches, their steps, and the other condition steps are untouched.
  for (const [s, b] of [[0, 1], [0, 2], [0, 3], [1, 0], [2, 0]]) {
    assert.equal(canon(new XMLSerializer().serializeToString(after.steps[s].branches[b].element)), canon(new XMLSerializer().serializeToString(wf.steps[s].branches[b].element)));
  }
  assert.equal(canon(new XMLSerializer().serializeToString(after.steps[1].element)), canon(new XMLSerializer().serializeToString(wf.steps[1].element)));
  const thenSteps = (w) => new XMLSerializer().serializeToString(w.steps[0].branches[0].element.getElementsByTagNameNS("*", "Sequence")[0]);
  assert.equal(canon(thenSteps(after)), canon(thenSteps(wf)));

  // Old variables for the branch are gone, new ones are in, other branches' are kept.
  const names = varNames(after.steps[0]);
  assert.deepEqual(
    names.filter((n) => n.startsWith("ConditionBranchStep2_")),
    ["_condition", "_1", "_2", "_3", "_4", "_5", "_6", "_7", "_8", "_9", "_10"].map((x) => `ConditionBranchStep2${x}`),
  );
  for (const keep of ["ConditionBranchStep4_3", "ConditionBranchStep6_2", "True", "ConditionBranchStep8_1"]) assert.ok(names.includes(keep), keep);
  assert.equal(new Set(names).size, names.length, "no duplicate variables");
});

test("removing rows shrinks the branch to a single condition", () => {
  const wf = readWorkflow(SAMPLE);
  const email = wf.steps[0].branches[0].expr.items[1];
  const out = applyEdits(SAMPLE, [{ step: 0, branch: 0, expr: email }]);
  const after = readWorkflow(out);
  assert.deepEqual(normalize(after.steps[0].branches[0].expr), normalize(email));
  assert.deepEqual(varNames(after.steps[0]).filter((n) => n.startsWith("ConditionBranchStep2_")), ["ConditionBranchStep2_condition", "ConditionBranchStep2_1"]);
});

test("adds a condition to a branch that has none yet", () => {
  // A wait branch with its condition activities and variables taken out.
  const wf = readWorkflow(SAMPLE);
  const step = wf.steps[1];
  for (const el of step.branches[0].evals) el.remove();
  for (const v of Array.from(step.variables.childNodes)) v.remove();
  const empty = new XMLSerializer().serializeToString(wf.doc);
  const before = readWorkflow(empty);
  assert.equal(before.steps[1].branches[0].kind, "empty");

  const expr = { type: "clause", entity: primaryEntityExpr(), table: "account", attribute: "telephone1", operator: "NotNull", values: [] };
  const after = readWorkflow(applyEdits(empty, [{ step: 1, branch: 0, expr }]));
  assert.equal(after.steps[1].branches[0].kind, "condition");
  assert.deepEqual(normalize(after.steps[1].branches[0].expr), normalize(expr));
  assert.deepEqual(varNames(after.steps[1]), ["WaitBranchStep11_condition", "WaitBranchStep11_1"]);
});

test("lookups and field comparisons survive a rewrite", () => {
  const wf = readWorkflow(SAMPLE);
  const owner = wf.steps[0].branches[1].expr;
  const newOwner = { ...owner, values: [...owner.values, makeValue({ kind: "lookup" }, { table: "team", id: "{11111111-2222-3333-4444-555555555555}", name: "Support, Tier 2" })] };
  const out = applyEdits(SAMPLE, [{ step: 0, branch: 1, expr: newOwner }]);
  const back = readWorkflow(out).steps[0].branches[1].expr;
  assert.equal(back.values.length, 2);
  assert.equal(back.values[1].id, "11111111-2222-3333-4444-555555555555");
  assert.equal(decodeText(back.values[1].name), "Support, Tier 2");
  assert.deepEqual(readWorkflow(out).steps[0].branches[2].expr, wf.steps[0].branches[2].expr);
});

test("won't edit branches it doesn't understand", () => {
  assert.throws(() => applyEdits(SAMPLE, [{ step: 2, branch: 0, expr: readWorkflow(SAMPLE).steps[0].branches[2].expr }]), /can't be edited/);
  assert.throws(() => applyEdits(SAMPLE, [{ step: 0, branch: 3, expr: readWorkflow(SAMPLE).steps[0].branches[2].expr }]), /can't be edited/);
});

test("refuses XAML it can't safely write", () => {
  assert.throws(() => readWorkflow("<not xaml"), /isn't valid XAML \(9 characters, starting "<not xaml"\)\. The parser said: ./);
  assert.throws(() => readWorkflow(null), /empty definition/);
  assert.throws(() => readWorkflow("<Workflow />"), /root element is <Workflow>/);
  assert.equal(readWorkflow(`\uFEFF${SAMPLE}`).steps.length, 3, "a byte order mark is fine");
  const noPrefix = SAMPLE.replace(' xmlns:mxsq="', ' xmlns:other="');
  const wf = readWorkflow(noPrefix.replace(/mxsq:/g, "other:"));
  assert.equal(wf.editable, false);
  assert.match(wf.problem, /mxsq/);
});

test("parses the designer's argument arrays", () => {
  assert.deepEqual(parseVbArray('[New Object() { Microsoft.Xrm.Sdk.Workflow.WorkflowPropertyType.String, "say ""hi"", ok", "String" }]'), [
    { id: "Microsoft.Xrm.Sdk.Workflow.WorkflowPropertyType.String" },
    { str: 'say "hi", ok' },
    { str: "String" },
  ]);
  assert.deepEqual(parseVbArray("[New Object() { A_1, B_2 }]"), [{ id: "A_1" }, { id: "B_2" }]);
  assert.throws(() => parseVbArray("[DirectCast(x, String)]"));
});

test("encodes text the way the designer stores it", () => {
  assert.equal(encodeText("Contoso, Ltd's"), "Contoso&#44; Ltd&#39;s");
  assert.equal(encodeText("Sales\u00a0Team"), "Sales&#160;Team");
  assert.equal(decodeText(encodeText(`a & b < c > "d", 'e'`)), `a & b < c > "d", 'e'`);
});

test("reads XAML whose namespaces have spaces, as newer browser parsers require", () => {
  // Newer Edge/WebView2 parsers reject xmlns values that aren't valid URIs (they contain spaces).
  const Real = globalThis.DOMParser;
  globalThis.DOMParser = class StrictParser {
    parseFromString(text, type) {
      for (const [, value] of String(text).matchAll(/\sxmlns(?::[\w.-]+)?="([^"]*)"/g)) {
        if (value.includes(" ")) return new Real().parseFromString("<parsererror>xmlns: not a valid URI</parsererror>", "application/xml");
      }
      return new Real().parseFromString(text, type);
    }
  };
  try {
    const stored = `<?xml version="1.0" encoding="utf-16"?>${SAMPLE}`;
    const wf = readWorkflow(stored);
    assert.equal(wf.steps.length, 3);
    const edits = allConditions(wf).map(({ step, branch, b }) => ({ step, branch, expr: b.expr }));
    const out = applyEdits(stored, edits);
    assert.ok(out.startsWith('<?xml version="1.0" encoding="utf-16"?><Activity x:Class='), "declaration and root tag kept");
    assert.ok(out.includes('xmlns:mva="clr-namespace:Microsoft.VisualBasic.Activities;assembly=System.Activities, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35"'), "namespaces written back as they were");
    assert.ok(!out.includes("%20"));
  } finally {
    globalThis.DOMParser = Real;
  }
  assert.equal(canon(applyEdits(`<?xml version="1.0" encoding="utf-16"?>${SAMPLE}`, [])), canon(SAMPLE));
});
