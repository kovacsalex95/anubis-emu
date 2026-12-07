import { useEffect, useMemo, useState } from 'react';
import type { RepoInfo } from '../../../shared/api';

/** `ws`: one of the shown workspace's folders, listed first. */
type Repo = RepoInfo & { root: string; ws?: boolean };
import { keyInBranch, NAME_RE, PERMISSION_MODES, suggestSessionName, WORKTREE_RE, type PermissionMode } from '../../../shared/launch';
import { posixBasename, shortenHome } from '../../../shared/paths';
import { paletteFilter } from '../../../shared/palette';
import { useShallow } from 'zustand/react/shallow';
import { activeWorkspaceTabs, useAnubis } from '../store';
import { useUi } from '../ui';
import { launchHere, launchInNewWindow } from '../launch';
import { DirError, type DirProblem } from './DirError';
import { orchestratorTab } from '../tabs';
import { isOrchestratorOf } from '../../../shared/state';
import { Modal } from './ui';
import { pickFolder } from '../folders';

const NEW_TAB = '__new__';
/** The orchestrator's own tab in a workspace that lists its project (`orchestratorTab`), made there when missing. */
const ORCH_TAB = '__orch__';
/** The shell whose Claude Session button opened the dialog: the session starts there (offered only then). */
const THIS_SHELL = '__here__';

/** The project key a session name starts with. */
const keyOf = (name: string) => /^([A-Z][A-Z0-9]*-\d+|NOJIRA-[a-z0-9-]+)/.exec(name)?.[1];

/** Whether a workspace lists the project of orchestrator `name`, so its window has a tab of its own to go to. */
function hasOrchestratorTab(name: string): boolean {
  const key = keyOf(name);
  return !!key && isOrchestratorOf(name, key) && useAnubis.getState().workspaces.some((w) => w.items.projects.includes(key));
}

