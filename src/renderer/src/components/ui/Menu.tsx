import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal, type LucideIcon } from 'lucide-react';
import { IconButton } from './IconButton';

export type MenuItem =
  | {
      label: string;
      onSelect: () => void;
      icon?: LucideIcon;
      /** A shortcut hint shown on the right, e.g. `Ctrl+Shift+T`. */
      hint?: string;
      danger?: boolean;
      disabled?: boolean;
      testId?: string;
    }
  | 'separator';

export type MenuProps = {
  /** The trigger's accessible name and tooltip. */
  label: string;
  items: MenuItem[];
  /** The trigger icon (default ⋯). */
  icon?: LucideIcon;
  size?: 'sm' | 'md';
  /** Which edge of the trigger the menu lines up with. */
  align?: 'start' | 'end';
  testId?: string;
  /** Extra content above the items (e.g. a colour row). */
  header?: ReactNode;
};

/**
 * A small accessible dropdown: a menu button (aria-haspopup, aria-expanded) and a `role="menu"`
 * popup rendered into <body> so a sidebar's overflow cannot clip it. Keys: ↑/↓/Home/End move, Enter/Space choose,
 * Esc or Tab closes and returns focus to the trigger. A click outside closes it.
 */
export function Menu({ label, items, icon = MoreHorizontal, size = 'md', align = 'end', testId, header }: MenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  const enabled = () => [...(popup.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])];

  useLayoutEffect(() => {
    if (!open || !trigger.current || !popup.current) return;
    const r = trigger.current.getBoundingClientRect();
    const w = popup.current.offsetWidth;
    const h = popup.current.offsetHeight;
    let left = align === 'end' ? r.right - w : r.left;
    left = Math.max(4, Math.min(left, window.innerWidth - w - 4));
    let top = r.bottom + 4;
    if (top + h > window.innerHeight - 4) top = Math.max(4, r.top - h - 4);
    setPos({ left, top });
    enabled()[0]?.focus();
  }, [open, align]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!popup.current?.contains(t) && !trigger.current?.contains(t)) close(false);
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [open]);

  const onKey = (e: React.KeyboardEvent) => {
    const list = enabled();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => list[(n + list.length) % list.length]?.focus();
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <IconButton
        ref={trigger}
        icon={icon}
        label={label}
        size={size}
        testId={testId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={open ? 'ib-open' : undefined}
        onClick={(e) => {
          e.stopPropagation();
          setPos(null);
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      />
      {open &&
        createPortal(
          <div
            ref={popup}
            id={id}
            role="menu"
            aria-label={label}
            className="menu"
            style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
            onKeyDown={onKey}
            onClick={(e) => e.stopPropagation()}
            data-testid={testId ? `${testId}-menu` : undefined}
          >
            {header}
            {items.map((it, n) =>
              it === 'separator' ? (
                <div key={`sep-${n}`} role="separator" className="menu-sep" />
              ) : (
                <button
                  key={it.label}
                  type="button"
                  role="menuitem"
                  className={it.danger ? 'menu-item danger' : 'menu-item'}
                  disabled={it.disabled}
                  data-testid={it.testId}
                  onClick={() => {
                    close();
                    it.onSelect();
                  }}
                >
                  {it.icon ? <it.icon size={14} strokeWidth={1.75} aria-hidden /> : <span className="menu-ico" />}
                  <span className="menu-label">{it.label}</span>
                  {it.hint && <span className="menu-hint">{it.hint}</span>}
                </button>
              ),
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
