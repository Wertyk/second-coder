import { license, version } from "../../../package.json";
import { codebookHash, hashText } from "../../domain/codebook/hash";
import { buildDemoCsv } from "../../domain/demo/csv";
import { DEMO_SEED, demoTarget, lengthWords, type DemoSpec } from "../../domain/demo/specGrid";
import { demoCodebook } from "../demo/codebook";
import { generatorPromptTemplate, generatorSystemPrompt } from "./prompt";
import type { CompletedChunk } from "./runner";

function countBy<T>(items: readonly T[], key: (item: T) => string) {
  const counts: Record<string, number> = {};
  for (const item of items) {
    const value = key(item);
    counts[value] = (counts[value] ?? 0) + 1;
  }
  return counts;
}

export function demoSummary(specs: readonly DemoSpec[], chunks: readonly CompletedChunk[]) {
  const answers = chunks.flatMap(chunk => chunk.answers);
  const validIds = new Set(answers.map(answer => answer.specId));
  const validSpecs = specs.filter(spec => validIds.has(spec.specId));
  const byCode = countBy(validSpecs, spec => spec.primaryCode);
  return {
    answers,
    missingRows: specs.length - answers.length,
    countsPerCode: Object.fromEntries(Object.keys(demoTarget).map(code => [code, byCode[code] ?? 0])),
    countsPerKind: Object.fromEntries(Object.entries(countBy(specs, spec => spec.kind))
      .map(([kind]) => [kind, validSpecs.filter(spec => spec.kind === kind).length])),
  };
}

export async function generatorHashes(crypto: Pick<SubtleCrypto, "digest">) {
  const [systemPrompt, promptTemplate, codebook] = await Promise.all([
    hashText(generatorSystemPrompt, crypto),
    hashText(generatorPromptTemplate, crypto),
    codebookHash(demoCodebook, crypto),
  ]);
  return { systemPrompt, promptTemplate, codebook };
}

export function demoArtifacts(
  specs: readonly DemoSpec[], chunks: readonly CompletedChunk[], hashes: Awaited<ReturnType<typeof generatorHashes>>, date: string,
) {
  const { answers, missingRows, countsPerCode, countsPerKind } = demoSummary(specs, chunks);
  const { responsesCsv, intendedCsv } = buildDemoCsv(specs, answers);
  const chunkRecords = chunks.map(({ answers, ...chunk }, index) => ({
    chunk: index + 1, valid: answers.length, ...chunk,
  }));
  const models = [...new Set(chunkRecords.flatMap(chunk => [...chunk.initial.models, ...(chunk.repair?.models ?? [])]))];
  const metadata = {
    appVersion: version, date, models, seed: DEMO_SEED, language: "en",
    targetRows: specs.length, validRows: answers.length, missingRows,
    specGrid: {
      targetsByCode: demoTarget, targetsByKind: countBy(specs, spec => spec.kind),
      lengths: countBy(specs, spec => spec.lengthBucket), wordRanges: lengthWords,
      withSecondaryFactor: specs.filter(spec => spec.secondaryCode).length,
    },
    countsPerCode, countsPerKind,
    exclusions: chunks.flatMap(chunk => chunk.exclusions),
    repairCalls: chunkRecords.filter(chunk => chunk.repair).length,
    hashes: { algorithm: "SHA-256", ...hashes },
    chunks: chunkRecords,
  };
  const card = `# SYNTHETIC — Remote Work Wellbeing

This English-language survey dataset is fully synthetic and fictional. It contains ${answers.length} responses generated with Firebase AI Logic. Models used in generation and repair were ${models.join(", ")}. See \`generation.json\` for the model, attempts, and latency of each call.

A seeded grid varied the primary factor, optional secondary factor, persona, style, and length. Each chunk requested up to 20 responses. Length checks and word 3-shingle Jaccard screening filtered candidates, followed by one repair request for any rejected or missing specs in each chunk. The dataset has ${missingRows} missing rows against a target of ${specs.length}. The exported responses were shuffled with seed ${DEMO_SEED}.

The labels in \`intended.csv\` came from the input specs. They are generator intent rather than independent human judgments. The author will add human gold labels in a later step.

The quotas and language styles were designed for a demonstration. They cannot establish the prevalence of real experiences, and a model response may still express a different primary factor than intended.

License \`${license}\`, matching the repository.
`;
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  return {
    "responses.csv": responsesCsv,
    "intended.csv": intendedCsv,
    "codebook.json": json({ ...demoCodebook, hash: hashes.codebook }),
    "generation.json": json(metadata),
    "DATA_CARD.md": card,
  };
}
