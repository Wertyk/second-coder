import { INVALID_CODE, type Confidence } from "../codebook/types";
import type { CalibrationAttribution, DeviceSource, TeacherConfiguration } from "../compile/report";
import { summarizeLedger, type LedgerEntry } from "../ledger/ledger";
import type { agreementMetrics } from "./kappa";

interface Agreement {
  kappa: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  band: string;
}

type CodeAgreement = Pick<ReturnType<typeof agreementMetrics>["perCode"][string], "kappa" | "flag">;

export interface MethodsAggregates {
  rows: number;
  codes: number;
  bookVersion: number;
  bookHash: string;
  language: string;
  appVersion: string;
  demo: boolean;
  chromeMajor?: number;
  codingDates?: string[];
  nano: number;
  rule: number;
  onDevice: number;
  inCloud: number;
  unknown: number;
  unconsented: number;
  hasUnloggedCloudLabels?: boolean;
  models: string[];
  auto: number;
  reviewed: number;
  routed: number;
  autoKappa?: number | null;
  calibration?: CalibrationAttribution;
  teacherConfiguration?: TeacherConfiguration;
  recordedTeacherModel?: string;
  preflight?: {
    train: number; val: number; selectedAccuracy: number | null;
    flaggedAtBaseline: string[]; fixedFromBaseline: string[]; flaggedInSelectedVersion: string[];
    accepted: boolean; attempted: boolean;
    levels: Confidence[]; pooledAccuracy: number | null; source: DeviceSource;
    minimumAccuracy?: number;
    rewriteIssue?: "budget" | "unavailable";
  };
  gold?: Agreement & { source: "author" | "ai_reviewed"; n: number; seed: number; perCode: Record<string, CodeAgreement> };
  adjudication?: { disagreements: number; resolved: number; revisionRate: number | null };
  audit?: { sent: number; models: string[]; nanoKappa?: number | null; goldKappa?: number | null };
}

export function methodsLedger(entries: readonly LedgerEntry[]) {
  const coding = entries.filter(entry => entry.feature.startsWith("coding/") && entry.attempts > 0);
  const audit = entries.filter(entry => entry.instance === "auditor" && entry.attempts > 0);
  const codingSummary = summarizeLedger(coding);
  const { consentedRowsSent: sent } = summarizeLedger(audit);
  return {
    onDevice: codingSummary.itemsBySource.on_device,
    inCloud: codingSummary.itemsBySource.in_cloud,
    unknown: codingSummary.unknownCloudCapableItems,
    unconsented: summarizeLedger(entries).realRowsLeftDevice + codingSummary.rowsSentByDataClass.DEMO,
    codingDates: [...new Set(coding.map(({ ts }) => new Date(ts).toISOString().slice(0, 10)))].sort(),
    ...(sent > 0 && { audit: { sent, models: [...new Set(audit.flatMap(({ model }) => model ? [model] : []))] } }),
  };
}

const percent = (share: number) => `${(share * 100).toFixed(1)}%`;
const kappa = (value: number) => value.toFixed(2);
const count = (value: number) => value === 0 ? "no" : String(value);
const nameList = new Intl.ListFormat("en");

export function formatMethods(descriptive: string, lockedDisclosures: string) {
  return lockedDisclosures ? `${descriptive} ${lockedDisclosures}` : descriptive;
}

interface MethodsParts {
  clauses: string[];
  locked: string[];
  limitations: string[];
  protect: Set<string>;
  names(values: readonly string[]): string;
}

