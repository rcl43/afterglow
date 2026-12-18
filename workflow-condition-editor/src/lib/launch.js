// Reads which workflow to open from the page URL:
//   editor.html?id=<workflowid>
//   editor.html?data=<workflowid>          (web resource "data" parameter)
//   editor.html?data=id%3D<workflowid>     (data holding its own query string)
// Returns a lower-case GUID, or null to show the workflow picker.

const GUID = /^\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?$/i;

export function readLaunchId(search) {
  const params = new URLSearchParams(search || "");
  const candidates = [params.get("id")];
  const data = params.get("data");
  if (data) {
    candidates.push(data);
    candidates.push(new URLSearchParams(data).get("id"));
  }
  for (const c of candidates) {
    const m = GUID.exec(String(c || "").trim());
    if (m) return m[1].toLowerCase();
  }
  return null;
}
