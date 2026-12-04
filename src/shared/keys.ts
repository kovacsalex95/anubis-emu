import type { WinStatus } from './status';

/** The key event fields the decision needs (a DOM `KeyboardEvent` has them all). */
export type KeyLike = { type: string; key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean };

/** Statuses that mean Claude Code is running in the window (its prompt box reads the keys). */
const CLAUDE_RUNNING: ReadonlySet<WinStatus | undefined> = new Set<WinStatus | undefined>(['busy', 'idle', 'needs-you']);

/**
 * ESC CR: what Claude Code reads as Alt+Enter, a newline in the prompt box. The same bytes its
 * `/terminal-setup` binds Shift+Enter to in VS Code (decisions.md "Shift+Enter bytes").
 */
export const SHIFT_ENTER_BYTES = '\x1b\r';

export type KeyDecision = { send: string } | 'drop' | 'pass';

/**
 * Shift+Enter in a window running Claude: on `keydown`, the bytes to send instead of xterm.js's
 * plain `\r` (which submits); its `keypress` is dropped, or xterm.js would still send `\r` from it.
 * Anything else passes through unchanged. In a plain shell, Shift+Enter stays Enter (bash would
 * read ESC CR as Meta-Return).
 */
export function shiftEnterDecision(status: WinStatus | undefined, e: KeyLike): KeyDecision {
  if (e.key !== 'Enter' || !e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return 'pass';
  if (!CLAUDE_RUNNING.has(status)) return 'pass';
  if (e.type === 'keydown') return { send: SHIFT_ENTER_BYTES };
  return e.type === 'keypress' ? 'drop' : 'pass';
}
