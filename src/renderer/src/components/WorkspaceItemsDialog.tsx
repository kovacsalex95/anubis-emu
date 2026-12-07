import { useMemo, useState } from 'react';
import type { JiraIssueRow } from '../../../shared/jira';
import { paletteFilter } from '../../../shared/palette';
import { shortenHome } from '../../../shared/paths';
import { parseJiraRef, type DirCheck } from '../../../shared/workspaceItems';
import { useAnubis } from '../store';
import { pickFolder, reason } from '../folders';
import { DirError, type DirProblem } from './DirError';
import { useUi } from '../ui';
import { addItem, removeItem } from '../workspaceItems';
import { useProjectList } from '../projects';
import { KeyTag, Modal } from './ui';

/**
 * The picker for a workspace's items, in three sections: projects (every project of the Projects view, with a
 * filter; those already in the workspace are ticked), folders (typed and checked by main, or Browse…), and Jira issues
 * (a key, a link, or a search main escapes into JQL). Every tick or Add is stored at once through main. Each section
 * shows its own error under its input, where the eye already is. Jira text is rendered as text only.
 */
export function WorkspaceItemsDialog() {
  const target = useUi((s) => s.itemsTarget);
  const ws = useAnubis((s) => s.workspaces.find((w) => w.id === target?.workspaceId));
  const close = () => useUi.getState().openDialog(null);
  if (!target || !ws) return null;
  return (
    <Modal
      title={`Items of “${ws.title}”`}
      onClose={close}
      className="form wi"
      testId="workspace-items"
      actions={
        <button type="button" className="btn primary" onClick={close} data-testid="wi-done">
          Done
        </button>
      }
    >
      <ProjectsSection workspaceId={ws.id} chosen={ws.items.projects} autoFocus={target.section === 'projects'} />
      <DirsSection workspaceId={ws.id} chosen={ws.items.dirs} autoFocus={target.section === 'dirs'} />
      <JiraSection workspaceId={ws.id} chosen={ws.items.jira} autoFocus={target.section === 'jira'} />
    </Modal>
  );
}

type SectionProps = { workspaceId: string; chosen: string[]; autoFocus: boolean };

/** A section's own error line, and `run`, which shows a change's refusal (or a rejected call) there. */
function useSectionError(): [string, (p: Promise<string | null>) => void] {
  const [error, setError] = useState('');
  const run = (p: Promise<string | null>) =>
    void p.then(
      (e) => setError(e ?? ''),
      (err: unknown) => setError(`Not saved: ${reason(err)}`),
    );
  return [error, run];
}

function SectionError({ error, testId }: { error: string; testId: string }) {
  return error ? (
    <p className="error" role="alert" data-testid={testId}>
      {error}
    </p>
  ) : null;
}

function ProjectsSection({ workspaceId, chosen, autoFocus }: SectionProps) {
  const [error, run] = useSectionError();
  const { projects } = useProjectList();
  const [filter, setFilter] = useState('');
  const shown = useMemo(() => paletteFilter(filter, projects, (p) => `${p.key} ${p.title}`), [filter, projects]);
  return (
    <section data-testid="wi-projects">
      <h4>Projects</h4>
      <input value={filter} placeholder="Filter projects" aria-label="Filter projects" onChange={(e) => setFilter(e.target.value)} data-testid="wi-project-filter" {...(autoFocus ? { 'data-autofocus': true } : {})} />
      <SectionError error={error} testId="wi-project-error" />
      <div className="wi-list" role="group" aria-label="Projects">
        {projects.length === 0 && <p className="hint">No projects yet (the Projects view lists them).</p>}
        {shown.map((p) => {
          const on = chosen.includes(p.key);
          return (
            <label key={p.key} className="check wi-row" data-testid="wi-project" data-key={p.key} data-chosen={on || undefined}>
              <input type="checkbox" checked={on} onChange={() => run(on ? removeItem(workspaceId, 'projects', p.key) : addItem(workspaceId, 'projects', p.key))} />
              <KeyTag>{p.key}</KeyTag>
              <span className="row-name">{p.title}</span>
              {on && <small>in this workspace</small>}
            </label>
          );
        })}
      </div>
    </section>
  );
}

