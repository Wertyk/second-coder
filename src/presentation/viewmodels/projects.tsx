import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { AppServices } from "../../application/services";
import { useWorkspaceState } from "../state/workspace";
import { useServices } from "./context";

type Projects = Awaited<ReturnType<AppServices["projects"]>>;
type ProjectsState = { kind: "loading" | "error" } | { kind: "ready"; projects: Projects };
const ProjectsContext = createContext<{ state: ProjectsState; refresh(): Promise<void> } | null>(null);

export function ProjectsProvider({ children }: { children: ReactNode }) {
  const { projects } = useServices();
  const [state, setState] = useState<ProjectsState>({ kind: "loading" });
  const refresh = useCallback(async () => {
    try {
      setState({ kind: "ready", projects: await projects() });
    } catch {
      setState({ kind: "error" });
    }
  }, [projects]);
  useEffect(() => {
    let active = true;
    void projects().then(
      values => { if (active) setState({ kind: "ready", projects: values }); },
      () => { if (active) setState({ kind: "error" }); },
    );
    return () => { active = false; };
  }, [projects]);
  return <ProjectsContext.Provider value={{ state, refresh }}>{children}</ProjectsContext.Provider>;
}

export function useProjects() {
  const context = useContext(ProjectsContext);
  const activeId = useWorkspaceState(state => state.activeProjectId);
  const select = useWorkspaceState(state => state.selectProject);
  if (!context) throw new Error("Local projects are missing.");
  const { state } = context;
  const active = state.kind === "ready" ? state.projects.find(project => project.id === activeId) ?? state.projects[0] : undefined;
  return { ...context, active, select };
}
