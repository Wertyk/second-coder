type Brand<K extends string> = string & { readonly __brand: K };

export type SensitiveText = Brand<"sensitive">;
export type DemoText = Brand<"demo">;
export type SyntheticText = Brand<"synthetic">;
export type ConsentedText = Brand<"consented">;
export type CodebookText = Brand<"codebook">;
export type AggregateText = Brand<"aggregate">;
export type DataClass = "REAL" | "DEMO" | "SYNTHETIC" | "CODEBOOK" | "AGGREGATE" | "REAL_CONSENTED";

export const markDemo = (text: string): DemoText => text as DemoText;
export const markSynthetic = (text: string): SyntheticText => text as SyntheticText;
export const markCodebook = (text: string): CodebookText => text as CodebookText;
