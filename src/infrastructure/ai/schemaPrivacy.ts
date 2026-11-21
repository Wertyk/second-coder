import { AnyOfSchema, ArraySchema, ObjectSchema, Schema } from "firebase/ai";
import { CONFIDENCES, isCodeId } from "../../domain/codebook/types";

type StructuralEnum = { values: ReadonlySet<string>; auditRows: boolean };
const structuralEnums = new WeakMap<Schema, StructuralEnum>();

function identifierEnum(values: readonly string[], allowed: readonly string[] = values, auditRows = false) {
  const schema = Schema.enumString({ enum: [...values] });
  structuralEnums.set(schema, { values: new Set(allowed), auditRows });
  return schema;
}

export const codeIdEnum = (codes: readonly string[]) => identifierEnum(codes, codes.filter(isCodeId));
export const requestIdEnum = (ids: readonly string[]) => identifierEnum(ids);
export const auditRowIdEnum = (ids: readonly string[]) => identifierEnum(ids, ids, true);
export const confidenceEnum = () => identifierEnum(CONFIDENCES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Visit only the serialized payload. Source nodes identify known enums at their own field. */
export function schemaPrivacyFields(snapshot: unknown, source: Schema) {
  const checked: string[] = [];
  const auditRowIds: string[] = [];

  function visit(value: unknown, node?: Schema) {
    if (typeof value === "string") {
      checked.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (isRecord(value)) {
      const declaration = node && value.type === "string" ? structuralEnums.get(node) : undefined;
      for (const [key, child] of Object.entries(value)) {
        if (key === "enum" && declaration && Array.isArray(child)) {
          for (const item of child) {
            if (typeof item !== "string" || !declaration.values.has(item)) visit(item);
            else if (declaration.auditRows) auditRowIds.push(item);
          }
        } else if (key === "properties" && node instanceof ObjectSchema && isRecord(child)) {
          for (const [name, property] of Object.entries(child)) {
            visit(property, Object.hasOwn(node.properties, name) ? node.properties[name] : undefined);
          }
        } else if (key === "items" && node instanceof ArraySchema) {
          visit(child, node.items);
        } else if (key === "anyOf" && node instanceof AnyOfSchema && Array.isArray(child)) {
          for (const [i, branch] of child.entries()) visit(branch, node.anyOf[i]);
        } else {
          visit(child);
        }
      }
    }
  }

  visit(snapshot, source);
  return Object.freeze({ checked: Object.freeze(checked), auditRowIds: Object.freeze(auditRowIds) });
}
