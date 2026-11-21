type ItemViolation = "invalid-item" | "missing-required-field" | "invalid-field" | "unexpected-field";

export type BatchViolation = ItemViolation | "invalid-json" | "invalid-shape"
  | "too-many-items" | "unknown-id" | "duplicate-id" | "missing-id" | "duplicate-field";

type ItemCheck<T> = { value: T; violation?: ItemViolation } | { value?: never; violation: ItemViolation };
type Member = readonly [id: unknown, item: unknown];

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Run only on syntactically valid JSON objects. Keeping each member's value
// separately prevents JSON.parse's last-write-wins behavior from losing a usable answer.
function jsonMembers(text: string, format: "items" | "keyed", violations: Set<BatchViolation>): Member[] {
  const members: Member[] = [];
  const scopes: (Set<string> | null)[] = [];
  let previous = "";
  let key = "";
  let valueStart = -1;
  for (const { 0: token, index } of text.matchAll(/"(?:[^"\\]|\\[\s\S])*"|[{}[\],:]/g)) {
    const depth = scopes.length;
    const fields = scopes.at(-1);
    if (fields && token.startsWith('"') && (previous === "{" || previous === ",")) {
      const field: string = JSON.parse(token);
      if (fields.has(field) && (format === "items" || depth > 1)) violations.add("duplicate-field");
      fields.add(field);
      if (depth === 1) key = field;
    }

    if (depth === 1) {
      if ((token === "," || token === "}") && valueStart !== -1) {
        members.push([key, JSON.parse(text.slice(valueStart, index))]);
        valueStart = -1;
      } else if (token === ":" && valueStart === -1) {
        valueStart = index + 1;
      }
    }

    if (token === "{") scopes.push(new Set());
    else if (token === "[") scopes.push(null);
    else if (token === "}" || token === "]") scopes.pop();
    previous = token;
  }
  return members;
}

/** Review raw JSON or a decoded items envelope. Fixed-key responses use raw JSON to preserve duplicate IDs. */
export function reviewBatchResponse<T>(
  requestedIds: readonly string[],
  payload: unknown,
  itemCheck: (item: unknown, id: string) => ItemCheck<T>,
  format: "items" | "keyed" = "items",
  idField: "specId" | "id" = "specId",
) {
  const violations = new Set<BatchViolation>();
  let root: Member[] | undefined;
  if (typeof payload === "string") {
    let decoded: unknown;
    try {
      decoded = JSON.parse(payload);
    } catch {
      violations.add("invalid-json");
    }
    if (isObject(decoded)) root = jsonMembers(payload, format, violations);
  } else if (format === "items" && isObject(payload)) {
    root = Object.entries(payload);
  }

  let members: Member[] = [];
  if (!root) {
    if (!violations.size) violations.add("invalid-shape");
  } else if (format === "keyed") {
    members = root;
  } else {
    const envelopes = root.filter(([field]) => field === "items");
    if (root.length !== envelopes.length) violations.add("unexpected-field");
    if (!envelopes.length) violations.add("invalid-shape");
    for (const [, items] of envelopes) {
      if (!Array.isArray(items)) {
        violations.add("invalid-shape");
        continue;
      }
      for (const item of items as unknown[]) {
        members.push([isObject(item) && Object.hasOwn(item, idField) ? item[idField] : undefined, item]);
      }
    }
  }

  if (members.length > requestedIds.length) violations.add("too-many-items");
  const expected = new Set(requestedIds);
  const seen = new Set<string>();
  const usable = new Map<string, T>();
  for (const [id, item] of members) {
    if (typeof id !== "string" || !id.trim()) {
      violations.add(id === undefined ? "missing-required-field" : "invalid-field");
      continue;
    }
    if (seen.has(id)) violations.add("duplicate-id");
    seen.add(id);
    if (!expected.has(id)) {
      violations.add("unknown-id");
      continue;
    }

    const checked = itemCheck(item, id);
    if (checked.violation) violations.add(checked.violation);
    if (checked.value !== undefined && !usable.has(id)) usable.set(id, checked.value);
  }

  const accepted = new Map<string, T>();
  const unresolved: string[] = [];
  for (const id of requestedIds) {
    const answer = usable.get(id);
    if (answer !== undefined) accepted.set(id, answer);
    else unresolved.push(id);
    if (!seen.has(id)) violations.add("missing-id");
  }

  return { accepted, unresolved, structurallyValid: violations.size === 0, violations: [...violations] };
}
