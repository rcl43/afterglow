import { test } from "node:test";
import assert from "node:assert/strict";
import { readLaunchId } from "../src/lib/launch.js";

const ID = "6f1c3a2b-1d2e-4f50-9a8b-7c6d5e4f3a21";

test("reads the workflow ID from the page URL", () => {
  assert.equal(readLaunchId(`?id=${ID}`), ID);
  assert.equal(readLaunchId(`?data=%7B${ID.toUpperCase()}%7D`), ID);
  assert.equal(readLaunchId(`?data=${encodeURIComponent(`id=${ID}`)}`), ID);
  assert.equal(readLaunchId("?data=something"), null);
  assert.equal(readLaunchId(""), null);
});
