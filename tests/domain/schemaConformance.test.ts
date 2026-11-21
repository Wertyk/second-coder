import { Schema, type SchemaRequest } from "firebase/ai";
import { expect, it } from "vitest";
import { checkSchemaConformance as check } from "../../src/infrastructure/ai/schemaConformance";

function checkSchemaConformance(value: unknown, schema: Schema) {
  return check(value, JSON.parse(JSON.stringify(schema)) as SchemaRequest);
}

it.each([
  ["object", Schema.object({ properties: {} }), {}, []],
  ["array", Schema.array({ items: Schema.string() }), ["item"], {}],
  ["string", Schema.string(), "item", 12],
  ["number", Schema.number(), 12.5, "12.5"],
  ["integer", Schema.integer(), 12, 12.5],
  ["boolean", Schema.boolean(), false, 0],
] as const)("checks %s without coercion", (_, schema, valid, invalid) => {
  expect(checkSchemaConformance(valid, schema)).toEqual({ valid: true, violations: [] });
  expect(checkSchemaConformance(invalid, schema)).toEqual({ valid: false, violations: [{ path: "$", rule: "type" }] });
});

it("checks enum membership and nullability", () => {
  const schema = Schema.enumString({ enum: ["WORKLOAD"], nullable: true });
  expect(checkSchemaConformance("WORKLOAD", schema).valid).toBe(true);
  expect(checkSchemaConformance(null, schema).valid).toBe(true);
  expect(checkSchemaConformance("OTHER", schema).violations).toEqual([{ path: "$", rule: "enum" }]);
  expect(checkSchemaConformance(null, Schema.string()).violations).toEqual([{ path: "$", rule: "type" }]);
});

it("checks required and optional properties, cardinality and nested items", () => {
  const schema = Schema.object({
    optionalProperties: ["note"],
    properties: {
      note: Schema.string(),
      items: Schema.array({ minItems: 1, maxItems: 2, items: Schema.object({
        properties: { count: Schema.integer() },
      }) }),
    },
  });
  expect(checkSchemaConformance({ items: [{ count: 0 }] }, schema).valid).toBe(true);
  expect(checkSchemaConformance({ note: "Hi", items: [{ count: 1 }, { count: 2 }] }, schema).valid).toBe(true);
  expect(checkSchemaConformance({ items: [] }, schema).violations)
    .toEqual([{ path: "$.items", rule: "minItems" }]);
  expect(checkSchemaConformance({}, schema).violations).toEqual([{ path: "$.items", rule: "required" }]);
  expect(checkSchemaConformance({ note: 0, items: [{}, { count: true }, { count: 3 }] }, schema).violations)
    .toEqual([
      { path: "$.note", rule: "type" },
      { path: "$.items", rule: "maxItems" },
      { path: "$.items[0].count", rule: "required" },
      { path: "$.items[1].count", rule: "type" },
    ]);
});

it("rejects unknown properties without exposing their names or values", () => {
  const schema = Schema.object({ properties: { nested: Schema.object({ properties: {} }) } });
  const value = JSON.parse('{"nested":{"unexpected respondent text":"private value","__proto__":1},"private response":2}');
  expect(checkSchemaConformance(value, schema)).toEqual({
    valid: false, violations: [
      { path: "$", rule: "unknown-property" },
      { path: "$.nested", rule: "unknown-property" },
    ],
  });
});

it("accepts any conforming anyOf branch and rejects a value that matches neither", () => {
  const schema = Schema.anyOf({ anyOf: [
    Schema.enumString({ enum: ["WORKLOAD"] }),
    Schema.object({ properties: { count: Schema.integer() } }),
  ] });
  expect(checkSchemaConformance("WORKLOAD", schema).valid).toBe(true);
  expect(checkSchemaConformance({ count: 2 }, schema).valid).toBe(true);
  expect(checkSchemaConformance({ count: "2" }, schema).violations).toEqual([{ path: "$", rule: "anyOf" }]);
});
