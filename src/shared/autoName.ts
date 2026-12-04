/**
 * Automatic names for shells, Claude windows and tabs (decisions.md "Automatic names"). Pure: the page gathers the
 * facts (a window's live folder, the git branch there) and applies the result only while the title is automatic.
 * Every name fits `TitleSchema` (1–60 characters); two windows of a tab may share a name.
 */

const MAX = 60;
const SEP = ' · ';

/** Trims to one line of at most 60 characters; null when nothing is left. */
export function fitTitle(s: string | null | undefined): string | null {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  return t.length <= MAX ? t : `${t.slice(0, MAX - 1).trimEnd()}…`;
}

/** A folder's last part; `~` for home itself, `/` for the root. */
export function folderLabel(dir: string, home?: string): string {
  const d = dir.length > 1 ? dir.replace(/\/+$/, '') : dir;
  if (home && d === home.replace(/\/+$/, '')) return '~';
  if (d === '/' || d === '') return '/';
  return d.slice(d.lastIndexOf('/') + 1) || '/';
}

/**
 * A shell: its folder's last part, then `· <branch>` when the folder is in a git work tree. `branch` is the branch
 * name, or a short hash for a detached HEAD, or null outside git. The folder part is shortened first, so the branch
 * stays readable.
 */
export function shellName(f: { cwd: string; branch: string | null; home?: string }): string {
  const folder = folderLabel(f.cwd, f.home);
  const branch = fitTitle(f.branch);
  if (!branch) return fitTitle(folder) ?? '/';
  const room = MAX - SEP.length - Math.min(branch.length, 30);
  const head = folder.length <= room ? folder : `${folder.slice(0, room - 1)}…`;
  return fitTitle(`${head}${SEP}${branch}`) ?? head;
}

/**
 * A window's title after a launch: the session's name while the title is automatic; a name the user chose stays.
 */
export function titleAfterLaunch(w: { title: string; titleAuto?: boolean | undefined }, sessionName: string): string {
  return w.titleAuto ? sessionName : w.title;
}

/** A Claude window: its session's name; without one, the project key it was launched for; else null (keep). */
export function claudeName(w: { sessionName?: string | null; projectKey?: string | null }): string | null {
  return fitTitle(w.sessionName) ?? fitTitle(w.projectKey);
}

export type TabNameWindow = { kind: 'claude' | 'shell'; title: string; cwd: string; projectKey?: string | undefined };

/**
 * What a tab's name is made from: its windows, in their order. An object, so later inputs (a workspace or project
 * the tab belongs to) can join without changing callers.
 */
export type TabNameInput = { windows: readonly TabNameWindow[]; home?: string };

/**
 * A tab: the project key its windows share (every window that has a key has the same one); else the folder all its
 * shells share; else its first window's name. null for an empty tab (keep the title).
 */
export function tabName(input: TabNameInput): string | null {
  const wins = input.windows;
  if (wins.length === 0) return null;
  const keys = new Set(wins.map((w) => w.projectKey).filter((k): k is string => !!k));
  if (keys.size === 1) return fitTitle([...keys][0]);
  const shells = wins.filter((w) => w.kind === 'shell');
  const dirs = new Set(shells.map((w) => w.cwd));
  if (shells.length > 0 && dirs.size === 1) return fitTitle(folderLabel([...dirs][0]!, input.home));
  return fitTitle(wins[0]!.title);
}

/** `git branch --show-current` output: the branch, or null for a detached HEAD (empty output). */
export function parseBranch(out: string): string | null {
  const b = out.replace(/\r/g, '').split('\n').filter(Boolean).at(-1)?.trim() ?? '';
  return b && !/\s/.test(b) && b.length <= 200 ? b : null;
}

/** `git rev-parse --short HEAD` output: a short hash, or null. */
export function parseShortHash(out: string): string | null {
  const h = out.replace(/\r/g, '').split('\n').filter(Boolean).at(-1)?.trim() ?? '';
  return /^[0-9a-f]{4,40}$/.test(h) ? h : null;
}
