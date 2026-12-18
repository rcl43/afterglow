// Synthetic pages shaped like the ones the report server returns. Hand-written for
// tests; field names and markup follow the structure described in src/lib/viewer.js.

export const ORG = "https://contoso.crm.dynamics.com";

export const defaultFilter =
  '<ReportFilter>' +
  '<ReportEntity paramname="CRM_FilteredAccount" donotconvert="1" displayname="Accounts">' +
  '<fetch version="1.0" output-format="xml-platform" mapping="logical" distinct="false">' +
  '<entity name="account"><all-attributes/>' +
  '<filter type="and"><condition attribute="modifiedon" operator="last-x-days" value="30"/></filter>' +
  '</entity></fetch></ReportEntity>' +
  '<ReportEntity paramname="CRM_FilteredContact" displayname="Contacts">' +
  '<fetch version="1.0" output-format="xml-platform" mapping="logical"><entity name="contact"><all-attributes/></entity></fetch>' +
  '</ReportEntity>' +
  '</ReportFilter>';

export const launchPage = `<!DOCTYPE html><html><head><title>Report</title></head><body>
<form name="resultsForm" method="post" action="/CRMReports/rsviewer/reportviewer.aspx" target="resultFrame">
  <input type="hidden" name="id" value="{11111111-2222-3333-4444-555555555555}">
  <input type="hidden" name="uniquename" value="org1234">
  <input type="hidden" name="iscustomreport" value="true">
  <input type="hidden" name="reportnameonsrs" value="">
  <input type="hidden" name="reportName" value="Account Overview">
  <input type="hidden" name="isScheduledReport" value="false">
  <input type="hidden" name="CRM_Filter" value="old">
  <input type="hidden" name="signatureid" value="abc123">
  <input type="submit" name="go" value="Run">
</form></body></html>`;

export const viewerWithParams = `<!DOCTYPE html><html><body>
<form method="post" action="./reportviewer.aspx?x=1" id="form1">
<input type="hidden" name="__VIEWSTATE" value="VS1">
<input type="hidden" name="__EVENTTARGET" value="">
<input type="hidden" name="__EVENTARGUMENT" value="">
<table><tr>
  <td class="ParamLabelCell"><label for="rv_ctl0">Region</label></td>
  <td class="ParamEntryCell"><select name="rv$ctl0" id="rv_ctl0" disabled onchange="javascript:setTimeout('__doPostBack(\\'rv$ctl0\\',\\'\\')', 0)">
    <option value="0">&lt;Select a Value&gt;</option><option value="1" selected="selected">North</option><option value="2">South</option>
  </select></td>
  <td class="ParamLabelCell"><label>As of</label></td>
  <td class="ParamEntryCell"><input type="text" name="rv$ctl1" value="12/01/2026" disabled>
    <input type="checkbox" name="rv$ctl1$cbNull" id="rv_ctl1_cbNull"><label for="rv_ctl1_cbNull">NULL</label></td>
</tr><tr>
  <td class="ParamLabelCell"><label>Include closed</label></td>
  <td class="ParamEntryCell"><input type="radio" name="rv$ctl2" id="rv_t" value="rbTrue"><label for="rv_t">True</label>
    <input type="radio" name="rv$ctl2" id="rv_f" value="rbFalse" checked><label for="rv_f">False</label></td>
  <td class="SubmitButtonCell"><input type="submit" name="rv$ctl3$ctl00" value="View Report"></td>
</tr></table>
<script>Sys.Application.add_init(function() { $create(Microsoft.Reporting.WebFormsClient.ReportViewer, {"ExportUrlBase":"\\/Reserved.ReportViewerWebControl.axd?ReportSession=s1\\u0026ControlID=c1\\u0026OpType=Export\\u0026FileName=Account+Overview\\u0026ContentDisposition=OnlyHtmlInline\\u0026Format=","ReportViewerId":"rv"}, null, null); });</script>
</form></body></html>`;

export const viewerNoParams = `<!DOCTYPE html><html><body><form method="post" action="reportviewer.aspx">
<input type="hidden" name="__VIEWSTATE" value="VS2">
<script>var x = {"ExportUrlBase":"\\/Reserved.ReportViewerWebControl.axd?ReportSession=s2\\u0026Format="};</script>
</form></body></html>`;

export const errorRedirect = `<html><body><script>window.location.href = "/_common/error/errorhandler.aspx?BackUri=&amp;ErrorCode=0x80040220&amp;Parm0=You%20don%27t%20have%20permission%20to%20run%20this%20report.&amp;RequestUri=x";</script></body></html>`;

export const offsiteViewer = `<html><body><form action="https://evil.example/collect"><script>{"ExportUrlBase":"https://evil.example/x?Format="}</script></form></body></html>`;
