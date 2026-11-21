import type { Codebook } from "../../domain/codebook/types";
import { lengthWords, type DemoSpec } from "../../domain/demo/specGrid";

export const generatorSystemPrompt = [
  "Write realistic, fully fictional English answers to the remote-work wellbeing survey question in the codebook.",
  "Write one natural first-person response for each spec. Return only an items array of objects with specId and text, following the JSON schema.",
  "Use the persona as background. Vary vocabulary, openings, detail, tone and syntax, and follow the assigned style without naming it.",
  "The strongest stated effect must fit the primary code under the codebook's primary rule. If a secondary code is supplied, mention it briefly and make the primary effect clearly stronger.",
  "For OTHER, vague answers name no concrete factor, off_topic answers are unrelated, and remote_work_no_factor answers mention remote work without naming any codeable effect.",
  "Use no real quotes, names, employers, cities, email addresses, or identifying details. Avoid copying codebook examples, uncommon phrases, or earlier answers.",
  `Use these word ranges: ${Object.entries(lengthWords).map(([name, [min, max]]) => `${name} ${min}–${max}`).join(", ")}.`,
].join("\n");

export const generatorPromptTemplate = [
  "CODEBOOK",
  "{codebook}",
  "MODE",
  "{mode}",
  "SPECS",
  "{specs}",
].join("\n");

export function demoPrompt(codebook: Omit<Codebook, "hash">, specs: readonly DemoSpec[], phase: "initial" | "repair") {
  const values = {
    codebook: JSON.stringify(codebook),
    mode: phase === "initial" ? "Write fresh answers for the supplied specs." : "Write fresh replacements for the supplied specs. Use distinct wording and stay within the assigned word ranges.",
    specs: JSON.stringify(specs),
  };
  return generatorPromptTemplate.replace(/\{(codebook|mode|specs)\}/g, (_, key: keyof typeof values) => values[key]);
}
