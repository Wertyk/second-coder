import { OTHER, type Codebook } from "../codebook/types";
import { mulberry32, shuffle } from "../shared/rng";

export const DEMO_SEED = 20261119;
export const DEMO_CHUNK_SIZE = 20;
export const demoTarget = {
  WORKLOAD: 45, BOUNDARIES: 40, ISOLATION: 35, MEETINGS_COMMS: 30,
  FLEXIBILITY: 35, HOME_SETUP: 20, CAREGIVING: 20, OTHER: 15,
} as const;

export const lengthWords = { short: [5, 15], medium: [16, 50], long: [51, 110] } as const;
const lengthTargets = { short: 72, medium: 120, long: 48 } as const;
const otherKinds = ["vague", "off_topic", "remote_work_no_factor"] as const;

export type DemoCode = keyof typeof demoTarget;
export type LengthBucket = keyof typeof lengthWords;
export type DemoKind = "single_factor" | "mixed_factors" | (typeof otherKinds)[number];
export interface DemoSpec {
  specId: string;
  primaryCode: DemoCode;
  secondaryCode?: Exclude<DemoCode, typeof OTHER>;
  kind: DemoKind;
  lengthBucket: LengthBucket;
  persona: { role: string; household: string; yearsRemote: number };
  style: string;
}

const roles = ["support agent", "accountant", "software tester", "editor", "project coordinator", "designer", "research assistant", "sales analyst", "operations manager"];
const households = ["lives alone", "with housemates", "with partner", "with children", "with older relative", "shared multigenerational home"];
const styles = ["terse and direct", "casual with a typo", "list-like", "hedged", "formal and specific", "reflective", "upbeat", "frustrated", "dry humor"];

export function demoSpecGrid(codebook: Pick<Codebook, "codes">, seed = DEMO_SEED): DemoSpec[] {
  const random = mulberry32(seed);
  const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)];
  const primaryCodes = shuffle((Object.keys(demoTarget) as DemoCode[])
    .flatMap(code => Array<DemoCode>(demoTarget[code]).fill(code)), seed);
  const buckets = shuffle((Object.keys(lengthWords) as LengthBucket[])
    .flatMap(bucket => Array<LengthBucket>(lengthTargets[bucket]).fill(bucket)), seed + 1);
  const secondarySlots = new Set(shuffle(primaryCodes.flatMap((code, index) => code === OTHER ? [] : [index]), seed + 2).slice(0, 60));
  const primaryOptions = (Object.keys(demoTarget) as DemoCode[]).filter(code => code !== OTHER);
  const byCode = new Map(codebook.codes.map(code => [code.id, code]));
  let otherIndex = 0;

  return primaryCodes.map((primaryCode, index) => {
    const secondaryOptions = primaryOptions.filter(code => code !== primaryCode);
    const linked = byCode.get(primaryCode)?.exclude.flatMap(({ seeCode }) =>
      secondaryOptions.filter(code => code === seeCode),
    ) ?? [];
    const secondaryCode = secondarySlots.has(index) ? pick(linked.length && random() < 0.7 ? linked : secondaryOptions) : undefined;
    return {
      specId: `s${String(index + 1).padStart(3, "0")}`,
      primaryCode,
      ...(secondaryCode && { secondaryCode }),
      kind: primaryCode === OTHER ? otherKinds[otherIndex++ % otherKinds.length] : secondaryCode ? "mixed_factors" : "single_factor",
      lengthBucket: buckets[index],
      persona: { role: pick(roles), household: pick(households), yearsRemote: 1 + Math.floor(random() * 9) },
      style: pick(styles),
    };
  });
}
