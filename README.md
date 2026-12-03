# Anubis (anubis-emu)

An Electron app that holds terminal windows for Claude Code sessions, launches them by **visibly typing** the
command, shows each session's status, and puts an orchestrator's (META's) projects and your Jira sprint beside them.
It reads the META orchestrator repo and never writes it.

Linux only (developed on Fedora/KDE). Needs `pnpm` 11 (`corepack enable`), `claude` on the `PATH`, and KWallet (or
another Secret Service) for the Jira token.

## Run it

```sh
pnpm install          # also rebuilds node-pty for Electron (postinstall)
pnpm dev              # development: Vite dev server + Electron, hot reload
```

The everyday app is the packaged one:

```sh
pnpm build && pnpm exec electron-builder --dir
release/linux-unpacked/anubis-emu
```

Only one instance runs at a time: starting a second one focuses the first (`pnpm dev` and the packaged app share it).

### Desktop entry

`build/anubis-emu.desktop` is a template. Edit its `Exec=` and `TryExec=` lines to point at your
`release/linux-unpacked/anubis-emu`, then:

```sh
cp build/anubis-emu.desktop ~/.local/share/applications/
update-desktop-database ~/.local/share/applications 2>/dev/null || true
```

Rebuild with the two commands above after pulling changes. To remove the entry, delete
`~/.local/share/applications/anubis-emu.desktop` and run `update-desktop-database` again.

## Checks

```sh
pnpm typecheck
pnpm lint             # includes the "no HTML from outside" rules
pnpm test             # unit tests
pnpm test:e2e         # builds, then drives the app with Playwright on a throwaway profile
pnpm audit --prod     # the shipped dependencies
```

`pnpm test:real` (with `ANUBIS_REAL_DIR=<an empty scratch dir>`) starts a real, visible `claude` in a scratch repo
and spends usage: it is not part of the normal round. The META e2e test runs only when a META repo exists at
`~/dev/orchestrator` (or `ANUBIS_META_ROOT`).

## Using it: what to know

- **A launch types a line; Enter is yours.** "New session", a launch card and Resume all type the `claude …` line
  into the window's shell and stop. You read it and press Enter (Settings → "Press Enter for me" changes this).
- **Ctrl+U comes first.** Before typing, the app sends Ctrl+U (readline's kill-line), so anything half-typed at that
  prompt is cleared and cannot merge into the command. It only types into a shell with no program running in it.
- **The default permission mode is `auto`**, not Claude Code's `default`. The New session dialog offers default /
  acceptEdits / auto / plan; bypass modes can never be chosen. Change the default in Settings.
- **Folders.** Repos are looked up under the dev root (default `~/dev`) and META under the META root (default
  `~/dev/orchestrator`). Both are changed in Settings.
- **Quitting ends the shells.** If a session is busy or waiting for you, quitting asks first. After the next start
  every Claude window offers **Resume** (and the tab "Resume all in tab"); nothing resumes on its own.
- **Jira** is read-only. The token goes into Settings → Jira, is stored encrypted by the system keyring, and is
  refused when no keyring is available.

## Where data lives

| What | Where |
|---|---|
| Layout, windows, session ids, settings, the encrypted Jira token | `~/.config/anubis-emu/state.json` |
| Logs (lifecycle and errors only, never terminal content) | `~/.config/anubis-emu/logs/` |
| Chromium's own caches | the rest of `~/.config/anubis-emu/` |
| The Jira token's key | KWallet ("Electron" safe-storage entry, created by the app) |

Deleting `~/.config/anubis-emu` resets the app (layout, settings and the stored token).

## Updating Electron (at least monthly)

Each Electron major line gets security fixes for a limited time, and the page runs Chromium. Once a month:

```sh
pnpm update electron                 # newest release in the current major that is at least 7 days old
# or, for a new major: pnpm add -D electron@<major>
pnpm update                          # the rest, same 7-day rule (pnpm-workspace.yaml minimumReleaseAge)
pnpm install                         # rebuilds node-pty for the new Electron (postinstall)
pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e && pnpm audit --prod
pnpm exec electron-builder --dir
```

Then a smoke test in the packaged app:

1. A new window opens a working login shell.
2. `vi` and `htop` draw correctly (full screen, colours), and quitting them leaves the prompt clean.
3. Resizing the app window (and dragging a split) re-flows the terminal; `htop` follows the new size.

If node-pty fails to load after an update, run `pnpm run rebuild` (it runs `electron-rebuild` for node-pty). After a
major update also re-run `pnpm exec electron-fuses read --app release/linux-unpacked/anubis-emu` and check the fuses
set in `build/afterPack.cjs`.

## License

MIT © Alex Kovacs. See [LICENSE](LICENSE).
