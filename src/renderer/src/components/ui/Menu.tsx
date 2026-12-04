import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, MoreHorizontal, type LucideIcon } from 'lucide-react';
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
      /** A checkbox item (`menuitemcheckbox`): shows a tick when true. */
      checked?: boolean;
    }
  | 'separator';

/** Where a popup opens: below a trigger's rectangle (lined up with one edge), or at a point (a right-click). */
export type MenuAnchor = { rect: DOMRect; align: 'start' | 'end' } | { x: number; y: number };

export type MenuPopupProps = {
  label: string;
  items: MenuItem[];
  anchor: MenuAnchor;
  /** `refocus`: the menu closed by keyboard (the opener takes the focus back). */
  onClose: (refocus: boolean) => void;
  /** Elements whose mousedown is not "outside" (the trigger). */
  inside?: () => Node | null;
  header?: ReactNode;
  testId?: string;
};

/**
 * The menu popup, rendered into <body> so a sidebar's overflow cannot clip it. Keys: ↑/↓/Home/End move, Enter/Space
 * choose, Esc or Tab closes. A mousedown outside closes it. Kept on screen whatever the anchor.
 */
export function MenuPopup({ label, items, anchor, onClose, inside, header, testId }: MenuPopupProps) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const popup = useRef<HTMLDivElement>(null);
  const id = useId();
  const enabled = () => [...(popup.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]:not([disabled])') ?? [])];

  useLayoutEffect(() => {
    if (!popup.current) return;
    const w = popup.current.offsetWidth;
    const h = popup.current.offsetHeight;
    let left: number;
    let top: number;
    if ('rect' in anchor) {
      left = anchor.align === 'end' ? anchor.rect.right - w : anchor.rect.left;
      top = anchor.rect.bottom + 4;
      if (top + h > window.innerHeight - 4) top = anchor.rect.top - h - 4;
    } else {
      left = anchor.x;
      top = anchor.y;
      if (top + h > window.innerHeight - 4) top = anchor.y - h;
    }
    setPos({ left: Math.max(4, Math.min(left, window.innerWidth - w - 4)), top: Math.max(4, Math.min(top, window.innerHeight - h - 4)) });
    enabled()[0]?.focus();
  }, [anchor]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!popup.current?.contains(t) && !inside?.()?.contains(t)) onClose(false);
    };
    window.addEventListener('mousedown', onDown, true);
    return () => window.removeEventListener('mousedown', onDown, true);
  }, [onClose, inside]);

  const onKey = (e: React.KeyboardEvent) => {
    const list = enabled();
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const go = (n: number) => list[(n + list.length) % list.length]?.focus();
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(list.length - 1);
    else if (e.key === 'Escape' || e.key === 'Tab') onClose(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return createPortal(
    <div
      ref={popup}
      id={id}
      role="menu"
      aria-label={label}
      className="menu"
      style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
      onKeyDown={onKey}
      onClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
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
            role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={it.checked}
            className={it.danger ? 'menu-item danger' : 'menu-item'}
            disabled={it.disabled}
            data-testid={it.testId}
            onClick={() => {
              onClose(true);
              it.onSelect();
            }}
          >
            {it.checked !== undefined ? (
              it.checked ? <Check size={14} strokeWidth={1.75} aria-hidden /> : <span className="menu-ico" />
            ) : it.icon ? (
              <it.icon size={14} strokeWidth={1.75} aria-hidden />
            ) : (
              <span className="menu-ico" />
            )}
            <span className="menu-label">{it.label}</span>
            {it.hint && <span className="menu-hint">{it.hint}</span>}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}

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

/** A small accessible dropdown: a menu button (aria-haspopup, aria-expanded) and its `MenuPopup`. */
export function Menu({ label, items, icon = MoreHorizontal, size = 'md', align = 'end', testId, header }: MenuProps) {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = (refocus: boolean) => {
    setAnchor(null);
    if (refocus) trigger.current?.focus();
  };
  const openMenu = () => {
    const r = trigger.current?.getBoundingClientRect();
    if (r) setAnchor({ rect: r, align });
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
        aria-expanded={!!anchor}
        className={anchor ? 'ib-open' : undefined}
        onClick={(e) => {
          e.stopPropagation();
          if (anchor) setAnchor(null);
          else openMenu();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !anchor) {
            e.preventDefault();
            openMenu();
          }
        }}
      />
      {anchor && <MenuPopup label={label} items={items} anchor={anchor} onClose={close} inside={() => trigger.current} header={header} testId={testId} />}
    </>
  );
}
