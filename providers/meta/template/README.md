# META — a meta-orchestrator for Claude Code projects

One Claude Code session, run from this folder, that keeps track of your projects above their own orchestrators. Its
role and rules are in [`CLAUDE.md`](CLAUDE.md). This folder is an **instance** of the META template that ships with
Anubis (`providers/meta/template/` in Anubis's repository); `.meta-version` names the template version.

## Launch

```bash
cd <this folder> && claude -n "META"
```

Then `/day`. A fresh session each morning is the normal case: every bit of state is on disk. With Anubis, you
rarely type this: Anubis opens the session (its **Planner**) when an action needs it.

## Setup without Anubis

1. `cp config.example.toml config.toml` and fill in `[paths] workspace_roots` (the folders holding your repos) and,
   if you use Jira, `[me] jira_site`.
2. `git init && git add -A && git commit -m "meta: install"` (the only `-A` ever: the first commit).
3. Optional, for "needs you" without Anubis: install `scripts/events.py` as a user-level hook for
   `SessionStart`, `Stop`, `Notification` and `SessionEnd` in `~/.claude/settings.json`, and set
   `[paths] events_dir = "state"`. With Anubis, its own hook does this (Settings → Integrations).

## The map

| Path | Holds | Written by | Upgrade |
|---|---|---|---|
| `CLAUDE.md`, `README.md`, `.claude/`, `scripts/`, `anubis-provider.json`, `config.example.toml`, `.gitignore`, `.meta-version` | the code | the template | replaced |
| `config.toml` | settings: roots, capacity, Jira site, shared resources | you | never touched |
| `projects/README.md` | the registry table (done and archived in a "Closed" table at the bottom) | `scripts/registry.py` only | never touched |
| `projects/priorities.md` | the latest agreed priority order | `/prio` | never touched |
| `projects/<KEY>/project.toml` | one project's machine-readable facts | META (a planning session: `touches`, `docs`, `size`) | never touched |
| `projects/<KEY>/notes.md` | META's dated log of the project, newest first | META | never touched |
| `projects/<KEY>/prompts/<date>-<kind>.md` | opening prompts (planning, orchestrator, resume) and their launch files | `/start` | never touched |
| `inbox/<KEY>.md` | append-only status lines from the project's orchestrator | that orchestrator only | never touched |
| `journal/<YYYY-MM-DD>.md` | the day's human-readable log | the skills, `/log` | never touched |
| `reports/<date>-<kind>.md` | `/report` output, front matter `since`/`until` | `/report` | never touched |
| `state/` (gitignored) | `inbox-cursor.json`, `jira-cache.json`, `jira-assignees.json`, and `events-<YYYY-MM>.jsonl` when `scripts/events.py` is the hook | scripts, `/day`, `/next` | never touched |

`<KEY>` is a Jira key upper-cased (`ABC-123`), or `NOJIRA-<slug>`; the same keys as `<plans_root>/<KEY>/`
(`<plans_root>/no-jira/<slug>/` for `NOJIRA-` keys).

## Statuses

| Status | Means | Counts against capacity | Listed by `/day`, `/next` |
|---|---|---|---|
| `candidate` | known, not started | no | yes (can start) |
| `planning` | a planning session writes the docs | yes | yes |
| `ready` | planned, not started | no | yes (can start) |
| `running` | its orchestrator works on it | yes | yes |
| `waiting` | waits on someone (`waiting_on`) | no | yes |
| `parked` | paused, may come back | no | no |
| `done` | finished | no | no |
| `archived` | closed for good, kept on disk, out of every list | no | no |

`done` and `archived` are the **closed** statuses (`metalib.CLOSED`): never active, never a candidate in
`collisions.py`, and in the registry's "Closed" table. `snapshot.py` still includes them, with their status (Anubis
hides them itself). `/close <KEY> done|parked|archived` sets them; only `done` asks the git questions first.

A `waiting_on` entry that starts with `me`, `you`, `the user`, or one of `[me] names` is yours to chase: it shows
under "needs you".

## Session naming

Every launch line names its session with `claude -n "<name>"` (or `/rename` in a running one):

```
<KEY> · <role>[ · <detail>]
  META                         the meta-orchestrator itself (Anubis's Planner)
  ABC-123 · plan              the planning session
  ABC-123 · orch              the project orchestrator (the first, main one)
  ABC-123 · orch api          a further orchestrator, labelled (a short word or number: api, frontend, 2)
  ABC-123 · w 12-D            a worker, with the job id
  ABC-123 · review 11         a read-only review job
```

A project may have several orchestrators, each with its own workers: `/start <KEY> <label>` starts another one.
`project.toml` lists them in `orchestrator_sessions`, the main one first (an older file's single
`orchestrator_session` is read as a one-item list, and the next write stores the list).

`scripts/snapshot.py` maps a live session to a project by the `<KEY>` prefix, and otherwise by its `cwd` against the
project's `touches.repos` (shown as "(by cwd)", a guess).

## Inbox lines (for project orchestrators)

A project orchestrator appends one line to `<this folder>/inbox/<KEY>.md` when its status changes:

```
- 2026-12-03 14:05 · running · milestone 12 merged (c471c37); 13 next
```

Format: `- <YYYY-MM-DD> <HH:MM> · <status> · <one sentence>`, status one of `candidate planning ready running waiting
parked done`. `archived` is not an inbox status: archiving is the user's call, through `/close <KEY> archived`.

## Scripts

