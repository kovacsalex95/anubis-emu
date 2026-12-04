import { describe, expect, it, vi } from 'vitest';
import { createHost } from '../../src/main/host';
import { mergePath, parseLoginPath, PosixHost, resolveShell } from '../../src/main/host/posix';
import { macAppDirs, xdgAppDirs } from '../../src/main/host/types';
import { hostToWslPath, parseInfo, parseWslSnapshot, wslEnv, wslToHostPath, WslHost } from '../../src/main/host/wsl';
import { parsePs } from '../../src/main/proc';
import { posixBasename, shortenHome } from '../../src/shared/paths';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

describe('WSL paths', () => {
  it('maps shell paths to Windows paths', () => {
    expect(wslToHostPath('/home/a/dev', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\a\\dev');
    expect(wslToHostPath('/', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\');
    expect(wslToHostPath('/mnt/c/Users/A/x.md', 'Ubuntu')).toBe('C:\\Users\\A\\x.md');
    expect(wslToHostPath('/mnt/d', 'Ubuntu')).toBe('D:\\');
  });
  it('maps Windows paths back, only for this distro', () => {
    expect(hostToWslPath('\\\\wsl.localhost\\Ubuntu\\home\\a\\p.md', 'Ubuntu')).toBe('/home/a/p.md');
    expect(hostToWslPath('\\\\wsl$\\ubuntu\\home\\a\\', 'Ubuntu')).toBe('/home/a');
    expect(hostToWslPath('\\\\wsl.localhost\\Ubuntu', 'Ubuntu')).toBe('/');
    expect(hostToWslPath('\\\\wsl.localhost\\Debian\\home', 'Ubuntu')).toBeNull();
    expect(hostToWslPath('C:\\Users\\A B\\p.md', 'Ubuntu')).toBe('/mnt/c/Users/A B/p.md');
    expect(hostToWslPath('D:\\', 'Ubuntu')).toBe('/mnt/d');
    expect(hostToWslPath('\\\\server\\share\\x', 'Ubuntu')).toBeNull();
    expect(hostToWslPath('/already/posix', 'Ubuntu')).toBeNull();
  });
  it('round-trips', () => {
    for (const p of ['/home/a/dev/x y', '/mnt/c/Users/a/b', '/']) expect(hostToWslPath(wslToHostPath(p, 'Ubuntu'), 'Ubuntu')).toBe(p);
  });
});

describe('WSL facts and process snapshot', () => {
  it('reads the distro, home and login shell', () => {
    expect(parseInfo('Ubuntu\r\n/home/a\r\n/usr/bin/zsh\r\n')).toEqual({ distro: 'Ubuntu', home: '/home/a', shell: '/usr/bin/zsh' });
    expect(parseInfo('Ubuntu\n/home/a\n\n')).toEqual({ distro: 'Ubuntu', home: '/home/a', shell: '/bin/bash' });
    expect(parseInfo('Ubuntu\n/home/a\n/bin/sh\n/x/data\nrelative\n')).toEqual({ distro: 'Ubuntu', home: '/home/a', shell: '/bin/sh', xdgData: '/x/data' });
    expect(parseInfo('\n\n')).toBeNull();
    expect(parseInfo('bad name!\n/home/a\n/bin/sh\n')).toBeNull();
  });
  it('finds each window’s Linux shell: the marked process whose parent is not marked', () => {
    const out = [
      '    1     0     1    -1 init',
      '  100     1   100   100 bash',
      '  200   100   200   100 claude',
      '  300     1   300   300 zsh',
      '__ANUBIS_ENV__',
      '/proc/100/environ:ANUBIS_WIN=w-a\0/proc/200/environ:ANUBIS_WIN=w-a\0/proc/300/environ:ANUBIS_WIN=w-b\0junk\0',
    ].join('\n');
    const { table, shells } = parseWslSnapshot(out);
    expect(table.get(200)).toMatchObject({ comm: 'claude', ppid: 100, tpgid: 100 });
    expect(Object.fromEntries(shells)).toEqual({ 'w-a': 100, 'w-b': 300 });
  });
  it('passes the window marker and terminal variables through WSLENV', () => {
    const env = wslEnv('w-a', { PATH: 'C:\\x', WSLENV: 'FOO/p', ELECTRON_RUN_AS_NODE: '1', ANUBIS_USER_DATA: 'x' });
    expect(env.ANUBIS_WIN).toBe('w-a');
    expect(env.WSLENV).toBe('FOO/p:ANUBIS_WIN/u:TERM/u:COLORTERM/u:TERM_PROGRAM/u');
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined();
    expect(env.ANUBIS_USER_DATA).toBeUndefined();
  });
});

describe('WslHost with a fake wsl.exe', () => {
  function fake(replies: Record<string, string>) {
    const calls: string[][] = [];
    const run = async (args: string[]) => {
      calls.push(args);
      const key = Object.keys(replies).find((k) => args.join(' ').includes(k));
      if (key === undefined) throw new Error('no WSL');
      return replies[key]!;
    };
    return { calls, run };
  }
  it('init reads the distro, then every call names it', async () => {
    const f = fake({ WSL_DISTRO_NAME: 'Ubuntu\n/home/a\n/bin/zsh\n', 'command -v claude': '/home/a/.local/bin/claude\n' });
    const h = new WslHost({ run: f.run });
    await h.init();
    expect(h.home).toBe('/home/a');
    expect(h.appDirs()).toEqual({ data: '/home/a/.local/share/anubis-emu', state: '/home/a/.local/state/anubis-emu' });
    expect(await h.findClaude()).toBe('/home/a/.local/bin/claude');
    await h.exec('python3', ['scripts/snapshot.py', '--json'], { cwd: '/home/a/dev/orchestrator' }).catch(() => {});
    expect(f.calls.at(-1)).toEqual(['-d', 'Ubuntu', '--cd', '/home/a/dev/orchestrator', '-e', '/bin/zsh', '-lc', 'exec "$0" "$@"', 'python3', 'scripts/snapshot.py', '--json']);
    expect(h.toHostPath('/home/a')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\a');
  });
  it('init fails with a clear message without WSL', async () => {
    await expect(new WslHost({ run: fake({}).run }).init()).rejects.toThrow(/WSL is not available/);
  });
  it("the app's folders follow the distro's XDG variables", async () => {
    const f = fake({ WSL_DISTRO_NAME: 'Ubuntu\n/home/a\n/bin/bash\n/data/x\n/state/y\n' });
    const h = new WslHost({ run: f.run });
    await h.init();
    expect(h.appDirs()).toEqual({ data: '/data/x/anubis-emu', state: '/state/y/anubis-emu' });
  });
  it('a configured distro is used from the start', async () => {
    const f = fake({ WSL_DISTRO_NAME: 'Debian\n/home/b\n/bin/bash\n' });
    await new WslHost({ distro: 'Debian', run: f.run }).init();
    expect(f.calls[0]!.slice(0, 2)).toEqual(['-d', 'Debian']);
  });
  it('knows a window’s shell pid and whether it is idle from the snapshot', async () => {
    let fg = 200;
    const snap = () => [`  100     1   100   ${fg} bash`, `  200   100   200   ${fg} sleep`, '__ANUBIS_ENV__', '/proc/100/environ:ANUBIS_WIN=w-a\0/proc/200/environ:ANUBIS_WIN=w-a\0'].join('\n');
    const calls: string[][] = [];
    const h = new WslHost({
      run: async (args) => {
        calls.push(args);
        return args.join(' ').includes('WSL_DISTRO_NAME') ? 'Ubuntu\n/home/a\n/bin/bash\n' : snap();
      },
    });
    await h.init();
    await h.processes.snapshot([]);
    expect(h.shellPid('w-a')).toBe(100);
    expect(await h.isShellIdle('w-a')).toBe(false); // sleep holds the terminal
    fg = 100; // `sleep &` would leave the shell in the foreground
    expect(await h.isShellIdle('w-a')).toBe(true);
  });
});

describe('Linux and macOS', () => {
  it('parses ps output, with paths and spaces in the command', () => {
    const t = parsePs('  10     1    10    10 /bin/zsh\n  11    10    11    10 /Users/a/.local/bin/claude\n  12    10    12    -1 Google Chrome Helper\nbad line\n');
    expect(t.get(10)?.comm).toBe('zsh');
    expect(t.get(11)).toMatchObject({ comm: 'claude', ppid: 10, tpgid: 10 });
    expect(t.get(12)?.comm).toBe('Google Chrome Helper');
    expect(t.size).toBe(3);
  });
  it('takes the login PATH after the marker, ignoring what profiles print', () => {
    expect(parseLoginPath('Welcome!\n__ANUBIS_PATH__/opt/homebrew/bin:/usr/bin\n')).toBe('/opt/homebrew/bin:/usr/bin');
    expect(parseLoginPath('nothing')).toBeNull();
    expect(mergePath('/a:/b', '/b:/c')).toBe('/a:/b:/c');
  });
  it('falls back to the platform shell', () => {
    expect(resolveShell('linux', { SHELL: '/usr/bin/fish' })).toBe('/usr/bin/fish');
    expect(resolveShell('darwin', { SHELL: 'zsh' })).toMatch(/^\//);
  });
  it('picks the Host by platform', () => {
    expect(createHost('linux').kind).toBe('linux');
    expect(createHost('darwin').kind).toBe('darwin');
    expect(createHost('win32').kind).toBe('wsl');
    const h = new PosixHost('linux');
    expect(h.toHostPath('/x')).toBe('/x');
    expect(h.fromHostPath('C:\\x')).toBeNull();
  });
});

describe('POSIX path helpers', () => {
  it('basename and home shortening', () => {
    expect(posixBasename('/a/b/c.md')).toBe('c.md');
    expect(posixBasename('/a/b/')).toBe('b');
    expect(posixBasename('/')).toBe('/');
    expect(shortenHome('/home/u/dev/x', '/home/u')).toBe('~/dev/x');
    expect(shortenHome('/home/user2/x', '/home/u')).toBe('/home/user2/x');
  });
});

describe('app folders', () => {
  it('Linux: XDG defaults, or absolute XDG variables', () => {
    expect(xdgAppDirs('/home/a', {})).toEqual({ data: '/home/a/.local/share/anubis-emu', state: '/home/a/.local/state/anubis-emu' });
    expect(xdgAppDirs('/home/a', { XDG_DATA_HOME: '/d/', XDG_STATE_HOME: 'rel' })).toEqual({ data: '/d/anubis-emu', state: '/home/a/.local/state/anubis-emu' });
  });
  it('macOS: Application Support', () => {
    expect(macAppDirs('/Users/a')).toEqual({ data: '/Users/a/Library/Application Support/anubis-emu', state: '/Users/a/Library/Application Support/anubis-emu' });
  });
});
