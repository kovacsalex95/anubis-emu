/** Control characters: a newline typed into a shell is an Enter key, so none may reach a typed line. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point (decisions.md "Nothing typed contains control characters")
export const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * Sent before a typed line: Ctrl+E (end of line), then Ctrl+U (delete to the start), so nothing half-typed at the
 * prompt joins the command. Ctrl+U alone (bash) keeps the text right of the cursor.
 */
export const CLEAR_LINE = '\x05\x15';

/** The quoting rules a launch line is written in. Every supported shell reads `"$(cat '…')"` (fish since 3.4). */
export type ShellFamily = 'posix' | 'fish';

const POSIX_SHELLS = new Set(['bash', 'zsh', 'sh', 'dash', 'ksh', 'mksh', 'yash', 'ash']);

/** The family of a shell by its path or name (a login shell's `-bash` counts), or null when it is not supported. */
export function shellFamily(shell: string): ShellFamily | null {
  const name = (shell.split('/').pop() ?? '').replace(/^-/, '');
  if (POSIX_SHELLS.has(name)) return 'posix';
  if (name === 'fish') return 'fish';
  return null;
}

function refuseControl(s: string): void {
  if (CONTROL_RE.test(s)) throw new Error('control characters cannot be typed into a shell');
}

/**
 * POSIX single-quoting: wrap in '…' and turn every ' into '\''.
 * Inside single quotes the shell interprets nothing ($, `, ", \, spaces, globs are literal).
 * Refuses control characters, which must never be typed into a terminal.
 */
export function shQuote(s: string): string {
  refuseControl(s);
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/** fish single-quoting: inside '…' only \' and \\ are escapes. */
export function fishQuote(s: string): string {
  refuseControl(s);
  return `'${s.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
}

export function quoteFor(family: ShellFamily, s: string): string {
  return family === 'fish' ? fishQuote(s) : shQuote(s);
}
