import { describe, expect, it, vi } from 'vitest';
import type { IPty } from 'node-pty';
import type { Host } from '../../src/main/host/types';

vi.mock('electron', () => {
  class Port {
    start() {}
    close() {}
    postMessage() {}
  }
  return { MessageChannelMain: class { port1 = new Port(); port2 = new Port(); } };
});
vi.mock('../../src/main/log', () => ({ log: () => {}, errText: (e: unknown) => String(e) }));

const { PtyManager } = await import('../../src/main/pty');

/** A pty that records what is done to it; `exit()` is the shell ending. */
function fakePty() {
  const calls: string[] = [];
  let onExit: (e: { exitCode: number; signal?: number }) => void = () => {};
  const pty = {
    pid: 42,
    process: 'bash',
    onData: () => ({ dispose() {} }),
    onExit: (cb: typeof onExit) => ((onExit = cb), { dispose() {} }),
    write: (d: string) => calls.push(`write ${d}`),
    resize: (c: number, r: number) => calls.push(`resize ${c}x${r}`),
    kill: () => calls.push('kill'),
  } as unknown as IPty;
  return { pty, calls, exit: () => onExit({ exitCode: 0 }) };
}

// Closing a window sends `pty:close` (its terminal) and `windows:close` (the window): on Windows a second kill of a
// ConPTY, or a resize or write after the kill, corrupts the heap and the whole app dies.
describe('closing a shell', () => {
  it('kills it once, and nothing touches it until it has exited', () => {
    const f = fakePty();
    const host = { spawnShell: () => ({ pty: f.pty, shell: '/bin/bash' }), closeShell: (p: IPty) => p.kill() } as unknown as Host;
    const ptys = new PtyManager(() => host);
    ptys.open('w-a', '/home/you', 80, 24);
    ptys.resize('w-a', 100, 30);
    ptys.input('w-a', 'ls\r');
    ptys.close('w-a');
    ptys.close('w-a');
    ptys.resize('w-a', 120, 40);
    ptys.input('w-a', 'more\r');
    expect(f.calls).toEqual(['resize 100x30', 'write ls\r', 'kill']);
    expect(ptys.has('w-a')).toBe(true);

    // Once it has exited, the window can get a new shell.
    f.exit();
    expect(ptys.has('w-a')).toBe(false);
    ptys.close('w-a');
    expect(f.calls.filter((c) => c === 'kill')).toHaveLength(1);
  });
});
