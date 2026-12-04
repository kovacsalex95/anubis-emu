import { useState, type KeyboardEvent } from 'react';
import { ChevronDown, Download, Plus } from 'lucide-react';
import { addToWorkspaceMenu } from '../workspaceItems';
import type { LaunchCard } from '../../../shared/meta';
import {
  groupProjects,
  groupSettingId,
  isCollapsed,
  isReassigned,
  orchestratorMenu,
  projectActions,
  type GroupId,
  type Project,
  type ProjectAction,
  type ProjectContext,
  type SourceCan,
} from '../../../shared/projectModel';
import { ORCH_LABEL_RE } from '../../../shared/sessions';
import { ageOf, reassignedTitle } from '../../../shared/viewsModel';
import { useMetaView } from '../meta';
import { useAnubis } from '../store';
import { metaTone } from '../statusColors';
import { Chip, IconButton, KeyTag, Menu, Row, SectionHeader, useNow, type MenuItem } from '../components/ui';
import { useUi } from '../ui';
import { RefreshButton } from '../components/ui/RefreshButton';
import { LaunchCards, useLaunchCards } from './projects/LaunchCards';
import { contextOf, openOrchestrator, runProjectAction, startProject, startRawSession, useProjectList, useProjects } from '../projects';

/**
 * The Projects view: one list of projects, whatever their source (the active provider's snapshot, META's folder, or
 * the app's own list), in groups (Needs you → Running → Active → Waiting → Candidates and ready → Parked → Done /
 * Archived behind the footer toggles), one line per project, the detail and actions on click. A source's actions are
 * the only difference: what it cannot do is not offered (decisions.md "One kind of project"). All outside text is
 * React text.
 */
export function ProjectsView() {
  const list = useProjectList();
  const view = useMetaView((s) => s.view);
  const metaLoading = useMetaView((s) => s.loading);
  const builtinLoaded = useProjects((s) => s.loaded);
  const builtinError = useProjects((s) => s.error);
  const cards = useLaunchCards();
  const [refreshing, setRefreshing] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const builtin = list.mode === 'builtin';
  const name = builtin ? null : (view?.ok ? view.provider?.name : undefined) ?? 'META';
  const canImport = builtin || !!(view?.ok && view.provider?.capabilities.includes('import'));
  const loaded = builtin ? builtinLoaded : !!view;
  const error = builtin ? builtinError : view && !view.ok ? view.error : null;

  const refresh = async () => {
    if (!builtin) return useMetaView.getState().load(true);
    setRefreshing(true);
    await useProjects.getState().load();
    setAt(Date.now());
    setRefreshing(false);
  };
  const importProjects = () => useUi.getState().openDialog(builtin ? 'import' : 'provider-import');
  const addProject = () => useUi.getState().openProject({ originalKey: null, draft: {} });

  return (
    <>
      <SectionHeader title="Projects">
        <RefreshButton
          label="Refresh projects"
          loading={builtin ? refreshing : metaLoading}
          at={builtin ? at : view?.ok ? view.fetchedAt : null}
          error={error}
          onClick={() => void refresh()}
          testId="projects-refresh"
        />
        {canImport && <IconButton icon={Download} size="sm" label="Import projects…" testId="projects-import" onClick={importProjects} />}
        {builtin && <IconButton icon={Plus} size="sm" variant="primary" label="New project" testId="projects-add" onClick={addProject} />}
      </SectionHeader>
      <div className="view-body" data-testid="projects-panel" data-mode={list.mode}>
        {!builtin && <LaunchCards cards={cards} />}
        {!loaded && <p className="v-note">Loading…</p>}
        {!builtin && view && !view.ok && (
          <p className="v-note error" data-testid="meta-error">
            {view.error}
          </p>
        )}
        {view?.ok && !builtin && view.errors.length > 0 && (
          <p className="v-note" title={view.errors.join('\n')}>
            {name} reported {view.errors.length} source error(s): {view.errors[0]}
          </p>
        )}
        {loaded && (builtin || view?.ok) && list.projects.length === 0 && (
          <div className="v-empty" data-testid="projects-empty">
            <p className="v-note">{builtin ? 'No projects yet.' : `No projects in ${name}.`}</p>
            <div className="p-btns">
              {builtin && (
                <button type="button" className="btn primary" onClick={addProject} data-testid="projects-empty-add">
                  ＋ Project
                </button>
              )}
              {canImport && (
                <button type="button" className="btn" onClick={importProjects} data-testid="projects-empty-import">
                  Import…
                </button>
              )}
            </div>
          </div>
        )}
        {list.projects.length > 0 && <Groups projects={list.projects} can={list.can} by={list.by} cards={builtin ? [] : cards} />}
      </div>
    </>
  );
}

