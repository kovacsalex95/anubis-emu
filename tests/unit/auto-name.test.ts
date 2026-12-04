import { describe, expect, it } from 'vitest';
import { claudeName, titleAfterLaunch, fitTitle, folderLabel, parseBranch, parseShortHash, shellName, tabName } from '../../src/shared/autoName';
import { gitBranch } from '../../src/main/gitBranch';
import { mergeLayout } from '../../src/main/stateMerge';
import { LayoutSaveSchema, migrateTitleAuto, PersistedStateSchema, TitleSchema } from '../../src/shared/state';

describe('shell names', () => {
  it('the folder, then the branch', () => {
    expect(shellName({ cwd: '/home/you/dev/example-app', branch: 'main' })).toBe('example-app · main');
    expect(shellName({ cwd: '/home/you/dev/example-app/', branch: null })).toBe('example-app');
    expect(shellName({ cwd: '/home/you', branch: null, home: '/home/you' })).toBe('~');
    expect(shellName({ cwd: '/', branch: null })).toBe('/');
    expect(shellName({ cwd: '/home/you/dev/x', branch: '1a2b3c4' })).toBe('x · 1a2b3c4');
  });
  it('always fits the title rules, keeping the branch readable', () => {
    const long = shellName({ cwd: `/home/you/${'a'.repeat(80)}`, branch: 'feature/ABC-123-a-rather-long-branch-name-here' });
    expect(TitleSchema.safeParse(long).success).toBe(true);
    expect(long).toContain(' · feature/ABC-123');
    expect(TitleSchema.safeParse(shellName({ cwd: `/${'b'.repeat(200)}`, branch: null })).success).toBe(true);
  });
  it('folder labels', () => {
    expect(folderLabel('/srv/work/')).toBe('work');
    expect(folderLabel('/home/you/', '/home/you')).toBe('~');
  });
  it('fitTitle: one line, 1–60 characters, or null', () => {
    expect(fitTitle('  a\nb ')).toBe('a b');
    expect(fitTitle('   ')).toBeNull();
    expect(fitTitle('x'.repeat(70))!.length).toBe(60);
  });
});

describe('Claude window names', () => {
  it('the session name, else the project key', () => {
    expect(claudeName({ sessionName: 'ABC-123 · main', projectKey: 'ABC-123' })).toBe('ABC-123 · main');
    expect(claudeName({ sessionName: null, projectKey: 'NOJIRA-side-tool' })).toBe('NOJIRA-side-tool');
    expect(claudeName({})).toBeNull();
  });
});

describe('launches', () => {
  it('name an automatic window after the session; a name the user chose stays', () => {
    expect(titleAfterLaunch({ title: 'shell 1', titleAuto: true }, 'ABC-123 · main')).toBe('ABC-123 · main');
    expect(titleAfterLaunch({ title: 'mine', titleAuto: false }, 'ABC-123 · main')).toBe('mine');
    expect(titleAfterLaunch({ title: 'mine' }, 'ABC-123 · main')).toBe('mine');
  });
});

describe('tab names', () => {
  const sh = (cwd: string, title = 'shell') => ({ kind: 'shell' as const, title, cwd });
  it('the shared project key first', () => {
    expect(tabName({ windows: [{ kind: 'claude', title: 'ABC-123 · main', cwd: '/w/a', projectKey: 'ABC-123' }, sh('/w/b')] })).toBe('ABC-123');
  });
  it('else the folder the shells share', () => {
    expect(tabName({ windows: [sh('/w/app', 'app · main'), sh('/w/app', 'app · main')] })).toBe('app');
    expect(tabName({ windows: [sh('/home/you')], home: '/home/you' })).toBe('~');
  });
  it('else the first window’s name', () => {
    expect(tabName({ windows: [sh('/w/a', 'a · main'), sh('/w/b', 'b')] })).toBe('a · main');
    expect(
      tabName({
        windows: [
          { kind: 'claude', title: 'one', cwd: '/w/a', projectKey: 'ABC-1' },
          { kind: 'claude', title: 'two', cwd: '/w/a', projectKey: 'ABC-2' },
        ],
      }),
    ).toBe('one');
  });
  it('an empty tab keeps its name', () => {
    expect(tabName({ windows: [] })).toBeNull();
  });
});

