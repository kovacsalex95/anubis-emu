import { z } from 'zod';
import { ISSUE_KEY_RE } from './jira';
import { KEY_RE } from './meta';
import { posixAbsPath } from './paths';
import type { Tab, Win, Workspace, WorkspaceItems } from './state';

/**
 * A workspace's items: the projects, folders and Jira issues it holds (decisions.md "Workspace items"). Pure: the
 * parsing of what a person types or pastes, the JQL a search sends, the check main runs on a new list, the
 * workspace's automatic name and the tabs a project opens. Unit-tested in tests/unit/workspace-items.test.ts.
 */

export type ItemKind = keyof WorkspaceItems;
export const ITEM_KINDS: readonly ItemKind[] = ['projects', 'dirs', 'jira'];

export const MAX_ITEM_PROJECTS = 100;
export const MAX_ITEM_DIRS = 50;
export const MAX_ITEM_JIRA = 100;

/* ---- Jira: a key, a link, or a search ---- */

/**
 * The issue key in what a person typed or pasted: a key (`ABC-123`, any case), a browse link
 * (`https://<site>/browse/ABC-123`) or a board or search link that names it (`…?selectedIssue=ABC-123`). Anything
 * else is null, so a search is run instead. Only http(s) links count.
 */
export function parseJiraRef(input: string): string | null {
  const s = input.trim();
  if (!s || s.length > 2048) return null;
  const asKey = (k: string | null | undefined): string | null => {
    const up = (k ?? '').trim().toUpperCase();
    return ISSUE_KEY_RE.test(up) ? up : null;
  };
  if (!/^https?:\/\//i.test(s)) return asKey(s);
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    return null;
  }
  const selected = asKey(url.searchParams.get('selectedIssue'));
  if (selected) return selected;
  const browse = /\/browse\/([^/?#]+)\/?$/.exec(url.pathname);
  return browse ? asKey(decodeURIComponent(browse[1]!)) : null;
}

/** The longest text a search sends. */
export const MAX_SEARCH_TEXT = 200;

/**
 * A person's text as a JQL string literal (`"…"`), safe whatever they typed:
 * - control characters become spaces, and the text is cut at `MAX_SEARCH_TEXT`;
 * - the characters Jira's text search (Lucene) reads as operators (`+ - & | ! ( ) { } [ ] ^ ~ * ? : \ /`) become
 *   spaces: they would need a double escape, and they mean nothing to a word search anyway;
 * - what is left can still hold `"`, which is escaped as `\"`, so the literal always ends where it should.
 * The result is never empty inside the quotes unless the text had no searchable character (the caller checks).
 */
export function jqlText(text: string): string {
  return `"${cleanSearch(text).replace(/"/g, '\\"')}"`;
}

function cleanSearch(text: string): string {
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ')
    .replace(/[+\-&|!(){}[\]^~*?:\\/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SEARCH_TEXT)
    .trim();
}

/** True when the text keeps a letter or a digit once `jqlText` has cleaned it: something to search for. */
export function hasSearchText(text: string): boolean {
  return /[\p{L}\p{N}]/u.test(cleanSearch(text));
}

/**
 * The two searches behind "search Jira" (the user's own issues first): the person's text as a text match, first among
 * issues assigned to them, then among the rest. Both newest first. A key or a link is not searched: it is fetched by
 * key (`JiraService.issue`). Null when nothing searchable is left.
 */
export function searchJqls(text: string): { mine: string; others: string } | null {
  if (!hasSearchText(text)) return null;
  const t = `text ~ ${jqlText(text)}`;
  return {
    mine: `${t} AND assignee = currentUser() ORDER BY updated DESC`,
    others: `${t} AND (assignee != currentUser() OR assignee is EMPTY) ORDER BY updated DESC`,
  };
}

/** A search answers at most this many issues. */
export const MAX_SEARCH_RESULTS = 20;

/* ---- Folders ---- */

/** A folder as typed: `~` and `~/…` are the home folder, trailing slashes go, `.` and `..` are resolved. */
export function normalizeDir(input: string, home: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (s === '~') s = home;
  else if (s.startsWith('~/')) s = `${home}/${s.slice(2)}`;
  if (!s.startsWith('/')) return null;
  // POSIX normalisation without node:path (this module also runs in the page).
  const out: string[] = [];
  for (const part of s.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return `/${out.join('/')}`;
}

/**
 * Whether what was typed is a Windows path (a drive, `C:\x` or `C:/x`, or a UNC path, `\\wsl.localhost\…`) rather
 * than a shell path. Main maps such a path to the shell's world before checking it (decisions.md "Workspace items").
 */
export function looksLikeHostPath(input: string): boolean {
  const s = input.trim();
  return /^[A-Za-z]:([\\/]|$)/.test(s) || s.startsWith('\\\\');
}

/* ---- The list main accepts ---- */

const unique = <T>(xs: readonly T[]) => [...new Set(xs)];

/**
 * What the page may send as a workspace's items. Unlike the stored shape (which drops a bad list whole), a bad entry
 * here refuses the call, so the person sees why. Duplicates are dropped, order is kept.
 */
export const WorkspaceItemsInputSchema = z
  .object({
    projects: z.array(z.string().regex(KEY_RE)).max(MAX_ITEM_PROJECTS).transform(unique),
    dirs: z.array(posixAbsPath(4096)).max(MAX_ITEM_DIRS).transform(unique),
    jira: z.array(z.string().regex(ISSUE_KEY_RE)).max(MAX_ITEM_JIRA).transform(unique),
  })
  .strict();

/**
 * Why a folder cannot be a workspace's folder, or its shell path when it can (main runs it with the real file system).
 * `outside` is set when the only problem is that no work folder holds it: the folder that could become one
 * ("Add as a work folder and continue").
 */
export type DirCheck = { ok: true; path: string } | { ok: false; error: string; outside?: string };

export type DirFs = {
  /** The real path (symlinks followed), or null when it does not exist. */
  real(p: string): string | null;
  isDir(p: string): boolean;
  /** The work folder a real path is under, or null. */
  rootOf(real: string): string | null;
  /**
   * Windows only (the WSL host): a typed Windows path as a shell path, null when the shells cannot see it, and the
   * name of where they run (the distro) for that error. Left out elsewhere, so a Windows path is just not absolute.
   */
  fromHost?: { map(p: string): string | null; where: string };
};

/**
 * A folder must exist and be under a work folder (as every launch folder must). The typed path is kept, except that
 * a typed Windows path becomes the shell path it names, as a picked one does.
 */
export function checkDir(input: string, home: string, fs: DirFs): DirCheck {
  let typed = input.trim();
  if (fs.fromHost && looksLikeHostPath(typed)) {
    const mapped = fs.fromHost.map(typed);
    if (!mapped) return { ok: false, error: `This folder is not visible inside ${fs.fromHost.where}: ${typed}` };
    typed = mapped;
  }
  const p = normalizeDir(typed, home);
  if (!p) return { ok: false, error: 'Type an absolute folder, such as ~/dev/app.' };
  const real = fs.real(p);
  if (!real || !fs.isDir(real)) return { ok: false, error: `This folder does not exist: ${p}` };
  if (!fs.rootOf(real)) return { ok: false, error: `Not under a work folder (Settings → General): ${p}`, outside: p };
  return { ok: true, path: p };
}

/** Adds (or removes) one item, keeping the order; adding one already there changes nothing. */
export function withItem(items: WorkspaceItems, kind: ItemKind, value: string, on: boolean): WorkspaceItems {
  const list = items[kind];
  if (on) return list.includes(value) ? items : { ...items, [kind]: [...list, value] };
  return list.includes(value) ? { ...items, [kind]: list.filter((v) => v !== value) } : items;
}

/* ---- The automatic name ---- */

/**
 * The name a workspace takes from its items while its name is automatic: its first project's title (else its key),
 * else its first Jira issue's key, else its first folder's name. Null when it holds none (then `Workspace N`). The
 * lists are kept apart, so "first" is in that order: projects, Jira issues, folders.
 */
export function itemsTitle(items: WorkspaceItems, projectTitle: (key: string) => string | undefined = () => undefined): string | null {
  const fit = (s: string) => (s.length > 60 ? `${s.slice(0, 59)}…` : s);
  const key = items.projects[0];
  if (key) return fit(projectTitle(key)?.trim() || key);
  if (items.jira[0]) return items.jira[0];
  const dir = items.dirs[0];
  if (dir) return fit(dir === '/' ? '/' : (dir.split('/').filter(Boolean).at(-1) ?? dir));
  return null;
}

/* ---- The tabs a project opens ---- */

/** What adding a project to a workspace does to the tabs: tabs to move here, and placeholder tabs to make. */
export type ProjectTabsPlan = {
  /** Tabs from another workspace that holds the project's orchestrator and no longer lists the project. */
  move: string[];
  /** New tabs (named after the orchestrator, or the key when it has none), which show the project's main button. */
  create: { title: string; projectKey: string; orchestrator?: string }[];
};

type TabLike = Pick<Tab, 'id' | 'title' | 'projectKey' | 'workspaceId' | 'orchestrator'>;
type WinLike = Pick<Win, 'tabId' | 'claude'>;

/** Whether a tab was made for orchestrator `name` of `key` (an older tab without the field: by its title). */
function meantFor(t: TabLike, key: string, name: string): boolean {
  return t.projectKey === key && (t.orchestrator === name || (t.orchestrator === undefined && t.title === name));
}

/**
 * The tab of orchestrator `name` (of project `key`) in a workspace: the one holding its window, else the one made for
 * it. Null when it has none there.
 */
export function orchestratorTabIn(input: { key: string; name: string; workspaceId: string; tabs: readonly TabLike[]; windows: readonly WinLike[] }): string | null {
  const here = input.tabs.filter((t) => t.workspaceId === input.workspaceId);
  const holding = new Set(input.windows.filter((w) => w.claude?.name === input.name).map((w) => w.tabId));
  return (here.find((t) => holding.has(t.id)) ?? here.find((t) => meantFor(t, input.key, input.name)))?.id ?? null;
}

/**
 * A tab a workspace made for a project that had no orchestrator yet (named after its key, made for none, no window):
 * the project's first orchestrator takes it over instead of getting a second tab.
 */
function keyPlaceholderIn(key: string, workspaceId: string, tabs: readonly TabLike[], windows: readonly WinLike[], taken: ReadonlySet<string>): string | null {
  const used = new Set(windows.map((w) => w.tabId));
  return tabs.find((t) => t.workspaceId === workspaceId && t.projectKey === key && t.orchestrator === undefined && t.title === key && !used.has(t.id) && !taken.has(t.id))?.id ?? null;
}

/** What a project's new orchestrators do to one workspace's tabs: placeholder tabs taken over, and new tabs. */
export type FollowPlan = {
  claim: { tabId: string; orchestrator: string }[];
  create: { title: string; projectKey: string; orchestrator: string }[];
};

/**
 * A workspace that lists a project follows its new orchestrators (decisions.md "Workspaces follow new
 * orchestrators"): each gets the tab `projectTabsPlan` would have made, named after it, unless the workspace already
 * has a tab holding it or made for it. A tab made for the key while the project had no orchestrator is taken over by
 * the first. Tabs are only ever made here, never moved or closed.
 */
export function followTabsPlan(input: { key: string; added: readonly string[]; workspaceId: string; tabs: readonly TabLike[]; windows: readonly WinLike[] }): FollowPlan {
  const plan: FollowPlan = { claim: [], create: [] };
  const taken = new Set<string>();
  for (const name of unique(input.added)) {
    if (orchestratorTabIn({ ...input, name })) continue;
    const ph = keyPlaceholderIn(input.key, input.workspaceId, input.tabs, input.windows, taken);
    if (ph) {
      taken.add(ph);
      plan.claim.push({ tabId: ph, orchestrator: name });
    } else plan.create.push({ title: name.slice(0, 60), projectKey: input.key, orchestrator: name });
  }
  return plan;
}

/**
 * The orchestrators each project gained since `seen` (key → every orchestrator seen so far). A project seen for the
 * first time gains none: its list is the starting point, so a restart (or the first snapshot) follows nothing. An
 * orchestrator that leaves the list and comes back is not new.
 */
export function orchestratorsGained(
  seen: ReadonlyMap<string, readonly string[]>,
  projects: readonly { key: string; orchestrators: readonly string[] }[],
): { gained: { key: string; names: string[] }[]; seen: Map<string, string[]> } {
  const next = new Map<string, string[]>([...seen].map(([k, v]) => [k, [...v]]));
  const gained: { key: string; names: string[] }[] = [];
  for (const p of projects) {
    const before = next.get(p.key);
    if (!before) {
      next.set(p.key, unique(p.orchestrators));
      continue;
    }
    const names = unique(p.orchestrators.filter((n) => !before.includes(n)));
    if (names.length === 0) continue;
    gained.push({ key: p.key, names });
    next.set(p.key, [...before, ...names]);
  }
  return { gained, seen: next };
}

/** Where an orchestrator's new window goes: an existing tab, a placeholder to take over, or a tab to make. */
export type OrchestratorTarget =
  | { kind: 'tab'; tabId: string }
  | { kind: 'claim'; tabId: string; orchestrator: string }
  | { kind: 'create'; workspaceId: string; title: string; projectKey: string; orchestrator: string };

/**
 * Where a window of orchestrator `name` (of project `key`) opens (decisions.md "Workspaces follow new orchestrators"):
 * its tab in the shown workspace when that lists the project, else in the first workspace that does (made there when
 * missing). Null when no workspace lists the project: the caller then does what it did before.
 */
export function orchestratorTarget(input: {
  key: string;
  name: string;
  activeWorkspaceId: string | null;
  workspaces: readonly Pick<Workspace, 'id' | 'order' | 'items'>[];
  tabs: readonly TabLike[];
  windows: readonly WinLike[];
}): OrchestratorTarget | null {
  const lists = (w: Pick<Workspace, 'items'>) => w.items.projects.includes(input.key);
  const shown = input.workspaces.find((w) => w.id === input.activeWorkspaceId);
  // The bar's order (`sortedWorkspaces`, inlined: workspaces.ts imports this file).
  const inOrder = input.workspaces.map((w, i) => ({ w, k: w.order ?? i })).sort((a, b) => a.k - b.k).map((x) => x.w);
  const ws = shown && lists(shown) ? shown : inOrder.find(lists);
  if (!ws) return null;
  const tabId = orchestratorTabIn({ ...input, workspaceId: ws.id });
  if (tabId) return { kind: 'tab', tabId };
  const ph = keyPlaceholderIn(input.key, ws.id, input.tabs, input.windows, new Set());
  if (ph) return { kind: 'claim', tabId: ph, orchestrator: input.name };
  return { kind: 'create', workspaceId: ws.id, title: input.name.slice(0, 60), projectKey: input.key, orchestrator: input.name };
}

/**
 * One tab per orchestrator (decisions.md "Workspace items"): the tab that holds the orchestrator's window (its
 * workers are tiled beside it), else a new tab named after it, which shows the project's main button until a window
 * opens there. An orchestrator's tab in another workspace moves here, unless that workspace lists the project too
 * (then it stays, and this workspace gets a placeholder tab). A project with no orchestrator yet gets one tab named
 * after its key. Nothing is made twice: a tab here already named after the orchestrator (or holding it) is kept.
 */
export function projectTabsPlan(input: {
  key: string;
  /** The project's orchestrators' session names, the main one first. */
  orchestrators: readonly string[];
  workspaceId: string;
  tabs: readonly TabLike[];
  windows: readonly WinLike[];
  /** Whether another workspace lists the project among its items. */
  listedIn: (workspaceId: string) => boolean;
}): ProjectTabsPlan {
  const { key, workspaceId, tabs, windows } = input;
  const here = tabs.filter((t) => t.workspaceId === workspaceId);
  const plan: ProjectTabsPlan = { move: [], create: [] };
  const names = input.orchestrators.length ? input.orchestrators : [key];
  for (const name of names) {
    const tabIds = unique(windows.filter((w) => w.claude?.name === name).map((w) => w.tabId));
    const holding = tabs.filter((t) => tabIds.includes(t.id));
    if (holding.some((t) => t.workspaceId === workspaceId)) continue;
    if (here.some((t) => meantFor(t, key, name))) continue;
    const movable = holding.find((t) => t.workspaceId && !input.listedIn(t.workspaceId));
    if (movable) {
      if (!plan.move.includes(movable.id)) plan.move.push(movable.id);
      continue;
    }
    plan.create.push({ title: name.slice(0, 60), projectKey: key, ...(input.orchestrators.length ? { orchestrator: name } : {}) });
  }
  return plan;
}
