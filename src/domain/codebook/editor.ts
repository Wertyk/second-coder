import { codeIds, isCodeId, OTHER, type Code, type Codebook } from "./types";

type IssueCode = "code-count" | "invalid-id" | "duplicate-id" | "reserved-id" | "required" | "invalid-link";
export type CodebookIssue = { code: IssueCode; field: string; message: string };
export const CODEBOOK_LANGUAGES = ["en", "es", "de", "fr", "ja"] as const;

export function newCodebook(id: string, name = "Survey codebook"): Codebook {
  return {
    id, name, question: "", language: "en", version: 0, hash: "", codes: [],
    primaryRule: "Choose the largest stated effect. If unclear, choose the first factor mentioned.",
    other: { definition: "No listed code fits, or the response is off-topic or too vague." },
    settings: { excludeExamplesFromTeacher: false },
  };
}

export function validateCodebook(book: Codebook): CodebookIssue[] {
  const issues: CodebookIssue[] = [];
  const add = (code: IssueCode, field: string, message: string) => issues.push({ code, field, message });
  const ids = codeIds(book);
  if (book.codes.length < 4 || book.codes.length > 10) add("code-count", "codes", "Add between 4 and 10 codes.");
  if (!book.other.definition.trim()) add("required", "other", "Enter a definition for OTHER.");

  book.codes.forEach((code, index) => {
    const path = `codes.${index}`;
    if (!isCodeId(code.id)) add("invalid-id", `${path}.id`, "Use 2–24 characters. Start with A–Z and use A–Z, 0–9 or underscores.");
    if (code.id === OTHER) add("reserved-id", `${path}.id`, "OTHER is reserved.");
    else if (ids.filter(id => id === code.id).length > 1) add("duplicate-id", `${path}.id`, "Choose a unique code ID.");
    if (!code.label.trim()) add("required", `${path}.label`, "Enter a label.");
    if (!code.definition.trim()) add("required", `${path}.definition`, "Enter a definition.");
    code.exclude.forEach(({ seeCode }, cue) => {
      if (seeCode !== undefined && (seeCode === code.id || !ids.includes(seeCode))) {
        add("invalid-link", `${path}.exclude.${cue}`, "Choose a different existing code.");
      }
    });
  });
  return issues;
}

type ListEdit<T> = { operation: "add" } | { operation: "set"; at: number; value: T } | { operation: "remove"; at: number };

function editList<T>(items: T[], edit: ListEdit<T>, blank: () => T): T[] {
  if (edit.operation === "add") return [...items, blank()];
  if (edit.operation === "remove") return items.filter((_, index) => index !== edit.at);
  return items.map((item, index) => index === edit.at ? edit.value : item);
}

export type CodebookEdit =
  | { type: "add" }
  | { type: "rename"; index: number; id: string }
  | { type: "remove"; index: number }
  | { type: "move"; index: number; offset: -1 | 1 }
  | ({ type: "include"; index: number } & ListEdit<string>)
  | ({ type: "exclude"; index: number } & ListEdit<Code["exclude"][number]>)
  | ({ type: "example"; index: number } & ListEdit<Code["examples"][number]>)
  | { type: "book"; changes: Partial<Pick<Codebook, "name" | "question" | "language" | "primaryRule" | "other" | "settings">> }
  | { type: "code"; index: number; changes: Partial<Omit<Code, "id">> };

export function applyCodebookEdit(book: Codebook, edit: CodebookEdit): Codebook {
  if (edit.type === "book") return { ...book, ...edit.changes };
  const codes = [...book.codes];
  if (edit.type === "add") {
    if (codes.length >= 10) return book;
    let number = codes.length + 1;
    while (codes.some(code => code.id === `CODE_${number}`)) number++;
    codes.push({ id: `CODE_${number}`, label: "", definition: "", include: [], exclude: [], examples: [] });
    return { ...book, codes };
  }

  const current = codes[edit.index];
  if (!current) return book;
  switch (edit.type) {
    case "code":
      codes[edit.index] = { ...current, ...edit.changes };
      break;
    case "include":
      codes[edit.index] = { ...current, include: editList(current.include, edit, () => "") };
      break;
    case "exclude":
      codes[edit.index] = { ...current, exclude: editList(current.exclude, edit, () => ({ text: "" })) };
      break;
    case "example":
      codes[edit.index] = { ...current, examples: editList(current.examples, edit, () => {
        const used = new Set(codes.flatMap(code => code.examples.map(example => example.id)));
        let number = 1;
        while (used.has(`cb-${current.id}-${number}`)) number++;
        return { id: `cb-${current.id}-${number}`, text: "" };
      }) };
      break;
    case "move": {
      const target = edit.index + edit.offset;
      if (!codes[target]) return book;
      [codes[edit.index], codes[target]] = [codes[target], current];
      break;
    }
    case "rename":
      codes[edit.index] = { ...current, id: edit.id };
      break;
    case "remove":
      codes.splice(edit.index, 1);
      break;
  }

  if ((edit.type === "rename" || edit.type === "remove") && current.id !== OTHER &&
      book.codes.filter(code => code.id === current.id).length === 1) {
    return {
      ...book,
      codes: codes.map(code => ({
        ...code,
        exclude: code.exclude.map(cue => cue.seeCode === current.id
          ? { text: cue.text, ...(edit.type === "rename" && { seeCode: edit.id }) }
          : cue),
      })),
    };
  }
  return { ...book, codes };
}
