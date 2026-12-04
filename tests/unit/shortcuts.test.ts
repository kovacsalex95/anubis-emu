import { describe, expect, it } from 'vitest';
import { matchShortcut, shortcutLabel, SHORTCUT_IDS, toPlatform, type ShortcutEvent } from '../../src/shared/shortcuts';

const ev = (over: Partial<ShortcutEvent>): ShortcutEvent => ({
  type: 'keydown',
  key: '',
  code: '',
  shiftKey: false,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...over,
});
const ctrlShift = (key: string, code = '') => ev({ key, code, ctrlKey: true, shiftKey: true });
const cmd = (key: string, code = '', shiftKey = false) => ev({ key, code, metaKey: true, shiftKey });

describe('shortcuts on Linux and Windows', () => {
  it.each(['linux', 'win32'] as const)('use Ctrl+Shift (%s)', (p) => {
    expect(matchShortcut(ctrlShift('T'), p)).toBe('newSession');
    expect(matchShortcut(ctrlShift('E'), p)).toBe('splitRight');
    expect(matchShortcut(ctrlShift('N'), p)).toBe('splitRight');
    expect(matchShortcut(ctrlShift('O'), p)).toBe('splitDown');
    expect(matchShortcut(ctrlShift('B'), p)).toBe('toggleSidebar');
    expect(matchShortcut(ctrlShift('C'), p)).toBe('copy');
    expect(matchShortcut(ctrlShift('V'), p)).toBe('paste');
    expect(matchShortcut(ctrlShift('F'), p)).toBe('find');
    expect(matchShortcut(ctrlShift('P'), p)).toBe('palette');
  });
  it('match digits by code, whatever Shift makes of the key', () => {
    expect(matchShortcut(ctrlShift('!', 'Digit1'), 'linux')).toBe('view1');
    expect(matchShortcut(ctrlShift('@', 'Digit2'), 'linux')).toBe('view2');
    expect(matchShortcut(ctrlShift('#', 'Digit3'), 'linux')).toBe('view3');
    expect(matchShortcut(ctrlShift(')', 'Digit0'), 'linux')).toBe('zoomReset');
    expect(matchShortcut(ctrlShift('+', 'Equal'), 'linux')).toBe('zoomIn');
    expect(matchShortcut(ctrlShift('_', 'Minus'), 'linux')).toBe('zoomOut');
  });
  it('leave plain Ctrl keys to the shell', () => {
    expect(matchShortcut(ev({ key: 'b', ctrlKey: true }), 'linux')).toBeNull();
    expect(matchShortcut(ev({ key: '3', code: 'Digit3', ctrlKey: true }), 'linux')).toBeNull();
    expect(matchShortcut(ev({ key: 'c', ctrlKey: true }), 'linux')).toBeNull();
    expect(matchShortcut(ev({ key: 't', metaKey: true }), 'linux')).toBeNull();
  });
  it('cycle tabs with Ctrl+PageUp/PageDown', () => {
    expect(matchShortcut(ev({ key: 'PageDown', ctrlKey: true }), 'linux')).toBe('nextTab');
    expect(matchShortcut(ev({ key: 'PageUp', ctrlKey: true }), 'linux')).toBe('prevTab');
  });
  it('ignore keyup, keypress and Alt', () => {
    expect(matchShortcut({ ...ctrlShift('T'), type: 'keyup' }, 'linux')).toBeNull();
    expect(matchShortcut({ ...ctrlShift('T'), type: 'keypress' }, 'linux')).toBeNull();
    expect(matchShortcut({ ...ctrlShift('T'), altKey: true }, 'linux')).toBeNull();
  });
});

describe('shortcuts on macOS', () => {
  it('use Cmd', () => {
    expect(matchShortcut(cmd('t'), 'darwin')).toBe('newSession');
    expect(matchShortcut(cmd('d'), 'darwin')).toBe('splitRight');
    expect(matchShortcut(cmd('D', '', true), 'darwin')).toBe('splitDown');
    expect(matchShortcut(cmd('b'), 'darwin')).toBe('toggleSidebar');
    expect(matchShortcut(cmd('1', 'Digit1'), 'darwin')).toBe('view1');
    expect(matchShortcut(cmd('}', 'BracketRight', true), 'darwin')).toBe('nextTab');
    expect(matchShortcut(cmd('{', 'BracketLeft', true), 'darwin')).toBe('prevTab');
    expect(matchShortcut(cmd('c'), 'darwin')).toBe('copy');
    expect(matchShortcut(cmd('v'), 'darwin')).toBe('paste');
    expect(matchShortcut(cmd('P', '', true), 'darwin')).toBe('palette');
  });
  it('leave Ctrl to the shell', () => {
    expect(matchShortcut(ev({ key: 'b', ctrlKey: true }), 'darwin')).toBeNull();
    expect(matchShortcut(ctrlShift('T'), 'darwin')).toBeNull();
    expect(matchShortcut(ev({ key: 't', metaKey: true, ctrlKey: true }), 'darwin')).toBeNull();
  });
});

describe('labels', () => {
  it('name each platform the way it writes keys', () => {
    expect(shortcutLabel('newSession', 'linux')).toBe('Ctrl+Shift+T');
    expect(shortcutLabel('view3', 'win32')).toBe('Ctrl+Shift+3');
    expect(shortcutLabel('nextTab', 'linux')).toBe('Ctrl+PageDown');
    expect(shortcutLabel('newSession', 'darwin')).toBe('⌘T');
    expect(shortcutLabel('splitDown', 'darwin')).toBe('⇧⌘D');
  });
  it('every shortcut has a label on every platform', () => {
    for (const p of ['linux', 'win32', 'darwin'] as const) for (const id of SHORTCUT_IDS) expect(shortcutLabel(id, p)).not.toBe('');
  });
  it('unknown platforms are treated as Linux', () => {
    expect(toPlatform('freebsd')).toBe('linux');
    expect(toPlatform('darwin')).toBe('darwin');
  });
});
