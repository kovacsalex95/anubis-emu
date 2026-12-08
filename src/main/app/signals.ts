/**
 * Signals that end the desktop session (decisions.md "Close hides, Quit quits"). A Linux logout or shutdown first
 * sends the window a close, which only hides it, and then SIGTERM (systemd, the session manager), with SIGHUP when
 * the session's terminal goes away. Without a handler, Chromium turns either into a plain quit, and the quit guard
 * could put its "sessions are busy" question on screen while the desktop is logging out. So these signals take the
 * same path as Windows' `session-end`: quit at once, with no question, saving state and ending the shells as any quit
 * does. macOS logs out through an Apple event rather than a signal, but a SIGTERM there means the same thing.
 *
 * SIGINT (Ctrl+C in the terminal that runs `pnpm dev`) is left to Chromium, as before: it is a person at a keyboard.
 * Windows has no such signals (Node only fakes SIGHUP when a console closes); its window gets `session-end` instead.
 */
export const SESSION_END_SIGNALS = ['SIGTERM', 'SIGHUP'] as const;
export type SessionEndSignal = (typeof SESSION_END_SIGNALS)[number];

/** The signals that end the session on this platform. */
export function sessionEndSignals(platform: NodeJS.Platform): readonly SessionEndSignal[] {
  return platform === 'win32' ? [] : SESSION_END_SIGNALS;
}

/** The part of `process` this needs, so the tests can hand in a fake. */
export type SignalSource = { on(signal: SessionEndSignal, listener: () => void): unknown };

/**
 * Routes the session-end signals to `end` (the quit guard's no-question quit). A listener replaces Chromium's own
 * handler for that signal only when it is added after `app.whenReady()`: Chromium installs its handlers after the
 * main script has run, and the last one installed wins. Returns the signals it listens to.
 */
export function onSessionEndSignals(proc: SignalSource, platform: NodeJS.Platform, end: (signal: SessionEndSignal) => void): readonly SessionEndSignal[] {
  const signals = sessionEndSignals(platform);
  for (const signal of signals) proc.on(signal, () => end(signal));
  return signals;
}
