import type { DataClass } from "./brands";

export const routes = {
  localCoder: "only_on_device",
  demoCoder: "prefer_on_device",
  teacher: "only_in_cloud",
  auditor: "only_in_cloud",
  writer: "prefer_on_device",
  deviceProbe: "prefer_on_device",
} as const;

export type InferenceInstance = keyof typeof routes;
export type RouteMode = (typeof routes)[InferenceInstance] | "prefer_in_cloud";

const allowed: Record<InferenceInstance, readonly DataClass[]> = {
  localCoder: ["REAL", "DEMO", "SYNTHETIC"],
  demoCoder: ["DEMO", "SYNTHETIC"],
  teacher: ["CODEBOOK", "SYNTHETIC"],
  auditor: ["REAL_CONSENTED", "DEMO"],
  writer: ["AGGREGATE"],
  deviceProbe: [],
};

export class RoutingError extends Error {
  readonly code = "route-denied";

  constructor() {
    super("This inference route is not allowed for the supplied data class.");
  }
}

export const routingPolicy = {
  assertRoute(dataClass: DataClass, mode: RouteMode, instance?: InferenceInstance) {
    const candidates = instance ? [instance] : Object.keys(routes) as InferenceInstance[];
    if (!candidates.some(role => routes[role] === mode && allowed[role].includes(dataClass))) {
      throw new RoutingError();
    }
  },
};
