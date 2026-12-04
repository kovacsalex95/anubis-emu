import { describe, expect, it, vi } from 'vitest';
import { paletteFilter, paletteScore } from '../../src/shared/palette';
import { NotificationsPatchSchema } from '../../src/shared/state';
import { freshState, loadState } from '../../src/main/store';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const shown: { title: string; body: string }[] = [];
vi.mock('electron', () => ({
  Notification: class {
    static isSupported = () => true;
    constructor(private readonly o: { title: string; body: string }) {}
    on() {}
    show() {
      shown.push({ title: this.o.title, body: this.o.body });
    }
  },
  app: {},
  BrowserWindow: class {},
  dialog: {},
  shell: {},
}));
vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

describe('command palette matching', () => {
  it('matches letters in order, ignoring case', () => {
    expect(paletteScore('ns', 'New session')).not.toBeNull();
    expect(paletteScore('sn', 'New session')).not.toBeNull(); // s…n in "session"
    expect(paletteScore('xyz', 'New session')).toBeNull();
    expect(paletteScore('', 'anything')).toBe(0);
  });
  it('ranks word starts and close letters first, ties in order', () => {
    const items = ['Terminal: zoom in', 'Toggle the sidebar', 'New tab', 'Focus: PROJ-1 · orch'];
    expect(paletteFilter('tab', items, (s) => s)[0]).toBe('New tab');
    expect(paletteFilter('orch', items, (s) => s)).toEqual(['Focus: PROJ-1 · orch']);
    expect(paletteFilter('', items, (s) => s)).toEqual(items);
  });
});

describe('notifications setting', () => {
  it('an older state.json with one boolean keeps it for "needs you" and "finished"', () => {
    const dir = mkdtempSync(join(tmpdir(), 'notif-'));
    const file = join(dir, 'state.json');
    writeFileSync(file, JSON.stringify({ version: 1, settings: { notifications: false } }));
    expect(loadState(file).settings.notifications).toEqual({ needsYou: false, finished: false });
    expect(freshState().settings.notifications).toEqual({ needsYou: true, finished: false });
  });
  it('a patch may be a boolean or the object', () => {
    expect(NotificationsPatchSchema.parse(true)).toEqual({ needsYou: true, finished: true });
    expect(NotificationsPatchSchema.parse({ needsYou: true, finished: false })).toEqual({ needsYou: true, finished: false });
    expect(NotificationsPatchSchema.safeParse({ needsYou: true }).success).toBe(false);
  });
});

describe('Notifier', async () => {
  const { Notifier, FINISHED_THROTTLE_MS } = await import('../../src/main/app/lifecycle');
  const win = { id: 'w-1', tabId: 't-1', title: 'PROJ-1 · orch', kind: 'claude' as const, cwd: '/' };
  it('shows "finished" at most once per window per throttle window, and only when unfocused and enabled', () => {
    let now = 0;
    let focused = false;
    let settings = { needsYou: true, finished: true };
    const page = { isFocused: () => focused, reveal: () => {} };
    const n = new Notifier(page as never, () => settings, () => now);
    shown.length = 0;
    n.finished(win);
    n.finished(win);
    expect(shown).toEqual([{ title: 'PROJ-1 · orch', body: 'finished' }]);
    now += FINISHED_THROTTLE_MS;
    n.finished(win);
    expect(shown).toHaveLength(2);
    focused = true;
    now += FINISHED_THROTTLE_MS;
    n.finished(win);
    n.needsYou(win);
    expect(shown).toHaveLength(2);
    focused = false;
    settings = { needsYou: false, finished: false };
    now += FINISHED_THROTTLE_MS;
    n.finished(win);
    n.needsYou(win);
    expect(shown).toHaveLength(2);
  });
});
