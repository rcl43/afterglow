# report-runner

Runs pre-filtered SSRS reports on selected records without the legacy report viewer.

## What broke

Run Report on selected records fails with `ActiveXObject is not defined`, because the pre-filter control still uses XSLT and falls back to old Internet Explorer code. Opening a report from a record's toolbar shows no parameters and no Run button.

## Scope

- Pick a report and the records to run it on (from a grid selection or a record).
- Build the `CRMAF_` pre-filter for those records and run the report.
- Show or download the output without the legacy viewer.

## Status

Not started.
