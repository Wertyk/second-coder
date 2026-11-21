import type { DeviceModelPort } from "../../src/application/ports/deviceModel";
import type { CodingLabel } from "../../src/application/ports/codingRun";
import type { DemoGoldSource } from "../../src/application/ports/reliability";
import { reliability } from "../../src/application/usecases/reliability";
import type { PromptVersion } from "../../src/domain/compile/report";
import { papaparseCsv } from "../../src/infrastructure/io/papaparseCsv";
import type { LocalDatabase } from "../../src/infrastructure/persistence/dexie/db";
import { dexieReliability } from "../../src/infrastructure/persistence/dexie/reliability";
import { codingConfig } from "./coding";
import { book } from "./fixtures";

export function reliabilityFixture(db: LocalDatabase, demo: DemoGoldSource = { loadGold: async () => null },
  device?: Pick<DeviceModelPort, "state">) {
  const store = dexieReliability(db);
  const config = codingConfig();
  let time = 100;
  const clock = { now: () => ++time };
  return { store, config, clock, service: reliability({ store, config, clock, device, csv: papaparseCsv, demo, newSeed: () => 42 }) };
}

export async function setCodebook(db: LocalDatabase, prompt: PromptVersion) {
  await db.codebooks.add({
    id: prompt.codebookId, hash: prompt.codebookHash, version: 1, projectId: prompt.projectId,
    json: { ...book, hash: prompt.codebookHash, version: 1 },
  });
}

export function prediction(prompt: PromptVersion, rowId: string, changes: Partial<CodingLabel> = {}): CodingLabel {
  return {
    id: `prediction:${rowId}`, rowId, code: "AA", confidence: "high", evidence: "answer",
    coder: "nano", round: "independent", codebookHash: prompt.codebookHash, promptVersionId: prompt.id,
    routing: "auto", inferenceSource: "on_device", createdAt: 10, ...changes,
  };
}
