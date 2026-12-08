import { useEffect, useState } from 'react';
import { Copy, FolderMinus, SquareTerminal } from 'lucide-react';
import type { MenuItem } from '../../components/ui/Menu';
import { revealWindow } from '../../components/TabView';
import { reason } from '../../folders';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { removeItem } from '../../workspaceItems';

/**
 * What the Workspace view does with one of the workspace's folders (decisions.md "The Workspace view"). Removing a
 * folder is only a reference change: no tab closes, no shell ends.
 */

function report(title: string, err: string | null): void {
  if (err) useUi.getState().ask({ title, body: [err], actions: [] });
}

/**
 * A new tab in the shown workspace with a shell already in `cwd`: the folder is known, so no picker. The same
 * `addTab` + `addWindow` as every new shell; the tab goes again when main refuses the window. Null when done, else why
 * not.
 */
export async function newTabIn(cwd: string): Promise<string | null> {
  const tabId = useAnubis.getState().addTab();
  try {
    const winId = await useAnubis.getState().addWindow(tabId, { cwd });
    revealWindow(winId);
    return null;
  } catch (err) {
    console.error('new window refused', err);
    if (!useAnubis.getState().windows.some((w) => w.tabId === tabId)) useAnubis.getState().closeTab(tabId);
    return `The shell could not be opened here: ${reason(err)}`;
  }
}

function removeFolder(workspaceId: string, dir: string): void {
  void removeItem(workspaceId, 'dirs', dir).then((err) => report('Folder not removed', err));
}

/** Remove (the menu, or Delete on a row): always asks first. */
export function removeFolderAsked(workspaceId: string, dir: string, wsTitle: string): void {
  useUi.getState().ask({
    title: 'Remove this folder from the workspace?',
    body: [dir, `It is only taken out of “${wsTitle}”: the folder itself, the tabs and the shells stay.`],
    actions: [{ label: 'Remove', danger: true, run: () => removeFolder(workspaceId, dir) }],
  });
}

export function folderMenu(workspaceId: string, dir: string, missing: boolean, wsTitle: string): MenuItem[] {
  return [
    {
      label: 'Open a shell here',
      icon: SquareTerminal,
      disabled: missing,
      testId: 'wsv-open-shell',
      onSelect: () => void newTabIn(dir).then((err) => report('Shell not opened', err)),
    },
    { label: 'Copy path', icon: Copy, testId: 'wsv-copy-path', onSelect: () => void window.anubis.clipboard.write(dir) },
    'separator',
    { label: 'Remove from workspace…', icon: FolderMinus, danger: true, testId: 'wsv-remove', onSelect: () => removeFolderAsked(workspaceId, dir, wsTitle) },
  ];
}

/**
 * The workspace's folders that are gone, asked of main when the list changes and when the app window gets the focus
 * back (a folder deleted meanwhile in a file manager or a shell).
 */
export function useMissingDirs(workspaceId: string, dirs: readonly string[]): ReadonlySet<string> {
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const key = dirs.join('\n');
  useEffect(() => {
    let live = true;
    const check = () =>
      void window.anubis.workspaces.missingDirs(workspaceId).then(
        (gone) => live && setMissing(new Set(gone)),
        () => undefined,
      );
    check();
    window.addEventListener('focus', check);
    return () => {
      live = false;
      window.removeEventListener('focus', check);
    };
  }, [workspaceId, key]);
  return missing;
}
