import { describe, expect, it, vi } from 'vitest';
import { toProviderView } from '../../src/main/providers/host';
import { orchestratorList, type MetaProject } from '../../src/shared/meta';
import {
  BUILTIN_CAN,
  META_CAN,
  fromBuiltin,
  fromSnapshot,
  orchestratorMenu,
  orchestratorNamesIn,
  orchestratorsOf,
  projectActions,
  projectContext,
  providerCan,
  rawSessionName,
} from '../../src/shared/projectModel';
import type { BuiltinProject } from '../../src/shared/projects';
import type { Win } from '../../src/shared/state';
import type { WinStatus } from '../../src/shared/status';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

let n = 0;
function W(name: string | null, extra: Partial<Win> = {}): Win {
  n += 1;
  return {
    id: `w${n}`,
    tabId: 't1',
    title: name ?? 'shell',
    kind: name ? 'claude' : 'shell',
    cwd: '/dev/app',
    ...(name ? { claude: { sessionId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, name, lastLaunch: { cwd: '/dev/app', name }, startedAt: `2026-12-0${Math.min(9, n)}T10:00:00Z` } } : {}),
    ...extra,
  } as Win;
}
const statusMap = (m: Record<string, WinStatus>) => (id: string) => m[id];

const meta = (extra: Partial<MetaProject> = {}): MetaProject => ({
  key: 'ABC-1',
  title: 'Example project',
  status: 'running',
  since: '2026-12-01',
  nextStep: 'review',
  needsYou: null,
  rank: 2,
  waitingOn: [],
  inboxNew: 1,
  sessions: [{ name: 'ABC-1 · w 1', status: 'busy', needsYou: false }],
  docs: '/home/you/dev/abc-docs',
  orchestratorSessions: ['ABC-1 · orch'],
  assignee: 'Alice',
  reassigned: false,
  ...extra,
});
const builtin = (extra: Partial<BuiltinProject> = {}): BuiltinProject => ({
  key: 'NOJIRA-side-tool',
  title: 'Side tool',
  repos: ['/home/you/dev/side-tool'],
  status: 'active',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...extra,
});

describe('the orchestrator list', () => {
  it('sorts by label, the unlabelled first; drops repeats; keeps a source name that is not `orch` as the first', () => {
    expect(orchestratorsOf('ABC-1', ['ABC-1 · orch api', 'ABC-1 · orch', 'ABC-1 · orch 2', 'ABC-1 · orch api'])).toEqual([
      { label: null, sessionName: 'ABC-1 · orch' },
      { label: '2', sessionName: 'ABC-1 · orch 2' },
      { label: 'api', sessionName: 'ABC-1 · orch api' },
    ]);
    // META records the planning session as the project's orchestrator until one runs.
    expect(orchestratorsOf('ABC-1', ['ABC-1 · plan', 'ABC-1 · orch x'])).toEqual([
      { label: null, sessionName: 'ABC-1 · plan' },
      { label: 'x', sessionName: 'ABC-1 · orch x' },
    ]);
    // Another key's orchestrator name is not given that key's label.
    expect(orchestratorsOf('ABC-1', ['XYZ-9 · orch api'])).toEqual([{ label: null, sessionName: 'XYZ-9 · orch api' }]);
    expect(orchestratorsOf('ABC-1', [])).toEqual([]);
  });

  it('reads the single field as a one-item list; the list wins', () => {
    expect(orchestratorList(undefined, 'ABC-1 · orch')).toEqual(['ABC-1 · orch']);
    expect(orchestratorList(['ABC-1 · orch', 'ABC-1 · orch api'], 'ABC-1 · orch')).toEqual(['ABC-1 · orch', 'ABC-1 · orch api']);
    expect(orchestratorList([], 'ABC-1 · orch')).toEqual(['ABC-1 · orch']);
    expect(orchestratorList(null, null)).toEqual([]);
    expect(orchestratorList(['ABC-1 · orch', ' ', 'ABC-1 · orch'], null)).toEqual(['ABC-1 · orch']);
  });

  it('finds the orchestrators open among the windows', () => {
    const wins = [W('ABC-1 · orch'), W('ABC-1 · orch api'), W('ABC-1 · w 1'), W('ABC-2 · orch'), W(null)];
    expect(orchestratorNamesIn('ABC-1', wins)).toEqual(['ABC-1 · orch', 'ABC-1 · orch api']);
  });
});

