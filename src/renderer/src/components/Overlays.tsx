import { useEffect } from 'react';
import { COLORS } from '../../../shared/state';
import { COLOR_HEX } from '../colors';
import { useAnubis } from '../store';
import { useUi } from '../ui';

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
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label={req.title} onMouseDown={(e) => e.stopPropagation()} data-testid="confirm">
        <h3>{req.title}</h3>
        <div className="modal-body">
        {req.body.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={close}>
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
        </div>
      </div>
    </div>
  );
}
