import { csvCell } from "../dataset/csv";
import { shuffle } from "../shared/rng";
import type { DemoAnswer } from "./quality";
import { DEMO_SEED, type DemoSpec } from "./specGrid";

export function buildDemoCsv(specs: readonly DemoSpec[], answers: readonly DemoAnswer[], seed = DEMO_SEED) {
  const specById = new Map(specs.map(spec => [spec.specId, spec]));
  const responses = ["row_id,text"];
  const intended = ["row_id,intended_code,secondary_code,kind,length_bucket"];
  for (const [index, answer] of shuffle(answers, seed).entries()) {
    const spec = specById.get(answer.specId);
    if (!spec) throw new Error("The export contains an unknown spec ID.");
    const rowId = `r${String(index + 1).padStart(3, "0")}`;
    responses.push([rowId, answer.text].map(csvCell).join(","));
    intended.push([rowId, spec.primaryCode, spec.secondaryCode ?? "", spec.kind, spec.lengthBucket].map(csvCell).join(","));
  }
  return { responsesCsv: [...responses, ""].join("\r\n"), intendedCsv: [...intended, ""].join("\r\n") };
}
