// Dataverse Web API helpers for the editor. Supported surface only (Web API v9.2,
// Xrm client APIs), apart from writing workflow.xaml, which the README explains.

import { WORKFLOW_COLUMNS } from "./save.js";
import { labelOf } from "./triggers.js";
import { hostBridge, createBridgeRequest } from "./bridge.js";

const API = "/api/data/v9.2/";
const GUID = /^\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?$/i;
const NAME = /^[a-z0-9_]+$/;

export function normalizeId(value) {
  const m = GUID.exec(String(value ?? "").trim());
  if (!m) throw new Error(`"${value}" is not a record ID.`);
  return m[1].toLowerCase();
}

/** The host window's Xrm when the page runs inside a model-driven app, else null. */
export function hostXrm() {
  try {
    if (window.parent && window.parent !== window && window.parent.Xrm) return window.parent.Xrm;
  } catch {
    // Cross-origin parent: run standalone.
  }
  return window.Xrm || null;
}

export function clientUrl() {
  const xrm = hostXrm();
  try {
    if (xrm) return xrm.Utility.getGlobalContext().getClientUrl().replace(/\/$/, "");
  } catch {
    // fall through
  }
  return window.location.origin;
}

const HEADERS = {
  Accept: "application/json",
  "OData-MaxVersion": "4.0",
  "OData-Version": "4.0",
};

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

// Inside the XrmToolBox plugin, requests go through its connection; in Dataverse,
// through the browser with the user's session.
const bridge = hostBridge();
const viaBridge = bridge ? createBridgeRequest(bridge) : null;

/** True when the page runs inside the XrmToolBox plugin. */
export const inXrmToolBox = Boolean(bridge);

export async function apiGet(path) {
  const response = viaBridge
    ? await viaBridge("GET", path)
    : await fetch(clientUrl() + API + path, {
        credentials: "same-origin",
        headers: { ...HEADERS, Prefer: 'odata.include-annotations="OData.Community.Display.V1.FormattedValue"' },
      });
  if (!response.ok) throw await failure(response);
  return response.json();
}

export async function apiPatch(path, body) {
  const response = viaBridge
    ? await viaBridge("PATCH", path, body)
    : await fetch(clientUrl() + API + path, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { ...HEADERS, "Content-Type": "application/json; charset=utf-8", "If-Match": "*" },
        body: JSON.stringify(body),
      });
  if (!response.ok) throw await failure(response);
}

// ---------------------------------------------------------------- workflows

