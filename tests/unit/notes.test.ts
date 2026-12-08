import { describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { clashes, freeName, MAX_NOTE_BYTES, nextScratchName, noteFileName, NoteFileSchema, sortNotes } from '../../src/shared/notes';
import { migrateOpenNote, PersistedStateSchema, type PersistedState, type Workspace } from '../../src/shared/state';
import { closeOpenNote, mergeLayout, pruneOpenNotes, renameOpenNote, setOpenNote } from '../../src/main/stateMerge';
import { NotesStore } from '../../src/main/notes/store';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

describe('note names', () => {
  it('adds .md, keeps one already there, and trims', () => {
    expect(noteFileName('todo')).toEqual({ ok: true, file: 'todo.md' });
    expect(noteFileName('  Plan for Monday.md ')).toEqual({ ok: true, file: 'Plan for Monday.md' });
    expect(noteFileName('notes.MD')).toEqual({ ok: true, file: 'notes.md' });
    expect(noteFileName('v1.2_draft-b')).toEqual({ ok: true, file: 'v1.2_draft-b.md' });
  });
  it('refuses anything that is not one safe path segment, with a reason', () => {
    for (const bad of ['', '   ', '.md', '../x', 'a/b', 'a\\b', '..', 'x..y', '.hidden', '-dash', 'a:b', 'tab\there', 'ä', 'name.', 'name .md']) {
      const r = noteFileName(bad);
      expect(r.ok, bad).toBe(false);
      if (!r.ok) expect(r.error.length).toBeGreaterThan(0);
    }
  });
  it('allows about 80 characters', () => {
    expect(noteFileName('a'.repeat(80)).ok).toBe(true);
    expect(noteFileName('a'.repeat(81)).ok).toBe(false);
  });
  it('the IPC schema accepts only stored names', () => {
    expect(NoteFileSchema.safeParse('scratch-1.md').success).toBe(true);
    expect(NoteFileSchema.safeParse('scratch-1').success).toBe(false);
    expect(NoteFileSchema.safeParse('../x.md').success).toBe(false);
    expect(NoteFileSchema.safeParse('a/b.md').success).toBe(false);
  });
});

describe('scratch names and clash suffixes', () => {
  it('takes the lowest free number', () => {
    expect(nextScratchName([])).toBe('scratch-1.md');
    expect(nextScratchName(['scratch-1.md', 'scratch-3.md'])).toBe('scratch-2.md');
    expect(nextScratchName(['Scratch-1.md'])).toBe('scratch-2.md');
  });
  it('keeps a free name, else adds -2, -3 …', () => {
    expect(freeName('a.md', ['b.md'])).toBe('a.md');
    expect(freeName('a.md', ['a.md'])).toBe('a-2.md');
    expect(freeName('a.md', ['A.md', 'a-2.md'])).toBe('a-3.md');
  });
  it('shortens a long name so the suffix fits', () => {
    const long = `${'x'.repeat(80)}.md`;
    const f = freeName(long, [long]);
    expect(f).toBe(`${'x'.repeat(78)}-2.md`);
    expect(NoteFileSchema.safeParse(f).success).toBe(true);
  });
  it('compares ignoring case, and sorts numbers as numbers', () => {
    expect(clashes('Todo.md', ['todo.md'])).toBe(true);
    expect(sortNotes(['scratch-10.md', 'scratch-2.md', 'Alpha.md'])).toEqual(['Alpha.md', 'scratch-2.md', 'scratch-10.md']);
  });
});

function ws(id: string, openNote: string | null = null): Workspace {
  return { id, title: id, titleAuto: false, color: 'blue', activeTabId: null, items: { projects: [], dirs: [], jira: [] }, openNote };
}
function state(...workspaces: Workspace[]): PersistedState {
  const s = PersistedStateSchema.parse({ version: 1 });
  return { ...s, workspaces, activeWorkspaceId: workspaces[0]!.id };
}

describe('the open note', () => {
  it('migrates an older state.json: every workspace gets openNote null, nothing else changes', () => {
    const old = { version: 1, tabs: [{ id: 't-1', title: 'A', color: 'blue', workspaceId: 'ws-a' }], workspaces: [{ id: 'ws-a', title: 'A', color: 'red', activeTabId: 't-1', items: { projects: [], dirs: ['/home/you/dev'], jira: [] } }], activeWorkspaceId: 'ws-a' };
    const s = PersistedStateSchema.parse(old);
    expect(s.workspaces).toEqual([{ id: 'ws-a', title: 'A', titleAuto: false, color: 'red', activeTabId: 't-1', items: { projects: [], dirs: ['/home/you/dev'], jira: [] }, openNote: null }]);
    expect(s.activeTabId).toBe('t-1');
  });
  it('the migration is pure: a bad value becomes null, a good one stays, a non-object is left', () => {
    const input = [{ id: 'a', openNote: '../x.md' }, { id: 'b', openNote: 'n.md' }, { id: 'c' }, 7];
    const copy = structuredClone(input);
    expect(migrateOpenNote(input)).toEqual([{ id: 'a', openNote: null }, { id: 'b', openNote: 'n.md' }, { id: 'c', openNote: null }, 7]);
    expect(input).toEqual(copy);
    expect(migrateOpenNote('x')).toBe('x');
  });
  it('is set only for a known workspace', () => {
    const s = state(ws('ws-a'), ws('ws-b'));
    expect(setOpenNote(s, 'ws-a', 'n.md')!.workspaces.map((w) => w.openNote)).toEqual(['n.md', null]);
    expect(setOpenNote(s, 'ws-x', 'n.md')).toBeNull();
  });
  it('follows a rename, and only in its own workspace', () => {
    const s = state(ws('ws-a', 'n.md'), ws('ws-b', 'n.md'));
    expect(renameOpenNote(s, 'ws-a', 'n.md', 'm.md').workspaces.map((w) => w.openNote)).toEqual(['m.md', 'n.md']);
    expect(renameOpenNote(s, 'ws-a', 'other.md', 'm.md')).toBe(s);
  });
  it('is cleared by a move or delete of that note, not of another', () => {
    const s = state(ws('ws-a', 'n.md'));
    expect(closeOpenNote(s, 'ws-a', 'n.md').workspaces[0]!.openNote).toBeNull();
    expect(closeOpenNote(s, 'ws-a', 'm.md')).toBe(s);
  });
  it('is cleared when its file is missing', () => {
    const s = state(ws('ws-a', 'n.md'), ws('ws-b', 'm.md'));
    expect(pruneOpenNotes(s, (w) => w === 'ws-b').workspaces.map((w) => w.openNote)).toEqual([null, 'm.md']);
  });
  it('a layout save never changes it (main owns it), and a new workspace starts with none', () => {
    const s = state(ws('ws-a', 'n.md'));
    const next = mergeLayout(s, { tabs: [], windows: [], activeTabId: null, workspaces: [ws('ws-a', 'evil.md'), ws('ws-new', 'x.md')], activeWorkspaceId: 'ws-a' });
    expect(next.workspaces.map((w) => w.openNote)).toEqual(['n.md', null]);
  });
});

function tmpStore() {
  const root = mkdtempSync(join(tmpdir(), 'anubis-notes-'));
  const trashDir = join(root, '.trash');
  const trashed: string[] = [];
  const store = new NotesStore(join(root, 'notes'), (p) => {
    mkdirSync(trashDir, { recursive: true });
    renameSync(p, join(trashDir, basename(p)));
    trashed.push(p);
    return Promise.resolve();
  });
  return { root, store, trashed, trashDir };
}

describe('NotesStore', () => {
  it('creates scratch-1, -2 and lists them', () => {
    const { store } = tmpStore();
    expect(store.create('ws-a')).toEqual({ ok: true, name: 'scratch-1.md' });
    expect(store.create('ws-a')).toEqual({ ok: true, name: 'scratch-2.md' });
    expect(store.list('ws-a').map((n) => n.name)).toEqual(['scratch-1.md', 'scratch-2.md']);
    expect(store.list('ws-none')).toEqual([]);
  });
  it('writes atomically and reads back; refuses a write over the cap', () => {
    const { store, root } = tmpStore();
    store.create('ws-a');
    expect(store.write('ws-a', 'scratch-1.md', '# Hi')).toEqual({ ok: true });
    expect(store.read('ws-a', 'scratch-1.md')).toEqual({ ok: true, text: '# Hi' });
    expect(readdirSync(join(root, 'notes', 'ws-a'))).toEqual(['scratch-1.md']);
    const big = 'x'.repeat(MAX_NOTE_BYTES + 1);
    expect(store.write('ws-a', 'scratch-1.md', big).ok).toBe(false);
    expect(store.write('ws-a', 'scratch-1.md', 'é'.repeat(MAX_NOTE_BYTES / 2 + 1)).ok).toBe(false);
    expect(store.read('ws-a', 'scratch-1.md')).toEqual({ ok: true, text: '# Hi' });
  });
  it('never writes a note that is gone (a late autosave)', () => {
    const { store, root } = tmpStore();
    expect(store.write('ws-a', 'x.md', 'a').ok).toBe(false);
    expect(existsSync(join(root, 'notes', 'ws-a', 'x.md'))).toBe(false);
  });
  it('refuses bad names and ids before touching a path', () => {
    const { store } = tmpStore();
    expect(() => store.read('ws-a', '../x.md')).toThrow();
    expect(() => store.list('../etc')).not.toThrow();
    expect(() => store.dir('../etc')).toThrow();
  });
  it('renames, refusing a clash but allowing a case-only change', () => {
    const { store } = tmpStore();
    store.create('ws-a');
    store.create('ws-a');
    expect(store.rename('ws-a', 'scratch-1.md', 'scratch-2')).toEqual({ ok: false, error: 'A note named “scratch-2.md” already exists here.' });
    expect(store.rename('ws-a', 'scratch-1.md', 'bad/name').ok).toBe(false);
    expect(store.rename('ws-a', 'scratch-1.md', 'Ideas')).toEqual({ ok: true, name: 'Ideas.md' });
    expect(store.rename('ws-a', 'Ideas.md', 'ideas.md')).toEqual({ ok: true, name: 'ideas.md' });
    expect(store.list('ws-a').map((n) => n.name)).toEqual(['ideas.md', 'scratch-2.md']);
  });
  it('copies and moves into another workspace with -2 on a clash', () => {
    const { store } = tmpStore();
    store.create('ws-a');
    store.write('ws-a', 'scratch-1.md', 'A');
    store.create('ws-b');
    expect(store.transfer('copy', 'ws-a', 'scratch-1.md', 'ws-b')).toEqual({ ok: true, name: 'scratch-1-2.md' });
    expect(store.read('ws-b', 'scratch-1-2.md')).toEqual({ ok: true, text: 'A' });
    expect(store.transfer('move', 'ws-a', 'scratch-1.md', 'ws-c')).toEqual({ ok: true, name: 'scratch-1.md' });
    expect(store.list('ws-a')).toEqual([]);
    expect(store.transfer('move', 'ws-b', 'scratch-1.md', 'ws-b').ok).toBe(false);
  });
  it('deletes to the trash, and a deleted workspace takes its folder there', async () => {
    const { store, trashed } = tmpStore();
    store.create('ws-a');
    store.create('ws-a');
    expect(await store.delete('ws-a', 'scratch-1.md')).toEqual({ ok: true });
    expect(store.list('ws-a').map((n) => n.name)).toEqual(['scratch-2.md']);
    await store.deleteWorkspace('ws-a');
    await store.deleteWorkspace('ws-never');
    expect(trashed.map((p) => basename(p))).toEqual(['scratch-1.md', 'ws-a']);
  });
  it('exports a copy; the note stays', () => {
    const { store, root } = tmpStore();
    store.create('ws-a');
    store.write('ws-a', 'scratch-1.md', '# Out');
    const target = join(root, 'out.md');
    expect(store.exportTo('ws-a', 'scratch-1.md', target)).toEqual({ ok: true });
    expect(readFileSync(target, 'utf8')).toBe('# Out');
    writeFileSync(target, 'changed');
    expect(store.read('ws-a', 'scratch-1.md')).toEqual({ ok: true, text: '# Out' });
  });
});
