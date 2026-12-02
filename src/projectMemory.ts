import { invoke } from "@tauri-apps/api/core";

export interface ProjectMemoryScope { projectId: string; root: string }
export interface ProjectMemoryStatus { scope: ProjectMemoryScope; enabled: boolean }
export interface ProjectMemoryReference { id: string; revision: string }
export interface ProjectMemorySelection extends ProjectMemoryReference { title: string }
export interface ProjectMemorySnapshot extends ProjectMemorySelection { body: string }
export interface ProjectMemorySourceRef { threadId: string; roundId: string; stepId?: string }
export interface ProjectMemorySource extends ProjectMemorySourceRef {
  threadTitle: string;
  agent?: string;
  createdAt: number;
}
export interface ProjectMemoryRecall extends ProjectMemorySnapshot { source: ProjectMemorySource }
export interface ProjectMemoryNote extends ProjectMemorySnapshot { source: ProjectMemorySource | null; updatedAt: number }

export const PROJECT_MEMORY_CHANGED = "crewvela-project-memory-changed";
export type ProjectMemoryTarget = { projectId: string } | { directory: string };

export const projectMemory = {
  status: (target: ProjectMemoryTarget) => invoke<ProjectMemoryStatus | null>("project_memory_status", target),
  enable: (scope: ProjectMemoryScope, enabled: boolean) =>
    invoke<ProjectMemoryStatus>("project_memory_enable", { scope, enabled }),
  search: (scope: ProjectMemoryScope, query: string) =>
    invoke<ProjectMemoryNote[]>("project_memory_search", { scope, query }),
  save: (scope: ProjectMemoryScope, title: string, body: string, previous: ProjectMemoryReference | null, source: ProjectMemorySourceRef | null) =>
    invoke<void>("project_memory_save", { scope, title, body, previous, source }),
  delete: (scope: ProjectMemoryScope, item: ProjectMemoryReference) =>
    invoke<void>("project_memory_delete", { scope, item }),
};

export function sameProjectMemoryScope(left: ProjectMemoryScope, right: ProjectMemoryScope) {
  return left.projectId === right.projectId && left.root === right.root;
}
