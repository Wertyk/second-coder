import { isCodeId, OTHER, type Codebook, type CompiledPrompt, type CompiledSpec, type SyntheticExample } from "../../codebook/types";

const EXAMPLES_HEADER = "EXAMPLES";
const OUTPUT_HEADER = "OUTPUT";

export function baselineSpec(codebook: Omit<Codebook, "hash">): CompiledSpec {
  const baselineCodes = codebook.codes.map(code => ({
    id: code.id, definition: code.definition, includeCues: code.include,
    excludeCues: code.exclude.map(cue => cue.seeCode ? `${cue.text} → use ${cue.seeCode}` : cue.text),
  }));
  const codes = [...baselineCodes, {
    id: OTHER, definition: codebook.other.definition, includeCues: [], excludeCues: [],
  }];
  return {
    codes, rules: [], changeNotes: "",
    fewShotIds: codebook.codes.flatMap(code => code.examples.slice(0, 1).map(example => example.id)),
  };
}

export function buildSystemPrompt(
  codebook: Omit<Codebook, "hash">,
  spec = baselineSpec(codebook),
  train: readonly SyntheticExample[] = [],
  mode: "batch" | "enum" | "audit" = "batch",
): string {
  const researcherExamples = codebook.codes.flatMap(code => code.examples.map(example => ({ ...example, code: code.id })));
  const pool = new Map([...researcherExamples, ...train.filter(row => row.split === "train" && !row.excluded)].map(row => [row.id, row]));
  const examples = spec.fewShotIds
    .map(id => {
      const item = pool.get(id);
      if (!item) throw new Error(`Unknown or ineligible few-shot id: ${id}`);
      return `${JSON.stringify(item.text)} -> ${item.code}`;
    });
  const rules = [codebook.primaryRule, ...spec.rules];
  const output = mode === "enum"
    ? "Return only the code for a1."
    : mode === "audit"
    ? "The input is a JSON array of survey answers with id and text. Return one item per input id with id, code, and confidence.\nhigh = clearly one code, medium = two codes plausible, low = guessing."
    : "For each answer a1..aN: evidence = up to 8 words copied exactly from the answer; code; confidence:\nhigh = clearly one code, medium = two codes plausible, low = guessing.";

  return [
    `You code answers to the survey question: ${JSON.stringify(codebook.question)}.`,
    "Give each answer exactly ONE code from the list. If multiple codes fit, apply the primary rule.",
    "Use OTHER for off-topic answers, answers naming no codeable factor, and answers too vague to classify.",
    "",
    "CODES",
    ...spec.codes.flatMap(code => [
      `${code.id}: ${code.definition}`,
      ...code.includeCues.length ? [`  Yes: ${code.includeCues.join("; ")}`] : [],
      ...code.excludeCues.length ? [`  No: ${code.excludeCues.join("; ")}`] : [],
    ]),
    "",
    "RULES (apply in order)",
    ...rules.map((rule, i) => `${i + 1}. ${rule}`),
    ...(examples.length ? ["", EXAMPLES_HEADER, ...examples] : []),
    "",
    OUTPUT_HEADER,
    output,
  ].join("\n");
}

/** Recover the ownership of examples from the stored renderer output in fewShotIds order. */
export function renderedFewShots({ spec, systemPrompt }: Pick<CompiledPrompt, "spec" | "systemPrompt">) {
  if (!spec.fewShotIds.length) return [];
  const exampleHeader = `\n\n${EXAMPLES_HEADER}\n`;
  const outputStart = systemPrompt.lastIndexOf(`\n\n${OUTPUT_HEADER}\n`);
  const exampleStart = systemPrompt.lastIndexOf(exampleHeader, outputStart);
  if (outputStart < 0 || exampleStart < 0) return [];
  const lines = systemPrompt.slice(exampleStart + exampleHeader.length, outputStart).split("\n");
  if (lines.length !== spec.fewShotIds.length) return [];
  return lines.flatMap((line, i) => {
    const separator = line.lastIndexOf('" -> ');
    const code = separator >= 0 ? line.slice(separator + 5) : "";
    return line.startsWith('"') && isCodeId(code) ? [{ id: spec.fewShotIds[i], code, rendered: line }] : [];
  });
}
