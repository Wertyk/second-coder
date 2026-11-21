import { spikeAudit, spikeCall } from "./audit";
import { codeIds, type CompiledSpec, type SyntheticExample } from "../../domain/codebook/types";
import { fitPrompt, parseRewrite } from "../../domain/compile/prompting/rewrite";
import { buildSystemPrompt } from "../../domain/compile/prompting/system";
import type { ParsedAnswer } from "../../domain/compile/prompting/output";
import { buildT2Prompt, codebookForTeacher } from "../../domain/compile/teacherPrompts";
import { defaults } from "../../application/config/defaults";
import { runTeacher, type TeacherCall } from "../../infrastructure/ai/teacher";
import { rewriteSchema } from "../../infrastructure/ai/teacherSchemas";
import { demoCodebook } from "../demo/codebook";
import { spikeTeacherConfig, type TeacherModel } from "./teacherModels";

export async function rewritePrompt(
  train: readonly SyntheticExample[], predictions: readonly ParsedAnswer[],
  recordCall: (call: TeacherCall) => void, teacherModel: TeacherModel, previousAttempt?: CompiledSpec,
) {
  const budget = defaults.device_system_token_budget;
  const baseline = buildSystemPrompt(demoCodebook);
  const { systemInstruction, userPrompt } = buildT2Prompt(demoCodebook, baseline, train, predictions, budget, previousAttempt);
  const trainPool = train.filter(row => !row.excluded);
  const trainIds = new Set(trainPool.map(row => row.id));
  const pool = new Map([
    ...trainPool.map(row => [row.id, row.code] as const),
    ...codebookForTeacher(demoCodebook).codes.flatMap(code => code.examples.map(example => [example.id, code.id] as const)),
  ]);
  const codes = codeIds(demoCodebook);
  const parse = (text: string) => parseRewrite(text, pool, codes, trainIds);
  const { text, ...call } = await runTeacher({
    systemInstruction,
    userPrompt,
    response: { kind: "structured", schema: rewriteSchema(codes, [...pool.keys()], [...trainIds]) },
    temperature: 0.3,
    thinkingLevel: defaults.teacher_thinking_level,
    validate: text => {
      parse(text);
      return "ok";
    },
  }, spikeTeacherConfig(teacherModel), spikeCall("rewrite", "teacher", trainPool.length), spikeAudit);
  recordCall(call);
  if (!call.validOutput) throw new Error("The teacher returned an invalid rewrite.");
  return fitPrompt(demoCodebook, parse(text), trainPool, pool, budget);
}
