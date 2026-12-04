# The launch-file contract (version 1)

**Owner:** Anubis. **Readers:** Anubis (`LaunchFileSchema` in `src/shared/meta.ts`, `WorkerLaunchFileSchema` in
`src/shared/sessions.ts`). **Writers:** a provider (the bundled META template's `/start`, through
`scripts/meta.py write-prompt`), an orchestrator (through a provider's helper, such as `meta.py write-launch`, or by
hand), or a person.

A launch file is one JSON object, `<prompt file>.launch.json`, **beside the prompt it launches**. Anubis reads it and
shows a launch card (or a ready job in the Sessions tree); it types only the launch line built from these fields, never
the prompt's text. A writer never rewrites or deletes a launch file once written (helpers refuse an existing one);
Anubis never writes one.

```json
{"version":1,"key":"ABC-123","cwd":"/home/you/dev/app","name":"ABC-123 · w 13-A",
 "promptPath":"/home/you/dev/app-orchestrator/work/2026-12-04-13-A/prompt.md",
 "worktree":"abc-123-13a","permissionMode":"default","createdAt":"2026-12-04T09:10:00+01:00",
 "note":"after 12-C commits","after":"12-C","orchestrator":"ABC-123 · orch api"}
```

| Field | Required | Type and rule |
|---|---|---|
| `version` | yes | integer, `1` |
| `key` | yes | a project key: a Jira key (`^[A-Z][A-Z0-9]{0,15}-[0-9A-Z]{1,20}$`) or `NOJIRA-<slug>` (`^NOJIRA-[a-z0-9][a-z0-9-]{0,60}$`) |
| `cwd` | yes | absolute path of an existing folder **under one of Anubis's work folders** (`settings.workspaceRoots`) |
| `name` | yes | the session name: letters, digits, space, `·`, `_`, `-`, `.`, at most 60 characters; a worker's is `<KEY> · w <job id>` |
| `promptPath` | yes | absolute path of the prompt, an existing regular file, non-empty, under 120 KiB; the launch file is `promptPath + ".launch.json"` |
| `worktree` | yes (may be `null`) | the `-w` name, `^[a-z0-9][a-z0-9._-]{0,40}$`, or `null` |
| `permissionMode` | yes | `default` (no flag), `acceptEdits`, `auto` or `plan` (never `bypassPermissions`) |
| `createdAt` | yes | ISO 8601 with offset |
| `note` | no (absent if unset) | free text, one line, at most 200 characters: when to start ("after 12-C commits") |
| `after` | no (absent if unset) | a job id this one waits for, `^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$` |
| `orchestrator` | no (absent if unset) | the session name of the orchestrator that wrote it: `<KEY> · orch`, or `<KEY> · orch <label>` (label `^[a-z0-9-]{1,20}$`). The ready job sits under that orchestrator; absent (or that one not open), under the project's first. A worker file only |

All paths are as the shell sees them (on Windows: paths inside the WSL distro).

The launch line (what Anubis types, and what a helper prints for use without Anubis):
`cd <cwd> && claude -n "<name>" [-w <worktree>] [--permission-mode <mode>] "$(cat <promptPath>)"`.

## Where Anubis looks

- **Ready jobs** (worker launch files): under the `docs` folder of each active project, at most 4 levels deep,
  skipping `node_modules`, `.git` and the like. The projects come from the active provider's snapshot (`docs`) **and**
  from the built-in projects' `docsDir`. A worker file counts only when its `key` is the project's, its name starts
  with `<KEY> · `, its `orchestrator` (when set) is one of that key's, and its prompt's real path is under the
  project's real `docs` path.
- **Launch cards:** the provider's own project-level files (META: `projects/<KEY>/prompts/*.launch.json`).

## Trust

Every field is checked again in the main process before anything is typed (`validateSpec`): `cwd` under a work
folder, the name and worktree patterns, the permission mode enum. A file that fails shows as a card with its error
and can only be dismissed.

## Versioning

Adding an optional field is not a breaking change. Renaming or removing one, or changing a rule so that a valid file
becomes invalid, needs `version: 2` and an Anubis that reads both.
