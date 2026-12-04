import type { LaunchSpec } from '../../shared/launch';
import type { LaunchResult } from '../../shared/api';
import { useAnubis } from './store';
import { closeWindowNow } from './actions';
import { focus } from './terminals';

/**
 * Opens a new window in `tabId` (in the spec's directory, named after the session) and asks main to
 * type the launch line there. On a refusal the new window is closed again.
 */
export async function launchInNewWindow(
  tabId: string,
  spec: Pick<LaunchSpec, 'cwd' | 'name'> & Partial<LaunchSpec>,
  projectKey?: string,
  run: (winId: string) => Promise<LaunchResult> = (winId) => window.anubis.launch(winId, spec as LaunchSpec),
): Promise<LaunchResult> {
  const st = useAnubis.getState();
  st.setActiveTab(tabId);
  let winId: string;
  try {
    winId = await st.addWindow(tabId, { cwd: spec.cwd, title: spec.name, ...(projectKey ? { projectKey } : {}) });
  } catch {
    return { ok: false, error: 'the window could not be created' };
  }
  const res = await run(winId);
  if (!res.ok) closeWindowNow(winId);
  else setTimeout(() => focus(winId), 50);
  return res;
}

/** Types a launch (a resume) into an existing window. */
export function launchInWindow(winId: string, spec: LaunchSpec): Promise<LaunchResult> {
  focus(winId);
  return window.anubis.launch(winId, spec);
}
