// Small Dataverse helpers for the pane: Web API reads and same-session page requests.
// Supported surface only (Web API v9.2 and Xrm client APIs), except `page`/`postForm`,
// which viewer.js documents.

const API = "/api/data/v9.2/";

/** The host window's Xrm when the page runs inside a model-driven app, else null. */
export function hostXrm() {
  try {
    if (window.parent && window.parent !== window && window.parent.Xrm) return window.parent.Xrm;
  } catch {
    // Cross-origin parent: run standalone.
  }
  return window.Xrm || null;
}

/** The organization URL: from Xrm when we have it, else this page's origin (Dataverse online). */
export function clientUrl() {
  const xrm = hostXrm();
  try {
    if (xrm) return xrm.Utility.getGlobalContext().getClientUrl().replace(/\/$/, "");
  } catch {
    // fall through
  }
  return window.location.origin;
}

async function failure(response) {
  let detail = "";
  try {
    const body = await response.json();
    detail = body && body.error && body.error.message ? body.error.message : "";
  } catch {
    // not JSON
  }
  return new Error(detail || `Request failed (${response.status} ${response.statusText}).`);
}

/** GET a Web API path (relative to /api/data/v9.2/) and return the JSON body. */
export async function apiGet(path) {
  const response = await fetch(clientUrl() + API + path, {
    credentials: "same-origin",
    headers: {
      Accept: "application/json",
      "OData-MaxVersion": "4.0",
      "OData-Version": "4.0",
      Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"',
    },
  });
  if (!response.ok) throw await failure(response);
  return response.json();
}

/** Run FetchXML against an entity set and return the rows. */
export async function fetchRows(entitySet, fetchXml) {
  const body = await apiGet(`${entitySet}?fetchXml=${encodeURIComponent(fetchXml)}`);
  return body.value || [];
}

/** ObjectTypeCode, primary key, and display names for a table. */
export async function tableInfo(logicalName) {
  if (!/^[a-z0-9_]+$/.test(logicalName || "")) throw new Error("Unknown table.");
  const xrm = hostXrm();
  if (xrm && xrm.Utility && xrm.Utility.getEntityMetadata) {
    const m = await xrm.Utility.getEntityMetadata(logicalName, []);
    return {
      logicalName,
      objectTypeCode: m.ObjectTypeCode,
      primaryIdAttribute: m.PrimaryIdAttribute,
      displayName: m.DisplayName || logicalName,
      displayCollectionName: m.DisplayCollectionName || logicalName,
    };
  }
  const m = await apiGet(
    `EntityDefinitions(LogicalName='${logicalName}')?$select=ObjectTypeCode,PrimaryIdAttribute,DisplayName,DisplayCollectionName`,
  );
  const label = (l) => (l && l.UserLocalizedLabel && l.UserLocalizedLabel.Label) || logicalName;
  return {
    logicalName,
    objectTypeCode: m.ObjectTypeCode,
    primaryIdAttribute: m.PrimaryIdAttribute,
    displayName: label(m.DisplayName),
    displayCollectionName: label(m.DisplayCollectionName),
  };
}

/** The user's UI language (LCID), or null if it can't be read. */
export async function userLanguage() {
  const xrm = hostXrm();
  try {
    if (xrm) return xrm.Utility.getGlobalContext().userSettings.languageId;
  } catch {
    // fall through
  }
  try {
    const who = await apiGet("WhoAmI");
    const s = await apiGet(`usersettingscollection(${who.UserId})?$select=uilanguageid`);
    return s.uilanguageid;
  } catch {
    return null;
  }
}

/** GET an org page as text with the user's session. Returns { url, html }. */
export async function getPage(url) {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`The report server answered ${response.status} ${response.statusText}.`);
  return { url: response.url || url, html: await response.text() };
}

/** POST a URL-encoded form with the user's session. Returns { url, html }. */
export async function postForm(url, body) {
  const response = await fetch(url, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!response.ok) throw new Error(`The report server answered ${response.status} ${response.statusText}.`);
  return { url: response.url || url, html: await response.text() };
}

/** GET a file with the user's session. Returns { bytes, type }. */
export async function getFile(url) {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`The report server answered ${response.status} ${response.statusText}.`);
  const buffer = await response.arrayBuffer();
  return { bytes: new Uint8Array(buffer), type: response.headers.get("Content-Type") || "" };
}
