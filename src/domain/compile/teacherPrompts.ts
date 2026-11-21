import { codeIds, type Codebook, type CompiledSpec, type SyntheticExample } from "../codebook/types";
import { isCodebookExampleId } from "./identifiers";
import { buildSystemPrompt } from "./prompting/system";
import type { ParsedAnswer } from "./prompting/output";
import type { buildTargetedErrorSummary } from "./targetedRewrite";
import type { GenerationSpec } from "./specGrid";

export function codebookForTeacher<T extends Omit<Codebook, "hash">>(codebook: T): T {
  if (codebook.settings?.excludeExamplesFromTeacher) {
    return { ...codebook, codes: codebook.codes.map(code => ({ ...code, examples: [] })) };
  }
  // A saved example may still carry an ID made while its code was an invalid draft.
  const used = new Set(codebook.codes.flatMap(code => code.examples.map(example => example.id)));
  const codes = codebook.codes.map(code => {
    let ordinal = 1;
    const examples = code.examples.map(example => {
      if (isCodebookExampleId(example.id)) return example;
      while (used.has(`cb-${code.id}-${ordinal}`)) ordinal++;
      const id = `cb-${code.id}-${ordinal++}`;
      used.add(id);
      return { ...example, id };
    });
    return { ...code, examples };
  });
  return { ...codebook, codes };
}

export function buildT1Prompt(codebook: Omit<Codebook, "hash">, specs: readonly GenerationSpec[], stress = false) {
  return {
    systemInstruction: [
      stress ? "Write fictional, realistic English answers that stress-test a small classifier. Return only specId and text for each item."
        : "Write fictional, realistic English survey answers to train and test a small classifier. Return one item for each specId with text and a rationale of at most 20 words.",
      "The PRIMARY code must be the spec's TARGET under the codebook and primary rule. Follow the requested length, style and persona without reusing wording from definitions or examples.",
      "Hard positives use indirect wording and avoid label words. Boundary answers mention the CONFUSABLE factor but the primary rule must resolve to the TARGET.",
      "For OTHER boundary answers, refer to the confusable topic without describing a factor that fits its code.",
      ...(stress ? [
        "Make boundary cases genuinely ambiguous on first reading, with the codebook and primary rule still resolving them to TARGET.",
        "For multi_factor, express two codeable factors, TARGET and CONFUSABLE. Use effect size or mention order as required by the primary rule so TARGET wins.",
        "For no_factor, engage with the survey topic in specific terms without giving any factor that fits a substantive code.",
      ] : []),
      "Use no real quotes, names, employers, cities, email addresses or identifying numbers. No two answers may start with the same three words.",
    ].join("\n"),
    userPrompt: [
      `QUESTION: ${codebook.question}`,
      `LANGUAGE: ${codebook.language}`,
      `CODEBOOK JSON: ${JSON.stringify(codebookForTeacher(codebook))}`,
      `PRIMARY RULE: ${codebook.primaryRule}`,
      "KINDS: typical = clear case, hard_positive = indirect case, boundary = competing factor, vague = no concrete factor, off_topic = unrelated.",
      "SPECS (JSONL):",
      ...specs.map(spec => {
        if (!stress) return JSON.stringify(spec);
        const { split: _split, ...requestSpec } = spec;
        return JSON.stringify(requestSpec);
      }),
    ].join("\n"),
  };
}

interface Confusion {
  gold: string;
  pred: string;
  count: number;
  examples: { id: string; text: string; evidence?: string; kind: SyntheticExample["kind"] }[];
}

