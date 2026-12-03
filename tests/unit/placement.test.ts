import { describe, expect, it } from 'vitest';
import { placement } from '../../src/shared/placement';

describe('split placement', () => {
  const panels = ['w-a', 'w-b'];
  it('places beside the focused window, in the asked direction', () => {
    expect(placement({ direction: 'right', focused: 'w-a', dockActive: 'w-b', panels })).toEqual({ referencePanel: 'w-a', direction: 'right' });
    expect(placement({ direction: 'below', focused: 'w-a', dockActive: 'w-b', panels })).toEqual({ referencePanel: 'w-a', direction: 'below' });
  });
  it("falls back to dockview's active panel when the focused window is elsewhere or gone", () => {
    expect(placement({ direction: 'below', focused: 'w-other-tab', dockActive: 'w-b', panels })).toEqual({ referencePanel: 'w-b', direction: 'below' });
    expect(placement({ direction: 'right', focused: null, dockActive: 'w-b', panels })).toEqual({ referencePanel: 'w-b', direction: 'right' });
  });
  it('has no reference in an empty tab', () => {
    expect(placement({ direction: 'right', focused: 'w-a', dockActive: undefined, panels: [] })).toBeUndefined();
  });
});
