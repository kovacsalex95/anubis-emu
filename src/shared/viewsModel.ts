import type { MetaProject } from './meta';
import type { MetaCommandKind } from './viewsApi';

/**
 * The Projects view's pure logic: groups, order, age and stale, the actions by status. No DOM, no
 * store: unit-tested from a fixture snapshot (tests/unit/views-model.test.ts; renderer-free so main's tsconfig can check it).
 */

export const GROUP_IDS = ['needs', 'running', 'waiting', 'ready', 'parked', 'done', 'archived'] as const;
export type GroupId = (typeof GROUP_IDS)[number];

export const GROUP_TITLES: Readonly<Record<GroupId, string>> = {
  needs: 'Needs you',
  running: 'Running',
  waiting: 'Waiting',
  ready: 'Candidates and ready',
  parked: 'Parked',
  done: 'Done',
  archived: 'Archived',
};

/** Groups collapsed until the user opens them. `settings.ui.collapsedGroups` stores the groups toggled from this. */
export const COLLAPSED_BY_DEFAULT: ReadonlySet<GroupId> = new Set(['parked']);

/** The id stored in `settings.ui.collapsedGroups` for a group (prefixed by the view). */
export function groupSettingId(g: GroupId): string {
  return `projects:${g}`;
}

/** Collapsed = the default, flipped when the group's id is in `collapsedGroups` (decisions.md "Collapsed groups"). */
export function isCollapsed(g: GroupId, toggled: readonly string[]): boolean {
  return COLLAPSED_BY_DEFAULT.has(g) !== toggled.includes(groupSettingId(g));
}

/** Done and archived are closed: no Mark done / Archive, never pulled into Parked by `reassigned`. */
export function isClosed(status: string): boolean {
  return status === 'done' || status === 'archived';
}

/** `reassigned === true` strictly: missing (null) means nobody looked (decisions.md "Reassigned projects"). */
export function isReassigned(p: Pick<MetaProject, 'reassigned' | 'status'>): boolean {
  return p.reassigned === true && !isClosed(p.status);
}

export function groupOf(p: MetaProject): GroupId {
  if (p.status === 'done') return 'done';
  if (p.status === 'archived') return 'archived';
  if (isReassigned(p) || p.status === 'parked') return 'parked';
  if (p.needsYou) return 'needs';
  if (p.status === 'running') return 'running';
  if (p.status === 'waiting') return 'waiting';
  // candidate, planning, ready, and any status META adds later.
  return 'ready';
}

function byRankThenKey(a: MetaProject, b: MetaProject): number {
  const ra = a.rank ?? Number.MAX_SAFE_INTEGER;
  const rb = b.rank ?? Number.MAX_SAFE_INTEGER;
  return ra - rb || a.key.localeCompare(b.key);
}

export type Group = { id: GroupId; title: string; projects: MetaProject[] };

/** Every group in order, empty ones included (the view decides what to show). Reassigned rows lead Parked. */
export function groupProjects(projects: readonly MetaProject[]): Group[] {
  const by = new Map<GroupId, MetaProject[]>(GROUP_IDS.map((g) => [g, []]));
  for (const p of projects) by.get(groupOf(p))!.push(p);
  return GROUP_IDS.map((id) => {
    const list = [...by.get(id)!].sort(
      id === 'parked' ? (a, b) => Number(isReassigned(b)) - Number(isReassigned(a)) || byRankThenKey(a, b) : byRankThenKey,
    );
    return { id, title: GROUP_TITLES[id], projects: list };
  });
}

const DAY = 86_400_000;
export const STALE_DAYS = 14;

/** `since` is a date (`2026-10-31`) or a timestamp. Local midnight for a bare date. */
export function sinceMs(since: string | null): number | null {
  if (!since) return null;
  const t = /^\d{4}-\d{2}-\d{2}$/.test(since) ? new Date(`${since}T00:00:00`).getTime() : Date.parse(since);
  return Number.isFinite(t) ? t : null;
}

