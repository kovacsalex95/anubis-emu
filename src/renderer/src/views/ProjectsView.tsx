import { useState, type KeyboardEvent } from 'react';
import { Download } from 'lucide-react';
import type { LaunchCard, MetaProject } from '../../../shared/meta';
import { useMetaView } from '../meta';
import { useAnubis } from '../store';
import { metaTone } from '../statusColors';
import { revealWindow } from '../components/TabView';
import { Chip, IconButton, KeyTag, Row, SectionHeader, useNow } from '../components/ui';
import { useUi } from '../ui';
import { RefreshButton } from '../components/ui/RefreshButton';
import { BuiltinProjectsView } from './projects/BuiltinProjects';
import { ACTION_OF, useProjectsMode } from '../providers';
import { LaunchCards, useLaunchCards } from './projects/LaunchCards';
import { typeMetaCommand } from './projects/metaCommand';
import {
  actionsFor,
  ageOf,
  groupProjects,
  groupSettingId,
  isCollapsed,
  isReassigned,
  reassignedTitle,
  type Group,
  type ProjectAction,
} from '../../../shared/viewsModel';

/**
 * The Projects view: META's projects in groups (Needs you → Running → Waiting → Candidates and ready
 * → Parked → Done / Archived behind the footer toggles), one line per project, the detail and actions on click.
 * Every status change is a command typed into META, Enter left to the user; the app writes nothing in META's repo.
 * All META text is React text.
 */
export function ProjectsView() {
  // The active provider's snapshot, else META's folder, else the built-in list.
  const mode = useProjectsMode();
  return mode === 'builtin' ? <BuiltinProjectsView /> : <MetaProjectsView />;
}

function MetaProjectsView() {
  const view = useMetaView((s) => s.view);
  const loading = useMetaView((s) => s.loading);
  const cards = useLaunchCards();
  const canImport = !!(view?.ok && view.provider?.capabilities.includes('import'));
  return (
    <>
      <SectionHeader title="Projects">
        <RefreshButton
          label="Refresh projects"
          loading={loading}
          at={view?.ok ? view.fetchedAt : null}
          error={view && !view.ok ? view.error : null}
          onClick={() => void useMetaView.getState().load(true)}
          testId="meta-refresh"
        />
        {canImport && <IconButton icon={Download} size="sm" label="Import projects…" testId="projects-import" onClick={() => useUi.getState().openDialog('provider-import')} />}
      </SectionHeader>
      <div className="view-body" data-testid="projects-panel" data-mode={view?.ok && view.provider ? 'provider' : 'meta'}>
        <LaunchCards cards={cards} />
        {!view && <p className="v-note">Loading…</p>}
        {view && !view.ok && (
          <p className="v-note error" data-testid="meta-error">
            {view.error}
          </p>
        )}
        {view?.ok && view.errors.length > 0 && (
          <p className="v-note" title={view.errors.join('\n')}>
            {view.provider?.name ?? 'META'} reported {view.errors.length} source error(s): {view.errors[0]}
          </p>
        )}
        {view?.ok && view.projects.length === 0 && (
          <div className="v-empty" data-testid="projects-empty">
            <p className="v-note">No projects in {view.provider?.name ?? 'META'}.</p>
            {canImport && (
              <div className="p-btns">
                <button type="button" className="btn" onClick={() => useUi.getState().openDialog('provider-import')} data-testid="projects-empty-import">
                  Import…
                </button>
              </div>
            )}
          </div>
        )}
        {view?.ok && view.projects.length > 0 && <Groups projects={view.projects} cards={cards} />}
      </div>
    </>
  );
}

