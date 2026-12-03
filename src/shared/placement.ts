export type SplitDirection = 'right' | 'below';

export type PlacementInput = {
  direction: SplitDirection;
  /** The window that last had keyboard focus (the store's `activeWinId`). */
  focused: string | null | undefined;
  /** dockview's active panel in the tab, the fallback. */
  dockActive: string | null | undefined;
  /** The panels already in the tab: a reference must be one of them. */
  panels: readonly string[];
};

/**
 * Where a new window goes: beside the focused window when it is in this tab, else beside dockview's
 * active panel, else nowhere in particular (the first panel of an empty tab).
 */
export function placement(p: PlacementInput): { referencePanel: string; direction: SplitDirection } | undefined {
  const ref = [p.focused, p.dockActive].find((id): id is string => !!id && p.panels.includes(id));
  return ref ? { referencePanel: ref, direction: p.direction } : undefined;
}
