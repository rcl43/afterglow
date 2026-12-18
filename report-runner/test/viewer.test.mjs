import "./dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  viewerPath, readLaunchForm, launchBody, readReportViewer, postBackBody, exportUrl, looksLikeFormat, downloadName, serverMessage, resolveSameOrigin,
} from "../src/lib/viewer.js";
import { ORG, launchPage, viewerWithParams, viewerNoParams, errorRedirect, offsiteViewer } from "./fixtures/pages.mjs";

const pageUrl = `${ORG}/crmreports/viewer/viewer.aspx?action=run&id=%7bx%7d`;
const rvUrl = `${ORG}/CRMReports/rsviewer/reportviewer.aspx`;

test("viewerPath builds the run URL", () => {
  assert.equal(viewerPath("11111111-2222-3333-4444-555555555555"), "/crmreports/viewer/viewer.aspx?action=run&id=%7b11111111-2222-3333-4444-555555555555%7d");
});

test("readLaunchForm keeps the hidden fields and replaces CRM_Filter", () => {
  const launch = readLaunchForm(launchPage, pageUrl);
  assert.equal(launch.action, `${ORG}/CRMReports/rsviewer/reportviewer.aspx`);
  const body = launchBody(launch, "<ReportFilter/>");
  assert.equal(body.get("signatureid"), "abc123");
  assert.equal(body.get("uniquename"), "org1234");
  assert.deepEqual(body.getAll("CRM_Filter"), ["<ReportFilter/>"]);
  assert.equal(body.has("go"), false, "submit buttons aren't posted");
  assert.equal(launchBody(launch, null).has("CRM_Filter"), false);
});

test("readLaunchForm surfaces Dynamics' own error message", () => {
  assert.throws(() => readLaunchForm(errorRedirect, pageUrl), /permission to run this report/);
  assert.equal(serverMessage(errorRedirect), "You don't have permission to run this report.");
});

test("readReportViewer reads parameters, submit button and export base", () => {
  const v = readReportViewer(viewerWithParams, rvUrl);
  assert.equal(v.action, `${ORG}/CRMReports/rsviewer/reportviewer.aspx?x=1`);
  assert.equal(v.exportBase, `${ORG}/Reserved.ReportViewerWebControl.axd?ReportSession=s1&ControlID=c1&OpType=Export&FileName=Account+Overview&ContentDisposition=OnlyHtmlInline&Format=`);
  assert.deepEqual(v.submit, ["rv$ctl3$ctl00", "View Report"]);
  assert.deepEqual(v.parameters.map((p) => p.label), ["Region", "As of", "Include closed"]);
  const region = v.parameters[0].controls[0];
  assert.equal(region.kind, "select");
  assert.equal(region.postBack, "rv$ctl0");
  assert.equal(region.options.find((o) => o.selected).text, "North");
  const asOf = v.parameters[1].controls;
  assert.deepEqual(asOf.map((c) => c.kind), ["text", "checkbox"]);
  assert.equal(asOf[1].label, "NULL");
  const radios = v.parameters[2].controls;
  assert.deepEqual(radios.map((c) => [c.label, c.checked]), [["True", false], ["False", true]]);
});

test("postBackBody presses View Report with the user's values", () => {
  const v = readReportViewer(viewerWithParams, rvUrl);
  const values = new Map([
    ["rv$ctl0", "2"],
    ["rv$ctl1", "12/15/2026"],
    ["rv$ctl1$cbNull", false],
    ["rv$ctl2", "rbTrue"],
  ]);
  const body = postBackBody(v, values);
  assert.equal(body.get("__VIEWSTATE"), "VS1");
  assert.deepEqual(body.getAll("rv$ctl0"), ["2"]);
  assert.equal(body.get("rv$ctl1"), "12/15/2026");
  assert.equal(body.has("rv$ctl1$cbNull"), false);
  assert.deepEqual(body.getAll("rv$ctl2"), ["rbTrue"]);
  assert.equal(body.get("rv$ctl3$ctl00"), "View Report");
  assert.equal(body.get("__EVENTTARGET"), "");
});

test("postBackBody with an event target refreshes instead of running", () => {
  const v = readReportViewer(viewerWithParams, rvUrl);
  const body = postBackBody(v, new Map([["rv$ctl0", "2"], ["rv$ctl1$cbNull", true]]), "rv$ctl0");
  assert.equal(body.get("__EVENTTARGET"), "rv$ctl0");
  assert.equal(body.has("rv$ctl3$ctl00"), false);
  assert.equal(body.get("rv$ctl1$cbNull"), "on");
});

test("a report without parameters goes straight to export", () => {
  const v = readReportViewer(viewerNoParams, rvUrl);
  assert.equal(v.parameters.length, 0);
  assert.equal(v.submit, null);
  assert.equal(exportUrl(v, "PDF"), `${ORG}/Reserved.ReportViewerWebControl.axd?ReportSession=s2&Format=PDF`);
  assert.throws(() => exportUrl(v, "HTML4.0"), /Unknown format/);
});

test("pages that point off-site are refused", () => {
  assert.throws(() => readReportViewer(offsiteViewer, rvUrl), /another site/);
  assert.throws(() => resolveSameOrigin("//evil.example/x", rvUrl), /another site/);
});

test("readReportViewer reports the server's message when there is no report", () => {
  assert.throws(() => readReportViewer(errorRedirect, rvUrl), /permission/);
});

test("looksLikeFormat tells files from error pages", () => {
  const enc = (s) => new TextEncoder().encode(s);
  assert.equal(looksLikeFormat("PDF", enc("%PDF-1.7")), true);
  assert.equal(looksLikeFormat("PDF", enc("<html>")), false);
  assert.equal(looksLikeFormat("EXCELOPENXML", enc("PK\u0003\u0004")), true);
});

test("downloadName strips characters Windows refuses", () => {
  assert.equal(downloadName('Q4: "Top" accounts/regions', "PDF"), "Q4 Top accounts regions.pdf");
  assert.equal(downloadName("", "WORDOPENXML"), "Report.docx");
});
