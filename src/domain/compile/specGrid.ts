import { OTHER, type Code, type Codebook, type SyntheticKind, type SyntheticSplit } from "../codebook/types";
import { mulberry32 } from "../shared/rng";

export interface GenerationSpec {
  id: string;
  split: SyntheticSplit;
  code: string;
  kind: SyntheticKind;
  confusableWith?: string;
  words: readonly [number, number];
  style: string;
  persona: { role: string; household: string; yearsRemote: number; country: string };
}

const styles = ["terse", "rambling", "formal", "casual with typos", "list-like", "hedged", "mildly sarcastic"];
const roles = ["designer", "support agent", "analyst", "manager", "developer", "editor"];
const households = ["lives alone", "with partner", "with children", "with housemates", "with an older relative"];
const countries = ["Canada", "Ireland", "New Zealand", "United Kingdom", "United States"];
const splits = ["train", "val"] as const;

function overlap(a: string, b: string): number {
  const left = new Set(a.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const right = new Set(b.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const union = new Set([...left, ...right]);
  return union.size ? [...left].filter(word => right.has(word)).length / union.size : 0;
}

function confusables(code: Code, codes: readonly Code[], linkedOnly = false): string[] {
  const others = codes.filter(other => other.id !== code.id);
  const ranked = others.map(other => ({ id: other.id, score: overlap(code.definition, other.definition) }))
    .sort((a, b) => b.score - a.score).map(other => other.id);
  const linked = code.exclude.map(cue => cue.seeCode)
    .filter((id): id is string => id !== undefined && (id === OTHER || ranked.includes(id)));
  return [...new Set(linkedOnly && linked.length ? linked : [...linked, ...ranked])];
}

export function specGrid(codebook: Pick<Codebook, "codes">, perClass: 4 | 6, seed: number): GenerationSpec[] {
  const standard: SyntheticKind[] = perClass === 4
    ? ["typical", "hard_positive", "boundary", "boundary"]
    : ["typical", "typical", "hard_positive", "boundary", "boundary", "boundary"];
  const other: SyntheticKind[] = ["vague", "vague", "off_topic", ...Array<SyntheticKind>(perClass - 3).fill("boundary")];
  return seededGrid(seed, () => [
    ...codebook.codes.flatMap(code => codeSpecs(code.id, standard, confusables(code, codebook.codes))),
    ...codeSpecs(OTHER, other, codebook.codes.map(code => code.id)),
  ]);
}

type SpecKind = Pick<GenerationSpec, "code" | "kind" | "confusableWith">;

function codeSpecs(code: string, kinds: readonly SyntheticKind[], related: readonly string[]): SpecKind[] {
  let boundary = 0;
  return kinds.map(kind => ({
    code, kind,
    ...(kind === "boundary" && related.length > 0 && { confusableWith: related[boundary++ % related.length] }),
  }));
}

export function stressSpecGrid(codebook: Pick<Codebook, "codes">, perClass: number, seed: number): GenerationSpec[] {
  const standard: SyntheticKind[] = ["typical", "hard_positive", ...Array<SyntheticKind>(Math.max(4, perClass - 2)).fill("boundary")];
  const other = codeSpecs(OTHER, ["vague", "vague", "off_topic", "off_topic", "no_factor", "no_factor"], []);
  const standardSpecs = codebook.codes.flatMap(code => codeSpecs(code.id, standard, confusables(code, codebook.codes, true)));
  return seededGrid(seed, random => {
    const codes = codebook.codes;
    const start = Math.floor(random() * codes.length);
    const multi = [0, 1].map(offset => {
      const code = codes[(start + offset) % codes.length];
      const related = confusables(code, codes, true).find(id => id !== OTHER) ?? codes.find(other => other !== code)?.id;
      return { code: code.id, kind: "multi_factor" as const, confusableWith: related };
    });
    return [...standardSpecs, ...other, ...multi];
  });
}

function seededGrid(seed: number, kinds: (random: () => number) => SpecKind[]): GenerationSpec[] {
  const random = mulberry32(seed);
  const pick = <T,>(options: readonly T[]) => options[Math.floor(random() * options.length)];

  return splits.flatMap(split => kinds(random).map((spec, index): GenerationSpec => {
    const length = random();
    return {
      ...spec,
      id: `${split === "train" ? "t" : "v"}${String(index + 1).padStart(3, "0")}`,
      split,
      words: length < 0.3 ? [5, 15] : length < 0.8 ? [16, 50] : [51, 110],
      style: pick(styles),
      persona: { role: pick(roles), household: pick(households), yearsRemote: 1 + Math.floor(random() * 12), country: pick(countries) },
    };
  }));
}