function addInference(facts: MethodsAggregates, { clauses, locked, names }: MethodsParts, noOtherCloudItems: boolean) {
  const { nano, rule, onDevice, inCloud, unknown, audit } = facts;
  if (!(nano || rule || onDevice || inCloud || unknown)) return;
  if (nano) clauses.push(`The model labeled ${nano} ${nano === 1 ? "response" : "responses"}.`);
  else locked.push("The model labeled no responses.");
  if (rule) clauses.push(`Deterministic rules labeled ${rule} ${rule === 1 ? "response" : "responses"}.`);
  else locked.push("No deterministic rules were applied.");
  const onDeviceItems = `${count(onDevice)} on-device coding ${onDevice === 1 ? "item" : "items"}`;
  const cloudItems = inCloud || unknown || facts.hasUnloggedCloudLabels
    ? `${count(inCloud)} coding items with an observed cloud source` : "none in the cloud";
  locked.push(`The inference ledger counted ${onDeviceItems}, including re-asks, and ${cloudItems}.`);
  locked.push(unknown ? `${unknown} items had no observed inference source and are counted as possibly sent to the cloud.`
    : "No coding items on cloud-capable routes had an unknown inference source.");
  if (facts.models.length) clauses.push(`Coding used ${names(facts.models)} via Firebase AI Logic.`);
  if (facts.chromeMajor) clauses.push(`The export environment was Chrome ${facts.chromeMajor}.`);
  if (facts.codingDates?.length) {
    const { codingDates: dates } = facts;
    clauses.push(`Coding ran ${dates.length === 1 ? `on ${dates[0]}` : `from ${dates[0]} to ${dates.at(-1)}`}.`);
  }
  if (!audit && noOtherCloudItems && (onDevice || !nano)) locked.push("No response text left the device.");
}

function addRewrite(preflight: NonNullable<MethodsAggregates["preflight"]>, { clauses, locked, limitations, names }: MethodsParts) {
  const { flaggedAtBaseline, fixedFromBaseline, flaggedInSelectedVersion, accepted, attempted, rewriteIssue } = preflight;
  const stillFlagged = flaggedAtBaseline.filter(code => flaggedInSelectedVersion.includes(code));
  const newlyFlagged = flaggedInSelectedVersion.filter(code => !flaggedAtBaseline.includes(code));
  if (fixedFromBaseline.length && stillFlagged.length) {
    clauses.push(`At baseline, training flagged ${names(fixedFromBaseline)}, which the accepted rewrite resolved, and ${names(stillFlagged)}, which remained flagged in the selected version.`);
  } else if (fixedFromBaseline.length) {
    const resolved = fixedFromBaseline.length === 1 ? "it" : "them";
    clauses.push(`Training flagged ${names(flaggedAtBaseline)} at baseline, and the accepted rewrite resolved ${resolved}.`);
  } else {
    if (stillFlagged.length) clauses.push(`Training flagged ${names(stillFlagged)} at baseline and in the selected version.`);
    else locked.push("Training flagged no codes at baseline.");
    if (accepted) clauses.push("A targeted rewrite was accepted.");
    else if (rewriteIssue === "budget") limitations.push("The targeted rewrite exceeded the prompt budget, so the earlier prompt was kept.");
    else if (rewriteIssue === "unavailable") limitations.push("The targeted rewrite could not be completed, so the earlier prompt was kept.");
    else if (attempted) clauses.push("The targeted rewrite was rejected.");
  }
  if (newlyFlagged.length) clauses.push(`${names(newlyFlagged)} ${newlyFlagged.length === 1 ? "was" : "were"} flagged in the selected version.`);
  if (!flaggedInSelectedVersion.length) locked.push("Training flagged no codes in the selected version.");
}

function addPreflight(preflight: NonNullable<MethodsAggregates["preflight"]>, parts: MethodsParts) {
  const { clauses, locked } = parts;
  const { train, val, levels, selectedAccuracy, pooledAccuracy, source, minimumAccuracy } = preflight;
  clauses.push(`The pre-flight stress test used ${count(train)} training and ${count(val)} held-out answers.`);
  const evaluation = source === "on_device" ? "ran on-device" : source === "mixed" ? "used on-device coding and a cloud stand-in" : "used a cloud stand-in";
  locked.push(`Pre-flight used synthetic answers and a cloud teacher. Pre-flight coding ${evaluation}.`);
  addRewrite(preflight, parts);
  if (selectedAccuracy !== null) clauses.push(`The selected prompt achieved ${percent(selectedAccuracy)} held-out accuracy.`);
  const minimum = minimumAccuracy === undefined ? "" : ` with a minimum accuracy of ${percent(minimumAccuracy)} per level`;
  const threshold = `The per-level confidence rule${minimum} selected ${levels.join(" + ") || "no levels"} for auto-acceptance${pooledAccuracy === null ? "" : ` (${percent(pooledAccuracy)} pooled stress-set accuracy)`}.`;
  (levels.length ? clauses : locked).push(threshold);
}

