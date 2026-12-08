import { describe, expect, it, vi } from 'vitest';
import { onSessionEndSignals, sessionEndSignals, type SessionEndSignal } from '../../src/main/app/signals';

const electron = vi.hoisted(() => ({ quit: vi.fn(), showMessageBox: vi.fn(async () => ({ response: 0, checkboxChecked: false })) }));
vi.mock('electron', () => ({
  app: { quit: electron.quit },
  BrowserWindow: class {},
  dialog: { showMessageBox: electron.showMessageBox },
  Notification: class {},
  screen: {},
  shell: {},
}));
vi.mock('../../src/main/log', () => ({ log: () => {}, errText: () => '' }));

/** A fake `process`: records the listeners, and `emit` fires one as the OS would. */
function fakeProcess() {
  const listeners = new Map<string, () => void>();
  return {
    listeners,
    on: (signal: SessionEndSignal, fn: () => void) => listeners.set(signal, fn),
    emit: (signal: string) => listeners.get(signal)?.(),
  };
}

describe('session-end signals', () => {
  it('Linux and macOS listen to SIGTERM and SIGHUP; Ctrl+C (SIGINT) stays Chromium’s; Windows listens to none', () => {
    expect(sessionEndSignals('linux')).toEqual(['SIGTERM', 'SIGHUP']);
    expect(sessionEndSignals('darwin')).toEqual(['SIGTERM', 'SIGHUP']);
    expect(sessionEndSignals('win32')).toEqual([]);
    const p = fakeProcess();
    onSessionEndSignals(p, 'linux', () => {});
    expect([...p.listeners.keys()]).toEqual(['SIGTERM', 'SIGHUP']);
    expect(p.listeners.has('SIGINT')).toBe(false);
    const w = fakeProcess();
    expect(onSessionEndSignals(w, 'win32', () => {})).toEqual([]);
    expect(w.listeners.size).toBe(0);
  });

  it('a signal takes the end-session path, naming the signal', () => {
    const p = fakeProcess();
    const ended: string[] = [];
    onSessionEndSignals(p, 'darwin', (s) => ended.push(s));
    p.emit('SIGTERM');
    p.emit('SIGHUP');
    p.emit('SIGINT');
    expect(ended).toEqual(['SIGTERM', 'SIGHUP']);
  });

  it('the guard’s end-session path quits with busy sessions and no question, and still saves and ends the shells', async () => {
    const { QuitGuard } = await import('../../src/main/app/lifecycle');
    const stop = vi.fn();
    const services = {
      status: { current: () => ({ w1: { status: 'busy' } }) },
      store: { get: () => ({ windows: [{ id: 'w1', title: 'busy one' }] }) },
      page: { window: null },
      stop,
    };
    const guard = new QuitGuard(services as never);
    const p = fakeProcess();
    onSessionEndSignals(p, 'linux', (s) => guard.endSession(s));
    electron.quit.mockClear();

    p.emit('SIGTERM');
    expect(electron.quit).toHaveBeenCalledTimes(1);
    // app.quit() → before-quit: allowed at once, never cancelled, never asked.
    const e = { preventDefault: vi.fn() };
    guard.onBeforeQuit(e as never);
    expect(e.preventDefault).not.toHaveBeenCalled();
    expect(electron.showMessageBox).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(guard.quitting).toBe(true);
    // A second signal while quitting changes nothing.
    p.emit('SIGHUP');
    guard.onBeforeQuit(e as never);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('without a signal, the same busy session still makes a quit ask (the guard is unchanged)', async () => {
    const { QuitGuard } = await import('../../src/main/app/lifecycle');
    const stop = vi.fn();
    const services = {
      status: { current: () => ({ w1: { status: 'busy' } }) },
      store: { get: () => ({ windows: [{ id: 'w1', title: 'busy one' }] }) },
      page: { window: null },
      stop,
    };
    electron.showMessageBox.mockClear();
    const guard = new QuitGuard(services as never);
    const e = { preventDefault: vi.fn() };
    guard.onBeforeQuit(e as never);
    expect(e.preventDefault).toHaveBeenCalled();
    expect(electron.showMessageBox).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });
});
