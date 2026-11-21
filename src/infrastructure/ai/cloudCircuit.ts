import type { ModelCooldown, QuotaType } from "../../application/ports/diagnostics";
import type { ClockPort } from "../../application/ports/runtime";
import { closedTeacherCircuit, selectTeacher, settleTeacher, type TeacherCircuitState, type TeacherOutcome } from "../../domain/compile/teacherCircuit";

const MAX_CIRCUIT_OPEN_MS = 24 * 60 * 60_000;
type ModelState = TeacherCircuitState & ModelCooldown;

export function createCloudCircuit(clock: ClockPort) {
  let states: ReadonlyMap<string, ModelState> = new Map();
  const listeners = new Set<() => void>();

  function save(model: string, state: ModelState) {
    states = new Map(states).set(model, state);
    for (const listener of listeners) listener();
  }

  return {
    now: clock.now,
    state: () => states,
    openUntil: (model: string) => states.get(model)?.openUntil ?? 0,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start(model: string, openMs: number) {
      const previous = states.get(model) ?? closedTeacherCircuit;
      const { state, selection } = selectTeacher(previous, clock.now());
      if (selection.route === "fallback") return;
      if (state !== previous) save(model, { ...previous, ...state });
      return {
        route: selection.route,
        settle(outcome: TeacherOutcome, retryAfterMs = 0, quota?: QuotaType) {
          const current = states.get(model) ?? closedTeacherCircuit;
          const now = clock.now();
          const until = now + Math.min(MAX_CIRCUIT_OPEN_MS, Math.max(openMs, retryAfterMs));
          // Preserve a longer cooldown reported by another attempt from the same open generation.
          const extend = outcome === "degraded" && retryAfterMs > 0 &&
            current.generation === selection.generation + 1 && current.openUntil > now && until > current.openUntil;
          const next = extend ? { ...current, openUntil: until } : settleTeacher(current, selection, outcome, until);
          if (next === current) return;
          const activeQuota = outcome === "degraded" ? quota : states.get(model)?.quota;
          save(model, { ...next, quota: next.openUntil ? activeQuota : undefined });
        },
      };
    },
  };
}