function addCodeAgreement(perCode: NonNullable<MethodsAggregates["gold"]>["perCode"], { clauses, limitations, names }: MethodsParts) {
  const valid = Object.entries(perCode).flatMap(([code, { kappa, flag }]) => kappa === null ? [] : [{ code, kappa, flag }])
    .sort((a, b) => a.kappa - b.kappa || a.code.localeCompare(b.code));
  if (valid.length) {
    const { code: minCode, kappa: min, flag } = valid[0];
    const { code: maxCode, kappa: max } = valid.at(-1)!;
    clauses.push(minCode === maxCode ? `Per-code κ ranged from ${kappa(min)} to ${kappa(max)} (${names([minCode])}).`
      : `Per-code κ ranged from ${kappa(min)} (${names([minCode])}) to ${kappa(max)} (${names([maxCode])}).`);
    if (min < 0.6) {
      const otherWeak = valid.slice(1, -1).filter(item => item.kappa < 0.6).map(item => item.code);
      const range = max < 0.6 && minCode !== maxCode ? "the codes at both ends of the range" : "the lowest-agreement code";
      limitations.push(`Agreement was below κ = 0.60 for ${range}${otherWeak.length ? ` and ${nameList.format(otherWeak)}` : ""}.`);
    }
    if (flag === "no_gold_instances") limitations.push(`The reference never assigned ${minCode}, the code at the lower end of the range.`);
    if (flag === "never_predicted") limitations.push(`The coding model never assigned ${minCode}, the code at the lower end of the range.`);
    if (flag === "unstable") limitations.push(`The reference assigned ${minCode} fewer than 5 times, so its κ is unstable.`);
  }
}

function addGold(gold: NonNullable<MethodsAggregates["gold"]>, rows: number, parts: MethodsParts) {
  const { clauses, locked, limitations, protect } = parts;
  const reference = gold.source === "ai_reviewed"
    ? "The reference sample was coded by an AI reference coder and accepted by the author. This measures model-to-model agreement, not human inter-rater reliability."
    : "The reference sample was independently coded by the researcher.";
  locked.push(reference);
  clauses.push(`A seeded random sample comprised ${count(gold.n)} responses (${percent(gold.n / rows)}, seed ${gold.seed}).`);
  if (gold.kappa === null) {
    clauses.push("Cohen’s κ was undefined.");
    limitations.push("The compared labels showed no variation.");
  }
  else {
    protect.add("Landis & Koch");
    clauses.push(`Cohen’s κ was ${kappa(gold.kappa)} (95% CI ${kappa(gold.ciLow!)} to ${kappa(gold.ciHigh!)}), indicating ${gold.band} agreement (Landis & Koch, 1977).`);
  }
  addCodeAgreement(gold.perCode, parts);
  if (gold.n < 50) limitations.push("The reference sample contained fewer than 50 responses.");
  if (gold.source === "ai_reviewed") limitations.push("A separate independently human-coded sample is needed to estimate human inter-rater reliability.");
}

function addAdjudication(adjudication: NonNullable<MethodsAggregates["adjudication"]>, { clauses, locked }: MethodsParts) {
  const { disagreements, resolved, revisionRate } = adjudication;
  if (resolved) {
    const revision = revisionRate === null ? "" : ` (${percent(revisionRate)} of resolved reference labels were changed to the model code)`;
    clauses.push(`Of the ${disagreements} disagreements, ${resolved} ${resolved === 1 ? "was" : "were"} adjudicated${revision}.`);
  } else {
    clauses.push(`The reference and the model disagreed on ${disagreements} sample ${disagreements === 1 ? "response" : "responses"}.`);
    locked.push(`None of the ${disagreements} disagreements had been adjudicated.`);
  }
}

