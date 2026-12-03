import type { DockviewApi } from 'dockview-react';
import type { SplitDirection } from '../../shared/placement';

/** Each tab's dockview api, so other parts of the page can show or place a window. */
export const dockApis = new Map<string, DockviewApi>();

/** How a window that is about to be added should be placed (set by a split, read once by TabView). */
const pending = new Map<string, { direction: SplitDirection; focused: string | null }>();

export function setPendingPlacement(winId: string, direction: SplitDirection, focused: string | null): void {
  pending.set(winId, { direction, focused });
}

export function takePendingPlacement(winId: string): { direction: SplitDirection; focused: string | null } | undefined {
  const p = pending.get(winId);
  pending.delete(winId);
  return p;
}
