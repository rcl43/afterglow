// FetchXML and pre-filter (CRM_Filter) builders for the report runner.
//
// Pure functions: strings in, strings out. They use only the browser's XML APIs
// (DOMParser, XMLSerializer), never XSLT, so they run in Chrome 158+ / Edge 159+
// and in Node tests (with jsdom providing the same globals).

/** reportvisibility.visibilitycode values. */
export const Visibility = Object.freeze({ ReportsArea: 1, Forms: 2, Lists: 3 });

const GUID = /^\{?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\}?$/i;

/**
 * Returns a record ID as a bare lower-case GUID. Throws on anything else, so only
 * GUIDs ever reach a query, a URL or the pre-filter.
 */
export function normalizeId(value) {
  const match = GUID.exec(String(value ?? "").trim());
  if (!match) throw new Error(`"${value}" is not a record ID.`);
  return match[1].toLowerCase();
}

function wholeNumber(value, what) {
  const n = Number(value);
  if (!Number.isInteger(n)) throw new Error(`${what} must be a whole number, not "${value}".`);
  return n;
}

function escapeAttr(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * FetchXML for the reports the built-in Run Report menu would list: reports linked
 * to a table (by object type code) and shown in forms or lists, in the user's
 * language or language-neutral. Without objectTypeCode it lists reports shown in
 * the Reports area. Sub-reports have no visibility rows, so they never appear.
 */
export function reportListFetch({ objectTypeCode = null, visibility, languageId = null, top = null }) {
  const vis = wholeNumber(visibility, "Visibility");
  const langs = [-1];
  if (languageId != null) langs.push(wholeNumber(languageId, "Language"));
  const topAttr = top != null ? ` top="${wholeNumber(top, "Top")}"` : "";
  const tableLink =
    objectTypeCode == null
      ? ""
      : `<link-entity name="reportentity" from="reportid" to="reportid" link-type="inner">` +
        `<filter><condition attribute="objecttypecode" operator="eq" value="${wholeNumber(objectTypeCode, "Object type code")}"/></filter>` +
        `</link-entity>`;
  return (
    `<fetch${topAttr}>` +
    `<entity name="report">` +
    `<attribute name="reportid"/><attribute name="name"/><attribute name="description"/><attribute name="reporttypecode"/>` +
    `<order attribute="name"/>` +
    `<filter type="and">` +
    `<condition attribute="reporttypecode" operator="eq" value="1"/>` +
    `<condition attribute="languagecode" operator="in">${langs.map((l) => `<value>${l}</value>`).join("")}</condition>` +
    `</filter>` +
    `<link-entity name="reportvisibility" from="reportid" to="reportid" link-type="inner">` +
    `<filter><condition attribute="visibilitycode" operator="eq" value="${vis}"/></filter>` +
    `</link-entity>` +
    tableLink +
    `</entity></fetch>`
  );
}

/** Removes duplicate rows (same reportid) a list query can return, keeping order. */
export function uniqueReports(rows) {
  const seen = new Set();
  return rows.filter((r) => {
    const id = normalizeId(r.reportid);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function parseXml(text, what) {
  const doc = new DOMParser().parseFromString(String(text ?? ""), "application/xml");
  if (!doc.documentElement || doc.getElementsByTagName("parsererror").length) {
    throw new Error(`${what} is not valid XML.`);
  }
  return doc;
}

function childElements(el, name) {
  return Array.from(el.childNodes).filter((n) => n.nodeType === 1 && (!name || n.nodeName === name));
}

/**
 * The tables a report can be pre-filtered on, from its defaultfilter: one entry per
 * ReportEntity, e.g. [{ table: "account", parameter: "CRM_FilteredAccount" }].
 * Returns [] for a report without pre-filtering.
 */
export function prefilterTables(defaultFilter) {
  if (!defaultFilter || !String(defaultFilter).trim()) return [];
  const doc = parseXml(defaultFilter, "The report's default filter");
  return Array.from(doc.getElementsByTagName("ReportEntity")).flatMap((re) => {
    const fetch = childElements(re, "fetch")[0];
    const entity = fetch && childElements(fetch, "entity")[0];
    return entity ? [{ table: entity.getAttribute("name"), parameter: re.getAttribute("paramname") || "" }] : [];
  });
}

function targetEntity(doc, table) {
  for (const re of Array.from(doc.getElementsByTagName("ReportEntity"))) {
    const fetch = childElements(re, "fetch")[0];
    const entity = fetch && childElements(fetch, "entity")[0];
    if (entity && entity.getAttribute("name") === table) return entity;
  }
  throw new Error(`This report can't be pre-filtered on ${table} records.`);
}

function clearCriteria(entity) {
  for (const child of childElements(entity)) {
    if (child.nodeName === "filter" || child.nodeName === "link-entity") entity.removeChild(child);
  }
}

/**
 * The CRM_Filter value that runs a report on specific records.
 *
 * Starts from the report's own defaultfilter so everything the server expects
 * (ReportEntity paramname, donotconvert, other ReportEntity blocks, the column list)
 * stays as the report author saved it. Only the criteria of the ReportEntity for
 * `table` change: its filters and links are replaced by "primary key in (ids)".
 */
export function recordPrefilter(defaultFilter, { table, primaryIdAttribute, ids }) {
  const values = (ids || []).map(normalizeId);
  if (!values.length) throw new Error("Select at least one record.");
  if (!/^[a-z0-9_]+$/i.test(primaryIdAttribute || "")) throw new Error("Unknown primary key column.");
  const doc = parseXml(defaultFilter, "The report's default filter");
  const entity = targetEntity(doc, table);
  clearCriteria(entity);
  const filter = doc.createElement("filter");
  filter.setAttribute("type", "and");
  const condition = doc.createElement("condition");
  condition.setAttribute("attribute", primaryIdAttribute);
  condition.setAttribute("operator", "in");
  for (const id of values) {
    const v = doc.createElement("value");
    v.textContent = id;
    condition.appendChild(v);
  }
  filter.appendChild(condition);
  entity.appendChild(filter);
  return new XMLSerializer().serializeToString(doc.documentElement);
}

/**
 * The CRM_Filter value that runs a report on every row of a grid's current view.
 * Copies the view's filters and links into the report's ReportEntity for `table`,
 * without the view's columns and sort orders (the report has its own).
 */
export function viewPrefilter(defaultFilter, { table, viewFetchXml }) {
  const doc = parseXml(defaultFilter, "The report's default filter");
  const entity = targetEntity(doc, table);
  const view = parseXml(viewFetchXml, "The view's query");
  const viewEntity = childElements(view.documentElement, "entity")[0];
  if (view.documentElement.nodeName !== "fetch" || !viewEntity || viewEntity.getAttribute("name") !== table) {
    throw new Error(`The current view doesn't list ${table} records.`);
  }
  if (view.documentElement.getAttribute("aggregate") === "true") {
    throw new Error("A view with totals can't be used as a report filter.");
  }
  clearCriteria(entity);
  for (const child of childElements(viewEntity)) {
    if (child.nodeName !== "filter" && child.nodeName !== "link-entity") continue;
    const copy = doc.importNode(child, true);
    for (const tag of ["attribute", "all-attributes", "order"]) {
      for (const el of Array.from(copy.getElementsByTagName(tag))) el.parentNode.removeChild(el);
    }
    entity.appendChild(copy);
  }
  return new XMLSerializer().serializeToString(doc.documentElement);
}

export { escapeAttr };
