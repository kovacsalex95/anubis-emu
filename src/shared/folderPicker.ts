/**
 * The folders a new shell's picker offers (decisions.md "New shells start with a folder picker"). Pure, so the page
 * and the tests share it (tests/unit/folder-picker.test.ts).
 */

export type PickerOption = {
  /** `source`: the folder of the shell it was made from (preselected); `dir`: one of the workspace's folders. */
  kind: 'source' | 'dir' | 'home';
  path: string;
};

/**
 * In order: the source shell's folder, the workspace's folders, then home. A folder is listed once, in its first
 * place (a workspace folder that is also the source is the source; home that is also a workspace folder is that
 * folder). Trailing slashes do not make a folder different.
 */
export function pickerOptions(input: { source?: string | null; dirs: readonly string[]; home: string }): PickerOption[] {
  const norm = (p: string) => (p.length > 1 ? p.replace(/\/+$/, '') : p);
  const out: PickerOption[] = [];
  const seen = new Set<string>();
  const push = (kind: PickerOption['kind'], path: string | null | undefined) => {
    if (!path || !path.startsWith('/')) return;
    const p = norm(path);
    if (seen.has(p)) return;
    seen.add(p);
    out.push({ kind, path: p });
  };
  push('source', input.source);
  for (const d of input.dirs) push('dir', d);
  push('home', input.home);
  return out;
}
