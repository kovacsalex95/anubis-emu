import type { ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';

export type SectionHeaderProps = {
  title: string;
  /** `view`: the 40 px sidebar head (SESSIONS ＋ ⋯). `group`: a 30 px group label inside a view (RUNNING 2). */
  variant?: 'view' | 'group';
  /** A muted count after the title. */
  count?: number;
  /** With `onToggle`, a group shows a chevron and is a button with aria-expanded. */
  collapsed?: boolean;
  onToggle?: () => void;
  /** Right-aligned actions (IconButtons, a Menu). */
  children?: ReactNode;
  testId?: string;
};

/** A caps label, 11 px with 0.06em tracking, plus actions on the right. */
export function SectionHeader({ title, variant = 'view', count, collapsed, onToggle, children, testId }: SectionHeaderProps) {
  const label = (
    <>
      {onToggle && (collapsed ? <ChevronRight size={14} aria-hidden /> : <ChevronDown size={14} aria-hidden />)}
      <span className="sh-title">{title}</span>
      {count !== undefined && <span className="sh-count">{count}</span>}
    </>
  );
  return (
    <div className={`sh sh-${variant}`} data-testid={testId}>
      {onToggle ? (
        <button type="button" className="sh-toggle" aria-expanded={!collapsed} onClick={onToggle}>
          {label}
        </button>
      ) : (
        <span className="sh-toggle">{label}</span>
      )}
      {children && <span className="sh-acts">{children}</span>}
    </div>
  );
}
