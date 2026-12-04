import { JIRA_KEY_RE, isLive, projectWindows, type BuiltinProject, type StatusOf } from './projects';
import type { MetaProject, MetaSession } from './meta';
import { orchSessionName, parseRole } from './sessions';
import type { Color, Win } from './state';

/**
 * One kind of project for the page (decisions.md "One kind of project"). Where it comes from (the active provider's
 * snapshot, META's folder through the bridge, or the app's own `projects.json`) is `source`, a detail of how its
 * actions run, never of how it looks. Pure: the adapters, the live context, the groups, the actions and Next's
 * order, unit-tested in tests/unit/project-model.test.ts.
 */

export type ProjectSource = 'provider' | 'meta' | 'builtin';

/** An orchestrator of a project: the first has no label (`<KEY> · orch`), others are `<KEY> · orch <label>`. */
export type ProjectOrchestrator = { label: string | null; sessionName: string };

export type Project = {
  source: ProjectSource;
  key: string;
  title: string;
  /** A snapshot's status (candidate … archived), or a built-in one (active, parked, done, archived). */
  status: string;
  /** The Jira epic or issue, or null (a `NOJIRA-<slug>` project without one). */
  epic: string | null;
  repos: string[];
  docs: string | null;
  /** The first one is the project's main orchestrator; the rest sort by label. */
  orchestrators: ProjectOrchestrator[];
  /** Its other sessions, as the source reports them (META's live sessions). */
  sessions: MetaSession[];
  needsYou: string | null;
  rank: number | null;
  nextStep: string | null;
  since: string | null;
  waitingOn: string[];
  inboxNew: number;
  assignee: string | null;
  reassigned: boolean | null;
  canStart: 'ok' | 'warn' | 'block' | null;
  canStartReasons: string[];
  color: Color | null;
  /** When it was added (built-in only): newest first inside a group. */
  createdAt: string | null;
};

/* ---- Adapters ---- */

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

/**
 * A project's orchestrators from session names: duplicates dropped, a name `<KEY> · orch <label>` gets its label,
 * any other name (`<KEY> · orch`, or a source's own name such as `<KEY> · plan`) none. Sorted by label, the
 * unlabelled first, so the first is the main one; among unlabelled names the source's order is kept.
 */
export function orchestratorsOf(key: string, names: readonly string[]): ProjectOrchestrator[] {
  const seen = new Set<string>();
  const out: ProjectOrchestrator[] = [];
  for (const n of names) {
    if (!n || seen.has(n)) continue;
    seen.add(n);
    const r = parseRole(n);
    out.push({ label: r.role === 'orch' && r.key === key ? r.id : null, sessionName: n });
  }
  const unlabelled = out.filter((o) => o.label === null);
  const labelled = out.filter((o) => o.label !== null).sort((a, b) => natural(a.label!, b.label!));
  // The first is the main one and has no label; a later unlabelled name (a second source name) is shown by its name.
  return [...unlabelled.map((o, i) => (i === 0 ? o : { ...o, label: o.sessionName })), ...labelled];
}

/** The orchestrator sessions seen among the windows for this key (`<KEY> · orch`, `<KEY> · orch <label>`). */
export function orchestratorNamesIn(key: string, windows: readonly Win[]): string[] {
  return windows.flatMap((w) => {
    const r = parseRole(w.claude?.name);
    return r.role === 'orch' && r.key === key ? [w.claude!.name] : [];
  });
}

const epicOf = (key: string, jiraKey?: string | null) => jiraKey ?? (JIRA_KEY_RE.test(key) ? key : null);

/** A provider's or META's snapshot project. `seen` adds orchestrators the source does not list yet (open windows). */
export function fromSnapshot(p: MetaProject, source: 'provider' | 'meta', seen: readonly string[] = []): Project {
  return {
    source,
    key: p.key,
    title: p.title,
    status: p.status,
    epic: epicOf(p.key),
    repos: p.repos ?? [],
    docs: p.docs,
    orchestrators: orchestratorsOf(p.key, [...p.orchestratorSessions, ...seen]),
    sessions: p.sessions,
    needsYou: p.needsYou,
    rank: p.rank,
    nextStep: p.nextStep,
    since: p.since,
    waitingOn: p.waitingOn,
    inboxNew: p.inboxNew,
    assignee: p.assignee,
    reassigned: p.reassigned,
    canStart: p.canStart ?? null,
    canStartReasons: p.canStartReasons ?? [],
    color: null,
    createdAt: null,
  };
}

