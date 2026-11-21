import type { Codebook } from "../../domain/codebook/types";
import type { CsvFile } from "./csv";

export interface DemoDatasetSource {
  load(name: string): Promise<{ responses: CsvFile; codebook: Codebook } | null>;
}
