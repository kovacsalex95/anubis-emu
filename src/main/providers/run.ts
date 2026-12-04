import { execFile } from 'node:child_process';
import { MAX_STDOUT_BYTES } from '../../shared/provider';
import { sanitizeEnv } from '../env';
import { host } from '../host';

export type RunResult = { ok: true; stdout: string } | { ok: false; error: string };

/** stderr kept for the error message (its first non-empty line). */
const MAX_STDERR_BYTES = 64 * 1024;

function firstLine(s: string): string {
  return (s.split('\n').find((l) => l.trim() !== '') ?? '').trim().slice(0, 200);
}

/**
 * Runs one provider command with `execFile` (no shell) where the shells run (the Host: on Windows, inside WSL),
 * `cwd` = the provider folder (a shell path), the sanitised env, a timeout, stdout capped (a run over the cap is a
 * failure, not a cut), and `input` on stdin. Never throws.
 */
export function runCommand(argv: readonly string[], cwd: string, opts: { timeoutMs: number; input?: string; maxStdout?: number }): Promise<RunResult> {
  const [cmd, ...rest] = argv;
  const line = host().commandLine(cmd!, rest, cwd);
  const file = line.file;
  const maxStdout = opts.maxStdout ?? MAX_STDOUT_BYTES;
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: RunResult) => {
      if (!done) {
        done = true;
        resolve(r);
      }
    };
    let child: ReturnType<typeof execFile>;
    try {
      child = execFile(
        file,
        line.args,
        { ...(line.cwd ? { cwd: line.cwd } : {}), env: sanitizeEnv(process.env), timeout: opts.timeoutMs, maxBuffer: maxStdout, shell: false, windowsHide: true, encoding: 'utf8', killSignal: 'SIGKILL' },
        (err, stdout, stderr) => {
          if (!err) return finish({ ok: true, stdout: String(stdout) });
          const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; code?: string | number };
          if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return finish({ ok: false, error: `output over ${Math.round(maxStdout / 1024 / 1024)} MB` });
          if (e.killed || e.signal === 'SIGKILL') return finish({ ok: false, error: `timed out after ${Math.round(opts.timeoutMs / 1000)} s` });
          if (e.code === 'ENOENT') return finish({ ok: false, error: `${cmd} was not found` });
          const line = firstLine(String(stderr ?? '').slice(-MAX_STDERR_BYTES));
          finish({ ok: false, error: line || `exited with ${typeof e.code === 'number' ? `code ${e.code}` : (e.signal ?? 'an error')}` });
        },
      );
    } catch {
      return finish({ ok: false, error: 'could not start the command' });
    }
    child.stdin?.on('error', () => {
      // the command did not read its input: its exit decides
    });
    child.stdin?.end(opts.input ?? '');
  });
}
