import { useEffect, useState } from 'react';
import { BUILTIN_STATUSES, IMPORT_SOURCE_LABELS, type BuiltinStatus, type ImportCandidate } from '../../../../shared/projects';
import { useUi } from '../../ui';
import { useJira } from '../../jira';
import { useProjects } from '../../projects';
import { Modal } from '../ui';

/** The sprint's issues the page already has, for the import (main makes no network call for it). */
export function sprintHints(): { key: string; title: string }[] {
  const sprint = useJira.getState().sprint;
  return sprint?.ok ? sprint.issues.slice(0, 200).map((i) => ({ key: i.key, title: i.summary.slice(0, 300) })) : [];
}

/**
 * The import without a provider: a checklist of candidates from local sources (plan folders, orchestrator repos,
 * recent sessions, the Jira sprint). Nothing is ticked at first and nothing is added silently.
 */
export function ImportDialog() {
  const [list, setList] = useState<ImportCandidate[] | null>(null);
  const [picked, setPicked] = useState<Record<string, BuiltinStatus>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => useUi.getState().openDialog(null);

  useEffect(() => {
    void window.anubis.projects.importCandidates(sprintHints()).then(setList, (e) => setError(String(e)));
  }, []);

  const toggle = (c: ImportCandidate) =>
    setPicked((p) => {
      const next = { ...p };
      if (c.key in next) delete next[c.key];
      else next[c.key] = c.status;
      return next;
    });

  const submit = async () => {
    if (!list || busy) return;
    const chosen = list.filter((c) => c.key in picked);
    if (chosen.length === 0) return;
    setBusy(true);
    const res = await window.anubis.projects.addMany(
      chosen.map((c) => ({
        key: c.key,
        title: c.title,
        repos: c.repos,
        status: picked[c.key]!,
        ...(c.jiraKey ? { jiraKey: c.jiraKey } : {}),
        ...(c.docsDir ? { docsDir: c.docsDir } : {}),
      })),
    );
    setBusy(false);
    if (!res.ok) return setError(res.error);
    useProjects.setState({ list: res.projects });
    if (res.skipped?.length) setError(`Not added: ${res.skipped.join('; ')}`);
    else close();
  };

  const n = Object.keys(picked).length;
  return (
    <Modal
      title="Import projects"
      onClose={close}
      onSubmit={() => void submit()}
      className="form"
      testId="import-dialog"
      actions={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={n === 0 || busy} data-testid="import-confirm">
            {n === 0 ? 'Add' : `Add ${n}`}
          </button>
        </>
      }
    >
      {list === null && !error && <p className="v-note">Looking…</p>}
      {list?.length === 0 && <p className="v-note">Nothing to import: no plan folders, orchestrator repos, recent sessions or sprint issues that are not projects already.</p>}
      {list && list.length > 0 && (
        <div className="imp-list">
          {list.map((c) => (
            <div key={c.key} className="imp-row" data-testid="import-row" data-key={c.key}>
              <input type="checkbox" checked={c.key in picked} onChange={() => toggle(c)} aria-label={`Import ${c.key}`} data-testid="import-check" />
              <span className="imp-key">{c.key}</span>
              <span className="imp-title" title={c.title}>
                {c.title}
              </span>
              <select value={picked[c.key] ?? c.status} onChange={(e) => setPicked((p) => ({ ...p, [c.key]: e.target.value as BuiltinStatus }))} aria-label={`Status of ${c.key}`}>
                {BUILTIN_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <span className="imp-src" title={c.repos.join('\n')}>
                {c.sources.map((s) => IMPORT_SOURCE_LABELS[s]).join(', ')}
                {c.detail ? ` · ${c.detail}` : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {error && (
        <p className="error" data-testid="import-error">
          {error}
        </p>
      )}
    </Modal>
  );
}
