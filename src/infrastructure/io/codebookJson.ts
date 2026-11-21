import { z } from "./zod";
import type { CodebookJsonDecoder } from "../../application/ports/codebookJson";
import { CODEBOOK_LANGUAGES } from "../../domain/codebook/editor";

const schema = z.object({
  id: z.string(),
  name: z.string(),
  question: z.string(),
  language: z.enum(CODEBOOK_LANGUAGES),
  primaryRule: z.string(),
  other: z.object({ definition: z.string() }),
  codes: z.array(z.object({
    id: z.string(), label: z.string(), definition: z.string(),
    include: z.array(z.string()),
    exclude: z.array(z.object({ text: z.string(), seeCode: z.string().optional() })),
    examples: z.array(z.object({ id: z.string(), text: z.string() })),
  })),
  settings: z.object({ excludeExamplesFromTeacher: z.boolean() }).optional(),
  version: z.number().default(0),
  hash: z.string().default(""),
});

export const codebookJson: CodebookJsonDecoder = {
  decode(value) {
    const result = schema.safeParse(value);
    if (result.success) return { ok: true, value: result.data };
    const issues = result.error.issues.map(issue => ({ field: issue.path.join("."), message: issue.message }));
    return { ok: false, issues };
  },
};
