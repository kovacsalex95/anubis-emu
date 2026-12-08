import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Copy, FileOutput, FilePlus, FolderInput, Pencil, StickyNote, Trash2 } from 'lucide-react';
import { sortedWorkspaces } from '../../../shared/workspaces';
import { Row, SectionHeader } from '../components/ui';
import type { MenuItem } from '../components/ui/Menu';
import { deleteNoteAsked, exportNote, newScratch, openNote, refreshNotes, renameNote, transferNote, useNotes } from '../notes';
import { useAnubis } from '../store';
import { useUi } from '../ui';

/**
 * The Notes view: the shown workspace's notes (decisions.md "Notes"), + Scratch on top. A listbox with one tab stop:
 * ↑/↓/Home/End move, Enter or a click opens the note in place of the tab, F2 or a double-click renames in place,
 * Delete asks and trashes, and the menu key or a right-click opens the note's menu.
 */
export function NotesView() {
  const workspaceId = useAnubis((s) => s.activeWorkspaceId);
  const open = useAnubis((s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.openNote ?? null);
  const list = useNotes((s) => s.lists[workspaceId]);
  const flash = useNotes((s) => s.flash);
  const renaming = useNotes((s) => s.renaming);
  const [cursor, setCursor] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void refreshNotes(workspaceId);
  }, [workspaceId]);

  const names = (list ?? []).map((n) => n.name);
  const current = cursor && names.includes(cursor) ? cursor : (open && names.includes(open) ? open : (names[0] ?? null));
  const focusRow = (name: string) => {
    setCursor(name);
    requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>(`[data-note="${CSS.escape(name)}"]`)?.focus());
  };

  const onKey = (e: KeyboardEvent) => {
    if (renaming || !current) return;
    const i = names.indexOf(current);
    const go = (n: number) => names[n] !== undefined && focusRow(names[n]);
    if (e.key === 'ArrowDown') go(Math.min(names.length - 1, i + 1));
    else if (e.key === 'ArrowUp') go(Math.max(0, i - 1));
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(names.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') void openNote(workspaceId, current);
    else if (e.key === 'F2') useNotes.setState({ renaming: { workspaceId, name: current } });
    else if (e.key === 'Delete') deleteNoteAsked(workspaceId, current);
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      const r = (e.target as HTMLElement).getBoundingClientRect();
      noteMenu(workspaceId, current, r.left + 20, r.bottom + 2);
    } else return;
    e.preventDefault();
  };

  return (
    <>
      <SectionHeader title="Notes" count={list?.length} />
      <div className="sv-actions">
        <button
          type="button"
          className="btn sv-btn"
          title="A new scratch note in this workspace"
          data-testid="new-scratch"
          onClick={() => void newScratch(workspaceId).then((n) => n && setCursor(n))}
        >
          <FilePlus size={14} aria-hidden /> Scratch
        </button>
      </div>
      <div className="view-body" data-testid="notes-panel">
        {list && list.length === 0 && <p className="v-note">No notes in this workspace yet.</p>}
        <div ref={listRef} role="listbox" aria-label="Notes" className="n-list" onKeyDown={onKey} data-testid="notes-list">
          {names.map((name) =>
            renaming && renaming.workspaceId === workspaceId && renaming.name === name ? (
              <RenameRow key={name} workspaceId={workspaceId} name={name} onDone={(to) => focusRow(to ?? name)} />
            ) : (
              <Row
                key={name}
                role="option"
                aria-selected={name === open}
                selected={name === open}
                tabIndex={name === current ? 0 : -1}
                data-note={name}
                testId="note-row"
                onFocus={() => setCursor(name)}
                onClick={() => void openNote(workspaceId, name)}
                onDoubleClick={() => useNotes.setState({ renaming: { workspaceId, name } })}
                onContextMenu={(e: MouseEvent) => {
                  e.preventDefault();
                  setCursor(name);
                  noteMenu(workspaceId, name, e.clientX, e.clientY);
                }}
              >
                <StickyNote size={14} aria-hidden className="n-icon" />
                <span className="row-name">{name}</span>
              </Row>
            ),
          )}
        </div>
        {flash && (
          <p className={flash.error ? 'v-note error' : 'v-note'} role="status" data-testid="notes-flash">
            {flash.text}
          </p>
        )}
      </div>
    </>
  );
}

/** The name, edited in place: Enter or leaving the field renames (`.md` is added), Escape cancels. */
function RenameRow({ workspaceId, name, onDone }: { workspaceId: string; name: string; onDone: (to: string | null) => void }) {
  const [value, setValue] = useState(name.replace(/\.md$/, ''));
  const done = useRef(false);
  const finish = async (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    let to: string | null = null;
    if (commit && value.trim() && `${value.trim()}.md` !== name) {
      const ok = await renameNote(workspaceId, name, value);
      if (ok) to = (useNotes.getState().lists[workspaceId] ?? []).find((n) => n.name.toLowerCase() === `${value.trim().replace(/\.md$/i, '')}.md`.toLowerCase())?.name ?? null;
    }
    useNotes.setState({ renaming: null });
    onDone(to);
  };
  return (
    <div className="row n-rename" role="option" aria-selected="false">
      <input
        className="input n-rename-input"
        aria-label={`New name for ${name}`}
        data-testid="note-rename"
        autoFocus
        value={value}
        maxLength={120}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => void finish(true)}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') void finish(true);
          else if (e.key === 'Escape') void finish(false);
        }}
      />
      <span className="row-meta">.md</span>
    </div>
  );
}

/** A note's right-click menu: Rename, Move to and Copy to another workspace, Export…, Delete. */
export function noteMenu(workspaceId: string, name: string, x: number, y: number): void {
  const st = useAnubis.getState();
  const others = sortedWorkspaces(st.workspaces).filter((w) => w.id !== workspaceId);
  const pick = (kind: 'move' | 'copy') => () =>
    useUi.getState().openContextMenu({
      label: `${kind === 'move' ? 'Move' : 'Copy'} “${name}” to workspace`,
      x,
      y,
      items: others.map((w): MenuItem => ({ label: w.title, testId: `note-${kind}-target`, onSelect: () => void transferNote(kind, workspaceId, name, w.id) })),
    });
  const items: MenuItem[] = [
    { label: 'Rename', icon: Pencil, hint: 'F2', testId: 'note-menu-rename', onSelect: () => useNotes.setState({ renaming: { workspaceId, name } }) },
    { label: 'Move to workspace ▸', icon: FolderInput, disabled: others.length === 0, testId: 'note-menu-move', onSelect: pick('move') },
    { label: 'Copy to workspace ▸', icon: Copy, disabled: others.length === 0, testId: 'note-menu-copy', onSelect: pick('copy') },
    { label: 'Export…', icon: FileOutput, testId: 'note-menu-export', onSelect: () => void exportNote(workspaceId, name) },
    'separator',
    { label: 'Delete…', icon: Trash2, danger: true, hint: 'Delete', testId: 'note-menu-delete', onSelect: () => deleteNoteAsked(workspaceId, name) },
  ];
  useUi.getState().openContextMenu({ label: name, x, y, items });
}
