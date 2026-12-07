import { useEffect, useMemo, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { Folder, FolderPlus, Home, SquareTerminal, X } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { pickerOptions, type PickerOption } from '../../../shared/folderPicker';
import { shortenHome } from '../../../shared/paths';
import { cancelPane, liveCwd, pickPaneFolder } from '../actions';
import { checkFolder, pickFolder } from '../folders';
import { useAnubis } from '../store';
import { useUi } from '../ui';
import { addItem, removeItem } from '../workspaceItems';
import { DirError, type DirProblem } from './DirError';
import { revealWindow } from './TabView';
import { IconButton } from './ui';

const LABELS: Record<PickerOption['kind'], string> = { source: 'Where the shell is', dir: 'Workspace folder', home: 'Home' };
const ICONS = { source: SquareTerminal, dir: Folder, home: Home };

/**
 * A new shell's pane before it starts (decisions.md "New shells start with a folder picker"): the source shell's live
 * folder (preselected, so Enter keeps "new shells open in the live folder"), the workspace's folders (each with ×),
 * home, and "+ Add folder…", which checks a folder as the workspace dialog does, adds it to the workspace and opens
 * the shell there. ↑/↓ move, Enter or a click picks, Escape closes the pane with nothing started.
 */
export function FolderPickerPanel(props: IDockviewPanelProps) {
  const paneId = props.api.id;
  const pane = useUi((s) => s.pendingPanes[paneId]);
  const home = useAnubis((s) => s.home);
  const wsId = useAnubis((s) => s.tabs.find((t) => t.id === pane?.tabId)?.workspaceId);
  const dirs = useAnubis(useShallow((s) => s.workspaces.find((w) => w.id === wsId)?.items.dirs ?? []));
  const stored = useAnubis((s) => s.windows.find((w) => w.id === pane?.sourceWinId)?.cwd);
  const [source, setSource] = useState<string | undefined>(stored);
  const [sel, setSel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<DirProblem | null>(null);
  const [adding, setAdding] = useState(false);
  const [typed, setTyped] = useState('');
  const root = useRef<HTMLDivElement>(null);

  // The source shell's folder now (the folder a new shell opens in when nothing else is picked).
  const sourceWinId = pane?.sourceWinId;
  const sourceRead = useRef<Promise<string | undefined> | null>(null);
  useEffect(() => {
    if (!sourceWinId) return;
    let live = true;
    sourceRead.current = liveCwd(sourceWinId);
    void sourceRead.current.then((c) => live && c && setSource(c));
    return () => {
      live = false;
    };
  }, [sourceWinId]);
  useEffect(() => {
    root.current?.focus();
    const sub = props.api.onDidActiveChange((e) => e.isActive && root.current?.focus());
    return () => sub.dispose();
  }, [props.api]);

  const options = useMemo(() => pickerOptions({ source, dirs, home }), [source, dirs, home]);
  const at = Math.min(sel, options.length - 1);

  const pick = async (path: string, kind?: PickerOption['kind']): Promise<string | null> => {
    if (busy) return null;
    setBusy(true);
    // Enter right away still means where the shell is now, not where it was stored.
    const folder = kind === 'source' ? ((await sourceRead.current) ?? path) : path;
    const err = await pickPaneFolder(paneId, folder);
    setBusy(false);
    if (err) setProblem({ error: err });
    else revealWindow(paneId);
    return err;
  };
  /** + Add folder: checked like the workspace dialog's, stored in the workspace, then the shell opens there. */
  const add = async (raw: string): Promise<string | null> => {
    setProblem(null);
    const c = await checkFolder(raw);
    if (!c.ok) {
      setProblem(c);
      return c.error;
    }
    const err = wsId ? await addItem(wsId, 'dirs', c.path) : null;
    if (err) {
      setProblem({ error: err });
      return err;
    }
    return pick(c.path);
  };
  const remove = (path: string) =>
    wsId &&
    void removeItem(wsId, 'dirs', path).then((err) => {
      if (err) setProblem({ error: err });
    });

  if (!pane) return null;
  return (
    <div
      className="folder-picker"
      ref={root}
      tabIndex={-1}
      data-testid="folder-picker"
      data-pane-id={paneId}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).tagName === 'INPUT') return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          setSel(Math.max(0, Math.min(options.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))));
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const o = options[at];
          if (o) void pick(o.path, o.kind);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelPane(paneId);
        }
      }}
    >
      <h3>Open the new shell in</h3>
      <ul className="fp-list" role="listbox" aria-label="Folder for the new shell">
        {options.map((o, i) => {
          const Icon = ICONS[o.kind];
          return (
            <li
              key={o.path}
              role="option"
              aria-selected={i === at}
              className={i === at ? 'fp-option on' : 'fp-option'}
              data-testid="fp-option"
              data-kind={o.kind}
              data-path={o.path}
              onMouseEnter={() => setSel(i)}
              onClick={() => void pick(o.path, o.kind)}
            >
              <Icon size={14} aria-hidden />
              <span className="fp-path" title={o.path}>
                {shortenHome(o.path, home)}
              </span>
              <small>{LABELS[o.kind]}</small>
              {o.kind === 'dir' && (
                <IconButton
                  icon={X}
                  size="sm"
                  label={`Remove ${o.path} from the workspace`}
                  testId="fp-remove"
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(o.path);
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
      {adding ? (
        <div className="f-row fp-add">
          <input
            autoFocus
            value={typed}
            placeholder="~/dev/app"
            aria-label="Folder to add"
            onChange={(e) => {
              setTyped(e.target.value);
              setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && typed.trim()) {
                e.preventDefault();
                void add(typed);
              } else if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                setAdding(false);
                setProblem(null);
                root.current?.focus();
              }
            }}
            data-testid="fp-add-input"
          />
          <button type="button" className="btn" disabled={!typed.trim() || busy} onClick={() => void add(typed)} data-testid="fp-add-go">
            {busy ? 'Opening…' : 'Add and open'}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void pickFolder(dirs[0], (error) => setProblem({ error })).then((p) => {
                if (!p) return;
                setTyped(p);
                void checkFolder(p).then((c) => !c.ok && setProblem(c));
              })
            }
            data-testid="fp-add-browse"
          >
            Browse…
          </button>
        </div>
      ) : (
        <button type="button" className="btn fp-add-open" onClick={() => setAdding(true)} data-testid="fp-add">
          <FolderPlus size={14} aria-hidden /> Add folder…
        </button>
      )}
      <DirError problem={problem} retry={() => add(typed)} onDone={(error) => setProblem(error ? { error } : null)} testId="fp-error" />
      <small className="hint">↑/↓ choose · Enter opens the shell · Esc closes this pane</small>
    </div>
  );
}
