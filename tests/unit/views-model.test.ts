import { describe, expect, it, vi } from 'vitest';
import type { MetaProject } from '../../src/shared/meta';
import { metaCommandLine, parseMetaCommand } from '../../src/shared/viewsApi';
import { metaCommand } from '../../src/main/views/ipc';
import { actionsFor, ageOf, groupProjects, isCollapsed, pruneHidden, reassignedTitle, splitHidden } from '../../src/shared/viewsModel';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

function proj(key: string, status: string, extra: Partial<MetaProject> = {}): MetaProject {
  return {
    key,
    title: `title ${key}`,
    status,
    since: null,
    nextStep: null,
    needsYou: null,
    rank: null,
    waitingOn: [],
    inboxNew: 0,
    sessions: [],
    docs: null,
    orchestratorSession: null,
    assignee: null,
    reassigned: null,
    ...extra,
  };
}

const FIXTURE: MetaProject[] = [
  proj('PROJ-1', 'candidate', { rank: 3 }),
  proj('PROJ-2', 'planning'),
  proj('PROJ-3', 'ready', { rank: 1 }),
  proj('PROJ-4', 'running'),
  proj('PROJ-5', 'waiting', { needsYou: 'answer Q-12' }),
  proj('PROJ-6', 'waiting'),
  proj('PROJ-7', 'parked'),
  proj('PROJ-8', 'done'),
  proj('PROJ-9', 'archived'),
  proj('PROJ-10', 'running', { reassigned: true, assignee: 'Bob', needsYou: 'assigned to Bob in Jira, still running here' }),
  proj('PROJ-11', 'running', { reassigned: false, assignee: 'Jane Doe' }),
  proj('PROJ-12', 'done', { reassigned: true, assignee: 'Someone' }),
];

describe('grouping and ordering', () => {
  const groups = groupProjects(FIXTURE);
  const keys = Object.fromEntries(groups.map((g) => [g.id, g.projects.map((p) => p.key)]));

  it('puts every status in its group, in the group order', () => {
    expect(groups.map((g) => g.id)).toEqual(['needs', 'running', 'waiting', 'ready', 'parked', 'done', 'archived']);
    expect(keys).toEqual({
      needs: ['PROJ-5'],
      running: ['PROJ-11', 'PROJ-4'],
      waiting: ['PROJ-6'],
      ready: ['PROJ-3', 'PROJ-1', 'PROJ-2'], // rank 1, rank 3, then unranked
      parked: ['PROJ-10', 'PROJ-7'], // the reassigned one leads Parked, whatever its META status
      done: ['PROJ-12', 'PROJ-8'], // a closed project stays closed even when reassigned
      archived: ['PROJ-9'],
    });
  });

  it('a missing reassigned changes nothing', () => {
    expect(groupProjects([proj('PROJ-20', 'running')])[1]!.projects.map((p) => p.key)).toEqual(['PROJ-20']);
  });

  it('Parked is collapsed by default; a stored toggle flips it', () => {
    expect(isCollapsed('parked', [])).toBe(true);
    expect(isCollapsed('parked', ['projects:parked'])).toBe(false);
    expect(isCollapsed('running', [])).toBe(false);
    expect(isCollapsed('running', ['projects:running'])).toBe(true);
  });
});

describe('actions by status', () => {
  const labels = (p: MetaProject, orch: string | null = null) => actionsFor(p, orch).map((a) => `${a.label}${a.primary ? '*' : ''}`);

  it('Start on candidate, ready and parked; Continue on planning, running, waiting; Focus with a window; none when closed', () => {
    expect(labels(proj('A-1', 'candidate'))).toEqual(['Start*', 'Done', 'Archive']);
    expect(labels(proj('A-1', 'planning'))).toEqual(['Continue*', 'Done', 'Archive']);
    expect(labels(proj('A-1', 'parked'))).toEqual(['Start*', 'Done', 'Archive']);
    expect(labels(proj('A-1', 'running'))).toEqual(['Continue*', 'Done', 'Archive']);
    expect(labels(proj('A-1', 'waiting'), 'w1')).toEqual(['Focus*', 'Done', 'Archive']);
    expect(labels(proj('A-1', 'ready'), 'w1')).toEqual(['Focus*', 'Done', 'Archive']);
    expect(labels(proj('A-1', 'done'))).toEqual([]);
    expect(labels(proj('A-1', 'archived'))).toEqual([]);
  });

  it('no "META" on a button; the provider is named in the tooltip', () => {
    for (const st of ['candidate', 'running', 'waiting']) {
      for (const a of actionsFor(proj('A-1', st), null)) {
        expect(a.label).not.toMatch(/META/);
        expect(a.title).toMatch(/META/);
      }
    }
    expect(actionsFor(proj('A-1', 'running'), null)[0]).toMatchObject({ id: 'continue', cmd: 'start' });
  });

  it('a reassigned project offers Park first; an already parked one does not', () => {
    const r = proj('A-1', 'running', { reassigned: true, assignee: 'Bob' });
    expect(labels(r, 'w1')).toEqual(['Park*', 'Focus', 'Done', 'Archive']);
    expect(actionsFor(r, null)[0]).toMatchObject({ kind: 'meta', cmd: 'parked' });
    expect(labels(proj('A-1', 'parked', { reassigned: true }))).toEqual(['Start', 'Done', 'Archive']);
    expect(reassignedTitle(r)).toBe('assigned to Bob in Jira; META still says running');
  });
});

