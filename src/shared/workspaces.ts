import type { Tab, Workspace } from './state';
import { itemsTitle } from './workspaceItems';

/** The top bar's order: a manual `order` first, else list order (a stable sort). */
export function sortedWorkspaces<T extends Pick<Workspace, 'order'>>(list: readonly T[]): T[] {
  return list
    .map((w, i) => ({ w, k: w.order ?? i }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.w);
}

const AUTO_RE = /^Workspace (\d+)$/;

/**
 * A workspace's automatic name: what its items are called (`itemsTitle`: its first project's title or key, else its
 * first Jira issue's key, else its first folder's name), else `Workspace N`: a workspace that already has such a
 * name keeps it, any other gets the lowest N no other workspace uses. `projectTitle` looks a project's title up.
 */
export function autoWorkspaceTitle(
  self: Pick<Workspace, 'id' | 'title' | 'items'> | null,
  all: readonly Pick<Workspace, 'id' | 'title'>[],
  projectTitle?: (key: string) => string | undefined,
): string {
  const fromItems = self ? itemsTitle(self.items, projectTitle) : null;
  if (fromItems) return fromItems;
  if (self && AUTO_RE.test(self.title) && !all.some((w) => w.id !== self.id && w.title === self.title)) return self.title;
  const used = new Set(all.filter((w) => w.id !== self?.id).map((w) => Number(AUTO_RE.exec(w.title)?.[1] ?? 0)));
  let n = 1;
  while (used.has(n)) n++;
  return `Workspace ${n}`;
}

/** The workspace `step` places after (or before) the active one in the top bar, wrapping around. */
export function stepWorkspace(list: readonly Pick<Workspace, 'id' | 'order'>[], activeId: string, step: 1 | -1): string | null {
  const sorted = sortedWorkspaces(list);
  if (sorted.length === 0) return null;
  const i = sorted.findIndex((w) => w.id === activeId);
  return sorted[(i + step + sorted.length) % sorted.length]!.id;
}

/** The n-th workspace in the top bar (1-based), or null. */
export function nthWorkspace(list: readonly Pick<Workspace, 'id' | 'order'>[], n: number): string | null {
  return sortedWorkspaces(list)[n - 1]?.id ?? null;
}

/** Moves `id` to `index` in the top bar's order; every workspace gets its new position as `order`. */
export function reorderWorkspaces<T extends Pick<Workspace, 'id' | 'order'>>(list: readonly T[], id: string, index: number): T[] {
  const sorted = sortedWorkspaces(list);
  const from = sorted.findIndex((w) => w.id === id);
  if (from < 0) return [...list];
  const [moved] = sorted.splice(from, 1);
  sorted.splice(Math.max(0, Math.min(index, sorted.length)), 0, moved!);
  const pos = new Map(sorted.map((w, i) => [w.id, i]));
  return list.map((w) => ({ ...w, order: pos.get(w.id)! }));
}

/** The tabs of one workspace, in list order. */
export function tabsOf<T extends Pick<Tab, 'workspaceId'>>(tabs: readonly T[], workspaceId: string | null): T[] {
  return tabs.filter((t) => t.workspaceId === workspaceId);
}
