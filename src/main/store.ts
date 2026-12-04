import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, posix } from 'node:path';
import { makePersistedStateSchema, type PersistedState, type RootDefaults } from '../shared/state';
import { log, errText } from './log';

/** The default dev and META folders under a home directory (main passes the shell's home; see Host). */
export function defaultRoots(home: string = homedir()): RootDefaults {
  return { devRoot: posix.join(home, 'dev'), metaRoot: posix.join(home, 'dev', 'orchestrator') };
}

let tmpSeq = 0;
function tmpName(file: string): string {
  return `${file}.${process.pid}.${Date.now()}.${++tmpSeq}.tmp`;
}

/** Write `data` to `file` atomically: temp file in the same directory, fsync, rename. */
export function atomicWrite(file: string, data: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = tmpName(file);
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export function freshState(defaults: RootDefaults = defaultRoots()): PersistedState {
  return makePersistedStateSchema(defaults).parse({ version: 1 });
}

/** Reads state.json. A missing file gives a fresh state; a broken one is kept aside and replaced. */
export function loadState(file: string, defaults: RootDefaults = defaultRoots()): PersistedState {
  if (!existsSync(file)) return freshState(defaults);
  try {
    const parsed = makePersistedStateSchema(defaults).safeParse(JSON.parse(readFileSync(file, 'utf8')));
    if (parsed.success) return parsed.data;
    log('warn', 'state.json did not parse; starting fresh');
  } catch (err) {
    log('warn', 'state.json unreadable; starting fresh', { err: errText(err) });
  }
  try {
    renameSync(file, `${file}.broken-${Date.now()}`);
  } catch {
    // ignore
  }
  return freshState(defaults);
}

type StoreOptions = { defaults?: RootDefaults; writeDelayMs?: number };

/**
 * state.json in memory, written in the background. Updates apply at once; the file is written once per burst of
 * updates (`writeDelayMs`), off the main thread except for the final rename. `flushNow()` writes synchronously (quit,
 * secrets); a background write that finishes after it is dropped, so an older state never replaces a newer one.
 */
export class Store {
  private state: PersistedState;
  private readonly schema: ReturnType<typeof makePersistedStateSchema>;
  private readonly writeDelayMs: number;
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<void> = Promise.resolve();
  /** Bumped on every write started; a background write renames only if it is still the newest. */
  private seq = 0;

  constructor(
    private readonly file: string,
    opts: StoreOptions = {},
  ) {
    const defaults = opts.defaults ?? defaultRoots();
    this.schema = makePersistedStateSchema(defaults);
    this.writeDelayMs = opts.writeDelayMs ?? 250;
    this.state = loadState(file, defaults);
  }

  get(): PersistedState {
    return this.state;
  }

  /** `flush`: write before returning (for changes that must not be lost, such as the stored token). */
  update(fn: (s: PersistedState) => PersistedState, opts: { flush?: boolean } = {}): PersistedState {
    const next = this.schema.parse(fn(structuredClone(this.state)));
    this.state = next;
    if (opts.flush) this.flushNow();
    else this.schedule();
    return next;
  }

  private schedule(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.writeInBackground();
    }, this.writeDelayMs);
    this.timer.unref?.();
  }

  private writeInBackground(): void {
    const seq = ++this.seq;
    const data = JSON.stringify(this.state, null, 1);
    this.chain = this.chain.then(async () => {
      const tmp = tmpName(this.file);
      try {
        mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
        const fh = await open(tmp, 'w', 0o600);
        try {
          await fh.writeFile(data);
          await fh.sync();
        } finally {
          await fh.close();
        }
        // Synchronous, so no flushNow() can run between the check and the rename.
        if (seq === this.seq) renameSync(tmp, this.file);
        else unlinkSync(tmp);
      } catch (err) {
        log('error', 'state.json write failed', { err: errText(err) });
        try {
          unlinkSync(tmp);
        } catch {
          // already gone
        }
      }
    });
  }

  /** Writes now, synchronously, and cancels a pending background write. */
  flushNow(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.seq++;
    try {
      atomicWrite(this.file, JSON.stringify(this.state, null, 1));
    } catch (err) {
      log('error', 'state.json write failed', { err: errText(err) });
    }
  }

  /** Resolves when every background write started so far is done (tests, quit). */
  settled(): Promise<void> {
    return this.chain;
  }
}
