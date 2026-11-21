import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { editCodebook } from "../../src/application/usecases/editCodebook";
import { codebookHash } from "../../src/domain/codebook/hash";
import { codebookForTeacher } from "../../src/domain/compile/teacherPrompts";
import { codebookJson } from "../../src/infrastructure/io/codebookJson";
import { book } from "../fakes/fixtures";
import { fakeData } from "../fakes/local";

async function workspace() {
  const data = fakeData();
  for (const id of ["target", "source", "empty"]) {
    await data.projects.add({ id, name: id, kind: "REAL", activeCodebookId: null });
  }
  return editCodebook({ ...data, codebookJson });
}

it("imports the public codebook format with local versioning and excludes imported examples by default", async () => {
  const editor = await workspace();
  const text = await readFile(new URL("../../public/demo/remote-work-wellbeing/codebook.json", import.meta.url), "utf8");
  const result = await editor.importJson("target", "\uFEFF" + text, null);
  expect(result).toMatchObject({ ok: true, changed: true, head: { projectId: "target", version: 1, json: {
    id: "remote-work-wellbeing", name: "Remote Work Wellbeing", settings: { excludeExamplesFromTeacher: true },
  } } });
  const { head } = await editor.load("target");
  expect(head?.json.codes[0].examples).not.toHaveLength(0);
  expect(codebookForTeacher(head!.json).codes.every(code => code.examples.length === 0)).toBe(true);
  expect(head?.hash).toBe(await codebookHash(head!.json, crypto.subtle));
  expect(head?.hash).not.toBe(JSON.parse(text).hash);
  const again = await editor.importJson("target", text, head!.id);
  expect(again).toMatchObject({ ok: true, changed: true, head: { version: 2, hash: head!.hash } });
});

it("lists structural and domain validation issues and leaves the current version intact", async () => {
  const editor = await workspace();
  const saved = await editor.save("target", book, null);
  if (!saved.ok) throw new Error("Fixture save failed.");
  const expected = saved.head.id;
  expect(await editor.importJson("target", "[broken", expected)).toMatchObject({ ok: false, error: "invalid-json" });
  const malformed = await editor.importJson("target", JSON.stringify({
    ...book, language: "xx", codes: [{ ...book.codes[0], examples: [{ id: 42, text: false }] }],
  }), expected);
  expect(malformed).toMatchObject({ ok: false, error: "invalid-format", issues: [
    { field: "language", message: expect.any(String) },
    { field: "codes.0.examples.0.id", message: expect.any(String) },
    { field: "codes.0.examples.0.text", message: expect.any(String) },
  ] });
  const invalid = await editor.importJson("target", JSON.stringify({
    ...book, other: { definition: "" }, codes: [{ ...book.codes[0], id: "OTHER", label: "", definition: "" }],
  }), expected);
  expect(invalid).toMatchObject({ ok: false, error: "invalid-codebook", issues: expect.arrayContaining([
    expect.objectContaining({ field: "codes", code: "code-count" }),
    expect.objectContaining({ field: "other", code: "required" }),
    expect.objectContaining({ field: "codes.0.id", code: "reserved-id" }),
    expect.objectContaining({ field: "codes.0.label", code: "required" }),
    expect.objectContaining({ field: "codes.0.definition", code: "required" }),
  ]) });
  expect(await editor.load("target")).toMatchObject({ head: saved.head, history: [saved.head] });
});

it("copies the current codebook from another project into a new target version", async () => {
  const editor = await workspace();
  const source = await editor.save("source", { ...book, name: "Source codebook" }, null);
  const target = await editor.save("target", book, null);
  if (!source.ok || !target.ok) throw new Error("Fixture save failed.");
  expect(await editor.copy("target", "empty", target.head.id)).toMatchObject({ ok: false, error: "source-unavailable" });
  expect(await editor.copy("target", "target", target.head.id)).toMatchObject({ ok: false, error: "source-unavailable" });
  expect(await editor.copy("target", "source", null)).toMatchObject({ ok: false, error: "stale-codebook" });
  const copied = await editor.copy("target", "source", target.head.id);
  expect(copied).toMatchObject({ ok: true, changed: true, head: {
    projectId: "target", version: 2, hash: source.head.hash, json: { ...source.head.json, version: 2 },
  } });
  expect(await editor.load("source")).toMatchObject({ head: source.head, history: [source.head] });
});

it.each([true, false])("round-trips the exported version with a stable hash and explicit example setting %s", async excludeExamplesFromTeacher => {
  const editor = await workspace();
  const document = { ...book, settings: { excludeExamplesFromTeacher } };
  const saved = await editor.save("source", document, null);
  if (!saved.ok) throw new Error("Fixture save failed.");
  expect(await editor.exportJson("empty")).toBeNull();
  const exported = await editor.exportJson("source");
  expect(exported?.filename).toMatch(/\.json$/);
  expect(JSON.parse(exported!.content)).toEqual(saved.head.json);
  const target = await editor.save("target", book, null);
  if (!target.ok) throw new Error("Fixture save failed.");
  expect(await editor.importJson("target", exported!.content, target.head.id)).toMatchObject({
    ok: true, head: { version: 2, hash: saved.head.hash, json: { settings: { excludeExamplesFromTeacher } } },
  });
});
