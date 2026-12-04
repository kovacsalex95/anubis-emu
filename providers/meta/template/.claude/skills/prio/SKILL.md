---
name: prio
description: META — record an agreed priority order into projects/priorities.md and each project's priority
disable-model-invocation: true
argument-hint: [the order, pasted or dictated]
---

# /prio — record the priority order

Work from this repository, `<root>` below (the folder holding `config.toml`; the snapshot's `root`).

1. The order is `$ARGUMENTS` (pasted or dictated). Empty → ask the user for it in plain chat (not a picker) and stop.
2. `python3 scripts/snapshot.py` (the projects and the old priorities).
3. Parse it into ranked items: key (normalise), a short note. A name without a key → match it to a project title;
   if unsure, include it in the one question round below.
4. Rewrite `projects/priorities.md` **whole**:
   ```
   # Priorities — <YYYY-MM-DD>
   Source: the user, <pasted|dictated> on <date>.
   1. <KEY> — <note>
   ```
   The previous version stays in git history.
5. For each item: known key → `python3 scripts/meta.py set <KEY> priority=<rank>`; unknown key →
   `python3 scripts/meta.py new <KEY> --title "<Jira summary if connected, else the user's words>"` then set the
   priority. Every known project **not** in the list → `priority=0`.
6. Active projects (planning, running, waiting) missing from the new list → **one** AskUserQuestion (multi-select
   where useful): keep as is, or park? Act on the answer (`status=parked` + a note).
7. `python3 scripts/meta.py journal prio "<n> items: <KEY1>, <KEY2>, …"`; `python3 scripts/registry.py`; commit by
   path (`projects/priorities.md`, the changed project files, the journal): `meta: prio <date>`.
8. Show the new order in one compact list.
