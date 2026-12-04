import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fishQuote, quoteFor, shellFamily, shQuote } from '../../src/main/launch/quote';
import { buildCommand } from '../../src/main/launch/command';
import { validateSpec } from '../../src/main/launch/validate';

const SID = '6f1c2b0e-1111-4222-8333-944455556666';

function bash(script: string, cwd?: string): string {
  return execFileSync('/bin/bash', ['--norc', '--noprofile', '-c', script], { cwd, encoding: 'utf8' });
}

describe('shQuote', () => {
  const dir = mkdtempSync(join(tmpdir(), 'anubis-quote-'));
  const marker = join(dir, 'PWNED');
  const nasty = [
    "it's",
    "''",
    'say "hi"',
    '$HOME',
    '${HOME}',
    '`id`',
    `$(touch ${marker})`,
    `\`touch ${marker}\``,
    'a b  c',
    'back\\slash\\',
    '*?[a]',
    '!!',
    '; rm -rf / #',
    '|& > < &&',
    'Łódź naïve façade · 日本語 🚀',
    '',
    "'; touch " + marker + "; '",
  ];
  it.each(nasty)('round-trips %j through bash unchanged', (s) => {
    expect(bash(`printf '%s' ${shQuote(s)}`)).toBe(s);
    expect(existsSync(marker)).toBe(false);
  });
  it.each(['a\nb', 'a\rb', 'esc\x1b[31m', 'nul\x00', 'del\x7f', 'c1\x9b', 'ls\u2028x', 'tab\there'])(
    'refuses control characters in %j',
    (s) => {
      expect(() => shQuote(s)).toThrow('control characters');
    },
  );
});

describe('validateSpec', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anubis-dev-')));
  const repo = join(root, 'repo one');
  mkdirSync(repo);
  const odd = join(root, `it's "$(touch X)" \`id\` $HOME`);
  mkdirSync(odd);
  const prompt = join(odd, 'prompt · ł.md');
  writeFileSync(prompt, 'hello');
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'anubis-out-')));
  writeFileSync(join(outside, 'p.md'), 'x');
  symlinkSync(outside, join(root, 'escape'));

  it('accepts a normal spec and resolves paths', () => {
    const v = validateSpec({ cwd: repo, name: 'PROJ-123 · orch', promptPath: prompt, permissionMode: 'auto' }, [root]);
    expect(v).toEqual({ ok: true, spec: { cwd: repo, name: 'PROJ-123 · orch', promptPath: prompt, permissionMode: 'auto' } });
  });
  it('accepts unicode names', () => {
    expect(validateSpec({ cwd: repo, name: 'Łódź Façade 2.0' }, [root]).ok).toBe(true);
  });
  it.each(["it's", 'say "hi"', '$HOME', '`id`', 'a\nb', 'semi;colon', 'slash/name', '', 'x'.repeat(61), 'a\tb'])(
    'refuses the name %j',
    (name) => {
      expect(validateSpec({ cwd: repo, name }, [root])).toEqual({ ok: false, error: 'invalid name' });
    },
  );
  it('refuses a cwd outside the dev root, including through a symlink', () => {
    expect(validateSpec({ cwd: outside, name: 'x' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: join(root, 'escape'), name: 'x' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: join(root, '..'), name: 'x' }, [root]).ok).toBe(false);
  });
  it('refuses a missing cwd, a relative cwd, and a cwd with a newline', () => {
    expect(validateSpec({ cwd: join(root, 'nope'), name: 'x' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: 'repo', name: 'x' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: `${repo}\n`, name: 'x' }, [root]).ok).toBe(false);
  });
  it('refuses prompt paths that are missing, relative, a directory, empty, or hold a newline', () => {
    writeFileSync(join(root, 'empty.md'), '');
    for (const promptPath of [join(root, 'missing.md'), 'prompt.md', odd, join(root, 'empty.md'), `${prompt}\nrm -rf ~`]) {
      expect(validateSpec({ cwd: repo, name: 'x', promptPath }, [root]).ok).toBe(false);
    }
  });
  it('refuses bypassPermissions, unknown modes, bad worktrees and bad resume ids', () => {
    expect(validateSpec({ cwd: repo, name: 'x', permissionMode: 'bypassPermissions' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: repo, name: 'x', permissionMode: 'dontAsk' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: repo, name: 'x', worktree: 'Bad Name' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: repo, name: 'x', worktree: '-rf' }, [root]).ok).toBe(false);
    expect(validateSpec({ cwd: repo, name: 'x', resume: 'not-a-uuid; ls' }, [root]).ok).toBe(false);
  });
  it('drops unknown fields (no smuggled flags)', () => {
    const v = validateSpec({ cwd: repo, name: 'x', extra: '--dangerously-skip-permissions' }, [root]);
    expect(v.ok && 'extra' in v.spec).toBe(false);
  });
  it('never echoes the input in an error', () => {
    const v = validateSpec({ cwd: repo, name: 'secret-ish $(x)' }, [root]);
    expect(v.ok).toBe(false);
    expect(JSON.stringify(v)).not.toContain('secret-ish');
  });
});

