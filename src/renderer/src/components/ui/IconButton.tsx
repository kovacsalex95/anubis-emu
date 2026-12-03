import { forwardRef, type ButtonHTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  /** A lucide icon component, drawn at 16 px, stroke 1.75. */
  icon: LucideIcon;
  /** The accessible name; also the tooltip unless `title` is given. */
  label: string;
  /** `primary`: the accent fill (one per view). `ghost` (default): transparent until hovered. */
  variant?: 'ghost' | 'primary';
  /** `sm` 22 px (rows), `md` 26 px (headers, default), `lg` 36 px (the activity bar). */
  size?: 'sm' | 'md' | 'lg';
  /** Pressed look (aria-pressed is set too). */
  active?: boolean;
  testId?: string;
};

/** The one icon button, used everywhere. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, variant = 'ghost', size = 'md', active, testId, title, className, type = 'button', ...rest },
  ref,
) {
  const px = size === 'lg' ? 18 : size === 'sm' ? 14 : 16;
  return (
    <button
      ref={ref}
      type={type}
      className={['ib', `ib-${size}`, variant === 'primary' ? 'ib-primary' : '', active ? 'ib-on' : '', className ?? ''].filter(Boolean).join(' ')}
      aria-label={label}
      aria-pressed={active === undefined ? undefined : active}
      title={title ?? label}
      data-testid={testId}
      {...rest}
    >
      <Icon size={px} strokeWidth={1.75} aria-hidden />
    </button>
  );
});
