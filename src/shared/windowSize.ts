import { z } from 'zod';

/**
 * The app window's remembered size (decisions.md "The window's size is remembered, not its place"). Pure: main reads
 * the window and the display and passes plain numbers in.
 */

/** Today's size, used when nothing is stored. */
export const DEFAULT_SIZE = { width: 1400, height: 900 } as const;
/** Smaller than this the Sessions tree and a pane no longer fit side by side. */
export const MIN_SIZE = { width: 640, height: 420 } as const;
/** Wait this long after the last resize event before storing the size (a drag fires dozens). */
export const SAVE_DELAY_MS = 500;

export type Size = { width: number; height: number };

/** Stored in state.json as `windowSize`. Only the size: the window manager decides where the window goes. */
export const WindowSizeSchema = z
  .object({
    width: z.number().int().min(1).max(100_000),
    height: z.number().int().min(1).max(100_000),
  })
  .strip();

/**
 * The size to open at: the stored one (else the default), no smaller than `MIN_SIZE` and no larger than the work area
 * of the display it opens on. A work area smaller than the minimum wins, so the window always fits.
 */
export function initialSize(stored: Size | undefined, workArea: Size): Size {
  const want = stored ?? DEFAULT_SIZE;
  const fit = (v: number, min: number, max: number): number => Math.max(1, Math.min(Math.max(Math.round(v), min), Math.floor(max)));
  return { width: fit(want.width, MIN_SIZE.width, workArea.width), height: fit(want.height, MIN_SIZE.height, workArea.height) };
}

/** What main reads from the window when a resize settles. */
export type WindowFacts = { maximized: boolean; fullScreen: boolean; minimized: boolean; size: Size };

/**
 * The size to store, or null to keep what is stored. A maximized, full-screen or minimized window keeps its last normal
 * size, so un-maximizing after a restart gives a sensible window rather than one the size of the screen.
 */
export function sizeToSave(facts: WindowFacts, stored: Size | undefined): Size | null {
  if (facts.maximized || facts.fullScreen || facts.minimized) return null;
  const size = { width: Math.round(facts.size.width), height: Math.round(facts.size.height) };
  if (!WindowSizeSchema.safeParse(size).success) return null;
  if (stored && stored.width === size.width && stored.height === size.height) return null;
  return size;
}

/** Timers, injectable for tests. */
export type Timers = { set: (fn: () => void, ms: number) => unknown; clear: (t: unknown) => void };
const realTimers: Timers = {
  set: (fn, ms) => {
    const t = setTimeout(fn, ms);
    (t as { unref?: () => void }).unref?.();
    return t;
  },
  clear: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

/**
 * Debounces resize events: `resized()` on every event, `flush()` when the window closes. Once the resizing settles it
 * reads the window and saves what `sizeToSave` allows.
 */
export class SizeSaver {
  private timer: unknown = null;

  constructor(
    private readonly read: () => WindowFacts | null,
    private readonly stored: () => Size | undefined,
    private readonly save: (size: Size) => void,
    private readonly timers: Timers = realTimers,
    private readonly delayMs: number = SAVE_DELAY_MS,
  ) {}

  resized(): void {
    if (this.timer !== null) this.timers.clear(this.timer);
    this.timer = this.timers.set(() => {
      this.timer = null;
      this.saveNow();
    }, this.delayMs);
  }

  /** Saves a pending size at once (the window is closing). Does nothing when no resize is pending. */
  flush(): void {
    if (this.timer === null) return;
    this.timers.clear(this.timer);
    this.timer = null;
    this.saveNow();
  }

  private saveNow(): void {
    const facts = this.read();
    if (!facts) return;
    const size = sizeToSave(facts, this.stored());
    if (size) this.save(size);
  }
}
