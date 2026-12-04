import type { Tab, Win } from './state';
import { posixBasename } from './paths';
import { parseRole, roleOfWin, type ParsedRole, type ReadyJob, type Role } from './sessions';

/**
 * The Sessions tree as data, built from the page's state. Pure, so it is unit-tested and the
 * view only draws it.
 */
export type GhostNode = {
  kind: 'ghost';
  job: ReadyJob;
  /** The window a Launch splits from and becomes the child of (the orchestrator, or META); null in a tab group. */
  anchorWinId: string | null;
  /** The tab Launch opens in when there is no anchor (the project's tab), or null (a new tab is made). */
  tabId: string | null;
  /** `after` is set and that job is still at work (or not launched yet): dimmed, "Launch anyway". */
  waiting: boolean;
};
export type WinNode = {
  kind: 'win';
  win: Win;
  role: ParsedRole;
  /** Under a tab that has this window's key: the name without `<KEY> · `. */
  label: string;
  /** Its parent is set but closed: shown at the tab level until the parent comes back. */
  lifted: boolean;
  children: (WinNode | GhostNode)[];
};
export type TabNode = { kind: 'tab'; tab: Tab; children: WinNode[]; ready: GhostNode[] };
export type Tree = { tabs: TabNode[]; pseudo: GhostNode[] };

export type TreeInput = {
  tabs: Tab[];
  windows: Win[];
  /** Windows whose session or shell has ended (status `exited`, or the shell exited). */
  closed: ReadonlySet<string>;
  jobs: ReadyJob[];
};

const RANK: Record<Role, number> = { meta: 0, orch: 0, plan: 1, worker: 2, review: 3, other: 4, shell: 5 };
const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/** The rule order: orchestrators first, then plan, workers by job id, reviews, others, shells last. */
export function ruleCompare(a: { win: Win; role: ParsedRole }, b: { win: Win; role: ParsedRole }): number {
  return RANK[a.role.role] - RANK[b.role.role] || natural(a.role.id ?? '', b.role.id ?? '') || natural(a.win.title, b.win.title);
}

/** Sorts siblings: a manual `order` (drag) overrides the rule's position; ties keep the rule order. */
export function orderSiblings<T extends { win: Win; role: ParsedRole }>(items: T[]): T[] {
  const byRule = [...items].sort(ruleCompare);
  return byRule
    .map((it, i) => ({ it, i, key: it.win.order ?? i }))
    .sort((a, b) => a.key - b.key || a.i - b.i)
    .map((x) => x.it);
}

export function sortedTabs(tabs: Tab[]): Tab[] {
  return tabs
    .map((t, i) => ({ t, i }))
    .sort((a, b) => (a.t.order ?? a.i) - (b.t.order ?? b.i) || a.i - b.i)
    .map((x) => x.t);
}

/**
 * Each window's parent in the tree, or null (tab level). Explicit `parentWinId` first (same tab, no cycle, open);
 * inferred second: a worker or review without one goes under its tab's first open orchestrator of the same key.
 * `lifted` holds windows whose explicit parent exists but is closed.
 */
export function resolveParents(windows: Win[], closed: ReadonlySet<string>): { parent: Map<string, string | null>; lifted: Set<string> } {
  const byId = new Map(windows.map((w) => [w.id, w]));
  const roles = new Map(windows.map((w) => [w.id, roleOfWin(w)]));
  const parent = new Map<string, string | null>();
  const lifted = new Set<string>();

  const explicitOk = (w: Win): boolean => {
    // Walks up the explicit chain: a missing, other-tab or cyclic link makes the whole chain invalid (as main's validParents).
    const seen = new Set([w.id]);
    let cur: Win | undefined = w;
    while (cur?.parentWinId) {
      const p = byId.get(cur.parentWinId);
      if (!p || p.tabId !== cur.tabId || seen.has(p.id)) return false;
      seen.add(p.id);
      cur = p;
    }
    return true;
  };

  for (const w of windows) {
    if (w.parentWinId && byId.has(w.parentWinId) && explicitOk(w)) {
      if (closed.has(w.parentWinId)) {
        lifted.add(w.id);
        parent.set(w.id, null);
      } else parent.set(w.id, w.parentWinId);
      continue;
    }
    const r = roles.get(w.id)!;
    if ((r.role === 'worker' || r.role === 'review') && r.key) {
      // The key's first orchestrator: by label, the unlabelled one first (decisions.md "Several orchestrators"); a
      // manual drag order does not change which one is first.
      const orchs = windows.filter((o) => o.tabId === w.tabId && o.id !== w.id && !closed.has(o.id) && roles.get(o.id)!.role === 'orch' && roles.get(o.id)!.key === r.key);
      const first = orchs.map((o) => ({ win: o, role: roles.get(o.id)! })).sort(ruleCompare)[0];
      parent.set(w.id, first ? first.win.id : null);
      continue;
    }
    parent.set(w.id, null);
  }
  // An inferred link can still close a loop with explicit ones (an orchestrator explicitly under its own worker).
  for (const w of windows) {
    const seen = new Set<string>([w.id]);
    let p = parent.get(w.id);
    while (p) {
      if (seen.has(p)) {
        parent.set(w.id, null);
        break;
      }
      seen.add(p);
      p = parent.get(p) ?? null;
    }
  }
  return { parent, lifted };
}

