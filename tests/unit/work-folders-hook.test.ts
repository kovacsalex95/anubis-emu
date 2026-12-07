import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadState } from '../../src/main/store';
import { migrateSettings, PersistedStateSchema, SettingsPatchSchema } from '../../src/shared/state';
import { validateSpec } from '../../src/main/launch/validate';
import { listRepos, rootOf, suggestedRoot } from '../../src/main/roots';
import { publicState } from '../../src/main/stateMerge';
import { xdgAppDirs } from '../../src/main/host/types';
import {
  applyChange,
  hookCommand,
  hookPaths,
  hookStatus,
  lineDiff,
  planSettings,
  previewChange,
  readHookState,
} from '../../src/main/hook/install';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const tmp = (p: string) => realpathSync(mkdtempSync(join(tmpdir(), p)));
const HANDLER = resolve(__dirname, '../../resources/hooks/anubis-events.py');
const dirs = (home: string) => xdgAppDirs(home, {});
const OWN = '/h/x/.local/share/anubis-emu/hooks/anubis-events.py';
const OWN_CMD = hookCommand(OWN, '/h/x/.local/state/anubis-emu/events');

describe('work folders: migration', () => {
  it('turns an old devRoot into a one-item list and drops devRoot', () => {
    expect(migrateSettings({ devRoot: '/home/a/dev', autoEnter: true })).toEqual({ workspaceRoots: ['/home/a/dev'], autoEnter: true });
  });
  it('keeps workspaceRoots when both are present', () => {
    expect(migrateSettings({ devRoot: '/x', workspaceRoots: ['/a', '/b'] })).toEqual({ workspaceRoots: ['/a', '/b'] });
  });
  it('drops bad, duplicate and trailing-slash entries, keeps order, caps at 10', () => {
    const many = Array.from({ length: 14 }, (_, i) => `/r${i}`);
    expect(migrateSettings({ workspaceRoots: ['/a/', 'rel', 5, '/a', '/b', ...many] })).toEqual({ workspaceRoots: ['/a', '/b', ...many.slice(0, 8)] });
  });
  it('a bad metaRoot falls back to none instead of failing the file', () => {
    const s = PersistedStateSchema.parse({ version: 1, settings: { metaRoot: 'relative', devRoot: '/d' } });
    expect(s.settings.metaRoot).toBe('');
    expect(s.settings.workspaceRoots).toEqual(['/d']);
  });
  it('a fresh state has no roots, no META and no Jira site (no personal defaults)', () => {
    const s = PersistedStateSchema.parse({ version: 1 });
    expect(s.settings.workspaceRoots).toEqual([]);
    expect(s.settings.metaRoot).toBe('');
    expect(s.settings.jira.site).toBe('');
    expect(JSON.stringify(s)).not.toMatch(/\/home\/|orchestrator/);
  });
  it('an old state.json on disk loads with the migrated roots, and saves without devRoot', () => {
    const dir = tmp('anubis-roots-');
    const file = join(dir, 'state.json');
    writeFileSync(file, JSON.stringify({ version: 1, settings: { devRoot: '/home/a/dev', metaRoot: '/home/a/dev/meta' } }));
    const s = loadState(file);
    expect(s.settings.workspaceRoots).toEqual(['/home/a/dev']);
    expect(s.settings.metaRoot).toBe('/home/a/dev/meta');
    expect('devRoot' in s.settings).toBe(false);
  });
  it('the page may set 1–10 absolute roots, never none and never relative ones', () => {
    expect(SettingsPatchSchema.safeParse({ workspaceRoots: ['/a'] }).success).toBe(true);
    expect(SettingsPatchSchema.safeParse({ workspaceRoots: [] }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ workspaceRoots: ['a'] }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ workspaceRoots: Array.from({ length: 11 }, (_, i) => `/r${i}`) }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ devRoot: '/a' }).success).toBe(false);
    expect(SettingsPatchSchema.safeParse({ metaRoot: '' }).success).toBe(true);
  });
});

