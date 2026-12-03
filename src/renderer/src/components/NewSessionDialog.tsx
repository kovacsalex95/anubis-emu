import { useEffect, useState } from 'react';
import { NAME_RE, PERMISSION_MODES, WORKTREE_RE, type PermissionMode } from '../../../shared/launch';
import { useAnubis } from '../store';
import { useUi } from '../ui';
import { launchInNewWindow } from '../launch';

const NEW_TAB = '__new__';

/** Builds a LaunchSpec; main validates it again and types the line. */
export function NewSessionDialog() {
  const settings = useAnubis((s) => s.settings);
  const tabs = useAnubis((s) => s.tabs);
  const activeTabId = useAnubis((s) => s.activeTabId);
  const [repos, setRepos] = useState<string[] | null>(null);
  const [cwd, setCwd] = useState('');
  const [name, setName] = useState('');
  const [promptPath, setPromptPath] = useState('');
  const [worktree, setWorktree] = useState('');
  const [mode, setMode] = useState<PermissionMode>(settings?.defaultPermissionMode ?? 'auto');
  const [tabId, setTabId] = useState(activeTabId ?? NEW_TAB);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => useUi.getState().openDialog(null);

  useEffect(() => {
    void window.anubis.repos.list().then((r) => {
      setRepos(r);
      if (r[0]) setCwd((c) => c || r[0]!);
    });
  }, []);

  const nameOk = NAME_RE.test(name);
  const wtOk = worktree === '' || WORKTREE_RE.test(worktree);
  const canLaunch = !!cwd && nameOk && wtOk && !busy;

  const submit = async () => {
    if (!canLaunch) return;
    setBusy(true);
    setError('');
    const key = /^([A-Z][A-Z0-9]*-\d+|NOJIRA-[a-z0-9-]+)/.exec(name)?.[1];
    let target = tabId;
    if (target === NEW_TAB) target = useAnubis.getState().addTab(key ?? name.slice(0, 30), undefined, key);
    const res = await launchInNewWindow(
      target,
      {
        cwd,
        name,
        permissionMode: mode,
        ...(promptPath ? { promptPath } : {}),
        ...(worktree ? { worktree } : {}),
      },
      key,
    );
    setBusy(false);
    if (res.ok) close();
    else setError(res.error);
  };

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <form
        className="modal form"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        data-testid="new-session"
      >
        <h3>New Claude session</h3>
        <div className="modal-body">
        <label>
          Repository
          <select value={cwd} onChange={(e) => setCwd(e.target.value)} data-testid="ns-repo">
            {repos === null && <option>loading…</option>}
            {repos?.length === 0 && <option value="">no git repositories under {settings?.devRoot}</option>}
            {repos?.map((r) => (
              <option key={r} value={r}>
                {r.split('/').pop()}
              </option>
            ))}
          </select>
        </label>
        <label>
          Name
          <input
            autoFocus
            value={name}
            maxLength={60}
            placeholder="PROJ-123 · orch"
            onChange={(e) => setName(e.target.value)}
            className={name && !nameOk ? 'invalid' : ''}
            data-testid="ns-name"
          />
          <small>Letters, digits, space, ·, _, - and . (at most 60). Used as <code>-n</code>.</small>
        </label>
        <label>
          Prompt file (optional)
          <div className="f-row">
            <input value={promptPath} placeholder="/abs/path/prompt.md" onChange={(e) => setPromptPath(e.target.value)} data-testid="ns-prompt" />
            <button
              type="button"
              className="btn"
              onClick={() =>
                void window.anubis.dialog.pickPromptFile().then((p) => {
                  if (p) setPromptPath(p);
                })
              }
            >
              Browse…
            </button>
          </div>
          <small>Only the path is typed: <code>"$(cat '…')"</code>.</small>
        </label>
        <div className="f-row">
          <label>
            Worktree (optional)
            <input value={worktree} placeholder="proj-123" onChange={(e) => setWorktree(e.target.value)} className={wtOk ? '' : 'invalid'} />
          </label>
          <label>
            Permission mode
            <select value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)} data-testid="ns-mode">
              {PERMISSION_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label>
            Tab
            <select value={tabId} onChange={(e) => setTabId(e.target.value)}>
              {tabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
              <option value={NEW_TAB}>New tab</option>
            </select>
          </label>
        </div>
        <p className="hint">
          {settings?.autoEnter
            ? 'The line is typed and Enter is sent after 300 ms.'
            : 'The line is typed at the prompt. Read it, then press Enter yourself.'}
        </p>
        {error && (
          <p className="error" data-testid="ns-error">
            {error}
          </p>
        )}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!canLaunch} data-testid="ns-launch">
            {busy ? 'Typing…' : 'Type launch line'}
          </button>
        </div>
      </form>
    </div>
  );
}
