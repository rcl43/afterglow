// The "Record fields change" list: workflow.triggeronupdateattributelist, a
// comma-separated list of column logical names.

const NAME = /^[a-z0-9_]+$/;

/** "name,telephone1, revenue" -> ["name", "telephone1", "revenue"] (lower case, no blanks, no repeats). */
export function parseTriggerList(text) {
  const out = [];
  for (const part of String(text ?? "").split(",")) {
    const name = part.trim().toLowerCase();
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

/** ["name", "revenue"] -> "name,revenue", or null for an empty list (which turns the trigger off). */
export function formatTriggerList(names) {
  const list = parseTriggerList((names || []).join(","));
  for (const n of list) if (!NAME.test(n)) throw new Error(`"${n}" isn't a column name.`);
  return list.length ? list.join(",") : null;
}

/** True when two trigger lists name the same columns, in any order. */
export function sameTriggerList(a, b) {
  const x = parseTriggerList(a).sort();
  const y = parseTriggerList(b).sort();
  return x.length === y.length && x.every((n, i) => n === y[i]);
}

/**
 * Columns that can be picked for the trigger, from attribute metadata:
 * readable, not a sub-column of another (like a lookup's name), and not a system column
 * that can't change on update.
 */
export function triggerableColumns(attributes) {
  const skip = new Set(["createdon", "createdby", "createdonbehalfby", "modifiedon", "modifiedby", "modifiedonbehalfby", "versionnumber", "importsequencenumber", "overriddencreatedon", "timezoneruleversionnumber", "utcconversiontimezonecode"]);
  return attributes
    .filter((a) => a.IsValidForUpdate !== false && !a.AttributeOf && !skip.has(a.LogicalName) && a.AttributeType !== "Virtual" && a.AttributeType !== "Uniqueidentifier")
    .map((a) => ({ name: a.LogicalName, label: labelOf(a.DisplayName) || a.LogicalName }))
    .sort((p, q) => p.label.localeCompare(q.label));
}

export function labelOf(label) {
  return (label && label.UserLocalizedLabel && label.UserLocalizedLabel.Label) || "";
}
