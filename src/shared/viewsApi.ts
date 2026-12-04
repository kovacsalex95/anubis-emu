import { KEY_RE } from './meta';
import { ORCH_LABEL_RE } from './sessions';

/**
 * The META command whitelist, shared by the page (which builds the line) and main (which
 * checks it again before `MetaBridge.typeMetaLine` types it, without Enter). Exactly four forms; the key must match
 * `KEY_RE`, so no space, `;`, newline or anything else can ride along. `/start` may name a further orchestrator's
 * label (`/start <KEY> <label>`, `ORCH_LABEL_RE`).
 */
export const META_COMMAND_KINDS = ['start', 'done', 'parked', 'archived'] as const;
export type MetaCommandKind = (typeof META_COMMAND_KINDS)[number];

/** The line typed into META for a command, or null when the key (or the label) does not fit. */
export function metaCommandLine(kind: MetaCommandKind, key: string, label: string | null = null): string | null {
  if (!KEY_RE.test(key)) return null;
  if (label !== null && (kind !== 'start' || !ORCH_LABEL_RE.test(label))) return null;
  if (kind !== 'start') return `/close ${key} ${kind}`;
  return label ? `/start ${key} ${label}` : `/start ${key}`;
}

/** Parses a line back into a whitelisted command; anything else is null. */
export function parseMetaCommand(line: string): { kind: MetaCommandKind; key: string; label?: string } | null {
  const start = /^\/start (\S+)(?: (\S+))?$/.exec(line);
  if (start) {
    const [, key, label] = start as unknown as [string, string, string | undefined];
    if (!KEY_RE.test(key)) return null;
    if (label === undefined) return { kind: 'start', key };
    return ORCH_LABEL_RE.test(label) ? { kind: 'start', key, label } : null;
  }
  const m = /^\/close (\S+) (done|parked|archived)$/.exec(line);
  if (!m) return null;
  const [, key, to] = m as unknown as [string, string, MetaCommandKind];
  return KEY_RE.test(key) ? { kind: to, key } : null;
}

export type MetaCommandResult = { ok: true; winId: string } | { ok: false; error: string; winId?: string };

/** The page's `window.anubis.views` (implemented in src/preload/views.ts). */
export type ViewsApi = {
  /** Types one whitelisted `/close <KEY> done|parked|archived` (or `/start <KEY>`) line into the running META. */
  metaCommand(line: string): Promise<MetaCommandResult>;
};
