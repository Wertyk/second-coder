import type { CsvRecord } from "../../domain/dataset/importRows";

export interface CsvFile {
  name: string;
  size: number;
  text(): Promise<string>;
}

export interface CsvRecords {
  headers: string[];
  records: CsvRecord[];
}

export interface CsvPreview extends CsvRecords { rowCount: number }

export type CsvError = "empty-file" | "no-columns" | "parse-error";
export type CsvResult<T> = { ok: true; value: T } | { ok: false; error: CsvError };

export interface CsvParserPort {
  preview(file: CsvFile): Promise<CsvResult<CsvPreview>>;
  parse(file: CsvFile): Promise<CsvResult<CsvRecords>>;
}
