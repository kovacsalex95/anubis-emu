import { useState } from 'react';
import { useAnubis } from '../store';
import { checkFolder, pickFolder, reason } from '../folders';
import { addItem } from '../workspaceItems';
import { DirError, type DirProblem } from './DirError';

export type FolderFieldProps = {
  workspaceId: string;
  /** The prefix of every test id: `<testId>-input`, `-add`, `-browse`, `-error` (and `-error-add-root`). */
  testId: string;
  /** `dialog`: the Modal focuses it when it opens (`data-autofocus`); `mount`: focused as soon as it shows. */
  autoFocus?: 'dialog' | 'mount';
  /** A folder was added to the workspace (the field is empty again). */
  onAdded?: (path: string) => void;
  /** Escape in the field (left alone when not given). */
  onEscape?: () => void;
};

/**
 * Adds a folder to a workspace (decisions.md "Workspace items"): typed (on Windows also `C:\…`) or picked with
 * Browse…, which fills the field and checks it there; Add stores it through main. The reason a folder is refused
 * shows right under the row, with "Add as a work folder and continue" when it is only outside every work folder.
 * Used by the items dialog and the Workspace view.
 */
export function FolderField({ workspaceId, testId, autoFocus, onAdded, onEscape }: FolderFieldProps) {
  const roots = useAnubis((s) => s.settings?.workspaceRoots);
  const [path, setPath] = useState('');
  const [problem, setProblem] = useState<DirProblem | null>(null);
  const [busy, setBusy] = useState(false);
  /** Checks and adds; null when added, else why not (also shown). */
  const add = async (raw: string): Promise<string | null> => {
    setBusy(true);
    setProblem(null);
    try {
      const c = await checkFolder(raw);
      if (!c.ok) {
        setProblem(c);
        return c.error;
      }
      const err = await addItem(workspaceId, 'dirs', c.path).catch((e: unknown) => `Not saved: ${reason(e)}`);
      if (err) setProblem({ error: err });
      else {
        setPath('');
        onAdded?.(c.path);
      }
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
    const c = await checkFolder(picked);
    setBusy(false);
    if (!c.ok) setProblem(c);
  };
  return (
    <>
      <div className="f-row">
        <input
          value={path}
          placeholder="~/dev/app"
          aria-label="Folder"
          autoFocus={autoFocus === 'mount'}
          onChange={(e) => {
            setPath(e.target.value);
            setProblem(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              if (path.trim() && !busy) void add(path);
            } else if (e.key === 'Escape' && onEscape) {
              e.preventDefault();
              e.stopPropagation();
              onEscape();
            }
          }}
          data-testid={`${testId}-input`}
          {...(autoFocus === 'dialog' ? { 'data-autofocus': true } : {})}
        />
        <button type="button" className="btn" disabled={!path.trim() || busy} onClick={() => void add(path)} data-testid={`${testId}-add`}>
          {busy ? 'Checking…' : 'Add'}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => void browse()} data-testid={`${testId}-browse`}>
          Browse…
        </button>
      </div>
      <DirError problem={problem} retry={() => add(path)} onDone={(error) => setProblem(error ? { error } : null)} testId={`${testId}-error`} />
    </>
  );
}
