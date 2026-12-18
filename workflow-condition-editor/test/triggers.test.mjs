import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTriggerList, formatTriggerList, sameTriggerList, triggerableColumns } from "../src/lib/triggers.js";

test("reads and writes the Record fields change list", () => {
  assert.deepEqual(parseTriggerList(" Name,telephone1,,name , revenue"), ["name", "telephone1", "revenue"]);
  assert.deepEqual(parseTriggerList(null), []);
  assert.equal(formatTriggerList(["name", "revenue", "name"]), "name,revenue");
  assert.equal(formatTriggerList([]), null, "an empty list turns the trigger off");
  assert.throws(() => formatTriggerList(["name; drop"]), /isn't a column name/);
  assert.equal(sameTriggerList("a,b", "b, a"), true);
  assert.equal(sameTriggerList("a,b", "a"), false);
  assert.equal(sameTriggerList(null, ""), true);
});

test("offers only columns that can change", () => {
  const cols = triggerableColumns([
    { LogicalName: "name", AttributeType: "String", DisplayName: { UserLocalizedLabel: { Label: "Account Name" } } },
    { LogicalName: "primarycontactidname", AttributeType: "String", AttributeOf: "primarycontactid" },
    { LogicalName: "modifiedon", AttributeType: "DateTime" },
    { LogicalName: "accountid", AttributeType: "Uniqueidentifier" },
    { LogicalName: "address1_composite", AttributeType: "Memo", IsValidForUpdate: false },
  ]);
  assert.deepEqual(cols, [{ name: "name", label: "Account Name" }]);
});
