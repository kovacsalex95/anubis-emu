import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadState } from '../../src/main/store';
import { mergeLayout, publicState } from '../../src/main/stateMerge';
import { PersistedStateSchema } from '../../src/shared/state';
import { DEFAULT_SIZE, initialSize, MIN_SIZE, SizeSaver, sizeToSave, type Size, type Timers, type WindowFacts } from '../../src/shared/windowSize';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const BIG = { width: 2560, height: 1440 };

describe('initialSize', () => {
  it('opens at today’s 1400 × 900 when nothing is stored', () => {
    expect(initialSize(undefined, BIG)).toEqual(DEFAULT_SIZE);
  });

  it('opens at the stored size when it fits', () => {
    expect(initialSize({ width: 1720, height: 1010 }, BIG)).toEqual({ width: 1720, height: 1010 });
  });

  it('clamps a size saved on a larger monitor to the work area', () => {
    expect(initialSize({ width: 3000, height: 2000 }, { width: 1920, height: 1050 })).toEqual({ width: 1920, height: 1050 });
    expect(initialSize(undefined, { width: 1366, height: 728 })).toEqual({ width: 1366, height: 728 });
  });

  it('keeps the minimum', () => {
    expect(initialSize({ width: 100, height: 50 }, BIG)).toEqual(MIN_SIZE);
  });

  it('lets a work area smaller than the minimum win, so the window always fits', () => {
    expect(initialSize({ width: 100, height: 50 }, { width: 600, height: 400 })).toEqual({ width: 600, height: 400 });
  });

  it('rounds fractional sizes and work areas', () => {
    expect(initialSize({ width: 1000.6, height: 700.2 }, { width: 1500.9, height: 900.9 })).toEqual({ width: 1001, height: 700 });
  });
});

const normal = (size: Size): WindowFacts => ({ maximized: false, fullScreen: false, minimized: false, size });

describe('sizeToSave', () => {
  it('saves a normal window’s size', () => {
    expect(sizeToSave(normal({ width: 1200, height: 800 }), undefined)).toEqual({ width: 1200, height: 800 });
  });

  it('keeps the last normal size while maximized, full screen or minimized', () => {
    const s = { width: 1920, height: 1050 };
    expect(sizeToSave({ ...normal(s), maximized: true }, { width: 1200, height: 800 })).toBeNull();
    expect(sizeToSave({ ...normal(s), fullScreen: true }, undefined)).toBeNull();
    expect(sizeToSave({ ...normal(s), minimized: true }, undefined)).toBeNull();
  });

  it('writes nothing when the size has not changed', () => {
    expect(sizeToSave(normal({ width: 1200, height: 800 }), { width: 1200, height: 800 })).toBeNull();
  });

  it('never stores an empty size', () => {
    expect(sizeToSave(normal({ width: 0, height: 800 }), undefined)).toBeNull();
  });

  it('stores only the size, never a position', () => {
    const facts = { ...normal({ width: 1200, height: 800 }), x: 10, y: 20 } as WindowFacts;
    expect(Object.keys(sizeToSave(facts, undefined)!).sort()).toEqual(['height', 'width']);
  });
});

/** Manual timers: `run()` fires the pending one. */
function manualTimers(): Timers & { run: () => void; pending: () => number } {
  let next: { fn: () => void; id: number } | null = null;
  let seq = 0;
  return {
    set: (fn) => {
      next = { fn, id: ++seq };
      return next.id;
    },
    clear: (id) => {
      if (next?.id === id) next = null;
    },
    run: () => {
      const n = next;
      next = null;
      n?.fn();
    },
    pending: () => (next ? 1 : 0),
  };
}

