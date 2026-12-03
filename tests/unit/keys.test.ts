import { describe, expect, it } from 'vitest';
import { shiftEnterDecision, type KeyLike } from '../../src/shared/keys';

const key = (over: Partial<KeyLike> = {}): KeyLike => ({
  type: 'keydown',
  key: 'Enter',
  shiftKey: true,
  ctrlKey: false,
  altKey: false,
  metaKey: false,
  ...over,
});

describe('Shift+Enter', () => {
  it.each(['busy', 'idle', 'needs-you'] as const)('in a Claude window (%s) sends ESC CR', (status) => {
    expect(shiftEnterDecision(status, key())).toEqual({ send: '\x1b\r' });
  });
  it('drops the keypress that follows, so xterm.js sends no \\r', () => {
    expect(shiftEnterDecision('idle', key({ type: 'keypress' }))).toBe('drop');
    expect(shiftEnterDecision('idle', key({ type: 'keyup' }))).toBe('pass');
  });
  it.each(['shell', 'exited', 'starting', 'unknown', undefined] as const)('in a %s window passes through', (status) => {
    expect(shiftEnterDecision(status, key())).toBe('pass');
    expect(shiftEnterDecision(status, key({ type: 'keypress' }))).toBe('pass');
  });
  it('leaves Ctrl, Alt or Meta with Shift+Enter, and plain Enter, untouched', () => {
    expect(shiftEnterDecision('idle', key({ ctrlKey: true }))).toBe('pass');
    expect(shiftEnterDecision('idle', key({ altKey: true }))).toBe('pass');
    expect(shiftEnterDecision('idle', key({ metaKey: true }))).toBe('pass');
    expect(shiftEnterDecision('idle', key({ shiftKey: false }))).toBe('pass');
    expect(shiftEnterDecision('idle', key({ key: 'a' }))).toBe('pass');
  });
});
