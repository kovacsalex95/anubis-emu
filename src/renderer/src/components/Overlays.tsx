import { useEffect, useRef, useState } from 'react';
import { COLORS, TitleSchema, type Color } from '../../../shared/state';
import { useRenaming } from '../autoNames';
import { COLOR_HEX } from '../colors';
import { useAnubis } from '../store';
import { useUi, type EditTarget } from '../ui';
import { toggleAutoName } from './PaneHeader';
import { MenuPopup, Modal } from './ui';

/**
 * The editor a double-click on a tab or a window opens (the Sessions tree, a pane's title): its name, its colour
 * and "Automatic name" in one place. Enter or a click outside saves; Escape cancels. A changed name clears the
 * automatic name (decisions.md "Automatic names"); automatic names do not move while it is open.
 */
export function ItemEditPopover() {
  const target = useUi((s) => s.editTarget);
  return target ? <ItemEditor key={`${target.kind}:${target.id}`} target={target} /> : null;
}

function ItemEditor({ target }: { target: EditTarget }) {
  const item = useAnubis((s) => (target.kind === 'tab' ? s.tabs.find((t) => t.id === target.id) : s.windows.find((w) => w.id === target.id)));
  useRenaming(target.kind, target.id, true);
  const [title, setTitle] = useState(item?.title ?? '');
  const [color, setColor] = useState<Color | undefined>(item?.color);
  const [auto, setAuto] = useState(!!item?.titleAuto);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  const close = () => useUi.getState().openEdit(null);
  if (!item) return null;
  const valid = TitleSchema.safeParse(title.trim()).success;

  const save = () => {
    const st = useAnubis.getState();
    const t = title.trim();
    if (t !== item.title && valid) {
      // A new name is the user's: it clears the automatic name, whatever the box says.
      if (target.kind === 'tab') st.renameTab(target.id, t);
      else st.renameWindow(target.id, t);
    } else if (auto !== !!item.titleAuto) toggleAutoName(target.kind, target.id, auto);
    if (color !== item.color) {
      if (target.kind === 'win') st.setWindowColor(target.id, color);
      else if (color) st.setTabColor(target.id, color);
    }
    close();
  };
  const left = Math.max(4, Math.min(target.x, window.innerWidth - 300));
  const top = Math.max(4, Math.min(target.y, window.innerHeight - 150));
  const label = target.kind === 'tab' ? 'Tab' : 'Window';
  return (
    <div className="popover-backdrop" onMouseDown={save} data-testid="item-edit-backdrop">
      <div
        className="popover item-edit"
        role="dialog"
        aria-label={`${label} name and colour`}
        style={{ left, top }}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          } else if (e.key === 'Enter') {
            e.preventDefault();
            save();
          }
        }}
        data-testid="item-edit"
      >
        <input
          ref={input}
          className={valid ? 'item-edit-name' : 'item-edit-name invalid'}
          autoFocus
          value={title}
          maxLength={60}
          aria-label={`${label} name`}
          aria-invalid={!valid || undefined}
          onChange={(e) => {
            setTitle(e.target.value);
            // Typing a name makes it the user's.
            if (e.target.value.trim() !== item.title) setAuto(false);
          }}
          data-testid="item-edit-name"
        />
        <div className="item-edit-swatches" role="radiogroup" aria-label="Colour">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={color === c}
              className={color === c ? 'swatch on' : 'swatch'}
              title={c}
              aria-label={c}
              style={{ background: COLOR_HEX[c] }}
              onClick={() => setColor(c)}
              data-testid="item-edit-color"
              data-color={c}
            />
          ))}
          {target.kind === 'win' && (
            <button
              type="button"
              role="radio"
              aria-checked={color === undefined}
              className={color === undefined ? 'swatch swatch-none on' : 'swatch swatch-none'}
              title="use the tab's colour"
              aria-label="no colour (use the tab's)"
              onClick={() => setColor(undefined)}
              data-testid="item-edit-color"
              data-color="none"
            >
              ⌀
            </button>
          )}
        </div>
        <label className="check item-edit-auto">
          <input
            type="checkbox"
            checked={auto}
            onChange={(e) => {
              setAuto(e.target.checked);
              // Back to automatic: the typed name is dropped, the app names it on save.
              if (e.target.checked) setTitle(item.title);
            }}
            data-testid="item-edit-auto"
          />
          Automatic name
        </label>
      </div>
    </div>
  );
}

export function ColorPopover() {
  const target = useUi((s) => s.colorTarget);
  const close = () => useUi.getState().openColor(null);
  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target]);
  if (!target) return null;
  const pick = (c: (typeof COLORS)[number] | undefined) => {
    const st = useAnubis.getState();
    if (target.kind === 'win') st.setWindowColor(target.id, c);
    else if (c && target.kind === 'workspace') st.setWorkspaceColor(target.id, c);
    else if (c) st.setTabColor(target.id, c);
    close();
  };
  return (
    <div className="popover-backdrop" onMouseDown={close}>
      <div className="popover" style={{ left: target.x, top: target.y }} onMouseDown={(e) => e.stopPropagation()} data-testid="color-popover">
        {COLORS.map((c) => (
          <button key={c} className="swatch" title={c} aria-label={c} style={{ background: COLOR_HEX[c] }} onClick={() => pick(c)} />
        ))}
        {target.kind === 'win' && (
          <button className="swatch swatch-none" title="use the tab's colour" aria-label="no colour (use the tab's)" onClick={() => pick(undefined)}>
            ⌀
          </button>
        )}
      </div>
    </div>
  );
}

export function ConfirmDialog() {
  const req = useUi((s) => s.confirm);
  if (!req) return null;
  const close = () => useUi.getState().ask(null);
  return (
    <Modal
      title={req.title}
      onClose={close}
      testId="confirm"
      actions={
        <>
          <button type="button" className="btn" onClick={close} data-autofocus={req.actions.length === 0 || undefined}>
            {req.actions.length ? 'Cancel' : 'Close'}
          </button>
          {req.actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={a.danger ? 'btn danger' : 'btn primary'}
              onClick={() => {
                close();
                a.run();
              }}
            >
              {a.label}
            </button>
          ))}
        </>
      }
    >
      {req.body.map((line, i) => (
        <p key={i}>{line}</p>
      ))}
    </Modal>
  );
}

/** The open right-click menu, if any (useUi.openContextMenu). */
export function ContextMenuHost() {
  const m = useUi((s) => s.contextMenu);
  if (!m) return null;
  return <MenuPopup label={m.label} items={m.items} anchor={{ x: m.x, y: m.y }} onClose={() => useUi.getState().openContextMenu(null)} testId="context" />;
}
