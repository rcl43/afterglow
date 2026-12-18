import { test } from "node:test";
import assert from "node:assert/strict";
import { hostBridge, createBridgeRequest } from "../src/lib/bridge.js";

// A stand-in for window.chrome.webview: records posts, lets the test answer them.
function fakeWebview() {
  const listeners = [];
  const posted = [];
  return {
    posted,
    postMessage: (m) => posted.push(m),
    addEventListener: (type, fn) => type === "message" && listeners.push(fn),
    answer: (data) => listeners.forEach((fn) => fn({ data })),
  };
}

test("only uses the bridge inside the XrmToolBox plugin", () => {
  const webview = fakeWebview();
  assert.equal(hostBridge({ chrome: { webview }, location: { search: "?host=xrmtoolbox" } }), webview);
  assert.equal(hostBridge({ chrome: { webview }, location: { search: "" } }), null, "plain WebView2 or Edge page");
  assert.equal(hostBridge({ location: { search: "?host=xrmtoolbox" } }), null, "a normal browser");
});

test("sends requests and matches answers by id", async () => {
  const webview = fakeWebview();
  const request = createBridgeRequest(webview);
  const a = request("GET", "workflows?$select=name");
  const b = request("PATCH", "workflows(1)", { statecode: 0 });
  assert.deepEqual(webview.posted, [
    { id: 1, method: "GET", path: "workflows?$select=name", body: null },
    { id: 2, method: "PATCH", path: "workflows(1)", body: '{"statecode":0}' },
  ]);
  webview.answer({ id: 2, status: 204, body: "" });
  webview.answer({ id: 1, status: 200, body: '{"value":[{"name":"A"}]}' });
  webview.answer({ id: 99, status: 200, body: "{}" }); // unknown id: ignored
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(ra.ok, true);
  assert.deepEqual(await ra.json(), { value: [{ name: "A" }] });
  assert.equal(rb.ok, true);
  assert.equal(rb.status, 204);
});

test("passes Dataverse and connection errors back in Web API shape", async () => {
  const webview = fakeWebview();
  const request = createBridgeRequest(webview);
  const p = request("PATCH", "workflows(1)", {});
  webview.answer({ id: 1, status: 400, body: '{"error":{"message":"Invalid step."}}' });
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal((await r.json()).error.message, "Invalid step.");

  const q = request("GET", "workflows");
  webview.answer({ id: 2, status: 0, body: null, error: "Not connected." });
  assert.equal((await (await q).json()).error.message, "Not connected.");
});

test("gives up when the plugin never answers", async () => {
  const request = createBridgeRequest(fakeWebview(), { timeoutMs: 20 });
  await assert.rejects(request("GET", "workflows"), /didn't answer in time/);
});
