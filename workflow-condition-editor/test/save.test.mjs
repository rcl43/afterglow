import { test } from "node:test";
import assert from "node:assert/strict";
import { saveWorkflow, ConflictError, WorkflowState } from "../src/lib/save.js";

const ID = "6f1c3a2b-1d2e-4f50-9a8b-7c6d5e4f3a21";

// A fake Dataverse that records calls and can refuse some of them.
function fakeApi(row, { failUpdate, failActivate } = {}) {
  const calls = [];
  let activations = 0;
  const api = {
    row: { ...row },
    calls,
    async get() {
      calls.push("get");
      return { ...api.row };
    },
    async update(id, changes) {
      calls.push(`update ${Object.keys(changes).join(",")}`);
      if (failUpdate && failUpdate(changes)) throw new Error("Update refused.");
      Object.assign(api.row, changes, { modifiedon: "later" });
    },
    async setState(id, s) {
      const activating = s.statecode === WorkflowState.Activated.statecode;
      calls.push(activating ? "activate" : "deactivate");
      if (activating && failActivate && failActivate(++activations, api.row)) throw new Error("Workflow is not valid.");
      Object.assign(api.row, s);
    },
  };
  return api;
}

const opened = { category: 0, type: 1, statecode: 1, statuscode: 2, xaml: "<old/>", triggeronupdateattributelist: "name", modifiedon: "2026-12-01T00:00:00Z" };

test("deactivates, saves and reactivates an active workflow", async () => {
  const api = fakeApi(opened);
  const steps = [];
  const result = await saveWorkflow(api, ID, opened, { xaml: "<new/>", triggeronupdateattributelist: "name,revenue" }, (t) => steps.push(t));
  assert.deepEqual(result, { reactivated: true });
  assert.deepEqual(api.calls, ["get", "deactivate", "update xaml,triggeronupdateattributelist", "activate"]);
  assert.equal(api.row.xaml, "<new/>");
  assert.equal(api.row.statecode, 1);
  assert.ok(steps.length >= 3);
});

test("saves a draft without activating it", async () => {
  const draft = { ...opened, statecode: 0, statuscode: 1 };
  const api = fakeApi(draft);
  assert.deepEqual(await saveWorkflow(api, ID, draft, { triggeronupdateattributelist: null }), { reactivated: false });
  assert.deepEqual(api.calls, ["get", "update triggeronupdateattributelist"]);
});

test("stops if someone else changed the workflow", async () => {
  const api = fakeApi({ ...opened, modifiedon: "2026-12-02T00:00:00Z" });
  await assert.rejects(saveWorkflow(api, ID, opened, { xaml: "<new/>" }), ConflictError);
  assert.deepEqual(api.calls, ["get"]);
});

test("puts the old definition back if Dataverse won't activate the new one", async () => {
  const api = fakeApi(opened, { failActivate: (n, row) => row.xaml === "<new/>" });
  await assert.rejects(saveWorkflow(api, ID, opened, { xaml: "<new/>" }), /changes were undone and the workflow is active again/);
  assert.deepEqual(api.calls, ["get", "deactivate", "update xaml", "activate", "update xaml", "activate"]);
  assert.equal(api.row.xaml, "<old/>");
  assert.equal(api.row.statecode, 1);
});

test("reactivates the old definition if the update fails", async () => {
  const api = fakeApi(opened, { failUpdate: () => true });
  await assert.rejects(saveWorkflow(api, ID, opened, { xaml: "<new/>" }), /Nothing was changed/);
  assert.deepEqual(api.calls, ["get", "deactivate", "update xaml", "activate"]);
  assert.equal(api.row.statecode, 1);
});

test("says the workflow is a draft when it can't recover", async () => {
  const api = fakeApi(opened, { failActivate: () => true });
  await assert.rejects(saveWorkflow(api, ID, opened, { xaml: "<new/>" }), /The workflow is a draft/);
});

test("refuses anything that isn't a classic workflow definition", async () => {
  const flow = { ...opened, category: 5 };
  await assert.rejects(saveWorkflow(fakeApi(flow), ID, flow, { xaml: "<new/>" }), /isn't a classic workflow/);
});
