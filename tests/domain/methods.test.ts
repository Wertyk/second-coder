import { describe, expect, it } from "vitest";
import { canonicalizeMethodsOutput, methodsLedger, methodsTemplate, numbersPreserved, type MethodsAggregates } from "../../src/domain/reliability/methods";
import { entry } from "../fakes/fixtures";


const base: MethodsAggregates = { rows: 240, codes: 8, bookVersion: 1, bookHash: "abcdef", language: "en",
  appVersion: "0.1.0", demo: false, onDevice: 0, inCloud: 0, unknown: 0, unconsented: 0, models: [], nano: 0,
  rule: 0, auto: 0, reviewed: 0, routed: 0 };

describe("Methods template and polishing", () => {
  it("omits absent pre-flight, reference, audit and routing clauses", () => {
    expect(methodsTemplate(base)).toMatchSnapshot();
    const { text } = methodsTemplate(base);
    expect(text).toContain("N = 240");
    for (const absent of ["stress", "researcher", "audit", "auto-accepted"]) expect(text).not.toContain(absent);
  });

  it("discloses author and AI reference sources, sample limitations and synthetic data", () => {
    const gold = { source: "author" as const, n: 40, seed: 42, kappa: 0.7, ciLow: 0.5, ciHigh: 0.9,
      band: "substantial", perCode: { WORKLOAD: { kappa: 0.55, flag: null }, ISOLATION: { kappa: 0.9, flag: null } } };
    expect(methodsTemplate({ ...base, gold }).text).toContain("independently coded by the researcher");
    const demo = methodsTemplate({ ...base, demo: true, gold: { ...gold, source: "ai_reviewed" },
      calibration: { calibrationSource: "recorded", recordingLabel: "Recorded calibration" } });
    const ai = demo.text;
    for (const phrase of ["coded by an AI reference coder and accepted by the author",
      "model-to-model agreement, not human inter-rater reliability", "fewer than 50", "WORKLOAD", "data are synthetic"]) {
      expect(ai).toContain(phrase);
    }
    expect(numbersPreserved(ai, ai)).toBe(true);
    expect(demo).toMatchSnapshot();
  });

  it("reports actual pre-flight, confidence routing, adjudication and audit facts", () => {
    const report = methodsTemplate({ ...base, nano: 180, rule: 20, onDevice: 180, auto: 160, reviewed: 10, routed: 40, autoKappa: 0.8,
      teacherConfiguration: { initial: ["gemini-3.5-flash-lite", "gemini-4-hydrogen"], changes: [] },
      preflight: { train: 48, val: 48, selectedAccuracy: 0.92, flaggedAtBaseline: ["WORKLOAD"], fixedFromBaseline: [], flaggedInSelectedVersion: ["WORKLOAD"],
        accepted: false, attempted: true,
        levels: ["high", "medium"], pooledAccuracy: 0.96, source: "on_device" },
      adjudication: { disagreements: 20, resolved: 8, revisionRate: 0.25 },
      audit: { sent: 30, models: ["gemini-3.8-flash"], nanoKappa: 0.6, goldKappa: 0.7 } });
    expect(report).toMatchSnapshot();
    const { text } = report;
    for (const phrase of ["48 training", "48 held-out", "WORKLOAD", "Cloud teacher models were configured as gemini-3.5-flash-lite, then gemini-4-hydrogen.", "92.0%", "rewrite was rejected",
      "high + medium", "96.0%", "Of the 200 coded responses, 160", "40 were routed", "reviewed 10", "0.80",
      "Of the 20 disagreements, 8 were adjudicated", "25.0%", "30 consented responses", "gemini-3.8-flash", "no other response text left the device"]) {
      expect(text).toContain(phrase);
    }
  });

  it("rejects changed or added numbers, code IDs and model names", () => {
    const template = "WORKLOAD used gemini-3.5-flash-lite for 12 rows at 90%.";
    const tokens = ["WORKLOAD", "gemini-3.5-flash-lite"];
    expect(numbersPreserved(template, "For 12 rows, gemini-3.5-flash-lite coded WORKLOAD at 90%.", tokens)).toBe(true);
    for (const out of [template.replace("12", "13"), template + " 12", template.replace("WORKLOAD", ""),
      template.replace("-flash-lite", "-flash"), template.replace("90%", "90"), template.replace("12", "12,000")]) {
      expect(numbersPreserved(template, out, tokens)).toBe(false);
    }
  });
});

