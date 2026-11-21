import Papa from "papaparse";
import type { CsvFile, CsvParserPort, CsvRecords, CsvResult } from "../../application/ports/csv";

async function parseRecords(text: string, delimiter: string, fileSize: number) {
  if (fileSize > 5_000_000 && typeof Worker !== "undefined") {
    let worker: Worker | undefined;
    try {
      const parser = new Worker(new URL("./csvWorker.ts", import.meta.url), { type: "module" });
      worker = parser;
      return await new Promise<Papa.ParseResult<string[]>>((resolve, reject) => {
        parser.onmessage = event => resolve(event.data);
        parser.onerror = reject;
        parser.onmessageerror = reject;
        parser.postMessage({ text, delimiter });
      });
    } catch {
      // A worker startup failure should not prevent a local import.
    } finally {
      worker?.terminate();
    }
  }
  return Papa.parse<string[]>(text, { delimiter });
}

async function parse(file: CsvFile): Promise<CsvResult<CsvRecords>> {
  try {
    const text = (await file.text()).replace(/^\uFEFF/, "");
    if (!text.trim()) return { ok: false, error: "empty-file" };
    const { delimiter } = Papa.parse<string[]>(text, { skipEmptyLines: "greedy", preview: 10 }).meta;
    const result = await parseRecords(text, delimiter, file.size);
    const [first, ...rows] = result.data;
    const headers = first?.map(header => header.trim()) ?? [];
    if (!headers.some(Boolean)) return { ok: false, error: "no-columns" };
    if (new Set(headers).size !== headers.length || headers.some(header => !header) ||
        result.errors.some(error => error.code !== "UndetectableDelimiter")) {
      return { ok: false, error: "parse-error" };
    }
    // Papa Parse returns an extra empty record after the final line terminator.
    if (/[\r\n]$/.test(text) && rows.at(-1)?.length === 1 && rows.at(-1)?.[0] === "") rows.pop();
    const records: CsvRecords["records"] = [];
    for (const row of rows) {
      const blankLine = row.length === 1 && !row[0].trim();
      if (!blankLine && row.length !== headers.length) return { ok: false, error: "parse-error" };
      records.push(Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])));
    }
    return { ok: true, value: { headers, records } };
  } catch {
    return { ok: false, error: "parse-error" };
  }
}

export const papaparseCsv: CsvParserPort = {
  parse,
  async preview(file) {
    const result = await parse(file);
    if (!result.ok) return result;
    const { records, headers } = result.value;
    return { ok: true, value: { headers, records: records.slice(0, 5), rowCount: records.length } };
  },
};