function addAudit(audit: NonNullable<MethodsAggregates["audit"]>, facts: MethodsAggregates, { clauses, locked }: MethodsParts, noOtherCloudItems: boolean) {
  const { onDevice, nano, gold } = facts;
  const privacy = noOtherCloudItems && (onDevice || !nano) ? ", and no other response text left the device." : ".";
  locked.push(`The cloud audit sent ${count(audit.sent)} consented responses${audit.models.length ? ` to ${nameList.format(audit.models)}` : ""}${privacy}`);
  if (audit.nanoKappa != null || audit.goldKappa != null) locked.push("The comparison model was the cloud auditor.");
  if (audit.nanoKappa != null) clauses.push(`Cohen’s κ between the coding model and comparison model was ${kappa(audit.nanoKappa)}.`);
  if (audit.goldKappa != null) {
    clauses.push(`Cohen’s κ between the comparison model and the reference was ${kappa(audit.goldKappa)}.`);
    if (gold?.source === "ai_reviewed") locked.push("The reference comparison measures agreement between the auditor and the AI reference.");
  }
}

function addRouting(facts: MethodsAggregates, { clauses, locked }: MethodsParts) {
  const coded = facts.nano + facts.rule;
  if (!coded) return;
  const { auto, routed, reviewed } = facts;
  const share = percent(auto / coded);
  const outcomes: string[] = [];
  if (auto) outcomes.push(`${auto} (${share}) ${auto === 1 ? "was" : "were"} auto-accepted`);
  else locked.push(`Of the ${coded} coded responses, none were auto-accepted (${share}).`);
  if (routed) outcomes.push(`${routed} ${routed === 1 ? "was" : "were"} routed to the researcher`);
  else locked.push("No responses were routed to the researcher.");
  if (outcomes.length) clauses.push(`Of the ${coded} coded responses, ${outcomes.join(" and ")}.`);
  if (reviewed) clauses.push(`The researcher reviewed ${reviewed} routed ${reviewed === 1 ? "response" : "responses"}.`);
  else if (routed) locked.push("None of the routed responses had been reviewed yet.");
}

export function methodsTemplate(facts: MethodsAggregates) {
  const { rows, codes, appVersion, inCloud, unknown, unconsented, preflight, gold, audit, adjudication } = facts;
  const article = [8, 11, 18].includes(codes) ? "an" : "a";
  const bookSize = codes ? `${article} ${codes}-code codebook` : "a codebook with no codes";
  const clauses = [
    rows ? `The dataset contained N = ${rows} open-ended responses.` : "The dataset contained no open-ended responses.",
    `The coding protocol used ${bookSize} (version ${facts.bookVersion}, hash ${facts.bookHash}, language ${facts.language}) using Second Coder ${appVersion}.`,
  ];
  const locked: string[] = [];
  const limitations: string[] = [];
  const protect = new Set([facts.bookHash, appVersion]);
  const parts: MethodsParts = {
    clauses, locked, limitations, protect,
    names(values) {
      values.forEach(value => protect.add(value));
      return nameList.format(values);
    },
  };
  const noOtherCloudItems = !inCloud && !unknown && !unconsented && !facts.hasUnloggedCloudLabels;
  addInference(facts, parts, noOtherCloudItems);
  if (preflight) addPreflight(preflight, parts);
  if (gold) addGold(gold, rows, parts);
  if (adjudication?.disagreements) addAdjudication(adjudication, parts);
  if (audit) addAudit(audit, facts, parts, noOtherCloudItems);
  if (unconsented) locked.push(`The ledger conservatively counted ${unconsented} response items as sent outside the consented audit.`);
  if (facts.hasUnloggedCloudLabels) limitations.push("Some cloud-coded responses are missing from the inference ledger counts.");
  addRouting(facts, parts);
  if (facts.autoKappa != null) clauses.push(`Cohen’s κ on auto-accepted reference rows was ${kappa(facts.autoKappa)}.`);
  if (facts.demo) locked.push("The data are synthetic.");
  if (facts.calibration?.calibrationSource === "recorded") locked.push(`${facts.calibration.recordingLabel}.`);
  if (facts.recordedTeacherModel) {
    locked.push(`The cloud teacher for the recorded calibration was configured as ${facts.recordedTeacherModel}.`);
  } else if (facts.teacherConfiguration?.initial.length) {
    const { initial, changes } = facts.teacherConfiguration;
    const subject = initial.length === 1 ? "The cloud teacher model was" : "Cloud teacher models were";
    locked.push(`${subject} configured as ${initial.join(", then ")}.`);
    if (changes.length) {
      locked.push(`Cloud teacher models configured during the run were ${nameList.format([...new Set([...initial, ...changes.flat()])])}.`);
    }
  }
  const descriptive = clauses.join(" ");
  const lockedDisclosures = [...locked, ...limitations].join(" ");
  return { descriptive, lockedDisclosures, text: formatMethods(descriptive, lockedDisclosures), protectedTerms: [...protect] };
}

