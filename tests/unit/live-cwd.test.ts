import { describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import { PosixHost } from '../../src/main/host/posix';
import { parseLsofCwd, parseLsofCwds, parsePidCwds, parseReadlink, PID_CWDS_SCRIPT } from '../../src/main/host/types';
import { WslHost } from '../../src/main/host/wsl';
import { acceptLiveCwd, liveFolders } from '../../src/main/liveCwd';
import { setWindowCwd } from '../../src/main/stateMerge';
import { PersistedStateSchema } from '../../src/shared/state';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const pty = (pid: number) => ({ pid }) as unknown as IPty;

describe('live folder parsing', () => {
  it('readlink: one absolute path; a removed folder is null', () => {
    expect(parseReadlink('/home/you/dev/x\n')).toBe('/home/you/dev/x');
    expect(parseReadlink('/home/you/dev/a b\r\n')).toBe('/home/you/dev/a b');
    expect(parseReadlink('Welcome!\n/home/you/dev\n')).toBe('/home/you/dev');
    expect(parseReadlink('/home/you/gone (deleted)\n')).toBeNull();
    expect(parseReadlink('')).toBeNull();
    expect(parseReadlink('relative\n')).toBeNull();
  });
  it('lsof -Fn: the first n field', () => {
    expect(parseLsofCwd('p4242\nfcwd\nn/Users/you/dev/x y\n')).toBe('/Users/you/dev/x y');
    expect(parseLsofCwd('p4242\n')).toBeNull();
  });
});

describe('Host.liveCwd', () => {
  it('Linux reads /proc/<pid>/cwd', async () => {
    const links: string[] = [];
    const h = new PosixHost('linux', { readlink: (p) => (links.push(p), '/home/you/dev/x') });
    expect(await h.liveCwd('w-a', pty(4242))).toBe('/home/you/dev/x');
    expect(links).toEqual(['/proc/4242/cwd']);
    const gone = new PosixHost('linux', { readlink: () => { throw new Error('ENOENT'); } });
    expect(await gone.liveCwd('w-a', pty(4242))).toBeNull();
  });
  it('Linux: the real /proc link of this process', async () => {
    if (process.platform !== 'linux') return;
    expect(await new PosixHost('linux').liveCwd('w-a', pty(process.pid))).toBe(process.cwd());
  });
  it('macOS runs lsof for the pid, with no shell', async () => {
    const calls: string[][] = [];
    const h = new PosixHost('darwin', { run: async (cmd, args) => (calls.push([cmd, ...args]), 'p7\nfcwd\nn/Users/you/dev\n') });
    expect(await h.liveCwd('w-a', pty(7))).toBe('/Users/you/dev');
    expect(calls).toEqual([['lsof', '-a', '-p', '7', '-d', 'cwd', '-Fn']]);
    const failing = new PosixHost('darwin', { run: async () => { throw new Error('no lsof'); } });
    expect(await failing.liveCwd('w-a', pty(7))).toBeNull();
  });
  it('WSL: readlink in the distro, for the Linux pid of the window', async () => {
    const calls: string[][] = [];
    const h = new WslHost({
      run: async (args) => {
        calls.push(args);
        const line = args.join(' ');
        if (line.includes('WSL_DISTRO_NAME')) return 'Ubuntu\n/home/you\n/bin/bash\n';
        if (line.includes('__ANUBIS_ENV__')) return '  100     1   100   200 bash\n  200   100   200   200 claude\n__ANUBIS_ENV__\n/proc/100/environ:ANUBIS_WIN=w-a\0/proc/200/environ:ANUBIS_WIN=w-a\0';
        if (line.includes('readlink')) return '/home/you/dev/x\n';
        throw new Error('unexpected');
      },
    });
    await h.init();
    // No snapshot yet: liveCwd takes one to learn the pid. The shell's folder, even with claude in the foreground.
    expect(await h.liveCwd('w-a')).toBe('/home/you/dev/x');
    expect(calls.at(-1)).toEqual(['-d', 'Ubuntu', '-e', '/bin/bash', '-lc', 'exec "$0" "$@"', 'readlink', '/proc/100/cwd']);
    expect(await h.liveCwd('w-unknown')).toBeNull();
  });
});

describe('acceptLiveCwd', () => {
  const dirs = new Set(['/home/you', '/home/you/dev', '/home/you/dev/x', '/srv/work', '/srv/work/y', '/tmp']);
  const links: Record<string, string> = { '/home/you/link': '/tmp' };
  const c = { roots: ['/srv/work'], home: '/home/you', real: (p: string) => links[p] ?? (dirs.has(p) ? p : null), isDir: (p: string) => dirs.has(p) };
  it('keeps a folder under home or a work folder', () => {
    expect(acceptLiveCwd('/home/you/dev/x', c)).toBe('/home/you/dev/x');
    expect(acceptLiveCwd('/home/you', c)).toBe('/home/you');
    expect(acceptLiveCwd('/srv/work/y', c)).toBe('/srv/work/y');
  });
  it('refuses anything else', () => {
    expect(acceptLiveCwd(null, c)).toBeNull();
    expect(acceptLiveCwd('/tmp', c)).toBeNull();
    expect(acceptLiveCwd('/home/you/link', c)).toBeNull(); // a symlink out of home
    expect(acceptLiveCwd('/home/you/missing', c)).toBeNull();
    expect(acceptLiveCwd('relative', c)).toBeNull();
    expect(acceptLiveCwd('/srv/workshop', c)).toBeNull();
  });
});

describe('setWindowCwd', () => {
  it('stores the folder on that window only', () => {
    const st = PersistedStateSchema.parse({
      version: 1,
      tabs: [{ id: 't-a', title: 'Main', color: 'blue' }],
      windows: [
        { id: 'w-a', tabId: 't-a', title: 'a', kind: 'shell', cwd: '/home/you' },
        { id: 'w-b', tabId: 't-a', title: 'b', kind: 'shell', cwd: '/home/you' },
      ],
    });
    const next = setWindowCwd(st, 'w-a', '/home/you/dev');
    expect(next.windows.map((w) => w.cwd)).toEqual(['/home/you/dev', '/home/you']);
    expect(setWindowCwd(next, 'w-a', '/home/you/dev')).toBe(next);
    expect(setWindowCwd(next, 'w-zz', '/x')).toBe(next);
  });
});

// decisions.md "New shells open in the live folder": the pane headers read every shown shell's folder in one go.
describe('live folders, read in one go', () => {
  it('lsof -Fn for several pids: each p line, then its first n field', () => {
    const out = 'p7\nfcwd\nn/Users/you/dev/x y\np9\nfcwd\nn/\np11\nfcwd\n';
    expect([...parseLsofCwds(out)]).toEqual([[7, '/Users/you/dev/x y'], [9, '/']]);
    expect(parseLsofCwds('').size).toBe(0);
  });
  it('the WSL script: one line per pid; a gone pid, a removed folder and a login banner are skipped', () => {
    const out = 'Welcome to Ubuntu\r\n100\t/home/you/dev/a\tb\r\n200\t\n300\t/home/you/gone (deleted)\n400\t/\n';
    expect([...parsePidCwds(out)]).toEqual([[100, '/home/you/dev/a\tb'], [400, '/']]);
  });
  it('Linux: each /proc link, no process run', async () => {
    const h = new PosixHost('linux', { readlink: (p) => (p === '/proc/2/cwd' ? '/home/you/dev\n' : (() => { throw new Error('ENOENT'); })()), run: async () => { throw new Error('no process expected'); } });
    const res = await h.liveCwds([{ winId: 'w-a', pty: pty(2) }, { winId: 'w-b', pty: pty(3) }, { winId: 'w-c', pty: pty(0) }]);
    expect([...res]).toEqual([['w-a', '/home/you/dev'], ['w-b', null], ['w-c', null]]);
  });
  it('macOS: one lsof for every pid; when it fails, one each', async () => {
    const calls: string[][] = [];
    const h = new PosixHost('darwin', { run: async (cmd, args) => (calls.push([cmd, ...args]), 'p7\nfcwd\nn/Users/you/a\np9\nfcwd\nn/Users/you/b\n') });
    const res = await h.liveCwds([{ winId: 'w-a', pty: pty(7) }, { winId: 'w-b', pty: pty(9) }]);
    expect([...res]).toEqual([['w-a', '/Users/you/a'], ['w-b', '/Users/you/b']]);
    expect(calls).toEqual([['lsof', '-a', '-p', '7,9', '-d', 'cwd', '-Fn']]);
    const each: string[][] = [];
    const flaky = new PosixHost('darwin', {
      run: async (cmd, args) => {
        each.push([cmd, ...args]);
        if (args[2]!.includes(',')) throw new Error('lsof: exit 1 (a pid has gone)');
        return args[2] === '7' ? 'p7\nfcwd\nn/Users/you/a\n' : '';
      },
    });
    expect([...(await flaky.liveCwds([{ winId: 'w-a', pty: pty(7) }, { winId: 'w-b', pty: pty(9) }]))]).toEqual([['w-a', '/Users/you/a'], ['w-b', null]]);
    expect(each.map((c) => c[3])).toEqual(['7,9', '7', '9']);
  });
  it('WSL: one wsl.exe for every shell, the pids as arguments', async () => {
    const calls: string[][] = [];
    const h = new WslHost({
      run: async (args) => {
        calls.push(args);
        const line = args.join(' ');
        if (line.includes('WSL_DISTRO_NAME')) return 'Ubuntu\n/home/you\n/bin/bash\n';
        if (line.includes('__ANUBIS_ENV__')) return '  100     1   100   100 bash\n  300     1   300   300 bash\n__ANUBIS_ENV__\n/proc/100/environ:ANUBIS_WIN=w-a\0/proc/300/environ:ANUBIS_WIN=w-b\0';
        if (line.includes(PID_CWDS_SCRIPT)) return '100\t/home/you/dev/x\n300\t\n';
        throw new Error(`unexpected: ${line}`);
      },
    });
    await h.init();
    const res = await h.liveCwds([{ winId: 'w-a' }, { winId: 'w-b' }, { winId: 'w-c' }]);
    expect([...res]).toEqual([['w-a', '/home/you/dev/x'], ['w-b', null], ['w-c', null]]);
    expect(calls.at(-1)).toEqual(['-d', 'Ubuntu', '-e', '/bin/bash', '-lc', 'exec "$0" "$@"', 'sh', '-c', PID_CWDS_SCRIPT, 'sh', '100', '300']);
    expect(calls.filter((c) => c.includes('sh') && c.join(' ').includes(PID_CWDS_SCRIPT))).toHaveLength(1);
  });
  it('shown vs accepted: the pane shows where the shell is; main keeps only an accepted folder', () => {
    const accept = (_id: string, live: string) => (live.startsWith('/home/you') ? live : null);
    const wins = [
      { id: 'w-a', cwd: '/home/you/dev' }, // cd'd into a subfolder: shown and stored
      { id: 'w-b', cwd: '/home/you/dev' }, // cd / : shown, not stored
      { id: 'w-c', cwd: '/home/you/dev' }, // unreadable: the stored folder
      { id: 'w-d', cwd: '/home/you/dev' }, // where it was: nothing to store
    ];
    const lives = new Map<string, string | null>([['w-a', '/home/you/dev/sub'], ['w-b', '/'], ['w-c', null], ['w-d', '/home/you/dev']]);
    expect(liveFolders(wins, lives, accept)).toEqual({
      folders: {
        'w-a': { live: '/home/you/dev/sub', accepted: '/home/you/dev/sub' },
        'w-b': { live: '/', accepted: '/home/you/dev' },
        'w-c': { live: null, accepted: '/home/you/dev' },
        'w-d': { live: '/home/you/dev', accepted: '/home/you/dev' },
      },
      store: [['w-a', '/home/you/dev/sub']],
    });
  });
});
