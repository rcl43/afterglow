# Afterglow

Replacements for classic Dynamics 365 / Dataverse Web Client tools that broke when browsers turned off built-in XSLT.

## Why this exists

Chrome 158 (November 17, 2026) and Edge 159 (December 10, 2026) turned off browser-native XSLT by default. Several legacy Web Client pages in Dynamics 365 and Dataverse build their UI with XSLT, so they now load blank or only partly.

The `XSLTEnabled` browser policy turns XSLT back on for now, but it stops working in Chrome/Edge 176 (around August 2027). Microsoft has said modern replacements for the dashboard editor and the report viewer/wizard are expected by May 2027. Nothing has been announced for the classic workflow designer's condition editor or for running pre-filtered reports on selected records.

Afterglow rebuilds the pieces we still need on top of the Dataverse Web API, with no dependency on XSLT, so we can keep working with classic components.

## Tools

| Folder | Replaces | What it does |
|---|---|---|
| [`report-runner`](report-runner/) | Run Report on selected records / legacy report viewer | Runs pre-filtered (`CRMAF_`) SSRS reports against the records you select |
| [`dashboard-editor`](dashboard-editor/) | Classic dashboard editor | Edits classic dashboard `FormXml` layout through the Web API |
| [`workflow-condition-editor`](workflow-condition-editor/) | Classic workflow designer condition editor and "Record fields change" list | Edits classic workflow conditions and the trigger-field list |

## Status

- `report-runner`: first version built, not yet tested in a live environment. See its README.
- `dashboard-editor`, `workflow-condition-editor`: planning. Each folder's README describes its scope.

## Background

- [Chrome: Removing XSLT for a more secure browser](https://developer.chrome.com/docs/web-platform/deprecating-xslt)
- [Microsoft Edge policy: XSLTEnabled](https://learn.microsoft.com/deployedge/microsoft-edge-policies/xsltenabled)
- [Replace classic workflows with flows](https://learn.microsoft.com/power-automate/replace-workflows-with-flows)