it("uses dispatched coding item counts and omits the audit privacy claim when other rows left the device", () => {
  const facts = methodsLedger([
    entry({ feature: "coding/code", items: 5 }),
    entry({ feature: "coding/code/retry", items: 2 }),
    entry({ feature: "coding/code", items: 3, attempts: 0, inferenceSource: null }),
    entry({ feature: "coding/code", items: 4, inferenceSource: "in_cloud", status: "violation" }),
    entry({ feature: "reliability/audit", instance: "auditor", dataClass: "REAL_CONSENTED",
      mode: "only_in_cloud", items: 30, inferenceSource: "in_cloud", model: "gemini-3.8-flash" }),
  ]);
  expect(facts).toMatchObject({ onDevice: 7, inCloud: 4, unconsented: 4, audit: { sent: 30, models: ["gemini-3.8-flash"] } });
  const { text } = methodsTemplate({ ...base, ...facts });
  expect(text).toContain("30 consented responses");
  expect(text).toContain("4 response items as sent outside");
  expect(text).not.toContain("no other response text left the device");
});

it.each([8, 11, 18])("uses an before a %s-code codebook", codes => {
  expect(methodsTemplate({ ...base, codes }).text).toContain(`used an ${codes}-code codebook`);
});

it.each([
  ["non-plain LaTeX delimiters", (text: string) => text.replace("κ", "$κ^{}$")],
  ["unsupported LaTeX command", (text: string) => text.replace("κ", "\\alpha")],
  ["lost κ", (text: string) => text.replace("κ", "agreement")],
  ["added κ", (text: string) => "κ " + text],
  ["lost ±", (text: string) => text.replace("±", "plus or minus")],
  ["lost en dash", (text: string) => text.replace("–", "to ")],
  ["Markdown bold", (text: string) => "**" + text + "**"],
  ["Markdown underline", (text: string) => "__" + text + "__"],
  ["Markdown inline code", (text: string) => "`" + text + "`"],
  ["Markdown heading", (text: string) => "  # " + text],
  ["Markdown heading on a new line", (text: string) => text.replace("κ", "\n# κ")],
  ["HTML", (text: string) => "<strong>" + text + "</strong>"],
  ["lost citation", (text: string) => text.replace("Landis & Koch", "the authors")],
  ["lost code", (text: string) => text.replaceAll("WORKLOAD", "it")],
])("rejects %s when polishing Methods", (_name, modify) => {
  const template = "The study reported κ = 0.75 ± 0.15, CI 0.60–0.90 (Landis & Koch, 1977). WORKLOAD used WORKLOAD.";
  expect(numbersPreserved(template, template)).toBe(true);
  expect(numbersPreserved(template, canonicalizeMethodsOutput(modify(template)))).toBe(false);
});

it("locks the AI reference in the auditor clause and protects the descriptive citation", () => {
  const result = methodsTemplate({ ...base,
    gold: { source: "ai_reviewed", n: 60, seed: 42, kappa: 0.7, ciLow: 0.5, ciHigh: 0.9, band: "substantial", perCode: {} },
    audit: { sent: 30, models: ["gemini-3.8-flash"], goldKappa: 0.8 },
  });
  expect(result.text).toContain("between the auditor and the AI reference");
  expect(result.text).not.toContain("auditor and independent reference");
  expect(result.lockedDisclosures).toContain("coded by an AI reference coder and accepted by the author");
  expect(result.descriptive).not.toContain("AI reference");
  expect(result.descriptive).toContain("Cohen’s κ between the comparison model and the reference was 0.80.");
  expect(result.lockedDisclosures).not.toContain("0.80");
  expect(result.protectedTerms).toContain("Landis & Koch");
});

