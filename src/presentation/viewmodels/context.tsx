import { createContext, useContext, type ReactNode } from "react";
import type { AppServices } from "../../application/services";

const Services = createContext<AppServices | null>(null);

export function ServicesProvider({ value, children }: { value: AppServices; children: ReactNode }) {
  return <Services.Provider value={value}>{children}</Services.Provider>;
}

export function useServices() {
  const services = useContext(Services);
  if (!services) throw new Error("Workspace services are missing.");
  return services;
}
