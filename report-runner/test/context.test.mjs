import { test } from "node:test";
import assert from "node:assert/strict";
import { readLaunch, STORAGE_PREFIX } from "../src/lib/context.js";

const store = (items) => ({ getItem: (k) => (k in items ? items[k] : null) });
const q = (obj) => `?data=${encodeURIComponent(JSON.stringify(obj))}`;

test("reads a grid launch with selected IDs and a stashed view", () => {
  const key = `${STORAGE_PREFIX}abc`;
  const ctx = readLaunch(
    q({ v: 1, table: "account", source: "grid", ids: ["{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}", "bad", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"], viewKey: key, mode: "pane" }),
    store({ [key]: "<fetch/>" }),
  );
  assert.equal(ctx.table, "account");
  assert.equal(ctx.source, "grid");
  assert.deepEqual(ctx.ids, ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"]);
  assert.equal(ctx.viewFetchXml, "<fetch/>");
  assert.equal(ctx.mode, "pane");
});

test("ignores storage keys outside the tool's prefix and bad table names", () => {
  const ctx = readLaunch(q({ table: "account; drop", viewKey: "other" }), store({ other: "x" }));
  assert.equal(ctx.table, null);
  assert.equal(ctx.viewFetchXml, null);
});

test("no data means the standalone Reports page", () => {
  assert.equal(readLaunch("", null).source, "standalone");
  assert.equal(readLaunch("?data=%7Bnot-json", null).source, "standalone");
});
