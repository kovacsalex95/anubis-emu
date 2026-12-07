import { clipboard, dialog, shell } from 'electron';
import { posix } from 'node:path';
import { hfs } from '../host/fs';
import { z } from 'zod';
import { IdSchema } from '../../shared/ids';
import { KeySchema } from '../../shared/meta';
import { ORCH_LABEL_RE } from '../../shared/sessions';
import { posixAbsPath } from '../../shared/paths';
import { LayoutSaveSchema, MetaRootSchema, SettingsPatchSchema, WindowCreateSchema, WorkspaceRootsSchema, type Settings } from '../../shared/state';
import type { FolderProblems } from '../../shared/api';
import type { Services } from '../app/services';
import { IpcRefused, type makeHandle } from '../ipc';
import { registerJiraIpc } from '../jira/ipc';
import { registerHookIpc } from '../hook/ipc';
import { registerProjectsIpc } from '../projects/ipc';
import { registerProvidersIpc } from '../providers/ipc';
import { listRepos, rootOf } from '../roots';
import { isSafeExternalUrl } from '../security';
import { registerSessionsIpc } from '../sessions/ipc';
import { closeWindow, createWindow, mergeLayout, publicState, setWindowCwd, setWorkspaceItems } from '../stateMerge';
import { checkDir, WorkspaceItemsInputSchema, type DirCheck } from '../../shared/workspaceItems';
import { acceptLiveCwd } from '../liveCwd';
import { gitBranch } from '../gitBranch';
import { registerViewsIpc } from '../views/ipc';

const MAX_LAYOUT_BYTES = 2 * 1024 * 1024;


export type Handle = ReturnType<typeof makeHandle>;

