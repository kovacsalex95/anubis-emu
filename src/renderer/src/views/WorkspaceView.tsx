import { useRef, useState, type KeyboardEvent } from 'react';
import { Folder, FolderPlus } from 'lucide-react';
import type { Workspace } from '../../../shared/state';
import { isMenuKey, listStep } from '../../../shared/listNav';
import { shortenHome } from '../../../shared/paths';
import { COLOR_HEX } from '../colors';
import { FolderField } from '../components/FolderField';
import { IconButton, Row, SectionHeader } from '../components/ui';
import { useAnubis } from '../store';
import { anchorUnder, useUi } from '../ui';
import { folderMenu, removeFolderAsked, useMissingDirs } from './workspace/folderActions';

/**
 * The Workspace view (decisions.md "The Workspace view"): an overview of the shown workspace, in sections. Its header
 * is the workspace's name and colour; "Folders" lists the workspace's own folders (`items.dirs`, in their stored
 * order) with Add, and a right-click menu per folder. More sections (statistics) go under Folders later.
 */
export function WorkspaceView() {
  const ws = useAnubis((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId));
  return (
    <>
      <SectionHeader title="Workspace" />
      {ws && (
        <div className="view-body wsv" data-testid="workspace-panel" data-workspace-id={ws.id}>
          <div className="wsv-head" data-testid="wsv-head">
            <span className="ws-color" style={{ background: COLOR_HEX[ws.color] }} aria-hidden />
            <span className="wsv-name" data-testid="wsv-name">
              {ws.title}
            </span>
          </div>
          {/* Keyed by workspace: switching resets the cursor and closes a half-typed Add. */}
          <FoldersSection key={ws.id} ws={ws} />
        </div>
      )}
    </>
  );
}

function FoldersSection({ ws }: { ws: Workspace }) {
  const dirs = ws.items.dirs;
  const home = useAnubis((s) => s.home);
  const missing = useMissingDirs(ws.id, dirs);
  const [adding, setAdding] = useState(false);
  const [sel, setSel] = useState(0);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const at = Math.min(sel, Math.max(dirs.length - 1, 0));

  const focusRow = (i: number) => {
    setSel(i);
    rows.current[i]?.focus();
  };
  const openMenu = (dir: string, x: number, y: number) =>
    useUi.getState().openContextMenu({ label: dir, x, y, items: folderMenu(ws.id, dir, missing.has(dir), ws.title) });

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const dir = dirs[at];
    if (!dir) return;
    const next = listStep(e.key, at, dirs.length);
    if (next !== null) {
      e.preventDefault();
      focusRow(next);
    } else if (e.key === 'Delete') {
      e.preventDefault();
      removeFolderAsked(ws.id, dir, ws.title);
    } else if (isMenuKey(e)) {
      e.preventDefault();
      const p = anchorUnder(rows.current[at]);
      openMenu(dir, p.x, p.y);
    }
  };

  return (
    <section className="wsv-section" data-testid="wsv-folders" aria-label="Folders">
      <SectionHeader variant="group" title="Folders" count={dirs.length}>
        <IconButton icon={FolderPlus} size="sm" label="Add a folder" active={adding} onClick={() => setAdding(!adding)} testId="wsv-add" />
      </SectionHeader>
      {adding && (
        <div className="wsv-add" data-testid="wsv-add-field">
          <FolderField workspaceId={ws.id} testId="wsv-dir" autoFocus="mount" onAdded={() => setAdding(false)} onEscape={() => setAdding(false)} />
        </div>
      )}
      {dirs.length === 0 && !adding && (
        <div className="wsv-empty" data-testid="wsv-empty">
          <p className="v-note">No folders yet. New session lists a workspace&apos;s folders first, and a new shell can open in one.</p>
          <button type="button" className="btn" onClick={() => setAdding(true)} data-testid="wsv-empty-add">
            <FolderPlus size={14} aria-hidden /> Add folder…
          </button>
        </div>
      )}
      {dirs.length > 0 && (
        <div role="listbox" aria-label={`Folders of ${ws.title}`} onKeyDown={onKeyDown}>
          {dirs.map((d, i) => {
            const gone = missing.has(d);
            return (
              <Row
                key={d}
                ref={(el) => {
                  rows.current[i] = el;
                }}
                role="option"
                aria-selected={i === at}
                tabIndex={i === at ? 0 : -1}
                selected={i === at}
                title={gone ? `${d} (missing: the folder no longer exists)` : d}
                testId="wsv-dir"
                data-path={d}
                data-missing={gone || undefined}
                onClick={() => focusRow(i)}
                // The row that has the focus is the one the keys act on, however it got there (Tab, a click, a script).
                onFocus={() => setSel(i)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  focusRow(i);
                  openMenu(d, e.clientX, e.clientY);
                }}
              >
                <Folder size={14} aria-hidden />
                {/* Cut from the left: the last folders are what tells two paths apart. */}
                <span className={gone ? 'row-name wsv-path row-dim' : 'row-name wsv-path'}>
                  <bdi>{shortenHome(d, home)}</bdi>
                </span>
                {gone && (
                  <span className="row-meta" data-testid="wsv-missing">
                    missing
                  </span>
                )}
              </Row>
            );
          })}
        </div>
      )}
    </section>
  );
}