function Groups({ projects, can, by, cards }: { projects: Project[]; can: SourceCan[]; by: string; cards: LaunchCard[] }) {
  // Re-render when statuses change: the groups and the main buttons depend on them.
  useAnubis((s) => s.statuses);
  const toggled = useAnubis((s) => s.settings?.ui.collapsedGroups ?? []);
  const show = useAnubis((s) => s.settings?.projects ?? { showDone: false, showArchived: false });
  const [open, setOpen] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const source = projects[0]?.source ?? 'builtin';
  const groups = groupProjects(projects, (p) => contextOf(p).needsYou);
  const count = (id: GroupId) => groups.find((g) => g.id === id)!.projects.length;

  const toggleGroup = (id: GroupId) => {
    const sid = groupSettingId(id, source);
    useAnubis.getState().setUi({ collapsedGroups: toggled.includes(sid) ? toggled.filter((x) => x !== sid) : [...toggled, sid] });
  };

  return (
    <>
      {groups.map((g) => {
        if (g.projects.length === 0) return null;
        if (g.id === 'done' && !show.showDone) return null;
        if (g.id === 'archived' && !show.showArchived) return null;
        const collapsed = isCollapsed(g.id, toggled, source);
        // A collapsed Parked still shows the reassigned projects not parked yet: they want a decision.
        const rows = collapsed ? g.projects.filter((p) => isReassigned(p) && p.status !== 'parked') : g.projects;
        return (
          <section key={g.id} data-testid={`group-${g.id}`}>
            <SectionHeader variant="group" title={g.title} count={g.projects.length} collapsed={collapsed} onToggle={() => toggleGroup(g.id)} />
            {rows.map((p) => (
              <ProjectRow
                key={p.key}
                p={p}
                can={can}
                by={by}
                open={open === p.key}
                onToggle={() => setOpen(open === p.key ? null : p.key)}
                openDetail={() => setOpen(p.key)}
                cards={cards.filter((c) => c.key === p.key)}
                note={notes[p.key]}
                setNote={(t) => setNotes((n) => ({ ...n, [p.key]: t }))}
              />
            ))}
          </section>
        );
      })}
      <div className="p-footer" data-testid="projects-footer">
        <span>Show</span>
        <button type="button" className={show.showDone ? 'link on' : 'link'} aria-pressed={show.showDone} data-testid="toggle-done" onClick={() => useAnubis.getState().setProjectsSettings({ showDone: !show.showDone })}>
          done ({count('done')})
        </button>
        <span>·</span>
        <button type="button" className={show.showArchived ? 'link on' : 'link'} aria-pressed={show.showArchived} data-testid="toggle-archived" onClick={() => useAnubis.getState().setProjectsSettings({ showArchived: !show.showArchived })}>
          archived ({count('archived')})
        </button>
      </div>
    </>
  );
}

function onEnterOrSpace(fn: () => void) {
  return (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fn();
    }
  };
}

type RowProps = {
  p: Project;
  can: SourceCan[];
  by: string;
  open: boolean;
  onToggle: () => void;
  openDetail: () => void;
  cards: LaunchCard[];
  note: string | undefined;
  setNote: (t: string) => void;
};

/** A provider names its own actions: its name in the tooltips, never on a button. */
function titled(p: Project, a: ProjectAction, by: string): ProjectAction {
  if (p.source !== 'provider' || a.winId) return a;
  if (a.id === 'start') return { ...a, title: `${by} will write the opening prompt for ${p.key}` };
  if (a.id === 'continue') return { ...a, title: `${by} picks up where it left off` };
  return { ...a, title: `${by}: ${a.id} ${p.key}` };
}

