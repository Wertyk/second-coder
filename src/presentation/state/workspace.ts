import { create } from "zustand";
import { persist } from "zustand/middleware";

type WorkspaceState = {
  onboardingDismissed: boolean;
  exportedProjects: Record<string, true>;
  recordExport(projectId: string): void;
  forgetProject(projectId: string): void;
  dismissOnboarding(): void;
  nanoSetupOpen: boolean;
  setNanoSetupOpen(open: boolean): void;
  judgeSignInOpen: boolean;
  setJudgeSignInOpen(open: boolean): void;
  activeProjectId: string | null;
  selectProject(id: string | null): void;
};

export const useWorkspaceState = create<WorkspaceState>()(persist(set => ({
  activeProjectId: null,
  onboardingDismissed: false,
  exportedProjects: {},
  recordExport: projectId => set(state => ({ exportedProjects: { ...state.exportedProjects, [projectId]: true } })),
  forgetProject: projectId => set(state => {
    const exportedProjects = { ...state.exportedProjects };
    delete exportedProjects[projectId];
    return { exportedProjects, activeProjectId: state.activeProjectId === projectId ? null : state.activeProjectId };
  }),
  dismissOnboarding: () => set({ onboardingDismissed: true }),
  nanoSetupOpen: false,
  setNanoSetupOpen: nanoSetupOpen => set({ nanoSetupOpen }),
  judgeSignInOpen: false,
  setJudgeSignInOpen: judgeSignInOpen => set({ judgeSignInOpen }),
  selectProject: activeProjectId => set({ activeProjectId }),
}), { name: "second-coder.workspace", partialize: state => ({ activeProjectId: state.activeProjectId, onboardingDismissed: state.onboardingDismissed, exportedProjects: state.exportedProjects }) }));
