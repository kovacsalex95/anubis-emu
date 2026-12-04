import { useState } from 'react';
import { useAnubis } from '../../store';
import { Modal } from '../ui';
import { RootsEditor } from './RootsEditor';

/** First run: no work folder yet. Proposes `~/dev` when it exists; nothing else is asked. */
export function FirstRunDialog() {
  const suggested = useAnubis((s) => s.suggestedRoot);
  const [roots, setRoots] = useState<string[]>(suggested ? [suggested] : []);
  const [error, setError] = useState('');
  const save = async () => {
    if (roots.length === 0) return;
    try {
      useAnubis.getState().setSettings(await window.anubis.settings.set({ workspaceRoots: roots }));
    } catch {
      setError('Not saved: each folder must be an absolute path.');
    }
  };
  return (
    <Modal
      title="Where is your work?"
      onClose={() => {}}
      onSubmit={() => void save()}
      className="form"
      testId="first-run"
      actions={
        <button type="submit" className="btn primary" disabled={roots.length === 0} data-testid="first-run-save">
          Continue
        </button>
      }
    >
      <p>
        Pick the folders that hold your git repositories. New sessions open in a repository under one of them, and launch
        files may only point there. You can change this later in Settings.
      </p>
      <RootsEditor roots={roots} onChange={setRoots} />
      {error && <p className="error">{error}</p>}
    </Modal>
  );
}
