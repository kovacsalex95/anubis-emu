import { useState } from 'react';
import type { FolderProblems } from '../../../shared/api';
import { PERMISSION_MODES, type PermissionMode } from '../../../shared/launch';
import { FONT_SIZE_MAX, FONT_SIZE_MIN, type Settings, type TerminalSettings } from '../../../shared/state';
import { PLATFORM } from '../platform';
import { useAnubis } from '../store';
import { useUi, type SettingsSection } from '../ui';
import { JiraSettings } from './JiraSettings';
import { HookSettings } from './settings/HookSettings';
import { ProviderSettings } from './settings/ProviderSettings';
import { RootsEditor } from './settings/RootsEditor';
import { Modal } from './ui';
import { DIST } from '../distribution';
import { pickFolder } from '../folders';

type Section = SettingsSection;
/** `systemFrame` is stored in `settings.ui` but edited (and saved) with General. */
type General = Pick<Settings, 'workspaceRoots' | 'metaRoot' | 'autoEnter' | 'defaultPermissionMode' | 'notifications' | 'wslDistro'> & { systemFrame: boolean };

function generalOf(s: Settings): General {
  return {
    workspaceRoots: s.workspaceRoots,
    metaRoot: s.metaRoot,
    autoEnter: s.autoEnter,
    defaultPermissionMode: s.defaultPermissionMode,
    notifications: s.notifications,
    wslDistro: s.wslDistro,
    systemFrame: s.ui.systemFrame,
  };
}

const SECTION_LABEL: Record<Section, string> = { general: 'General', terminal: 'Terminal', integrations: 'Integrations', jira: 'Jira' };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Settings in four sections. General and Terminal keep a draft and save with their own Save (Enter works too);
 * closing with unsaved changes asks first. Integrations and Jira save themselves (the hook after its diff is confirmed; the Jira token goes to main once and is
 * never shown).
 */
