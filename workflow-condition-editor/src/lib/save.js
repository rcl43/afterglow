// Saves a classic workflow safely: check nobody changed it, deactivate if it was
// active, write the new definition, reactivate, and undo the write if Dataverse
// refuses to reactivate it.
//
// The Dataverse calls are passed in (api), so this runs the same in the browser and
// in the unit tests.

/** workflow.statecode / statuscode pairs. */
export const WorkflowState = Object.freeze({
  Draft: { statecode: 0, statuscode: 1 },
  Activated: { statecode: 1, statuscode: 2 },
});

export const WORKFLOW_COLUMNS = "name,category,type,mode,primaryentity,statecode,statuscode,xaml,triggeronupdateattributelist,triggeroncreate,triggerondelete,modifiedon,_ownerid_value";

export class ConflictError extends Error {}

/**
 * api: {
 *   get(id) -> workflow row with WORKFLOW_COLUMNS
 *   update(id, changes) -> void (PATCH)
 *   setState(id, { statecode, statuscode }) -> void
 * }
 * opened: the row as it was when the user opened it (modifiedon, xaml, triggeronupdateattributelist).
 * changes: { xaml?, triggeronupdateattributelist? } (only what changed).
 * progress: optional callback(text) for status messages.
 *
 * Returns { reactivated: boolean }. Throws with a message that says what state the
 * workflow was left in.
 */
export async function saveWorkflow(api, id, opened, changes, progress = () => {}) {
  if (!changes || !Object.keys(changes).length) return { reactivated: false };

  progress("Checking the workflow hasn't changed…");
  const current = await api.get(id);
  if (current.category !== 0 || current.type !== 1) throw new Error("This isn't a classic workflow definition.");
  if (current.modifiedon !== opened.modifiedon || current.xaml !== opened.xaml || (current.triggeronupdateattributelist || null) !== (opened.triggeronupdateattributelist || null)) {
    throw new ConflictError("Someone changed this workflow after you opened it. Reload it and make your changes again.");
  }

  const wasActive = current.statecode === WorkflowState.Activated.statecode;
  const original = {};
  for (const key of Object.keys(changes)) original[key] = current[key] ?? null;

  if (wasActive) {
    progress("Deactivating the workflow…");
    await api.setState(id, WorkflowState.Draft);
  }

  progress("Saving your changes…");
  try {
    await api.update(id, changes);
  } catch (error) {
    if (wasActive) {
      try {
        await api.setState(id, WorkflowState.Activated);
      } catch (again) {
        throw new Error(`Saving failed (${error.message}) and the workflow couldn't be reactivated (${again.message}). It is now a draft with its old definition. Activate it from the Processes list.`);
      }
    }
    throw new Error(`Saving failed: ${error.message} Nothing was changed.`);
  }

  if (!wasActive) return { reactivated: false };

  progress("Reactivating the workflow…");
  try {
    await api.setState(id, WorkflowState.Activated);
    return { reactivated: true };
  } catch (error) {
    // Dataverse checks the definition when it activates a workflow. Put the old one back.
    progress("Dataverse refused the new definition. Putting the old one back…");
    try {
      await api.update(id, original);
      await api.setState(id, WorkflowState.Activated);
    } catch (again) {
      throw new Error(`Dataverse wouldn't activate the workflow with your changes (${error.message}), and putting the old definition back failed too (${again.message}). The workflow is a draft. Use "Download original XAML" to keep a copy before you try again.`);
    }
    throw new Error(`Dataverse wouldn't activate the workflow with your changes: ${error.message} Your changes were undone and the workflow is active again with its old definition.`);
  }
}
