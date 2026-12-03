/** Control characters: a newline typed into a shell is an Enter key, so none may reach a typed line. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
export const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * POSIX single-quoting: wrap in '…' and turn every ' into '\''.
 * Inside single quotes the shell interprets nothing ($, `, ", \, spaces, globs are literal).
 * Refuses control characters, which must never be typed into a terminal.
 */
export function shQuote(s: string): string {
  if (CONTROL_RE.test(s)) throw new Error('control characters cannot be typed into a shell');
  return `'${s.replaceAll("'", `'\\''`)}'`;
}
