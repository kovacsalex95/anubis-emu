import { metaCommandLine, type MetaCommandKind } from '../../../../shared/viewsApi';
import { startViaMeta } from '../../meta';
import { revealWindow } from '../../components/TabView';
import { ACTION_OF, projectsMode, runProviderAction } from '../../providers';
import { useAnubis } from '../../store';

/**
 * "Type a META command": the generalised `startViaMeta`. `/start` keeps `startViaMeta`'s path (it can
 * launch META first and queue the line); the three `/close` forms go through `views:metaCommand`, which checks the
 * whitelist again in main. Never Enter. Returns the note shown under the row.
 */
export async function typeMetaCommand(kind: MetaCommandKind, key: string, viewAction?: string): Promise<string> {
  // With an active provider, the command is the provider's action (its answer decides what is typed).
  if (projectsMode(useAnubis.getState().settings) === 'provider') {
    const action = ACTION_OF[viewAction ?? kind];
    if (!action) return 'not an action';
    return (await runProviderAction({ action, key })) ?? '';
  }
  const line = metaCommandLine(kind, key);
  if (!line) return 'not a project key';
  if (kind === 'start') return startViaMeta(key);
  const res = await window.anubis.views.metaCommand(line);
  if (res.winId) revealWindow(res.winId);
  return res.ok ? `${line} typed in META, press Enter there.` : res.error;
}
