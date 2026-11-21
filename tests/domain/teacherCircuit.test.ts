import { expect, it } from "vitest";
import { closedTeacherCircuit, selectTeacher, settleTeacher } from "../../src/domain/compile/teacherCircuit";

it("allows one half-open teacher probe and ignores stale completions", () => {
  const primary = selectTeacher(closedTeacherCircuit, 0);
  const opened = settleTeacher(primary.state, primary.selection, "degraded", 100);
  expect(selectTeacher(opened, 99).selection.route).toBe("fallback");
  const halfOpen = selectTeacher(opened, 100);
  expect(halfOpen.selection.route).toBe("probe");
  expect(selectTeacher(halfOpen.state, 110).selection.route).toBe("fallback");
  expect(settleTeacher(halfOpen.state, primary.selection, "responded", 110)).toBe(halfOpen.state);
  const recovered = settleTeacher(halfOpen.state, halfOpen.selection, "responded", 110);
  expect(recovered.openUntil).toBe(0);
  expect(selectTeacher(recovered, 110).selection.route).toBe("primary");
});
