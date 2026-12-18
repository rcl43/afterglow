// What the editor offers for each kind of field: operators, how values are typed in,
// and how a value is written into the XAML. Pure functions, no DOM.

import { LiteralTypes, decodeText, encodeText, describeEntityRef } from "./xaml.js";

/** Dataverse AttributeType -> the kind of value the condition editor works with. */
const KIND_BY_TYPE = {
  String: "text",
  Memo: "text",
  Picklist: "option",
  State: "option",
  Status: "option",
  Boolean: "boolean",
  Integer: "integer",
  Decimal: "decimal",
  Double: "float",
  Money: "money",
  DateTime: "datetime",
  Lookup: "lookup",
  Customer: "lookup",
  Owner: "lookup",
};

export function fieldKind(attributeType) {
  return KIND_BY_TYPE[attributeType] || null;
}

/** The condition operators, with the classic designer's wording. */
export const Operators = Object.freeze({
  Equal: { label: "Equals", values: "many" },
  NotEqual: { label: "Does Not Equal", values: "many" },
  NotNull: { label: "Contains Data", values: "none" },
  Null: { label: "Does Not Contain Data", values: "none" },
  Contains: { label: "Contains", values: "one" },
  DoesNotContain: { label: "Does Not Contain", values: "one" },
  BeginsWith: { label: "Begins With", values: "one" },
  DoesNotBeginWith: { label: "Does Not Begin With", values: "one" },
  EndsWith: { label: "Ends With", values: "one" },
  DoesNotEndWith: { label: "Does Not End With", values: "one" },
  GreaterThan: { label: "Is Greater Than", values: "one" },
  GreaterEqual: { label: "Is Greater Than or Equal To", values: "one" },
  LessThan: { label: "Is Less Than", values: "one" },
  LessEqual: { label: "Is Less Than or Equal To", values: "one" },
  On: { label: "On", values: "one" },
  OnOrBefore: { label: "On or Before", values: "one" },
  OnOrAfter: { label: "On or After", values: "one" },
});

const NULLS = ["NotNull", "Null"];
const COMPARE = ["GreaterThan", "GreaterEqual", "LessThan", "LessEqual"];
const OPERATORS_BY_KIND = {
  text: ["Equal", "NotEqual", "Contains", "DoesNotContain", "BeginsWith", "DoesNotBeginWith", "EndsWith", "DoesNotEndWith", ...NULLS],
  option: ["Equal", "NotEqual", ...NULLS],
  boolean: ["Equal", "NotEqual", ...NULLS],
  integer: ["Equal", "NotEqual", ...COMPARE, ...NULLS],
  decimal: ["Equal", "NotEqual", ...COMPARE, ...NULLS],
  float: ["Equal", "NotEqual", ...COMPARE, ...NULLS],
  money: ["Equal", "NotEqual", ...COMPARE, ...NULLS],
  datetime: ["On", "OnOrBefore", "OnOrAfter", ...NULLS],
  lookup: ["Equal", "NotEqual", ...NULLS],
};

/** Operators for a field kind. Pass current to keep an operator the field already uses. */
export function operatorsFor(kind, current) {
  const list = [...(OPERATORS_BY_KIND[kind] || NULLS)];
  if (current && !list.includes(current)) list.unshift(current);
  return list;
}

export const operatorLabel = (op) => (Operators[op] ? Operators[op].label : op);

/** How many values an operator takes for a field kind: "none", "one" or "many". */
export function valueCount(operator, kind) {
  const info = Operators[operator];
  if (!info) return "one";
  if (info.values === "many") return kind === "option" || kind === "lookup" ? "many" : "one";
  return info.values;
}

// ---------------------------------------------------------------- values

const WPT_BY_KIND = { text: "String", option: "OptionSetValue", boolean: "Boolean", integer: "Integer", decimal: "Decimal", float: "Float", money: "Money", datetime: "DateTime" };

