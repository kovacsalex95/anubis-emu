import type { LaunchResult } from './api';
import type { ActionInput, PageActionResult, PlannerState, ProviderInfo, ProviderPreview } from './provider';

/** The provider host (`window.anubis.providers`). Main checks every input again. */
export interface ProvidersApi {
  list(): Promise<ProviderInfo[]>;
  /** What a folder's manifest says, before anything runs. */
  preview(dir: string): Promise<ProviderPreview>;
  /** Trusts the previewed provider; refused when it changed since (`fingerprint`). */
  trust(dir: string, fingerprint: string): Promise<{ ok: true; id: string } | { ok: false; error: string }>;
  /** Forgets it (the folder is never touched). */
  remove(id: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** '' = none (the built-in list). */
  setActive(id: string): Promise<{ ok: true } | { ok: false; error: string }>;
  setAutoSubmit(id: string, on: boolean): Promise<{ ok: true } | { ok: false; error: string }>;
  action(input: ActionInput): Promise<PageActionResult>;
  /** The planner window's folder and session name (the page opens the window, then `launchPlanner`). */
  plannerSpec(): Promise<{ ok: true; cwd: string; name: string; providerName: string } | { ok: false; error: string }>;
  launchPlanner(winId: string): Promise<LaunchResult>;
  /** Launches a launch file an action returned (main reads it again). */
  launchFile(winId: string, file: string): Promise<LaunchResult>;
  onChanged(cb: (list: ProviderInfo[]) => void): () => void;
  onPlanner(cb: (s: PlannerState) => void): () => void;
}
