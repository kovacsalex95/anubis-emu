import { useEffect, useState } from 'react';
import type { RepoGroup } from '../../../../shared/api';
import { normalizeKey } from '../../../../shared/projects';
import { posixBasename } from '../../../../shared/paths';
import { useUi } from '../../ui';
import { useProjects } from '../../projects';
import { Modal } from '../ui';
import { pickFolder } from '../../folders';

/**
 * New project and Edit. Title, key (a Jira key or a slug, which becomes `NOJIRA-<slug>`), repos picked from the work
 * folders, the Jira key and the docs folder (where ready jobs are looked for). Main checks it all again.
 */
export function ProjectDialog() {
  const req = useUi((s) => s.projectDraft);
  const d = req?.draft ?? {};
  const [title, setTitle] = useState(d.title ?? '');
  const [key, setKey] = useState(d.key ?? '');
  const [keyTouched, setKeyTouched] = useState(!!d.key);
  const [repos, setRepos] = useState<string[]>(d.repos ?? []);
  const [jiraKey, setJiraKey] = useState(d.jiraKey ?? '');
  const [docsDir, setDocsDir] = useState(d.docsDir ?? '');
  const [groups, setGroups] = useState<RepoGroup[] | null>(null);
  const [filter, setFilter] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => useUi.getState().openDialog(null);

  useEffect(() => {
    void window.anubis.repos.list().then(setGroups);
  }, []);

  // The key follows the title until it is typed into (a new project only).
  const shownKey = keyTouched || req?.originalKey ? key : title ? (normalizeKey(title) ?? '') : '';
  const finalKey = normalizeKey(shownKey);
  const q = filter.trim().toLowerCase();
  const toggle = (r: string) => setRepos((rs) => (rs.includes(r) ? rs.filter((x) => x !== r) : [...rs, r]));
  const inGroups = (r: string) => (groups ?? []).some((g) => g.repos.some((x) => x.path === r));

  const submit = async () => {
    if (!finalKey || !title.trim() || busy) return;
    setBusy(true);
    setError('');
    const res = await window.anubis.projects.save(
      {
        key: finalKey,
        title: title.trim(),
        repos,
        ...(jiraKey.trim() ? { jiraKey: jiraKey.trim() } : {}),
        ...(docsDir.trim() ? { docsDir: docsDir.trim() } : {}),
      },
      req?.originalKey ?? null,
    );
    setBusy(false);
    if (!res.ok) return setError(res.error);
    useProjects.setState({ list: res.projects });
    close();
  };

  return (
    <Modal
      title={req?.originalKey ? `Edit ${req.originalKey}` : 'New project'}
      onClose={close}
      onSubmit={() => void submit()}
      className="form"
      testId="project-dialog"
      actions={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!finalKey || !title.trim() || busy} data-testid="pd-save">
            {req?.originalKey ? 'Save' : 'Add project'}
          </button>
        </>
      }
    >
      <label>
        Title
        <input data-autofocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} data-testid="pd-title" />
      </label>
      <div className="f-row">
        <label>
          Key
          <input
            value={shownKey}
            maxLength={80}
            placeholder="ABC-123 or a slug"
            onChange={(e) => {
              setKeyTouched(true);
              setKey(e.target.value);
            }}
            className={shownKey && !finalKey ? 'invalid' : ''}
            data-testid="pd-key"
          />
          <small>{finalKey && finalKey !== shownKey.trim() ? `Saved as ${finalKey}` : 'A Jira key, or a slug (NOJIRA-…)'}</small>
        </label>
        <label>
          Jira key (optional)
          <input value={jiraKey} maxLength={40} placeholder="ABC-123" onChange={(e) => setJiraKey(e.target.value)} data-testid="pd-jira" />
        </label>
      </div>
      <label>
        Repositories
        <input className="repo-filter" value={filter} placeholder="Filter repositories" onChange={(e) => setFilter(e.target.value)} aria-label="Filter repositories" />
        <div className="pd-repos" data-testid="pd-repos">
          {groups === null && <span className="v-note">loading…</span>}
          {groups !== null && repos.filter((r) => !inGroups(r)).map((r) => <RepoCheck key={r} repo={r} on toggle={toggle} />)}
          {(groups ?? []).map((g) => {
            const list = g.repos.map((r) => r.path).filter((r) => !q || r.toLowerCase().includes(q));
            if (list.length === 0) return null;
            return (
              <div key={g.root}>
                {(groups?.length ?? 0) > 1 && <div className="pd-root">{g.root}</div>}
                {list.map((r) => (
                  <RepoCheck key={r} repo={r} on={repos.includes(r)} toggle={toggle} />
                ))}
              </div>
            );
          })}
        </div>
        <small>Start opens the first one checked. {repos.length > 0 ? `${repos.length} checked.` : ''}</small>
      </label>
      <label>
        Docs folder (optional)
        <div className="f-row">
          <input value={docsDir} placeholder="/abs/path (ready jobs are looked for here)" onChange={(e) => setDocsDir(e.target.value)} data-testid="pd-docs" />
          <button
            type="button"
            className="btn"
            onClick={() =>
              void pickFolder(docsDir || repos[0]).then((p) => {
                if (p) setDocsDir(p);
              })
            }
          >
            Browse…
          </button>
        </div>
      </label>
      {error && (
        <p className="error" data-testid="pd-error">
          {error}
        </p>
      )}
    </Modal>
  );
}

function RepoCheck({ repo, on, toggle }: { repo: string; on: boolean; toggle: (r: string) => void }) {
  return (
    <label className="pd-repo">
      <input type="checkbox" checked={on} onChange={() => toggle(repo)} data-testid="pd-repo" data-repo={repo} />
      <span title={repo}>{posixBasename(repo)}</span>
    </label>
  );
}
