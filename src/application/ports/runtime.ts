import type { Codebook } from "../../domain/codebook/types";

export interface ClockPort { now(): number }
export interface IdPort { next(): string }
export interface HashPort { sha256(codebook: Codebook): Promise<string> }
