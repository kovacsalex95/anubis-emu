import { describe, expect, it } from 'vitest';
import { isMenuKey, listStep } from '../../src/shared/listNav';

describe('listStep', () => {
  it('moves one row and stops at the ends', () => {
    expect(listStep('ArrowDown', 0, 3)).toBe(1);
    expect(listStep('ArrowDown', 2, 3)).toBe(2);
    expect(listStep('ArrowUp', 1, 3)).toBe(0);
    expect(listStep('ArrowUp', 0, 3)).toBe(0);
  });
  it('jumps with Home and End', () => {
    expect(listStep('Home', 2, 3)).toBe(0);
    expect(listStep('End', 0, 3)).toBe(2);
  });
  it('brings a stale index back into the list (a row was removed)', () => {
    expect(listStep('ArrowUp', 5, 3)).toBe(1);
    expect(listStep('ArrowDown', -1, 3)).toBe(1);
  });
  it('ignores other keys and an empty list', () => {
    expect(listStep('Enter', 0, 3)).toBeNull();
    expect(listStep('ArrowDown', 0, 0)).toBeNull();
  });
});

describe('isMenuKey', () => {
  const k = (key: string, mods: Partial<{ shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {}) => ({
    key,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    ...mods,
  });
  it('takes the context-menu key and Shift+F10', () => {
    expect(isMenuKey(k('ContextMenu'))).toBe(true);
    expect(isMenuKey(k('F10', { shiftKey: true }))).toBe(true);
  });
  it('leaves F10 alone, and any other modifier', () => {
    expect(isMenuKey(k('F10'))).toBe(false);
    expect(isMenuKey(k('F10', { shiftKey: true, ctrlKey: true }))).toBe(false);
    expect(isMenuKey(k('ContextMenu', { altKey: true }))).toBe(false);
  });
});
