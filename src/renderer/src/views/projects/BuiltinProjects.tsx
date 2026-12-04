import { useState, type KeyboardEvent } from 'react';
import { Download, Plus } from 'lucide-react';
import { builtinActions, groupBuiltin, type BuiltinAction, type BuiltinGroupId, type BuiltinProject, type BuiltinStatus } from '../../../../shared/projects';
import { useAnubis } from '../../store';
import { useUi } from '../../ui';
import { contextOf, startBuiltin, useProjects } from '../../projects';
import { revealWindow } from '../../components/TabView';
import { resumeWindow } from '../../resume';
import { Chip, IconButton, KeyTag, Row, SectionHeader } from '../../components/ui';
import { RefreshButton } from '../../components/ui/RefreshButton';
import type { Tone } from '../../statusColors';

const TONE: Record<BuiltinStatus, Tone> = { active: 'blue', parked: 'grey', done: 'done', archived: 'archived' };
const COLLAPSED_BY_DEFAULT = new Set<BuiltinGroupId>(['parked']);
const sid = (g: BuiltinGroupId) => `builtin:${g}`;

/** The header's actions, shared by the empty state. */
export function addProject(): void {
  useUi.getState().openProject({ originalKey: null, draft: {} });
}
export function importProjects(): void {
  useUi.getState().openDialog('import');
}

/**
 * The built-in project list, shown when no provider is active. Same rows, groups and toggles as the
 * provider's view; the store is main's `projects.json`.
 */
export function BuiltinProjectsView() {
  const list = useProjects((s) => s.list);
  const loaded = useProjects((s) => s.loaded);
  const [loading, setLoading] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = async () => {
    setLoading(true);
    await useProjects.getState().load();
    setError(useProjects.getState().error);
    setAt(Date.now());
    setLoading(false);
  };
  return (
    <>
      <SectionHeader title="Projects">
        <RefreshButton label="Refresh projects" loading={loading} at={at} error={error} onClick={() => void refresh()} testId="projects-refresh" />
        <IconButton icon={Download} size="sm" label="Import projects…" testId="projects-import" onClick={importProjects} />
        <IconButton icon={Plus} size="sm" variant="primary" label="New project" testId="projects-add" onClick={addProject} />
      </SectionHeader>
      <div className="view-body" data-testid="projects-panel" data-mode="builtin">
        {!loaded && <p className="v-note">Loading…</p>}
        {loaded && list.length === 0 && (
          <div className="v-empty" data-testid="projects-empty">
            <p className="v-note">No projects yet.</p>
            <div className="p-btns">
              <button type="button" className="btn primary" onClick={addProject} data-testid="projects-empty-add">
                ＋ Project
              </button>
              <button type="button" className="btn" onClick={importProjects} data-testid="projects-empty-import">
                Import…
              </button>
            </div>
          </div>
        )}
        {list.length > 0 && <Groups list={list} />}
      </div>
    </>
  );
}

function Groups({ list }: { list: BuiltinProject[] }) {
  // Re-render when windows or statuses change: the main button depends on them.
  useAnubis((s) => s.windows);
  useAnubis((s) => s.statuses);
  const toggled = useAnubis((s) => s.settings?.ui.collapsedGroups ?? []);
  const show = useAnubis((s) => s.settings?.projects ?? { showDone: false, showArchived: false });
  const [open, setOpen] = useState<string | null>(null);
  const groups = groupBuiltin(list, (p) => contextOf(p.key));
  const count = (id: BuiltinGroupId) => groups.find((g) => g.id === id)!.projects.length;
  const collapsed = (g: BuiltinGroupId) => COLLAPSED_BY_DEFAULT.has(g) !== toggled.includes(sid(g));
  const toggle = (g: BuiltinGroupId) =>
    useAnubis.getState().setUi({ collapsedGroups: toggled.includes(sid(g)) ? toggled.filter((x) => x !== sid(g)) : [...toggled, sid(g)] });
  return (
    <>
      {groups.map((g) => {
        if (g.projects.length === 0) return null;
        if (g.id === 'done' && !show.showDone) return null;
        if (g.id === 'archived' && !show.showArchived) return null;
        const c = collapsed(g.id);
        return (
          <section key={g.id} data-testid={`group-${g.id}`}>
            <SectionHeader variant="group" title={g.title} count={g.projects.length} collapsed={c} onToggle={() => toggle(g.id)} />
            {!c && g.projects.map((p) => <ProjectRow key={p.key} p={p} open={open === p.key} onToggle={() => setOpen(open === p.key ? null : p.key)} />)}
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

/** Runs one action; returns a note for under the row, or null. */
export async function runBuiltinAction(p: BuiltinProject, a: BuiltinAction): Promise<string | null> {
  switch (a.id) {
    case 'focus':
      revealWindow(a.winId);
      return null;
    case 'continue': {
      revealWindow(a.winId);
      if (!a.resume) return null;
      const res = await resumeWindow(a.winId);
      return res.ok ? null : res.error;
    }
    case 'start':
      startBuiltin(p);
      return null;
    case 'edit':
      useUi.getState().openProject({
        originalKey: p.key,
        draft: { key: p.key, title: p.title, repos: p.repos, ...(p.jiraKey ? { jiraKey: p.jiraKey } : {}), ...(p.docsDir ? { docsDir: p.docsDir } : {}) },
      });
      return null;
    case 'delete':
      useUi.getState().ask({
        title: `Delete ${p.key}?`,
        body: [`"${p.title}" leaves the project list. Its repositories, sessions and files are not touched.`],
        actions: [{ label: 'Delete', danger: true, run: () => void useProjects.getState().remove(p.key) }],
      });
      return null;
    default:
      return useProjects.getState().setStatus(p.key, a.id);
  }
}

function ProjectRow({ p, open, onToggle }: { p: BuiltinProject; open: boolean; onToggle: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  const actions = builtinActions(p, contextOf(p.key));
  const main = actions.find((a) => a.primary);
  const run = async (a: BuiltinAction) => setNote(await runBuiltinAction(p, a));
  return (
    <div className="p-item" data-testid="builtin-project" data-key={p.key} data-status={p.status}>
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
              data-testid={`row-${main.id}`}
              onClick={(e) => {
                e.stopPropagation();
                void run(main);
              }}
            >
              {main.label}
            </button>
          ) : undefined
        }
      >
        <KeyTag>{p.key}</KeyTag>
        <Chip tone={TONE[p.status]} testId="builtin-status">
          {p.status}
        </Chip>
        <span className="row-name" title={p.title}>
          {p.title}
        </span>
      </Row>
      {open && (
        <div className="p-detail" data-testid="builtin-detail">
          {p.repos.length > 0 && <Line label="Repos">{p.repos.join(' · ')}</Line>}
          {p.jiraKey && <Line label="Jira">{p.jiraKey}</Line>}
          {p.docsDir && <Line label="Docs">{p.docsDir}</Line>}
          <Line label="Since">{p.createdAt.slice(0, 10)}</Line>
          <div className="p-btns">
            {actions.map((a) => (
              <button
                key={`${a.id}-${a.label}`}
                type="button"
                className={a.primary ? 'btn primary' : a.id === 'delete' ? 'btn danger' : 'btn'}
                data-testid={`project-${a.id}`}
                onClick={() => void run(a)}
              >
                {a.label}
              </button>
            ))}
          </div>
          {note && (
            <div className="p-sub" data-testid="builtin-note">
              {note}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Line({ label, children }: { label: string; children: string }) {
  return (
    <div className="p-line">
      <b>{label}</b>
      <span>{children}</span>
    </div>
  );
}
