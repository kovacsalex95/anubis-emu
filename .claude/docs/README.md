# Anubis work plan

Work that came out of the December 2026 code review: fix the bugs, remove the hacks, make the main process cheaper, and
run on **Linux (primary), macOS and Windows (experimental, through WSL)**.

Each workstream has its own file with goal, files, steps, acceptance criteria and tests. A workstream can be picked up
by one person or session; the table says what must land first.

| Workstream | File | Depends on | Size |
|---|---|---|---|
| A. Keys and correctness | [ws-a-keys-and-correctness.md](ws-a-keys-and-correctness.md) | — | S |
| B. Architecture cleanup | [ws-b-architecture.md](ws-b-architecture.md) | — | L |
| C. Main-process performance | [ws-c-performance.md](ws-c-performance.md) | B | M |
| D. Cross-platform (Host adapter) | [ws-d-cross-platform.md](ws-d-cross-platform.md) | B, C | L |
| E. Terminal rendering | [ws-e-terminal-rendering.md](ws-e-terminal-rendering.md) | — (A for zoom keys) | S |
| F. UX | [ws-f-ux.md](ws-f-ux.md) | A, B | L |
| G. Packaging and docs | [ws-g-packaging.md](ws-g-packaging.md) | D | M |

### Status (2026-12-03)

All seven workstreams are implemented. Verified on Linux (WSL): `pnpm typecheck`, `pnpm lint`, `pnpm test` (unit),
`pnpm dist:dir` (fuses checked with `electron-fuses read`) and `electron-builder --linux deb`.

Still open:
- **e2e not run yet**: Electron could not start in the WSL environment used (missing system libraries such as
  `libnspr4`). Run `pnpm test:e2e` on a desktop Linux; new and changed specs: `app-shell.spec.ts` (keys, leak test),
  `ux.spec.ts` (dialogs, palette, menus, zoom).
- **macOS and Windows** have not run on real machines: `manual-test-checklist.md`, and `pnpm dist:mac` / `pnpm dist:win`
  on each.
- **rpm** not built here (needs `rpmbuild`; Fedora has it).
- The app icon (`build/icon.png`) is a placeholder.

Where the code differs from these docs: file access by shell path is `src/main/host/fs.ts` (`hfs`), not a `HostFs`
member of the Host; repositories' branches are read from `.git/HEAD` without running git; C's launch-file index became
a parse cache (see ws-c).

Suggested order when one person does it all: A → B → C → E → D → F → G.
In parallel: A and E alongside B; then C; then D and F side by side; G last.

Background: [decisions.md](decisions.md) holds the reasoning behind non-obvious rules. [manual-test-checklist.md](manual-test-checklist.md) is the per-OS smoke
test (there is no CI; macOS and Windows are checked by hand).

## Conventions

- **Checks per workstream:** `pnpm typecheck && pnpm lint && pnpm test && pnpm test:e2e`. All green before a workstream
  is done. New logic gets unit tests in `tests/unit/`; pure logic stays in `src/shared/` or a side-effect-free main module.
- **Shell-world paths are POSIX on every platform.** Work folders, the META folder, window cwd, prompt and launch-file paths are the
  paths the shell sees (on Windows: inside WSL). Code that handles them uses `path.posix`, never bare `path`. Only the Host
  adapter (workstream D) turns them into paths the Electron process can open.
- **Comments explain why, in words.** No ticket-like codes; put long reasoning in `decisions.md` and name the section.
- **Security rules stay:** every IPC handler goes through `makeHandle` (sender check + zod tuple); text from META, Jira and
  launch files is rendered as React text only; nothing typed into a shell contains control characters.
- **No commits or pushes without asking.**
