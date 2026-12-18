// The hand-off between the command bar button (command.js) and the pane.
//
// command.js passes a small JSON object as the web resource's `data` parameter:
//   { v: 1, table, source: "form" | "grid" | "subgrid", ids: [...], viewKey?, mode? }
// A grid's view FetchXML can be long, so it travels through sessionStorage under
// `viewKey` (same origin, same browser tab) instead of the URL.

import { normalizeId } from "./fetchxml.js";

export const STORAGE_PREFIX = "afg.reportrunner.";

/** Reads the launch context from a location.search string. Never throws. */
export function readLaunch(search, storage) {
  const empty = { table: null, source: "standalone", ids: [], viewFetchXml: null, mode: "page", raw: null };
  let data;
  try {
    const raw = new URLSearchParams(search).get("data");
    if (!raw) return empty;
    data = JSON.parse(raw);
    empty.raw = raw;
  } catch {
    return empty;
  }
  if (!data || typeof data !== "object") return empty;
  const table = typeof data.table === "string" && /^[a-z0-9_]+$/.test(data.table) ? data.table : null;
  const ids = [];
  for (const id of Array.isArray(data.ids) ? data.ids : []) {
    try {
      ids.push(normalizeId(id));
    } catch {
      // drop anything that isn't a GUID
    }
  }
  let viewFetchXml = null;
  if (typeof data.viewKey === "string" && data.viewKey.startsWith(STORAGE_PREFIX) && storage) {
    try {
      viewFetchXml = storage.getItem(data.viewKey);
    } catch {
      viewFetchXml = null;
    }
  }
  return {
    table,
    source: ["form", "grid", "subgrid"].includes(data.source) ? data.source : "standalone",
    ids: Array.from(new Set(ids)),
    viewFetchXml,
    mode: data.mode === "dialog" ? "dialog" : data.mode === "pane" ? "pane" : "page",
    raw: empty.raw,
  };
}
