import { z } from "zod";
import type { DemoAnswer, reviewDemoResponses } from "../../domain/demo/quality";
import { DEMO_CHUNK_SIZE, type DemoSpec } from "../../domain/demo/specGrid";

const metricsSchema = z.object({
  model: z.string(), models: z.array(z.string()), attempts: z.number().int().positive(), latencyMs: z.number().nonnegative(),
});
const exclusionSchema = z.object({ specId: z.string(), reason: z.enum(["missing", "length", "duplicate"]) });
const chunkSchema = z.object({
  initial: metricsSchema,
  repair: metricsSchema.optional(),
  answers: z.array(z.object({ specId: z.string(), text: z.string().min(1) })),
  exclusions: z.array(exclusionSchema),
  initialExclusions: z.array(exclusionSchema),
});
const cacheSchema = z.object({ fingerprint: z.string(), chunks: z.array(chunkSchema) });

export type DemoCall = z.infer<typeof metricsSchema>;
export type CompletedChunk = z.infer<typeof chunkSchema>;
export type DemoRequest = (specs: readonly DemoSpec[], phase: "initial" | "repair", previous?: readonly DemoAnswer[]) =>
  Promise<{ reviewed: ReturnType<typeof reviewDemoResponses>; metrics: DemoCall }>;

interface DemoStorage {
  read(): string | null;
  write(value: string): void;
  clear(): void;
}

export function createDemoRunner({ specs, fingerprint, request, storage }: {
  specs: readonly DemoSpec[]; fingerprint: string; request: DemoRequest; storage: DemoStorage;
}) {
  const groups = Array.from({ length: Math.ceil(specs.length / DEMO_CHUNK_SIZE) }, (_, i) =>
    specs.slice(i * DEMO_CHUNK_SIZE, (i + 1) * DEMO_CHUNK_SIZE),
  );
  let running: Promise<CompletedChunk[]> | undefined;

  function read(): CompletedChunk[] {
    const saved = storage.read();
    if (!saved) return [];
    let raw: unknown;
    try { raw = JSON.parse(saved); } catch { return []; }
    const result = cacheSchema.safeParse(raw);
    if (!result.success || result.data.fingerprint !== fingerprint || result.data.chunks.length > groups.length) return [];

    for (const [index, chunk] of result.data.chunks.entries()) {
      const expected = new Set(groups[index].map(spec => spec.specId));
      const decided = [...chunk.answers, ...chunk.exclusions].map(item => item.specId);
      if (decided.length !== expected.size || decided.some(id => !expected.delete(id))) return [];
    }
    return result.data.chunks;
  }

  async function generate(onUpdate?: (chunks: readonly CompletedChunk[]) => void) {
    const completed = read();
    const accepted = completed.flatMap(chunk => chunk.answers);
    for (const specs of groups.slice(completed.length)) {
      const { reviewed: initial, metrics } = await request(specs, "initial", accepted);
      const chunk: CompletedChunk = {
        initial: metrics, answers: initial.answers, exclusions: initial.exclusions,
        initialExclusions: initial.exclusions,
      };
      if (initial.unresolved.length) {
        const unresolved = new Set(initial.unresolved);
        const repairSpecs = specs.filter(spec => unresolved.has(spec.specId));
        const { reviewed: repaired, metrics } = await request(repairSpecs, "repair", [...accepted, ...initial.answers]);
        chunk.repair = metrics;
        chunk.answers = [...initial.answers, ...repaired.answers];
        chunk.exclusions = repaired.exclusions;
      }

      completed.push(chunk);
      accepted.push(...chunk.answers);
      storage.write(JSON.stringify({ fingerprint, chunks: completed }));
      onUpdate?.([...completed]);
    }
    return completed;
  }

  return {
    read,
    run(onUpdate?: (chunks: readonly CompletedChunk[]) => void) {
      return running ??= generate(onUpdate).finally(() => { running = undefined; });
    },
    reset() {
      if (running) throw new Error("Wait for generation to finish before resetting the cache.");
      storage.clear();
    },
    chunkCount: groups.length,
  };
}