it("distinguishes baseline flags, codes resolved by the rewrite and selected flags", () => {
  const preflight = { train: 48, val: 48, selectedAccuracy: 0.92, flaggedAtBaseline: ["BOUNDARIES", "FLEXIBILITY"],
    fixedFromBaseline: ["BOUNDARIES", "FLEXIBILITY"], flaggedInSelectedVersion: ["MEETINGS_COMMS"],
    accepted: true, attempted: true,
    levels: ["high"] as const, pooledAccuracy: 0.96, source: "on_device" as const };
  const { text, protectedTerms } = methodsTemplate({ ...base, preflight: { ...preflight, levels: [...preflight.levels] },
    teacherConfiguration: { initial: ["gemini-4-hydrogen", "gemini-3.5-flash-lite"], changes: [] } });
  expect(text).toContain("Cloud teacher models were configured as gemini-4-hydrogen, then gemini-3.5-flash-lite.");
  expect(text).toContain("Training flagged BOUNDARIES and FLEXIBILITY at baseline, and the accepted rewrite resolved them.");
  expect(text).toContain("MEETINGS_COMMS was flagged in the selected version.");
  expect(text.match(/BOUNDARIES/g)).toHaveLength(1);
  expect(text.match(/FLEXIBILITY/g)).toHaveLength(1);
  expect(protectedTerms).toEqual(expect.arrayContaining(["BOUNDARIES", "FLEXIBILITY", "MEETINGS_COMMS"]));
  expect(methodsTemplate({ ...base, preflight: { ...preflight, levels: [...preflight.levels] },
    teacherConfiguration: { initial: ["gemini-4-hydrogen"], changes: [] } }).text)
    .toContain("The cloud teacher model was configured as gemini-4-hydrogen.");
});

it.each([
  ["\\kappa", "κ"],
  ["$\\kappa$", "κ"],
  ["\\(\\kappa\\)", "κ"],
  ["Cohen’s kappa and Kappa", "Cohen’s κ and κ"],
  ["kappas, myKappa, kappa2, βkappa, and KAPPA", "kappas, myKappa, kappa2, βkappa, and KAPPA"],
  ["$kappa$ and \\(Kappa\\)", "κ and κ"],
  ["95\\%", "95%"],
  ["$0.82 \\pm 0.07$", "0.82 ± 0.07"],
  ["0.79--0.97", "0.79–0.97"],
  ["$N = 240$", "N = 240"],
  ["\\(N = 240\\)", "N = 240"],
  ["$216 (90.0%)$", "216 (90.0%)"],
  ["\\(216 (90.0%)\\)", "216 (90.0%)"],
  ["$216 (90.0%$) were auto-accepted and $24$ were routed.", "216 (90.0%) were auto-accepted and 24 were routed."],
  ["$\\frac{1}{2}$", "$\\frac{1}{2}$"],
  ["\\(0.82^2\\)", "\\(0.82^2\\)"],
  ["$<b>N</b>$", "$<b>N</b>$"],
  ["$$N = 240$$", "$$N = 240$$"],
  ["an unrelated -- dash", "an unrelated -- dash"],
  ["\\kappax", "\\kappax"],
  ["Cohen s κ was 0.88.", "Cohen’s κ was 0.88."],
  ["Cohen's κ was 0.88.", "Cohen’s κ was 0.88."],
  ["Cohen’s κ was 0.88.", "Cohen’s κ was 0.88."],
  ["Cohens method", "Cohens method"],
])("canonicalizes %s to %s", (input, expected) => {
  expect(canonicalizeMethodsOutput(input)).toBe(expected);
});

