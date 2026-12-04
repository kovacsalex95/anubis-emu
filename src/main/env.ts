import { DIST } from './distribution';

/** What a child shell must not inherit from Electron. */
const DROP_PREFIXES = ['ELECTRON_', 'NODE_', 'CHROME_', 'VITE_', 'npm_', 'ANUBIS_', 'CLAUDE_'];
const DROP_EXACT = new Set(['CLAUDECODE', 'NODE_OPTIONS', 'ELECTRON_RUN_AS_NODE', 'GOOGLE_API_KEY', 'ORIGINAL_XDG_CURRENT_DESKTOP']);

export function sanitizeEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (DROP_EXACT.has(key)) continue;
    if (DROP_PREFIXES.some((p) => key.startsWith(p))) continue;
    out[key] = value;
  }
  // Electron sets this to the original value it overrode; restore it for the shell.
  if (env.ORIGINAL_XDG_CURRENT_DESKTOP) out.XDG_CURRENT_DESKTOP = env.ORIGINAL_XDG_CURRENT_DESKTOP;
  out.TERM = 'xterm-256color';
  out.COLORTERM = 'truecolor';
  out.TERM_PROGRAM = DIST.name;
  return out;
}
