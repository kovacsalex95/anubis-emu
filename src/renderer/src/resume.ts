import { canResume, resumeSpec } from '../../shared/resume';
import type { LaunchResult } from '../../shared/api';
import { launchInWindow } from './launch';
import { useAnubis } from './store';

export { canResume };

export async function resumeWindow(winId: string): Promise<LaunchResult> {
  const win = useAnubis.getState().windows.find((w) => w.id === winId);
  const spec = win && resumeSpec(win);
  if (!spec) return { ok: false, error: 'nothing to resume' };
  return launchInWindow(winId, spec);
}

export function resumableInTab(tabId: string): string[] {
  const st = useAnubis.getState();
  return st.windows
    .filter((w) => w.tabId === tabId && canResume(w, st.statuses[w.id], !!st.exited[w.id]))
    .map((w) => w.id);
}

/** "Resume all in tab": types the resume line into each resumable window, one after another. */
export async function resumeAllInTab(tabId: string): Promise<{ ok: number; failed: string[] }> {
  let ok = 0;
  const failed: string[] = [];
  for (const winId of resumableInTab(tabId)) {
    const res = await resumeWindow(winId);
    if (res.ok) ok++;
    else failed.push(`${useAnubis.getState().windows.find((w) => w.id === winId)?.title ?? winId}: ${res.error}`);
  }
  return { ok, failed };
}
