/**
 * The app's keyboard shortcuts, one table per platform. Every app shortcut is matched here, both by the page's global
 * key listener and by each terminal's key handler, which must swallow it: xterm.js ignores `preventDefault`, so a
 * shortcut it saw would also reach the shell (Ctrl+3 is ESC there, which interrupts a Claude turn).
 *
 * On Linux and Windows every shortcut uses Ctrl+Shift (the terminal-emulator convention), so plain Ctrl keys stay the
 * shell's (Ctrl+B for tmux, readline, Claude Code). On macOS the modifier is Cmd, which shells do not use.
 */

export type Platform = 'darwin' | 'linux' | 'win32';

export const SHORTCUT_IDS = [
  'newSession',
  'splitRight',
  'splitDown',
  'toggleSidebar',
  'view1',
  'view2',
  'view3',
  'nextTab',
  'prevTab',
  'copy',
  'paste',
  'find',
  'zoomIn',
  'zoomOut',
  'zoomReset',
  'palette',
] as const;
export type ShortcutId = (typeof SHORTCUT_IDS)[number];

/** A key event's fields the matcher reads (a DOM `KeyboardEvent` has them all). */
export type ShortcutEvent = {
  type: string;
  key: string;
  code: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
};

/**
 * One binding. Letters are matched by `key` (so the user's keyboard layout decides which key is "T"); digits and
 * punctuation by `code`, since Shift changes their `key` ("1" becomes "!").
 */
type Binding = { key?: string; code?: string; shift: boolean };

const letter = (k: string, shift = true): Binding => ({ key: k, shift });
const code = (c: string, shift = true): Binding => ({ code: c, shift });

const PC: Record<ShortcutId, Binding[]> = {
  newSession: [letter('t')],
  splitRight: [letter('e'), letter('n')],
  splitDown: [letter('o')],
  toggleSidebar: [letter('b')],
  view1: [code('Digit1')],
  view2: [code('Digit2')],
  view3: [code('Digit3')],
  nextTab: [{ key: 'PageDown', shift: false }],
  prevTab: [{ key: 'PageUp', shift: false }],
  copy: [letter('c')],
  paste: [letter('v')],
  find: [letter('f')],
  zoomIn: [code('Equal')],
  zoomOut: [code('Minus')],
  zoomReset: [code('Digit0')],
  palette: [letter('p')],
};

const MAC: Record<ShortcutId, Binding[]> = {
  newSession: [letter('t', false)],
  splitRight: [letter('d', false)],
  splitDown: [letter('d')],
  toggleSidebar: [letter('b', false)],
  view1: [code('Digit1', false)],
  view2: [code('Digit2', false)],
  view3: [code('Digit3', false)],
  nextTab: [code('BracketRight')],
  prevTab: [code('BracketLeft')],
  copy: [letter('c', false)],
  paste: [letter('v', false)],
  find: [letter('f', false)],
  zoomIn: [code('Equal', false), code('Equal')],
  zoomOut: [code('Minus', false)],
  zoomReset: [code('Digit0', false)],
  palette: [letter('p')],
};

function table(platform: Platform): Record<ShortcutId, Binding[]> {
  return platform === 'darwin' ? MAC : PC;
}

/** The modifier the platform's shortcuts use, and none of the others. */
function modOnly(e: ShortcutEvent, platform: Platform): boolean {
  if (e.altKey) return false;
  return platform === 'darwin' ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

function matches(b: Binding, e: ShortcutEvent): boolean {
  if (b.shift !== e.shiftKey) return false;
  if (b.code !== undefined) return e.code === b.code;
  return e.key.toLowerCase() === b.key!.toLowerCase();
}

/** The app shortcut a keydown is, or null (any other key, or any keyup/keypress). */
export function matchShortcut(e: ShortcutEvent, platform: Platform): ShortcutId | null {
  if (e.type !== 'keydown' || !modOnly(e, platform)) return null;
  const t = table(platform);
  for (const id of SHORTCUT_IDS) if (t[id].some((b) => matches(b, e))) return id;
  return null;
}

const CODE_LABEL: Record<string, string> = {
  Digit0: '0',
  Digit1: '1',
  Digit2: '2',
  Digit3: '3',
  Equal: '=',
  Minus: '-',
  BracketLeft: '[',
  BracketRight: ']',
};

function keyLabel(b: Binding): string {
  if (b.code !== undefined) return CODE_LABEL[b.code] ?? b.code;
  return b.key!.length === 1 ? b.key!.toUpperCase() : b.key!;
}

/** The first binding of a shortcut as text: `Ctrl+Shift+T` on Linux and Windows, `⇧⌘D` on macOS. */
export function shortcutLabel(id: ShortcutId, platform: Platform): string {
  const b = table(platform)[id][0]!;
  if (platform === 'darwin') return `${b.shift ? '⇧' : ''}⌘${keyLabel(b)}`;
  return `Ctrl+${b.shift ? 'Shift+' : ''}${keyLabel(b)}`;
}

/** `label (shortcut)`, for tooltips and aria-labels. */
export function withShortcut(label: string, id: ShortcutId, platform: Platform): string {
  return `${label} (${shortcutLabel(id, platform)})`;
}

/** Narrows `process.platform` to the three supported platforms (anything else is treated as Linux). */
export function toPlatform(p: string): Platform {
  return p === 'darwin' || p === 'win32' ? p : 'linux';
}