it("accepts Nano's inline LaTeX κ and plain numeric math after canonicalization", () => {
  const template = "For N = 240, Cohen’s κ was 0.82 (95% CI 0.79–0.97).";
  const raw = "For $N = 240$, Cohen’s $\\kappa$ was 0.82 (95\\% CI 0.79--0.97).";
  expect(numbersPreserved(template, raw)).toBe(false);
  expect(canonicalizeMethodsOutput(raw)).toBe(template);
  expect(numbersPreserved(template, canonicalizeMethodsOutput(raw))).toBe(true);
  expect(numbersPreserved(template, canonicalizeMethodsOutput(raw.replace("240", "240^{ }")))).toBe(false);
});

it("accepts merged code mentions and rejects new codes or model names", () => {
  const template = "Training flagged BOUNDARIES and FLEXIBILITY. Gemini Nano resolved BOUNDARIES and FLEXIBILITY.";
  const merged = "Training flagged BOUNDARIES and FLEXIBILITY, and Gemini Nano resolved the flags.";
  const terms = ["BOUNDARIES", "FLEXIBILITY", "Gemini Nano"];
  expect(numbersPreserved(template, merged, terms)).toBe(true);
  expect(numbersPreserved(template, merged.replace("the flags", "both"), terms)).toBe(false);
  expect(numbersPreserved(template, merged + " Training also flagged WORKLOAD.", terms)).toBe(false);
  expect(numbersPreserved(template, merged + " Gemma took part.", terms)).toBe(false);
  expect(numbersPreserved(template, merged + " GPT helped.", terms)).toBe(false);
  expect(numbersPreserved(template, merged.replace("FLEXIBILITY", "its other flag"), terms)).toBe(false);
});

it("treats version digits as part of identifiers and preserves standalone numeric claims", () => {
  const template = "gemini-4-hydrogen flagged CODE2 in 6 items. gemini-4-hydrogen also resolved CODE2.";
  const rewritten = "gemini-4-hydrogen flagged CODE2 in 6 items and resolved it.";
  expect(numbersPreserved(template, rewritten)).toBe(true);
  expect(numbersPreserved(template, rewritten.replace("6 items", "items"))).toBe(false);
  expect(numbersPreserved(template, rewritten + " The numeric result was 4.")).toBe(false);
});

it("names resolved, remaining and new flags once when revisions fix a subset", () => {
  const { text } = methodsTemplate({ ...base, preflight: {
    train: 48, val: 48, selectedAccuracy: null, flaggedAtBaseline: ["BOUNDARIES", "WORKLOAD"],
    fixedFromBaseline: ["BOUNDARIES"], flaggedInSelectedVersion: ["WORKLOAD", "MEETINGS_COMMS"],
    accepted: true, attempted: true, levels: [], pooledAccuracy: null, source: "on_device",
  } });
  expect(text).toContain("BOUNDARIES, which the accepted rewrite resolved, and WORKLOAD, which remained flagged in the selected version.");
  expect(text).toContain("MEETINGS_COMMS was flagged in the selected version.");
});

it("keeps each low-agreement code when the whole range is below the cutoff", () => {
  const { text, descriptive, lockedDisclosures, protectedTerms } = methodsTemplate({ ...base, gold: {
    source: "author", n: 60, seed: 42, kappa: 0.4, ciLow: 0.3, ciHigh: 0.5, band: "fair",
    perCode: { WORKLOAD: { kappa: 0.1, flag: null }, BOUNDARIES: { kappa: 0.2, flag: null }, ISOLATION: { kappa: 0.3, flag: null } },
  } });
  expect(text).toContain("from 0.10 (WORKLOAD) to 0.30 (ISOLATION).");
  expect(lockedDisclosures).toContain("below κ = 0.60 for the codes at both ends of the range and BOUNDARIES.");
  expect(descriptive).not.toContain("BOUNDARIES");
  expect(protectedTerms).toEqual(expect.arrayContaining(["WORKLOAD", "ISOLATION"]));
});

