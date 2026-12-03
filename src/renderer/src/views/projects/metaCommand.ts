import { metaCommandLine, type MetaCommandKind } from '../../../../shared/viewsApi';
import { startViaMeta } from '../../meta';
import { revealWindow } from '../../components/TabView';

/**
 * "Type a META command": the generalised `startViaMeta`. `/start` keeps `startViaMeta`'s path (it can
 * launch META first and queue the line); the three `/close` forms go through `views:metaCommand`, which checks the
 * whitelist again in main. Never Enter. Returns the note shown under the row.
 */
export async function typeMetaCommand(kind: MetaCommandKind, key: string): Promise<string> {
  const line = metaCommandLine(kind, key);
  if (!line) return 'not a project key';
  if (kind === 'start') return startViaMeta(key);
  const res = await window.anubis.views.metaCommand(line);
  if (res.winId) revealWindow(res.winId);
  return res.ok ? `${line} typed in META, press Enter there.` : res.error;
}
