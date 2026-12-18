import "./dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readWorkflow, applyEdits } from "../src/lib/xaml.js";
import { readOutline } from "../src/lib/steps.js";
import { fieldEdits, setStepFields, findFieldStep } from "../src/lib/stepedits.js";
import { makeValue } from "../src/lib/catalog.js";

const xaml = fs.readFileSync(new URL("./fixtures/account-actions.xaml", import.meta.url), "utf8");
const text = (s) => makeValue({ kind: "text" }, s);
const steps = (x) => {
  const map = new Map();
  const walk = (ns) => ns.forEach((n) => (n.type === "condition" ? n.branches.forEach((b) => walk(b.steps)) : map.set(n.number, n)));
  walk(readOutline(readWorkflow(x)));
  return map;
};
const sequence = (x, name) => {
  const i = x.indexOf(`<Sequence DisplayName="${name}`);
  return x.slice(i, x.indexOf("</Sequence>", i));
};

test("keeping every field changes nothing", () => {
  const out = applyEdits(xaml, [], fieldEdits([{ number: 3, fields: [{ attribute: "description", keep: true }, { attribute: "industrycode", keep: true }] }]));
  assert.equal(out, applyEdits(xaml, []));
});

test("changing, removing and adding fixed values on an Update step", () => {
  const out = applyEdits(xaml, [], fieldEdits([
    { number: 3, fields: [{ attribute: "description", value: text("Checked, all good") }, { attribute: "telephone1", value: text("555-0100") }] },
  ]));
  const update = steps(out).get(3);
  assert.deepEqual(update.fields.map((f) => [f.attribute, f.value.args[0]]), [
    ["description", "Checked&#44; all good"],
    ["telephone1", "555-0100"],
  ]);
  const seq = sequence(out, "UpdateStep3");
  // The old values and their variables are gone; new variables continue the numbering.
  assert.doesNotMatch(seq, /UpdateStep3_1\b|UpdateStep3_2\b|industrycode/);
  assert.match(seq, /Name="UpdateStep3_3"[\s\S]*Name="UpdateStep3_4"/);
  // The other steps are untouched.
  for (const n of [4, 5, 6, 7, 8, 9]) assert.deepEqual(steps(out).get(n), steps(xaml).get(n));
});

test("replacing a calculated value drops the activities only it used", () => {
  const out = applyEdits(xaml, [], fieldEdits([{ number: 6, fields: [{ attribute: "subject", value: text("Call back") }, { attribute: "regardingobjectid", keep: true }] }]));
  const seq = sequence(out, "CreateStep6");
  assert.doesNotMatch(seq, /Concat|Attribute="name"|"Call "/);
  assert.match(seq, /Attribute="contactid"/, "the regarding field's own GetEntityProperty stays");
  const create = steps(out).get(6);
  assert.deepEqual(create.fields.map((f) => f.attribute), ["subject", "regardingobjectid"]);
  assert.deepEqual(create.fields[1].value, steps(xaml).get(6).fields[1].value);
});

test("a lookup value is written the way the designer writes one", () => {
  const owner = makeValue({ kind: "lookup" }, { table: "team", id: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE", name: "Sales, North" });
  const out = applyEdits(xaml, [], fieldEdits([{ number: 6, fields: [{ attribute: "subject", keep: true }, { attribute: "regardingobjectid", keep: true }, { attribute: "ownerid", value: owner }] }]));
  const seq = sequence(out, "CreateStep6");
  assert.match(seq, /WorkflowPropertyType\.Guid, &quot;aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee&quot;, &quot;Key&quot;|WorkflowPropertyType\.Guid, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "Key"/);
  assert.match(seq, /WorkflowPropertyType\.EntityReference, "team", "Sales&amp;#44; North", CreateStep6_7, "Lookup"/);
  assert.deepEqual(steps(out).get(6).fields[2].value, { kind: "lookup", table: "team", name: "Sales&#44; North", id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" });
});

test("condition and field edits can be saved together", () => {
  const wf = readWorkflow(xaml);
  const expr = { ...wf.steps[0].branches[0].expr, values: [{ kind: "literal", type: "OptionSetValue", args: ["1", "Status"] }] };
  const out = applyEdits(xaml, [{ step: 0, branch: 0, expr }], fieldEdits([{ number: 3, fields: [] }]));
  assert.equal(readWorkflow(out).steps[0].branches[0].expr.values[0].args[0], "1");
  assert.deepEqual(steps(out).get(3).fields, []);
});

test("bad edits are refused", () => {
  const doc = readWorkflow(xaml).doc;
  assert.equal(findFieldStep(doc, 4), null, "Change status isn't a field step");
  assert.throws(() => setStepFields(doc, { number: 99, fields: [] }), /no longer/);
  assert.throws(() => setStepFields(doc, { number: 3, fields: [{ attribute: "name", keep: true }] }), /no longer sets/);
  assert.throws(() => setStepFields(doc, { number: 3, fields: [{ attribute: "x", value: text("a") }, { attribute: "x", value: text("b") }] }), /only once/);
  assert.throws(() => setStepFields(doc, { number: 3, fields: [{ attribute: "x", value: { kind: "literal", type: "PartyList", args: [] } }] }), /can't be set/);
});
