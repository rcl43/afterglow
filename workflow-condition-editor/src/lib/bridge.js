// Sends Web API requests through the XrmToolBox plugin instead of the browser,
// when the page runs inside the plugin's WebView2 control. The plugin forwards them
// to its Dataverse connection (CrmServiceClient.ExecuteCrmWebRequest) and answers
// with { id, status, body, error }.

/** The WebView2 messaging object when the page is hosted by the XrmToolBox plugin, else null. */
export function hostBridge(win = globalThis.window) {
  try {
    const webview = win && win.chrome && win.chrome.webview;
    if (!webview || typeof webview.postMessage !== "function") return null;
    if (new URLSearchParams(win.location.search).get("host") !== "xrmtoolbox") return null;
    return webview;
  } catch {
    return null;
  }
}

/**
 * Makes a request function over a WebView2-like object ({ postMessage, addEventListener }).
 * request(method, path, body) -> Promise<{ ok, status, json() }>, shaped like fetch's Response.
 */
export function createBridgeRequest(webview, { timeoutMs = 120000 } = {}) {
  let next = 1;
  const pending = new Map();
  webview.addEventListener("message", (event) => {
    const msg = event.data;
    if (!msg || typeof msg !== "object" || !pending.has(msg.id)) return;
    const { resolve, timer } = pending.get(msg.id);
    pending.delete(msg.id);
    clearTimeout(timer);
    const status = Number(msg.status) || 0;
    const text = typeof msg.body === "string" ? msg.body : "";
    resolve({
      ok: status >= 200 && status < 300,
      status,
      statusText: msg.error || "",
      json: async () => {
        if (text) return JSON.parse(text);
        if (msg.error) return { error: { message: msg.error } };
        return {};
      },
    });
  });

  return (method, path, body) =>
    new Promise((resolve, reject) => {
      const id = next++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error("XrmToolBox didn't answer in time. Check the connection and try again."));
      }, timeoutMs);
      pending.set(id, { resolve, timer });
      webview.postMessage({ id, method, path, body: body === undefined ? null : JSON.stringify(body) });
    });
}
