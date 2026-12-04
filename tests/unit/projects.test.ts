import { mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ProjectsStore } from '../../src/main/projects/store';
import { fromOrchestrators, fromPlans, fromSessions, importCandidates, transcriptDirName } from '../../src/main/projects/import';
import { normalizeKey, startPrefill, type BuiltinProject } from '../../src/shared/projects';
import { BUILTIN_CAN, fromBuiltin, fromSnapshot, groupProjects, nextItems, projectActions, projectContext } from '../../src/shared/projectModel';
import type { MetaProject } from '../../src/shared/meta';
import { runningRows } from '../../src/shared/toolbarModel';
import { buildTree } from '../../src/shared/sessionsTree';
import type { Tab, Win } from '../../src/shared/state';
import type { WinStatus } from '../../src/shared/status';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));

function repo(root: string, name: string): string {
  const r = join(root, name);
  mkdirSync(join(r, '.git'), { recursive: true });
  return r;
}

describe('built-in project keys', () => {
  it('keeps Jira keys, upper-cases a lower-case one, turns slugs into NOJIRA-<slug>', () => {
    expect(normalizeKey('ABC-123')).toBe('ABC-123');
    expect(normalizeKey('abc-12')).toBe('ABC-12');
    expect(normalizeKey('NOJIRA-main-v2')).toBe('NOJIRA-main-v2');
    expect(normalizeKey('my-thing')).toBe('NOJIRA-my-thing');
    expect(normalizeKey('My Thing! v2')).toBe('NOJIRA-my-thing-v2');
    expect(normalizeKey('  ')).toBeNull();
    expect(normalizeKey('!!!')).toBeNull();
  });
});