describe('work folders: path checks', () => {
  const base = tmp('anubis-roots-');
  const a = join(base, 'a');
  const b = join(base, 'b');
  const outside = join(base, 'outside');
  for (const d of [join(a, 'r1', '.git'), join(a, 'plain'), join(b, 'r2', '.git'), join(b, '.hidden', '.git'), outside]) mkdirSync(d, { recursive: true });
  symlinkSync(outside, join(a, 'escape'));

  it('accepts a cwd under any root, refuses one outside all, and one escaping through a symlink', () => {
    expect(validateSpec({ cwd: join(a, 'r1'), name: 'x' }, [a, b]).ok).toBe(true);
    expect(validateSpec({ cwd: join(b, 'r2'), name: 'x' }, [a, b]).ok).toBe(true);
    expect(validateSpec({ cwd: outside, name: 'x' }, [a, b])).toEqual({ ok: false, error: 'the directory is not under a work folder', outside });
    expect(validateSpec({ cwd: join(a, 'escape'), name: 'x' }, [a, b]).ok).toBe(false);
  });
  it('refuses every launch while no root is set', () => {
    expect(validateSpec({ cwd: join(a, 'r1'), name: 'x' }, [])).toEqual({ ok: false, error: 'no work folder is set (Settings → General)' });
  });
  it('a missing root is skipped, not an error for the others', () => {
    expect(validateSpec({ cwd: join(b, 'r2'), name: 'x' }, [join(base, 'gone'), b]).ok).toBe(true);
  });
  it('rootOf picks the deepest root when roots nest', () => {
    expect(rootOf(join(a, 'r1'), [base, a])).toBe(a);
    expect(rootOf(outside, [a, b])).toBeNull();
  });
  it('lists repos one level down per root, grouped, in the roots order, skipping dot folders and non-repos', () => {
    expect(listRepos([b, a, join(base, 'gone')])).toEqual([
      { root: b, repos: [{ path: join(b, 'r2'), branch: null }] },
      { root: a, repos: [{ path: join(a, 'r1'), branch: null }] },
      { root: join(base, 'gone'), repos: [] },
    ]);
  });
  it('first run proposes ~/dev only when it exists and no root is set', () => {
    const home = tmp('anubis-home-');
    expect(suggestedRoot(home, [])).toBeNull();
    mkdirSync(join(home, 'dev'));
    expect(suggestedRoot(home, [])).toBe(join(home, 'dev'));
    expect(suggestedRoot(home, ['/x'])).toBeNull();
    expect(publicState(PersistedStateSchema.parse({ version: 1 }), home).suggestedRoot).toBe(join(home, 'dev'));
  });
});

/** A settings.json like a real one: other hooks, other keys, META's own handler. */
const OTHERS = {
  model: 'opus',
  hooks: {
    Stop: [
      { hooks: [{ type: 'command', command: 'python3 "$HOME/.claude/hooks/notes.py"', timeout: 10 }] },
      { hooks: [{ type: 'command', command: 'python3 /home/you/dev/orchestrator/scripts/events.py', timeout: 2 }] },
    ],
    PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'lint.sh', timeout: 10 }] }],
    Notification: [{ hooks: [{ type: 'command', command: 'python3 /home/you/dev/orchestrator/scripts/events.py', timeout: 2 }] }],
  },
};

function scratchHome(settings?: unknown): string {
  const home = tmp('anubis-hook-home-');
  if (settings !== undefined) {
    mkdirSync(join(home, '.claude'));
    writeFileSync(join(home, '.claude', 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings, null, 2) + '\n');
    chmodSync(join(home, '.claude', 'settings.json'), 0o644);
  }
  return home;
}

