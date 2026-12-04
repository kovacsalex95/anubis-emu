import { describe, expect, it } from 'vitest';
import { orchSessionName, parseRole, roleOfWin, type ReadyJob } from '../../src/shared/sessions';
import { NAME_RE } from '../../src/shared/launch';
import { anchorFor, buildTree, isWaiting, orderSiblings, resolveParents, type GhostNode, type WinNode } from '../../src/shared/sessionsTree';
import type { Tab, Win } from '../../src/shared/state';

const SID = '00000000-0000-4000-8000-000000000000';
function win(id: string, tabId: string, name: string | null, extra: Partial<Win> = {}): Win {
  return {
    id,
    tabId,
    title: name ?? `shell ${id}`,
    kind: name ? 'claude' : 'shell',
    cwd: '/home/x',
    ...(name ? { claude: { sessionId: SID, name, lastLaunch: { cwd: '/home/x', name }, startedAt: '2026-12-03T10:00:00Z' } } : {}),
    ...extra,
  };
}
const tab = (id: string, extra: Partial<Tab> = {}): Tab => ({ id, title: id, color: 'blue', ...extra });
function job(name: string, extra: Partial<ReadyJob> = {}): ReadyJob {
  return {
    file: `/docs/${name}.md.launch.json`,
    source: 'worker',
    key: 'PROJ-1',
    name,
    cwd: '/dev/r',
    promptPath: `/docs/${name}.md`,
    worktree: null,
    permissionMode: 'default',
    createdAt: null,
    note: null,
    after: null,
    orchestratorSession: null,
    orchestrator: null,
    ...extra,
  };
}
const none = new Set<string>();
const names = (ns: (WinNode | GhostNode)[]) => ns.map((n) => (n.kind === 'win' ? n.win.id : `ghost:${n.job.name}`));

describe('roles', () => {
  it('parses every name form', () => {
    expect(parseRole('META')).toEqual({ role: 'meta', key: null, id: null });
    expect(parseRole('PROJ-123 · orch')).toEqual({ role: 'orch', key: 'PROJ-123', id: null });
    expect(parseRole('PROJ-123 · plan')).toEqual({ role: 'plan', key: 'PROJ-123', id: null });
    expect(parseRole('PROJ-123 · w 13-A')).toEqual({ role: 'worker', key: 'PROJ-123', id: '13-A' });
    expect(parseRole('PROJ-123 · review 2')).toEqual({ role: 'review', key: 'PROJ-123', id: '2' });
    expect(parseRole('NOJIRA-tool · orch')).toEqual({ role: 'orch', key: 'NOJIRA-tool', id: null });
    expect(parseRole('XY-9A7B · w 1')).toMatchObject({ role: 'worker', key: 'XY-9A7B' });
  });
  it('anything else is other', () => {
    for (const n of ['meta', 'ANUBIS · w R2x y', 'proj-1 · orch', 'PROJ-1 · orch X', 'PROJ-1 · orch a_b', `PROJ-1 · orch ${'a'.repeat(21)}`, 'PROJ-1 · orch a b', 'PROJ-1 · plan x', 'PROJ-1 · w', 'PROJ-1 · w !bad', 'PROJ-1 orch', 'PROJ-1 · lead', '', 'shell 1'])
      expect(parseRole(n).role, n).toBe('other');
  });
  it('a further orchestrator: `<KEY> · orch <label>`, the label as id; NAME_RE accepts it', () => {
    expect(parseRole('PROJ-1 · orch api')).toEqual({ role: 'orch', key: 'PROJ-1', id: 'api' });
    expect(parseRole('PROJ-1 · orch 2')).toEqual({ role: 'orch', key: 'PROJ-1', id: '2' });
    expect(parseRole('NOJIRA-tool · orch front-end')).toEqual({ role: 'orch', key: 'NOJIRA-tool', id: 'front-end' });
    expect(parseRole(`PROJ-1 · orch ${'a'.repeat(20)}`).role).toBe('orch');
    expect(orchSessionName('PROJ-1', null)).toBe('PROJ-1 · orch');
    expect(orchSessionName('PROJ-1', 'api')).toBe('PROJ-1 · orch api');
    expect(NAME_RE.test(orchSessionName('PROJ-1', 'front-end'))).toBe(true);
    expect(NAME_RE.test(orchSessionName('NOJIRA-side-tool', '2'))).toBe(true);
  });
  it('a window with no Claude session is a shell; the session name wins over a renamed title', () => {
    expect(roleOfWin(win('a', 't', null)).role).toBe('shell');
    expect(roleOfWin({ ...win('a', 't', 'PROJ-1 · orch'), title: 'my orchestrator' } as Win).role).toBe('orch');
  });
});

