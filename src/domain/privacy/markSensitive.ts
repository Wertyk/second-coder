import type { SensitiveText } from "./brands";

export const markSensitive = (text: string): SensitiveText => text as SensitiveText;
