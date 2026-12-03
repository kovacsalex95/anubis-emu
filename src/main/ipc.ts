import type { IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import { log } from './log';

/**
 * A handler runs only when
 *   - the sender is the app's own top-level frame (its URL passes `isAppUrl`), and
 *   - its arguments parse against the handler's zod tuple.
 * A refused call throws a short, fixed message: never the arguments themselves.
 */
export type SenderCheck = (event: Pick<IpcMainInvokeEvent, 'senderFrame'>) => boolean;

export function makeSenderCheck(isAppUrl: (url: string) => boolean): SenderCheck {
  return (event) => {
    const frame = event.senderFrame;
    if (!frame) return false;
    if (frame.parent !== null) return false;
    return isAppUrl(frame.url);
  };
}

export class IpcRefused extends Error {
  constructor(reason: 'sender' | 'arguments' | 'state') {
    super(`refused: ${reason}`);
    this.name = 'IpcRefused';
  }
}

export type Registrar = {
  handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown): void;
};

export function makeHandle(registrar: Registrar, check: SenderCheck) {
  return function handle<A extends [z.ZodType, ...z.ZodType[]] | []>(
    channel: string,
    args: A,
    fn: (...parsed: { [K in keyof A]: A[K] extends z.ZodType ? z.infer<A[K]> : never }) => unknown,
  ): void {
    const schema = z.tuple(args as never);
    registrar.handle(channel, async (event, ...raw) => {
      if (!check(event)) {
        log('warn', 'ipc refused', { channel, reason: 'sender' });
        throw new IpcRefused('sender');
      }
      const parsed = schema.safeParse(raw);
      if (!parsed.success) {
        log('warn', 'ipc refused', { channel, reason: 'arguments' });
        throw new IpcRefused('arguments');
      }
      return fn(...(parsed.data as never));
    });
  };
}
