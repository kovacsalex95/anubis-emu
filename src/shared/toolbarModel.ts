import type { Tree, WinNode } from './sessionsTree';
import type { WinStatus } from './status';
import { isLive } from './projects';

/**
 * The Running sessions popover as data: a read-only tree of the live Claude sessions only
 * (tab › orchestrator › workers), across every workspace. A window that is not live is dropped, but its live children
 * move up to its level. Each tab row names its workspace (`workspaceOf`), and the filter matches it too.
 */
export type RunningRow =
  | { kind: 'tab'; tabId: string; title: string; workspace: string; depth: 0 }
  | { kind: 'win'; tabId: string; winId: string; name: string; depth: number; status: WinStatus | undefined };

export function runningRows(tree: Tree, statusOf: (winId: string) => WinStatus | undefined, filter = '', workspaceOf: (tabId: string) => string = () => ''): RunningRow[] {
  const q = filter.trim().toLowerCase();
  const out: RunningRow[] = [];
  for (const t of tree.tabs) {
    const rows: RunningRow[] = [];
    const workspace = workspaceOf(t.tab.id);
    const walk = (n: WinNode, depth: number) => {
      const live = n.win.kind === 'claude' && isLive(statusOf(n.win.id));
      const name = n.win.claude?.name ?? n.win.title;
      const match = !q || name.toLowerCase().includes(q) || t.tab.title.toLowerCase().includes(q) || workspace.toLowerCase().includes(q);
      if (live && match) rows.push({ kind: 'win', tabId: t.tab.id, winId: n.win.id, name, depth, status: statusOf(n.win.id) });
      for (const c of n.children) if (c.kind === 'win') walk(c, live && match ? depth + 1 : depth);
    };
    for (const c of t.children) walk(c, 1);
    if (rows.length > 0) out.push({ kind: 'tab', tabId: t.tab.id, title: t.tab.title, workspace, depth: 0 }, ...rows);
  }
  return out;
}

export function runningCount(windows: readonly { id: string; kind: string }[], statusOf: (winId: string) => WinStatus | undefined): number {
  return windows.filter((w) => w.kind === 'claude' && isLive(statusOf(w.id))).length;
}
