import type { LaunchResult } from './api';
import type { ReadyJob } from './sessions';

/** The page's `window.anubis.sessions` (implemented in src/preload/sessions.ts). */
export type SessionsApi = {
  /** Ready jobs: worker launch files under active projects' `docs`, and META's own cards. */
  jobs(): Promise<ReadyJob[]>;
  onJobs(cb: (jobs: ReadyJob[]) => void): () => void;
  /** Walks every project's `docs` now (also re-reads the project list). */
  rescan(): Promise<void>;
  /** Launches a job by its file into `winId` (a new window opened in the job's cwd). Main re-reads the file. */
  launchJob(winId: string, file: string): Promise<LaunchResult>;
  dismissJob(file: string): Promise<void>;
};
