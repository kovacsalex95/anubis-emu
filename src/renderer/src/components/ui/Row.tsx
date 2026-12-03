import { forwardRef, type HTMLAttributes, type ReactNode } from 'react';

export type RowProps = Omit<HTMLAttributes<HTMLDivElement>, 'children'> & {
  /** Indent level: 0, 1 or 2 (18 px each), as in the mockup's tree. */
  level?: 0 | 1 | 2 | 3;
  selected?: boolean;
  /** Muted text (a ghost row, a hidden item). */
  dim?: boolean;
  /** Bold, slightly taller spacing: a tab or group head. */
  strong?: boolean;
  /** Shown only on hover or keyboard focus within the row (`.row-acts`). */
  actions?: ReactNode;
  testId?: string;
  children: ReactNode;
};

/**
 * A 28 px list row: hover and selected backgrounds, no borders. Put a `.row-name` span inside for
 * the text that should take the free width and ellipsize. Pass `role`/`aria-*` for a tree through the props.
 */
export const Row = forwardRef<HTMLDivElement, RowProps>(function Row(
  { level = 0, selected, dim, strong, actions, testId, className, children, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      className={['row', `row-l${level}`, selected ? 'row-sel' : '', dim ? 'row-dim' : '', strong ? 'row-strong' : '', className ?? ''].filter(Boolean).join(' ')}
      data-testid={testId}
      {...rest}
    >
      {children}
      {actions && <span className="row-acts">{actions}</span>}
    </div>
  );
});
