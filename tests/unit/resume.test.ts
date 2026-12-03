import { describe, expect, it } from 'vitest';
import { canResume, resumeSpec } from '../../src/shared/resume';
import { buildCommand } from '../../src/main/launch/command';
import type { Win } from '../../src/shared/state';

const SID = '6f1c2b3a-1111-4222-8333-444455556666';
const base: Win = {
  id: 'w-1',
  tabId: 't-1',
  title: 'PROJ-1 · orch',
  kind: 'claude',
  cwd: '/home/user/dev/repo',
  claude: {
    sessionId: SID,
    name: 'PROJ-1 · orch',
    lastLaunch: { cwd: '/home/user/dev/repo', name: 'PROJ-1 · orch', promptPath: '/p/x.md', worktree: 'wt', permissionMode: 'plan' },
    startedAt: '2026-12-03T10:00:00Z',
    seen: true,
    talked: true,
  },
};

describe('canResume', () => {
  it('offers Resume for a seen session that is not running, in a live shell', () => {
    expect(canResume(base, { status: 'exited', since: 0 }, false)).toBe(true);
  });
  it('not while the session runs or waits', () => {
    for (const status of ['busy', 'idle', 'needs-you', 'starting', 'unknown'] as const) {
      expect(canResume(base, { status, since: 0 }, false)).toBe(false);
    }
  });
  it('not when the shell has exited, the session was never seen, or it is a plain shell', () => {
    expect(canResume(base, { status: 'exited', since: 0 }, true)).toBe(false);
    expect(canResume({ ...base, claude: { ...base.claude!, seen: false } }, { status: 'exited', since: 0 }, false)).toBe(false);
    const { claude: _c, ...shell } = base;
    expect(canResume({ ...shell, kind: 'shell' }, { status: 'shell', since: 0 }, false)).toBe(false);
  });
});

describe('canResume: an empty session', () => {
  it('not when claude ran but no turn did (no conversation exists to resume)', () => {
    const { talked: _t, ...noTurn } = base.claude!;
    expect(canResume({ ...base, claude: noTurn }, { status: 'exited', since: 0 }, false)).toBe(false);
    expect(canResume({ ...base, claude: { ...noTurn, talked: false } }, { status: 'exited', since: 0 }, false)).toBe(false);
  });
});

describe('resumeSpec', () => {
  it('resumes the stored session id with the window name and the last permission mode', () => {
    const spec = resumeSpec(base)!;
    expect(spec).toEqual({ cwd: base.cwd, name: 'PROJ-1 · orch', resume: SID, permissionMode: 'plan' });
    expect(buildCommand(spec, SID)).toBe(`claude --resume ${SID} -n 'PROJ-1 · orch' --permission-mode plan`);
  });
  it('uses a renamed window title, and falls back to the session name when the title does not fit', () => {
    expect(resumeSpec({ ...base, title: 'renamed' })!.name).toBe('renamed');
    expect(resumeSpec({ ...base, title: "it's bad" })!.name).toBe('PROJ-1 · orch');
  });
  it('default mode types no flag', () => {
    const w = { ...base, claude: { ...base.claude!, lastLaunch: { ...base.claude!.lastLaunch, permissionMode: 'default' as const } } };
    expect(buildCommand(resumeSpec(w)!, SID)).toBe(`claude --resume ${SID} -n 'PROJ-1 · orch'`);
  });
});