const latexSymbols: Record<string, string> = { "\\kappa": "κ", "\\pm": "±", "\\%": "%" };

export function canonicalizeMethodsOutput(text: string): string {
  return text.replace(/\\(?:(?:kappa|pm)(?![A-Za-z])|%)/gu, match => latexSymbols[match])
    .replace(/(?<![\p{L}\p{M}\p{N}_])[kK]appa(?![\p{L}\p{M}\p{N}_])/gu, "κ")
    // Nano sometimes drops or straightens the possessive apostrophe in the citation name.
    .replace(/\bCohen(?:\s+|')s\b/gu, "Cohen’s")
    .replace(/(\d[ \t]*)--(?=[ \t]*\d)/gu, "$1–")
    .replace(/(?<!\\)\$([^$\r\n]*)\$|(?<!\\)\\\(([^\r\n]*?)\\\)/gu, (match, dollars, parentheses) => {
      const inner = dollars ?? parentheses;
      return /^[\p{L}\d =.,%±–()]+$/u.test(inner) ? inner : match;
    });
}

const numberTokens = (text: string) => (text.match(/[-−]?\d+(?:,\d{3})*(?:\.\d+)?(?:[ \t]*%)?/gu) ?? [])
  .map(number => number.replace(/[ \t]+/gu, "")).sort();

const modelFamilies = [
  "gemini", "gemma", "nano", "gpt", "chatgpt", "o1", "o3", "claude", "llama", "mistral", "mixtral",
  "phi", "qwen", "deepseek", "palm", "bard", "grok", "command", "openai", "anthropic", "meta",
].join("|");
const modelNamePattern = new RegExp(
  `\\b(?:${modelFamilies})(?:\\d*-[\\w]+(?:[.-][\\w]+)*| (?:Nano|Pro|Flash|Ultra|Sonnet|Haiku|Opus)(?: \\d+(?:\\.\\d+)*)?| \\d+(?:\\.\\d+)*|\\d+)?\\b`,
  "giu",
);
const modelFamilyPattern = new RegExp(`\\b(${modelFamilies})(?:\\d+)?\\b`, "giu");
const claimsPattern = /\b(?:un|non)?(cloud|device|privacy|consent|synthetic|human|inter[-‐‑– ]rater|independent|recorded|audit|left|sent|upload)\p{L}*/giu;
const numberWordPattern = /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|none|single|dozen|half|all|both)\b/giu;
const codeNamePattern = new RegExp(`\\b(?:${INVALID_CODE}|[A-Z][A-Z0-9_]{1,23})\\b`, "gu");
const separatedSignPattern = /([-−–])[\s$]+(\d+(?:,\d{3})*(?:\.\d+)?|\.\d+)/gu;

function capturedWords(text: string, pattern: RegExp) {
  return [...text.toLowerCase().matchAll(pattern)].map(match => match[1].replace(/[-‐‑– ]/gu, "-"));
}

function hasNewWords(template: string, output: string, pattern: RegExp) {
  const allowed = new Set(capturedWords(template, pattern));
  return capturedWords(output, pattern).some(word => !allowed.has(word));
}

function codeAndModelNames(text: string) {
  return new Set([
    ...(text.match(codeNamePattern) ?? []),
    ...(text.match(modelNamePattern) ?? []),
  ]);
}

function wholeTerm(term: string) {
  const literal = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `(?<![\\w-])${literal}(?![\\w-])`;
}

function hasAddedSeparatedSign(template: string, output: string) {
  const allowed = Array.from(template.matchAll(separatedSignPattern), ([, sign, value]) => sign + value);
  for (const [, sign, value] of output.matchAll(separatedSignPattern)) {
    const index = allowed.indexOf(sign + value);
    if (index === -1) return true;
    allowed.splice(index, 1);
  }
  return false;
}

function hasEmphasis(text: string): boolean {
  if (text.includes("__")) return true;
  let star = -1;
  let underscore = -1;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    const previous = text[index - 1] ?? " ";
    const next = text[index + 1] ?? " ";
    if (character === "\r" || character === "\n") {
      star = -1;
      underscore = -1;
    } else if (character === "*") {
      if (star >= 0 && index > star + 1 && /\S/u.test(previous)) return true;
      star = /\S/u.test(next) ? index : -1;
    } else if (character === "_") {
      if (underscore >= 0 && index > underscore + 1 && /\S/u.test(previous) && !/\w/u.test(next)) return true;
      if (underscore < 0 && !/\w/u.test(previous) && /\S/u.test(next)) underscore = index;
    }
  }
  return false;
}

