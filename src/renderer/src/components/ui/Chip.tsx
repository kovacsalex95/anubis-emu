import type { ReactNode } from 'react';
import { chipClass, type Tone } from '../../statusColors';

export type ChipProps = {
  /** From statusColors.ts: `metaTone(status)`, `jiraTone(category)`, or a tone by name. */
  tone: Tone;
  children: ReactNode;
  title?: string;
  testId?: string;
};

/** A status chip: the tone colour as text on 14% of it, fully rounded. */
export function Chip({ tone, children, title, testId }: ChipProps) {
  return (
    <span className={chipClass(tone)} title={title} data-testid={testId}>
      {children}
    </span>
  );
}

/** A project or issue key, in the muted key style (`PROJ-123`). */
export function KeyTag({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <span className="key-tag" title={title}>
      {children}
    </span>
  );
}