describe('the project store', () => {
  const setup = () => {
    const dir = tmp('anubis-proj-');
    const root = join(dir, 'dev');
    mkdirSync(root);
    const a = repo(root, 'app');
    const b = repo(root, 'api');
    const outside = join(dir, 'elsewhere');
    mkdirSync(outside);
    const home = join(dir, 'home');
    mkdirSync(join(home, 'notes'), { recursive: true });
    const file = join(dir, 'userData', 'projects.json');
    const store = new ProjectsStore(file, () => [root], () => home);
    return { dir, root, a, b, outside, home, file, store };
  };

  it('adds, writes the file atomically with version 1, and reads it back', () => {
    const { a, file, store, root, home } = setup();
    const res = store.save({ key: 'ABC-1', title: 'One', repos: [a] }, null);
    expect(res.ok).toBe(true);
    const disk = JSON.parse(readFileSync(file, 'utf8'));
    expect(disk.version).toBe(1);
    expect(disk.projects[0]).toMatchObject({ key: 'ABC-1', title: 'One', repos: [a], status: 'active', jiraKey: 'ABC-1' });
    expect(readdirSync(join(file, '..')).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(new ProjectsStore(file, () => [root], () => home).all().map((p) => p.key)).toEqual(['ABC-1']);
  });

  it('refuses a repo outside every work folder, a missing folder, and a taken key', () => {
    const { a, outside, store } = setup();
    expect(store.save({ key: 'X-1', title: 'x', repos: [outside] }, null)).toEqual({ ok: false, error: `Not under a work folder: ${outside}` });
    expect(store.save({ key: 'X-1', title: 'x', repos: ['/nope/nothing'] }, null)).toMatchObject({ ok: false });
    expect(store.save({ key: 'X-1', title: 'x', repos: [a] }, null).ok).toBe(true);
    expect(store.save({ key: 'x-1', title: 'again', repos: [] }, null)).toEqual({ ok: false, error: 'X-1 is already a project.' });
    expect(store.save({ key: '!!!', title: 'bad', repos: [] }, null)).toMatchObject({ ok: false });
  });

  it('accepts a docs folder under a work folder or home, refuses one elsewhere', () => {
    const { a, home, outside, store } = setup();
    expect(store.save({ key: 'D-1', title: 'd', repos: [], docsDir: a }, null).ok).toBe(true);
    expect(store.save({ key: 'D-2', title: 'd', repos: [], docsDir: join(home, 'notes') }, null).ok).toBe(true);
    expect(store.save({ key: 'D-3', title: 'd', repos: [], docsDir: outside }, null)).toMatchObject({ ok: false });
    expect(store.save({ key: 'D-4', title: 'd', repos: [], docsDir: 'relative' }, null)).toMatchObject({ ok: false });
  });

  it('edits (key change included), keeps createdAt, sets the status, deletes', () => {
    const { a, b, store } = setup();
    store.save({ key: 'my thing', title: 'Thing', repos: [a] }, null);
    const created = store.all()[0]!.createdAt;
    const res = store.save({ key: 'ABC-9', title: 'Thing 2', repos: [b, a] }, 'NOJIRA-my-thing');
    expect(res.ok && res.projects[0]).toMatchObject({ key: 'ABC-9', title: 'Thing 2', repos: [b, a], createdAt: created });
    expect(store.setStatus('ABC-9', 'parked')).toMatchObject({ ok: true, projects: [{ status: 'parked' }] });
    expect(store.setStatus('NOPE-1', 'done')).toMatchObject({ ok: false });
    expect(store.remove('ABC-9')).toEqual({ ok: true, projects: [] });
  });

  it('keeps a broken file aside and starts empty', () => {
    const { file, root, home } = setup();
    mkdirSync(join(file, '..'), { recursive: true });
    writeFileSync(file, '{"version":1,"projects":[{"key":"bad key"}]}');
    const store = new ProjectsStore(file, () => [root], () => home);
    expect(store.all()).toEqual([]);
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(file, '..')).some((f) => f.startsWith('projects.json.broken-'))).toBe(true);
  });

  it('addMany skips keys already present and reports bad ones', () => {
    const { a, store } = setup();
    store.save({ key: 'A-1', title: 'a', repos: [] }, null);
    const res = store.addMany([
      { key: 'A-1', title: 'dup', repos: [] },
      { key: 'B-2', title: 'b', repos: [a], status: 'parked' },
      { key: 'C-3', title: 'c', repos: ['/nope'] },
    ]);
    expect(res.ok && res.projects.map((p) => `${p.key}:${p.status}`)).toEqual(['A-1:active', 'B-2:parked']);
    expect(res.skipped).toHaveLength(2);
  });

  it('notifies listeners on change', () => {
    const { store } = setup();
    const fn = vi.fn();
    store.onChange(fn);
    store.save({ key: 'A-1', title: 'a', repos: [] }, null);
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

/* ---- Action rules ---- */

const P = (key: string, status: BuiltinProject['status'] = 'active', extra: Partial<BuiltinProject> = {}): BuiltinProject => ({
  key,
  title: key,
  repos: ['/dev/app'],
  status,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...extra,
});

let n = 0;
function W(name: string | null, extra: Partial<Win> = {}): Win {
  n += 1;
  return {
    id: `w${n}`,
    tabId: 't1',
    title: name ?? 'shell',
    kind: name ? 'claude' : 'shell',
    cwd: '/dev/app',
    ...(name
      ? {
          claude: {
            sessionId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
            name,
            lastLaunch: { cwd: '/dev/app', name },
            startedAt: `2026-12-0${Math.min(9, n)}T10:00:00Z`,
            seen: true,
            talked: true,
          },
        }
      : {}),
    ...extra,
  } as Win;
}

const statusMap = (m: Record<string, WinStatus>) => (id: string) => m[id];

describe('built-in actions', () => {
  const acts = (b: BuiltinProject, wins: Win[], st: Record<string, WinStatus>, resumable = false) => {
    const p = fromBuiltin(b);
    return projectActions(p, projectContext(p, wins, statusMap(st), () => resumable), BUILTIN_CAN);
  };
  const labels = (b: BuiltinProject, wins: Win[], st: Record<string, WinStatus>, resumable = false) => acts(b, wins, st, resumable).map((a) => `${a.label}${a.primary ? '*' : ''}`);

  it('Start when nothing runs; Continue on a live window; Focus on the orchestrator', () => {
    expect(labels(P('A-1'), [], {})).toEqual(['Start*', 'Done', 'Park', 'Archive', 'Edit', 'Delete']);
    const w = W('A-1 · main');
    expect(labels(P('A-1'), [w], { [w.id]: 'idle' })).toEqual(['Continue*', 'Done', 'Park', 'Archive', 'Edit', 'Delete']);
    const o = W('A-1 · orch');
    expect(labels(P('A-1'), [w, o], { [w.id]: 'idle', [o.id]: 'busy' })[0]).toBe('Focus*');
  });

  it('Continue resumes the newest ended session when it can be resumed', () => {
    const w = W('A-1 · main');
    expect(acts(P('A-1'), [w], { [w.id]: 'exited' }, true)[0]).toMatchObject({ id: 'continue', resume: true, winId: w.id });
    expect(labels(P('A-1'), [w], { [w.id]: 'exited' }, false)[0]).toBe('Start*');
  });

  it('a window of another project, or a shell, does not count', () => {
    const other = W('A-10 · main');
    const sh = W(null, { projectKey: undefined });
    expect(labels(P('A-1'), [other, sh], { [other.id]: 'busy', [sh.id]: 'shell' })[0]).toBe('Start*');
  });

  it('parked: Start and Reopen; done: Reopen and Archive; archived: Reopen only', () => {
    expect(labels(P('A-1', 'parked'), [], {})).toEqual(['Start*', 'Done', 'Archive', 'Reopen', 'Edit', 'Delete']);
    expect(labels(P('A-1', 'done'), [], {})).toEqual(['Reopen', 'Archive', 'Edit', 'Delete']);
    expect(labels(P('A-1', 'archived'), [], {})).toEqual(['Reopen', 'Edit', 'Delete']);
  });

  it("Start's prefill: the first repo, · orch with a docs folder, else · main; a label names a further orchestrator", () => {
    expect(startPrefill(P('A-1'))).toEqual({ cwd: '/dev/app', name: 'A-1 · main', key: 'A-1' });
    expect(startPrefill(P('A-1', 'active', { docsDir: '/dev/docs', repos: [] }))).toEqual({ cwd: null, name: 'A-1 · orch', key: 'A-1' });
    expect(startPrefill(P('A-1'), 'api')).toEqual({ cwd: '/dev/app', name: 'A-1 · orch api', key: 'A-1' });
  });

  it('groups: needs you first, then active, parked, done, archived; newest first inside one', () => {
    const w = W('B-2 · main');
    const ctxOf = (p: ReturnType<typeof fromBuiltin>) => projectContext(p, [w], statusMap({ [w.id]: 'needs-you' }), () => false).needsYou;
    const list = [P('A-1'), P('B-2'), P('C-3', 'parked'), P('D-4', 'done'), P('E-5', 'active', { createdAt: '2026-12-02T00:00:00Z' })].map((b) => fromBuiltin(b));
    const g = groupProjects(list, ctxOf).filter((x) => ['needs', 'active', 'parked', 'done', 'archived'].includes(x.id));
    expect(g.map((x) => `${x.id}:${x.projects.map((p) => p.key).join(',')}`)).toEqual(['needs:B-2', 'active:E-5,A-1', 'parked:C-3', 'done:D-4', 'archived:']);
    expect(groupProjects(list, ctxOf).filter((x) => !['needs', 'active', 'parked', 'done', 'archived'].includes(x.id)).every((x) => x.projects.length === 0)).toBe(true);
  });
});

describe("Next's ordering", () => {
  it('without a provider: needs-you sessions, then active projects (running, resumable, new), then sprint issues not in projects', () => {
    const needs = W('Z-9 · w 1');
    const live = W('B-2 · main');
    const ended = W('C-3 · main');
    const items = nextItems({
      windows: [needs, live, ended],
      statusOf: statusMap({ [needs.id]: 'needs-you', [live.id]: 'idle', [ended.id]: 'exited' }),
      canResume: (w) => w.id === ended.id,
      projects: [
        P('A-1', 'active', { createdAt: '2026-12-03T00:00:00Z' }),
        P('B-2', 'active', { createdAt: '2026-11-01T00:00:00Z' }),
        P('C-3', 'active', { createdAt: '2026-11-02T00:00:00Z' }),
        P('D-4', 'parked'),
        P('E-5', 'active', { jiraKey: 'J-7' }),
      ].map((b) => fromBuiltin(b)),
      jira: [
        { key: 'J-7', title: 'already E-5' },
        { key: 'J-8', title: 'new one' },
        { key: 'A-1', title: 'already A-1' },
      ],
    });
    expect(items.map((i) => `${i.act.kind}:${i.key ?? i.title}`)).toEqual([
      'focus:Z-9 · w 1',
      'focus:B-2',
      'resume:C-3',
      'start:A-1',
      'start:E-5',
      'add-jira:J-8',
    ]);
  });

  it('a project whose only live session needs you is not listed twice', () => {
    const w = W('A-1 · main');
    const items = nextItems({ windows: [w], statusOf: statusMap({ [w.id]: 'needs-you' }), canResume: () => false, projects: [fromBuiltin(P('A-1'))], jira: [] });
    expect(items).toHaveLength(1);
    expect(items[0]!.act).toEqual({ kind: 'focus', winId: w.id });
  });

  it("with META: needs you, then continue, then can start, by rank; focus when the orchestrator's window exists", () => {
    const mp = (key: string, status: string, rank: number, needsYou: string | null = null) =>
      fromSnapshot({ key, title: key, status, rank, needsYou, orchestratorSessions: [`${key} · orch`] } as unknown as MetaProject, 'meta');
    const f6 = W('F-6 · orch');
    const items = nextItems({
      projects: [mp('A-1', 'ready', 2), mp('B-2', 'running', 3), mp('C-3', 'waiting', 1, 'answer the question'), mp('D-4', 'candidate', 0), mp('E-5', 'parked', 1), mp('F-6', 'running', 1)],
      windows: [f6],
      statusOf: statusMap({ [f6.id]: 'exited' }),
      canResume: () => false,
      jira: [{ key: 'J-1', title: 'not offered with a provider' }],
    });
    expect(items.map((i) => `${i.key}:${i.act.kind}`)).toEqual(['C-3:start', 'F-6:focus', 'B-2:start', 'A-1:start', 'D-4:start']);
    expect(items[0]!.reason).toBe('needs you: answer the question');
  });
});

describe('the import sources without a provider', () => {
  const setup = () => {
    const dir = tmp('anubis-imp-');
    const home = join(dir, 'home');
    const root = join(dir, 'dev');
    mkdirSync(root, { recursive: true });
    const events = join(home, '.local/state/anubis-emu/events');
    mkdirSync(events, { recursive: true });
    return { dir, home, root, events };
  };
  const now = new Date('2026-12-03T12:00:00Z').getTime();

  it("plans: KEY folders only, the newest handoff's date, title and Status", () => {
    const { home } = setup();
    const plans = join(home, '.claude/plans');
    mkdirSync(join(plans, 'ABC-123'), { recursive: true });
    mkdirSync(join(plans, 'NOJIRA-side'), { recursive: true });
    mkdirSync(join(plans, 'no-jira/main-v2'), { recursive: true });
    writeFileSync(join(plans, 'ABC-123/handoff-2026-11-20-old.md'), '# Continuation: old\n**Status:** active\n');
    writeFileSync(join(plans, 'ABC-123/handoff-2026-12-01-new.md'), '# Continuation: billing rewrite\n**Status:** active → consumed\n');
    utimesSync(join(plans, 'ABC-123/handoff-2026-11-20-old.md'), new Date('2026-11-20'), new Date('2026-11-20'));
    writeFileSync(join(plans, 'NOJIRA-side/handoff-2026-12-02.md'), '# Side thing\n**Status:** active\n');
    const c = fromPlans(home);
    expect(c.map((x) => [x.key, x.title, x.status, x.detail, x.jiraKey])).toEqual([
      ['ABC-123', 'billing rewrite', 'active', 'handoff 2026-12-01 (active)', 'ABC-123'],
      ['NOJIRA-side', 'Side thing', 'active', 'handoff 2026-12-02 (active)', null],
    ]);
  });

  it('orchestrator repos: CLAUDE.md plus work/*/prompt.md, directly under a root', () => {
    const { root } = setup();
    const orch = repo(root, 'billing-orchestrator');
    writeFileSync(join(orch, 'CLAUDE.md'), '#');
    mkdirSync(join(orch, 'work/2026-12-01-A'), { recursive: true });
    writeFileSync(join(orch, 'work/2026-12-01-A/prompt.md'), 'x');
    const noWork = repo(root, 'plain');
    writeFileSync(join(noWork, 'CLAUDE.md'), '#');
    expect(fromOrchestrators([root])).toEqual([
      { key: 'NOJIRA-billing-orchestrator', title: 'billing-orchestrator', status: 'active', sources: ['orchestrator'], detail: '1 job prompt(s)', repos: [orch], docsDir: orch, jiraKey: null },
    ]);
  });

  it('recent sessions: from the events log (30 days), mapped to the repo under a root', () => {
    const { home, root, events } = setup();
    const app = repo(root, 'app');
    const old = repo(root, 'old');
    const lines = [
      { ts: '2026-12-02T10:00:00+01:00', event: 'Stop', cwd: join(app, 'src') },
      { ts: '2026-10-01T10:00:00+01:00', event: 'Stop', cwd: old },
      { ts: '2026-12-01T10:00:00+01:00', event: 'Stop', cwd: '/somewhere/else' },
    ];
    writeFileSync(join(events, 'events-2026-12.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n{torn`);
    writeFileSync(join(events, 'events-2026-10.jsonl'), `${JSON.stringify(lines[1])}\n`);
    const c = fromSessions(home, [root], events, now);
    expect(c.map((x) => [x.key, x.repos, x.detail])).toEqual([['NOJIRA-app', [app], 'last session 2026-12-02']]);
  });

  it('recent sessions: the transcript folder names when the log is empty', () => {
    const { home, root, events } = setup();
    const app = repo(root, 'my.app');
    const old = repo(root, 'old');
    const t = join(home, '.claude/projects');
    mkdirSync(join(t, transcriptDirName(app)), { recursive: true });
    mkdirSync(join(t, transcriptDirName(old)), { recursive: true });
    utimesSync(join(t, transcriptDirName(app)), new Date(now - 86_400_000), new Date(now - 86_400_000));
    utimesSync(join(t, transcriptDirName(old)), new Date('2026-09-01'), new Date('2026-09-01'));
    expect(transcriptDirName('/home/a/dev/my.app')).toBe('-home-a-dev-my-app');
    expect(fromSessions(home, [root], events, now).map((x) => x.key)).toEqual(['NOJIRA-my-app']);
  });

  it('merges by key, drops what exists, and does not offer a repo twice', () => {
    const { home, root, events } = setup();
    const orch = repo(root, 'tools-orchestrator');
    writeFileSync(join(orch, 'CLAUDE.md'), '#');
    mkdirSync(join(orch, 'work/a'), { recursive: true });
    writeFileSync(join(orch, 'work/a/prompt.md'), 'x');
    const app = repo(root, 'app');
    const known = repo(root, 'known');
    writeFileSync(
      join(events, 'events-2026-12.jsonl'),
      [orch, app, known].map((cwd) => JSON.stringify({ ts: '2026-12-02T10:00:00Z', event: 'Stop', cwd })).join('\n'),
    );
    const c = importCandidates({
      home,
      roots: [root],
      eventsDir: events,
      jira: [
        { key: 'ABC-1', title: 'Sprint item' },
        { key: 'ABC-2', title: 'Known' },
      ],
      existingKeys: new Set(['ABC-2']),
      existingRepos: new Set([known]),
      now,
    });
    expect(c.map((x) => `${x.key}:${x.sources.join('+')}`)).toEqual(['NOJIRA-tools-orchestrator:orchestrator+sessions', 'NOJIRA-app:sessions', 'ABC-1:jira']);
  });
});

describe('Running sessions', () => {
  it('lists live Claude sessions only, as tab › orchestrator › workers, and filters', () => {
    const tabs: Tab[] = [
      { id: 't1', title: 'ABC-1', color: 'blue', projectKey: 'ABC-1' } as Tab,
      { id: 't2', title: 'Other', color: 'green' } as Tab,
    ];
    const orch = W('ABC-1 · orch', { tabId: 't1' });
    const w1 = W('ABC-1 · w 1', { tabId: 't1', parentWinId: orch.id });
    const w2 = W('ABC-1 · w 2', { tabId: 't1', parentWinId: orch.id });
    const sh = W(null, { tabId: 't1' });
    const gone = W('Other · main', { tabId: 't2' });
    const st = statusMap({ [orch.id]: 'busy', [w1.id]: 'needs-you', [w2.id]: 'exited', [sh.id]: 'shell', [gone.id]: 'exited' });
    const tree = buildTree({ tabs, windows: [orch, w1, w2, sh, gone], closed: new Set([w2.id, gone.id]), jobs: [] });
    const rows = runningRows(tree, st);
    expect(rows.map((r) => (r.kind === 'tab' ? `# ${r.title}` : `${'  '.repeat(r.depth)}${r.name}`))).toEqual(['# ABC-1', '  ABC-1 · orch', '    ABC-1 · w 1']);
    expect(runningRows(tree, st, 'w 1').map((r) => (r.kind === 'tab' ? `# ${r.title}` : `${r.depth}:${r.name}`))).toEqual(['# ABC-1', '1:ABC-1 · w 1']);
    expect(runningRows(tree, st, 'nothing')).toEqual([]);
    // Every workspace's sessions are listed; each tab row names its workspace, and the filter matches it.
    const ws = (tabId: string) => (tabId === 't1' ? 'Example project' : 'Main');
    expect(runningRows(tree, st, '', ws)[0]).toMatchObject({ kind: 'tab', title: 'ABC-1', workspace: 'Example project' });
    expect(runningRows(tree, st, 'example', ws).filter((r) => r.kind === 'win')).toHaveLength(2);
    expect(runningRows(tree, st, 'main', ws)).toEqual([]);
  });
});
