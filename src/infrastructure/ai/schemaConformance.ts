import type { SchemaRequest, SchemaType } from "firebase/ai";

export interface SchemaViolation {
  path: string;
  rule: "type" | "required" | "unknown-property" | "enum" | "minItems" | "maxItems" | "anyOf";
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const matchesType: Record<SchemaType, (value: unknown) => boolean> = {
  object: isObject,
  array: Array.isArray,
  string: value => typeof value === "string",
  number: value => typeof value === "number" && Number.isFinite(value),
  integer: value => typeof value === "number" && Number.isInteger(value),
  boolean: value => typeof value === "boolean",
};

function check(value: unknown, schema: SchemaRequest, path: string, violations: SchemaViolation[]): void {
  if (value === null && schema.nullable) return;
  if (schema.type && !matchesType[schema.type](value)) {
    violations.push({ path, rule: "type" });
    return;
  }
  if (schema.anyOf && !schema.anyOf.some(alternative => {
    const branch: SchemaViolation[] = [];
    check(value, alternative, path, branch);
    return branch.length === 0;
  })) violations.push({ path, rule: "anyOf" });
  if (schema.enum && !schema.enum.some(member => member === value)) violations.push({ path, rule: "enum" });

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) violations.push({ path, rule: "minItems" });
    if (schema.maxItems !== undefined && value.length > schema.maxItems) violations.push({ path, rule: "maxItems" });
    const { items } = schema;
    if (items) value.forEach((item, i) => check(item, items, `${path}[${i}]`, violations));
  }

  if (schema.type === "object" && isObject(value)) {
    const properties = schema.properties ?? {};
    // Report the containing object without exposing keys supplied by the model.
    if (Object.keys(value).some(key => !Object.hasOwn(properties, key))) violations.push({ path, rule: "unknown-property" });
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) violations.push({ path: `${path}.${key}`, rule: "required" });
    }
    for (const [key, property] of Object.entries(properties)) {
      if (Object.hasOwn(value, key)) check(value[key], property, `${path}.${key}`, violations);
    }
  }
}

export function checkSchemaConformance(value: unknown, schema: Readonly<SchemaRequest>): { valid: boolean; violations: SchemaViolation[] } {
  const violations: SchemaViolation[] = [];
  check(value, schema, "$", violations);
  return { valid: violations.length === 0, violations };
}
