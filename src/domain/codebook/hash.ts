export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${Array.from(value, entry => canonicalJson(entry ?? null)).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const properties = Object.keys(record).sort().filter(key => record[key] !== undefined);
    return `{${properties.map(key => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
  }
  const result = JSON.stringify(value);
  if (result === undefined) throw new TypeError("Expected JSON data");
  return result;
}

export async function hashText(value: string, crypto: Pick<SubtleCrypto, "digest">): Promise<string> {
  const digest = await crypto.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function hashCanonical(value: object, crypto: Pick<SubtleCrypto, "digest">): Promise<string> {
  return hashText(canonicalJson(value), crypto);
}

export function codebookHash(value: object, crypto: Pick<SubtleCrypto, "digest">): Promise<string> {
  const { hash: _hash, version: _version, ...content } = value as { hash?: string; version?: number };
  return hashCanonical(content, crypto);
}
