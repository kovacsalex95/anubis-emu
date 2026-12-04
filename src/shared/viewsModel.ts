import type { Project } from './projectModel';

/**
 * The Projects view's small pure helpers (age and stale, the reassigned tooltip) and the Jira view's. The groups and
 * actions are in projectModel.ts. Unit-tested in tests/unit/views-model.test.ts.
 */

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
export function ageOf(p: Pick<Project, 'since' | 'status'>, now: number): Age {
  const t = sinceMs(p.since);
  if (t === null) return null;
  const days = Math.max(0, Math.floor((now - t) / DAY));
  const stale = p.status === 'waiting' && days > STALE_DAYS;
  return { days, text: `${days} d`, stale, title: `${p.status} since ${p.since}` };
}

/** The tooltip on a reassigned chip. */
export function reassignedTitle(p: Pick<Project, 'assignee' | 'status'>): string {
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
