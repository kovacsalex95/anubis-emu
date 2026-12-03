import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { z } from 'zod';
import { sanitizeEnv } from '../env';

/** Only the fields the app uses; everything else is dropped. */
export const AgentSchema = z
  .object({
    pid: z.number().int().positive(),
    sessionId: z.string().regex(/^[0-9a-f-]{36}$/),
    status: z.string().max(40),
    name: z.string().max(200).optional().nullable(),
    cwd: z.string().max(4096).optional().nullable(),
  })
  .strip();
export const AgentsSchema = z.array(z.unknown()).transform((items) =>
  items.flatMap((i) => {
    const p = AgentSchema.safeParse(i);
    return p.success ? [p.data] : [];
  }),
);
export type Agent = z.infer<typeof AgentSchema>;

/** Finds the `claude` binary: PATH, then the installer's ~/.local/bin (a desktop launch has a short PATH). */
export function findClaude(env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = [...(env.PATH ?? '').split(delimiter), join(homedir(), '.local/bin'), '/usr/local/bin', '/usr/bin'];
  for (const d of dirs) {
    if (!d) continue;
    const p = join(d, 'claude');
    if (existsSync(p)) return p;
  }
  return null;
}

export function parseAgents(stdout: string): Agent[] | null {
  try {
    const parsed = AgentsSchema.safeParse(JSON.parse(stdout));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** `claude agents --json`: documented "for scripts". Resolves null on any failure (status `unknown`). */
export function readAgents(claudePath: string, timeoutMs = 10_000): Promise<Agent[] | null> {
  return new Promise((resolve) => {
    execFile(
      claudePath,
      ['agents', '--json'],
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: sanitizeEnv(process.env), windowsHide: true },
      (err, stdout) => resolve(err ? null : parseAgents(stdout)),
    );
  });
}
