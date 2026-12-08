import { Copy, LogOut, Menu as MenuIcon, Minus, Settings, Square, X } from 'lucide-react';
import { keyLabel } from '../../platform';
import { useUi } from '../../ui';
import { useWindowChrome } from '../../windowChrome';
import { IconButton, Menu } from '../ui';

/** The hamburger: Settings…, then Quit application (the real quit; main asks first when sessions are busy). */
export function AppMenu() {
  return (
    <span className="app-menu">
      <Menu
        label="Menu"
        icon={MenuIcon}
        align="start"
        testId="app-menu"
        items={[
          { label: 'Settings…', icon: Settings, hint: keyLabel('settings'), testId: 'menu-settings', onSelect: () => useUi.getState().openSettings() },
          'separator',
          { label: 'Quit application', icon: LogOut, testId: 'menu-quit', onSelect: () => void window.anubis.app.quit() },
        ]}
      />
    </span>
  );
}

/**
 * Minimize, maximize or restore, and close, where nothing native draws them (Linux's frameless window). Close hides
 * the window to the tray, or minimizes it where there is no tray; it never quits.
 */
export function WindowButtons() {
  const maximized = useWindowChrome((s) => s.maximized);
  return (
    <div className="win-buttons" role="group" aria-label="Window">
      <IconButton icon={Minus} label="Minimize" className="win-btn" testId="win-minimize" onClick={() => void window.anubis.appWindow.minimize()} />
      <IconButton
        icon={maximized ? Copy : Square}
        label={maximized ? 'Restore' : 'Maximize'}
        className="win-btn"
        testId="win-maximize"
        data-maximized={maximized}
        onClick={() => void window.anubis.appWindow.toggleMaximize()}
      />
      <IconButton icon={X} label="Close" title="Close (the app keeps running)" className="win-btn win-close" testId="win-close" onClick={() => void window.anubis.appWindow.close()} />
    </div>
  );
}