/** A built-in project: its first orchestrator is always `<KEY> · orch`; `seen` adds the labelled ones that are open. */
export function fromBuiltin(p: BuiltinProject, seen: readonly string[] = []): Project {
  return {
    source: 'builtin',
    key: p.key,
    title: p.title,
    status: p.status,
    epic: epicOf(p.key, p.jiraKey),
    repos: p.repos,
    docs: p.docsDir ?? null,
    orchestrators: orchestratorsOf(p.key, [orchSessionName(p.key, null), ...seen]),
    sessions: [],
    needsYou: null,
    rank: null,
    nextStep: null,
    since: p.createdAt.slice(0, 10),
    waitingOn: [],
    inboxNew: 0,
    assignee: null,
    reassigned: null,
    canStart: null,
    canStartReasons: [],
    color: p.color ?? null,
    createdAt: p.createdAt,
  };
}

/* ---- The live context (windows and statuses) ---- */

export type OrchestratorState = ProjectOrchestrator & {
  /** Its newest window (a live one first), or null when none is open. */
  win: Win | null;
  live: boolean;
  resumable: boolean;
};

export type ProjectContext = {
  /** The first orchestrator's live window, or null. */
  orch: Win | null;
  /** The first orchestrator's newest window, live or not, or null. */
  orchWin: Win | null;
  /** The newest live Claude window of the project, or null. */
  live: Win | null;
  /** The newest Claude window that has ended but can be resumed, or null. */
  resumable: Win | null;
  needsYou: boolean;
  /** Every orchestrator, in the project's order, with its window. */
  orchestrators: OrchestratorState[];
};

function newest(wins: readonly Win[]): Win | null {
  return [...wins].sort((a, b) => (b.claude?.startedAt ?? '').localeCompare(a.claude?.startedAt ?? ''))[0] ?? null;
}

export function projectContext(p: Pick<Project, 'key' | 'orchestrators'>, windows: readonly Win[], statusOf: StatusOf, canResume: (w: Win) => boolean): ProjectContext {
  const claude = projectWindows(p.key, windows).filter((w) => w.kind === 'claude' && w.claude);
  const live = claude.filter((w) => isLive(statusOf(w.id)));
  const orchestrators = p.orchestrators.map((o): OrchestratorState => {
    const named = windows.filter((w) => w.kind === 'claude' && w.claude?.name === o.sessionName);
    const liveWin = newest(named.filter((w) => isLive(statusOf(w.id))));
    const win = liveWin ?? newest(named);
    return { ...o, win, live: !!liveWin, resumable: !liveWin && !!win && canResume(win) };
  });
  const first = orchestrators[0];
  return {
    orch: first?.live ? first.win : null,
    orchWin: first?.win ?? null,
    live: newest(live),
    resumable: newest(claude.filter((w) => !isLive(statusOf(w.id)) && canResume(w))),
    needsYou: live.some((w) => statusOf(w.id) === 'needs-you'),
    orchestrators,
  };
}

/* ---- Groups ---- */

export const GROUP_IDS = ['needs', 'running', 'active', 'waiting', 'ready', 'parked', 'done', 'archived'] as const;
export type GroupId = (typeof GROUP_IDS)[number];

export const GROUP_TITLES: Readonly<Record<GroupId, string>> = {
  needs: 'Needs you',
  running: 'Running',
  active: 'Active',
  waiting: 'Waiting',
  ready: 'Candidates and ready',
  parked: 'Parked',
  done: 'Done',
  archived: 'Archived',
};

/** Groups collapsed until the user opens them. `settings.ui.collapsedGroups` stores the groups toggled from this. */
export const COLLAPSED_BY_DEFAULT: ReadonlySet<GroupId> = new Set(['parked']);

/** The id stored in `settings.ui.collapsedGroups`: the built-in list keeps its own prefix, so a stored choice stays. */
export function groupSettingId(g: GroupId, source: ProjectSource = 'provider'): string {
  return `${source === 'builtin' ? 'builtin' : 'projects'}:${g}`;
}

/** Collapsed = the default, flipped when the group's id is in `collapsedGroups` (decisions.md "Collapsed groups"). */
export function isCollapsed(g: GroupId, toggled: readonly string[], source: ProjectSource = 'provider'): boolean {
  return COLLAPSED_BY_DEFAULT.has(g) !== toggled.includes(groupSettingId(g, source));
}

