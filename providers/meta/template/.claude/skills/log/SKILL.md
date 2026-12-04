---
name: log
description: META — append one line to today's journal (and to a project's notes if the text names its key)
disable-model-invocation: true
argument-hint: <text>
---

# /log <text>

Work from this repository, `<root>` below (the folder holding `config.toml`; the snapshot's `root`). No questions asked.

1. The text is `$ARGUMENTS` verbatim. Empty → say "usage: /log <text>" and stop.
2. `python3 scripts/meta.py journal log "<text>"` (quote it safely for the shell: use a single-quoted heredoc
   variable if it holds quotes).
3. For each known project key named in the text (match the keys under `projects/`, case-insensitive, whole
   token): `python3 scripts/meta.py note <KEY> "<text>"`.
4. Commit by path: `git add journal/<today>.md projects/<KEY>/notes.md … && git commit -m "meta: log"`.
5. Reply with one line: what was written where.
