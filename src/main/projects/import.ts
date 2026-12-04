import { posix } from 'node:path';
import { KEY_RE } from '../../shared/meta';
import { slugKey, type BuiltinStatus, type ImportCandidate, type ImportSource } from '../../shared/projects';
import { isWithin } from '../fsutil';
import { hfs } from '../host/fs';
import { listRepos } from '../roots';

const { basename, join } = posix;

/**
 * The import without a provider. Candidates from local sources only (no network: the Jira issues come from the page,
 * which already has the sprint). Nothing is added here; the page shows a checklist and sends the ticked ones to
 * `projects:addMany`. Every path is a shell path (Claude Code's folders are where it runs: inside WSL on Windows).
 */

export type ImportInput = {
  home: string;
  roots: readonly string[];
  /** The app's events log folder (see hook/install.ts). */
  eventsDir: string;
  jira: readonly { key: string; title: string }[];
  /** Keys and repos already in the built-in list: never offered again. */
  existingKeys: ReadonlySet<string>;
  existingRepos: ReadonlySet<string>;
  now: number;
};

const DAY = 86_400_000;
export const RECENT_DAYS = 30;
const HEAD_BYTES = 4096;
const TAIL_BYTES = 8 * 1024 * 1024;

const isDir = (p: string) => hfs.isDir(p);
const existsSync = (p: string) => hfs.exists(p);
const realOrNull = (p: string) => hfs.real(p);
const within = (child: string, root: string) => isWithin(child, root, { allowEqual: true });

function dirs(p: string): string[] {
  try {
    return hfs
      .entries(p)
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name);
  } catch {
    return [];
  }
}

/** Reads at most `max` bytes from the start (or the end); '' when it cannot. */
function readPart(file: string, max: number, fromEnd: boolean): string {
  return hfs.readPart(file, max, fromEnd);
}

const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

/** `~/.claude/plans/<KEY>/`: the newest `handoff-*.md` (by mtime), its date and `**Status:**` line. */
export function fromPlans(home: string): ImportCandidate[] {
  const root = join(home, '.claude', 'plans');
  const out: ImportCandidate[] = [];
  for (const name of dirs(root)) {
    if (!KEY_RE.test(name)) continue;
    const dir = join(root, name);
    let best: { file: string; mtime: number } | null = null;
    try {
      for (const f of hfs.list(dir)) {
        if (!/^handoff-.*\.md$/.test(f)) continue;
        const m = hfs.stat(join(dir, f))?.mtimeMs ?? 0;
        if (!best || m > best.mtime) best = { file: join(dir, f), mtime: m };
      }
    } catch {
      continue;
    }
    let status: BuiltinStatus = 'parked';
    let title = name;
    let detail: string | null = null;
    if (best) {
      const head = readPart(best.file, HEAD_BYTES, false);
      const st = /\*\*Status:\*\*\s*([a-z-]+)/i.exec(head)?.[1]?.toLowerCase();
      status = st === 'active' ? 'active' : 'parked';
      const h1 = /^#\s+(.+)$/m.exec(head)?.[1]?.trim();
      if (h1) title = h1.replace(/^Continuation:\s*/i, '').slice(0, 200);
      const date = /(\d{4}-\d{2}-\d{2})/.exec(basename(best.file))?.[1] ?? ymd(best.mtime);
      detail = `handoff ${date}${st ? ` (${st})` : ''}`;
    }
    out.push({ key: name, title, status, sources: ['plans'], detail, repos: [], docsDir: null, jiraKey: /^NOJIRA-/.test(name) ? null : name });
  }
  return out;
}

/** An orchestrator repo: directly under a root, with `CLAUDE.md` and a `work/` holding `*\/prompt.md`. */
export function fromOrchestrators(roots: readonly string[]): ImportCandidate[] {
  const out: ImportCandidate[] = [];
  for (const root of roots) {
    for (const name of dirs(root)) {
      const repo = join(root, name);
      const work = join(repo, 'work');
      if (!existsSync(join(repo, 'CLAUDE.md')) || !isDir(work)) continue;
      const jobs = dirs(work).filter((j) => existsSync(join(work, j, 'prompt.md')));
      if (jobs.length === 0) continue;
      const key = slugKey(name);
      if (!key) continue;
      out.push({ key, title: name, status: 'active', sources: ['orchestrator'], detail: `${jobs.length} job prompt(s)`, repos: [repo], docsDir: repo, jiraKey: null });
    }
  }
  return out;
}

