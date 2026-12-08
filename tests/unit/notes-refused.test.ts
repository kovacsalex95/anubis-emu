import { describe, expect, it, vi, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * A name the OS refuses (Windows' `CON`, `NUL.md`…: decisions.md "Notes"). Linux takes those names, so these tests
 * make the file system refuse instead: the next rename, copy or write fails with the given code, as Windows would.
 */
const fail = vi.hoisted(() => ({
  op: null as null | 'renameSync' | 'copyFileSync' | 'writeFileSync',
  code: '',
  root: '',
  /** What happens just before the call fails (a half-written file, another program's file, a vanished note). */
  before: null as null | ((target: string, args: unknown[]) => void),
}));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  /** Fails the armed operation once, but only inside the notes root (so state.json and the test's own files work). */
  const arm =
    <A extends unknown[], R>(name: 'renameSync' | 'copyFileSync' | 'writeFileSync', real: (...a: A) => R) =>
    (...args: A): R => {
      const target = String(args[name === 'writeFileSync' ? 0 : 1]);
      if (fail.op === name && target.startsWith(fail.root)) {
        fail.op = null;
        fail.before?.(target, args);
        throw Object.assign(new Error(`${fail.code}: refused, ${name} '${target}'`), { code: fail.code });
      }
      return real(...args);
    };
  const renameSync = arm('renameSync', fs.renameSync);
  const copyFileSync = arm('copyFileSync', fs.copyFileSync);
  const writeFileSync = arm('writeFileSync', fs.writeFileSync);
  return { ...fs, default: { ...fs, renameSync, copyFileSync, writeFileSync }, renameSync, copyFileSync, writeFileSync };
});

const electron = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: () => electron.userData, isPackaged: true },
  dialog: {},
  shell: { trashItem: async () => {} },
}));
vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const { NotesStore, refusedMessage } = await import('../../src/main/notes/store');

function setUp() {
  const root = mkdtempSync(join(tmpdir(), 'anubis-notes-refused-'));
  const notesRoot = join(root, 'notes');
  fail.root = notesRoot;
  const store = new NotesStore(notesRoot, async () => {});
  return { root, notesRoot, store };
}

const arm = (op: typeof fail.op, code: string, before: typeof fail.before = null) => Object.assign(fail, { op, code, before });
/** A copy that dies half-way leaves part of the file behind. */
const partial = (target: string) => writeFileSync(target, 'part');

/** Every file under the notes root, as `<workspace>/<file>`, so a stray one shows. */
function tree(notesRoot: string): string[] {
  if (!existsSync(notesRoot)) return [];
  return readdirSync(notesRoot).flatMap((ws) => readdirSync(join(notesRoot, ws)).map((f) => `${ws}/${f}`)).sort();
}

beforeEach(() => arm(null, ''));

describe('the message for a refused name', () => {
  it('names the OS error code, never the path', () => {
    const err = (code: string) => Object.assign(new Error(`${code}: invalid argument, rename '/home/you/x' -> '/home/you/CON.md'`), { code });
    expect(refusedMessage('rename', err('EINVAL'))).toBe('This name can’t be used on this system (EINVAL).');
    expect(refusedMessage('rename', err('EPERM'))).toBe('This name can’t be used on this system (EPERM).');
    expect(refusedMessage('rename', err('ENOENT'))).toBe('This name can’t be used on this system (ENOENT).');
    expect(refusedMessage('copy', err('EEXIST'))).toBe('A note with this name already exists here (EEXIST).');
    expect(refusedMessage('move', err('ENOSPC'))).toBe('Could not move the note: the system refused (ENOSPC).');
    expect(refusedMessage('create', new Error('no code'))).toBe('Could not create the note: the system refused (unknown error).');
    expect(refusedMessage('rename', { code: '<b>odd</b>' })).toContain('(unknown error)');
    expect(refusedMessage('rename', err('EINVAL'))).not.toContain('/home/you');
  });
});

