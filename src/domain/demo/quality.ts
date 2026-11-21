import { isObject, reviewBatchResponse } from "../compile/batchResponse";
import { hasNearDuplicate, isOutOfBucket, wordShingles } from "../compile/synthetic";
import { lengthWords, type DemoSpec } from "./specGrid";

export interface DemoAnswer {
  specId: string;
  text: string;
}

export interface DemoExclusion {
  specId: string;
  reason: "missing" | "length" | "duplicate";
}

export function reviewDemoResponses(specs: readonly DemoSpec[], payload: unknown, previous: readonly DemoAnswer[] = []) {
  const { accepted, structurallyValid, violations } = reviewBatchResponse<DemoAnswer>(specs.map(spec => spec.specId), payload, (item, id) => {
    if (!isObject(item)) return { violation: "invalid-item" };
    if (!Object.hasOwn(item, "text")) return { violation: "missing-required-field" };
    if (typeof item.text !== "string" || !item.text.trim()) return { violation: "invalid-field" };
    return {
      value: { specId: id, text: item.text.trim() },
      ...(Object.keys(item).length !== 2 && { violation: "unexpected-field" }),
    };
  });
  const shingles = previous.map(answer => wordShingles(answer.text));
  const answers: DemoAnswer[] = [];
  const exclusions: DemoExclusion[] = [];
  for (const { specId, lengthBucket } of specs) {
    const answer = accepted.get(specId);
    if (!answer) {
      exclusions.push({ specId, reason: "missing" });
      continue;
    }
    if (isOutOfBucket(answer.text, lengthWords[lengthBucket])) {
      exclusions.push({ specId, reason: "length" });
      continue;
    }
    const phrases = wordShingles(answer.text);
    if (hasNearDuplicate(phrases, shingles)) {
      exclusions.push({ specId, reason: "duplicate" });
      continue;
    }
    answers.push(answer);
    shingles.push(phrases);
  }
  return { answers, exclusions, unresolved: exclusions.map(item => item.specId), structurallyValid, violations };
}
