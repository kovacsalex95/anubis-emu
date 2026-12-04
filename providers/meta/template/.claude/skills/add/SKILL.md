---
name: add
description: META — register a project by its key (a candidate by default), without starting it
disable-model-invocation: true
argument-hint: <KEY> [title]
---

# /add <KEY> [title]

Work from this repository, `<root>` below (the folder holding `config.toml`; the snapshot's `root`). No questions
asked. Anubis's "Add" button runs the same command through `scripts/provider.py`.

1. Parse `$ARGUMENTS`: the key (a Jira key such as `ABC-12`, or `NOJIRA-<slug>`), then the title (the rest; may be
   empty). No key → say "usage: /add <KEY> [title]" and stop.
2. `python3 scripts/meta.py add <KEY> --title "<title>" --commit` (no title → leave `--title` out; the key stands in).
   It writes `projects/<KEY>/project.toml` (status `candidate`) and its first note, the journal line and the
   registry, and commits exactly those files: `meta: add <KEY>`. A refusal (not a key, already a project) → say it
   in one line and stop.
3. One-line reply: the key, its status, and "`/start <KEY>` when you want to plan it".