describe('the adapters', () => {
  it('a snapshot project keeps every field the view uses; open labelled orchestrators are added', () => {
    const p = fromSnapshot(meta({ repos: ['/home/you/dev/api'] }), 'provider', ['ABC-1 · orch web']);
    expect(p).toMatchObject({
      source: 'provider',
      key: 'ABC-1',
      title: 'Example project',
      status: 'running',
      epic: 'ABC-1',
      repos: ['/home/you/dev/api'],
      docs: '/home/you/dev/abc-docs',
      orchestrators: [
        { label: null, sessionName: 'ABC-1 · orch' },
        { label: 'web', sessionName: 'ABC-1 · orch web' },
      ],
      sessions: [{ name: 'ABC-1 · w 1', status: 'busy', needsYou: false }],
      rank: 2,
      nextStep: 'review',
      inboxNew: 1,
      assignee: 'Alice',
      reassigned: false,
      canStart: null,
      createdAt: null,
    });
    expect(fromSnapshot(meta({ key: 'NOJIRA-x' }), 'meta').epic).toBeNull();
    expect(fromSnapshot(meta(), 'meta').repos).toEqual([]);
  });

  it('a built-in project: `<KEY> · orch` first, its Jira key as the epic, since its creation day', () => {
    const p = fromBuiltin(builtin({ jiraKey: 'ABC-7', docsDir: '/home/you/dev/docs', color: 'green' }), ['NOJIRA-side-tool · orch 2']);
    expect(p).toMatchObject({
      source: 'builtin',
      key: 'NOJIRA-side-tool',
      status: 'active',
      epic: 'ABC-7',
      repos: ['/home/you/dev/side-tool'],
      docs: '/home/you/dev/docs',
      orchestrators: [
        { label: null, sessionName: 'NOJIRA-side-tool · orch' },
        { label: '2', sessionName: 'NOJIRA-side-tool · orch 2' },
      ],
      since: '2026-12-01',
      color: 'green',
      createdAt: '2026-12-01T10:00:00.000Z',
    });
    expect(fromBuiltin(builtin()).epic).toBeNull();
    expect(fromBuiltin(builtin({ key: 'ABC-3' })).epic).toBe('ABC-3');
  });

  it('a provider and a built-in project of the same state get the same main button', () => {
    const o = W('ABC-1 · orch');
    const st = statusMap({ [o.id]: 'busy' });
    const prov = fromSnapshot(meta(), 'provider');
    const own = fromBuiltin(builtin({ key: 'ABC-1' }));
    const main = (p: typeof prov, can: typeof META_CAN) => projectActions(p, projectContext(p, [o], st, () => false), can).find((a) => a.primary);
    expect(main(prov, providerCan(['start', 'continue']))).toMatchObject({ id: 'focus', winId: o.id });
    expect(main(own, BUILTIN_CAN)).toMatchObject({ id: 'focus', winId: o.id });
  });
});

