# workflow-condition-editor

Edits classic workflow conditions and the "Record fields change" trigger-field list.

## What broke

In the classic workflow designer, a condition shows as a link but opens empty, and fields can't be added to a new condition. The field list next to the "Record fields change" trigger option is also empty.

## Scope

- Load a classic workflow (`workflow` record) and read its XAML definition.
- View and edit check conditions and wait conditions.
- View and edit the trigger attributes (`triggeronupdateattributelist`).
- Save changes safely: deactivate, update, reactivate.

## Status

Not started.