const demoFacts: MethodsAggregates = {
  ...base, demo: true, nano: 240, onDevice: 240, auto: 216, routed: 24, autoKappa: 0.91,
  preflight: { train: 50, val: 50, selectedAccuracy: 0.94, flaggedAtBaseline: ["BOUNDARIES", "FLEXIBILITY"],
    fixedFromBaseline: ["BOUNDARIES", "FLEXIBILITY"], flaggedInSelectedVersion: ["MEETINGS_COMMS"],
    accepted: true, attempted: true, levels: ["high"], pooledAccuracy: 0.955, source: "on_device" },
  gold: { source: "ai_reviewed", n: 60, seed: 20261119, kappa: 0.88, ciLow: 0.79, ciHigh: 0.97, band: "almost perfect",
    perCode: { ISOLATION: { kappa: 0.82, flag: null }, HOME_SETUP: { kappa: 1, flag: null } } },
  adjudication: { disagreements: 6, resolved: 0, revisionRate: null },
  audit: { sent: 30, models: ["gemini-4-hydrogen"], nanoKappa: 0.96, goldKappa: 1 },
};

it("accepts the demo with Nano's kappa words and split math around the coverage percentage", () => {
  const { descriptive, protectedTerms } = methodsTemplate(demoFacts);
  const raw = descriptive.replaceAll("κ", "kappa").replace("216 (90.0%)", "$216 (90.0%$)").replace("24 were routed", "$24$ were routed");
  expect(raw).not.toBe(descriptive);
  const canonical = canonicalizeMethodsOutput(raw);
  expect(canonical).toBe(descriptive);
  expect(numbersPreserved(descriptive, canonical, protectedTerms)).toBe(true);
});

it("locks the exact zero-status sentences and keeps their nonzero totals descriptive", () => {
  const { descriptive, lockedDisclosures, protectedTerms } = methodsTemplate(demoFacts);
  expect(descriptive).toContain("The model labeled 240 responses.");
  expect(descriptive).toContain("The reference and the model disagreed on 6 sample responses.");
  expect(descriptive).toContain("Of the 240 coded responses, 216 (90.0%) were auto-accepted and 24 were routed to the researcher.");
  expect(descriptive).toContain("κ on auto-accepted reference rows was 0.91");
  for (const sentence of [
    "No deterministic rules were applied.",
    "None of the 6 disagreements had been adjudicated.",
    "None of the routed responses had been reviewed yet.",
  ]) {
    expect(descriptive).not.toContain(sentence);
    expect(lockedDisclosures).toContain(sentence);
  }
  expect(lockedDisclosures).toContain("240 on-device coding items, including re-asks, and none in the cloud.");
  expect(lockedDisclosures).not.toMatch(/\b0 (?:cloud|responses|of|were|on-device|coded)/);
  expect(numbersPreserved(descriptive, descriptive.replace("6 sample responses", "sample responses"), protectedTerms)).toBe(false);
  expect(numbersPreserved(descriptive, descriptive.replace("labeled 240", "labeled all 240"), protectedTerms)).toBe(false);
});

it.each([
  ["the demo", demoFacts],
  ["nonzero adjudication and review", { ...demoFacts, rule: 4, nano: 236, reviewed: 3,
    adjudication: { disagreements: 6, resolved: 2, revisionRate: 0.5 } }],
] as const)("starts every descriptive sentence with words and includes no number words for %s", (_name, facts) => {
  const { descriptive, lockedDisclosures } = methodsTemplate(facts);
  expect(descriptive).not.toMatch(/(?:^|[.!?]\s+)\d/u);
  expect(descriptive).not.toMatch(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|none|single|dozen|half|all|both)\b/iu);
  if (facts.reviewed) {
    expect(descriptive).toContain("Deterministic rules labeled 4 responses.");
    expect(descriptive).toContain("Of the 6 disagreements, 2 were adjudicated");
    expect(descriptive).toContain("50.0%");
    expect(descriptive).toContain("The researcher reviewed 3 routed responses.");
    expect(lockedDisclosures).not.toMatch(/No deterministic rules|None of the (6 disagreements|routed responses)/u);
  }
});