describe('the hook installer, in a scratch HOME', () => {
  it('plans one entry per event with timeout 2, keeping every other hook and key', () => {
    const next = planSettings(structuredClone(OTHERS), 'install', OWN_CMD);
    const cmd = OWN_CMD;
    expect(cmd).toBe("python3 '/h/x/.local/share/anubis-emu/hooks/anubis-events.py' '/h/x/.local/state/anubis-emu/events'");
    expect(hookCommand("/Users/a/Library/Application Support/anubis-emu/hooks/anubis-events.py", "/it's")).toBe(
      "python3 '/Users/a/Library/Application Support/anubis-emu/hooks/anubis-events.py' '/it'\\''s'",
    );
    const hooks = next.hooks as Record<string, { hooks: { command: string; timeout: number }[] }[]>;
    for (const ev of ['SessionStart', 'Stop', 'Notification', 'SessionEnd']) {
      expect(hooks[ev]!.at(-1)).toEqual({ hooks: [{ type: 'command', command: cmd, timeout: 2 }] });
    }
    expect(hooks.Stop!.slice(0, 2)).toEqual(OTHERS.hooks.Stop);
    expect(hooks.PreToolUse).toEqual(OTHERS.hooks.PreToolUse);
    expect(next.model).toBe('opus');
    expect(readHookState(next)).toEqual({ installed: ['SessionStart', 'Stop', 'Notification', 'SessionEnd'], metaEvents: ['Stop', 'Notification'] });
    // twice = once
    expect(planSettings(next, 'install', OWN_CMD)).toEqual(next);
  });
  it('remove takes out only the app entries and the arrays it emptied', () => {
    expect(planSettings(planSettings(structuredClone(OTHERS), 'install', OWN_CMD), 'remove', OWN_CMD)).toEqual(OTHERS);
  });
  it('an older entry of the app with another path is replaced, not doubled', () => {
    const old = planSettings(structuredClone(OTHERS), 'install', hookCommand('/old/anubis-emu/hooks/anubis-events.py', '/old/events'));
    const next = planSettings(old, 'install', OWN_CMD);
    expect(JSON.stringify(next)).not.toContain('/old/');
    expect(readHookState(next).installed).toHaveLength(4);
  });
  it('a handler an older build installed under another file name, in the app\'s hooks folder, counts as the app\'s and is replaced', () => {
    const old = planSettings(structuredClone(OTHERS), 'install', "python3 '/h/x/.local/share/anubis-emu/hooks/older-events.py'");
    expect(readHookState(old).installed).toHaveLength(4);
    const next = planSettings(old, 'install', OWN_CMD);
    expect(JSON.stringify(next)).not.toContain('older-events.py');
    expect(readHookState(next).installed).toHaveLength(4);
    // another app's handler, or a file outside a hooks folder, is not the app's
    expect(readHookState(planSettings(structuredClone(OTHERS), 'install', "python3 '/h/x/.local/share/other-app/hooks/x.py'")).installed).toEqual([]);
    expect(readHookState(planSettings(structuredClone(OTHERS), 'install', "python3 '/h/x/anubis-emu/hooks-x/x.py'")).installed).toEqual([]);
  });
  it('replaceMeta removes META’s handler entries too', () => {
    const next = planSettings(structuredClone(OTHERS), 'install', OWN_CMD, { replaceMeta: true });
    expect(readHookState(next).metaEvents).toEqual([]);
    expect(JSON.stringify(next)).toContain('notes.py');
  });
  it('the line diff marks added and removed lines', () => {
    expect(lineDiff(['a', 'b', 'c'], ['a', 'x', 'c', 'd'])).toEqual([
      { op: ' ', text: 'a' },
      { op: '-', text: 'b' },
      { op: '+', text: 'x' },
      { op: ' ', text: 'c' },
      { op: '+', text: 'd' },
    ]);
  });
  it('install writes the entries, copies the handler, keeps a backup and the file mode, and keeps the others', () => {
    const home = scratchHome(OTHERS);
    const p = hookPaths(home, dirs(home));
    const before = readFileSync(p.settings, 'utf8');
    const prev = previewChange(home, dirs(home), 'install');
    if (!prev.ok) throw new Error(prev.error);
    expect(prev.changed).toBe(true);
    expect(prev.metaEvents).toEqual(['Stop', 'Notification']);
    expect(prev.diff.filter((l) => l.op === '-')).toEqual([]); // only additions (plus moved closing brackets would show as -)
    expect(applyChange(home, dirs(home), 'install', prev.baseHash, HANDLER)).toEqual({ ok: true, backup: p.backup });
    expect(readFileSync(p.backup, 'utf8')).toBe(before);
    expect(statSync(p.settings).mode & 0o777).toBe(0o644);
    expect(readFileSync(p.handler, 'utf8')).toBe(readFileSync(HANDLER, 'utf8'));
    expect(existsSync(p.eventsDir)).toBe(true);
    const after = JSON.parse(readFileSync(p.settings, 'utf8')) as typeof OTHERS;
    expect(after).toEqual(planSettings(structuredClone(OTHERS), 'install', hookCommand(p.handler, p.eventsDir)));
    expect(hookStatus(home, dirs(home), HANDLER)).toMatchObject({ installed: ['SessionStart', 'Stop', 'Notification', 'SessionEnd'], handlerCurrent: true, metaEvents: ['Stop', 'Notification'] });
  });
  it('refuses when settings.json changed after the preview', () => {
    const home = scratchHome(OTHERS);
    const prev = previewChange(home, dirs(home), 'install');
    if (!prev.ok) throw new Error(prev.error);
    writeFileSync(hookPaths(home, dirs(home)).settings, JSON.stringify({ ...OTHERS, model: 'sonnet' }));
    expect(applyChange(home, dirs(home), 'install', prev.baseHash, HANDLER)).toEqual({ ok: false, error: 'settings.json changed since the preview; review the change again' });
    expect(existsSync(hookPaths(home, dirs(home)).handler)).toBe(false);
  });
  it('creates settings.json when there is none, and remove restores the hooks-free file', () => {
    const home = scratchHome();
    const prev = previewChange(home, dirs(home), 'install');
    if (!prev.ok) throw new Error(prev.error);
    expect(applyChange(home, dirs(home), 'install', prev.baseHash, HANDLER)).toEqual({ ok: true, backup: null });
    const rm = previewChange(home, dirs(home), 'remove');
    if (!rm.ok) throw new Error(rm.error);
    expect(applyChange(home, dirs(home), 'remove', rm.baseHash, HANDLER).ok).toBe(true);
    expect(JSON.parse(readFileSync(hookPaths(home, dirs(home)).settings, 'utf8'))).toEqual({});
  });
  it('refuses a settings.json that is not JSON, and writes nothing', () => {
    const home = scratchHome('{ broken');
    expect(previewChange(home, dirs(home), 'install')).toMatchObject({ ok: false });
    expect(readFileSync(hookPaths(home, dirs(home)).settings, 'utf8')).toBe('{ broken');
  });
  it('the handler appends its fields to the events log given as its argument, prints nothing and exits 0', () => {
    const home = scratchHome();
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: home };
    const payload = { hook_event_name: 'Notification', session_id: 'abc', cwd: '/x', notification_type: 'permission_prompt', message: 'm'.repeat(500), prompt: 'secret' };
    const dir = hookPaths(home, dirs(home)).eventsDir;
    const out = execFileSync('python3', [HANDLER, dir], { input: JSON.stringify(payload), env, encoding: 'utf8' });
    expect(out).toBe('');
    const ym = new Date().toISOString().slice(0, 7);
    const line = JSON.parse(readFileSync(join(dir, `events-${ym}.jsonl`), 'utf8').trim()) as Record<string, unknown>;
    expect(Object.keys(line).sort()).toEqual(['cwd', 'event', 'excerpt', 'notification_type', 'reason', 'session_id', 'source', 'transcript_path', 'ts']);
    expect(line).toMatchObject({ event: 'Notification', session_id: 'abc', notification_type: 'permission_prompt' });
    expect((line.excerpt as string).length).toBe(200);
    expect(JSON.stringify(line)).not.toContain('secret');
    expect(execFileSync('python3', [HANDLER, dir], { input: 'not json', env, encoding: 'utf8' })).toBe('');
    // Without an argument: the XDG default under HOME.
    execFileSync('python3', [HANDLER], { input: JSON.stringify(payload), env, encoding: 'utf8' });
    expect(existsSync(join(home, '.local', 'state', 'anubis-emu', 'events', `events-${ym}.jsonl`))).toBe(true);
  });
});
