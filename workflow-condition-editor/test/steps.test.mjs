import "./dom.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { readWorkflow, applyEdits } from "../src/lib/xaml.js";
import { readOutline, parseStepName, describeTarget, varOf, tablesInOutline } from "../src/lib/steps.js";

const xaml = fs.readFileSync(new URL("./fixtures/account-actions.xaml", import.meta.url), "utf8");
const conditionsOnly = fs.readFileSync(new URL("./fixtures/account-conditions.xaml", import.meta.url), "utf8");

const strip = (nodes) =>
  nodes.map((n) => (n.type === "condition" ? { type: n.type, step: n.step, branches: n.branches.map((b) => strip(b.steps)) } : `${n.kind}${n.number}`));

test("parseStepName reads the designer's DisplayName", () => {
  assert.deepEqual(parseStepName("UpdateStep3: Mark parent"), { kind: "Update", number: 3, description: "Mark parent" });
  assert.deepEqual(parseStepName("StopWorkflowStep12"), { kind: "StopWorkflow", number: 12, description: "" });
  assert.deepEqual(parseStepName("SetStateStep3: Change to &quot;in progress&quot;"), { kind: "SetState", number: 3, description: 'Change to "in progress"' });
  assert.equal(parseStepName("EvaluateExpression"), null);
});

test("describeTarget names the record a step works on", () => {
  assert.equal(describeTarget('[CreatedEntities("primaryEntity#Temp")]').kind, "primary");
  assert.deepEqual(describeTarget('[CreatedEntities("related_parentcustomerid#account#Temp")]'), {
    kind: "related",
    entity: '[InputEntities("related_parentcustomerid#account")]',
    lookup: "parentcustomerid",
    table: "account",
  });
  assert.deepEqual(describeTarget('[CreatedEntities("CreateStep1_localParameter#Temp")]'), { kind: "created", number: 1, step: "Create" });
  assert.equal(describeTarget('[InputEntities("primaryEntity").Id]').kind, "primary");
});

test("varOf reads plain and DirectCast references", () => {
  assert.equal(varOf("[UpdateStep3_1]"), "UpdateStep3_1");
  assert.equal(varOf("[DirectCast(AssignStep5_3, Microsoft.Xrm.Sdk.EntityReference)]"), "AssignStep5_3");
  assert.equal(varOf("[New Object()]"), null);
});

test("the outline lists every step in order, with branch steps nested", () => {
  const outline = readOutline(readWorkflow(xaml));
  assert.deepEqual(strip(outline), [
    { type: "condition", step: 0, branches: [["Update3", "SetState4", "Assign5"]] },
    "Create6",
    "CustomActivity7",
    "ChildWorkflow8",
    "StopWorkflow9",
  ]);
});

test("update, change status and assign steps show their target and values", () => {
  const [cond] = readOutline(readWorkflow(xaml));
  const [update, setState, assign] = cond.branches[0].steps;
  assert.equal(update.title, "Update record");
  assert.equal(update.table, "account");
  assert.equal(update.target.kind, "primary");
  assert.deepEqual(
    update.fields.map((f) => [f.attribute, f.value.type, f.value.args[0]]),
    [
      ["description", "String", "Needs review, please"],
      ["industrycode", "OptionSetValue", "2"],
    ],
  );
  assert.equal(setState.target.lookup, "primarycontactid");
  assert.deepEqual(setState.details.map((d) => [d.attribute, d.value.args[0]]), [
    ["statecode", "1"],
    ["statuscode", "2"],
  ]);
  assert.deepEqual(assign.details[0].value, { kind: "lookup", table: "team", name: "Sales&#160;Team", id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" });
});

test("create, custom, child workflow and stop steps show their details", () => {
  const [, create, custom, child, stop] = readOutline(readWorkflow(xaml));
  assert.equal(create.table, "task");
  assert.equal(create.fields[0].value.kind, "expression");
  assert.equal(create.fields[0].value.op, "Concat");
  assert.deepEqual(create.fields[0].value.items[1], { kind: "field", entity: '[InputEntities("primaryEntity")]', table: "account", attribute: "name" });
  assert.deepEqual(create.fields[1].value, { kind: "field", entity: '[InputEntities("related_primarycontactid#contact")]', table: "contact", attribute: "contactid" });
  assert.equal(custom.className, "Contoso.Workflow.ScoreAccount");
  assert.deepEqual(custom.fields, [{ attribute: "Weight", value: { kind: "literal", type: "Integer", args: ["5"] } }]);
  assert.equal(custom.details[1].value.args[0], "Score");
  assert.equal(child.workflowId, "11111111-2222-3333-4444-555555555555");
  assert.deepEqual(stop.details.map((d) => d.value.args[0]), ["Succeeded", "All set"]);
});

test("tablesInOutline collects every table the steps use", () => {
  assert.deepEqual([...tablesInOutline(readOutline(readWorkflow(xaml)))].sort(), ["account", "contact", "task", "team"]);
});

test("editing a condition leaves the steps inside its branch alone", () => {
  const wf = readWorkflow(xaml);
  const before = readOutline(wf);
  const expr = { ...wf.steps[0].branches[0].expr, values: [{ kind: "literal", type: "OptionSetValue", args: ["1", "Status"] }] };
  const after = readOutline(readWorkflow(applyEdits(xaml, [{ step: 0, branch: 0, expr }])));
  assert.deepEqual(JSON.parse(JSON.stringify(after)), JSON.parse(JSON.stringify(before)));
});

test("condition steps in the outline match readWorkflow's steps", () => {
  const wf = readWorkflow(conditionsOnly);
  const seen = [];
  const walk = (nodes) => nodes.forEach((n) => n.type === "condition" && (seen.push(n.step), n.branches.forEach((b) => walk(b.steps))));
  walk(readOutline(wf));
  assert.deepEqual(seen.sort((a, b) => a - b), wf.steps.map((s) => s.index));
});