export function SettingsDialog() {
  const settings = useAnubis((s) => s.settings);
  const [section, setSection] = useState<Section>(() => useUi.getState().settingsSection);
  const [general, setGeneral] = useState<General | null>(settings ? generalOf(settings) : null);
  const [terminal, setTerminal] = useState<TerminalSettings | null>(settings?.terminal ?? null);
  const [problems, setProblems] = useState<FolderProblems>({});
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  if (!settings || !general || !terminal) return null;

  const dirty = !same(general, generalOf(settings)) || !same(terminal, settings.terminal);
  const close = () => useUi.getState().openDialog(null);
  const requestClose = () => {
    if (!dirty) return close();
    useUi.getState().ask({ title: 'Discard changes?', body: ['Some settings are not saved.'], actions: [{ label: 'Discard', danger: true, run: close }] });
  };
  const g = (patch: Partial<General>) => {
    setMsg('');
    setGeneral({ ...general, ...patch });
  };
  const t = (patch: Partial<TerminalSettings>) => {
    setMsg('');
    setTerminal({ ...terminal, ...patch });
  };

  const save = async () => {
    setError('');
    setMsg('');
    try {
      if (section === 'general') {
        const { systemFrame, ...rest } = general;
        const next = { ...rest, metaRoot: general.metaRoot.trim() };
        const found = await window.anubis.settings.checkFolders({ workspaceRoots: next.workspaceRoots, metaRoot: next.metaRoot });
        setProblems(found);
        if (found.workspaceRoots?.error || found.metaRoot?.error) return;
        const ui = useAnubis.getState().settings?.ui ?? settings.ui;
        useAnubis.getState().setSettings(await window.anubis.settings.set({ ...next, ui: { ...ui, systemFrame } }));
        if (found.workspaceRoots?.warning || found.metaRoot?.warning) return setMsg('Saved.');
      } else if (section === 'terminal') {
        useAnubis.getState().setTerminal(terminal);
      }
      close();
    } catch {
      setError('Not saved: a value is not valid (folders must be absolute paths; META folder: absolute, or empty for none).');
    }
  };

  const browseMeta = () =>
    void pickFolder(general.metaRoot || general.workspaceRoots[0]).then((p) => {
      if (p) g({ metaRoot: p });
    });

  const problem = (field: 'workspaceRoots' | 'metaRoot') => {
    const p = problems[field];
    if (!p) return null;
    return <small className={p.error ? 'error' : 'warn'} data-testid={`set-${field}-problem`}>{p.error ?? p.warning}</small>;
  };

  return (
    <Modal
      title="Settings"
      onClose={requestClose}
      onSubmit={() => void save()}
      className="form settings-modal"
      testId="settings"
      actions={
        <>
          {msg && <span className="hint grow" data-testid="settings-msg">{msg}</span>}
          <button type="button" className="btn" onClick={requestClose} data-testid="settings-close">
            Close
          </button>
          {section !== 'jira' && section !== 'integrations' && (
            <button type="submit" className="btn primary" data-testid="settings-save">
              Save
            </button>
          )}
        </>
      }
    >
      <div className="seg" role="tablist" aria-label="Settings sections">
        {(['general', 'terminal', 'integrations', 'jira'] as const).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={section === s} className={section === s ? 'seg-btn on' : 'seg-btn'} onClick={() => setSection(s)} data-testid={`settings-${s}`}>
            {SECTION_LABEL[s]}
          </button>
        ))}
      </div>

      {section === 'general' && (
        <>
          <h4>Work folders</h4>
          <p className="hint">Repositories (one level down) and launch folders must be under one of these.</p>
          <RootsEditor roots={general.workspaceRoots} onChange={(workspaceRoots) => g({ workspaceRoots })} />
          {problem('workspaceRoots')}
          <label>
            META folder (optional)
            <div className="f-row">
              <input value={general.metaRoot} placeholder="none" onChange={(e) => g({ metaRoot: e.target.value })} data-testid="set-metaroot" />
              <button type="button" className="btn" onClick={browseMeta}>
                Browse…
              </button>
            </div>
            {problem('metaRoot')}
          </label>
          <label className="check">
            <input type="checkbox" checked={general.autoEnter} onChange={(e) => g({ autoEnter: e.target.checked })} data-testid="set-autoenter" />
            Press Enter for me after typing a launch line (300 ms)
          </label>
          <label>
            Default permission mode for new sessions
            <select value={general.defaultPermissionMode} onChange={(e) => g({ defaultPermissionMode: e.target.value as PermissionMode })}>
              {PERMISSION_MODES.map((m) => (
                <option key={m}>{m}</option>
              ))}
            </select>
          </label>
          <h4>Desktop notifications (when the app is not focused)</h4>
          <label className="check">
            <input type="checkbox" checked={general.notifications.needsYou} onChange={(e) => g({ notifications: { ...general.notifications, needsYou: e.target.checked } })} data-testid="set-notify-needs" />
            A window needs me
          </label>
          <label className="check">
            <input type="checkbox" checked={general.notifications.finished} onChange={(e) => g({ notifications: { ...general.notifications, finished: e.target.checked } })} data-testid="set-notify-finished" />
            A session finished its turn
          </label>
          <h4>Window</h4>
          <label className="check">
            <input type="checkbox" checked={general.systemFrame} onChange={(e) => g({ systemFrame: e.target.checked })} data-testid="set-system-frame" />
            Use the system window frame (takes effect after a restart)
          </label>
          <p className="hint">For desktops where the app's own title bar does not work well. The close button still keeps the app running.</p>
          {PLATFORM === 'win32' && (
            <label>
              WSL distro (empty: the default one; takes effect after a restart)
              <input value={general.wslDistro} placeholder="Ubuntu" onChange={(e) => g({ wslDistro: e.target.value.trim() })} data-testid="set-wsl-distro" />
            </label>
          )}
          {(DIST.about || DIST.helpUrl) && (
            <>
              <h4>About</h4>
              <p className="hint" data-testid="about-line">
                {DIST.about}
                {DIST.about && DIST.helpUrl ? ' ' : ''}
                {DIST.helpUrl && (
                  <a
                    href={DIST.helpUrl}
                    onClick={(e) => {
                      e.preventDefault();
                      void window.anubis.openExternal(DIST.helpUrl);
                    }}
                    data-testid="about-help"
                  >
                    Help
                  </a>
                )}
              </p>
            </>
          )}
        </>
      )}

      {section === 'terminal' && (
        <>
          <div className="f-row">
            <label>
              Font size ({FONT_SIZE_MIN}–{FONT_SIZE_MAX})
              <input
                type="number"
                min={FONT_SIZE_MIN}
                max={FONT_SIZE_MAX}
                value={terminal.fontSize}
                onChange={(e) => t({ fontSize: Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(Number(e.target.value) || terminal.fontSize))) })}
                data-testid="set-font-size"
              />
            </label>
            <label>
              Scrollback lines
              <input
                type="number"
                min={1000}
                max={100000}
                step={1000}
                value={terminal.scrollback}
                onChange={(e) => t({ scrollback: Math.min(100_000, Math.max(1000, Math.round(Number(e.target.value) || terminal.scrollback))) })}
              />
            </label>
          </div>
          <label>
            Font family (installed fonts; JetBrains Mono is bundled)
            <input value={terminal.fontFamily} maxLength={100} onChange={(e) => t({ fontFamily: e.target.value.replace(/[^\p{L}\p{N} _.-]/gu, '') })} data-testid="set-font-family" />
          </label>
          <label className="check">
            <input type="checkbox" checked={terminal.copyOnSelect} onChange={(e) => t({ copyOnSelect: e.target.checked })} data-testid="set-copy-on-select" />
            Copy selected text to the clipboard
          </label>
          <p className="hint">Zoom any time with the zoom shortcuts; the size is saved here.</p>
        </>
      )}

      {section === 'integrations' && (
        <>
          <h4>Claude Code hook</h4>
          <HookSettings />
          <h4>Providers</h4>
          <ProviderSettings />
        </>
      )}
      {section === 'jira' && <JiraSettings />}
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}
