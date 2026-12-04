# C. Main-process performance

**Goal:** the main process (which also forwards every byte of terminal output) never blocks on polling, and does no
work when nothing can have changed.

**Depends on:** B (services wiring). **Blocks:** D (the Host plugs in a `ProcessSource` per platform).

What runs today, all synchronous on the main event loop:
- every 1 s: full `/proc` scan (readdir + one `stat` read per process) and the events-file tail;
- every 2 s while any session exists (5 s otherwise): spawn `claude agents --json` (a full Node CLI start);
- every 3 s: META's cards scanned twice (`MetaBridge.pollCards` and `ReadyJobs.publish` → `metaCards()`), plus every
  worker launch file re-read, re-parsed and re-validated;
- every state change: `state.json` rewritten with fsync.

## 1. `ProcessSource`
- `src/main/proc.ts` → `src/main/proc/`: `type ProcInfo = { pid, ppid, pgid, tpgid, comm }`;
  `interface ProcessSource { snapshot(roots: number[]): Promise<Map<number, ProcInfo>> }` returning the roots and all
  their descendants.
- Linux implementation: from each root read `/proc/<pid>/task/<pid>/children` recursively (async `fs.promises`), then
  `stat` of each found pid. Fall back to an async full scan when `children` is missing (kernel without
  `CONFIG_PROC_CHILDREN`). Parser `parseStat(raw)` keeps today's "split at the last `)`" rule and adds pgid (field 5) and
  tpgid (field 8).
- `computeStatus` and `Launcher` use the snapshot; `descendantsNamed`/`hasAncestor` keep working on the map.

## 2. Status engine scheduling
- One `tick()` (1 s timer) with an in-flight guard: events tail (async) → process snapshot for open shells → recompute.
- `claude agents --json`: poll every 2 s only while some window has a `claude` descendant or is `starting`; every 30 s
  when shells are open but no claude runs (to adopt a hand-started one quickly enough); never when no shell is open.
  `markTyped` puts the window in `starting`, which switches to the 2 s pace (claude only starts once the user presses
  Enter, so an immediate poll would find nothing).
- `EventsTailer.poll` becomes async (`fs.promises.open/read`).

## 3. Launch files: one poll, parsed once
(Done this way rather than a separate index class: it removes the cost and keeps working on WSL, where `fs.watch` is
unreliable.)
- `ParseCache<T>` in `src/main/launchFiles.ts`: parsed-and-validated results keyed by path, reused while mtime, size
  and the settings that validation depends on are unchanged, for at most 30 s (validation also looks at the cwd and the
  prompt, which can change without touching the launch file). Used by `MetaBridge.cards()` and `ReadyJobs.list()`.
- `ReadyJobs` lost its own 3 s poll: it refreshes when META's cards change (the bridge's poll), on `fs.watch` events
  in walked folders, and on its 60 s rescan. A Settings change of devRoot, metaRoot or the default permission mode
  invalidates both and rescans.

## 4. Store writes
- `Store.update` keeps the in-memory state synchronous but schedules one write ~250 ms later (coalesced), done with
  `fs.promises` (temp file, fsync, rename). Writes never overlap (chain on the previous promise).
- `Store.flushNow()` (sync) at quit, and `update(fn, { flush: true })` for secrets (token stored/removed).

## Tests
- `tests/unit/proc.test.ts`: `parseStat` with spaces and `)` in comm; children walk on a fixture directory; fallback.
- `tests/unit/status.test.ts`: with fake timers, agents not polled with no shells, 30 s cadence without claude, 2 s with
  one; `markTyped` switches to the 2 s pace.
- `tests/unit/launchFiles.test.ts`: unchanged file not re-read (spy on the reader); mtime change re-validates; settings
  change clears; watch event → one `changed`.
- `tests/unit/state.test.ts`: many updates → one write; `flushNow` writes synchronously.
