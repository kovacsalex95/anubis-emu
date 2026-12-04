import { z } from 'zod';
import { ISSUE_KEY_RE, JiraSettingsPatchSchema, SITE_RE } from '../../shared/jira';
import type { makeHandle } from '../ipc';
import type { JiraService } from './service';

/**
 * Jira IPC (`jira.mySprint()`, `jira.issue(key)`, Jira settings). The token goes one way:
 * `jira:setToken` takes it and answers only ok / an error; no handler returns it or its ciphertext.
 * Every channel is listed here so a test can call them all (tests/unit/jira.test.ts).
 */
export const JIRA_CHANNELS = ['jira:status', 'jira:setSettings', 'jira:setToken', 'jira:clearToken', 'jira:test', 'jira:discoverCloudId', 'jira:mySprint', 'jira:issue', 'jira:search'] as const;

/** `onSettings`: Jira's settings changed (main pushes the new settings to the page). */
export function registerJiraIpc(handle: ReturnType<typeof makeHandle>, jira: JiraService, onSettings: () => void = () => {}): void {
  handle('jira:status', [], () => jira.status());
  handle('jira:setSettings', [JiraSettingsPatchSchema], async (patch) => {
    const st = await jira.setSettings(patch);
    onSettings();
    return st;
  });
  // The schema is loose here on purpose: a malformed token gets a friendly answer, not "refused: arguments".
  handle('jira:setToken', [z.string().max(4096)], (token) => jira.setToken(token));
  handle('jira:clearToken', [], () => jira.clearToken());
  handle('jira:test', [], () => jira.test());
  handle('jira:discoverCloudId', [z.string().regex(SITE_RE)], (site) => jira.discoverCloudId(site));
  handle('jira:mySprint', [z.boolean()], (force) => jira.mySprint(force));
  handle('jira:issue', [z.string().regex(ISSUE_KEY_RE)], (key) => jira.issue(key));
  // Free text: main escapes it into JQL (shared/workspaceItems.ts `jqlText`); it is never pasted in raw.
  handle('jira:search', [z.string().max(2048)], (text) => jira.search(text));
}
