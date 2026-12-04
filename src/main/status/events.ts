import { posix } from 'node:path';
import { hfs } from '../host/fs';

const join = posix.join;
import { z } from 'zod';

/** The hook line written by the app's own handler (resources/hooks/anubis-events.py); only the fields the app uses. */
export const EventSchema = z
  .object({
    ts: z.string().max(40),
    event: z.string().max(40),
    session_id: z.string().max(100),
    notification_type: z.string().max(60).nullable().optional(),
  })
  .strip();
export type HookEvent = z.infer<typeof EventSchema>;

/** The events log folder (a shell path): `events` under the app's state folder (see Host.appDirs). */
export function eventsDirOf(stateDir: string): string {
  return join(stateDir, 'events');
}

export function eventsFile(dir: string, d: Date): string {
  const ym = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  return join(dir, `events-${ym}.jsonl`);
}

const MAX_BACKLOG = 1024 * 1024;

/**
 * Tails the app's events log by byte offset. Copes with a missing file (reports `available:
 * false`), a truncated or replaced file (starts over), a partial last line (kept until its newline),
 * and a month rollover (switches to the new month's file, keeping what it learned).
 */
export class EventsTailer {
  private file: string | null = null;
  private offset = 0;
  private partial = '';
  private ino = -1;
  readonly last = new Map<string, HookEvent>();
  /** Sessions with a `Stop` event (a turn ended), so a later Notification does not hide it. */
  readonly stopped = new Set<string>();
  available = false;

  constructor(
    private readonly dir: () => string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Reads whatever is new (asynchronously). Resolves true when any session's last event changed. */
  async poll(): Promise<boolean> {
    const file = eventsFile(this.dir(), this.now());
    if (file !== this.file) {
      this.file = file;
      this.offset = 0;
      this.partial = '';
      this.ino = -1;
    }
    let size: number;
    let ino: number;
    try {
      const st = await hfs.statAsync(file);
      size = st.size;
      ino = st.ino;
    } catch {
      // A new month's file may not exist yet: keep what we know from the previous month.
      this.available = this.last.size > 0 && (await this.dirExists());
      return false;
    }
    this.available = true;
    if (ino !== this.ino || size < this.offset) {
      this.ino = ino;
      this.offset = Math.max(0, size - MAX_BACKLOG);
      this.partial = '';
      if (this.offset > 0) this.partial = '\u0000skip'; // drop the first, cut line
    }
    if (size === this.offset) return false;
    const len = Math.min(size - this.offset, 8 * MAX_BACKLOG);
    const buf = Buffer.alloc(len);
    const fh = await hfs.openAsync(file);
    try {
      await fh.read(buf, 0, len, this.offset);
    } finally {
      await fh.close();
    }
    this.offset += len;
    const text = this.partial + buf.toString('utf8');
    const lines = text.split('\n');
    this.partial = lines.pop() ?? '';
    let changed = false;
    for (const [i, line] of lines.entries()) {
      if (i === 0 && line.startsWith('\u0000skip')) continue;
      if (!line.trim()) continue;
      try {
        const p = EventSchema.safeParse(JSON.parse(line));
        if (p.success) {
          this.last.set(p.data.session_id, p.data);
          if (p.data.event === 'Stop') this.stopped.add(p.data.session_id);
          changed = true;
        }
      } catch {
        // a malformed line is skipped
      }
    }
    return changed;
  }

  private async dirExists(): Promise<boolean> {
    try {
      return (await hfs.statAsync(this.dir())).isDirectory();
    } catch {
      return false;
    }
  }
}
