import type { DirCheck } from '../../shared/workspaceItems';
import { useAnubis } from './store';
import { useUi } from './ui';

/**
 * Folders from the page: the OS folder dialog, and "Add as a work folder and continue" (decisions.md "Workspace
 * items"). Main checks every folder; the page only shows its answers.
 */

/** Why something failed, in a sentence: an IPC rejection's message, else the value as text. */
export function reason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  // Electron prefixes a rejected `invoke` with "Error invoking remote method '<channel>': ".
  return msg.replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
}

/** Main's folder check (a typed Windows path is mapped there); a rejected call is an answer too, never lost. */
export async function checkFolder(raw: string): Promise<DirCheck> {
  try {
    return await window.anubis.workspaces.checkDir(raw);
  } catch (err) {
    return { ok: false, error: `Could not check this folder: ${reason(err)}` };
  }
}

/**
 * The OS folder dialog: the picked folder as a shell path, or null (cancelled, or the shells cannot see it). Why it
 * cannot be used goes to `onError`, else to a small dialog, so a pick never fails silently.
 */
export async function pickFolder(start?: string, onError?: (error: string) => void): Promise<string | null> {
  const report = onError ?? ((error: string) => useUi.getState().ask({ title: 'Folder not used', body: [error], actions: [] }));
  try {
    const res = await window.anubis.dialog.pickFolder(start);
    if (!res) return null;
    if ('error' in res) {
      report(res.error);
      return null;
    }
    return res.path;
  } catch (err) {
    report(`Could not open this folder: ${reason(err)}`);
    return null;
  }
}

/**
 * A folder outside every work folder (decisions.md "Everything happens under a work folder"): adds it as a work folder
 * through main (which checks it as usual), then runs the action that was refused again. Null when both went through,
 * else why not.
 */
export async function addRootAndRetry(folder: string, retry: () => Promise<string | null>): Promise<string | null> {
  const roots = useAnubis.getState().settings?.workspaceRoots ?? [];
  try {
    if (!roots.includes(folder)) useAnubis.getState().setSettings(await window.anubis.settings.set({ workspaceRoots: [...roots, folder] }));
  } catch (err) {
    return `Could not add the work folder: ${reason(err)}`;
  }
  return retry();
}

/** The button's tooltip: folders on a Windows drive work, but are slow from WSL. */
export function addRootTitle(folder: string): string {
  const base = `Adds ${folder} to the work folders (Settings → General), then carries on.`;
  return /^\/mnt\/[a-z](\/|$)/.test(folder) ? `${base} Folders on a Windows drive (/mnt/…) are slow from WSL: a folder inside the distro, such as ~/dev, is faster.` : base;
}
