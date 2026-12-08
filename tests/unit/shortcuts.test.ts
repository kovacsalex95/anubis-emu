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
    expect(matchShortcut(ctrlShift('$', 'Digit4'), 'linux')).toBe('view4');
    expect(matchShortcut(ctrlShift('%', 'Digit5'), 'linux')).toBe('view5');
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

describe('workspace shortcuts', () => {
  it.each(['linux', 'win32'] as const)('use Ctrl+Shift+PageDown/PageUp and Ctrl+Shift+F1…F9 (%s)', (p) => {
    expect(matchShortcut(ev({ key: 'PageDown', ctrlKey: true, shiftKey: true }), p)).toBe('nextWorkspace');
    expect(matchShortcut(ev({ key: 'PageUp', ctrlKey: true, shiftKey: true }), p)).toBe('prevWorkspace');
    for (let n = 1; n <= 9; n++) expect(matchShortcut(ev({ key: `F${n}`, code: `F${n}`, ctrlKey: true, shiftKey: true }), p)).toBe(`workspace${n}`);
    // Tab cycling (no Shift) is unchanged; plain or Ctrl-only F-keys stay the shell's.
    expect(matchShortcut(ev({ key: 'PageDown', ctrlKey: true }), p)).toBe('nextTab');
    expect(matchShortcut(ev({ key: 'F1', code: 'F1', ctrlKey: true }), p)).toBeNull();
    expect(matchShortcut(ev({ key: 'F1', code: 'F1' }), p)).toBeNull();
  });
  it('never use Alt on Linux and Windows (AltGr is Ctrl+Alt and types characters)', () => {
    expect(matchShortcut(ev({ key: '~', code: 'Digit1', ctrlKey: true, altKey: true }), 'win32')).toBeNull();
    expect(matchShortcut(ev({ key: 'F1', code: 'F1', ctrlKey: true, shiftKey: true, altKey: true }), 'linux')).toBeNull();
  });
  it('use ⌥⌘ on macOS, matched by code whatever Option makes of the key', () => {
    expect(matchShortcut(ev({ key: '‘', code: 'BracketRight', metaKey: true, altKey: true }), 'darwin')).toBe('nextWorkspace');
    expect(matchShortcut(ev({ key: '“', code: 'BracketLeft', metaKey: true, altKey: true }), 'darwin')).toBe('prevWorkspace');
    expect(matchShortcut(ev({ key: '¡', code: 'Digit1', metaKey: true, altKey: true }), 'darwin')).toBe('workspace1');
    expect(matchShortcut(ev({ key: 'ª', code: 'Digit9', metaKey: true, altKey: true }), 'darwin')).toBe('workspace9');
    // ⌘1 without Option is still the Sessions view.
    expect(matchShortcut(cmd('1', 'Digit1'), 'darwin')).toBe('view1');
  });
  it('label them', () => {
    expect(shortcutLabel('nextWorkspace', 'linux')).toBe('Ctrl+Shift+PageDown');
    expect(shortcutLabel('workspace3', 'win32')).toBe('Ctrl+Shift+F3');
    expect(shortcutLabel('workspace3', 'darwin')).toBe('⌥⌘3');
    expect(shortcutLabel('prevWorkspace', 'darwin')).toBe('⌥⌘[');
  });
});

describe('shortcuts on macOS', () => {
  it('use Cmd', () => {
    expect(matchShortcut(cmd('t'), 'darwin')).toBe('newSession');
    expect(matchShortcut(cmd('d'), 'darwin')).toBe('splitRight');
    expect(matchShortcut(cmd('D', '', true), 'darwin')).toBe('splitDown');
    expect(matchShortcut(cmd('b'), 'darwin')).toBe('toggleSidebar');
    expect(matchShortcut(cmd('1', 'Digit1'), 'darwin')).toBe('view1');
    expect(matchShortcut(cmd('4', 'Digit4'), 'darwin')).toBe('view4');
    // ⌥⌘4 is workspace 4, not the Workspace view.
    expect(matchShortcut(ev({ key: '4', code: 'Digit4', metaKey: true, altKey: true }), 'darwin')).toBe('workspace4');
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
  it('open Settings with Ctrl+, (⌘, on macOS), and not with Shift', () => {
    expect(matchShortcut(ev({ key: ',', code: 'Comma', ctrlKey: true }), 'linux')).toBe('settings');
    expect(matchShortcut(ev({ key: ',', code: 'Comma', ctrlKey: true }), 'win32')).toBe('settings');
    expect(matchShortcut(ev({ key: ',', code: 'Comma', metaKey: true }), 'darwin')).toBe('settings');
    expect(matchShortcut(ev({ key: '<', code: 'Comma', ctrlKey: true, shiftKey: true }), 'linux')).toBeNull();
  });
});

describe('labels', () => {
  it('name each platform the way it writes keys', () => {
    expect(shortcutLabel('newSession', 'linux')).toBe('Ctrl+Shift+T');
    expect(shortcutLabel('view3', 'win32')).toBe('Ctrl+Shift+3');
    expect(shortcutLabel('view4', 'linux')).toBe('Ctrl+Shift+4');
    expect(shortcutLabel('view4', 'darwin')).toBe('⌘4');
    expect(shortcutLabel('view5', 'win32')).toBe('Ctrl+Shift+5');
    expect(shortcutLabel('view5', 'darwin')).toBe('⌘5');
    expect(shortcutLabel('nextTab', 'linux')).toBe('Ctrl+PageDown');
    expect(shortcutLabel('newSession', 'darwin')).toBe('⌘T');
    expect(shortcutLabel('splitDown', 'darwin')).toBe('⇧⌘D');
    expect(shortcutLabel('settings', 'linux')).toBe('Ctrl+,');
    expect(shortcutLabel('settings', 'darwin')).toBe('⌘,');
  });
  it('every shortcut has a label on every platform', () => {
    for (const p of ['linux', 'win32', 'darwin'] as const) for (const id of SHORTCUT_IDS) expect(shortcutLabel(id, p)).not.toBe('');
  });
  it('unknown platforms are treated as Linux', () => {
    expect(toPlatform('freebsd')).toBe('linux');
    expect(toPlatform('darwin')).toBe('darwin');
  });
});
