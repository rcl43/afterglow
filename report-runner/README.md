# report-runner

Runs pre-filtered SSRS reports on selected records in Dataverse online / Dynamics 365 CE, without the legacy XSLT-based report viewer.

## What broke

Chrome 158 and Edge 159 turned off browser XSLT. Since then:

- **Run Report on selected records** fails with `ActiveXObject is not defined`. The pre-filter control (the part that turns your selection into a `CRMAF_` filter) still builds its UI with XSLT and falls back to old Internet Explorer code.
- **Run Report from a record's toolbar** opens a viewer with only File and Help: no parameters and no Run button.

The reports themselves still run fine on the server. Only the browser-side viewer and filter controls are broken.

## What this adds

An unmanaged solution, **Afterglow Report Runner** (publisher prefix `afg`), with web resources and an Application Ribbon change. No tables, plug-ins, flows or security roles.

- A **Run report** button on the command bar of every table's main grid, subgrids and forms. It shows only where the table has reports set up for that place (the same reports the built-in Run Report menu lists).
- The button opens a **side pane** (`Xrm.App.sidePanes`), or a side dialog where side panes aren't available. In the pane you:
  1. pick a report;
  2. choose what to run it on: this record (form), the selected rows (grid), all rows in the current view (grid), or the report's own default filter;
  3. pick PDF (shown in the pane), Excel or Word (downloaded);
  4. fill in the report's parameters, if it has any, and choose **View report**.
- **Open larger** reopens the pane as a centered dialog at 90% of the window, for wide reports. **Open in new tab** and **Download** work on the finished report.
- `afg_/reportrunner/pane.html` on its own (no `data`) lists the reports in the Reports area and runs them with their default filter. You can add it to an app as a web resource page.

Everything runs as the signed-in user, so users see and run only the reports Dataverse already lets them read.

## How it works

| Step | How | Supported? |
|---|---|---|
| Show the button, read the selection | Ribbon `CrmParameter`s, `formContext`, grid `getFetchXml()` | Yes (client API) |
| Open the pane | `Xrm.App.sidePanes.createPane` / `Xrm.Navigation.navigateTo` | Yes |
| List reports for the table | Web API FetchXML on `report` joined to `reportentity` and `reportvisibility` | Yes |
| Read the report's pre-filter | Web API `reports(id)?$select=defaultfilter` | Yes |
| Build the pre-filter | `DOMParser`/`XMLSerializer`: the report's own `defaultfilter`, with the target table's criteria swapped for `primarykey in (selected IDs)` or the view's criteria | Yes (no XSLT) |
| Run the report, read parameters, export | The report server pages the legacy viewer uses: `/crmreports/viewer/viewer.aspx`, `/CRMReports/rsviewer/reportviewer.aspx`, and the export URL it returns | **No, see below** |

### The unsupported part

Microsoft has no public API for running SSRS reports in Dataverse online from the browser. To run a report at all, the pane has to call the same server pages the legacy viewer calls, with the user's own session: it gets the run form from `viewer.aspx`, posts it with its own `CRM_Filter`, reads the ReportViewer page that comes back (parameters and `ExportUrlBase`), and downloads the export. It never runs the viewer's scripts or XSLT; it only parses the HTML with `DOMParser`.

All of that is in [`src/lib/viewer.js`](src/lib/viewer.js), so it's easy to find and replace. Microsoft doesn't document these pages and may change them, most likely when it ships the modern report viewer (expected by May 2027). Treat this tool as a bridge until then.

## Install

You need Node.js 20 or later to build the zip, and System Customizer or System Administrator in the target environment to import it.

1. Build the solution:

   ```
   cd report-runner
   npm install
   npm test
   npm run build
   ```

   This writes `dist/AfterglowReportRunner_1_0_0_0.zip`.
2. Import it into a **development or test environment first**: [Power Apps](https://make.powerapps.com) → pick the environment → **Solutions** → **Import solution** → choose the zip → **Next** → **Import**.
3. **Publish all customizations** after import (Solutions → **Publish all customizations**).
4. Open a table that has reports (for example **Accounts**), select one or more rows, and choose **Run report** on the command bar. A browser refresh may be needed before the button shows.

To move it to production as a managed solution, export it from the development environment as **Managed** and import that zip.

To remove it, delete the **Afterglow Report Runner** solution. For an unmanaged import, also delete its web resources and the Application Ribbon change (or import a version without them), because deleting an unmanaged solution leaves its components behind.

## Known limits

- **Not yet tested against a live environment.** The pre-filter builder, page parsing and packaging are covered by unit tests against hand-written sample pages, and the pane was exercised in a browser with those pages. The report server's real pages may differ. Try it in a non-production environment first, and if a report fails, the pane shows the server's own message.
- **Unsupported endpoints.** See above. If Microsoft changes the report server pages, the run step can stop working until `viewer.js` is updated.
- **Only reports set up for pre-filtering can run on selected records.** That means FetchXML reports whose query has `enableprefiltering="1"`, which gives them a `defaultfilter`. Other reports run with their own default filter, and the pane says so.
- **Selection size.** Up to 250 selected rows. For more, clear the selection and run on the whole view.
- **View filters.** "All records in the current view" copies the view's filters and joins. Grid column filters and search in Unified Interface may not be part of `getFetchXml()`, depending on the grid.
- **Parameters** are shown as plain controls built from what the report server sends: drop-downs, text boxes, Yes/No choices and NULL boxes. Date pickers are text boxes (type the date in the format shown). Multi-value parameters with long lists may be awkward.
- **No filter editor.** There is no Advanced Find-style editor to change a report's default filter before running it. Run it on records or on a view instead.
- **Sub-reports and drill-through.** Drill-through links in a report aren't followed. Some built-in reports that use sub-reports may show "Subreport could not be shown".
- **CSV, XML and TIFF exports** aren't offered.
- **PDF display** uses the browser's built-in PDF viewer. If PDF viewing is turned off by policy, the PDF downloads instead.
- **On-premises** is out of scope. Its organization URL and report server paths differ.
- **Online only, English labels.** The button and pane text are English.

## Develop

```
npm install       # jsdom, for tests only
npm test          # unit tests: pre-filter builder, page parsing, launch context, solution zip
npm run build     # dist/AfterglowReportRunner_<version>.zip
```

Layout:

| Path | What |
|---|---|
| `src/command.js` | Ribbon commands and enable rule (`Afterglow.ReportRunner.*`) |
| `src/pane.html`, `pane.css`, `pane.js` | The pane |
| `src/lib/fetchxml.js` | Report list query and pre-filter builder |
| `src/lib/viewer.js` | Report server protocol (the unsupported part) |
| `src/lib/dataverse.js` | Web API and same-session requests |
| `src/lib/context.js` | Hand-off from the command bar to the pane |
| `solution/solution.json` | Solution, publisher and web resource list |
| `solution/ribbon.xml` | Application Ribbon `RibbonDiffXml` |
| `scripts/build.mjs` | Packs the solution zip (no Power Platform CLI needed) |

To change the version, edit `version` in `solution/solution.json`. To add a web resource, add it to the `webResources` list with a new GUID.