describe('SizeSaver', () => {
  function setup(facts: WindowFacts | null) {
    const timers = manualTimers();
    let stored: Size | undefined;
    const saved: Size[] = [];
    const cur = { facts };
    const saver = new SizeSaver(
      () => cur.facts,
      () => stored,
      (s) => {
        stored = s;
        saved.push(s);
      },
      timers,
    );
    return { saver, timers, saved, cur };
  }

  it('saves once after a burst of resize events settles, with the last size', () => {
    const { saver, timers, saved, cur } = setup(normal({ width: 1000, height: 700 }));
    saver.resized();
    saver.resized();
    cur.facts = normal({ width: 1100, height: 750 });
    saver.resized();
    expect(saved).toEqual([]);
    expect(timers.pending()).toBe(1);
    timers.run();
    expect(saved).toEqual([{ width: 1100, height: 750 }]);
  });

  it('flushes a pending size when the window closes, and does nothing without one', () => {
    const { saver, timers, saved } = setup(normal({ width: 1000, height: 700 }));
    saver.flush();
    expect(saved).toEqual([]);
    saver.resized();
    saver.flush();
    expect(saved).toEqual([{ width: 1000, height: 700 }]);
    expect(timers.pending()).toBe(0);
  });

  it('keeps the normal size when the window was maximized', () => {
    const { saver, timers, saved, cur } = setup(normal({ width: 1000, height: 700 }));
    saver.resized();
    timers.run();
    cur.facts = { ...normal({ width: 2560, height: 1400 }), maximized: true };
    saver.resized();
    timers.run();
    expect(saved).toEqual([{ width: 1000, height: 700 }]);
  });

  it('saves nothing for a window that is gone', () => {
    const { saver, timers, saved } = setup(null);
    saver.resized();
    timers.run();
    expect(saved).toEqual([]);
  });
});

describe('windowSize in state.json', () => {
  const OLD = {
    version: 1,
    tabs: [{ id: 't-1', title: 'Main', color: 'blue' }],
    windows: [{ id: 'w-1', tabId: 't-1', title: 'shell 1', kind: 'shell', cwd: '/home/you/dev' }],
    activeTabId: 't-1',
    settings: { workspaceRoots: ['/home/you/dev'] },
  };

  it('loads an older file with nothing lost and no size', () => {
    const dir = mkdtempSync(join(tmpdir(), 'winsize-'));
    const file = join(dir, 'state.json');
    writeFileSync(file, JSON.stringify(OLD));
    const s = loadState(file);
    expect(s.windowSize).toBeUndefined();
    expect(s.tabs.map((t) => t.id)).toEqual(['t-1']);
    expect(s.windows.map((w) => [w.id, w.cwd])).toEqual([['w-1', '/home/you/dev']]);
    expect(s.settings.workspaceRoots).toEqual(['/home/you/dev']);
  });

  it('keeps a stored size and drops a bad one without losing the rest', () => {
    expect(PersistedStateSchema.parse({ ...OLD, windowSize: { width: 1200, height: 800 } }).windowSize).toEqual({ width: 1200, height: 800 });
    const bad = PersistedStateSchema.parse({ ...OLD, windowSize: { width: 'wide', height: -1 } });
    expect(bad.windowSize).toBeUndefined();
    expect(bad.tabs).toHaveLength(1);
  });

  it('drops a stored position', () => {
    const s = PersistedStateSchema.parse({ ...OLD, windowSize: { width: 1200, height: 800, x: 5, y: 6 } });
    expect(s.windowSize).toEqual({ width: 1200, height: 800 });
  });

  it('is main’s: the page never sees it and a layout save cannot change it', () => {
    const s = PersistedStateSchema.parse({ ...OLD, windowSize: { width: 1200, height: 800 } });
    expect('windowSize' in publicState(s, '/home/you')).toBe(false);
    const save = { tabs: s.tabs, windows: s.windows, activeTabId: 't-1', windowSize: { width: 1, height: 1 } } as Parameters<typeof mergeLayout>[1];
    expect(mergeLayout(s, save).windowSize).toEqual({ width: 1200, height: 800 });
  });
});
