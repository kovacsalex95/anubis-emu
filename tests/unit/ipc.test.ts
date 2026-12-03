import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { IpcMainInvokeEvent } from 'electron';
import { makeHandle, makeSenderCheck } from '../../src/main/ipc';

vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

const APP = 'file:///opt/anubis/out/renderer/index.html';

function setup() {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const handle = makeHandle({ handle: (c, l) => handlers.set(c, l) }, makeSenderCheck((u) => u === APP));
  const fn = vi.fn((id: string, n: number) => `${id}:${n}`);
  handle('t:call', [z.string().regex(/^w-[a-z]+$/), z.number().int()], fn);
  const call = (frame: unknown, ...args: unknown[]) =>
    Promise.resolve().then(() => handlers.get('t:call')!({ senderFrame: frame } as IpcMainInvokeEvent, ...args));
  return { call, fn };
}

describe('IPC guard', () => {
  it('runs a valid call from the app frame', async () => {
    const { call, fn } = setup();
    await expect(call({ url: APP, parent: null }, 'w-abc', 3)).resolves.toBe('w-abc:3');
    expect(fn).toHaveBeenCalledOnce();
  });
  it.each([
    ['another origin', { url: 'https://evil.example/', parent: null }],
    ['another file', { url: 'file:///tmp/evil.html', parent: null }],
    ['a subframe', { url: APP, parent: {} }],
    ['no frame', null],
  ])('refuses a call from %s', async (_label, frame) => {
    const { call, fn } = setup();
    await expect(call(frame, 'w-abc', 3)).rejects.toThrow('refused: sender');
    expect(fn).not.toHaveBeenCalled();
  });
  it.each([
    ['a bad id', ['W-ABC', 3]],
    ['a missing argument', ['w-abc']],
    ['an extra argument', ['w-abc', 3, 'x']],
    ['a wrong type', ['w-abc', '3']],
  ])('refuses %s', async (_label, args) => {
    const { call, fn } = setup();
    await expect(call({ url: APP, parent: null }, ...args)).rejects.toThrow('refused: arguments');
    expect(fn).not.toHaveBeenCalled();
  });
});