function DirsSection({ workspaceId, chosen, autoFocus }: SectionProps) {
  const [removeError, run] = useSectionError();
  const home = useAnubis((s) => s.home);
  const roots = useAnubis((s) => s.settings?.workspaceRoots);
  const [path, setPath] = useState('');
  const [problem, setProblem] = useState<DirProblem | null>(null);
  const [busy, setBusy] = useState(false);
  /** Main's check (a typed Windows path is mapped there); a rejected call is shown, never lost. */
  const check = async (raw: string): Promise<DirCheck | { ok: false; error: string }> => {
    try {
      return await window.anubis.workspaces.checkDir(raw);
    } catch (err) {
      return { ok: false, error: `Could not check this folder: ${reason(err)}` };
    }
  };
  /** Checks and adds; null when added, else why not (also shown). */
  const add = async (raw: string): Promise<string | null> => {
    setBusy(true);
    setProblem(null);
    try {
      const c = await check(raw);
      if (!c.ok) {
        setProblem(c);
        return c.error;
      }
      const err = await addItem(workspaceId, 'dirs', c.path).catch((e: unknown) => `Not saved: ${reason(e)}`);
      if (err) setProblem({ error: err });
      else setPath('');
      return err;
    } finally {
      setBusy(false);
    }
  };
  // Browse fills the field and checks it there: the person sees what was picked, then presses Add or fixes it.
  const browse = async () => {
    setProblem(null);
    const picked = await pickFolder(roots?.[0], (error) => setProblem({ error }));
    if (!picked) return;
    setPath(picked);
    setBusy(true);
    const c = await check(picked);
    setBusy(false);
    if (!c.ok) setProblem(c);
  };
  return (
    <section data-testid="wi-dirs">
      <h4>Folders</h4>
      <div className="f-row">
        <input
          value={path}
          placeholder="~/dev/app"
          aria-label="Folder"
          onChange={(e) => {
            setPath(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (path.trim() && !busy) void add(path);
            }
          }}
          data-testid="wi-dir-input"
          {...(autoFocus ? { 'data-autofocus': true } : {})}
        />
        <button type="button" className="btn" disabled={!path.trim() || busy} onClick={() => void add(path)} data-testid="wi-dir-add">
          {busy ? 'Checking…' : 'Add'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void browse()} data-testid="wi-dir-browse">
          Browse…
        </button>
      </div>
      <DirError problem={problem} retry={() => add(path)} onDone={(error) => setProblem(error ? { error } : null)} testId="wi-dir-error" />
      <SectionError error={removeError} testId="wi-dir-remove-error" />
      <small>A folder that exists under a work folder. New session lists these first; a new shell opens in the first.</small>
      <ul className="wi-chosen">
        {chosen.map((d) => (
          <li key={d} data-testid="wi-dir" data-path={d}>
            <span className="row-name">{shortenHome(d, home)}</span>
            <button type="button" className="link" aria-label={`Remove ${d}`} onClick={() => run(removeItem(workspaceId, 'dirs', d))}>
              Remove
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function JiraSection({ workspaceId, chosen, autoFocus }: SectionProps) {
  const [error, run] = useSectionError();
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<JiraIssueRow[] | null>(null);
  const [note, setNote] = useState('');
  const search = async () => {
    const text = q.trim();
    if (!text) return;
    setBusy(true);
    setNote('');
    try {
      const res = await window.anubis.jira.search(text).catch((err: unknown) => ({ ok: false as const, error: `Could not search: ${reason(err)}` }));
      if (!res.ok) {
        setFound(null);
        // A key that Jira cannot read can still be added (the Jira view shows why later).
        const key = parseJiraRef(text);
        setNote(key ? `${res.error} You can still add ${key}.` : res.error);
        if (key) setFound([{ key, summary: '', status: '', statusCategory: '', priority: '', type: '', parent: null, updated: '', url: '' }]);
        return;
      }
      setFound(res.issues);
      if (res.issues.length === 0) setNote('No issues found.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <section data-testid="wi-jira">
      <h4>Jira issues</h4>
      <div className="f-row">
        <input
          value={q}
          placeholder="ABC-123, a link, or words to search"
          aria-label="Jira key, link or search"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void search();
            }
          }}
          data-testid="wi-jira-input"
          {...(autoFocus ? { 'data-autofocus': true } : {})}
        />
        <button type="button" className="btn" disabled={!q.trim() || busy} onClick={() => void search()} data-testid="wi-jira-search">
          {busy ? 'Searching…' : parseJiraRef(q) ? 'Find' : 'Search'}
        </button>
      </div>
      {note && <small data-testid="wi-jira-note">{note}</small>}
      <SectionError error={error} testId="wi-jira-error" />
      <div className="wi-list" role="group" aria-label="Jira issues found">
        {found?.map((i) => {
          const on = chosen.includes(i.key);
          return (
            <label key={i.key} className="check wi-row" data-testid="wi-jira-result" data-key={i.key} data-chosen={on || undefined}>
              <input type="checkbox" checked={on} onChange={() => run(on ? removeItem(workspaceId, 'jira', i.key) : addItem(workspaceId, 'jira', i.key))} />
              <KeyTag>{i.key}</KeyTag>
              <span className="row-name">{i.summary}</span>
              {i.status && <small>{i.status}</small>}
            </label>
          );
        })}
      </div>
      {chosen.length > 0 && (
        <ul className="wi-chosen">
          {chosen.map((k) => (
            <li key={k} data-testid="wi-jira-chosen" data-key={k}>
              <KeyTag>{k}</KeyTag>
              <button type="button" className="link" aria-label={`Remove ${k}`} onClick={() => run(removeItem(workspaceId, 'jira', k))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
