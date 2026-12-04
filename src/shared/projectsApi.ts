import type { BuiltinProject, BuiltinStatus, ImportCandidate, ProjectInput, ProjectsResult } from './projects';

/** The built-in projects (`window.anubis.projects`). Main checks every input again. */
export interface ProjectsApi {
  list(): Promise<BuiltinProject[]>;
  /** Adds (`originalKey` null) or edits the project that had `originalKey`. */
  save(input: ProjectInput, originalKey: string | null): Promise<ProjectsResult>;
  /** The import's confirm: adds the ticked candidates; keys already present are skipped. */
  addMany(inputs: ProjectInput[]): Promise<ProjectsResult & { skipped?: string[] }>;
  setStatus(key: string, status: BuiltinStatus): Promise<ProjectsResult>;
  remove(key: string): Promise<ProjectsResult>;
  /** The import's candidates from local sources; `jira` is the sprint the page already has. */
  importCandidates(jira: { key: string; title: string }[]): Promise<ImportCandidate[]>;
  /** Pushed after every change. */
  onChanged(cb: (list: BuiltinProject[]) => void): () => void;
}