describe('building the tree', () => {
  it('explicit parent first, inferred second', () => {
    const wins = [win('o', 't', 'PROJ-1 · orch'), win('o2', 't', 'PROJ-2 · orch'), win('w1', 't', 'PROJ-1 · w 2'), win('x', 't', null, { parentWinId: 'o2' }), win('w9', 't', 'PROJ-1 · w 9', { parentWinId: 'o2' })];
    const { parent } = resolveParents(wins, none);
    expect(parent.get('w1')).toBe('o'); // inferred: same key, same tab
    expect(parent.get('x')).toBe('o2'); // explicit (a shell)
    expect(parent.get('w9')).toBe('o2'); // explicit beats the inference
    expect(parent.get('o')).toBeNull();
  });
  it('several orchestrators: a worker stays under the one that launched it, else goes under the first by label', () => {
    const wins = [
      win('oa', 't', 'PROJ-1 · orch api', { order: 0 }),
      win('o2', 't', 'PROJ-1 · orch 2'),
      win('o', 't', 'PROJ-1 · orch', { order: 5 }),
      win('w1', 't', 'PROJ-1 · w 1', { parentWinId: 'oa' }),
      win('w2', 't', 'PROJ-1 · w 2'),
    ];
    const { parent } = resolveParents(wins, none);
    expect(parent.get('w1')).toBe('oa'); // launched by orch api
    expect(parent.get('w2')).toBe('o'); // no parent: the unlabelled one, even when dragged below the others
    const top = buildTree({ tabs: [tab('t')], windows: wins.map((w) => ({ ...w, order: undefined })), closed: none, jobs: [] }).tabs[0]!.children;
    expect(names(top)).toEqual(['o', 'o2', 'oa']); // sorted by label, the unlabelled first
    // Without the unlabelled one, the first label leads.
    expect(resolveParents(wins.filter((w) => w.id !== 'o'), none).parent.get('w2')).toBe('o2');
  });
  it('no inference across tabs or keys; an orphan stays at the tab level', () => {
    const wins = [win('o', 't1', 'PROJ-1 · orch'), win('w', 't2', 'PROJ-1 · w 1'), win('k', 't1', 'PROJ-9 · w 1')];
    const { parent } = resolveParents(wins, none);
    expect(parent.get('w')).toBeNull();
    expect(parent.get('k')).toBeNull();
  });
  it('a missing, other-tab or cyclic explicit parent is ignored', () => {
    const wins = [win('a', 't', null, { parentWinId: 'gone' }), win('b', 't', null, { parentWinId: 'c' }), win('c', 't', null, { parentWinId: 'b' }), win('d', 't2', null, { parentWinId: 'a' })];
    const { parent } = resolveParents(wins, none);
    expect([...parent.values()]).toEqual([null, null, null, null]);
  });
  it('a closed parent lifts its children to the tab level; they keep parentWinId', () => {
    const wins = [win('o', 't', 'PROJ-1 · orch'), win('w', 't', 'PROJ-1 · w 1', { parentWinId: 'o' }), win('i', 't', 'PROJ-1 · w 2')];
    const tree = buildTree({ tabs: [tab('t')], windows: wins, closed: new Set(['o']), jobs: [] });
    const top = tree.tabs[0]!.children;
    expect(names(top)).toEqual(['o', 'w', 'i']);
    expect(top.find((n) => n.win.id === 'w')!.lifted).toBe(true);
    expect(top.find((n) => n.win.id === 'w')!.win.parentWinId).toBe('o');
    expect(top.find((n) => n.win.id === 'i')!.lifted).toBe(false); // inferred: simply not inferred now
  });
  it('orders orchestrators, plan, workers by job id, reviews, others, shells; a manual order overrides', () => {
    const wins = [
      win('sh', 't', null),
      win('w10', 't', 'PROJ-1 · w 10'),
      win('rv', 't', 'PROJ-1 · review 1'),
      win('w2', 't', 'PROJ-1 · w 2'),
      win('oth', 't', 'scratch'),
      win('pl', 't', 'PROJ-1 · plan'),
      win('or', 't', 'PROJ-2 · orch'),
    ];
    const tree = buildTree({ tabs: [tab('t')], windows: wins, closed: none, jobs: [] });
    expect(names(tree.tabs[0]!.children)).toEqual(['or', 'pl', 'w2', 'w10', 'rv', 'oth', 'sh']);
    const manual = wins.map((w) => (w.id === 'sh' ? { ...w, order: 0 } : w.id === 'or' ? { ...w, order: 1 } : w));
    expect(names(buildTree({ tabs: [tab('t')], windows: manual, closed: none, jobs: [] }).tabs[0]!.children).slice(0, 2)).toEqual(['sh', 'or']);
  });
  it('drops the key prefix under a tab of that key only', () => {
    const wins = [win('o', 't', 'PROJ-1 · orch'), win('p', 'u', 'PROJ-1 · plan')];
    const tree = buildTree({ tabs: [tab('t', { projectKey: 'PROJ-1' }), tab('u')], windows: wins, closed: none, jobs: [] });
    expect(tree.tabs[0]!.children[0]!.label).toBe('orch');
    expect(tree.tabs[1]!.children[0]!.label).toBe('PROJ-1 · plan');
  });
  it('tabs follow their manual order', () => {
    const tree = buildTree({ tabs: [tab('a', { order: 2 }), tab('b', { order: 0 }), tab('c', { order: 1 })], windows: [], closed: none, jobs: [] });
    expect(tree.tabs.map((t) => t.tab.id)).toEqual(['b', 'c', 'a']);
  });
  it('orderSiblings keeps a stable rule order for windows without a manual order', () => {
    const a = { win: win('a', 't', 'PROJ-1 · w 1'), role: parseRole('PROJ-1 · w 1') };
    const b = { win: win('b', 't', 'PROJ-1 · orch'), role: parseRole('PROJ-1 · orch') };
    expect(orderSiblings([a, b]).map((x) => x.win.id)).toEqual(['b', 'a']);
  });
});

