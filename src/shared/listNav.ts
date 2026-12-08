/**
 * Arrow-key movement in a flat list with one roving focus (the Workspace view's folders): ↑/↓ move one row and stop
 * at the ends, Home and End jump. The new index, or null when the key does not move (any other key, or no rows).
 */
export function listStep(key: string, at: number, count: number): number | null {
  if (count <= 0) return null;
  const cur = Math.min(Math.max(at, 0), count - 1);
  switch (key) {
    case 'ArrowDown':
      return Math.min(cur + 1, count - 1);
    case 'ArrowUp':
      return Math.max(cur - 1, 0);
    case 'Home':
      return 0;
    case 'End':
      return count - 1;
    default:
      return null;
  }
}

/** The key that opens a row's menu from the keyboard: the context-menu key, or Shift+F10. */
export function isMenuKey(e: { key: string; shiftKey: boolean; ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  return e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey);
}
