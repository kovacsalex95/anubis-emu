import { describe, expect, it } from 'vitest';
import { mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ParseCache, specOf } from '../../src/main/launchFiles';

describe('ParseCache', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'pcache-')), 'a.launch.json');
  writeFileSync(file, '{}');
  let now = 0;
  let reads = 0;
  const cache = new ParseCache<number>(30_000, () => now);
  const get = (sig = 's') => cache.get(file, sig, () => ++reads);

  it('reuses an unchanged file', () => {
    expect(get()).toBe(1);
    expect(get()).toBe(1);
    expect(reads).toBe(1);
  });
  it('re-reads after a change of the file, of the settings, or after the TTL', () => {
    utimesSync(file, new Date(), new Date(Date.now() + 5000));
    expect(get()).toBe(2);
    expect(get('other settings')).toBe(3);
    now += 30_001;
    expect(get('other settings')).toBe(4);
  });
  it('forgets files no longer listed, and reads a missing file every time', () => {
    cache.keepOnly([]);
    expect(get('other settings')).toBe(5);
    const gone = join(tmpdir(), 'no-such-launch-file.json');
    expect(cache.get(gone, 's', () => -1)).toBe(-1);
  });
});

describe('specOf', () => {
  it('drops empty optional parts', () => {
    expect(specOf({ cwd: '/a', name: 'n', promptPath: null, worktree: null, permissionMode: 'plan' })).toEqual({ cwd: '/a', name: 'n', permissionMode: 'plan' });
  });
});