export function numbersPreserved(template: string, output: string, protectedTerms?: readonly string[]) {
  const sourceNames = codeAndModelNames(template);
  const citations = ["Landis & Koch"].filter(name => template.includes(name));
  const terms = [...new Set([...(protectedTerms ?? sourceNames), ...citations])].filter(Boolean);
  // Ignore underscores inside exact identifiers when looking for emphasis.
  const identifierPatterns = [...new Set([...sourceNames, ...terms])]
    .filter(term => term.includes("_") && /^[\w.-]+$/u.test(term))
    .map(wholeTerm);
  const emphasisText = identifierPatterns.length
    ? output.replace(new RegExp(identifierPatterns.join("|"), "gu"), term => term.replaceAll("_", "x"))
    : output;
  if (/[\\$`]|\*\*|<[/!]?[A-Za-z][^<>]*>|<!--/u.test(output) ||
      /^\s*(?:#|[-*+]\s|\d+\.\s)/mu.test(output) || /\[[^\r\n]*?\]\([^\r\n]*?\)/u.test(output) ||
      /^\s*\[[^\]\r\n]+\]:/mu.test(output) || /\[[^\]\r\n]*\][ \t]*\[[^\]\r\n]*\]/u.test(output) ||
      hasEmphasis(emphasisText)) return false;
  if (hasAddedSeparatedSign(template, output)) return false;
  if (hasNewWords(template, output, claimsPattern) || hasNewWords(template, output, modelFamilyPattern)) return false;
  if (JSON.stringify(capturedWords(template, numberWordPattern).sort()) !==
      JSON.stringify(capturedWords(output, numberWordPattern).sort())) return false;
  const symbols = (text: string) => (text.match(/[κ%±–]/gu) ?? []).sort().join("");
  if (symbols(template) !== symbols(output)) return false;
  if ([...codeAndModelNames(output)].some(name => !sourceNames.has(name))) return false;
  if (!terms.every(term => new RegExp(wholeTerm(term), "u").test(output))) return false;

  // Digits inside a preserved identifier are part of its name. Count numeric claims separately.
  const identities = terms.length ? new RegExp(terms.sort((a, b) => b.length - a.length).map(wholeTerm).join("|"), "gu") : undefined;
  const numericClaims = (text: string) => numberTokens(identities ? text.replace(identities, " ") : text);
  return JSON.stringify(numericClaims(template)) === JSON.stringify(numericClaims(output));
}
