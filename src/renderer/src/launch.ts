import { suggestSessionName, uniqueSessionName, type LaunchSpec } from '../../shared/launch';
import { readLiveFolders } from './liveFolders';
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

/** The folder a shell is in now (its live folder, else its stored one), for a launch into it. */
export async function shellFolder(winId: string): Promise<string | undefined> {
  const f = (await readLiveFolders([winId]))[winId];
  return f ? (f.live ?? f.accepted) : useAnubis.getState().windows.find((w) => w.id === winId)?.cwd;
}

/**
 * Starts Claude Code in an existing shell (the pane's Claude Code and Claude Session buttons): in the folder the
 * shell is in now, unless `spec.cwd` names one. Main checks it as for every launch (under a work folder; the shell at
 * its prompt) and marks the window as Claude's.
 */
export async function launchHere(winId: string, spec: Omit<LaunchSpec, 'cwd'> & { cwd?: string }): Promise<LaunchResult> {
  const cwd = spec.cwd ?? (await shellFolder(winId));
  if (!cwd) return { ok: false, error: 'this window is gone' };
  focus(winId);
  try {
    return await window.anubis.launch(winId, { ...spec, cwd });
  } catch {
    return { ok: false, error: 'the launch was refused' };
  }
}

/** An automatic session name for a shell's folder: the branch's key, else the folder's name, numbered when taken. */
export async function autoSessionName(winId: string, folder: string): Promise<string> {
  let branch: string | null = null;
  try {
    branch = await window.anubis.windows.branch(winId);
  } catch {
    // no branch: the folder's name
  }
  const taken = new Set(useAnubis.getState().windows.flatMap((w) => (w.claude?.name ? [w.claude.name] : [])));
  return uniqueSessionName(suggestSessionName(folder, branch), taken);
}