/** Every page → main call. `quitting()`: layout saves are ignored once the app is quitting (windows are closing). */
export function registerIpc(handle: Handle, s: Services, quitting: () => boolean): void {
  const { store, ptys, page, host } = s;
  const isDirectory = (p: string) => hfs.isDir(p);
  const Cols = z.number().int().min(2).max(1000);
  const Rows = z.number().int().min(1).max(500);
  const pushSettings = (settings: Settings) => page.send('settings:changed', settings);

  handle('pty:open', [IdSchema, Cols, Rows], (winId, cols, rows) => {
    const win = store.get().windows.find((w) => w.id === winId);
    if (!win || ptys.has(winId)) throw new IpcRefused('state');
    const dir = isDirectory(win.cwd) ? win.cwd : host.home;
    const port = ptys.open(winId, dir, cols, rows);
    page.postPort('pty:port', winId, port);
  });
  handle('pty:input', [IdSchema, z.string().max(64 * 1024)], (winId, data) => {
    if (!ptys.has(winId)) throw new IpcRefused('state');
    ptys.input(winId, data);
  });
  handle('pty:resize', [IdSchema, Cols, Rows], (winId, cols, rows) => {
    if (!ptys.has(winId)) throw new IpcRefused('state');
    ptys.resize(winId, cols, rows);
  });
  handle('pty:close', [IdSchema], (winId) => {
    ptys.close(winId);
  });

  handle('state:get', [], () => publicState(store.get(), host.home));
  handle('status:get', [], () => s.status.current());
  handle('state:save', [z.unknown()], (raw) => {
    if (quitting()) return;
    if (JSON.stringify(raw ?? null).length > MAX_LAYOUT_BYTES) throw new IpcRefused('arguments');
    const parsed = LayoutSaveSchema.safeParse(raw);
    if (!parsed.success) throw new IpcRefused('arguments');
    const before = new Set(store.get().windows.map((w) => w.id));
    const next = store.update((st) => mergeLayout(st, parsed.data));
    // A window whose tab was closed is gone: end its shell.
    for (const id of before) if (!next.windows.some((w) => w.id === id)) ptys.close(id);
  });
  handle('windows:create', [WindowCreateSchema], (req) => {
    const res = createWindow(store.get(), req, host.home);
    if (!res.ok) throw new IpcRefused('state');
    store.update(() => res.state);
    return res.win;
  });
  // The shell's current folder, for a new shell beside it; also stored, so a restart reopens the shell there.
  const liveCwd = async (winId: string): Promise<string> => {
    const win = store.get().windows.find((w) => w.id === winId);
    if (!win) throw new IpcRefused('state');
    const live = acceptLiveCwd(await ptys.liveCwd(winId), {
      roots: store.get().settings.workspaceRoots,
      home: host.home,
      real: (p) => hfs.real(p),
      isDir: isDirectory,
    });
    if (!live) return win.cwd;
    store.update((st) => setWindowCwd(st, winId, live));
    return live;
  };
  handle('windows:liveCwd', [IdSchema], (winId) => liveCwd(winId));
  // The same, with the git branch there: what a shell's automatic name is made from.
  handle('windows:folder', [IdSchema], async (winId) => {
    const cwd = await liveCwd(winId);
    return { cwd, branch: await gitBranch(host, cwd) };
  });
  // A workspace's items (decisions.md "Workspace items"): zod-checked, and a folder must exist under a work folder.
  // On Windows a typed `C:\…` or `\\wsl.localhost\…` names the same folder as its shell path, as a picked one does.
  const dirCheck = (p: string): DirCheck =>
    checkDir(p, host.home, {
      real: (x) => hfs.real(x),
      isDir: isDirectory,
      rootOf: (real) => rootOf(real, store.get().settings.workspaceRoots),
      ...(host.kind === 'wsl' ? { fromHost: { map: (x: string) => host.fromHostPath(x), where: host.where } } : {}),
    });
  handle('workspaces:checkDir', [z.string().max(4096)], (p) => dirCheck(p));
  handle('workspaces:setItems', [IdSchema, WorkspaceItemsInputSchema], (workspaceId, items) => {
    const ws = store.get().workspaces.find((w) => w.id === workspaceId);
    if (!ws) throw new IpcRefused('state');
    // Only a folder that is new to the list is checked: one that has gone since stays until it is removed.
    for (const d of items.dirs) {
      if (ws.items.dirs.includes(d)) continue;
      const c = dirCheck(d);
      if (!c.ok) return { ok: false as const, error: c.error };
      if (c.path !== d) return { ok: false as const, error: `Not a plain folder path: ${d}` };
    }
    const next = setWorkspaceItems(store.get(), workspaceId, items);
    if (!next) throw new IpcRefused('state');
    store.update(() => next);
    return { ok: true as const, items };
  });
  handle('windows:close', [IdSchema], (winId) => {
    ptys.close(winId);
    store.update((st) => closeWindow(st, winId));
  });

  handle('launch', [IdSchema, z.unknown()], (winId, spec) => s.launcher.launch(winId, spec));
  handle('repos:list', [], () => listRepos(store.get().settings.workspaceRoots));
  handle('dialog:pickPromptFile', [], async () => {
    const win = page.window;
    if (!win) return null;
    const metaRoot = store.get().settings.metaRoot;
    const metaProjects = metaRoot ? posix.join(metaRoot, 'projects') : '';
    const res = await dialog.showOpenDialog(win, {
      title: 'Prompt file',
      defaultPath: host.toHostPath(metaProjects && isDirectory(metaProjects) ? metaProjects : host.home),
      properties: ['openFile', 'dontAddToRecent'],
      filters: [{ name: 'Markdown and text', extensions: ['md', 'txt'] }, { name: 'All files', extensions: ['*'] }],
    });
    const picked = res.canceled ? null : res.filePaths[0];
    // A file the shells cannot see (another WSL distro, a network share) cannot be a prompt.
    return picked ? host.fromHostPath(picked) : null;
  });
  handle('dialog:pickFolder', [posixAbsPath().nullable()], async (start) => {
    const win = page.window;
    if (!win) return null;
    const res = await dialog.showOpenDialog(win, {
      title: 'Folder',
      defaultPath: host.toHostPath(start && isDirectory(start) ? start : host.home),
      properties: ['openDirectory', 'dontAddToRecent'],
    });
    const picked = res.canceled ? null : res.filePaths[0];
    if (!picked) return null;
    // Said, not dropped: a folder in another distro or on a network share cannot be opened by the shells.
    const path = host.fromHostPath(picked);
    return path ? { path } : { error: `This folder is not visible inside ${host.where}: ${picked}` };
  });
  handle('settings:checkFolders', [z.object({ workspaceRoots: WorkspaceRootsSchema.optional(), metaRoot: MetaRootSchema.optional() }).strict()], (f) => {
    const out: FolderProblems = {};
    if (f.workspaceRoots !== undefined) {
      const missing = f.workspaceRoots.filter((r) => !isDirectory(r));
      if (f.workspaceRoots.length === 0) out.workspaceRoots = { error: 'Keep at least one work folder.' };
      else if (missing.length > 0) out.workspaceRoots = { error: `This folder does not exist: ${missing[0]}` };
    }
    if (f.metaRoot) {
      if (!isDirectory(f.metaRoot)) out.metaRoot = { warning: 'This folder does not exist: the Projects view stays empty until it does.' };
      else if (!hfs.exists(posix.join(f.metaRoot, 'scripts', 'snapshot.py'))) out.metaRoot = { warning: 'No scripts/snapshot.py here: is this the META repository?' };
    }
    return out;
  });
  handle('settings:get', [], () => store.get().settings);
  handle('settings:set', [SettingsPatchSchema], (patch) => {
    const before = store.get().settings;
    const next = store.update((st) => ({ ...st, settings: { ...st.settings, ...patch } }));
    const a = before;
    const b = next.settings;
    if (a.metaRoot !== b.metaRoot || a.workspaceRoots.join('\0') !== b.workspaceRoots.join('\0') || a.defaultPermissionMode !== b.defaultPermissionMode) {
      s.meta.invalidate();
      void s.readyJobs.rescan();
    }
    pushSettings(next.settings);
    return next.settings;
  });

  const FileSchema = posixAbsPath(4096);
  // With an active provider, the Projects view (and Next, the Jira badges) read its snapshot instead.
  handle('meta:snapshot', [z.boolean()], (force) => s.projectsSnapshot(force));
  handle('meta:cards', [], () => s.meta.cards());
  handle('meta:launchCard', [IdSchema, FileSchema], (winId, file) => s.meta.launchCard(winId, file));
  handle('meta:dismissCard', [FileSchema], (file) => s.meta.dismissCard(file));
  handle('meta:start', [KeySchema, z.string().regex(ORCH_LABEL_RE).nullable()], (key, label) => s.meta.startViaMeta(key, label));
  registerJiraIpc(handle, s.jira, () => pushSettings(store.get().settings));

  handle('app:info', [], async () => ({ claudeVersion: await s.claudeVersion }));
  handle('clipboard:read', [], () => clipboard.readText());
  handle('clipboard:write', [z.string().max(4 * 1024 * 1024)], (text) => clipboard.writeText(text));
  handle('shell:openExternal', [z.string().max(4096)], async (url) => {
    if (!isSafeExternalUrl(url)) throw new IpcRefused('arguments');
    await shell.openExternal(url);
  });
  registerSessionsIpc(handle, s);
  registerViewsIpc(handle, s);
  registerHookIpc(handle, host);
  registerProjectsIpc(handle, s);
  registerProvidersIpc(handle, s.providers, () => s.meta.invalidate());
}
