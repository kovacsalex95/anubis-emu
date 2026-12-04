import { existsSync, readFileSync, renameSync } from 'node:fs';
import {
  BuiltinProjectSchema,
  JIRA_KEY_RE,
  normalizeKey,
  ProjectsFileSchema,
  type BuiltinProject,
  type BuiltinStatus,
  type ProjectInput,
  type ProjectsResult,
} from '../../shared/projects';
import { isWithin } from '../fsutil';
import { hfs } from '../host/fs';
import { rootOf } from '../roots';
import { atomicWrite } from '../store';
import { errText, log } from '../log';

/**
 * The built-in projects, `userData/projects.json` (atomic writes, zod). A broken file is kept aside and the list starts
 * empty, as state.json does. Every write re-checks the repos (each under a work folder) and the docs folder (under a
 * work folder or the home folder). Repos and docs folders are shell paths (checked through the Host); the file
 * itself is the app's own, on this machine.
 */
export class ProjectsStore {
  private list: BuiltinProject[];
  private listeners = new Set<() => void>();

  constructor(
    private readonly file: string,
    private readonly roots: () => readonly string[],
    /** The shells' home (Host.home). */
    private readonly home: () => string,
  ) {
    this.list = this.load();
  }

  private load(): BuiltinProject[] {
    if (!existsSync(this.file)) return [];
    try {
      const parsed = ProjectsFileSchema.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      if (parsed.success) return parsed.data.projects;
      log('warn', 'projects.json did not parse; starting empty');
    } catch (err) {
      log('warn', 'projects.json unreadable; starting empty', { err: errText(err) });
    }
    try {
      renameSync(this.file, `${this.file}.broken-${Date.now()}`);
    } catch {
      // ignore
    }
    return [];
  }

  all(): BuiltinProject[] {
    return this.list.map((p) => ({ ...p, repos: [...p.repos] }));
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private commit(next: BuiltinProject[]): ProjectsResult {
    const file = ProjectsFileSchema.parse({ version: 1, projects: next });
    atomicWrite(this.file, `${JSON.stringify(file, null, 2)}\n`);
    this.list = file.projects;
    for (const fn of this.listeners) fn();
    return { ok: true, projects: this.all() };
  }

  /** Checks a page input; returns the project to store, or an error for the form. */
  check(input: ProjectInput, existing: BuiltinProject | null, now: Date = new Date()): BuiltinProject | string {
    const key = normalizeKey(input.key);
    if (!key) return 'The key must be a Jira key (ABC-123) or a short slug (letters, digits, dashes).';
    const roots = this.roots();
    if (roots.length === 0) return 'Add a work folder in Settings first.';
    const repos: string[] = [];
    for (const r of input.repos) {
      const rp = hfs.real(r);
      if (!rp || !hfs.isDir(rp)) return `Not a folder: ${r}`;
      if (!rootOf(rp, roots)) return `Not under a work folder: ${r}`;
      if (!repos.includes(r)) repos.push(r);
    }
    let jiraKey: string | undefined;
    const jk = input.jiraKey?.trim();
    if (jk) {
      if (!JIRA_KEY_RE.test(jk.toUpperCase())) return `Not a Jira key: ${jk}`;
      jiraKey = jk.toUpperCase();
    } else if (JIRA_KEY_RE.test(key)) jiraKey = key;
    let docsDir: string | undefined;
    const dd = input.docsDir?.trim();
    if (dd) {
      if (!dd.startsWith('/')) return 'The docs folder must be an absolute path.';
      const rp = hfs.real(dd);
      if (!rp || !hfs.isDir(rp)) return `Not a folder: ${dd}`;
      const homeReal = hfs.real(this.home()) ?? this.home();
      if (!rootOf(rp, roots) && !isWithin(rp, homeReal, { allowEqual: true })) return 'The docs folder must be under a work folder or your home folder.';
      docsDir = dd.replace(/\/+$/, '') || '/';
    }
    const parsed = BuiltinProjectSchema.safeParse({
      key,
      title: input.title,
      repos,
      ...(jiraKey ? { jiraKey } : {}),
      ...(docsDir ? { docsDir } : {}),
      status: input.status ?? existing?.status ?? 'active',
      ...(input.color ? { color: input.color } : {}),
      createdAt: existing?.createdAt ?? now.toISOString(),
    });
    return parsed.success ? parsed.data : 'The project does not validate.';
  }

  /** Adds (`originalKey` null) or edits. A key already taken by another project is refused. */
  save(input: ProjectInput, originalKey: string | null): ProjectsResult {
    const existing = originalKey ? (this.list.find((p) => p.key === originalKey) ?? null) : null;
    if (originalKey && !existing) return { ok: false, error: 'That project is gone.' };
    const p = this.check(input, existing);
    if (typeof p === 'string') return { ok: false, error: p };
    if (this.list.some((q) => q.key === p.key && q.key !== originalKey)) return { ok: false, error: `${p.key} is already a project.` };
    if (!existing && this.list.length >= 500) return { ok: false, error: 'Too many projects (500).' };
    const next = existing ? this.list.map((q) => (q.key === originalKey ? p : q)) : [...this.list, p];
    return this.commit(next);
  }

  /** Adds several (the import); keys already present are skipped, bad ones reported. */
  addMany(inputs: ProjectInput[]): ProjectsResult & { skipped?: string[] } {
    const next = [...this.list];
    const skipped: string[] = [];
    for (const input of inputs) {
      const p = this.check(input, null);
      if (typeof p === 'string' || next.some((q) => q.key === p.key) || next.length >= 500) {
        skipped.push(`${input.key}${typeof p === 'string' ? `: ${p}` : ''}`);
        continue;
      }
      next.push(p);
    }
    return { ...this.commit(next), skipped };
  }

  setStatus(key: string, status: BuiltinStatus): ProjectsResult {
    if (!this.list.some((p) => p.key === key)) return { ok: false, error: 'That project is gone.' };
    return this.commit(this.list.map((p) => (p.key === key ? { ...p, status } : p)));
  }

  remove(key: string): ProjectsResult {
    if (!this.list.some((p) => p.key === key)) return { ok: false, error: 'That project is gone.' };
    return this.commit(this.list.filter((p) => p.key !== key));
  }
}
