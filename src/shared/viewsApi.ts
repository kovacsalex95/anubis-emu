import { KEY_RE } from './meta';

/**
 * The META command whitelist, shared by the page (which builds the line) and main (which
 * checks it again before `MetaBridge.typeMetaLine` types it, without Enter). Exactly four forms; the key must match
 * `KEY_RE`, so no space, `;`, newline or anything else can ride along.
 */
export const META_COMMAND_KINDS = ['start', 'done', 'parked', 'archived'] as const;
export type MetaCommandKind = (typeof META_COMMAND_KINDS)[number];

/** The line typed into META for a command, or null when the key is not a project key. */
export function metaCommandLine(kind: MetaCommandKind, key: string): string | null {
  if (!KEY_RE.test(key)) return null;
  return kind === 'start' ? `/start ${key}` : `/close ${key} ${kind}`;
}

/** Parses a line back into a whitelisted command; anything else is null. */
export function parseMetaCommand(line: string): { kind: MetaCommandKind; key: string } | null {
  const m = /^\/(start|close) (\S+)(?: (done|parked|archived))?$/.exec(line);
  if (!m) return null;
  const [, verb, key, to] = m as unknown as [string, 'start' | 'close', string, MetaCommandKind | undefined];
  if (!KEY_RE.test(key)) return null;
  if (verb === 'start') return to === undefined ? { kind: 'start', key } : null;
  return to ? { kind: to, key } : null;
}

export type MetaCommandResult = { ok: true; winId: string } | { ok: false; error: string; winId?: string };

/** The page's `window.anubis.views` (implemented in src/preload/views.ts). */
export type ViewsApi = {
  /** Types one whitelisted `/close <KEY> done|parked|archived` (or `/start <KEY>`) line into the running META. */
  metaCommand(line: string): Promise<MetaCommandResult>;
};