describe('age and stale', () => {
  const now = new Date('2026-12-03T12:00:00').getTime();
  it('counts whole days from since', () => {
    expect(ageOf(proj('A-1', 'running', { since: '2026-11-24' }), now)).toMatchObject({ days: 9, text: '9 d', stale: false });
    expect(ageOf(proj('A-1', 'running', { since: '2026-12-03' }), now)).toMatchObject({ days: 0, text: '0 d' });
    expect(ageOf(proj('A-1', 'running', { since: null }), now)).toBeNull();
    expect(ageOf(proj('A-1', 'running', { since: 'soon' }), now)).toBeNull();
    expect(ageOf(proj('A-1', 'running', { since: '2026-11-24T10:00:00+01:00' }), now)?.days).toBe(9);
  });
  it('waiting past 14 days is stale, with the date in the tooltip; other statuses never', () => {
    expect(ageOf(proj('A-1', 'waiting', { since: '2026-11-19' }), now)).toMatchObject({ days: 14, stale: false });
    expect(ageOf(proj('A-1', 'waiting', { since: '2026-10-31' }), now)).toMatchObject({ days: 33, stale: true, title: 'waiting since 2026-10-31' });
    expect(ageOf(proj('A-1', 'parked', { since: '2026-10-01' }), now)?.stale).toBe(false);
  });
});

describe('META command whitelist', () => {
  it('accepts exactly the four forms', () => {
    for (const line of ['/start PROJ-123', '/close PROJ-123 done', '/close PROJ-123 parked', '/close NOJIRA-side-tool archived', '/close XY-9A7B done']) {
      expect(parseMetaCommand(line), line).not.toBeNull();
    }
    expect(metaCommandLine('start', 'PROJ-1')).toBe('/start PROJ-1');
    expect(metaCommandLine('parked', 'PROJ-1')).toBe('/close PROJ-1 parked');
    expect(parseMetaCommand('/close PROJ-1 archived')).toEqual({ kind: 'archived', key: 'PROJ-1' });
  });

  it('refuses a bad key and any other command', () => {
    for (const line of [
      '/start PROJ 1',
      '/start PROJ-1;rm -rf ~',
      '/start PROJ-1\n',
      '/start PROJ-1\n/close PROJ-2 done',
      '/close PROJ-1; done',
      '/close PROJ-1 done\r',
      '/close PROJ-1 running',
      '/close PROJ-1',
      '/start PROJ-1 done',
      '/start proj-1',
      '/day',
      '/next',
      'start PROJ-1',
      ' /start PROJ-1',
      '/start  PROJ-1',
      '/clear',
      '',
    ]) {
      expect(parseMetaCommand(line), JSON.stringify(line)).toBeNull();
    }
    expect(metaCommandLine('done', 'PROJ-1;x')).toBeNull();
    expect(metaCommandLine('done', 'PROJ 1')).toBeNull();
  });

  it('main types only whitelisted lines', () => {
    const typeMetaLine = vi.fn(() => ({ ok: true as const, winId: 'w1' }));
    expect(metaCommand({ typeMetaLine }, '/close PROJ-1 done')).toEqual({ ok: true, winId: 'w1' });
    expect(metaCommand({ typeMetaLine }, '/day')).toEqual({ ok: false, error: 'not an allowed META command' });
    expect(metaCommand({ typeMetaLine }, '/close PROJ-1 done; /day')).toMatchObject({ ok: false });
    expect(typeMetaLine).toHaveBeenCalledTimes(1);
    expect(typeMetaLine).toHaveBeenCalledWith('/close PROJ-1 done');
  });
});

describe('hidden Jira keys', () => {
  it('drops keys no longer in the sprint, and says when nothing changed', () => {
    expect(pruneHidden(['PROJ-1', 'PROJ-2', 'PROJ-3'], ['PROJ-2', 'PROJ-4'])).toEqual(['PROJ-2']);
    expect(pruneHidden(['PROJ-2'], ['PROJ-2', 'PROJ-4'])).toBeNull();
    expect(pruneHidden([], [])).toBeNull();
    expect(pruneHidden(['PROJ-1'], [])).toEqual([]);
  });
  it('splits the sprint, keeping its order', () => {
    const issues = [{ key: 'A-1' }, { key: 'A-2' }, { key: 'A-3' }];
    expect(splitHidden(issues, ['A-2', 'Z-9'])).toEqual({ shown: [{ key: 'A-1' }, { key: 'A-3' }], hidden: [{ key: 'A-2' }] });
  });
});