/** Builds a LaunchSpec; main validates it again (the folder must be under a work folder) and types the line. */
export function NewSessionDialog() {
  const settings = useAnubis((s) => s.settings);
  const home = useAnubis((s) => s.home);
  // The tabs of the shown workspace: a new session lands there.
  const tabs = useAnubis(useShallow(activeWorkspaceTabs));
  const activeTabId = useAnubis((s) => s.activeTabId);
  // Start on a built-in project opens this dialog with its repo, name and tab.
  const [prefill] = useState(() => useUi.getState().newSessionPrefill);
  // The shown workspace's folders come first, and the first is picked when nothing else is asked for.
  const wsDirs = useAnubis(useShallow((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.items.dirs ?? []));
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [multiRoot, setMultiRoot] = useState(false);
  // A project's repo that is not a git repository directly under a work folder is still offered (main checks it again).
  const [other, setOther] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [cwd, setCwd] = useState(prefill?.cwd ?? '');
  const [name, setName] = useState(prefill?.name ?? '');
  const [nameTouched, setNameTouched] = useState(!!prefill);
  const [promptPath, setPromptPath] = useState('');
  const [worktree, setWorktree] = useState('');
  const [mode, setMode] = useState<PermissionMode>(settings?.defaultPermissionMode ?? 'auto');
  const [tabId, setTabId] = useState(() =>
    prefill?.winId ? THIS_SHELL : prefill ? (hasOrchestratorTab(prefill.name) ? ORCH_TAB : (tabs.find((t) => t.projectKey === prefill.key)?.id ?? NEW_TAB)) : (activeTabId ?? NEW_TAB),
  );
  const [problem, setProblem] = useState<DirProblem | null>(null);
  const setError = (error: string) => setProblem(error ? { error } : null);
  const [busy, setBusy] = useState(false);
  const close = () => useUi.getState().openDialog(null);

  useEffect(() => {
    void window.anubis.repos.list().then((groups) => {
      setMultiRoot(groups.length > 1);
      const found = groups.flatMap((g) => g.repos.map((r) => ({ ...r, root: g.root })));
      const flat: Repo[] = [...wsDirs.map((d) => ({ path: d, branch: found.find((r) => r.path === d)?.branch ?? null, root: '', ws: true })), ...found.filter((r) => !wsDirs.includes(r.path))];
      setRepos(flat);
      if (prefill?.cwd && !flat.some((r) => r.path === prefill.cwd)) setOther(prefill.cwd);
    });
  }, []);

  const shown = useMemo(() => paletteFilter(filter, repos ?? [], (r) => `${posixBasename(r.path)} ${r.branch ?? ''}${multiRoot && !r.ws ? ` ${posixBasename(r.root)}` : ''}`), [filter, repos, multiRoot]);

  /** Picks a folder; the name follows it until the user types one. */
  const choose = (path: string, branch: string | null) => {
    setCwd(path);
    if (!nameTouched) setName(suggestSessionName(path, branch));
  };

  // The first repository (or the first match of the filter) is picked by default.
  useEffect(() => {
    if (other) return;
    const first = shown[0];
    if (first && !shown.some((r) => r.path === cwd)) choose(first.path, first.branch);
    // Runs when the shown list changes only (`choose` and `cwd` are read as they are then).
  }, [shown]);

  const nameOk = NAME_RE.test(name);
  const wtOk = worktree === '' || WORKTREE_RE.test(worktree);
  const canLaunch = !!cwd && nameOk && wtOk && !busy;

  /** Null when launched, else why not (also shown). */
  const submit = async (): Promise<string | null> => {
    if (!canLaunch) return null;
    setBusy(true);
    setError('');
    const spec = { cwd, name, permissionMode: mode, ...(promptPath ? { promptPath } : {}), ...(worktree ? { worktree } : {}) };
    if (tabId === THIS_SHELL && prefill?.winId) {
      const res = await launchHere(prefill.winId, spec);
      setBusy(false);
      if (res.ok) close();
      else setProblem({ error: res.error, ...(res.outside ? { outside: res.outside } : {}) });
      return res.ok ? null : res.error;
    }
    const key = keyOf(name);
    let target = tabId;
    // The orchestrator's tab; when the name no longer names one, the project's tab here, else a new tab.
    if (target === ORCH_TAB) target = (key && orchestratorTab(key, name)) || (tabs.find((t) => key && t.projectKey === key)?.id ?? NEW_TAB);
    if (target === NEW_TAB) target = useAnubis.getState().addTab(key ?? name.slice(0, 30), undefined, key);
    const res = await launchInNewWindow(target, spec, key);
    setBusy(false);
    if (res.ok) close();
    else setError(res.error);
    return res.ok ? null : res.error;
  };

  const branchOf = (path: string) => repos?.find((r) => r.path === path)?.branch ?? null;

  return (
    <Modal
      title="New Claude session"
      onClose={close}
      onSubmit={() => void submit()}
      className="form"
      testId="new-session"
      actions={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={!canLaunch} data-testid="ns-launch">
            {busy ? 'Typing…' : 'Type launch line'}
          </button>
        </>
      }
    >
      <label>
        Repository
        <input
          value={filter}
          placeholder="Filter repositories"
          aria-label="Filter repositories"
          onChange={(e) => {
            setOther(null);
            setFilter(e.target.value);
          }}
          data-testid="ns-filter"
          data-autofocus
        />
        <select
          size={Math.min(6, Math.max(2, shown.length + (other ? 1 : 0)))}
          value={cwd}
          onChange={(e) => {
            const p = e.target.value;
            if (p !== other) setOther(null);
            choose(p, branchOf(p));
          }}
          data-testid="ns-repo"
          aria-label="Repository"
        >
          {repos === null && <option disabled>loading…</option>}
          {other && <option value={other}>{shortenHome(other, home)}</option>}
          {repos?.length === 0 && !other && <option disabled>no git repositories under {settings?.workspaceRoots.map((r) => shortenHome(r, home)).join(', ') || 'the work folders'}</option>}
          {shown.map((r) => (
            <option key={r.path} value={r.path}>
              {posixBasename(r.path)}
              {r.branch ? `  (${r.branch})` : ''}
              {r.ws ? '  · workspace' : multiRoot ? `  · ${shortenHome(r.root, home)}` : ''}
            </option>
          ))}
        </select>
        <div className="f-row">
          <small className="grow">{cwd ? shortenHome(cwd, home) : 'Pick a repository'}{keyInBranch(branchOf(cwd)) ? ` · branch key ${keyInBranch(branchOf(cwd))}` : ''}</small>
          <button
            type="button"
            className="btn"
            data-testid="ns-other"
            onClick={() =>
              void pickFolder(settings?.workspaceRoots[0]).then((p) => {
                if (!p) return;
                setOther(p);
                choose(p, null);
              })
            }
          >
            Other folder…
          </button>
        </div>
      </label>
      <label>
        Name
        <input
          value={name}
          maxLength={60}
          placeholder="PROJ-123 · orch"
          onChange={(e) => {
            setNameTouched(true);
            setName(e.target.value);
          }}
          className={name && !nameOk ? 'invalid' : ''}
          data-testid="ns-name"
        />
        <small>
          Letters, digits, space, ·, _, - and . (at most 60). Used as <code>-n</code>.
        </small>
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
        <small>
          Only the path is typed: <code>"$(cat '…')"</code>.
        </small>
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
          <select value={tabId} onChange={(e) => setTabId(e.target.value)} data-testid="ns-tab">
            {prefill?.winId && <option value={THIS_SHELL}>This shell</option>}
            {(tabId === ORCH_TAB || hasOrchestratorTab(name)) && <option value={ORCH_TAB}>The orchestrator's tab</option>}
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
        {settings?.autoEnter ? 'The line is typed and Enter is sent after 300 ms.' : 'The line is typed at the prompt. Read it, then press Enter yourself.'}
      </p>
      <DirError problem={problem} retry={submit} onDone={(error) => setError(error ?? '')} testId="ns-error" />
    </Modal>
  );
}
