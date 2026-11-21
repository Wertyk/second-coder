import { Schema } from "firebase/ai";
import { codeIdEnum, confidenceEnum } from "./schemaPrivacy";
import { answerKey, type OutputSpec } from "../../domain/compile/prompting/output";

export function mapOutputSchema(spec: OutputSpec): Schema {
  const code = codeIdEnum(spec.codes);
  if (spec.mode === "enum") return code;

  const fields = {
    ...(spec.evidence && { evidence: Schema.string() }),
    code,
    confidence: confidenceEnum(),
  };
  const answer = Schema.object({ properties: fields, propertyOrdering: Object.keys(fields) });
  const properties = Object.fromEntries(Array.from({ length: spec.n }, (_, i) => [answerKey(i), answer]));
  return Schema.object({ properties, propertyOrdering: Object.keys(properties) });
}