export function buildT2Prompt(
  codebook: Omit<Codebook, "hash">,
  basePrompt: string,
  train: readonly SyntheticExample[],
  predictions: readonly ParsedAnswer[],
  maxTokens: number,
  previousAttempt?: CompiledSpec,
) {
  if (train.some(row => row.split !== "train" || !/^[tx]/.test(row.id))) {
    throw new Error("T2 requires training data only.");
  }

  const teacherCodebook = codebookForTeacher(codebook);
  const teacherBaseline = codebook.settings?.excludeExamplesFromTeacher ? buildSystemPrompt(teacherCodebook) : basePrompt;
  const byId = new Map(predictions.map(prediction => [prediction.rowId, prediction]));
  const groups = new Map<string, Confusion>();
  const eligible = train.filter(row => !row.excluded);
  let correct = 0;
  for (const row of eligible) {
    const prediction = byId.get(row.id);
    if (!prediction) continue;
    if (prediction.code === row.code) {
      correct++;
      continue;
    }
    const key = JSON.stringify([row.code, prediction.code]);
    const group = groups.get(key) ?? { gold: row.code, pred: prediction.code, count: 0, examples: [] };
    group.count++;
    if (group.examples.length < 3) {
      group.examples.push({ id: row.id, text: row.text, evidence: prediction.evidence, kind: row.kind });
    }
    groups.set(key, group);
  }
  const perCode = codeIds(codebook).map(code => {
    const actual = eligible.filter(row => row.code === code);
    const predicted = eligible.filter(row => byId.get(row.id)?.code === code);
    const truePositive = actual.filter(row => byId.get(row.id)?.code === code).length;
    return {
      code,
      precision: predicted.length ? truePositive / predicted.length : 0,
      recall: actual.length ? truePositive / actual.length : 0,
    };
  });

  return {
    systemInstruction: [
      "Compile a codebook into short, concrete operational instructions for a small (~2–4B) on-device classifier. It reads the instructions fresh for each request and assigns one code per answer. It struggles with abstract definitions, negation and multi-step logic.",
      "Keep exactly the original code IDs and meanings, including OTHER. Fix the listed confusions with up to eight ordered 'If … then CODE' rules and at most four include cues and four exclude cues per code. Exclude cues should identify which code to use.",
      "Choose at most two few-shots per code and fourteen in total from the candidate IDs. Prefer misclassified boundary examples. Generalize the rules and avoid patches for individual phrasings.",
      `Fit the eventual prompt into ${maxTokens} tokens (roughly four characters per token). Explain the changes in changeNotes. Optionally flag up to five suspect training labels and propose up to eight targeted fictional examples for the most confused pairs.`,
    ].join("\n"),
    userPrompt: [
      `CODEBOOK JSON: ${JSON.stringify(teacherCodebook)}`,
      `CURRENT PROMPT:\n${teacherBaseline}`,
      `TRAIN ACCURACY: ${correct}/${eligible.length}`,
      `TRAIN PRECISION AND RECALL: ${JSON.stringify(perCode)}`,
      `TOP CONFUSIONS: ${JSON.stringify([...groups.values()].sort((a, b) => b.count - a.count).slice(0, 6))}`,
      `FEW-SHOT CANDIDATES: ${JSON.stringify([
        ...eligible.map(({ id, code, kind, text }) => ({ id, code, kind, text })),
        ...teacherCodebook.codes.flatMap(code => code.examples.map(example => ({ ...example, code: code.id }))),
      ])}`,
      ...(previousAttempt ? [`PREVIOUS ATTEMPT REJECTED. CHANGE NOTES: ${previousAttempt.changeNotes}`] : []),
    ].join("\n"),
  };
}

export function buildTargetedT2Prompt(
  codebook: Codebook, current: CompiledSpec, summary: ReturnType<typeof buildTargetedErrorSummary>,
  weak: readonly string[], candidates: readonly { id: string; code: string; text: string }[], maxTokens: number,
) {
  return {
    systemInstruction: [
      "Compile a codebook into concrete instructions for a small on-device classifier that assigns one code per answer.",
      "Keep all codes and their meanings. Change only the listed weak codes' definitions and cues, rules explicitly referencing weak code IDs, and few-shots whose gold code is weak. Return the complete compiled spec.",
      "Use up to four cues of each type per code, eight rules and two few-shots per code (fourteen total). Choose few-shots only from the supplied IDs. Generalize from the errors, avoiding patches for individual phrases.",
      `Fit the resulting system prompt into ${maxTokens} estimated tokens. Explain your edits in changeNotes.`,
    ].join("\n"),
    userPrompt: [
      `CODEBOOK JSON: ${JSON.stringify(codebookForTeacher(codebook))}`,
      `CURRENT SPEC: ${JSON.stringify(current)}`,
      `WEAK CODE IDS: ${JSON.stringify(weak)}`,
      `TRAIN ERRORS: ${JSON.stringify(summary)}`,
      `FEW-SHOT CANDIDATES: ${JSON.stringify(candidates)}`,
    ].join("\n"),
  };
}
