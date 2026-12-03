import { describe, expect, it } from 'vitest';
import { sanitizeEnv } from '../../src/main/env';

describe('sanitizeEnv', () => {
  const out = sanitizeEnv({
    HOME: '/home/a',
    PATH: '/usr/bin',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_RENDERER_URL: 'http://localhost:5173',
    NODE_OPTIONS: '--require /tmp/x.js',
    NODE_ENV: 'production',
    CHROME_DESKTOP: 'x.desktop',
    npm_config_user_agent: 'pnpm',
    TERM: 'dumb',
    ORIGINAL_XDG_CURRENT_DESKTOP: 'KDE',
    XDG_CURRENT_DESKTOP: 'Unity',
    CLAUDECODE: '1',
    CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_MESSAGING_TOKEN: 'x',
    CLAUDE_PID: '1',
    ANTHROPIC_BASE_URL: 'https://proxy.example',
  });
  it('drops Electron, Node and Chrome variables', () => {
    for (const k of Object.keys(out)) expect(k).not.toMatch(/^(ELECTRON_|NODE_|CHROME_|npm_)/);
  });
  it('drops the variables of a Claude Code session the app was started from', () => {
    for (const k of Object.keys(out)) expect(k).not.toMatch(/^(CLAUDECODE$|CLAUDE_)/);
  });
  it('leaves the user’s own Anthropic settings alone', () => {
    expect(out.ANTHROPIC_BASE_URL).toBe('https://proxy.example');
  });
  it('keeps ordinary variables', () => {
    expect(out.HOME).toBe('/home/a');
    expect(out.PATH).toBe('/usr/bin');
  });
  it('sets the terminal type', () => {
    expect(out.TERM).toBe('xterm-256color');
    expect(out.COLORTERM).toBe('truecolor');
  });
  it('restores the desktop Electron overrode', () => {
    expect(out.XDG_CURRENT_DESKTOP).toBe('KDE');
    expect(out.ORIGINAL_XDG_CURRENT_DESKTOP).toBeUndefined();
  });
});
