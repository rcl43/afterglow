import "./dom.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fieldKind, operatorsFor, valueCount, makeValue, valueInput, describeValue } from "../src/lib/catalog.js";

test("maps column types to what the editor can do", () => {
  assert.equal(fieldKind("Memo"), "text");
  assert.equal(fieldKind("Status"), "option");
  assert.equal(fieldKind("Customer"), "lookup");
  assert.equal(fieldKind("MultiSelectPicklist"), null);
  assert.deepEqual(operatorsFor("boolean"), ["Equal", "NotEqual", "NotNull", "Null"]);
  assert.equal(operatorsFor("text", "Like")[0], "Like", "keeps an operator the clause already uses");
  assert.equal(valueCount("Equal", "option"), "many");
  assert.equal(valueCount("Equal", "text"), "one");
  assert.equal(valueCount("NotNull", "lookup"), "none");
});

test("builds literal values in the designer's format", () => {
  assert.deepEqual(makeValue({ kind: "option", attributeType: "Picklist" }, "100000001"), { kind: "literal", type: "OptionSetValue", args: ["100000001", "Picklist"], targetType: "mxs:OptionSetValue" });
  assert.deepEqual(makeValue({ kind: "boolean" }, "1").args, ["1"]);
  assert.deepEqual(makeValue({ kind: "integer" }, " 42 ").args, ["42"]);
  assert.deepEqual(makeValue({ kind: "money" }, "5000.25"), { kind: "literal", type: "Money", args: ["5000.25"], targetType: "mxs:Money" });
  assert.deepEqual(makeValue({ kind: "text" }, "A, B"), { kind: "literal", type: "String", args: ["A&#44; B", "String"], targetType: "x:String" });
  assert.deepEqual(makeValue({ kind: "datetime" }, "2026-03-01T00:00:00Z").args, ["2026-03-01T00:00:00Z"]);
  assert.throws(() => makeValue({ kind: "integer" }, "4.5"), /whole number/);
  assert.throws(() => makeValue({ kind: "decimal" }, "1,5"), /Use a dot/);
  assert.throws(() => makeValue({ kind: "option", attributeType: "Picklist" }, ""), /Pick a choice/);
  assert.throws(() => makeValue({ kind: "lookup" }, { table: "team", id: "nope" }), /Pick a record/);
});

test("shows stored values as the user typed them", () => {
  const option = { kind: "option", options: [{ value: 1, label: "Active" }] };
  assert.equal(describeValue(makeValue({ kind: "option", attributeType: "Status" }, "1"), option), "Active");
  assert.equal(describeValue({ kind: "literal", type: "Boolean", args: ["True"] }), "Yes");
  assert.equal(valueInput({}, { kind: "literal", type: "Boolean", args: ["true"] }), "1");
  assert.equal(valueInput({}, { kind: "literal", type: "Money", args: ["5&#44;00"] }), "5.00");
  assert.equal(valueInput({}, makeValue({ kind: "text" }, "It's here, now")), "It's here, now");
  assert.deepEqual(valueInput({}, { kind: "lookup", table: "team", id: "x", name: "Sales&#160;Team" }), { table: "team", id: "x", name: "Sales\u00a0Team" });
});
