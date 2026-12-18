import "./dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeId, reportListFetch, uniqueReports, prefilterTables, recordPrefilter, viewPrefilter, Visibility } from "../src/lib/fetchxml.js";
import { defaultFilter } from "./fixtures/pages.mjs";

const parse = (xml) => new DOMParser().parseFromString(xml, "application/xml");

test("normalizeId accepts braced and bare GUIDs and rejects anything else", () => {
  assert.equal(normalizeId("{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}"), "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(normalizeId(" aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee "), "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  for (const bad of ["", null, "x' or '1'='1", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'/>"]) {
    assert.throws(() => normalizeId(bad));
  }
});

test("reportListFetch filters by table, place and language", () => {
  const doc = parse(reportListFetch({ objectTypeCode: 1, visibility: Visibility.Lists, languageId: 1033 }));
  const conds = Array.from(doc.getElementsByTagName("condition")).map((c) => `${c.getAttribute("attribute")}:${c.getAttribute("value") ?? ""}`);
  assert.deepEqual(conds, ["reporttypecode:1", "languagecode:", "visibilitycode:3", "objecttypecode:1"]);
  const langs = Array.from(doc.getElementsByTagName("value")).map((v) => v.textContent);
  assert.deepEqual(langs, ["-1", "1033"]);
});

test("reportListFetch without a table lists the Reports area", () => {
  const doc = parse(reportListFetch({ visibility: Visibility.ReportsArea }));
  assert.equal(doc.getElementsByTagName("link-entity").length, 1);
  assert.throws(() => reportListFetch({ visibility: "2 or 1=1" }));
});

test("uniqueReports drops repeated rows", () => {
  const rows = [{ reportid: "{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}" }, { reportid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }];
  assert.equal(uniqueReports(rows).length, 1);
});

test("prefilterTables lists each ReportEntity", () => {
  assert.deepEqual(prefilterTables(defaultFilter), [
    { table: "account", parameter: "CRM_FilteredAccount" },
    { table: "contact", parameter: "CRM_FilteredContact" },
  ]);
  assert.deepEqual(prefilterTables(""), []);
  assert.deepEqual(prefilterTables(null), []);
});

test("recordPrefilter replaces only the target table's criteria", () => {
  const out = parse(
    recordPrefilter(defaultFilter, {
      table: "account",
      primaryIdAttribute: "accountid",
      ids: ["{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}", "11111111-2222-3333-4444-555555555555"],
    }),
  );
  const [account, contact] = Array.from(out.getElementsByTagName("ReportEntity"));
  assert.equal(account.getAttribute("paramname"), "CRM_FilteredAccount");
  assert.equal(account.getAttribute("donotconvert"), "1");
  const conds = account.getElementsByTagName("condition");
  assert.equal(conds.length, 1, "old modifiedon condition removed");
  assert.equal(conds[0].getAttribute("attribute"), "accountid");
  assert.equal(conds[0].getAttribute("operator"), "in");
  assert.deepEqual(
    Array.from(conds[0].getElementsByTagName("value")).map((v) => v.textContent),
    ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "11111111-2222-3333-4444-555555555555"],
  );
  assert.equal(account.getElementsByTagName("all-attributes").length, 1, "columns kept");
  assert.equal(contact.getElementsByTagName("condition").length, 0, "other tables untouched");
});

test("recordPrefilter refuses tables the report can't filter, bad IDs and empty selections", () => {
  assert.throws(() => recordPrefilter(defaultFilter, { table: "lead", primaryIdAttribute: "leadid", ids: ["11111111-2222-3333-4444-555555555555"] }), /can't be pre-filtered/);
  assert.throws(() => recordPrefilter(defaultFilter, { table: "account", primaryIdAttribute: "accountid", ids: ["nope"] }));
  assert.throws(() => recordPrefilter(defaultFilter, { table: "account", primaryIdAttribute: "accountid", ids: [] }), /at least one/);
  assert.throws(() => recordPrefilter(defaultFilter, { table: "account", primaryIdAttribute: 'x" a="', ids: ["11111111-2222-3333-4444-555555555555"] }));
  assert.throws(() => recordPrefilter("<not xml", { table: "account", primaryIdAttribute: "accountid", ids: ["11111111-2222-3333-4444-555555555555"] }), /not valid XML/);
});

test("viewPrefilter copies the view's criteria without its columns or sorting", () => {
  const view =
    '<fetch version="1.0" mapping="logical"><entity name="account">' +
    '<attribute name="name"/><order attribute="name"/>' +
    '<filter type="and"><condition attribute="statecode" operator="eq" value="0"/></filter>' +
    '<link-entity name="contact" from="contactid" to="primarycontactid" alias="pc"><attribute name="fullname"/>' +
    '<filter><condition attribute="statecode" operator="eq" value="0"/></filter></link-entity>' +
    "</entity></fetch>";
  const out = parse(viewPrefilter(defaultFilter, { table: "account", viewFetchXml: view }));
  const account = out.getElementsByTagName("ReportEntity")[0];
  const entity = account.getElementsByTagName("entity")[0];
  assert.equal(entity.getElementsByTagName("condition").length, 2);
  assert.equal(entity.getElementsByTagName("attribute").length, 0);
  assert.equal(entity.getElementsByTagName("order").length, 0);
  assert.equal(entity.getElementsByTagName("link-entity").length, 1);
});

test("viewPrefilter refuses views of another table or with totals", () => {
  assert.throws(() => viewPrefilter(defaultFilter, { table: "account", viewFetchXml: '<fetch><entity name="contact"/></fetch>' }), /doesn't list/);
  assert.throws(() => viewPrefilter(defaultFilter, { table: "account", viewFetchXml: '<fetch aggregate="true"><entity name="account"/></fetch>' }), /totals/);
});
