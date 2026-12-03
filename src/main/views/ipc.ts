import { z } from 'zod';
import type { ExtIpcDeps } from '../extIpc';
import { log } from '../log';
import { parseMetaCommand, type MetaCommandResult } from '../../shared/viewsApi';

/**
 * The Projects and Jira views. `views:metaCommand` types one line into the running, idle META session,
 * without Enter, and only when it is one of the four whitelisted forms (`shared/viewsApi.ts`). The anubis never
 * writes META's files: the status change happens when the user presses Enter in META.
 */
export function metaCommand(meta: Pick<ExtIpcDeps['meta'], 'typeMetaLine'>, line: string): MetaCommandResult {
  const cmd = parseMetaCommand(line);
  if (!cmd) {
    log('warn', 'META command refused', {});
    return { ok: false, error: 'not an allowed META command' };
  }
  return meta.typeMetaLine(line);
}

export function registerViewsIpc(deps: ExtIpcDeps): void {
  deps.handle('views:metaCommand', [z.string().max(220)], (line) => metaCommand(deps.meta, line));
}
