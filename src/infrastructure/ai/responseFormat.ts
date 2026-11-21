import type { Schema, SchemaRequest } from "firebase/ai";
import { schemaPrivacyFields } from "./schemaPrivacy";

type TextResponse = Readonly<{ kind: "text"; schema?: never }>;
export type StructuredResponse = Readonly<{ kind: "structured"; schema: Schema }>;
export type ResponseFormat = TextResponse | StructuredResponse;

const prepared = Symbol("prepared-response");
type PreparedStructuredResponse = Readonly<{
  [prepared]: true;
  kind: "structured";
} & (
  | { schema: Readonly<SchemaRequest>; privacyFields: ReturnType<typeof schemaPrivacyFields> }
  | { schema: null; privacyFields?: never }
)>;
export type PreparedResponse = TextResponse | PreparedStructuredResponse;

function isSchemaObject(value: unknown): value is SchemaRequest {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function deepFreeze(value: object): void {
  for (const child of Object.values(value)) {
    if (child !== null && typeof child === "object") deepFreeze(child);
  }
  Object.freeze(value);
}

function snapshotSchema(schema: Schema) {
  if (!isSchemaObject(schema)) return null;
  try {
    // Use Firebase's JSON serializer to capture required keys and all nested constraints.
    const snapshot: unknown = JSON.parse(JSON.stringify(schema));
    if (!isSchemaObject(snapshot)) return null;
    deepFreeze(snapshot);
    return { schema: snapshot, privacyFields: schemaPrivacyFields(snapshot, schema) };
  } catch {
    // Let the dispatcher record the invalid target before refusing to send it.
    return null;
  }
}

export function prepareResponse(format: StructuredResponse): PreparedStructuredResponse;
export function prepareResponse(format: ResponseFormat): PreparedResponse;
export function prepareResponse(format: ResponseFormat): PreparedResponse {
  if (format.kind === "structured") {
    return Object.freeze({ [prepared]: true as const, kind: "structured", ...(snapshotSchema(format.schema) ?? { schema: null }) });
  }
  return Object.freeze({ kind: format.kind });
}

export function getResponseSchema(response: PreparedResponse, requireStructured: boolean): Readonly<SchemaRequest> | undefined {
  if (response.kind === "text" && !requireStructured) return undefined;
  if (response.kind === "structured" && response[prepared] && isSchemaObject(response.schema)) return response.schema;
  throw new TypeError("A structured target requires a response schema.");
}