describe('buildCommand, executed by a real bash against a fake claude', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'anubis-cmd-')));
  const odd = join(root, `it's "$(touch PWNED1)" \`touch PWNED2\` $HOME ł`);
  mkdirSync(odd);
  const prompt = join(odd, "prompt 'x'.md");
  const content = `Do this: $(touch ${join(root, 'PWNED3')}) and \`touch ${join(root, 'PWNED4')}\`\n'quoted' "double" \\back\n\n`;
  writeFileSync(prompt, content);

  function argv(line: string): string[] {
    const out = join(root, 'argv');
    bash(`claude() { printf '%s\\0' "$@" > ${shQuote(out)}; }\n${line}`, root);
    return readFileSync(out, 'utf8').split('\0').slice(0, -1);
  }

  it('passes every part as one exact argument, and runs nothing from names, paths or the prompt', () => {
    const line = buildCommand({ cwd: root, name: 'PROJ-123 · orch', promptPath: prompt, permissionMode: 'auto', worktree: 'proj-123' }, SID);
    expect(line).not.toContain('Do this');
    expect(argv(line)).toEqual([
      '--session-id', SID, '-n', 'PROJ-123 · orch', '--permission-mode', 'auto', '-w', 'proj-123',
      content.replace(/\n+$/, ''), // $(…) strips trailing newlines, as the plan's line does
    ]);
    for (const n of [1, 2, 3, 4]) expect(existsSync(join(root, `PWNED${n}`))).toBe(false);
  });
  it('omits --permission-mode for "default" and builds a resume line', () => {
    expect(buildCommand({ cwd: root, name: 'x', permissionMode: 'default' }, SID)).toBe(`claude --session-id ${SID} -n 'x'`);
    expect(buildCommand({ cwd: root, name: 'PROJ-1 · orch', resume: SID }, 'ignored')).toBe(`claude --resume ${SID} -n 'PROJ-1 · orch'`);
  });
  it('has no newline or other control character', () => {
    const line = buildCommand({ cwd: root, name: 'a b', promptPath: prompt }, SID);
    // eslint-disable-next-line no-control-regex -- the test looks for control characters
    expect(line).not.toMatch(/[\u0000-\u001f]/);
  });
});

describe('shell families', () => {
  it('knows bash, zsh, sh and fish, and nothing else', () => {
    expect(shellFamily('/bin/bash')).toBe('posix');
    expect(shellFamily('-zsh')).toBe('posix');
    expect(shellFamily('/usr/bin/dash')).toBe('posix');
    expect(shellFamily('/usr/bin/fish')).toBe('fish');
    expect(shellFamily('/usr/bin/nu')).toBeNull();
    expect(shellFamily('')).toBeNull();
  });
  it('quotes for fish: only \\\' and \\\\ are escapes inside single quotes', () => {
    expect(fishQuote("it's")).toBe("'it\\'s'");
    expect(fishQuote('a\\b')).toBe("'a\\\\b'");
    expect(quoteFor('posix', "it's")).toBe(shQuote("it's"));
    expect(() => fishQuote('a\nb')).toThrow();
  });
  it('builds a fish line with fish quoting', () => {
    const line = buildCommand({ cwd: '/x', name: 'a b', promptPath: "/tmp/it's.md" }, SID, 'fish');
    expect(line).toBe(`claude --session-id ${SID} -n 'a b' "$(cat '/tmp/it\\'s.md')"`);
  });
  it.runIf(existsSync('/usr/bin/fish'))('fish reads the line as the same arguments', () => {
    const dir = mkdtempSync(join(tmpdir(), 'anubis-fish-'));
    const prompt = join(dir, "it's $x `y`.md");
    writeFileSync(prompt, 'hello\n');
    const out = join(dir, 'argv');
    const line = buildCommand({ cwd: dir, name: 'a b', promptPath: prompt }, SID, 'fish');
    execFileSync('/usr/bin/fish', ['--no-config', '-c', `function claude; printf '%s\\0' $argv > ${fishQuote(out)}; end\n${line}`]);
    expect(readFileSync(out, 'utf8').split('\0').slice(0, -1)).toEqual(['--session-id', SID, '-n', 'a b', 'hello']);
  });
});

describe('session name suggestions', async () => {
  const { keyInBranch, suggestSessionName } = await import('../../src/shared/launch');
  it('takes a Jira-like key from the branch', () => {
    expect(keyInBranch('feature/proj-123-login')).toBe('PROJ-123');
    expect(keyInBranch('PROJ-12')).toBe('PROJ-12');
    expect(keyInBranch('main')).toBeNull();
    expect(keyInBranch(null)).toBeNull();
    expect(suggestSessionName('/home/a/dev/api', 'fix/ABC-7-crash')).toBe('ABC-7');
  });
  it('else the folder name, made to fit', () => {
    expect(suggestSessionName('/home/a/dev/my-api', 'main')).toBe('my-api');
    expect(suggestSessionName('/home/a/dev/a+b (old)/', null)).toBe('a-b -old-');
  });
});
