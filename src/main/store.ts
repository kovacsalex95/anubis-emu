import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { PersistedStateSchema, type PersistedState } from '../shared/state';
import { log, errText } from './log';

/** Write `data` to `file` atomically: temp file in the same directory, fsync, rename. */
export function atomicWrite(file: string, data: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const fd = openSync(tmp, 'w', 0o600);
  try {
    writeSync(fd, data);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmp, file);
}

export function freshState(): PersistedState {
  return PersistedStateSchema.parse({ version: 1 });
}

/** Reads state.json. A missing file gives a fresh state; a broken one is kept aside and replaced. */
export function loadState(file: string): PersistedState {
  if (!existsSync(file)) return freshState();
  try {
    const parsed = PersistedStateSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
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
  return freshState();
}

export class Store {
  private state: PersistedState;

  constructor(private readonly file: string) {
    this.state = loadState(file);
  }

  get(): PersistedState {
    return this.state;
  }

  update(fn: (s: PersistedState) => PersistedState): PersistedState {
    const next = PersistedStateSchema.parse(fn(structuredClone(this.state)));
    this.state = next;
    this.flush();
    return next;
  }

  flush(): void {
    try {
      atomicWrite(this.file, JSON.stringify(this.state, null, 1));
    } catch (err) {
      log('error', 'state.json write failed', { err: errText(err) });
    }
  }
}