/**
 * The window a ready job sits under: META's window for META's cards, else the orchestrator that wrote it (its
 * `orchestrator` field), else the project's first orchestrator.
 */
export function anchorFor(job: ReadyJob, windows: Win[], tabs: Tab[], closed: ReadonlySet<string>): Win | null {
  const tabRank = new Map(sortedTabs(tabs).map((t, i) => [t.id, i]));
  const cands = windows.filter((w) => {
    const name = w.claude?.name;
    if (!name) return false;
    if (job.source === 'meta') return name === 'META';
    if (job.orchestrator && name === job.orchestrator) return true;
    if (job.orchestratorSession && name === job.orchestratorSession) return true;
    const r = parseRole(name);
    return r.role === 'orch' && r.key === job.key;
  });
  // The orchestrator that wrote the file, then the project's first one; an open window before a closed one.
  const named = (w: Win) => (job.source !== 'worker' ? 2 : job.orchestrator && w.claude?.name === job.orchestrator ? 0 : job.orchestratorSession && w.claude?.name === job.orchestratorSession ? 1 : 2);
  const score = (w: Win) => named(w) * 2 + (closed.has(w.id) ? 1 : 0);
  // Then the first orchestrator (by label, the unlabelled one first), then tab order.
  const label = (w: Win) => (job.source === 'worker' ? (parseRole(w.claude?.name).id ?? '') : '');
  cands.sort((a, b) => score(a) - score(b) || natural(label(a), label(b)) || (tabRank.get(a.tabId) ?? 0) - (tabRank.get(b.tabId) ?? 0));
  return cands[0] ?? null;
}

/**
 * `after` (decisions.md "Worker launch files") names a job this one waits for. It is still at work when a window of that job (`<KEY> · w <id>`
 * or `review <id>`) exists and is not closed, or when that job is itself still a ready job (not launched).
 */
export function isWaiting(job: ReadyJob, windows: Win[], closed: ReadonlySet<string>, jobs: ReadyJob[]): boolean {
  if (!job.after) return false;
  const same = (r: ParsedRole) => (r.role === 'worker' || r.role === 'review') && r.key === job.key && r.id === job.after;
  if (windows.some((w) => !closed.has(w.id) && same(roleOfWin(w)))) return true;
  return jobs.some((j) => j !== job && !j.error && same(parseRole(j.name)));
}

export function buildTree({ tabs, windows, closed, jobs }: TreeInput): Tree {
  const { parent, lifted } = resolveParents(windows, closed);
  const tabsSorted = sortedTabs(tabs);
  const tabById = new Map(tabs.map((t) => [t.id, t]));

  const nodes = new Map<string, WinNode>();
  for (const w of windows) {
    const role = roleOfWin(w);
    const tabKey = tabById.get(w.tabId)?.projectKey ?? null;
    nodes.set(w.id, { kind: 'win', win: w, role, label: shortLabel(w.title, tabKey), lifted: lifted.has(w.id), children: [] });
  }

  // Ghosts first decide where they go, then each level is ordered (ghosts after the windows of their level).
  const ghostsUnder = new Map<string, GhostNode[]>();
  const tabReady = new Map<string, GhostNode[]>();
  const pseudo: GhostNode[] = [];
  for (const job of jobs) {
    const waiting = isWaiting(job, windows, closed, jobs);
    const anchor = anchorFor(job, windows, tabs, closed);
    if (anchor) {
      const g: GhostNode = { kind: 'ghost', job, anchorWinId: anchor.id, tabId: anchor.tabId, waiting };
      ghostsUnder.set(anchor.id, [...(ghostsUnder.get(anchor.id) ?? []), g]);
      continue;
    }
    const tab = tabsSorted.find((t) => t.projectKey === job.key);
    const g: GhostNode = { kind: 'ghost', job, anchorWinId: null, tabId: tab?.id ?? null, waiting };
    if (tab) tabReady.set(tab.id, [...(tabReady.get(tab.id) ?? []), g]);
    else pseudo.push(g);
  }

  const childrenOf = new Map<string | null, WinNode[]>();
  for (const w of windows) {
    const p = parent.get(w.id) ?? null;
    const key = p ?? `tab:${w.tabId}`;
    childrenOf.set(key, [...(childrenOf.get(key) ?? []), nodes.get(w.id)!]);
  }
  for (const n of nodes.values()) {
    n.children = [...orderSiblings(childrenOf.get(n.win.id) ?? []), ...(ghostsUnder.get(n.win.id) ?? [])];
  }
  return {
    tabs: tabsSorted.map((tab) => ({
      kind: 'tab',
      tab,
      children: orderSiblings(childrenOf.get(`tab:${tab.id}`) ?? []),
      ready: tabReady.get(tab.id) ?? [],
    })),
    pseudo,
  };
}

function shortLabel(title: string, tabKey: string | null): string {
  if (!tabKey) return title;
  const prefix = `${tabKey} · `;
  return title.startsWith(prefix) && title.length > prefix.length ? title.slice(prefix.length) : title;
}

/** The ghost's text: the job name without `<KEY> · ` under its project's tab or orchestrator. */
export function ghostLabel(job: ReadyJob): string {
  return shortLabel(job.name || posixBasename(job.file), job.key);
}