/** Done and archived are closed: no Done / Park, never pulled into Parked by `reassigned`. */
export function isClosed(status: string): boolean {
  return status === 'done' || status === 'archived';
}

/** `reassigned === true` strictly: missing (null) means nobody looked (decisions.md "Reassigned projects"). */
export function isReassigned(p: Pick<Project, 'reassigned' | 'status'>): boolean {
  return p.reassigned === true && !isClosed(p.status);
}

/** `ctxNeedsYou`: one of its live windows needs you. */
export function groupOf(p: Project, ctxNeedsYou = false): GroupId {
  if (p.status === 'done') return 'done';
  if (p.status === 'archived') return 'archived';
  if (isReassigned(p) || p.status === 'parked') return 'parked';
  if (p.needsYou || ctxNeedsYou) return 'needs';
  if (p.status === 'running') return 'running';
  if (p.status === 'active') return 'active';
  if (p.status === 'waiting') return 'waiting';
  // candidate, planning, ready, and any status a source adds later.
  return 'ready';
}

/** Rank first (unranked last), then newest first, then key. */
function byRank(a: Project, b: Project): number {
  const ra = a.rank || Number.MAX_SAFE_INTEGER;
  const rb = b.rank || Number.MAX_SAFE_INTEGER;
  return ra - rb || (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || a.key.localeCompare(b.key);
}

export type Group = { id: GroupId; title: string; projects: Project[] };

/** Every group in order, empty ones included (the view decides what to show). Reassigned rows lead Parked. */
export function groupProjects(projects: readonly Project[], needsYou: (p: Project) => boolean = () => false): Group[] {
  const by = new Map<GroupId, Project[]>(GROUP_IDS.map((g) => [g, []]));
  for (const p of projects) by.get(groupOf(p, needsYou(p)))!.push(p);
  return GROUP_IDS.map((id) => {
    const list = [...by.get(id)!].sort(id === 'parked' ? (a, b) => Number(isReassigned(b)) - Number(isReassigned(a)) || byRank(a, b) : byRank);
    return { id, title: GROUP_TITLES[id], projects: list };
  });
}

/* ---- Actions ---- */

/** What a source can do. The view hides the rest (decisions.md "One kind of project"). */
export type SourceCan = 'start' | 'continue' | 'done' | 'park' | 'archive' | 'reopen' | 'edit' | 'delete' | 'newOrchestrator';

/** The built-in store can do everything; META's folder everything its whitelist types. */
export const BUILTIN_CAN: readonly SourceCan[] = ['start', 'continue', 'done', 'park', 'archive', 'reopen', 'edit', 'delete', 'newOrchestrator'];
export const META_CAN: readonly SourceCan[] = ['start', 'continue', 'done', 'park', 'archive', 'newOrchestrator'];

/** A provider's capabilities as what its projects can do. A new orchestrator is a `start` with a label. */
export function providerCan(capabilities: readonly string[]): SourceCan[] {
  const out = new Set<SourceCan>();
  for (const c of capabilities) {
    if (c === 'start') out.add('start').add('newOrchestrator');
    if (c === 'continue' || c === 'done' || c === 'park' || c === 'archive') out.add(c);
  }
  return [...out];
}

export type ProjectActionId = 'focus' | 'continue' | 'start' | 'parked' | 'done' | 'archived' | 'active' | 'edit' | 'delete';

/**
 * `winId`: Focus, and Continue on a window (`resume` when it has ended). A Start or Continue without a window asks the
 * source (built-in: the New session dialog; META or a provider: its start action).
 */
export type ProjectAction = { id: ProjectActionId; label: string; primary: boolean; title: string; winId?: string; resume?: boolean };

const START_STATUSES = new Set(['candidate', 'ready', 'parked']);
const CONTINUE_STATUSES = new Set(['planning', 'running', 'waiting']);

/** The one main button, or null (decisions.md "One kind of project"). */
function mainAction(p: Project, ctx: ProjectContext, can: ReadonlySet<SourceCan>, by: string): ProjectAction | null {
  const focus = (w: Win): ProjectAction => ({ id: 'focus', label: 'Focus', primary: true, title: "Show the project's orchestrator", winId: w.id });
  if (ctx.orch) return focus(ctx.orch);
  if (p.source === 'builtin') {
    if (ctx.live) return { id: 'continue', label: 'Continue', primary: true, title: 'Show its running session', winId: ctx.live.id, resume: false };
    if (ctx.resumable) return { id: 'continue', label: 'Continue', primary: true, title: 'Resume its last session', winId: ctx.resumable.id, resume: true };
    return can.has('start') ? { id: 'start', label: 'Start', primary: true, title: 'New session, prefilled' } : null;
  }
  // A snapshot project: its first orchestrator's window: resumed when it has ended and can be, else shown; with
  // none, the source decides.
  if (ctx.orchWin && p.status !== 'candidate') {
    const first = ctx.orchestrators[0];
    if (first?.resumable) return { id: 'continue', label: 'Continue', primary: true, title: 'Resume its orchestrator', winId: ctx.orchWin.id, resume: true };
    return focus(ctx.orchWin);
  }
  if (START_STATUSES.has(p.status) && can.has('start')) return { id: 'start', label: 'Start', primary: true, title: `${by} will write the opening prompt (/start ${p.key})` };
  if (CONTINUE_STATUSES.has(p.status) && can.has('continue')) return { id: 'continue', label: 'Continue', primary: true, title: `${by} picks up where it left off (/start ${p.key})` };
  return null;
}

/**
 * One main button per open row: **Focus** when the first orchestrator's window is live, else **Continue** or
 * **Start**; a reassigned project's main action is Park. Then Done, Park (built-in only: a snapshot project is
 * parked only when reassigned), Archive, Reopen, Edit, Delete, as far as the source can. `by` names the source in the tooltips only.
 */
export function projectActions(p: Project, ctx: ProjectContext, canList: readonly SourceCan[], by = 'META'): ProjectAction[] {
  const can = new Set(canList);
  const verb = p.source === 'builtin' ? '' : `${by}: `;
  const close = (id: 'done' | 'parked' | 'archived', label: string): ProjectAction => ({
    id,
    label,
    primary: false,
    title: p.source === 'builtin' ? `Mark ${p.key} ${id}` : `${verb}/close ${p.key} ${id}`,
  });
  const out: ProjectAction[] = [];
  if (!isClosed(p.status)) {
    const reassigned = isReassigned(p);
    if (reassigned && p.status !== 'parked' && can.has('park')) out.push({ ...close('parked', 'Park'), primary: true, title: `${verb}/close ${p.key} parked (you press Enter)` });
    const main = mainAction(p, ctx, can, by);
    if (main) out.push({ ...main, primary: !reassigned || !can.has('park') });
    if (can.has('done')) out.push(close('done', 'Done'));
    // A snapshot project (META, a provider) offers Park only when reassigned (above); a built-in one whenever open.
    if (p.source === 'builtin' && p.status !== 'parked' && can.has('park')) out.push(close('parked', 'Park'));
    if (can.has('archive')) out.push(close('archived', 'Archive'));
    if (p.status === 'parked' && can.has('reopen')) out.push({ id: 'active', label: 'Reopen', primary: false, title: `Make ${p.key} active again` });
  } else {
    if (can.has('reopen')) out.push({ id: 'active', label: 'Reopen', primary: false, title: `Make ${p.key} active again` });
    if (p.status === 'done' && can.has('archive')) out.push(close('archived', 'Archive'));
  }
  if (can.has('edit')) out.push({ id: 'edit', label: 'Edit', primary: false, title: `Edit ${p.key}` });
  if (can.has('delete')) out.push({ id: 'delete', label: 'Delete', primary: false, title: `Remove ${p.key} from the list` });
  return out;
}

/** What the main button's menu offers for one orchestrator: show its window, resume it, or start it. */
export type OrchestratorMenuItem = { sessionName: string; label: string; act: 'focus' | 'resume' | 'start'; winId: string | null };

export function orchestratorMenu(ctx: ProjectContext): OrchestratorMenuItem[] {
  return ctx.orchestrators.map((o) => ({
    sessionName: o.sessionName,
    label: o.label ? `orch ${o.label}` : 'orch',
    act: o.live ? 'focus' : o.resumable ? 'resume' : o.win ? 'focus' : 'start',
    winId: o.win?.id ?? null,
  }));
}

/**
 * A raw session for a project (no orchestrator role): `<KEY> · main`, or `<KEY> · main 2`, … when that name is
 * taken by an open window. It sits at its tab's level in the Sessions tree.
 */
export function rawSessionName(key: string, taken: readonly string[]): string {
  const used = new Set(taken);
  for (let i = 1; ; i++) {
    const name = i === 1 ? `${key} · main` : `${key} · main ${i}`;
    if (!used.has(name)) return name;
  }
}

/* ---- Next ---- */

export type NextItem = {
  id: string;
  key: string | null;
  title: string;
  reason: string;
  act:
    | { kind: 'focus'; winId: string }
    | { kind: 'resume'; winId: string }
    | { kind: 'start'; key: string }
    | { kind: 'add-jira'; key: string; title: string };
};

export type NextInput = {
  projects: readonly Project[];
  windows: readonly Win[];
  statusOf: StatusOf;
  canResume: (w: Win) => boolean;
  /** The sprint, offered as "add to projects" when the built-in list is the source. */
  jira: readonly { key: string; title: string }[];
};

/**
 * Next, for whichever source fills the list:
 * - a snapshot (META or a provider): needs you, then continue (running, waiting), then can start, each by rank;
 *   Focus when the first orchestrator's window is open;
 * - the built-in list: sessions that need you (tab order), then the active projects (live ones first, then
 *   resumable, then the rest, newest first), then the sprint's issues not yet in the projects (sprint order).
 */
export function nextItems(input: NextInput): NextItem[] {
  const builtin = input.projects.filter((p) => p.source === 'builtin');
  return builtin.length === input.projects.length ? nextBuiltin({ ...input, projects: builtin }) : nextSnapshot(input);
}

function nextSnapshot({ projects, windows, statusOf, canResume }: NextInput): NextItem[] {
  const tier = (p: Project) =>
    p.needsYou ? 0 : p.status === 'running' || p.status === 'waiting' ? 1 : ['candidate', 'planning', 'ready'].includes(p.status) ? 2 : -1;
  return projects
    .filter((p) => p.source !== 'builtin' && tier(p) >= 0)
    .sort((a, b) => tier(a) - tier(b) || (a.rank || Number.MAX_SAFE_INTEGER) - (b.rank || Number.MAX_SAFE_INTEGER) || a.key.localeCompare(b.key))
    .map((p) => {
      const win = projectContext(p, windows, statusOf, canResume).orchWin;
      const reason = p.needsYou ? `needs you: ${p.needsYou}` : tier(p) === 1 ? 'continue' : 'can start';
      return { id: `m:${p.key}`, key: p.key, title: p.title, reason, act: win ? { kind: 'focus' as const, winId: win.id } : { kind: 'start' as const, key: p.key } };
    });
}

function nextBuiltin({ projects, windows, statusOf, canResume, jira }: NextInput): NextItem[] {
  const out: NextItem[] = [];
  const seen = new Set<string>();
  for (const w of windows) {
    if (statusOf(w.id) !== 'needs-you') continue;
    seen.add(w.id);
    out.push({ id: `win:${w.id}`, key: w.projectKey ?? null, title: w.claude?.name ?? w.title, reason: 'needs you', act: { kind: 'focus', winId: w.id } });
  }
  const active = projects
    .filter((p) => p.status === 'active')
    .map((p) => ({ p, ctx: projectContext(p, windows, statusOf, canResume) }))
    .filter(({ ctx }) => !(ctx.needsYou && ctx.live && seen.has(ctx.live.id)));
  const rank = (c: ProjectContext) => (c.orch || c.live ? 0 : c.resumable ? 1 : 2);
  active.sort((a, b) => rank(a.ctx) - rank(b.ctx) || (b.p.createdAt ?? '').localeCompare(a.p.createdAt ?? '') || a.p.key.localeCompare(b.p.key));
  for (const { p, ctx } of active) {
    const w = ctx.orch ?? ctx.live;
    if (w) out.push({ id: `p:${p.key}`, key: p.key, title: p.title, reason: 'running: focus', act: { kind: 'focus', winId: w.id } });
    else if (ctx.resumable) out.push({ id: `p:${p.key}`, key: p.key, title: p.title, reason: 'continue: resume the last session', act: { kind: 'resume', winId: ctx.resumable.id } });
    else out.push({ id: `p:${p.key}`, key: p.key, title: p.title, reason: 'start', act: { kind: 'start', key: p.key } });
  }
  const known = new Set(projects.flatMap((p) => [p.key, p.epic ?? '']));
  for (const i of jira) {
    if (known.has(i.key)) continue;
    out.push({ id: `j:${i.key}`, key: i.key, title: i.title, reason: 'in your sprint: add to projects', act: { kind: 'add-jira', key: i.key, title: i.title } });
  }
  return out;
}