describe('a refused rename, copy, move or create leaves nothing half-done', () => {
  for (const code of ['EINVAL', 'EPERM', 'ENOENT']) {
    it(`rename refused with ${code}: the message, and the note as it was`, () => {
      const { store, notesRoot } = setUp();
      store.create('ws-a');
      store.write('ws-a', 'scratch-1.md', 'keep me');
      arm('renameSync', code);
      expect(store.rename('ws-a', 'scratch-1.md', 'CON')).toEqual({ ok: false, error: `This name can’t be used on this system (${code}).` });
      expect(tree(notesRoot)).toEqual(['ws-a/scratch-1.md']);
      expect(store.read('ws-a', 'scratch-1.md')).toEqual({ ok: true, text: 'keep me' });
      // The name works once the system takes it (Linux does).
      expect(store.rename('ws-a', 'scratch-1.md', 'CON')).toEqual({ ok: true, name: 'CON.md' });
    });
  }

  it('a copy that dies half-way leaves no partial file and no new folder', () => {
    const { store, notesRoot } = setUp();
    store.create('ws-a');
    store.write('ws-a', 'scratch-1.md', 'A');
    arm('copyFileSync', 'ENOSPC', partial);
    expect(store.transfer('copy', 'ws-a', 'scratch-1.md', 'ws-b')).toEqual({ ok: false, error: 'Could not copy the note: the system refused (ENOSPC).' });
    expect(tree(notesRoot)).toEqual(['ws-a/scratch-1.md']);
    expect(existsSync(join(notesRoot, 'ws-b'))).toBe(false);
  });

  it('a copy into a workspace with notes keeps its folder and its notes', () => {
    const { store, notesRoot } = setUp();
    store.create('ws-a');
    store.create('ws-b');
    store.write('ws-b', 'scratch-1.md', 'B');
    arm('copyFileSync', 'EINVAL', partial);
    expect(store.transfer('copy', 'ws-a', 'scratch-1.md', 'ws-b').ok).toBe(false);
    expect(tree(notesRoot)).toEqual(['ws-a/scratch-1.md', 'ws-b/scratch-1.md']);
    expect(store.read('ws-b', 'scratch-1.md')).toEqual({ ok: true, text: 'B' });
  });

  it('EEXIST: a file another program made there meanwhile is never removed', () => {
    const { store, notesRoot } = setUp();
    store.create('ws-a');
    store.create('ws-b');
    // The free name (`scratch-1-2.md`) is taken between the clash check and the copy.
    arm('copyFileSync', 'EEXIST', (target) => writeFileSync(target, 'theirs'));
    expect(store.transfer('copy', 'ws-a', 'scratch-1.md', 'ws-b')).toEqual({ ok: false, error: 'A note with this name already exists here (EEXIST).' });
    expect(readFileSync(join(notesRoot, 'ws-b', 'scratch-1-2.md'), 'utf8')).toBe('theirs');
  });

  it('a refused move keeps the note where it was, and makes no folder', () => {
    const { store, notesRoot } = setUp();
    store.create('ws-a');
    arm('renameSync', 'EPERM');
    expect(store.transfer('move', 'ws-a', 'scratch-1.md', 'ws-c')).toEqual({ ok: false, error: 'This name can’t be used on this system (EPERM).' });
    expect(tree(notesRoot)).toEqual(['ws-a/scratch-1.md']);
    expect(existsSync(join(notesRoot, 'ws-c'))).toBe(false);
  });

  it('a refused create leaves no file and no empty folder', () => {
    const { store, notesRoot } = setUp();
    arm('writeFileSync', 'EINVAL');
    expect(store.create('ws-a')).toEqual({ ok: false, error: 'This name can’t be used on this system (EINVAL).' });
    expect(existsSync(join(notesRoot, 'ws-a'))).toBe(false);
    expect(store.list('ws-a')).toEqual([]);
  });

  it('ENOENT because the note itself vanished says it is gone', () => {
    const { store, notesRoot } = setUp();
    store.create('ws-a');
    // Deleted outside the app between the check and the rename.
    arm('renameSync', 'ENOENT', (_target, args) => unlinkSync(String(args[0])));
    expect(store.rename('ws-a', 'scratch-1.md', 'Ideas')).toEqual({ ok: false, error: 'This note is gone.' });
    expect(tree(notesRoot)).toEqual([]);
  });
});

describe('the IPC: a refused call changes neither the open note nor the list', () => {
  it('rename, copy and move refused: openNote and every list stay as they were', async () => {
    const { root } = setUp();
    electron.userData = root;
    const { registerNotesIpc } = await import('../../src/main/notes/ipc');
    const { freshState } = await import('../../src/main/store');
    let state = freshState();
    const [a] = state.workspaces;
    expect(a).toBeDefined();
    state = { ...state, workspaces: [...state.workspaces, { ...a!, id: 'ws-other', title: 'Other', openNote: null }] };
    const store = {
      get: () => state,
      update: (fn: (s: typeof state) => typeof state) => (state = fn(state)),
    };
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const handle = ((ch: string, _schemas: unknown, fn: (...args: unknown[]) => unknown) => handlers.set(ch, fn)) as never;
    registerNotesIpc(handle, { store, page: { window: null }, host: {} } as never);
    const call = (ch: string, ...args: unknown[]) => handlers.get(ch)!(...args) as Promise<{ ok: boolean; error?: string; name?: string }>;

    const created = await call('notes:create', a!.id);
    expect(created).toMatchObject({ ok: true, name: 'scratch-1.md' });
    expect(state.workspaces[0]!.openNote).toBe('scratch-1.md');
    const before = JSON.stringify(state);
    const lists = () => JSON.stringify([handlers.get('notes:list')!(a!.id), handlers.get('notes:list')!('ws-other')]);
    const listsBefore = lists();

    arm('renameSync', 'EINVAL');
    expect(await call('notes:rename', a!.id, 'scratch-1.md', 'nul')).toEqual({ ok: false, error: 'This name can’t be used on this system (EINVAL).' });
    arm('renameSync', 'EPERM');
    expect(await call('notes:move', a!.id, 'scratch-1.md', 'ws-other')).toEqual({ ok: false, error: 'This name can’t be used on this system (EPERM).' });
    arm('copyFileSync', 'ENOENT', partial);
    expect(await call('notes:copy', a!.id, 'scratch-1.md', 'ws-other')).toEqual({ ok: false, error: 'This name can’t be used on this system (ENOENT).' });
    expect(JSON.stringify(state)).toBe(before);
    expect(lists()).toBe(listsBefore);
  });
});
