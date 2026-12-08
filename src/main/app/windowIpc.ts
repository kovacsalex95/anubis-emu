import type { Handle } from '../ipc/core';
import type { WindowChrome, ChromeMode } from '../../shared/windowChrome';
import type { Page } from './page';

/**
 * The title bar's calls (decisions.md "The window's own title bar"). None takes an argument, and the zod tuple is
 * empty, so anything sent along refuses the call. `window:close` asks the window to close, which hides or minimizes
 * it like the system's close button; `app:quit` is the real quit, through the quit question.
 */
export function registerWindowIpc(handle: Handle, page: Page, mode: ChromeMode, quit: () => void): void {
  handle('window:chrome', [], (): WindowChrome => ({ mode, maximized: !!page.window?.isMaximized() }));
  handle('window:minimize', [], () => page.window?.minimize());
  handle('window:toggleMaximize', [], () => {
    const w = page.window;
    if (!w) return;
    if (w.isMaximized()) w.unmaximize();
    else w.maximize();
  });
  handle('window:close', [], () => page.window?.close());
  handle('app:quit', [], () => quit());
}
