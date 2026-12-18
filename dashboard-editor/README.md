# dashboard-editor

Edits classic dashboard layout through the Dataverse Web API.

## What broke

The classic dashboard editor loads its toolbar and Name field, but the layout canvas is blank.

## Scope

- Load a system dashboard (`systemform`) or personal dashboard (`userform`) and read its `FormXml`.
- Add, remove, move and resize tabs, sections and components (charts, views, web resources, iframes).
- Validate the `FormXml` and save it back through the Web API, then publish where needed.

## Status

Not started.