it("uses words for zero model, on-device, auto-accepted and routed counts", () => {
  const ruleOnly = methodsTemplate({ ...base, rule: 1, auto: 1 }).lockedDisclosures;
  expect(ruleOnly).toContain("The model labeled no responses");
  expect(ruleOnly).toContain("no on-device coding items, including re-asks, and none in the cloud");
  expect(ruleOnly).toContain("No responses were routed to the researcher");
  const allRouted = methodsTemplate({ ...base, nano: 2, inCloud: 2, routed: 2 }).lockedDisclosures;
  expect(allRouted).toContain("no on-device coding items, including re-asks, and 2 coding items with an observed cloud source");
  expect(allRouted).toContain("Of the 2 coded responses, none were auto-accepted (0.0%)");
});

it("accounts for 5 unknown hybrid items alongside 1 confirmed on-device item", () => {
  const usage = methodsLedger([
    entry({ feature: "coding/code", dataClass: "DEMO", items: 1, inferenceSource: "on_device" }),
    entry({ feature: "coding/code", dataClass: "DEMO", items: 5, mode: "prefer_on_device", inferenceSource: null }),
    entry({ feature: "coding/code", items: 99, mode: "only_on_device", inferenceSource: null }),
    entry({ feature: "coding/code", items: 99, mode: "prefer_on_device", inferenceSource: null, attempts: 0 }),
  ]);
  expect(usage).toMatchObject({ onDevice: 1, inCloud: 0, unknown: 5, unconsented: 5 });
  const { lockedDisclosures } = methodsTemplate({ ...base, ...usage, audit: { sent: 30, models: ["gemini-4-hydrogen"] } });
  expect(lockedDisclosures).toContain("1 on-device coding item");
  expect(lockedDisclosures).toContain("5 items had no observed inference source and are counted as possibly sent to the cloud.");
  expect(lockedDisclosures).toContain("5 response items as sent outside the consented audit");
  expect(lockedDisclosures).not.toMatch(/none in the cloud|no other response text left the device/i);
});

it.each([
  "*open-ended responses*", "_open-ended responses_", "[open-ended responses](#sample)",
  "open-ended responses\n- added", "open-ended responses\n+ added",
  "open-ended responses\n* added", "open-ended responses\n1. added", "open-ended responses\n # added",
])("rejects additional Markdown forms in descriptive output %s", output => {
  expect(numbersPreserved("open-ended responses", output)).toBe(false);
});

it.each(["Gemini", "Gemma", "Nano", "GPT", "ChatGPT", "o1", "o3", "Claude", "Llama", "Mistral", "Mixtral", "Phi",
  "Qwen", "DeepSeek", "PaLM", "Bard", "Grok", "Command", "OpenAI", "Anthropic", "Meta", "meta-llama"])(
  "rejects the introduced model-family token %s", name => {
    expect(numbersPreserved("Data were coded.", `Data were coded by ${name}.`)).toBe(false);
  },
);

it.each(["cloud", "on-device", "privacy", "consented", "synthetically", "humans", "inter-rater", "independently",
  "recorded", "auditor", "left", "sent", "uploaded"])("rejects a new claim stem in %s", word => {
  expect(numbersPreserved("Data were coded.", `Data were coded. ${word} was also reported.`)).toBe(false);
});

it.each(["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve",
  "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
  "none", "single", "dozen", "half", "all", "both"])("preserves the occurrence count of the number word %s", word => {
  expect(numbersPreserved(`Responses were coded with ${word}.`, `Responses were coded with ${word} and ${word}.`)).toBe(false);
  expect(numbersPreserved(`Responses were coded with ${word}.`, "Responses were coded.")).toBe(false);
  expect(numbersPreserved(`Responses were coded with ${word}.`, `Responses used ${word}.`)).toBe(true);
});