/** The cwd of each session event in the last 30 days, newest time per cwd (the app's events log). */
function cwdsFromEvents(eventsDir: string, now: number): Map<string, number> {
  const seen = new Map<string, number>();
  const since = now - RECENT_DAYS * DAY;
  const months = new Set([ymd(now).slice(0, 7), ymd(since).slice(0, 7)]);
  for (const m of months) {
    const file = join(eventsDir, `events-${m}.jsonl`);
    if (!existsSync(file)) continue;
    for (const line of readPart(file, TAIL_BYTES, true).split('\n')) {
      if (!line.startsWith('{')) continue;
      try {
        const rec = JSON.parse(line) as { ts?: unknown; cwd?: unknown };
        if (typeof rec.cwd !== 'string' || typeof rec.ts !== 'string') continue;
        const t = Date.parse(rec.ts);
        if (!Number.isFinite(t) || t < since) continue;
        if ((seen.get(rec.cwd) ?? 0) < t) seen.set(rec.cwd, t);
      } catch {
        // a torn line
      }
    }
  }
  return seen;
}

/** Claude Code's transcript folder name for a path: every character but letters and digits becomes `-`. */
export function transcriptDirName(path: string): string {
  return path.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Repos (one level under a root) with a Claude session in the last 30 days: the events log, else transcript folder names. */
export function fromSessions(home: string, roots: readonly string[], eventsDir: string, now: number): ImportCandidate[] {
  const repos = listRepos(roots).flatMap((g) => g.repos.map((r) => r.path));
  const last = new Map<string, number>();
  const events = cwdsFromEvents(eventsDir, now);
  if (events.size > 0) {
    for (const [cwd, t] of events) {
      const rc = realOrNull(cwd) ?? cwd;
      const repo = repos.find((r) => within(rc, realOrNull(r) ?? r));
      if (repo && (last.get(repo) ?? 0) < t) last.set(repo, t);
    }
  } else {
    // Only the folder names and their times are read, never a transcript.
    const tdir = join(home, '.claude', 'projects');
    const names = new Set(dirs(tdir));
    for (const repo of repos) {
      const n = transcriptDirName(repo);
      if (!names.has(n)) continue;
      const t = hfs.stat(join(tdir, n))?.mtimeMs;
      if (t !== undefined && t >= now - RECENT_DAYS * DAY) last.set(repo, t);
    }
  }
  const out: ImportCandidate[] = [];
  for (const [repo, t] of last) {
    const key = slugKey(basename(repo));
    if (!key) continue;
    out.push({ key, title: basename(repo), status: 'active', sources: ['sessions'], detail: `last session ${ymd(t)}`, repos: [repo], docsDir: null, jiraKey: null });
  }
  return out;
}

export function fromJira(issues: readonly { key: string; title: string }[]): ImportCandidate[] {
  return issues.map((i) => ({ key: i.key, title: i.title || i.key, status: 'active', sources: ['jira'], detail: null, repos: [], docsDir: null, jiraKey: i.key }));
}

const ORDER: Record<ImportSource, number> = { plans: 0, orchestrator: 1, sessions: 2, jira: 3 };

/** Every source, merged by key (sources and repos unioned; the first source's title and status kept), minus what exists. */
export function importCandidates(input: ImportInput): ImportCandidate[] {
  const all = [
    ...fromPlans(input.home),
    ...fromOrchestrators(input.roots),
    ...fromSessions(input.home, input.roots, input.eventsDir, input.now),
    ...fromJira(input.jira),
  ];
  const byKey = new Map<string, ImportCandidate>();
  for (const c of all) {
    if (input.existingKeys.has(c.key)) continue;
    const repos = c.repos.filter((r) => !input.existingRepos.has(r));
    if (c.repos.length > 0 && repos.length === 0 && c.sources[0] === 'sessions') continue;
    const prev = byKey.get(c.key);
    if (!prev) {
      byKey.set(c.key, { ...c, repos });
      continue;
    }
    prev.sources = [...new Set([...prev.sources, ...c.sources])];
    prev.repos = [...new Set([...prev.repos, ...repos])];
    prev.docsDir ??= c.docsDir;
    prev.jiraKey ??= c.jiraKey;
    prev.detail ??= c.detail;
  }
  // A repo already offered by an orchestrator or a plan is not offered again as a bare session.
  const offered = new Set<string>();
  const out: ImportCandidate[] = [];
  for (const c of [...byKey.values()].sort((a, b) => ORDER[a.sources[0]!] - ORDER[b.sources[0]!] || a.key.localeCompare(b.key))) {
    if (c.sources.length === 1 && c.sources[0] === 'sessions' && c.repos.every((r) => offered.has(r))) continue;
    c.repos.forEach((r) => offered.add(r));
    out.push(c);
  }
  return out;
}
