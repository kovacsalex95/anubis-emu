import { useEffect, useState } from 'react';
import type { ListItem } from '../../../../shared/provider';
import { useUi } from '../../ui';
import { useMetaView } from '../../meta';
import { useProjects } from '../../projects';
import { sprintHints } from '../projects/ImportDialog';
import { Modal } from '../ui';

type Row = ListItem & { key: string };

/**
 * The import with a provider: its `import` action lists the candidates (plans, orchestrator repos, recent sessions, the
 * sprint and the built-in list the page passes in). A checklist with the suggested status editable; confirming sends
 * `add` with the status for each ticked one. Nothing is ticked at first and nothing is added silently.
 */
export function ProviderImportDialog() {
  const view = useMetaView((s) => s.view);
  const provider = view?.ok ? view.provider : undefined;
  const statuses = provider?.statuses.length ? provider.statuses : ['candidate'];
  const [list, setList] = useState<Row[] | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const close = () => useUi.getState().openDialog(null);

  useEffect(() => {
    const jira = sprintHints().map((i) => ({ key: i.key, title: i.title.slice(0, 100) }));
    void (async () => {
      // the built-in list is not loaded while a provider's view is shown
      await useProjects.getState().load().catch(() => undefined);
      const b = useProjects.getState().list.map((p) => ({ key: p.key, title: p.title.slice(0, 200), status: p.status }));
      const res = await window.anubis.providers.action({ action: 'import', args: { jira: JSON.stringify(jira), builtin: JSON.stringify(b) } });
      if (!res.ok) return setError(res.error);
      if (res.kind !== 'list') return setError('the provider did not answer with a list');
      setList(res.items.filter((i): i is Row => !!i.key && i.action === 'add'));
    })().catch((e: unknown) => setError(String(e)));
  }, []);

  const toggle = (r: Row) =>
    setPicked((p) => {
      const next = { ...p };
      if (r.key in next) delete next[r.key];
      else next[r.key] = r.status && statuses.includes(r.status) ? r.status : statuses[0]!;
      return next;
    });

  const submit = async () => {
    if (!list || progress) return;
    const chosen = list.filter((r) => r.key in picked);
    if (chosen.length === 0) return;
    const failed: string[] = [];
    for (const [i, r] of chosen.entries()) {
      setProgress(`Adding ${i + 1} of ${chosen.length}…`);
      const res = await window.anubis.providers.action({ action: 'add', key: r.key, args: { status: picked[r.key]!, title: r.title } });
      if (!res.ok) failed.push(`${r.key}: ${res.error}`);
    }
    setProgress('');
    void useMetaView.getState().load(true);
    if (failed.length) {
      setError(`Not added: ${failed.join('; ')}`);
      setList(list.filter((r) => failed.some((f) => f.startsWith(`${r.key}:`))));
      setPicked({});
    } else close();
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
          <button type="submit" className="btn primary" disabled={n === 0 || !!progress} data-testid="import-confirm">
            {n === 0 ? 'Add' : `Add ${n}`}
          </button>
        </>
      }
    >
      {list === null && !error && <p className="v-note">Looking…</p>}
      {list?.length === 0 && <p className="v-note">Nothing to import: no plan folders, orchestrator repos, recent sessions or sprint issues that are not projects already.</p>}
      {list && list.length > 0 && (
        <div className="imp-list" data-mode="provider">
          {list.map((r) => (
            <div key={r.key} className="imp-row" data-testid="import-row" data-key={r.key}>
              <input type="checkbox" checked={r.key in picked} onChange={() => toggle(r)} aria-label={`Import ${r.key}`} data-testid="import-check" />
              <span className="imp-key">{r.key}</span>
              <span className="imp-title" title={r.title}>
                {r.title}
              </span>
              <select
                value={picked[r.key] ?? (r.status && statuses.includes(r.status) ? r.status : statuses[0])}
                onChange={(e) => setPicked((p) => ({ ...p, [r.key]: e.target.value }))}
                aria-label={`Status of ${r.key}`}
              >
                {statuses.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <span className="imp-src" title={r.reason}>
                {r.source ?? ''}
              </span>
            </div>
          ))}
        </div>
      )}
      {progress && <p className="v-note">{progress}</p>}
      {error && (
        <p className="error" data-testid="import-error">
          {error}
        </p>
      )}
    </Modal>
  );
}