```bash
python3 scripts/snapshot.py --md         # the whole picture, readable
python3 scripts/snapshot.py              # the same as JSON (for the skills)
python3 scripts/collisions.py ABC-124 --json
python3 scripts/registry.py              # regenerate projects/README.md
python3 scripts/meta.py add ABC-12 --title "…" --commit        # register a project (/add)
python3 scripts/meta.py close ABC-12 parked --commit           # /close's file changes
python3 scripts/provider.py snapshot     # Anubis's view of it (provider protocol 1)
python3 scripts/migrate.py --from 1      # an upgrade's migration steps (Anubis runs it)
.venv/bin/pytest scripts/tests           # tests (python3 -m venv .venv && .venv/bin/pip install pytest)
```

## With Anubis: META as a provider

Anubis reads `anubis-provider.json` and, once you trust it (Settings → Providers), runs
`python3 scripts/provider.py snapshot` for its Projects view and `python3 scripts/provider.py action` for its
buttons:

| Button | What runs | Claude? |
|---|---|---|
| Add, Done, Park, Archive | `meta.py add` / `meta.py close`, committed by path (`done` refuses while a tracked branch is not merged: use `/close` in the Planner) | no |
| Start, Continue | Anubis types `/start <KEY>` into the Planner session (named `META`, in this folder) | yes |
| New project | `meta.py add`, then `/start <KEY>` | yes |
| Next | a ranked list (needs you → continue → can start), no Claude; a pick starts or continues | no |
| Import | a checklist from plan folders, orchestrator repos, recent sessions, the Jira sprint and Anubis's own list; each confirmed item is an `add` | no |

Anubis never edits these files itself, and the provider never touches the network.

## Launch files

`/start` writes each prompt with a launch file beside it (`<prompt>.launch.json`); a project orchestrator writes one
beside each worker prompt. The schema is **Anubis's launch-file contract**, `docs/contracts/launch-file.md` in
Anubis's repository (version 1); Anubis shows each as a launch card or a ready job.

**For project orchestrators** — never hand-write the JSON; after writing a worker prompt, run:

```bash
python3 <this folder>/scripts/meta.py write-launch --key <KEY> \
  --prompt <abs prompt path> --cwd <abs repo> --name "<KEY> · w <job>" \
  --orchestrator "<your own session name>" \
  [--worktree <name>] [--permission-mode <mode>] [--note "<when to start>"] [--after <job id>]
```

`--orchestrator` (`<KEY> · orch`, or `<KEY> · orch <label>`) tells Anubis which orchestrator the job belongs to, so
it sits under that one in the Sessions tree; without it the job goes under the project's first orchestrator.

It validates every field (the `cwd` must lie under one of `[paths] workspace_roots`), writes `<prompt>.launch.json`
atomically (never over an existing one), and prints `{"launch_file": …, "launch_line": …}`. It writes nothing else:
no file in this repository.

The launch line (printed by both helpers, for use without Anubis):
`cd <cwd> && claude -n "<name>" [-w <worktree>] [--permission-mode <mode>] "$(cat <promptPath>)"`.

## Snapshot JSON

`python3 scripts/snapshot.py` (`--json`) prints one object. Top-level keys: `generated_at`, `root`, `capacity`,
`projects`, `sessions`, `repos`, `branches`, `collisions`, `priorities`, `jira_cache`, `jira_assignees`, `errors`.
**The fields below are read by the skills (and were read by Anubis before the provider): renaming or removing one is a breaking change**
(`scripts/tests/test_state.py::test_snapshot_json_field_names_are_pinned` pins them). Adding fields is fine.

| Path | Type |
|---|---|
| `generated_at` | string, ISO 8601 with offset |
| `projects` | object keyed by project key |
| `projects.<KEY>.key`, `.title`, `.status`, `.next_step` | string (`status`: candidate · planning · ready · running · waiting · parked · done · archived; archived projects are included, Anubis hides them) |
| `projects.<KEY>.since` | string, `YYYY-MM-DD` |
| `projects.<KEY>.needs_you` | string (why) or `null`; includes "assigned to <name> in Jira, still <status> here" / "done in Jira, still <status> here" for a `planning`/`ready`/`running`/`waiting` project (below) |
| `projects.<KEY>.assignee` | string or `null`: display name of the assignee of the project's **first** `jira` key, from fresh assignee data; `null` when unassigned, no `jira` key, no data, or data older than 7 days |
| `projects.<KEY>.reassigned` | boolean, **absent** when unknown: `true` = that issue is assigned to someone other than the user (by account id), `false` = the user's or unassigned. Absent with no `jira` key, no data, the key not in the data, data older than 7 days, or no `me` in it |
| `projects.<KEY>.jira_done` | boolean, **absent** when unknown (same rules): `true` = that issue's status category is Done while META's status is not closed |
| `jira_assignees` | `null` (never checked) or `{checked_at, age_hours, fresh}`; `fresh` = at most 7 days old |
| `projects.<KEY>.priority` | integer, 0 = unranked |
| `projects.<KEY>.waiting_on` | list of strings |
| `projects.<KEY>.inbox_new` | list of objects (new inbox lines; Anubis only counts them) |
| `sessions` | list of objects (live sessions from `claude agents --json`) |
| `sessions[].name` | string |
| `sessions[].project` | project key or `null` |
| `sessions[].status` | string as `claude agents` gives it (`busy`, `idle`, `waiting`) |
| `sessions[].needs_you` | boolean: `status` is `waiting` (a permission prompt is open), or the last hook event is a `permission_prompt`/`idle_prompt` notification and the session is not busy |
| `priorities.items` | list of `{rank: integer, key: string, note: string}` (`priorities` is `null` with no `priorities.md`) |
| `errors` | list of `{source, error}`: a failing source, never a crash |
