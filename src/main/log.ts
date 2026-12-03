import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Lifecycle events and errors only. Never PTY content, never a token,
 * never a request body. Callers pass short, fixed messages plus non-secret fields.
 */
let logFile: string | null = null;

export function initLog(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  logFile = join(dir, 'anubis.log');
}

export function log(level: 'info' | 'warn' | 'error', message: string, fields?: Record<string, string | number | boolean | null>): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, message, ...fields });
  if (level !== 'info') console.error(line);
  if (!logFile) return;
  try {
    appendFileSync(logFile, line + '\n', { mode: 0o600 });
  } catch {
    // Logging must never break the app.
  }
}

/** An error's message, without stack or data, for the log. */
export function errText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}`.slice(0, 300) : 'unknown error';
}
