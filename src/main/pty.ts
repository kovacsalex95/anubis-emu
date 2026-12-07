import { MessageChannelMain, type MessagePortMain } from 'electron';
import type { IPty } from 'node-pty';
import { host as currentHost, type Host } from './host';
import { shellFamily, type ShellFamily } from './launch/quote';
import { log, errText } from './log';

export type PtyMessage = { t: 'd'; d: string } | { t: 'x'; code: number; signal: number | null };

type Entry = {
  pty: IPty;
  /** The shell's path, and the quoting family of the lines typed into it (null: not a shell we can type into). */
  shell: string;
  family: ShellFamily | null;
  port: MessagePortMain;
  firstOutput: Promise<void>;
  pending: string;
  flushTimer: NodeJS.Timeout | null;
  /**
   * Set once the shell was told to end; the entry stays until it has exited. Nothing touches the pty after that: on
   * Windows a second kill, or a resize or write to a ConPTY being torn down, corrupts the heap and the app dies
   * (closing a window sends both `pty:close` and `windows:close`).
   */
  closing?: true;
};

const FLUSH_MS = 8;

/** One login shell per window (started by the Host). Output goes over a MessagePort per window. */
export class PtyManager {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly host: () => Host = currentHost) {}

  has(winId: string): boolean {
    return this.entries.has(winId);
  }

  ids(): string[] {
    return [...this.entries.keys()];
  }

  /** The shell's pid in the shell's world (on Windows: the Linux pid, once the status engine has seen it). */
  pid(winId: string): number | undefined {
    const e = this.entries.get(winId);
    return e ? this.host().shellPid(winId, e.pty) : undefined;
  }

  /** The shell's current folder (a shell path), or null when the window has no shell or it cannot be read. */
  async liveCwd(winId: string): Promise<string | null> {
    const e = this.entries.get(winId);
    return e ? this.host().liveCwd(winId, e.pty) : null;
  }

  /** `liveCwd` for several windows, in one process at most; null for one with no shell or an unreadable folder. */
  async liveCwds(winIds: readonly string[]): Promise<Map<string, string | null>> {
    const shells = winIds.flatMap((winId) => {
      const e = this.entries.get(winId);
      return e ? [{ winId, pty: e.pty }] : [];
    });
    const res = shells.length ? await this.host().liveCwds(shells) : new Map<string, string | null>();
    return new Map(winIds.map((id) => [id, res.get(id) ?? null]));
  }

  /** The quoting family of the window's shell; undefined when it has none. */
  family(winId: string): ShellFamily | null | undefined {
    const e = this.entries.get(winId);
    return e ? e.family : undefined;
  }

  /**
   * True when the shell sits at its prompt: it is the terminal's foreground process group (a background job such
   * as `sleep 100 &` does not count).
   */
  async isIdle(winId: string): Promise<boolean> {
    const e = this.entries.get(winId);
    if (!e) return false;
    return this.host().isShellIdle(winId, e.pty, e.shell);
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

  /** Starts the window's login shell in cwd (a shell path). Returns the renderer's end of the output port. */
  open(winId: string, cwd: string, cols: number, rows: number): MessagePortMain {
    if (this.entries.has(winId)) throw new Error('window already has a shell');
    const { pty, shell } = this.host().spawnShell({ winId, cwd, cols, rows });
    const { port1, port2 } = new MessageChannelMain();
    let markReady: () => void = () => {};
    const firstOutput = new Promise<void>((r) => (markReady = r));
    const entry: Entry = { pty, shell, family: shellFamily(shell), port: port1, firstOutput, pending: '', flushTimer: null };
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
    if (e.closing) return;
    e.pty.write(data);
  }

  resize(winId: string, cols: number, rows: number): void {
    const e = this.entries.get(winId);
    if (!e || e.closing) return;
    try {
      e.pty.resize(cols, rows);
    } catch (err) {
      log('warn', 'resize failed', { winId, err: errText(err) });
    }
  }

  /** Ends the shell as a terminal closing its tab does (SIGHUP; on Windows, ends `wsl.exe`). */
  close(winId: string): void {
    const e = this.entries.get(winId);
    // Once only, whoever asks (the page's terminal and the window's close both do).
    if (!e || e.closing) return;
    e.closing = true;
    try {
      this.host().closeShell(e.pty);
    } catch (err) {
      log('warn', 'kill failed', { winId, err: errText(err) });
    }
  }

  closeAll(): void {
    for (const id of this.ids()) this.close(id);
  }
}