/** Classic workflow definitions (category 0, type 1) the user can read, by name. */
export async function listWorkflows() {
  const rows = [];
  let next = "workflows?$select=name,primaryentity,statecode,mode,modifiedon&$filter=category eq 0 and type eq 1&$orderby=name";
  while (next) {
    const body = await apiGet(next);
    rows.push(...(body.value || []));
    const link = body["@odata.nextLink"];
    next = link ? link.replace(/^.*?\/api\/data\/v[0-9.]+\//, "") : null;
  }
  return rows;
}

/** The workflow API that save.js needs. */
export const workflowApi = {
  get: (id) => apiGet(`workflows(${normalizeId(id)})?$select=${WORKFLOW_COLUMNS}`),
  update: (id, changes) => apiPatch(`workflows(${normalizeId(id)})`, changes),
  setState: (id, state) => apiPatch(`workflows(${normalizeId(id)})`, state),
};

// ---------------------------------------------------------------- metadata

const tableCache = new Map();

/** Display names, columns (with choices) and N:1 lookups for a table. */
export async function tableMetadata(logicalName) {
  if (!NAME.test(logicalName || "")) throw new Error("Unknown table.");
  if (tableCache.has(logicalName)) return tableCache.get(logicalName);
  const promise = loadTable(logicalName);
  tableCache.set(logicalName, promise);
  promise.catch(() => tableCache.delete(logicalName));
  return promise;
}

async function loadTable(logicalName) {
  const base = `EntityDefinitions(LogicalName='${logicalName}')`;
  const choiceSelect = "$select=LogicalName&$expand=OptionSet($select=Options),GlobalOptionSet($select=Options)";
  const [table, attrs, picklists, states, statuses, booleans, lookups, relationships] = await Promise.all([
    apiGet(`${base}?$select=LogicalName,DisplayName,DisplayCollectionName,PrimaryIdAttribute,PrimaryNameAttribute,EntitySetName`),
    apiGet(`${base}/Attributes?$select=LogicalName,AttributeType,DisplayName,AttributeOf,IsValidForRead,IsValidForUpdate,IsValidForCreate`),
    apiGet(`${base}/Attributes/Microsoft.Dynamics.CRM.PicklistAttributeMetadata?${choiceSelect}`),
    apiGet(`${base}/Attributes/Microsoft.Dynamics.CRM.StateAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)`),
    apiGet(`${base}/Attributes/Microsoft.Dynamics.CRM.StatusAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)`),
    apiGet(`${base}/Attributes/Microsoft.Dynamics.CRM.BooleanAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=TrueOption,FalseOption)`),
    apiGet(`${base}/Attributes/Microsoft.Dynamics.CRM.LookupAttributeMetadata?$select=LogicalName,Targets`),
    apiGet(`${base}/ManyToOneRelationships?$select=ReferencingAttribute,ReferencedEntity`),
  ]);

  const options = new Map();
  const optionList = (set) => ((set && set.Options) || []).map((o) => ({ value: o.Value, label: labelOf(o.Label) || String(o.Value) }));
  for (const a of [...picklists.value, ...states.value, ...statuses.value]) options.set(a.LogicalName, optionList(a.OptionSet || a.GlobalOptionSet));
  for (const a of booleans.value) {
    const s = a.OptionSet || {};
    options.set(a.LogicalName, [
      { value: 1, label: labelOf(s.TrueOption && s.TrueOption.Label) || "Yes" },
      { value: 0, label: labelOf(s.FalseOption && s.FalseOption.Label) || "No" },
    ]);
  }
  const targets = new Map(lookups.value.map((a) => [a.LogicalName, a.Targets || []]));

  const columns = attrs.value
    .filter((a) => a.IsValidForRead !== false)
    .map((a) => ({
      name: a.LogicalName,
      label: labelOf(a.DisplayName) || a.LogicalName,
      attributeType: a.AttributeType,
      attributeOf: a.AttributeOf || null,
      validForUpdate: a.IsValidForUpdate !== false,
      validForCreate: a.IsValidForCreate !== false,
      options: options.get(a.LogicalName) || null,
      targets: targets.get(a.LogicalName) || null,
    }))
    .sort((p, q) => p.label.localeCompare(q.label));

  const byName = new Map(columns.map((c) => [c.name, c]));
  const related = relationships.value
    .filter((r) => byName.has(r.ReferencingAttribute) && !byName.get(r.ReferencingAttribute).attributeOf)
    .map((r) => ({ lookup: r.ReferencingAttribute, table: r.ReferencedEntity, label: byName.get(r.ReferencingAttribute).label }))
    .sort((p, q) => p.label.localeCompare(q.label));

  return {
    logicalName,
    displayName: labelOf(table.DisplayName) || logicalName,
    displayCollectionName: labelOf(table.DisplayCollectionName) || logicalName,
    primaryId: table.PrimaryIdAttribute,
    primaryName: table.PrimaryNameAttribute,
    entitySet: table.EntitySetName,
    columns,
    column: (name) => byName.get(name) || null,
    related,
  };
}

/** Records of a table whose primary name starts with text (for lookup values). */
export async function searchRecords(table, text) {
  const meta = await tableMetadata(table);
  const escaped = String(text || "").replace(/'/g, "''");
  const filter = escaped ? `&$filter=startswith(${meta.primaryName},'${escaped}')` : "";
  const body = await apiGet(`${meta.entitySet}?$select=${meta.primaryId},${meta.primaryName}&$top=25&$orderby=${meta.primaryName}${filter}`);
  return (body.value || []).map((r) => ({ table, id: r[meta.primaryId], name: r[meta.primaryName] || "" }));
}
