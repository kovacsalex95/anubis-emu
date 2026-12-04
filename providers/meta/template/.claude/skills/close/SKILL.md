---
name: close
description: META — finish (done), pause (parked) or archive (archived) a project, with git-backed questions before calling it done
disable-model-invocation: true
argument-hint: <KEY> [done|parked|archived]
---

# /close <KEY> [done|parked|archived]

Work from this repository, `<root>` below (the folder holding `config.toml`; the snapshot's `root`).

1. Parse `$ARGUMENTS`: the key, and the status (`done`, `parked` or `archived`; missing → ask, one AskUserQuestion).
   `archived` = closed for good, kept on disk, out of every list (`/day`, `/next`, the registry's main table);
   use it for a project that will not come back, done or not.
2. `python3 scripts/snapshot.py`. Unknown key → say so and stop.
3. **For `done` only** (`parked` and `archived` skip this step), check and list as **questions, never as a block**:
   - each `touches.branches` entry in `branches`: missing, never pushed, `unpushed > 0`, or not merged
     (`merged_into` null);
   - an inbox line still saying `waiting` as the newest one, or `waiting_on` not empty;
   - a live session still mapped to the project.
   Ask them in **one** AskUserQuestion ("close anyway" first). The user's answer stands.
4. `python3 scripts/meta.py close <KEY> <done|parked|archived> --reason "<one-line reason>" --commit`. It makes
   every file change (status and `since`; `waiting_on` emptied, kept for `parked`; a note; the journal line; the
   registry) and commits exactly those files: `meta: close <KEY> <status>`. Anubis's Done / Park / Archive
   buttons run the same command (through `scripts/provider.py`); for `done` they refuse while a tracked branch is
   not merged and send the user here.
5. One-line reply.
