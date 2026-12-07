import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanPrompts, Launcher, PROMPT_KEEP_MS, promptFile } from '../../src/main/launch/launcher';
import { validateSpec } from '../../src/main/launch/validate';
import { programInForeground } from '../../src/main/status/compute';
import { uniqueSessionName } from '../../src/shared/launch';
import { PersistedStateSchema, type PersistedState } from '../../src/shared/state';
import type { PtyManager } from '../../src/main/pty';
import type { Store } from '../../src/main/store';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

/** decisions.md "A starter prompt becomes a file". */

function scratch() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'anubis-starter-')));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  return { dir, repo, prompts: join(dir, 'state', 'prompts') };
}

describe('a starter prompt as text', () => {
  const { dir, repo } = scratch();
  it('is accepted with newlines and tabs', () => {
    const v = validateSpec({ cwd: repo, name: 'x', promptText: 'Fix the "bug":\n\tline 2\r\n' }, [dir]);
    expect(v.ok).toBe(true);
  });
  it('is refused with other control characters, too large, or with a prompt file or a resume', () => {
    expect(validateSpec({ cwd: repo, name: 'x', promptText: 'bell \u0007' }, [dir])).toEqual({ ok: false, error: 'the prompt has control characters' });
    expect(validateSpec({ cwd: repo, name: 'x', promptText: 'escape \u001b[31m' }, [dir])).toMatchObject({ ok: false });
    expect(validateSpec({ cwd: repo, name: 'x', promptText: 'separator  ' }, [dir])).toMatchObject({ ok: false });
    expect(validateSpec({ cwd: repo, name: 'x', promptText: 'é'.repeat(70 * 1024) }, [dir])).toEqual({ ok: false, error: 'the prompt is too large for a command-line argument' });
    expect(validateSpec({ cwd: repo, name: 'x', promptText: 'x'.repeat(120 * 1024 + 1) }, [dir])).toEqual({ ok: false, error: 'invalid promptText' });
    expect(validateSpec({ cwd: repo, name: 'x', promptText: '' }, [dir])).toEqual({ ok: false, error: 'invalid promptText' });
    const file = join(dir, 'p.md');
    writeFileSync(file, 'hi\n');
    expect(validateSpec({ cwd: repo, name: 'x', promptText: 'a', promptPath: file }, [dir])).toEqual({ ok: false, error: 'a launch takes a prompt file or a prompt text, not both' });
    expect(validateSpec({ cwd: repo, name: 'x', promptText: 'a', resume: '12345678-1234-1234-1234-123456789abc' }, [dir])).toMatchObject({ ok: false });
  });
  it('names the folder that could become a work folder when that is the only problem', () => {
    expect(validateSpec({ cwd: repo, name: 'x' }, [join(dir, 'elsewhere')])).toEqual({ ok: false, error: 'the directory is not under a work folder', outside: repo });
  });
});

describe('the launcher writes the prompt to its own file', () => {
  function harness(promptsDir: string, repo: string) {
    let state: PersistedState = PersistedStateSchema.parse({
      version: 1,
      settings: { workspaceRoots: [join(repo, '..')], autoEnter: false },
      tabs: [{ id: 't-a', title: 'Main', color: 'blue' }],
      windows: [{ id: 'w-a', tabId: 't-a', title: 'shell 1', titleAuto: true, kind: 'shell', cwd: repo }],
    });
    const typed: string[] = [];
    const store = { get: () => state, update: (fn: (s: PersistedState) => PersistedState) => (state = fn(state)) } as unknown as Store;
    const ptys = {
      waitOpen: async () => true,
      whenReady: async () => {},
      family: () => 'posix',
      input: (_id: string, s: string) => typed.push(s),
      has: () => true,
    } as unknown as PtyManager;
    const launcher = new Launcher({ ptys, store, pushWindows: () => {}, isShellIdle: async () => true, promptsDir: () => promptsDir });
    return { launcher, typed, state: () => state };
  }

  it('in the prompts folder, mode 0600, and the line names that path; the window becomes Claude’s', async () => {
    const { repo, prompts } = scratch();
    const h = harness(prompts, repo);
    const res = await h.launcher.launch('w-a', { cwd: repo, name: 'repo', promptText: 'Fix the "bug"\nline 2' });
    expect(res.ok).toBe(true);
    const files = readdirSync(prompts);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^w-a-\d+\.md$/);
    const file = join(prompts, files[0]!);
    expect(readFileSync(file, 'utf8')).toBe('Fix the "bug"\nline 2\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(h.typed.join('')).toContain(`"$(cat '${file}')"`);
    expect(h.typed.join('')).not.toContain('Fix the');
    const win = h.state().windows[0]!;
    expect(win.kind).toBe('claude');
    expect(win.claude?.name).toBe('repo');
    // What is remembered is the path, never the text.
    expect(win.claude?.lastLaunch).toMatchObject({ promptPath: file });
    expect(win.claude?.lastLaunch).not.toHaveProperty('promptText');
  });

  it('builds the file name from the window and the time', () => {
    expect(promptFile('/home/you/.local/state/anubis-emu/prompts', 'w-a', 1700000000000)).toBe('/home/you/.local/state/anubis-emu/prompts/w-a-1700000000000.md');
  });

  it('removes prompts older than 7 days when the app starts, and nothing else', () => {
    const { prompts } = scratch();
    mkdirSync(prompts, { recursive: true });
    const now = Date.now();
    const old = join(prompts, 'w-a-1.md');
    const fresh = join(prompts, 'w-b-2.md');
    const other = join(prompts, 'notes.txt');
    for (const f of [old, fresh, other]) writeFileSync(f, 'x');
    const past = new Date(now - PROMPT_KEEP_MS - 60_000);
    utimesSync(old, past, past);
    utimesSync(other, past, past);
    expect(cleanPrompts(prompts, now)).toBe(1);
    expect(readdirSync(prompts).sort()).toEqual(['notes.txt', 'w-b-2.md']);
    expect(cleanPrompts(join(prompts, 'missing'), now)).toBe(0);
  });
});

describe('the automatic session name of a shell', () => {
  it('is the suggestion, numbered when taken, and always fits', () => {
    expect(uniqueSessionName('app', new Set())).toBe('app');
    expect(uniqueSessionName('app', new Set(['app']))).toBe('app 2');
    expect(uniqueSessionName('app', new Set(['app', 'app 2', 'app 3']))).toBe('app 4');
    expect(uniqueSessionName('', new Set())).toBe('session');
    const long = 'x'.repeat(60);
    expect(uniqueSessionName(long, new Set([long]))).toBe(`${'x'.repeat(58)} 2`);
  });
});

describe('a program in the shell’s foreground', () => {
  const table = (tpgid: number | undefined) => new Map([[100, { pid: 100, comm: 'bash', ppid: 1, pgid: 100, ...(tpgid === undefined ? {} : { tpgid }) }]]);
  it('is seen from the terminal’s foreground process group', () => {
    expect(programInForeground(100, table(100))).toBe(false);
    expect(programInForeground(100, table(250))).toBe(true);
  });
  it('is not claimed when nobody can tell', () => {
    expect(programInForeground(100, table(undefined))).toBe(false);
    expect(programInForeground(100, table(-1))).toBe(false);
    expect(programInForeground(undefined, table(250))).toBe(false);
    expect(programInForeground(7, table(250))).toBe(false);
  });
});
