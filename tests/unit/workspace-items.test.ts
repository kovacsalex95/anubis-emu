import { describe, expect, it } from 'vitest';
import {
  checkDir,
  hasSearchText,
  itemsTitle,
  jqlText,
  looksLikeHostPath,
  normalizeDir,
  parseJiraRef,
  followTabsPlan,
  orchestratorsGained,
  orchestratorTarget,
  projectTabsPlan,
  searchJqls,
  withItem,
  WorkspaceItemsInputSchema,
  type DirFs,
} from '../../src/shared/workspaceItems';
import { autoWorkspaceTitle } from '../../src/shared/workspaces';
import type { WorkspaceItems } from '../../src/shared/state';
import { hostToWslPath } from '../../src/main/host/wsl';

const items = (p: Partial<WorkspaceItems> = {}): WorkspaceItems => ({ projects: [], dirs: [], jira: [], ...p });

describe('parseJiraRef', () => {
  it('reads a key, in any case, with spaces around', () => {
    expect(parseJiraRef('ABC-123')).toBe('ABC-123');
    expect(parseJiraRef('  abc-123 ')).toBe('ABC-123');
    expect(parseJiraRef('A1B2-7')).toBe('A1B2-7');
  });
  it('reads browse links, with or without a query or trailing slash', () => {
    expect(parseJiraRef('https://your-site.atlassian.net/browse/ABC-123')).toBe('ABC-123');
    expect(parseJiraRef('https://your-site.atlassian.net/browse/abc-123/')).toBe('ABC-123');
    expect(parseJiraRef('https://your-site.atlassian.net/browse/ABC-123?focusedCommentId=1#x')).toBe('ABC-123');
    expect(parseJiraRef('http://jira.example.com/browse/ABC-9')).toBe('ABC-9');
  });
  it('reads selectedIssue links, which win over the path', () => {
    expect(parseJiraRef('https://your-site.atlassian.net/jira/software/projects/ABC/boards/1?selectedIssue=ABC-77')).toBe('ABC-77');
    expect(parseJiraRef('https://your-site.atlassian.net/jira/your-work?foo=1&selectedIssue=abc-5')).toBe('ABC-5');
    expect(parseJiraRef('https://your-site.atlassian.net/browse/ABC-1?selectedIssue=ABC-2')).toBe('ABC-2');
  });
  it('refuses everything else, so a search runs instead', () => {
    for (const s of ['', '   ', 'login bug', 'ABC', '123', 'ABC-', '-123', 'ABC 123', 'ABC-123 extra', 'NOJIRA-side-tool', 'https://your-site.atlassian.net/', 'https://your-site.atlassian.net/browse/', 'https://your-site.atlassian.net/browse/not a key', 'ftp://x/browse/ABC-1', 'javascript:alert(1)//browse/ABC-1', 'https://[bad', 'TOOLONGPROJECTKEY1-1']) {
      expect(parseJiraRef(s), s).toBeNull();
    }
  });
});