describe('ghost placement', () => {
  it('under the orchestrator: orchestrator_session first, then the `<KEY> · orch` prefix', () => {
    const wins = [win('o', 't', 'PROJ-1 · orch'), win('lead', 't2', 'PROJ-1 lead')];
    const tabs = [tab('t'), tab('t2')];
    expect(anchorFor(job('PROJ-1 · w 1'), wins, tabs, none)?.id).toBe('o');
    expect(anchorFor(job('PROJ-1 · w 1', { orchestratorSession: 'PROJ-1 lead' }), wins, tabs, none)?.id).toBe('lead');
    const tree = buildTree({ tabs, windows: wins, closed: none, jobs: [job('PROJ-1 · w 1')] });
    const o = tree.tabs[0]!.children[0]!;
    expect(names(o.children)).toEqual(['ghost:PROJ-1 · w 1']);
    expect((o.children[0] as GhostNode).anchorWinId).toBe('o');
  });
  it('a ready job goes under the first orchestrator when there are several', () => {
    const wins = [win('oa', 't', 'PROJ-1 · orch api'), win('o', 't', 'PROJ-1 · orch'), win('x', 't', 'PROJ-1 · orchestra')];
    expect(anchorFor(job('PROJ-1 · w 1'), wins, [tab('t')], none)?.id).toBe('o');
    expect(anchorFor(job('PROJ-1 · w 1'), [wins[0]!, wins[2]!], [tab('t')], none)?.id).toBe('oa');
  });
  it("a ready job goes under the orchestrator named in its file, else under the first one", () => {
    const wins = [win('o', 't', 'PROJ-1 · orch'), win('oa', 't', 'PROJ-1 · orch api')];
    expect(anchorFor(job('PROJ-1 · w 1', { orchestrator: 'PROJ-1 · orch api' }), wins, [tab('t')], none)?.id).toBe('oa');
    expect(anchorFor(job('PROJ-1 · w 1', { orchestrator: 'PROJ-1 · orch web' }), wins, [tab('t')], none)?.id).toBe('o'); // not open: the first
    // Its own orchestrator wins over the project's first, even when that one is the snapshot's.
    expect(anchorFor(job('PROJ-1 · w 1', { orchestrator: 'PROJ-1 · orch api', orchestratorSession: 'PROJ-1 · orch' }), wins, [tab('t')], none)?.id).toBe('oa');
  });
  it("META's cards go under the META window", () => {
    const wins = [win('m', 'mt', 'META'), win('o', 't', 'PROJ-1 · orch')];
    const tree = buildTree({ tabs: [tab('mt'), tab('t')], windows: wins, closed: none, jobs: [job('PROJ-1 · orch', { source: 'meta' })] });
    expect(names(tree.tabs[0]!.children[0]!.children)).toEqual(['ghost:PROJ-1 · orch']);
  });
  it("no orchestrator: the project's tab, in a Ready jobs group; no tab: the pseudo-tab", () => {
    const tabs = [tab('t', { projectKey: 'PROJ-1' })];
    const tree = buildTree({ tabs, windows: [], closed: none, jobs: [job('PROJ-1 · w 1'), job('PROJ-2 · w 1', { key: 'PROJ-2' })] });
    expect(tree.tabs[0]!.ready.map((g) => g.job.name)).toEqual(['PROJ-1 · w 1']);
    expect(tree.tabs[0]!.ready[0]!.tabId).toBe('t');
    expect(tree.pseudo.map((g) => g.job.name)).toEqual(['PROJ-2 · w 1']);
    expect(tree.pseudo[0]!.tabId).toBeNull();
  });
  it('`after`: waiting while that job runs or is still ready; not once its window has exited', () => {
    const j = job('PROJ-1 · w 13-C', { after: '13-A' });
    const running = [win('a', 't', 'PROJ-1 · w 13-A')];
    expect(isWaiting(j, running, none, [j])).toBe(true);
    expect(isWaiting(j, running, new Set(['a']), [j])).toBe(false);
    expect(isWaiting(j, [], none, [j])).toBe(false);
    expect(isWaiting(j, [], none, [j, job('PROJ-1 · w 13-A')])).toBe(true);
    expect(isWaiting(job('PROJ-1 · w 13-B'), running, none, [])).toBe(false);
    const tree = buildTree({ tabs: [tab('t')], windows: [win('o', 't', 'PROJ-1 · orch'), ...running], closed: none, jobs: [j] });
    const g = tree.tabs[0]!.children[0]!.children.find((c) => c.kind === 'ghost') as GhostNode;
    expect(g.waiting).toBe(true);
  });
});
