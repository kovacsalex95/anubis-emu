import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeLayout } from '../../src/main/stateMerge';
import { atomicWrite, freshState, loadState } from '../../src/main/store';
import type { PersistedState } from '../../src/shared/state';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const SID = '6f1c2b0e-1111-4222-8333-944455556666';

function withClaude(): PersistedState {
  const s = freshState();
  s.tabs = [{ id: 't-1', title: 'A', color: 'blue' }];
  s.windows = [
    {
      id: 'w-1', tabId: 't-1', title: 'PROJ-1 · orch', kind: 'claude', cwd: '/home/a',
      claude: { sessionId: SID, name: 'PROJ-1 · orch', lastLaunch: { cwd: '/home/a', name: 'PROJ-1 · orch' }, startedAt: 'x' },
    },
  ];
  return s;
}

describe('mergeLayout', () => {
  it('keeps main’s kind and claude info, takes the page’s name and colour', () => {
    const next = mergeLayout(withClaude(), {
      tabs: [{ id: 't-1', title: 'A', color: 'red' }],
      windows: [{ id: 'w-1', tabId: 't-1', title: 'new name', cwd: '/elsewhere', color: 'green', kind: 'shell' }],
      activeTabId: 't-1',
    });
    expect(next.windows[0]?.kind).toBe('claude');
    expect(next.windows[0]?.claude?.sessionId).toBe(SID);
    expect(next.windows[0]?.cwd).toBe('/home/a');
    expect(next.windows[0]?.title).toBe('new name');
    expect(next.windows[0]?.color).toBe('green');
  });
  it('makes new windows shells and drops windows of unknown tabs and duplicates', () => {
    const next = mergeLayout(freshState(), {
      tabs: [{ id: 't-1', title: 'A', color: 'red' }],
      windows: [
        { id: 'w-1', tabId: 't-1', title: 'x', cwd: '/h', kind: 'claude' },
        { id: 'w-1', tabId: 't-1', title: 'dup', cwd: '/h' },
        { id: 'w-2', tabId: 't-9', title: 'orphan', cwd: '/h' },
      ],
      activeTabId: 't-9',
    });
    expect(next.windows).toHaveLength(1);
    expect(next.windows[0]?.kind).toBe('shell');
    expect(next.windows[0]?.claude).toBeUndefined();
    expect(next.activeTabId).toBe('t-1');
  });
  it('never touches secrets', () => {
    const cur = freshState();
    cur.secrets.jiraToken = 'cipher';
    const next = mergeLayout(cur, { tabs: [], windows: [], activeTabId: null });
    expect(next.secrets.jiraToken).toBe('cipher');
  });
});

describe('state.json', () => {
  it('writes atomically and leaves no temp file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-state-'));
    const file = join(dir, 'state.json');
    atomicWrite(file, '{"a":1}');
    atomicWrite(file, '{"a":2}');
    expect(readFileSync(file, 'utf8')).toBe('{"a":2}');
    expect(readdirSync(dir)).toEqual(['state.json']);
  });
  it('starts fresh and keeps a broken file aside', () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-state-'));
    const file = join(dir, 'state.json');
    writeFileSync(file, '{not json');
    expect(loadState(file).tabs).toEqual([]);
    expect(readdirSync(dir).some((f) => f.startsWith('state.json.broken-'))).toBe(true);
  });
  it('fills defaults, including auto as the launch permission mode', () => {
    expect(freshState().settings.defaultPermissionMode).toBe('auto');
    expect(freshState().settings.autoEnter).toBe(false);
  });
});
