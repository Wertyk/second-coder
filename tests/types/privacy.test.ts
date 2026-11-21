import { expect, expectTypeOf, it } from "vitest";
import { markCodebook, type ConsentedText, type DemoText, type SensitiveText, type SyntheticText } from "../../src/domain/privacy/brands";
import type { AuditorPort, CoderPort, DemoCoderPort, LocalCoderPort } from "../../src/application/ports/coding";
import type { GenerationRequest, TeacherPort, RewriteRequest } from "../../src/application/ports/preflight";
import { parseCodeId } from "../../src/domain/codebook/types";
import type { LedgerEntry } from "../../src/domain/ledger/ledger";

it("keeps unbranded and sensitive strings out of cloud-only inputs", () => {
  expectTypeOf<string>().not.toExtend<SensitiveText>();
  expectTypeOf<SensitiveText>().not.toExtend<DemoText | SyntheticText>();
  expectTypeOf<Extract<keyof LedgerEntry, "text" | "prompt" | "response" | "errorMessage">>().toBeNever();
  const typecheck = (
    value: string, real: SensitiveText, demoCoder: DemoCoderPort, auditor: AuditorPort,
    teacher: TeacherPort, generation: GenerationRequest, rewrite: RewriteRequest,
  ) => {
    const ref = { id: "fixture", systemPrompt: markCodebook(""), codes: [parseCodeId("OTHER")] };
    const item = { idx: 0, rowId: "r1", text: real };
    // @ts-expect-error A raw string needs the import boundary.
    const sensitive: SensitiveText = value;
    // @ts-expect-error Sensitive rows cannot be sent down a demo-only route.
    void demoCoder.code(ref, [item]);
    // @ts-expect-error Sensitive rows cannot be put in a cloud system prompt.
    void demoCoder.code({ ...ref, systemPrompt: real }, []);
    // @ts-expect-error Auditing a real row requires a separate consent brand.
    void auditor.code(ref, [item]);
    // @ts-expect-error The generation teacher accepts only codebook content.
    void teacher.generate({ ...generation, userPrompt: real });
    // @ts-expect-error The rewrite teacher accepts only synthetic training content.
    void teacher.rewrite({ ...rewrite, userPrompt: real });
    return sensitive;
  };
  expect(typecheck).toBeTypeOf("function");
});

it("keeps cloud ports and schema identifiers from being widened to real row text", () => {
  const typecheck = (real: SensitiveText, demo: DemoCoderPort, auditor: AuditorPort, teacher: TeacherPort,
    generation: GenerationRequest, rewrite: RewriteRequest, prompt: Parameters<DemoCoderPort["code"]>[0]) => {
    // @ts-expect-error A cloud coder cannot substitute for the local coder.
    const local: LocalCoderPort = demo;
    // @ts-expect-error The auditor cannot be widened to admit unconsented text.
    const widened: CoderPort<SensitiveText | DemoText | ConsentedText> = auditor;
    // @ts-expect-error Generation schema aliases are validated identifiers.
    void teacher.generate({ ...generation, specIds: [real] });
    // @ts-expect-error Rewrite schema code IDs are validated identifiers.
    void teacher.rewrite({ ...rewrite, codes: [real] });
    // @ts-expect-error Few-shot IDs also enter the rewrite schema.
    void teacher.rewrite({ ...rewrite, fewShots: [{ ...rewrite.fewShots[0], id: real }] });
    // @ts-expect-error Code IDs in the few-shot pool are validated identifiers.
    void teacher.rewrite({ ...rewrite, fewShots: [{ ...rewrite.fewShots[0], code: real }] });
    // @ts-expect-error The demo coder's schema cannot contain sensitive text.
    void demo.code({ ...prompt, codes: [real] }, []);
    return { local, widened };
  };
  expect(typecheck).toBeTypeOf("function");
});
