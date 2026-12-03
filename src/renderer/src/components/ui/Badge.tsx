export type BadgeProps = {
  count: number;
  /** red: needs you; blue: ready jobs; neutral: a plain count. */
  tone?: 'red' | 'blue' | 'neutral';
  title?: string;
  testId?: string;
  /** Show a 0 instead of nothing. */
  showZero?: boolean;
};

/** A small round count. Renders nothing for 0 unless `showZero`. */
export function Badge({ count, tone = 'red', title, testId, showZero }: BadgeProps) {
  if (!count && !showZero) return null;
  return (
    <span className={`badge badge-${tone}`} title={title} data-testid={testId}>
      {count > 99 ? '99+' : count}
    </span>
  );
}
