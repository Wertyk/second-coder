declare const syntheticIdBrand: unique symbol;
declare const fewShotIdBrand: unique symbol;

/** Temporary stress-generation alias. Held-out row IDs are never sent as aliases. */
export type SyntheticId = string & { readonly [syntheticIdBrand]: true };
export type FewShotId = string & { readonly [fewShotIdBrand]: true };

export function parseSyntheticId(value: string): SyntheticId {
  if (!/^s[0-9]{3,6}$/.test(value)) throw new Error("Invalid synthetic request identifier.");
  return value as SyntheticId;
}

export function isCodebookExampleId(value: string): boolean {
  return /^cb-[A-Z][A-Z0-9_]{1,23}-[0-9]+$/.test(value);
}

export function parseFewShotId(value: string): FewShotId {
  if (!/^(?:t[0-9]{3,6}|x[0-9]+-[0-9]+)$/.test(value) && !isCodebookExampleId(value)) {
    throw new Error("Invalid training or codebook example identifier.");
  }
  return value as FewShotId;
}
