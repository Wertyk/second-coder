import { Schema } from "firebase/ai";
import { codeIdEnum, requestIdEnum } from "./schemaPrivacy";
import { MAX_REWRITE_FEW_SHOTS, MAX_REWRITE_RULES } from "../../domain/compile/prompting/rewrite";

export function syntheticSchema(specIds: readonly string[]) {
  return Schema.object({ properties: {
    items: Schema.array({ maxItems: specIds.length, items: Schema.object({ properties: {
      specId: requestIdEnum(specIds),
      text: Schema.string(),
      rationale: Schema.string(),
    } }) }),
  } });
}

export function rewriteSchema(codes: readonly string[], fewShotIds: readonly string[], trainIds?: readonly string[]) {
  const code = codeIdEnum(codes);
  return Schema.object({
    optionalProperties: trainIds ? ["suspectLabels", "targetedExamples"] : [],
    properties: {
      changeNotes: Schema.string(),
      codes: Schema.array({ items: Schema.object({ properties: {
        id: code,
        definition: Schema.string(),
        includeCues: Schema.array({ items: Schema.string(), maxItems: 4 }),
        excludeCues: Schema.array({ items: Schema.string(), maxItems: 4 }),
      } }) }),
      rules: Schema.array({ items: Schema.string(), maxItems: MAX_REWRITE_RULES }),
      fewShotIds: Schema.array({
        items: fewShotIds.length ? requestIdEnum(fewShotIds) : Schema.string(), maxItems: MAX_REWRITE_FEW_SHOTS,
      }),
      ...(trainIds && {
        suspectLabels: Schema.array({ maxItems: 5, items: Schema.object({ properties: {
          id: requestIdEnum(trainIds), reason: Schema.string(),
        } }) }),
        targetedExamples: Schema.array({ maxItems: 8, items: Schema.object({ properties: {
          text: Schema.string(), code, confusableWith: code,
        } }) }),
      }),
    },
  });
}

export function demoResponsesSchema(specIds: readonly string[]) {
  return Schema.object({ properties: {
    items: Schema.array({ maxItems: specIds.length, items: Schema.object({ properties: {
      specId: requestIdEnum(specIds),
      text: Schema.string(),
    } }) }),
  } });
}
