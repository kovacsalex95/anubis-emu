import { z } from 'zod';
import { KeySchema } from '../../shared/meta';
import { BUILTIN_STATUSES, JiraHintSchema, ProjectInputSchema } from '../../shared/projects';
import type { Services } from '../app/services';
import type { Handle } from '../ipc/core';
import { errText, log } from '../log';
import { eventsDirOf } from '../status/events';
import { importCandidates } from './import';

/** The built-in projects' IPC. Every input is parsed here; the store checks paths again. */
export function registerProjectsIpc(handle: Handle, s: Pick<Services, 'store' | 'projects' | 'page' | 'host'>): void {
  const { projects } = s;
  const guard = <T>(what: string, fn: () => T): T | { ok: false; error: string } => {
    try {
      return fn();
    } catch (err) {
      log('error', `projects ${what} failed`, { err: errText(err).slice(0, 200) });
      return { ok: false, error: `could not ${what} (see the log)` };
    }
  };
  projects.onChange(() => s.page.send('projects:changed', projects.all()));
  handle('projects:list', [], () => projects.all());
  handle('projects:save', [ProjectInputSchema, KeySchema.nullable()], (input, originalKey) => guard('save', () => projects.save(input, originalKey)));
  handle('projects:addMany', [z.array(ProjectInputSchema).max(200)], (inputs) => guard('add', () => projects.addMany(inputs)));
  handle('projects:setStatus', [KeySchema, z.enum(BUILTIN_STATUSES)], (key, status) => guard('save', () => projects.setStatus(key, status)));
  handle('projects:remove', [KeySchema], (key) => guard('delete', () => projects.remove(key)));
  handle('projects:importCandidates', [JiraHintSchema], (jira) => {
    const list = projects.all();
    return importCandidates({
      home: s.host.home,
      roots: s.store.get().settings.workspaceRoots,
      eventsDir: eventsDirOf(s.host.appDirs().state),
      jira,
      existingKeys: new Set(list.flatMap((p) => [p.key, p.jiraKey ?? ''])),
      existingRepos: new Set(list.flatMap((p) => p.repos)),
      now: Date.now(),
    });
  });
}
