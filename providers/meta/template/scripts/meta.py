#!/usr/bin/env python3
"""META's write helper: the skills change state through it, so project.toml always parses and journal lines
always have the same shape.

    meta.py new KEY --title "…" [--status candidate] [--jira ABC-1 …] [--size small]
    meta.py add KEY [--title "…"] [--status candidate] [--commit]
                                         register a project (the /add skill, Anubis's add and import): new +
                                         a journal line + the registry; --commit commits those files by path
    meta.py close KEY done|parked|archived [--reason "…"] [--commit]
                                         the file changes of /close: status (+ since), waiting_on emptied (kept for
                                         parked), a note, a journal line, the registry; --commit as for add
    meta.py set KEY field=value …      value: JSON if it parses (["a","b"], 3, true), else text; since=today
                                         touches.repos=[…] for the [touches] table; setting status also sets since;
                                         orchestrator_session="…" replaces the first (main) orchestrator session
    meta.py add-orch KEY LABEL          record a further orchestrator, "KEY · orch LABEL" (/start KEY LABEL);
                                         a project with none gets "KEY · orch" first
    meta.py note KEY "text"             prepend "- <today> · text" to projects/KEY/notes.md
    meta.py journal KIND "text"         append "- HH:MM · KIND · text" to journal/<today>.md
    meta.py ack-inbox KEY=N …           mark the first N inbox lines of KEY as read (N = inbox_total from snapshot)
    meta.py write-prompt KEY KIND --cwd DIR --name "KEY · role" [--worktree NAME] [--permission-mode MODE] < prompt
                                         /start: write prompts/<date>-<kind>.md and its .launch.json (for
                                         Anubis), never overwriting either; prints {prompt, launch_file, launch_line}
    meta.py write-launch --key KEY --prompt FILE --cwd DIR --name "KEY · w JOB" [--worktree NAME]
                         [--permission-mode MODE] [--note "when to start"] [--after JOB] [--orchestrator "KEY · orch[ L]"]
                                         a project orchestrator: write FILE.launch.json beside its worker prompt
                                         (--orchestrator: its own session name, so Anubis puts the job under it)
                                         (the launch-file contract, README §Launch files), never overwriting;
                                         prints {launch_file, launch_line}
    --config PATH                        another config.toml (tests)
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import shlex
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import metalib as ml  # noqa: E402


def _value(field: str, raw: str):
    if field == "since" and raw == "today":
        return ml.now().date()
    if field == "since":
        return dt.date.fromisoformat(raw)
    try:
        return json.loads(raw)
    except ValueError:
        return raw


def cmd_new(cfg, a) -> str:
    key = ml.norm_key(a.key)
    path = cfg.projects_dir / key / "project.toml"
    if path.exists():
        raise SystemExit(f"{path} exists; use set")
    if a.status not in ml.STATUSES:
        raise SystemExit(f"unknown status {a.status}")
    proj = {"key": key, "title": a.title, "jira": a.jira or ([key] if not key.startswith("NOJIRA-") else []),
            "status": a.status, "since": ml.now().date(), "size": a.size or "", "docs": "",
            "orchestrator_sessions": [], "waiting_on": [], "next_step": "", "priority": 0,
            "touches": {"repos": [], "branches": [], "resources": [], "people": []}}
    ml.write_project(cfg, proj)
    notes = cfg.projects_dir / key / "notes.md"
    if not notes.exists():
        ml.prepend_note(cfg, key, f"registered as {a.status}")
    return f"created {path}"


KEY_RE = re.compile(r"^(?:NOJIRA-[a-z0-9][a-z0-9-]{0,60}|[A-Z][A-Z0-9]{0,15}-[0-9A-Z]{1,20})$")   # Anubis's
CLOSE_STATUSES = ("done", "parked", "archived")
MAX_TITLE = 200


def valid_key(raw: str) -> str:
    key = ml.norm_key(raw)
    if not KEY_RE.fullmatch(key):
        raise SystemExit(f"not a project key: {raw!r} (a Jira key such as ABC-12, or NOJIRA-<slug>)")
    return key


def _registry(cfg) -> Path:
    import registry
    cfg.projects_dir.mkdir(parents=True, exist_ok=True)
    path = cfg.projects_dir / "README.md"
    path.write_text(registry.render(ml.load_projects(cfg)), encoding="utf-8")
    return path


def _commit(cfg, paths: list[Path], message: str) -> str:
    """Commit exactly these paths (git commit --only), when the root is a git repository. Never fails the command:
    a refusal comes back as text."""
    if not (cfg.root / ".git").exists():
        return "not a git repository: not committed"
    rel = [str(p.resolve().relative_to(cfg.root.resolve())) for p in paths if p.exists()]
    try:
        subprocess.run(["git", "-C", str(cfg.root), "add", "--", *rel], check=True, capture_output=True, timeout=20)
        out = subprocess.run(["git", "-C", str(cfg.root), "commit", "-q", "-m", message, "--only", "--", *rel],
                             capture_output=True, text=True, timeout=20)
    except (OSError, subprocess.SubprocessError) as exc:
        return f"not committed: {exc}"
    if out.returncode != 0:
        return "not committed: " + ((out.stderr or out.stdout).strip().splitlines() or ["git failed"])[0]
    return f"committed: {message}"


def cmd_add(cfg, a) -> str:
    key = valid_key(a.key)
    path = cfg.projects_dir / key / "project.toml"
    if path.exists():
        st = ml.load_project(path).get("status")
        raise SystemExit(f"{key} is already a project ({st})")
    if a.status not in ml.STATUSES:
        raise SystemExit(f"unknown status {a.status}")
    title = " ".join((a.title or key).split())[:MAX_TITLE] or key
    cmd_new(cfg, argparse.Namespace(key=key, title=title, status=a.status, jira=None, size=None))
    journal = ml.append_journal(cfg, "add", f"{key} {a.status}: {title}")
    reg = _registry(cfg)
    msg = f"{key} added as {a.status}"
    if a.commit:
        notes = cfg.projects_dir / key / "notes.md"
        msg += "; " + _commit(cfg, [path, notes, reg, journal], f"meta: add {key}")
    return msg


def cmd_close(cfg, a) -> str:
    key = valid_key(a.key)
    if a.status not in CLOSE_STATUSES:
        raise SystemExit(f"status must be one of {', '.join(CLOSE_STATUSES)}")
    path = cfg.projects_dir / key / "project.toml"
    if not path.is_file():
        raise SystemExit(f"no project {key}")
    proj = ml.load_project(path)
    old = proj.get("status")
    proj["status"] = a.status
    proj["since"] = ml.now().date()
    if a.status != "parked":
        proj["waiting_on"] = []
    ml.write_project(cfg, proj)
    reason = " ".join((a.reason or "").split())[:MAX_TITLE]
    notes = ml.prepend_note(cfg, key, f"closed as {a.status} (was {old})" + (f": {reason}" if reason else ""))
    journal = ml.append_journal(cfg, "close", f"{key} {a.status}")
    reg = _registry(cfg)
    msg = f"{key}: {old} → {a.status}"
    if a.commit:
        msg += "; " + _commit(cfg, [path, notes, reg, journal], f"meta: close {key} {a.status}")
    return msg


def cmd_set(cfg, a) -> str:
    key = ml.norm_key(a.key)
    path = cfg.projects_dir / key / "project.toml"
    proj = ml.load_project(path)
    changed = []
    for pair in a.pairs:
        field, sep, raw = pair.partition("=")
        if not sep:
            raise SystemExit(f"expected field=value, got {pair!r}")
        val = _value(field.split(".")[-1], raw)
        if field == "status" and val not in ml.STATUSES:
            raise SystemExit(f"unknown status {val}")
        if field.startswith("touches."):
            proj.setdefault("touches", {})[field.split(".", 1)[1]] = val
        elif field == "orchestrator_session":     # the older single field: the main orchestrator, first in the list
            name = str(val).strip()
            rest = [s for s in proj["orchestrator_sessions"][1:] if s != name]
            proj["orchestrator_sessions"] = ([name] if name else []) + rest
        elif field == "orchestrator_sessions":
            if not isinstance(val, list) or not all(isinstance(s, str) for s in val):
                raise SystemExit('orchestrator_sessions: a JSON list of session names, ["KEY · orch", …]')
            proj[field] = [s for i, s in enumerate(val) if s.strip() and s not in val[:i]]
        else:
            proj[field] = val
        changed.append(field)
    if "status" in changed and "since" not in changed:
        proj["since"] = ml.now().date()
    ml.write_project(cfg, proj)
    return f"{key}: set {', '.join(changed)}"


def cmd_add_orch(cfg, a) -> str:
    key = valid_key(a.key)
    path = cfg.projects_dir / key / "project.toml"
    if not path.is_file():
        raise SystemExit(f"no project {key}")
    if not ml.ORCH_LABEL_RE.fullmatch(a.label):
        raise SystemExit("label: a short word or number, ^[a-z0-9-]{1,20}$ (api, frontend, 2)")
    proj = ml.load_project(path)
    names = proj["orchestrator_sessions"] or [ml.orch_session_name(key)]
    name = ml.orch_session_name(key, a.label)
    if name in names:
        return f"{key}: {name} already recorded"
    proj["orchestrator_sessions"] = names + [name]
    ml.write_project(cfg, proj)
    return f"{key}: orchestrators {', '.join(proj['orchestrator_sessions'])}"


def cmd_note(cfg, a) -> str:
    return f"noted in {ml.prepend_note(cfg, ml.norm_key(a.key), a.text)}"


def cmd_journal(cfg, a) -> str:
    return f"journaled in {ml.append_journal(cfg, a.kind, a.text)}"


def cmd_ack(cfg, a) -> str:
    cursor = ml.read_cursor(cfg)
    for pair in a.pairs:
        key, _, n = pair.partition("=")
        cursor[ml.norm_key(key)] = int(n)
    ml.write_cursor(cfg, cursor)
    return f"inbox cursor: {', '.join(a.pairs)}"


PROMPT_KINDS = ("planning", "orchestrator", "resume")
PERMISSION_MODES = ("default", "acceptEdits", "auto", "plan")
NAME_RE = re.compile(r"^[A-Za-z0-9 ·_.\-]{1,60}$")
WORKTREE_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,40}$")
MAX_PROMPT = 120 * 1024


def _atomic_new(path: Path, data: bytes) -> None:
    """Write a file that must not exist yet (a launch file is never rewritten), atomically."""
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_bytes(data)
    try:
        os.link(tmp, path)          # fails if path exists
    finally:
        tmp.unlink()


def launch_line(launch: dict) -> str:
    cmd = ["claude", "-n", launch["name"]]
    if launch["worktree"]:
        cmd += ["-w", launch["worktree"]]
    if launch["permissionMode"] != "default":
        cmd += ["--permission-mode", launch["permissionMode"]]
    prompt = '"$(cat ' + shlex.quote(launch["promptPath"]) + ')"'
    return f"cd {shlex.quote(launch['cwd'])} && {' '.join(shlex.quote(c) for c in cmd)} {prompt}"


MAX_NOTE = 200
AFTER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$")


def _launch_fields(cfg, key: str, cwd: str, name: str, worktree, permission_mode: str) -> dict:
    """Validate the fields Anubis checks; refuse rather than write a launch file it would reject."""
    cwd_p = Path(cwd).resolve()
    if not cwd_p.is_dir() or cfg.under_roots(cwd_p) is None:
        roots = ", ".join(str(r) for r in cfg.workspace_roots) or "none configured"
        raise SystemExit(f"cwd must be an existing folder under a workspace root ({roots})")
    if not NAME_RE.fullmatch(name):
        raise SystemExit("name: letters, digits, space, ·, _, -, . only, at most 60 characters")
    if worktree is not None and not WORKTREE_RE.fullmatch(worktree):
        raise SystemExit("worktree must match ^[a-z0-9][a-z0-9._-]{0,40}$")
    if permission_mode not in PERMISSION_MODES:
        raise SystemExit(f"permission mode must be one of {', '.join(PERMISSION_MODES)}")
    return {"version": 1, "key": key, "cwd": str(cwd_p), "name": name, "promptPath": None,
            "worktree": worktree, "permissionMode": permission_mode, "createdAt": None}


def _write_launch(launch: dict, prompt: Path) -> Path:
    launch_path = prompt.with_name(prompt.name + ".launch.json")
    launch["promptPath"] = str(prompt.resolve())
    launch["createdAt"] = ml.now().isoformat(timespec="seconds")
    _atomic_new(launch_path, (json.dumps(launch, ensure_ascii=False, indent=1) + "\n").encode("utf-8"))
    return launch_path


def cmd_write_prompt(cfg, a) -> str:
    key = ml.norm_key(a.key)
    if a.kind not in PROMPT_KINDS:
        raise SystemExit(f"kind must be one of {', '.join(PROMPT_KINDS)}")
    if not (cfg.projects_dir / key / "project.toml").is_file():
        raise SystemExit(f"no project {key}")
    launch = _launch_fields(cfg, key, a.cwd, a.name, a.worktree, a.permission_mode)
    text = sys.stdin.read()
    data = text.encode("utf-8")
    if not text.strip() or len(data) >= MAX_PROMPT:
        raise SystemExit("the prompt must be non-empty and under 120 KiB")

    folder = cfg.projects_dir / key / "prompts"
    folder.mkdir(parents=True, exist_ok=True)
    stem, n = f"{ml.now():%Y-%m-%d}-{a.kind}", 1
    while True:
        prompt = folder / (stem + ("" if n == 1 else f"-{n}") + ".md")
        if not prompt.exists() and not prompt.with_name(prompt.name + ".launch.json").exists():
            break
        n += 1
    _atomic_new(prompt, data)
    launch_path = _write_launch(launch, prompt)
    return json.dumps({"prompt": str(prompt), "launch_file": str(launch_path), "launch_line": launch_line(launch)},
                      ensure_ascii=False)


def cmd_write_launch(cfg, a) -> str:
    """Run by a project orchestrator (not META): the launch file goes beside its own worker prompt, in its repo."""
    key = ml.norm_key(a.key)
    if not (cfg.projects_dir / key / "project.toml").is_file():
        raise SystemExit(f"no project {key} in this META instance")
    if not a.name.startswith(f"{key} · "):
        raise SystemExit(f'name must start with "{key} · " (README §Session naming)')
    launch = _launch_fields(cfg, key, a.cwd, a.name, a.worktree, a.permission_mode)
    prompt = Path(a.prompt)
    if not prompt.is_absolute():
        raise SystemExit("--prompt must be an absolute path")
    if prompt.is_symlink() or not prompt.is_file():
        raise SystemExit(f"no prompt file {prompt} (an existing regular file)")
    size = prompt.stat().st_size
    if size == 0 or size >= MAX_PROMPT:
        raise SystemExit("the prompt must be non-empty and under 120 KiB")
    if a.note is not None:
        if not a.note.strip() or len(a.note) > MAX_NOTE or "\n" in a.note:
            raise SystemExit(f"note: one line, 1 to {MAX_NOTE} characters")
        launch["note"] = a.note
    if a.orchestrator is not None:
        base = ml.orch_session_name(key)
        label = a.orchestrator[len(base) + 1:] if a.orchestrator.startswith(base + " ") else None
        if a.orchestrator != base and not (label and ml.ORCH_LABEL_RE.fullmatch(label)):
            raise SystemExit(f'orchestrator: "{key} · orch" or "{key} · orch <label>" (the session that writes this file)')
        launch["orchestrator"] = a.orchestrator
    if a.after is not None:
        if not AFTER_RE.fullmatch(a.after):
            raise SystemExit("after: a job id, ^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$")
        launch["after"] = a.after
    try:
        launch_path = _write_launch(launch, prompt)
    except FileExistsError:
        raise SystemExit(f"{prompt}.launch.json exists; a launch file is never rewritten")
    return json.dumps({"launch_file": str(launch_path), "launch_line": launch_line(launch)}, ensure_ascii=False)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="META's write helper")
    ap.add_argument("--config")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("new"); p.add_argument("key"); p.add_argument("--title", required=True)
    p.add_argument("--status", default="candidate"); p.add_argument("--jira", nargs="*"); p.add_argument("--size")
    p.set_defaults(fn=cmd_new)
    p = sub.add_parser("add"); p.add_argument("key"); p.add_argument("--title"); p.add_argument("--status", default="candidate")
    p.add_argument("--commit", action="store_true"); p.set_defaults(fn=cmd_add)
    p = sub.add_parser("close"); p.add_argument("key"); p.add_argument("status"); p.add_argument("--reason")
    p.add_argument("--commit", action="store_true"); p.set_defaults(fn=cmd_close)
    p = sub.add_parser("set"); p.add_argument("key"); p.add_argument("pairs", nargs="+"); p.set_defaults(fn=cmd_set)
    p = sub.add_parser("add-orch"); p.add_argument("key"); p.add_argument("label"); p.set_defaults(fn=cmd_add_orch)
    p = sub.add_parser("note"); p.add_argument("key"); p.add_argument("text"); p.set_defaults(fn=cmd_note)
    p = sub.add_parser("journal"); p.add_argument("kind"); p.add_argument("text"); p.set_defaults(fn=cmd_journal)
    p = sub.add_parser("ack-inbox"); p.add_argument("pairs", nargs="+"); p.set_defaults(fn=cmd_ack)
    p = sub.add_parser("write-prompt"); p.add_argument("key"); p.add_argument("kind")
    p.add_argument("--cwd", required=True); p.add_argument("--name", required=True); p.add_argument("--worktree")
    p.add_argument("--permission-mode", default="default"); p.set_defaults(fn=cmd_write_prompt)
    p = sub.add_parser("write-launch"); p.add_argument("--key", required=True); p.add_argument("--prompt", required=True)
    p.add_argument("--cwd", required=True); p.add_argument("--name", required=True); p.add_argument("--worktree")
    p.add_argument("--permission-mode", default="default"); p.add_argument("--note"); p.add_argument("--after")
    p.add_argument("--orchestrator"); p.set_defaults(fn=cmd_write_launch)
    args = ap.parse_args(argv)
    cfg = ml.Config.load(args.config)
    print(args.fn(cfg, args))
    return 0


if __name__ == "__main__":
    sys.exit(main())
