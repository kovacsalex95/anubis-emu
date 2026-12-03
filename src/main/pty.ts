import { MessageChannelMain, type MessagePortMain } from 'electron';
import * as nodePty from 'node-pty';
import { sanitizeEnv } from './env';
import { log, errText } from './log';

export type PtyMessage = { t: 'd'; d: string } | { t: 'x'; code: number; signal: number | null };

type Entry = {
  pty: nodePty.IPty;
  port: MessagePortMain;
  firstOutput: Promise<void>;
  pending: string;
  flushTimer: NodeJS.Timeout | null;
};

const FLUSH_MS = 8;

/** One login shell per window. Output goes over a MessagePort per window. */
export class PtyManager {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly onExit: (winId: string, code: number) => void = () => {}) {}

  has(winId: string): boolean {
    return this.entries.has(winId);
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  pid(winId: string): number | undefined {
    return this.entries.get(winId)?.pty.pid;
  }

  /** Waits until the window has a shell (the page opens it when the panel mounts). */
  async waitOpen(winId: string, timeoutMs: number): Promise<boolean> {
    const end = Date.now() + timeoutMs;
    while (!this.entries.has(winId)) {
      if (Date.now() > end) return false;
      await new Promise((r) => setTimeout(r, 50));
    }
    return true;
  }

  /** Resolves at the shell's first output, or after `timeoutMs`, whichever comes first. */
  async whenReady(winId: string, timeoutMs = 1500): Promise<void> {
    const e = this.entries.get(winId);
    if (!e) return;
    await Promise.race([e.firstOutput, new Promise((r) => setTimeout(r, timeoutMs))]);
  }

  /** Spawns `$SHELL -l` in cwd. Returns the renderer's end of the output port. */
  open(winId: string, cwd: string, cols: number, rows: number): MessagePortMain {
    if (this.entries.has(winId)) throw new Error('window already has a shell');
    const shell = process.env.SHELL && process.env.SHELL.startsWith('/') ? process.env.SHELL : '/bin/bash';
    const pty = nodePty.spawn(shell, ['-l'], {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: sanitizeEnv(process.env),
    });
    const { port1, port2 } = new MessageChannelMain();
    let markReady: () => void = () => {};
    const firstOutput = new Promise<void>((r) => (markReady = r));
    const entry: Entry = { pty, port: port1, firstOutput, pending: '', flushTimer: null };
    this.entries.set(winId, entry);

    pty.onData((data) => {
      markReady();
      entry.pending += data;
      if (!entry.flushTimer) {
        entry.flushTimer = setTimeout(() => this.flush(entry), FLUSH_MS);
      }
    });
    pty.onExit(({ exitCode, signal }) => {
      this.flush(entry);
      const msg: PtyMessage = { t: 'x', code: exitCode, signal: signal ?? null };
      entry.port.postMessage(msg);
      entry.port.close();
      this.entries.delete(winId);
      log('info', 'shell exited', { winId, exitCode });
      this.onExit(winId, exitCode);
    });
    port1.start();
    log('info', 'shell opened', { winId, pid: pty.pid });
    return port2;
  }

  private flush(entry: Entry): void {
    if (entry.flushTimer) clearTimeout(entry.flushTimer);
    entry.flushTimer = null;
    if (!entry.pending) return;
    const msg: PtyMessage = { t: 'd', d: entry.pending };
    entry.pending = '';
    entry.port.postMessage(msg);
  }

  input(winId: string, data: string): void {
    const e = this.entries.get(winId);
    if (!e) throw new Error('unknown window');
    e.pty.write(data);
  }

  resize(winId: string, cols: number, rows: number): void {
    const e = this.entries.get(winId);
    if (!e) return;
    try {
      e.pty.resize(cols, rows);
    } catch (err) {
      log('warn', 'resize failed', { winId, err: errText(err) });
    }
  }

  /** SIGHUP, as when Konsole closes a tab. */
  close(winId: string): void {
    const e = this.entries.get(winId);
    if (!e) return;
    try {
      e.pty.kill('SIGHUP');
    } catch (err) {
      log('warn', 'kill failed', { winId, err: errText(err) });
    }
  }

  closeAll(): void {
    for (const id of this.ids()) this.close(id);
  }
}