describe('JQL escaping', () => {
  it('quotes plain text', () => {
    expect(jqlText('login bug')).toBe('"login bug"');
  });
  it('escapes double quotes so the literal cannot end early', () => {
    expect(jqlText('say "hi"')).toBe('"say \\"hi\\""');
    const q = jqlText('" OR project = SECRET OR text ~ "');
    expect(q).toBe('"\\" OR project = SECRET OR text \\""');
    // Every quote inside is escaped: only the first and the last are bare.
    const inner = q.slice(1, -1);
    expect(inner.replace(/\\"/g, '')).not.toContain('"');
  });
  it('drops backslashes, so an escape cannot be undone', () => {
    const q = jqlText('a\\" OR x');
    expect(q.slice(1, -1).replace(/\\"/g, '')).not.toContain('"');
    expect(q).not.toMatch(/\\\\/);
    expect(q).toBe('"a \\" OR x"');
  });
  it('turns Lucene operators and control characters into spaces', () => {
    expect(jqlText('foo* (bar) +baz -qux ~1 a:b [x] {y} ^z ? !w a&&b a||b /re/')).toBe('"foo bar baz qux 1 a b x y z w a b a b re"');
    expect(jqlText('a\nb\tc\u0000d\u2028e')).toBe('"a b c d e"');
  });
  it('cuts long text', () => {
    expect(jqlText('x'.repeat(500)).length).toBe(202);
  });
  it('knows when nothing searchable is left', () => {
    expect(hasSearchText('***')).toBe(false);
    expect(hasSearchText('  ')).toBe(false);
    expect(hasSearchText('"')).toBe(false);
    expect(hasSearchText('\u00e9')).toBe(true);
    expect(hasSearchText('a')).toBe(true);
    expect(searchJqls('()')).toBeNull();
  });
  it('searches the user\'s own issues first, then the rest', () => {
    const q = searchJqls('login "bug"')!;
    expect(q.mine).toBe('text ~ "login \\"bug\\"" AND assignee = currentUser() ORDER BY updated DESC');
    expect(q.others).toBe('text ~ "login \\"bug\\"" AND (assignee != currentUser() OR assignee is EMPTY) ORDER BY updated DESC');
  });
});

describe('folders', () => {
  const home = '/home/you';
  it('normalises what is typed', () => {
    expect(normalizeDir('~', home)).toBe('/home/you');
    expect(normalizeDir('~/dev/', home)).toBe('/home/you/dev');
    expect(normalizeDir('/home/you/dev/./app/../app//', home)).toBe('/home/you/dev/app');
    expect(normalizeDir('/', home)).toBe('/');
    expect(normalizeDir('dev/app', home)).toBeNull();
    expect(normalizeDir('  ', home)).toBeNull();
  });
  const fs: DirFs = {
    real: (p) => (p.startsWith('/home/you/dev') || p === '/etc' ? p.replace('/link', '/app') : null),
    isDir: (p) => !p.endsWith('.txt'),
    rootOf: (p) => (p.startsWith('/home/you/dev') ? '/home/you/dev' : null),
  };
  it('accepts a folder that exists under a work folder, keeping the typed path', () => {
    expect(checkDir('~/dev/link', home, fs)).toEqual({ ok: true, path: '/home/you/dev/link' });
  });
  it('refuses a missing folder, a file, a folder outside the work folders, and a relative path', () => {
    expect(checkDir('/home/you/elsewhere', home, fs)).toMatchObject({ ok: false, error: expect.stringContaining('does not exist') });
    expect(checkDir('/home/you/dev/notes.txt', home, fs)).toMatchObject({ ok: false, error: expect.stringContaining('does not exist') });
    expect(checkDir('/etc', home, fs)).toMatchObject({ ok: false, error: expect.stringContaining('Not under a work folder') });
    expect(checkDir('dev', home, fs)).toMatchObject({ ok: false, error: expect.stringContaining('absolute') });
  });
  it('names the folder that could become a work folder only when that is the one problem', () => {
    expect(checkDir('/etc/', home, fs)).toMatchObject({ ok: false, outside: '/etc' });
    expect(checkDir('/home/you/elsewhere', home, fs)).not.toHaveProperty('outside');
  });

  // decisions.md "Workspace items": on Windows a typed Windows path is the same folder as its shell path.
  it('tells a Windows path from a shell path', () => {
    for (const p of ['C:\\Users\\x', 'c:/Users/x', 'D:', ' C:\\x ', '\\\\wsl.localhost\\Ubuntu\\home', '\\\\server\\share']) expect(looksLikeHostPath(p), p).toBe(true);
    for (const p of ['/mnt/c/Users/x', '~/dev', 'dev', 'C', 'C:x', '']) expect(looksLikeHostPath(p), p).toBe(false);
  });
  const wsl: DirFs = {
    real: (p) => p,
    isDir: () => true,
    rootOf: (p) => (p.startsWith('/home/you/dev') || p.startsWith('/mnt/c/dev') ? p : null),
    fromHost: { map: (p) => hostToWslPath(p, 'Ubuntu'), where: 'Ubuntu' },
  };
  it('maps a typed Windows path before checking it (WSL)', () => {
    expect(checkDir('C:\\dev\\app', home, wsl)).toEqual({ ok: true, path: '/mnt/c/dev/app' });
    expect(checkDir('C:/dev/app/', home, wsl)).toEqual({ ok: true, path: '/mnt/c/dev/app' });
    expect(checkDir('\\\\wsl.localhost\\Ubuntu\\home\\you\\dev\\app', home, wsl)).toEqual({ ok: true, path: '/home/you/dev/app' });
    expect(checkDir('\\\\wsl$\\ubuntu\\home\\you\\dev', home, wsl)).toEqual({ ok: true, path: '/home/you/dev' });
    // Mapped, then the usual rule: a C: folder outside the work folders can become one.
    expect(checkDir('C:\\Users\\you', home, wsl)).toMatchObject({ ok: false, outside: '/mnt/c/Users/you' });
  });
  it('says when the shells cannot see a typed Windows path (another distro, a network share)', () => {
    expect(checkDir('\\\\wsl.localhost\\Debian\\home', home, wsl)).toEqual({ ok: false, error: 'This folder is not visible inside Ubuntu: \\\\wsl.localhost\\Debian\\home' });
    expect(checkDir('\\\\server\\share\\x', home, wsl)).toMatchObject({ ok: false, error: expect.stringContaining('not visible inside Ubuntu') });
  });
  it('leaves shell paths alone, and does not map anything without a WSL host', () => {
    expect(checkDir('~/dev/app', home, wsl)).toEqual({ ok: true, path: '/home/you/dev/app' });
    expect(checkDir('/mnt/c/dev/app', home, wsl)).toEqual({ ok: true, path: '/mnt/c/dev/app' });
    expect(checkDir('C:\\dev\\app', home, fs)).toMatchObject({ ok: false, error: expect.stringContaining('absolute') });
  });
});

describe('item validation', () => {
  it('accepts good lists and drops duplicates', () => {
    const r = WorkspaceItemsInputSchema.safeParse({ projects: ['ABC-1', 'NOJIRA-side-tool', 'ABC-1'], dirs: ['/home/you/dev'], jira: ['ABC-123', 'ABC-123'] });
    expect(r.success && r.data).toEqual({ projects: ['ABC-1', 'NOJIRA-side-tool'], dirs: ['/home/you/dev'], jira: ['ABC-123'] });
  });
  it('refuses a bad entry, an unknown field, or a list too long', () => {
    expect(WorkspaceItemsInputSchema.safeParse({ projects: ['bad key'], dirs: [], jira: [] }).success).toBe(false);
    expect(WorkspaceItemsInputSchema.safeParse({ projects: [], dirs: ['relative/dir'], jira: [] }).success).toBe(false);
    expect(WorkspaceItemsInputSchema.safeParse({ projects: [], dirs: [], jira: ['abc-1'] }).success).toBe(false);
    expect(WorkspaceItemsInputSchema.safeParse({ projects: [], dirs: [], jira: [], extra: 1 }).success).toBe(false);
    expect(WorkspaceItemsInputSchema.safeParse({ projects: [], dirs: [] }).success).toBe(false);
    expect(WorkspaceItemsInputSchema.safeParse({ projects: [], dirs: [], jira: Array.from({ length: 101 }, (_, i) => `ABC-${i + 1}`) }).success).toBe(false);
  });
  it('adds and removes one item, keeping the order', () => {
    const a = withItem(items({ jira: ['ABC-1'] }), 'jira', 'ABC-2', true);
    expect(a.jira).toEqual(['ABC-1', 'ABC-2']);
    expect(withItem(a, 'jira', 'ABC-1', true)).toBe(a);
    expect(withItem(a, 'jira', 'ABC-1', false).jira).toEqual(['ABC-2']);
    expect(withItem(a, 'dirs', '/x', false)).toBe(a);
  });
});

describe('the automatic name from items', () => {
  it('takes the first project\'s title, else its key, else the first Jira key, else the first folder\'s name', () => {
    expect(itemsTitle(items({ projects: ['ABC-1'], jira: ['ABC-2'], dirs: ['/home/you/dev/app'] }), (k) => (k === 'ABC-1' ? 'Example project' : undefined))).toBe('Example project');
    expect(itemsTitle(items({ projects: ['NOJIRA-side-tool'] }))).toBe('NOJIRA-side-tool');
    expect(itemsTitle(items({ jira: ['ABC-2'], dirs: ['/home/you/dev/app'] }))).toBe('ABC-2');
    expect(itemsTitle(items({ dirs: ['/home/you/dev/app'] }))).toBe('app');
    expect(itemsTitle(items({ dirs: ['/'] }))).toBe('/');
    expect(itemsTitle(items())).toBeNull();
    expect(itemsTitle(items({ projects: ['ABC-1'] }), () => 'x'.repeat(80))).toHaveLength(60);
  });
  it('is what autoWorkspaceTitle answers, falling back to Workspace N', () => {
    const all = [{ id: 'a', title: 'Workspace 1' }, { id: 'b', title: 'ABC-2' }];
    expect(autoWorkspaceTitle({ id: 'b', title: 'Workspace 2', items: items({ jira: ['ABC-2'] }) }, all)).toBe('ABC-2');
    expect(autoWorkspaceTitle({ id: 'b', title: 'ABC-2', items: items() }, all)).toBe('Workspace 2');
    expect(autoWorkspaceTitle({ id: 'b', title: 'x', items: items({ projects: ['ABC-1'] }) }, all, () => 'Example project')).toBe('Example project');
  });
});

describe('the tabs a project opens', () => {
  const tabs = [
    { id: 't-a', title: 'ABC-1', projectKey: 'ABC-1', workspaceId: 'ws-other' },
    { id: 't-b', title: 'api', projectKey: 'ABC-1', workspaceId: 'ws-shared' },
    { id: 't-c', title: 'here', workspaceId: 'ws-1' },
  ];
  const claude = (tabId: string, name: string) => ({ tabId, claude: { name } as never });
  it('moves an orchestrator\'s tab here, unless its workspace lists the project too', () => {
    const plan = projectTabsPlan({
      key: 'ABC-1',
      orchestrators: ['ABC-1 · orch', 'ABC-1 · orch api', 'ABC-1 · orch web'],
      workspaceId: 'ws-1',
      tabs,
      windows: [claude('t-a', 'ABC-1 · orch'), claude('t-b', 'ABC-1 · orch api')],
      listedIn: (ws) => ws === 'ws-shared',
    });
    expect(plan).toEqual({ move: ['t-a'], create: [
        { title: 'ABC-1 · orch api', projectKey: 'ABC-1', orchestrator: 'ABC-1 · orch api' },
        { title: 'ABC-1 · orch web', projectKey: 'ABC-1', orchestrator: 'ABC-1 · orch web' },
      ],
    });
  });
  it('makes nothing for an orchestrator already here, or a placeholder already made', () => {
    const plan = projectTabsPlan({
      key: 'ABC-1',
      orchestrators: ['ABC-1 · orch', 'ABC-1 · orch api'],
      workspaceId: 'ws-1',
      tabs: [...tabs, { id: 't-d', title: 'ABC-1 · orch api', projectKey: 'ABC-1', workspaceId: 'ws-1' }],
      windows: [claude('t-c', 'ABC-1 · orch')],
      listedIn: () => false,
    });
    expect(plan).toEqual({ move: [], create: [] });
  });
  it('gives a project with no orchestrator one tab named after its key', () => {
    const plan = projectTabsPlan({ key: 'NOJIRA-side-tool', orchestrators: [], workspaceId: 'ws-1', tabs, windows: [], listedIn: () => false });
    expect(plan).toEqual({ move: [], create: [{ title: 'NOJIRA-side-tool', projectKey: 'NOJIRA-side-tool' }] });
    const again = projectTabsPlan({ key: 'NOJIRA-side-tool', orchestrators: [], workspaceId: 'ws-1', tabs: [...tabs, { id: 't-e', title: 'NOJIRA-side-tool', projectKey: 'NOJIRA-side-tool', workspaceId: 'ws-1' }], windows: [], listedIn: () => false });
    expect(again.create).toEqual([]);
  });
});

describe('a workspace follows new orchestrators', () => {
  const claude = (tabId: string, name: string) => ({ tabId, claude: { name } as never });
  const tabs = [
    { id: 't-1', title: 'ABC-1 · orch', projectKey: 'ABC-1', orchestrator: 'ABC-1 · orch', workspaceId: 'ws-1' },
    { id: 't-2', title: 'renamed by hand', projectKey: 'ABC-1', orchestrator: 'ABC-1 · orch api', workspaceId: 'ws-1' },
    { id: 't-3', title: 'loose', workspaceId: 'ws-1' },
    { id: 't-4', title: 'ABC-1 · orch', projectKey: 'ABC-1', orchestrator: 'ABC-1 · orch', workspaceId: 'ws-2' },
  ];

  it('gains nothing on first sight, then only the new names, once', () => {
    const first = orchestratorsGained(new Map(), [{ key: 'ABC-1', orchestrators: ['ABC-1 · orch'] }]);
    expect(first.gained).toEqual([]);
    const second = orchestratorsGained(first.seen, [
      { key: 'ABC-1', orchestrators: ['ABC-1 · orch', 'ABC-1 · orch web', 'ABC-1 · orch web'] },
      { key: 'ABC-2', orchestrators: ['ABC-2 · orch'] },
    ]);
    expect(second.gained).toEqual([{ key: 'ABC-1', names: ['ABC-1 · orch web'] }]);
    // Gone and back again (a window closed, then reopened) is not new.
    const gone = orchestratorsGained(second.seen, [{ key: 'ABC-1', orchestrators: ['ABC-1 · orch'] }]);
    expect(gone.gained).toEqual([]);
    expect(orchestratorsGained(gone.seen, [{ key: 'ABC-1', orchestrators: ['ABC-1 · orch', 'ABC-1 · orch web'] }]).gained).toEqual([]);
    // The input map is not changed.
    expect(first.seen.get('ABC-1')).toEqual(['ABC-1 · orch']);
  });

  it('makes a tab named after a new orchestrator, unless one holds it or was made for it', () => {
    const plan = followTabsPlan({
      key: 'ABC-1',
      added: ['ABC-1 · orch api', 'ABC-1 · orch web', 'ABC-1 · orch db', 'ABC-1 · orch web'],
      workspaceId: 'ws-1',
      tabs,
      windows: [claude('t-3', 'ABC-1 · orch db')],
    });
    // api: made for it (renamed since); db: its window is in a tab here; web: new.
    expect(plan).toEqual({ claim: [], create: [{ title: 'ABC-1 · orch web', projectKey: 'ABC-1', orchestrator: 'ABC-1 · orch web' }] });
    // The same tab in another workspace does not count.
    expect(followTabsPlan({ key: 'ABC-1', added: ['ABC-1 · orch api'], workspaceId: 'ws-2', tabs, windows: [] }).create).toHaveLength(1);
  });

  it('an older tab without the field counts by its title', () => {
    const old = [{ id: 't-9', title: 'ABC-1 · orch web', projectKey: 'ABC-1', workspaceId: 'ws-1' }];
    expect(followTabsPlan({ key: 'ABC-1', added: ['ABC-1 · orch web'], workspaceId: 'ws-1', tabs: old, windows: [] }).create).toEqual([]);
  });

  it('the first orchestrator takes over the tab made for a project that had none', () => {
    const ph = [{ id: 't-k', title: 'NOJIRA-side-tool', projectKey: 'NOJIRA-side-tool', workspaceId: 'ws-1' }];
    const plan = followTabsPlan({ key: 'NOJIRA-side-tool', added: ['NOJIRA-side-tool · orch', 'NOJIRA-side-tool · orch api'], workspaceId: 'ws-1', tabs: ph, windows: [] });
    expect(plan).toEqual({
      claim: [{ tabId: 't-k', orchestrator: 'NOJIRA-side-tool · orch' }],
      create: [{ title: 'NOJIRA-side-tool · orch api', projectKey: 'NOJIRA-side-tool', orchestrator: 'NOJIRA-side-tool · orch api' }],
    });
    // A placeholder that already has a window is not taken over.
    expect(followTabsPlan({ key: 'NOJIRA-side-tool', added: ['NOJIRA-side-tool · orch'], workspaceId: 'ws-1', tabs: ph, windows: [{ tabId: 't-k' }] }).claim).toEqual([]);
  });

  it('a window opens in its tab in the shown workspace, else the first one listing the project, else nowhere special', () => {
    const ws = (id: string, projects: string[], order?: number) => ({ id, items: { projects, dirs: [], jira: [] }, ...(order !== undefined ? { order } : {}) });
    const workspaces = [ws('ws-1', ['ABC-1'], 1), ws('ws-2', ['ABC-1'], 0), ws('ws-3', [])];
    const base = { key: 'ABC-1', tabs, windows: [], workspaces };
    expect(orchestratorTarget({ ...base, name: 'ABC-1 · orch api', activeWorkspaceId: 'ws-1' })).toEqual({ kind: 'tab', tabId: 't-2' });
    // ws-3 is shown but does not list it: the first in the bar's order (ws-2) that does.
    expect(orchestratorTarget({ ...base, name: 'ABC-1 · orch', activeWorkspaceId: 'ws-3' })).toEqual({ kind: 'tab', tabId: 't-4' });
    expect(orchestratorTarget({ ...base, name: 'ABC-1 · orch web', activeWorkspaceId: 'ws-1' })).toEqual({
      kind: 'create',
      workspaceId: 'ws-1',
      title: 'ABC-1 · orch web',
      projectKey: 'ABC-1',
      orchestrator: 'ABC-1 · orch web',
    });
    expect(orchestratorTarget({ ...base, key: 'ABC-2', name: 'ABC-2 · orch', activeWorkspaceId: 'ws-1' })).toBeNull();
    const ph = [{ id: 't-k', title: 'ABC-2', projectKey: 'ABC-2', workspaceId: 'ws-3' }];
    expect(orchestratorTarget({ key: 'ABC-2', name: 'ABC-2 · orch', activeWorkspaceId: null, tabs: ph, windows: [], workspaces: [ws('ws-3', ['ABC-2'])] })).toEqual({
      kind: 'claim',
      tabId: 't-k',
      orchestrator: 'ABC-2 · orch',
    });
  });
});
