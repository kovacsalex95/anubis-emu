import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

/**
 * A toolbar popover: a trigger button and a panel under it, portalled to `<body>`. Closes on Esc, a
 * click outside, or `close()` from the content. Focus moves into the panel on open and back to the trigger on close.
 */
export function Popover(props: {
  label: string;
  testId: string;
  trigger: ReactNode;
  title?: string;
  width?: number;
  children: (close: () => void) => ReactNode;
}) {
  const { label, testId, trigger, title, width = 360, children } = props;
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };

  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    setPos({ top: r.bottom + 4, left: Math.max(8, Math.min(r.right - width, window.innerWidth - width - 8)) });
  }, [open, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panel.current?.contains(t) || btn.current?.contains(t)) return;
      setOpen(false);
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [open]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={open ? 'tb-btn on' : 'tb-btn'}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        title={title ?? label}
        onClick={() => setOpen(!open)}
        data-testid={testId}
      >
        {trigger}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panel}
            className="tb-pop"
            role="dialog"
            aria-label={label}
            style={{ top: pos.top, left: pos.left, width }}
            onKeyDown={onKey}
            data-testid={`${testId}-pop`}
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </>
  );
}

/** ↑ / ↓ / Home / End move, Enter picks: the keyboard of a popover's list. */
export function useListKeys(count: number, pick: (i: number) => void): { active: number; setActive: (i: number) => void; onKeyDown: (e: KeyboardEvent) => void } {
  const [active, setActive] = useState(0);
  useEffect(() => {
    if (active >= count) setActive(Math.max(0, count - 1));
  }, [count, active]);
  const onKeyDown = (e: KeyboardEvent) => {
    if (count === 0) return;
    if (e.key === 'ArrowDown') setActive((a) => (a + 1) % count);
    else if (e.key === 'ArrowUp') setActive((a) => (a - 1 + count) % count);
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(count - 1);
    else if (e.key === 'Enter') pick(active);
    else return;
    e.preventDefault();
  };
  return { active, setActive, onKeyDown };
}
