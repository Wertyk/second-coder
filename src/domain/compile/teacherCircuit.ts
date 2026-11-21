export interface TeacherCircuitState {
  generation: number;
  openUntil: number;
  probing: boolean;
}

export interface TeacherSelection {
  generation: number;
  route: "primary" | "probe" | "fallback";
}

export type TeacherOutcome = "responded" | "degraded" | "inconclusive";

export const closedTeacherCircuit: TeacherCircuitState = { generation: 0, openUntil: 0, probing: false };

export function selectTeacher(state: TeacherCircuitState, now: number): { state: TeacherCircuitState; selection: TeacherSelection } {
  const { generation, openUntil, probing } = state;
  if (!openUntil) return { state, selection: { generation, route: "primary" } };
  if (now < openUntil || probing) return { state, selection: { generation, route: "fallback" } };
  return { state: { ...state, probing: true }, selection: { generation, route: "probe" } };
}

export function settleTeacher(
  state: TeacherCircuitState, selection: TeacherSelection, outcome: TeacherOutcome, openUntil: number,
): TeacherCircuitState {
  const { generation, route } = selection;
  if (route === "fallback" || generation !== state.generation) return state;
  if (outcome === "degraded") return { generation: generation + 1, openUntil, probing: false };
  if (route !== "probe") return state;
  return outcome === "responded"
    ? { generation: generation + 1, openUntil: 0, probing: false }
    : { ...state, probing: false };
}