it("states when the coding model never predicted the code at the bottom of the κ range", () => {
  const { descriptive, lockedDisclosures } = methodsTemplate({ ...base, gold: {
    source: "author", n: 60, seed: 42, kappa: 0.6, ciLow: 0.5, ciHigh: 0.7, band: "moderate",
    perCode: { WORKLOAD: { kappa: 0, flag: "never_predicted" }, ISOLATION: { kappa: 0.9, flag: null } },
  } });
  expect(descriptive).toContain("Per-code κ ranged from 0.00 (WORKLOAD) to 0.90 (ISOLATION).");
  expect(lockedDisclosures).toContain("The coding model never assigned WORKLOAD");
});

it("recognizes __INVALID__ and code IDs with underscores before checking Markdown emphasis", () => {
  const { descriptive, protectedTerms } = methodsTemplate({ ...base, gold: {
    source: "author", n: 60, seed: 42, kappa: 0.6, ciLow: 0.5, ciHigh: 0.7, band: "moderate",
    perCode: { __INVALID__: { kappa: 0, flag: "no_gold_instances" }, WORK__LOAD: { kappa: 0.9, flag: null } },
  } });
  expect(descriptive).toContain("from 0.00 (__INVALID__) to 0.90 (WORK__LOAD)");
  expect(numbersPreserved(descriptive, descriptive, protectedTerms)).toBe(true);
  expect(numbersPreserved(descriptive, descriptive)).toBe(true);
  for (const modified of [
    descriptive.replace("(WORK__LOAD)", "(_WORK__LOAD_)"),
    descriptive.replace("(__INVALID__)", "(__ABSENT__)"),
    descriptive.replace("(WORK__LOAD)", "([WORK__LOAD][code])"),
  ]) {
    expect(numbersPreserved(descriptive, modified, protectedTerms)).toBe(false);
  }
});

it.each(["− 0.85", "- 0.85", "– 0.85", "− $0.85$"])("rejects an added separated sign in κ was %s", changed => {
  const template = "Cohen’s κ was 0.85 (95% CI 0.79 to 0.97).";
  const output = canonicalizeMethodsOutput(template.replace("0.85", () => changed));
  expect(numbersPreserved(template, output)).toBe(false);
});

it("allows existing spaced signs and rejects a sign at a different value", () => {
  const template = "Cohen’s κ was − 0.85. Per-code κ was 0.60.";
  expect(numbersPreserved(template, template)).toBe(true);
  expect(numbersPreserved(template, "Cohen’s κ was 0.85. Per-code κ was − 0.60.")).toBe(false);
  expect(numbersPreserved(template, template.replace("0.60", "− 0.60"))).toBe(false);
  const spacedRange = "The interval was 0.50 – 0.60.";
  expect(numbersPreserved(spacedRange, spacedRange)).toBe(true);
});

it.each(["[sample]: #sample", "  [sample]: <#sample>", "[open-ended responses][sample]", "[open-ended responses][]"])(
  "rejects reference-style Markdown %s",
  markup => {
    const template = "The dataset contained open-ended responses.";
    const output = markup.includes("responses") ? template.replace("open-ended responses", markup) : template + "\n" + markup;
    expect(numbersPreserved(template, output)).toBe(false);
  },
);

it("checks emphasis boundaries without backtracking across prose and literal underscores", () => {
  for (const plain of ["word* spaced *word", "word_under_score", "_ across spaces _", "A *\nB*", "A _\nB_"]) {
    expect(numbersPreserved(plain, plain)).toBe(true);
  }
  for (const marked of ["A *quoted phrase*.", "A _quoted phrase_.", "*first*second", "(__word__)"]) {
    expect(numbersPreserved(marked, marked)).toBe(false);
  }
  const prose = "_starts ".repeat(10_000) + " ends";
  expect(numbersPreserved(prose, prose)).toBe(true);
});
