import { matchShortcut, shortcutLabel, withShortcut, type Platform, type ShortcutEvent, type ShortcutId } from '../../shared/shortcuts';

/** The platform the app runs on (set by the preload; it never changes). */
export const PLATFORM: Platform = window.anubis.app.platform;

export function shortcutOf(e: ShortcutEvent): ShortcutId | null {
  return matchShortcut(e, PLATFORM);
}

export function keyLabel(id: ShortcutId): string {
  return shortcutLabel(id, PLATFORM);
}

/** `label (shortcut)` for tooltips. */
export function labelWithKey(label: string, id: ShortcutId): string {
  return withShortcut(label, id, PLATFORM);
}
