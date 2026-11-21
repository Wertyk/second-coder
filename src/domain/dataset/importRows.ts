export const MAX_RESPONSE_CHARS = 4_000;
export type CsvRecord = Readonly<Record<string, string>>;

export interface ImportCounts {
  imported: number;
  skippedEmpty: number;
  truncated: number;
}

export interface ImportRow {
  ordinal: number;
  text: string;
  sourceId?: string;
  truncated?: true;
}

export function readSourceId(record: CsvRecord, idColumn: string): string | undefined {
  const value = Object.hasOwn(record, idColumn) ? record[idColumn] : undefined;
  return value?.trim() ? value : undefined;
}

export function collectRows(records: readonly CsvRecord[], column: string, maxChars = MAX_RESPONSE_CHARS, idColumn?: string) {
  const rows: ImportRow[] = [];
  const counts: ImportCounts = { imported: 0, skippedEmpty: 0, truncated: 0 };

  records.forEach((record, index) => {
    const value = Object.hasOwn(record, column) ? record[column] : "";
    if (!value.trim()) {
      counts.skippedEmpty++;
      return;
    }
    const truncated = value.length > maxChars;
    // Do not cut a surrogate pair in half.
    const text = truncated ? value.slice(0, maxChars).replace(/[\uD800-\uDBFF]$/, "") : value;
    const sourceId = idColumn === undefined ? undefined : readSourceId(record, idColumn);
    rows.push({ ordinal: index + 1, text, ...(sourceId !== undefined && { sourceId }), ...(truncated && { truncated: true }) });
    if (truncated) counts.truncated++;
  });

  counts.imported = rows.length;
  return { rows, counts };
}

export function isOtherResponse(text: string): boolean {
  return /^(n\/?a|none|nothing|no|-+|\.+)$/i.test(text.trim()) ||
    (text.match(/[\p{L}\p{N}_]/gu)?.length ?? 0) < 2;
}
