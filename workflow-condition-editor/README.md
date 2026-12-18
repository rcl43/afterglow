# workflow-condition-editor

Edits classic workflow conditions and the "Record fields change" trigger-field list in Dataverse online / Dynamics 365 CE, without the classic designer's XSLT-based dialogs.

## What broke

Chrome 158 and Edge 159 turned off browser XSLT. Since then, in the classic workflow designer:

- A condition shows as a link but opens empty, so you can't edit it, and you can't add fields to a new condition.
- The field list next to **Record fields change** is empty.

The workflows themselves still run. Only the designer's dialogs are broken.

## What this adds

An unmanaged solution, **Afterglow Workflow Condition Editor** (publisher prefix `afg`), with one web resource page and its scripts. No tables, plug-ins, flows, ribbon changes or security roles.

Open `afg_/workflowconditions/editor.html`, pick a classic workflow, and you get:

- **Start when:** the **Record fields change** option and a checklist of the table's columns. This is `workflow.triggeronupdateattributelist`. Create and delete triggers are shown but not changed.
- **Conditions:** every **Check condition** and **Wait condition** step, with each branch (If, Otherwise if, Otherwise) shown as rows: table (this record or a related one through a lookup), field, operator, value. Rows join with AND or OR, and **Add group** makes a nested group, like the classic Group AND / Group OR.
- **Create record and Update record steps, editable:** change a field's fixed value, stop setting a field (✕), set another field (**Set another field**), or swap a copied or calculated value for a fixed one (**Use a fixed value**). Values copied from other fields and calculated values are kept as they are unless you change them. The writer is `src/lib/stepedits.js`; it writes values the way the designer does (one `EvaluateExpression` + `SetEntityProperty` per field, a Guid plus EntityReference pair for lookups), removes only the activities and variables a removed value used, and reads the result back before saving.
- **Every other step, view only:** Create record, Update record, Assign, Change status, Send email, Stop workflow, Start child workflow, custom workflow activities and Perform action, in the order the designer shows them and nested under the condition branch that runs them. Each card shows which record it works on and the values it sets (fixed values with their choice labels, values copied from other fields, and calculated ones such as text joined together). These cards come from `src/lib/steps.js`, which only reads; saving never touches them.
- **Save** writes the changes back. If the workflow is active, it deactivates it, saves, and activates it again (see "Saving safely" below).
- **Download original XAML** saves a copy of the definition as it was when you opened it.

Everything runs as the signed-in user, so you can only open and save the workflows Dataverse already lets you edit.

## How it works

A classic workflow is stored as XAML (Windows Workflow Foundation markup) in `workflow.xaml`. The designer saves a check condition like this:

```
ConditionSequence  "ConditionStep1: …"      (Wait = False; True for a wait condition)
  Variables:  ConditionBranchStep2_condition, ConditionBranchStep2_1, _2, …
  Activities:
    GetEntityProperty        account.statuscode           -> ConditionBranchStep2_3
    EvaluateExpression       CreateCrmType OptionSetValue 1 -> ConditionBranchStep2_4
    EvaluateCondition        _3 Equal _4                  -> ConditionBranchStep2_2
    …                        (more clauses)
    EvaluateLogicalCondition _2 And _5                    -> ConditionBranchStep2_condition
    ConditionBranch          if [ConditionBranchStep2_condition] then … (the steps to run)
    …                        (each "Otherwise, if" branch: its own evaluation, then its ConditionBranch)
```

The editor:

1. Reads the XAML with `DOMParser` (no XSLT), finds each `ConditionSequence`, and for each branch follows its `_condition` variable back through the activities above to build a condition tree: clauses (field, operator, values) joined by And/Or.
2. Lets you edit that tree.
3. For each branch you changed, writes new evaluation activities and variables in exactly the order and numbering the designer uses, and replaces only that branch's old ones. The steps inside the branch, other branches and everything else in the workflow are left node for node.
4. Reads its own output back and checks every edited branch comes out as you intended before anything is sent to Dataverse.

