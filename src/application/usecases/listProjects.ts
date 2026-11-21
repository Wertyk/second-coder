import type { ProjectRepository, RowRepository } from "../ports/repositories";

export function listProjects(projects: ProjectRepository, rows: RowRepository) {
  return async () => Promise.all((await projects.list()).map(async project => ({
    ...project, rowCount: await rows.count(project.id),
  })));
}