/**
 * Builds a literal value for the XAML from what the user entered.
 * field: { kind, attributeType }. input: string (or for lookups { table, id, name }).
 */
export function makeValue(field, input) {
  const { kind } = field;
  if (kind === "lookup") {
    const id = String(input && input.id || "").replace(/[{}]/g, "").toLowerCase();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw new Error("Pick a record.");
    if (!/^[a-z0-9_]+$/.test(input.table || "")) throw new Error("Pick a record.");
    return { kind: "lookup", table: input.table, name: encodeText(input.name || ""), id, idLabel: "UniqueIdentifier", tail: "Lookup", targetType: null };
  }
  const type = WPT_BY_KIND[kind];
  if (!type) throw new Error("This field type can't be used in a condition here.");
  const text = String(input ?? "").trim();
  const literal = (args) => ({ kind: "literal", type, args, targetType: LiteralTypes[type] });
  switch (kind) {
    case "text":
      return literal([encodeText(String(input ?? "")), "String"]);
    case "option":
      if (!/^-?\d+$/.test(text)) throw new Error("Pick a choice.");
      return literal([text, field.attributeType]);
    case "boolean":
      if (text !== "1" && text !== "0") throw new Error("Pick Yes or No.");
      return literal([text]);
    case "integer":
      if (!/^-?\d+$/.test(text)) throw new Error(`"${text}" isn't a whole number.`);
      return literal([text]);
    case "decimal":
    case "float":
    case "money":
      if (!/^-?\d+(\.\d+)?$/.test(text)) throw new Error(`"${text}" isn't a number. Use a dot for decimals.`);
      return literal([text]);
    case "datetime": {
      const d = new Date(text);
      if (!text || Number.isNaN(d.getTime())) throw new Error("Enter a date.");
      return literal([d.toISOString().replace(/\.\d{3}Z$/, "Z")]);
    }
    default:
      throw new Error("This field type can't be used in a condition here.");
  }
}

/** The value as the user should see it (and edit it). */
export function valueInput(field, value) {
  if (!value) return "";
  if (value.kind === "lookup") return { table: value.table, id: value.id, name: decodeText(value.name) };
  if (value.kind !== "literal") return "";
  const first = value.args[0] ?? "";
  if (value.type === "String") return decodeText(first);
  if (value.type === "Boolean") return /^(1|true)$/i.test(first) ? "1" : "0";
  if (value.type === "Money" || value.type === "Decimal" || value.type === "Float") return decodeText(first).replace(",", ".");
  return decodeText(first);
}

/** One-line text for a value, using option labels and lookup names where we have them. */
export function describeValue(value, field) {
  if (!value) return "";
  if (value.kind === "field") return `${value.table}.${value.attribute}`;
  if (value.kind === "lookup") return decodeText(value.name) || value.id;
  const first = decodeText(value.args[0] ?? "");
  if (value.type === "OptionSetValue" && field && field.options) {
    const o = field.options.find((x) => String(x.value) === first);
    if (o) return o.label;
  }
  if (value.type === "Boolean") {
    const yes = /^(1|true)$/i.test(first);
    if (field && field.options && field.options.length === 2) {
      const o = field.options.find((x) => x.value === (yes ? 1 : 0));
      if (o) return o.label;
    }
    return yes ? "Yes" : "No";
  }
  if (value.type === "String") return `"${first}"`;
  if (value.type === "DateTime") {
    const d = new Date(first);
    return Number.isNaN(d.getTime()) ? first : d.toLocaleString();
  }
  return first;
}

/** "Account", "Primary Contact (Contact)", ... for a clause's Entity expression. */
export function describeEntity(expr, names = {}) {
  const ref = describeEntityRef(expr);
  if (ref.kind === "primary") return names.primary || "This record";
  if (ref.kind === "related") return `${names[ref.lookup] || ref.lookup} (${names[`table:${ref.table}`] || ref.table})`;
  return ref.label || expr;
}