function Groups({ projects, cards }: { projects: MetaProject[]; cards: LaunchCard[] }) {
  const toggled = useAnubis((s) => s.settings?.ui.collapsedGroups ?? []);
  const show = useAnubis((s) => s.settings?.projects ?? { showDone: false, showArchived: false });
  const [open, setOpen] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const groups = groupProjects(projects);
  const count = (id: Group['id']) => groups.find((g) => g.id === id)!.projects.length;

  const toggleGroup = (id: Group['id']) => {
    const sid = groupSettingId(id);
    useAnubis.getState().setUi({ collapsedGroups: toggled.includes(sid) ? toggled.filter((x) => x !== sid) : [...toggled, sid] });
  };

  return (
    <>
      {groups.map((g) => {
        if (g.projects.length === 0) return null;
        if (g.id === 'done' && !show.showDone) return null;
        if (g.id === 'archived' && !show.showArchived) return null;
        const collapsed = isCollapsed(g.id, toggled);
        // A collapsed Parked still shows the reassigned projects META has not parked yet: they want a decision.
        const rows = collapsed ? g.projects.filter((p) => isReassigned(p) && p.status !== 'parked') : g.projects;
        return (
          <section key={g.id} data-testid={`group-${g.id}`}>
            <SectionHeader variant="group" title={g.title} count={g.projects.length} collapsed={collapsed} onToggle={() => toggleGroup(g.id)} />
            {rows.map((p) => (
              <ProjectRow
                key={p.key}
                p={p}
                open={open === p.key}
                onToggle={() => setOpen(open === p.key ? null : p.key)}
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

function ProjectRow(props: {
  p: MetaProject;
  open: boolean;
  onToggle: () => void;
  cards: LaunchCard[];
  note: string | undefined;
  setNote: (t: string) => void;
}) {
  const { p, open, onToggle, setNote } = props;
  const now = useNow();
  const orchWinId = useAnubis((s) => (p.orchestratorSession ? (s.windows.find((w) => w.claude?.name === p.orchestratorSession)?.id ?? null) : null));
  const main = useActions(p, orchWinId).find((a) => a.primary);
  const age = ageOf(p, now);
  const reassigned = isReassigned(p);
  return (
    <div className="p-item" data-testid="meta-project" data-key={p.key} data-reassigned={reassigned || undefined}>
      <Row
        role="button"
        tabIndex={0}
        aria-expanded={open}
        onClick={onToggle}
        onKeyDown={onEnterOrSpace(onToggle)}
        className="p-row"
        actions={
          main ? (
            <button
              type="button"
              className="btn primary sm"
              title={main.title}
              data-testid={`row-${main.id}`}
              onClick={(e) => {
                e.stopPropagation();
                void runMetaAction(p, main).then((n) => n && setNote(n));
              }}
            >
              {main.label}
            </button>
          ) : undefined
        }
      >
        <KeyTag>{p.key}</KeyTag>
        {reassigned ? (
          <Chip tone="grey" title={reassignedTitle(p)} testId="meta-reassigned">
            → {p.assignee ?? 'someone else'}
          </Chip>
        ) : (
          <Chip tone={metaTone(p.status)} testId="meta-status">
            {p.status}
          </Chip>
        )}
        <span className="row-name" title={p.title}>
          {p.title}
        </span>
        {age && (
          <span className={age.stale ? 'p-age stale' : 'p-age'} title={age.title} data-testid="meta-age" data-stale={age.stale || undefined}>
            {age.text}
          </span>
        )}
      </Row>
      {open && <ProjectDetail {...props} />}
    </div>
  );
}

function ProjectDetail({ p, cards, note, setNote }: { p: MetaProject; cards: LaunchCard[]; note: string | undefined; setNote: (t: string) => void }) {
  const orchWinId = useAnubis((s) => (p.orchestratorSession ? (s.windows.find((w) => w.claude?.name === p.orchestratorSession)?.id ?? null) : null));
  const actions = useActions(p, orchWinId);
  const run = async (a: ProjectAction) => {
    const n = await runMetaAction(p, a);
    if (n) setNote(n);
  };
  return (
    <div className="p-detail" data-testid="meta-detail">
      {isReassigned(p) && <Line label="Jira">{reassignedTitle(p)}</Line>}
      {p.needsYou && (
        <Line label="Needs you" className="needs">
          {p.needsYou}
        </Line>
      )}
      {p.nextStep && <Line label="Next">{p.nextStep}</Line>}
      {p.waitingOn.length > 0 && <Line label="Waiting on">{p.waitingOn.join('; ')}</Line>}
      {p.sessions.length > 0 && (
        <Line label="Sessions">{p.sessions.map((s) => `${s.name || 'unnamed'} ${s.needsYou ? 'needs you' : s.status}`).join(' · ')}</Line>
      )}
      {p.inboxNew > 0 && <Line label="Inbox">{`${p.inboxNew} new line(s)`}</Line>}
      {cards.length > 0 && <Line label="Jobs">{`${cards.length} ready (${cards.map((c) => c.name).join(', ')})`}</Line>}
      {p.since && <Line label="Since">{p.since}</Line>}
      {actions.length > 0 && (
        <div className="p-btns">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={a.primary ? 'btn primary' : 'btn'}
              data-testid={`project-${a.id}`}
              title={a.title}
              onClick={() => void run(a)}
            >
              {a.label}
            </button>
          ))}
        </div>
      )}
      {note && (
        <div className="p-sub" data-testid="meta-note">
          {note}
        </div>
      )}
    </div>
  );
}

/** With a provider, the actions follow its `capabilities`, and its name is in the tooltips only. */
function useActions(p: MetaProject, orchWinId: string | null): ProjectAction[] {
  const provider = useMetaView((s) => (s.view?.ok ? s.view.provider : undefined));
  const all = actionsFor(p, orchWinId, provider?.name ?? 'META');
  if (!provider) return all;
  return all
    .filter((a) => a.kind === 'focus' || provider.capabilities.includes(ACTION_OF[a.id] ?? ''))
    .map((a) => (a.kind === 'meta' ? { ...a, title: providerTitle(provider.name, a.id, p.key) } : a));
}

function providerTitle(name: string, id: string, key: string): string {
  if (id === 'start') return `${name} will write the opening prompt for ${key}`;
  if (id === 'continue') return `${name} picks up where it left off`;
  return `${name}: ${ACTION_OF[id] ?? id} ${key}`;
}

async function runMetaAction(p: MetaProject, a: ProjectAction): Promise<string | null> {
  if (a.kind === 'focus') {
    revealWindow(a.winId);
    return null;
  }
  return typeMetaCommand(a.cmd, p.key, a.id);
}

function Line({ label, children, className }: { label: string; children: string; className?: string }) {
  return (
    <div className={className ? `p-line ${className}` : 'p-line'}>
      <b>{label}</b>
      <span>{children}</span>
    </div>
  );
}
