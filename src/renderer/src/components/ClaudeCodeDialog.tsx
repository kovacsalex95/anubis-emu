import { useState } from 'react';
import { MAX_PROMPT_TEXT, PERMISSION_MODES, type PermissionMode } from '../../../shared/launch';
import { autoSessionName, launchHere, shellFolder } from '../launch';
import { useAnubis } from '../store';
import { useUi } from '../ui';
import { DirError, type DirProblem } from './DirError';
import { Modal } from './ui';

/**
 * A shell's Claude Code button: starts `claude` in **this** shell, in the folder it is in now, with an optional
 * starter prompt (main writes it to a file and passes the path: decisions.md "A starter prompt becomes a file") and
 * the permission mode. The session gets an automatic name (the branch's key, else the folder's name, numbered when
 * taken), so the window is named like any other. A folder outside every work folder is refused with main's reason and
 * the way out.
 */
export function ClaudeCodeDialog() {
  const winId = useUi((s) => s.claudeCodeWinId);
  const settings = useAnubis((s) => s.settings);
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<PermissionMode>(settings?.defaultPermissionMode ?? 'auto');
  const [problem, setProblem] = useState<DirProblem | null>(null);
  const [busy, setBusy] = useState(false);
  if (!winId) return null;
  const close = () => useUi.getState().openClaudeCode(null);

  /** Null when started, else why not (also shown). */
  const start = async (): Promise<string | null> => {
    setBusy(true);
    setProblem(null);
    try {
      const folder = await shellFolder(winId);
      if (!folder) return 'this window is gone';
      const name = await autoSessionName(winId, folder);
      const text = prompt.replace(/\r\n?/g, '\n');
      const res = await launchHere(winId, { cwd: folder, name, permissionMode: mode, ...(text.trim() ? { promptText: text } : {}) });
      if (res.ok) {
        close();
        return null;
      }
      setProblem({ error: res.error, ...(res.outside ? { outside: res.outside } : {}) });
      return res.error;
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Start Claude Code in this shell"
      onClose={close}
      onSubmit={() => void start()}
      className="form"
      testId="claude-code"
      actions={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn primary" disabled={busy} data-testid="cc-start">
            {busy ? 'Starting…' : 'Start'}
          </button>
        </>
      }
    >
      <label>
        Starter prompt <small>(optional)</small>
        <textarea
          rows={6}
          value={prompt}
          maxLength={MAX_PROMPT_TEXT}
          placeholder="What should Claude do first?"
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            // Ctrl/Cmd+Enter starts; a plain Enter is a new line.
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void start();
            } else if (e.key === 'Enter') e.stopPropagation();
          }}
          data-testid="cc-prompt"
          data-autofocus
        />
      </label>
      <label>
        Permission mode
        <select value={mode} onChange={(e) => setMode(e.target.value as PermissionMode)} data-testid="cc-mode">
          {PERMISSION_MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </label>
      <p className="hint">
        {settings?.autoEnter ? 'The line is typed into this shell and Enter is sent after 300 ms.' : 'The line is typed at this shell’s prompt. Read it, then press Enter yourself.'}
      </p>
      <DirError problem={problem} retry={start} onDone={(error) => setProblem(error ? { error } : null)} testId="cc-error" />
    </Modal>
  );
}