describe('git branch', () => {
  it('parses git’s answers', () => {
    expect(parseBranch('main\n')).toBe('main');
    expect(parseBranch('\n')).toBeNull();
    expect(parseShortHash('1a2b3c4\n')).toBe('1a2b3c4');
    expect(parseShortHash('fatal: x\n')).toBeNull();
  });
  it('asks git where the shells run, with no shell: branch, short hash when detached, null outside git', async () => {
    const calls: string[][] = [];
    const host = (answers: Record<string, string | Error>) => ({
      exec: async (cmd: string, args: string[]) => {
        calls.push([cmd, ...args]);
        const a = answers[args[2]!]!;
        if (a instanceof Error) throw a;
        return a;
      },
    });
    expect(await gitBranch(host({ branch: 'main\n' }), '/w/app')).toBe('main');
    expect(calls[0]).toEqual(['git', '-C', '/w/app', 'branch', '--show-current']);
    expect(await gitBranch(host({ branch: '\n', 'rev-parse': '1a2b3c4\n' }), '/w/app')).toBe('1a2b3c4');
    expect(await gitBranch(host({ branch: new Error('not a git repository') }), '/w/x')).toBeNull();
  });
});

describe('titleAuto in state.json', () => {
  it('migration: app-made titles are automatic, every other title is the user’s', () => {
    expect(
      migrateTitleAuto([{ title: 'Tab 3' }, { title: 'shell 12' }, { title: 'Main' }, { title: 'Tab 3b' }, { title: 'shell 1', titleAuto: false }, 'junk']),
    ).toEqual([{ title: 'Tab 3', titleAuto: true }, { title: 'shell 12', titleAuto: true }, { title: 'Main', titleAuto: true }, { title: 'Tab 3b', titleAuto: false }, { title: 'shell 1', titleAuto: false }, 'junk']);
    expect(migrateTitleAuto(undefined)).toBeUndefined();
  });
  it('an old file loads with nothing lost, and the flag set', () => {
    const old = {
      version: 1,
      tabs: [{ id: 't-a', title: 'Tab 1', color: 'blue', order: 2 }, { id: 't-b', title: 'Example project', color: 'teal' }],
      windows: [
        { id: 'w-a', tabId: 't-a', title: 'shell 1', kind: 'shell', cwd: '/home/you', color: 'red' },
        { id: 'w-b', tabId: 't-b', title: 'renamed', kind: 'shell', cwd: '/home/you/dev' },
      ],
      activeTabId: 't-b',
    };
    const st = PersistedStateSchema.parse(old);
    expect(st.tabs).toEqual([
      { id: 't-a', title: 'Tab 1', titleAuto: true, color: 'blue', order: 2, workspaceId: 'ws-main' },
      { id: 't-b', title: 'Example project', titleAuto: false, color: 'teal', workspaceId: 'ws-main' },
    ]);
    expect(st.windows).toEqual([
      { id: 'w-a', tabId: 't-a', title: 'shell 1', titleAuto: true, kind: 'shell', cwd: '/home/you', color: 'red' },
      { id: 'w-b', tabId: 't-b', title: 'renamed', titleAuto: false, kind: 'shell', cwd: '/home/you/dev' },
    ]);
    expect(st.activeTabId).toBe('t-b');
    expect(PersistedStateSchema.parse(st)).toEqual(st);
  });
  it('the page sets the flag through layout saves; a save without it keeps main’s', () => {
    const st = PersistedStateSchema.parse({
      version: 1,
      tabs: [{ id: 't-a', title: 'Tab 1', color: 'blue' }],
      windows: [{ id: 'w-a', tabId: 't-a', title: 'shell 1', kind: 'shell', cwd: '/home/you' }],
    });
    const off = mergeLayout(st, LayoutSaveSchema.parse({ tabs: [{ ...st.tabs[0], title: 'mine', titleAuto: false }], windows: [{ id: 'w-a', tabId: 't-a', title: 'mine too', titleAuto: false, cwd: '/home/you' }], activeTabId: 't-a' }));
    expect(off.tabs[0]).toMatchObject({ title: 'mine', titleAuto: false });
    expect(off.windows[0]).toMatchObject({ title: 'mine too', titleAuto: false });
    const kept = mergeLayout(st, LayoutSaveSchema.parse({ tabs: st.tabs, windows: [{ id: 'w-a', tabId: 't-a', title: 'x', cwd: '/home/you' }], activeTabId: 't-a' }));
    expect(kept.windows[0]!.titleAuto).toBe(true);
  });
});