function useActions(p: Project, can: SourceCan[], by: string): { ctx: ProjectContext; actions: ProjectAction[] } {
  const ctx = contextOf(p);
  return { ctx, actions: projectActions(p, ctx, can, by).map((a) => titled(p, a, by)) };
}

function ProjectRow(props: RowProps) {
  const { p, can, by, open, onToggle, openDetail, setNote } = props;
  const now = useNow();
  const [labelling, setLabelling] = useState(false);
  const { ctx, actions } = useActions(p, can, by);
  const main = actions.find((a) => a.primary);
  const age = ageOf(p, now);
  const reassigned = isReassigned(p);
  const closed = p.status === 'done' || p.status === 'archived';
  const addToWorkspace: MenuItem = {
    label: 'Add to workspace…',
    testId: 'project-add-to-workspace',
    onSelect: () => {
      const r = document.querySelector(`[data-testid="project"][data-key="${p.key}"]`)?.getBoundingClientRect();
      addToWorkspaceMenu('projects', p.key, { x: (r?.right ?? 200) - 180, y: (r?.top ?? 60) + 24 });
    },
  };
  const menu: MenuItem[] = closed
    ? [addToWorkspace]
    : [
        ...orchestratorMenu(ctx).map(
          (o, i): MenuItem => ({
            label: `${o.act === 'start' ? 'Start' : o.act === 'resume' ? 'Resume' : 'Focus'} ${o.label}`,
            onSelect: () => void openOrchestrator(p, ctx.orchestrators[i]!.label, o.act, o.winId).then((n) => n && setNote(n)),
            testId: 'orch-item',
          }),
        ),
        ...(ctx.orchestrators.length > 0 ? (['separator'] as MenuItem[]) : []),
        ...(can.includes('newOrchestrator') ? [{ label: 'New orchestrator…', onSelect: () => (openDetail(), setLabelling(true)), testId: 'orch-new' } as MenuItem] : []),
        { label: 'New session (no orchestrator)…', onSelect: () => startRawSession(p), testId: 'orch-raw' },
        'separator',
        addToWorkspace,
      ];
  return (
    <div className="p-item" data-testid="project" data-key={p.key} data-source={p.source} data-status={p.status} data-reassigned={reassigned || undefined}>
      <Row
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={onEnterOrSpace(onToggle)}
        className="p-row"
        actions={
          main || menu.length > 0 ? (
            <span className="p-main" onClick={(e) => e.stopPropagation()}>
              {main && (
                <button
                  type="button"
                  className="btn primary sm"
                  title={main.title}
                  data-testid={`row-${main.id}`}
                  onClick={() => void runProjectAction(p, main).then((n) => n && setNote(n))}
                >
                  {main.label}
                </button>
              )}
              {menu.length > 0 && <Menu label="Orchestrators and sessions" icon={ChevronDown} size="sm" testId="row-orchs" items={menu} />}
            </span>
          ) : undefined
        }
      >
        <KeyTag>{p.key}</KeyTag>
        {reassigned ? (
          <Chip tone="grey" title={reassignedTitle(p)} testId="project-reassigned">
            → {p.assignee ?? 'someone else'}
          </Chip>
        ) : (
          <Chip tone={p.status === 'active' ? 'blue' : metaTone(p.status)} testId="project-status">
            {p.status}
          </Chip>
        )}
        <span className="row-name" title={p.title}>
          {p.title}
        </span>
        {age && (
          <span className={age.stale ? 'p-age stale' : 'p-age'} title={age.title} data-testid="project-age" data-stale={age.stale || undefined}>
            {age.text}
          </span>
        )}
      </Row>
      {open && <ProjectDetail {...props} ctx={ctx} actions={actions} labelling={labelling} setLabelling={setLabelling} />}
    </div>
  );
}