export type Age = { days: number; text: string; stale: boolean; title: string } | null;

/** "9 d" from `since`; waiting past 14 days is stale (muted red, tooltip "waiting since <date>"). */
export function ageOf(p: Pick<MetaProject, 'since' | 'status'>, now: number): Age {
  const t = sinceMs(p.since);
  if (t === null) return null;
  const days = Math.max(0, Math.floor((now - t) / DAY));
  const stale = p.status === 'waiting' && days > STALE_DAYS;
  return { days, text: `${days} d`, stale, title: `${p.status} since ${p.since}` };
}

export type ProjectAction =
  | { kind: 'meta'; id: 'start' | 'continue' | 'parked' | 'done' | 'archived'; cmd: MetaCommandKind; label: string; primary: boolean; title: string }
  | { kind: 'focus'; id: 'focus'; winId: string; label: string; primary: boolean; title: string };

/**
 * Actions by status: one main button per open row: **Focus** when the orchestrator's window exists, else
 * **Continue** (planning, running, waiting), else **Start** (candidate, ready, parked); then Done and Archive.
 * A reassigned project's main action is Park. The provider is named in the tooltips only.
 */
export function actionsFor(p: MetaProject, orchWinId: string | null, provider = 'META'): ProjectAction[] {
  if (isClosed(p.status)) return [];
  const out: ProjectAction[] = [];
  const reassigned = isReassigned(p);
  const main = !reassigned;
  if (reassigned && p.status !== 'parked') {
    out.push({ kind: 'meta', id: 'parked', cmd: 'parked', label: 'Park', primary: true, title: `${provider}: /close ${p.key} parked (you press Enter)` });
  }
  if (orchWinId && p.status !== 'candidate') {
    out.push({ kind: 'focus', id: 'focus', winId: orchWinId, label: 'Focus', primary: main, title: "Show the project's orchestrator" });
  } else if (p.status === 'candidate' || p.status === 'ready' || p.status === 'parked') {
    out.push({ kind: 'meta', id: 'start', cmd: 'start', label: 'Start', primary: main, title: `${provider} will write the opening prompt (/start ${p.key})` });
  } else if (p.status === 'planning' || p.status === 'running' || p.status === 'waiting') {
    out.push({ kind: 'meta', id: 'continue', cmd: 'start', label: 'Continue', primary: main, title: `${provider} picks up where it left off (/start ${p.key})` });
  }
  out.push({ kind: 'meta', id: 'done', cmd: 'done', label: 'Done', primary: false, title: `${provider}: /close ${p.key} done` });
  out.push({ kind: 'meta', id: 'archived', cmd: 'archived', label: 'Archive', primary: false, title: `${provider}: /close ${p.key} archived` });
  return out;
}

/** The tooltip on a reassigned chip. */
export function reassignedTitle(p: Pick<MetaProject, 'assignee' | 'status'>): string {
  return `assigned to ${p.assignee ?? 'someone else'} in Jira; META still says ${p.status}`;
}

/* ---- The Jira view ---- */

/**
 * The Jira view's pure logic. `settings.jira.hidden` keeps only keys still in the sprint, so it does not grow
 * forever. Returns null when nothing changes, so the caller does not write the setting needlessly.
 */
export function pruneHidden(hidden: readonly string[], sprintKeys: readonly string[]): string[] | null {
  const inSprint = new Set(sprintKeys);
  const kept = hidden.filter((k) => inSprint.has(k));
  return kept.length === hidden.length ? null : kept;
}

/** Splits the sprint into shown and hidden issues, keeping the sprint's order. */
export function splitHidden<T extends { key: string }>(issues: readonly T[], hidden: readonly string[]): { shown: T[]; hidden: T[] } {
  const h = new Set(hidden);
  return { shown: issues.filter((i) => !h.has(i.key)), hidden: issues.filter((i) => h.has(i.key)) };
}