describe('several orchestrators', () => {
  it('Focus and Continue target the first orchestrator, whichever is newer', () => {
    const p = fromSnapshot(meta({ orchestratorSessions: ['ABC-1 · orch', 'ABC-1 · orch api'] }), 'meta');
    const first = W('ABC-1 · orch');
    const api = W('ABC-1 · orch api');
    const ctx = projectContext(p, [first, api], statusMap({ [first.id]: 'idle', [api.id]: 'busy' }), () => false);
    expect(ctx.orch?.id).toBe(first.id);
    expect(projectActions(p, ctx, META_CAN)[0]).toMatchObject({ id: 'focus', winId: first.id });
    // Only the api one runs: the first is not open, so the source picks up (Continue types /start).
    const ctx2 = projectContext(p, [api], statusMap({ [api.id]: 'busy' }), () => false);
    expect(ctx2.orch).toBeNull();
    expect(projectActions(p, ctx2, META_CAN)[0]).toMatchObject({ id: 'continue' });
    expect(projectActions(p, ctx2, META_CAN)[0]!.winId).toBeUndefined();
  });

  it('a snapshot project resumes its ended first orchestrator directly; one that cannot be resumed is shown', () => {
    const p = fromSnapshot(meta(), 'meta');
    const o = W('ABC-1 · orch');
    const ended = projectContext(p, [o], statusMap({ [o.id]: 'exited' }), () => true);
    expect(projectActions(p, ended, META_CAN)[0]).toMatchObject({ id: 'continue', winId: o.id, resume: true, primary: true });
    const stale = projectContext(p, [o], statusMap({ [o.id]: 'exited' }), () => false);
    expect(projectActions(p, stale, META_CAN)[0]).toMatchObject({ id: 'focus', winId: o.id });
  });

  it('the menu lists every orchestrator: focus a live one, resume an ended one, start one not open', () => {
    const p = fromSnapshot(meta({ orchestratorSessions: ['ABC-1 · orch', 'ABC-1 · orch api', 'ABC-1 · orch web'] }), 'meta');
    const first = W('ABC-1 · orch');
    const api = W('ABC-1 · orch api');
    const ctx = projectContext(p, [first, api], statusMap({ [first.id]: 'busy', [api.id]: 'exited' }), (w) => w.id === api.id);
    expect(orchestratorMenu(ctx)).toEqual([
      { sessionName: 'ABC-1 · orch', label: 'orch', act: 'focus', winId: first.id },
      { sessionName: 'ABC-1 · orch api', label: 'orch api', act: 'resume', winId: api.id },
      { sessionName: 'ABC-1 · orch web', label: 'orch web', act: 'start', winId: null },
    ]);
  });

  it('a raw session is `<KEY> · main`, numbered when taken, and has no orchestrator role', () => {
    expect(rawSessionName('ABC-1', [])).toBe('ABC-1 · main');
    expect(rawSessionName('ABC-1', ['ABC-1 · main', 'ABC-1 · main 2', 'ABC-2 · main 3'])).toBe('ABC-1 · main 3');
    expect(orchestratorNamesIn('ABC-1', [W('ABC-1 · main')])).toEqual([]);
  });

  it('a new orchestrator needs a source that can start', () => {
    expect(providerCan(['projects', 'start', 'done'])).toEqual(['start', 'newOrchestrator', 'done']);
    expect(providerCan(['projects', 'continue'])).toEqual(['continue']);
    expect(BUILTIN_CAN).toContain('newOrchestrator');
    expect(META_CAN).toContain('newOrchestrator');
  });
});

describe('the provider protocol field', () => {
  const view = (project: Record<string, unknown>) => {
    const v = toProviderView({ protocol: 1, projects: [{ key: 'ABC-1', title: 't', status: 'running', ...project }] }, { id: 'x', name: 'X', capabilities: [] }, 1);
    if (!v.ok) throw new Error(v.error);
    return v;
  };
  it('reads `orchestratorSessions`, the old single `orchestratorSession`, or neither', () => {
    expect(view({ orchestratorSessions: ['ABC-1 · orch', 'ABC-1 · orch api'] }).projects[0]!.orchestratorSessions).toEqual(['ABC-1 · orch', 'ABC-1 · orch api']);
    expect(view({ orchestratorSession: 'ABC-1 · orch' }).projects[0]!.orchestratorSessions).toEqual(['ABC-1 · orch']);
    expect(view({ orchestratorSession: 'ABC-1 · orch', orchestratorSessions: ['ABC-1 · orch 2'] }).projects[0]!.orchestratorSessions).toEqual(['ABC-1 · orch 2']);
    expect(view({}).projects[0]!.orchestratorSessions).toEqual([]);
  });
  it('a bad name drops the project, as for the single field', () => {
    const v = view({ orchestratorSessions: ['ABC-1 · orch', 'bad\nname'] });
    expect(v.projects).toEqual([]);
    expect(v.errors.join(' ')).toMatch(/orchestratorSessions/);
  });
});