function ProjectDetail({
  p,
  ctx,
  actions,
  cards,
  note,
  setNote,
  labelling,
  setLabelling,
}: RowProps & { ctx: ProjectContext; actions: ProjectAction[]; labelling: boolean; setLabelling: (b: boolean) => void }) {
  const run = async (a: ProjectAction) => {
    const n = await runProjectAction(p, a);
    if (n) setNote(n);
  };
  const orchs = ctx.orchestrators.filter((o) => o.win || p.source !== 'builtin' || o.label !== null);
  return (
    <div className="p-detail" data-testid="project-detail">
      {isReassigned(p) && <Line label="Jira">{reassignedTitle(p)}</Line>}
      {p.needsYou && (
        <Line label="Needs you" className="needs">
          {p.needsYou}
        </Line>
      )}
      {p.nextStep && <Line label="Next">{p.nextStep}</Line>}
      {p.waitingOn.length > 0 && <Line label="Waiting on">{p.waitingOn.join('; ')}</Line>}
      {orchs.length > 0 && (
        <Line label="Orchestrators" testId="project-orchs">
          {orchs.map((o) => `${o.sessionName}${o.live ? '' : o.win ? ' (ended)' : ' (not open)'}`).join(' · ')}
        </Line>
      )}
      {p.sessions.length > 0 && (
        <Line label="Sessions">{p.sessions.map((s) => `${s.name || 'unnamed'} ${s.needsYou ? 'needs you' : s.status}`).join(' · ')}</Line>
      )}
      {p.repos.length > 0 && <Line label="Repos">{p.repos.join(' · ')}</Line>}
      {p.epic && p.epic !== p.key && <Line label="Jira">{p.epic}</Line>}
      {p.docs && <Line label="Docs">{p.docs}</Line>}
      {p.inboxNew > 0 && <Line label="Inbox">{`${p.inboxNew} new line(s)`}</Line>}
      {cards.length > 0 && <Line label="Jobs">{`${cards.length} ready (${cards.map((c) => c.name).join(', ')})`}</Line>}
      {p.since && <Line label="Since">{p.since}</Line>}
      {actions.length > 0 && (
        <div className="p-btns">
          {actions.map((a) => (
            <button
              key={`${a.id}-${a.label}`}
              type="button"
              className={a.primary ? 'btn primary' : a.id === 'delete' ? 'btn danger' : 'btn'}
              data-testid={`project-${a.id}`}
              title={a.title}
              onClick={() => void run(a)}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
      {labelling && (
        <NewOrchestrator
          p={p}
          taken={ctx.orchestrators.map((o) => o.label ?? '')}
          onDone={(n) => {
            setLabelling(false);
            if (n) setNote(n);
          }}
        />
      )}
      {note && (
        <div className="p-sub" data-testid="project-note">
          {note}
        </div>
      )}
    </div>
  );
}

/** "New orchestrator…": a label (a short word or number), then the source starts it like Start does. */
function NewOrchestrator({ p, taken, onDone }: { p: Project; taken: string[]; onDone: (note: string | null) => void }) {
  const [label, setLabel] = useState('');
  const ok = ORCH_LABEL_RE.test(label) && !taken.includes(label);
  const submit = () => {
    if (ok) void startProject(p.key, label).then(onDone);
  };
  return (
    <form
      className="p-newOrch"
      data-testid="new-orch"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label>
        <b>New orchestrator</b>
        <input
          autoFocus
          value={label}
          placeholder="api, frontend, 2"
          aria-label="Label of the new orchestrator"
          className={label && !ok ? 'invalid' : ''}
          onChange={(e) => setLabel(e.target.value.trim().toLowerCase())}
          onKeyDown={(e) => e.key === 'Escape' && onDone(null)}
          data-testid="new-orch-label"
        />
      </label>
      <span className="p-sub">{`${p.key} · orch ${label || '<label>'}`}</span>
      <div className="p-btns">
        <button type="submit" className="btn primary" disabled={!ok} data-testid="new-orch-start">
          Start
        </button>
        <button type="button" className="btn" onClick={() => onDone(null)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Line({ label, children, className, testId }: { label: string; children: string; className?: string; testId?: string }) {
  return (
    <div className={className ? `p-line ${className}` : 'p-line'} data-testid={testId}>
      <b>{label}</b>
      <span>{children}</span>
    </div>
  );
}
