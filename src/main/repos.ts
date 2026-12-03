import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Directories directly under devRoot that hold `.git`. */
export function listRepos(devRoot: string): string[] {
  try {
    return readdirSync(devRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.') && existsSync(join(devRoot, d.name, '.git')))
      .map((d) => join(devRoot, d.name))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}
