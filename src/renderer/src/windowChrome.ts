import { create } from 'zustand';
import type { WindowChrome } from '../../shared/windowChrome';

/**
 * The window's frame (fixed until a restart) and whether it is maximized, for the title bar. Until main answers, the
 * bar shows no window buttons and is no drag region (`system`), as with the system frame.
 */
export const useWindowChrome = create<WindowChrome>(() => ({ mode: 'system', maximized: false }));

let started = false;

/** Reads the frame once and follows maximize and restore. Called from the bar; later calls do nothing. */
export function startWindowChrome(): void {
  if (started) return;
  started = true;
  window.anubis.appWindow.onMaximized((maximized) => useWindowChrome.setState({ maximized }));
  void window.anubis.appWindow.chrome().then((c) => useWindowChrome.setState(c));
}
