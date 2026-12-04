import { z } from 'zod';
import { host } from '../host';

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

export function parseAgents(stdout: string): Agent[] | null {
  try {
    const parsed = AgentsSchema.safeParse(JSON.parse(stdout));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** `claude agents --json`: documented "for scripts". Run in the shells' world; resolves null on any failure (status `unknown`). */
export async function readAgents(claudePath: string, timeoutMs = 10_000): Promise<Agent[] | null> {
  try {
    return parseAgents(await host().exec(claudePath, ['agents', '--json'], { timeoutMs, maxBuffer: 4 * 1024 * 1024 }));
  } catch {
    return null;
  }
}
