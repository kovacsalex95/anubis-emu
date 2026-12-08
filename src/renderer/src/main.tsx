import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Fonts are bundled: the CSP keeps font-src 'self' and nothing loads from the network.
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/jetbrains-mono/400.css';
import '@fontsource/jetbrains-mono/700.css';
import '@xterm/xterm/css/xterm.css';
import 'dockview-react/dist/styles/dockview.css';
import './styles/tokens.css';
import './styles/shell.css';
import './styles/sessions.css';
import './styles/views.css';
import './styles/dialogs.css';
import './styles/projects.css';
import './styles/notes.css';
import { App } from './App';
import { DIST } from './distribution';

document.title = DIST.title;

const root = document.getElementById('root');

/** xterm measures its cell size once: load the terminal font first, or the grid is measured on a fallback font. */
const fontsReady = Promise.all([document.fonts.load('400 13px "JetBrains Mono"'), document.fonts.load('700 13px "JetBrains Mono"')]).catch(() => []);

if (root) {
  void fontsReady.then(() =>
    createRoot(root).render(
      <StrictMode>
        <App />
      </StrictMode>,
    ),
  );
}