The XAML layout was taken from about 100 real classic workflows in public solutions on GitHub (Microsoft's own and community ones). Of their 139 condition branches, the editor understands 131, and writing those 131 back unchanged gives byte-identical XAML in Chromium (apart from `<a></a>` becoming `<a />`). The other 8 are shown read-only (see below).

### Saving safely

`src/lib/save.js` does, in order:

1. Re-reads the workflow. If its `modifiedon`, XAML or trigger list changed since you opened it, it stops.
2. If it's active, deactivates it (`statecode` 0, `statuscode` 1).
3. Writes only the columns that changed (`xaml`, `triggeronupdateattributelist`).
4. Activates it again (`statecode` 1, `statuscode` 2). Dataverse validates the definition at this point.
5. If activation fails, it writes the old values back and activates the old definition, then tells you your change was undone. If the write in step 3 fails, it reactivates the old definition.

For real-time workflows, records changed during the few seconds the workflow is a draft don't run it. The page warns about this before you save.

### What's supported and what isn't

| Part | How | Supported by Microsoft? |
|---|---|---|
| List and read workflows | Web API `workflows` (`category eq 0 and type eq 1`) | Yes |
| Read columns, choices, lookups | Web API `EntityDefinitions` | Yes |
| Change the Record fields change list | Web API PATCH `triggeronupdateattributelist` | It's a plain documented column, but the designer is the only documented way to set it |
| Deactivate and activate | Web API PATCH `statecode`/`statuscode` (SetState) | Yes |
| **Change conditions and Create/Update fields** | Web API PATCH `workflow.xaml` | **No.** Microsoft's docs say that in Dataverse, workflows must be created and updated with the workflow designer, and that writing XAML with code is only supported on-premises ([Sample: Workflow operations](https://learn.microsoft.com/power-apps/developer/data-platform/org-service/samples/workflow-operations)). |

The XAML writing is all in [`src/lib/xaml.js`](src/lib/xaml.js). The safety checks above (read back, conflict check, Dataverse's own validation at activation, automatic undo) are there because of this. Treat it as a bridge until Microsoft fixes the designer, or until these workflows move to Power Automate.

## Install

You need Node.js 20 or later to build the zip, and System Customizer or System Administrator in the target environment to import it.

1. Build the solution:

   ```
   cd workflow-condition-editor
   npm install
   npm test
   npm run build
   ```

   This writes `dist/AfterglowWorkflowConditionEditor_1_0_0_0.zip`.
2. Import it into a **development or test environment first**: [Power Apps](https://make.powerapps.com) → pick the environment → **Solutions** → **Import solution** → choose the zip → **Next** → **Import**.
3. **Publish all customizations**.
4. Open `https://<your org>.crm.dynamics.com/WebResources/afg_/workflowconditions/editor.html`. To open one workflow directly, add `?id=<workflowid>`. You can also add the page to an app's navigation as a web resource.

To remove it, delete the **Afterglow Workflow Condition Editor** solution and, for an unmanaged import, its web resources.

## XrmToolBox version

[`xrmtoolbox/`](xrmtoolbox/) is an XrmToolBox tool, **Afterglow Workflow Conditions**, that runs the same page with no solution to import. It shows the page in a WebView2 control (the Edge engine that XrmToolBox already ships) and sends the page's Web API requests through your XrmToolBox connection (`CrmServiceClient.ExecuteCrmWebRequest`), so it uses whatever environment you connect to.

- The page files are embedded in the DLL and served from `https://afterglow.local/` inside the control. Nothing loads from the internet, and the control won't navigate anywhere else.
- The bridge only passes `GET` requests and `PATCH` requests on `workflows(...)`, with relative Web API paths ([`WebApiBridge.cs`](xrmtoolbox/WebApiBridge.cs)). [`src/lib/bridge.js`](src/lib/bridge.js) is the page side, and it's used only when the page is opened with `?host=xrmtoolbox` inside WebView2.
- Saving works the same as in the web resource, including deactivate, reactivate and undo.
- F12 opens the browser developer tools inside the tool, for testing.

Build it (Windows or Linux, .NET SDK 8 or later; it targets .NET Framework 4.8 like every XrmToolBox tool):

```
cd workflow-condition-editor/xrmtoolbox
dotnet build -c Release
cd ../xrmtoolbox.tests
dotnet test
```

To install it, copy `xrmtoolbox/bin/Release/net48/Afterglow.WorkflowConditions.dll` into XrmToolBox's `Plugins` folder (in XrmToolBox: **Configuration → Settings → Paths → Open plugins folder**), then restart XrmToolBox. Only that DLL is needed. XrmToolBox already has WebView2 and the SDK assemblies, so don't copy the `runtimes` folder. If Windows blocked the file because it was downloaded, right-click it, choose **Properties**, tick **Unblock**, and choose **OK**.

## Known limits

- **Not yet tested against a live environment.** The XAML reader and writer are tested against real exported workflows and hand-written samples (`test/fixtures/account-conditions.xaml` and `account-actions.xaml`), and the page was exercised in Chromium against a mock Web API. Back up first (**Download original XAML**, or export the solution that holds the workflow) and try it in a non-production environment.
- **Shown read-only, left exactly as they are:**
  - Conditions that test a value from an earlier step (a custom workflow activity's output, a created record) or a "Process" value such as Execution Time.
  - Wait timeouts ("Timeout" branches) and calculated values.
  - The final **Otherwise** branch (it has no condition).
- **Comparisons with another field** (for example "Annual Revenue ≥ the value of Credit Limit") are kept as they are. You can delete the row, or change it to compare with a typed value, but you can't build a new field-to-field comparison.
- **Can't add or remove steps or branches.** Add a new Check condition or Otherwise branch in the classic designer, save it, then define its condition here. If the designer saves a new condition with no rows, it should show here as "No condition yet" so you can add them. That case isn't in any of the sample workflows, so it isn't verified yet.
- **Field types:** text, whole number, decimal, float, currency, date and time, choice, status, yes/no and lookup (including owner and customer). Multi-select choices, big integers, images and files can't be used.
- **Dates** are entered in your local time and stored in UTC, like a date picked in the designer. Relative date operators (Last X Days and so on) aren't offered.
- **Related tables:** only the ones reachable through a lookup on the workflow's own table (N:1), like the designer.
- **Steps can't be added, removed or reordered.** In Create and Update steps you can change fixed values and which fields are set; you can't build a new copied-from-another-field or calculated value (use the designer's Dynamic Values for that). Party list fields (email To/From) and multi-select choices stay as they are. Assign, Change status, Send email and the other steps are view only. Values the reader doesn't recognize show as "A value worked out when the workflow runs". A child workflow shows its id, not its name.
- **Create and delete triggers, scope and run mode** are not changed. Use the classic designer for those (they don't use XSLT).
- **On-premises** isn't tested, though the XAML is the same.
- **XrmToolBox version:** built against XrmToolBox 1.2026.9 and not yet run inside XrmToolBox. Older XrmToolBox releases without WebView2 won't load it.
