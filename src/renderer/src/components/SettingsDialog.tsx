import { useState } from 'react';
import { PERMISSION_MODES, type PermissionMode } from '../../../shared/launch';
import { useAnubis } from '../store';
import { useUi } from '../ui';
import { JiraSettings } from './JiraSettings';

export function SettingsDialog() {
  const settings = useAnubis((s) => s.settings);
  const [devRoot, setDevRoot] = useState(settings?.devRoot ?? '');
  const [metaRoot, setMetaRoot] = useState(settings?.metaRoot ?? '');
  const [autoEnter, setAutoEnter] = useState(settings?.autoEnter ?? false);
  const [mode, setMode] = useState<PermissionMode>(settings?.defaultPermissionMode ?? 'auto');
  const [notifications, setNotifications] = useState(settings?.notifications ?? true);
  const [error, setError] = useState('');
  const close = () => useUi.getState().openDialog(null);

  const save = async () => {
    try {
      const next = await window.anubis.settings.set({ devRoot, metaRoot, autoEnter, defaultPermissionMode: mode, notifications });
      useAnubis.getState().setSettings(next);
      close();
    } catch {
      setError('Not saved: the paths must be absolute.');
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <form
        className="modal form"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        data-testid="settings"
      >
        <h3>Settings</h3>
        <div className="modal-body">
        <h4>General</h4>
        <label>
          Dev root (repositories and launch directories)
          <input value={devRoot} onChange={(e) => setDevRoot(e.target.value)} />
        </label>
        <label>
          META repository
          <input value={metaRoot} onChange={(e) => setMetaRoot(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={autoEnter} onChange={(e) => setAutoEnter(e.target.checked)} data-testid="set-autoenter" />
          Press Enter for me after typing a launch line (300 ms)
        </label>
        <label>
          Default permission mode for new sessions
          <select value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)}>
            {PERMISSION_MODES.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        </label>
        <label className="check">
          <input type="checkbox" checked={notifications} onChange={(e) => setNotifications(e.target.checked)} />
          Desktop notification when a window needs me and the app is not focused
        </label>
        {error && <p className="error">{error}</p>}
        <h4>Jira</h4>
        <JiraSettings />
        </div>
        <div className="modal-actions">
          <button type="button" className="btn" onClick={close} data-testid="settings-close">
            Close
          </button>
          <button type="submit" className="btn primary" data-testid="settings-save">
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
