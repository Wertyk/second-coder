const MIN_SPAN_CHARS = 48;
const MIN_SPAN_WORDS = 8;
const WHOLE_FIELD_CHARS = 24;

function normalizeCloudText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function indexCharacters(text: string) {
  let charsToUnits: number[] | undefined;
  let unitsToChars: number[] | undefined;
  if (/[\u{10000}-\u{10FFFF}]/u.test(text)) {
    charsToUnits = [0];
    unitsToChars = [0];
    let units = 0;
    for (const char of text) {
      units += char.length;
      unitsToChars[units] = charsToUnits.length;
      charsToUnits.push(units);
    }
  }
  const unitOffset = (char: number) => charsToUnits?.[char] ?? char;
  return {
    length: charsToUnits ? charsToUnits.length - 1 : text.length,
    charOffset: (unit: number) => unitsToChars?.[unit] ?? unit,
    slice: (from: number, to: number) => text.slice(unitOffset(from), unitOffset(to)),
    startsWith: (value: string, at: number) => text.startsWith(value, unitOffset(at)),
  };
}

function* meaningfulSpans(text: string, characters: ReturnType<typeof indexCharacters>) {
  const words = Array.from(text.matchAll(/[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*(?:['’][\p{L}\p{M}\p{N}_]+)*/gu),
    match => ({ start: characters.charOffset(match.index), end: characters.charOffset(match.index + match[0].length) }));
  if (words.length < MIN_SPAN_WORDS) return;
  let nextWindow = 0;
  for (let i = MIN_SPAN_WORDS - 1; i < words.length; i++) {
    const start = words[i - MIN_SPAN_WORDS + 1].start;
    const end = words[i].end;
    if (end - start >= MIN_SPAN_CHARS) {
      yield characters.slice(start, end);
    } else {
      // Check every 48-character window covering these eight full words, once per field.
      const last = Math.min(start, characters.length - MIN_SPAN_CHARS);
      for (let at = Math.max(nextWindow, end - MIN_SPAN_CHARS); at <= last; at++) {
        yield characters.slice(at, at + MIN_SPAN_CHARS);
      }
      nextWindow = Math.max(nextWindow, last + 1);
    }
  }
}

interface Fingerprints {
  fields: Set<string>;
  prefixes: Map<string, Set<string>>;
  spans: Set<string>;
}

export function fingerprintCloudText(rows: Iterable<string>): Fingerprints {
  const fields = new Set<string>();
  const prefixes = new Map<string, Set<string>>();
  const spans = new Set<string>();
  for (const row of rows) {
    const text = normalizeCloudText(row);
    if (!text.length) continue;
    const chars = indexCharacters(text);
    if (chars.length < WHOLE_FIELD_CHARS) {
      fields.add(text);
      continue;
    }
    // A row that can qualify as a span always yields at least one fingerprint.
    let matchedLength = false;
    if (chars.length >= MIN_SPAN_CHARS) {
      for (const span of meaningfulSpans(text, chars)) {
        spans.add(span);
        matchedLength = true;
      }
    }
    if (!matchedLength) {
      const prefix = chars.slice(0, WHOLE_FIELD_CHARS);
      const matches = prefixes.get(prefix) ?? new Set<string>();
      matches.add(text);
      prefixes.set(prefix, matches);
    }
  }
  return { fields, prefixes, spans };
}

export function matchesCloudText(fields: readonly string[], indexes: readonly Fingerprints[]): boolean {
  if (!indexes.length) return false;
  const spanIndexes = indexes.filter(index => index.spans.size > 0);
  const prefixIndexes = indexes.filter(index => index.prefixes.size > 0);
  for (const field of fields) {
    const text = normalizeCloudText(field);
    if (indexes.some(index => index.fields.has(text))) return true;
    const chars = indexCharacters(text);
    if (spanIndexes.length && chars.length >= MIN_SPAN_CHARS) {
      for (const span of meaningfulSpans(text, chars)) {
        if (spanIndexes.some(index => index.spans.has(span))) return true;
      }
    }
    if (!prefixIndexes.length) continue;
    for (let at = 0; at <= chars.length - WHOLE_FIELD_CHARS; at++) {
      const prefix = chars.slice(at, at + WHOLE_FIELD_CHARS);
      for (const index of prefixIndexes) {
        const candidates = index.prefixes.get(prefix);
        if (!candidates) continue;
        for (const row of candidates) if (chars.startsWith(row, at)) return true;
      }
    }
  }
  return false;
}
