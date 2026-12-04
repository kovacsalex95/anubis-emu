#!/usr/bin/env python3
"""META as an Anubis provider: Anubis's provider protocol, version 1. Standard library only; no network, no
Claude.

    python3 scripts/provider.py snapshot     the projects, as protocol JSON on stdout
    python3 scripts/provider.py action       one action: {"action", "key"?, "args"?} as JSON on stdin; one result
                                             ({"kind": "done"|"type"|"list"|"error", …}) on stdout
    --config PATH                            another config.toml (tests; META_CONFIG works too)

Plain actions (add, done, park, archive, the lists) change files here through scripts/meta.py and commit them by
path. Actions that need Claude (start, continue, newProject's start) answer `type` with `/start <KEY>`: Anubis
types it into the planner session (the session named in anubis-provider.json). `start` with `args.label` asks for a
further orchestrator: `/start <KEY> <label>`.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collisions  # noqa: E402
import meta  # noqa: E402
import metalib as ml  # noqa: E402
import snapshot as snap_mod  # noqa: E402

PROTOCOL = 1
ACTIONS = ("start", "continue", "add", "done", "park", "archive", "next", "newProject", "import")
CLOSE_FOR = {"done": "done", "park": "parked", "archive": "archived"}
NAME_RE = re.compile(r"^[\w ·.\-]{1,60}$")
AGENTS_TIMEOUT = 8            # the snapshot has 20 s in all (Anubis's limit)
MAX_LIST = 50
IMPORT_DAYS = 30
CONTINUE = ("planning", "running", "waiting")
CAN_START = ("candidate", "ready")
BUILTIN_STATUS = {"active": "running", "parked": "parked", "done": "done", "archived": "archived"}


# ---------------------------------------------------------------- snapshot

def _text(v) -> str | None:
    if v is None:
        return None
    s = str(v).strip()
    return s or None


def project_out(cfg: ml.Config, key: str, p: dict, verdict: dict | None) -> dict:
    t = p.get("touches") or {}
    repos = []
    for r in t.get("repos") or []:
        path = cfg.repo_path(str(r))
        if path.is_absolute() and path.is_dir():
            repos.append(str(path.resolve()))
    docs = _text(p.get("docs"))
    orchs = [s for s in ml.orchestrator_sessions(p) if NAME_RE.fullmatch(s)]
    out = {
        "key": key,
        "title": _text(p.get("title")) or "",
        "status": p.get("status") or "candidate",
        "since": _text(p.get("since")),
        "priority": int(p.get("priority") or 0),
        "nextStep": _text(p.get("next_step")),
        "waitingOn": [str(w) for w in p.get("waiting_on") or []],
        "needsYou": _text(p.get("needs_you")),
        "assignee": _text(p.get("assignee")),
        "docs": docs if docs and docs.startswith("/") else None,
        # the list (protocol 1, additive), and the first one as the older single field
        "orchestratorSessions": orchs,
        "orchestratorSession": orchs[0] if orchs else None,
        "repos": list(dict.fromkeys(repos)),
    }
    if isinstance(p.get("reassigned"), bool):
        out["reassigned"] = p["reassigned"]
    if verdict and verdict.get("verdict") in ("ok", "warn", "block"):
        out["canStart"] = verdict["verdict"]
        out["canStartReasons"] = [r.get("detail", "") for r in verdict.get("reasons") or []]
    return out


def build_snapshot(cfg: ml.Config) -> dict:
    snap = snap_mod.build(cfg, git=False, agents_timeout=AGENTS_TIMEOUT)
    projects, errors = [], [f"{e.get('source')}: {e.get('error')}" for e in snap.get("errors") or []]
    for key, p in snap["projects"].items():
        if not meta.KEY_RE.fullmatch(key):
            errors.append(f"projects/{key}: not a project key, left out")
            continue
        projects.append(project_out(cfg, key, p, snap["collisions"].get(key)))
    return {"protocol": PROTOCOL, "generatedAt": snap["generated_at"], "projects": projects,
            "statuses": list(ml.STATUSES), "errors": errors}


# ---------------------------------------------------------------- actions

class Refused(Exception):
    pass


def _meta(fn, **kw) -> str:
    """Run a meta.py command in-process; its SystemExit (a refusal) becomes Refused."""
    try:
        return fn(_CFG, argparse.Namespace(**kw))
    except SystemExit as exc:
        raise Refused(str(exc.code if exc.code is not None else "refused"))


def _key(req: dict) -> str:
    raw = req.get("key")
    if not isinstance(raw, str) or not raw:
        raise Refused(f"{req.get('action')} needs a key")
    return checked_key(raw)


def checked_key(raw: str) -> str:
    key = ml.norm_key(raw)
    if not meta.KEY_RE.fullmatch(key):
        raise Refused(f"not a project key: {raw!r}")
    return key


def start_line(key: str, label: str | None) -> str:
    """`/start KEY`, or `/start KEY LABEL` for a further orchestrator (`KEY · orch LABEL`)."""
    if label is None:
        return f"/start {key}"
    if not ml.ORCH_LABEL_RE.fullmatch(label):
        raise Refused("label: a short word or number, ^[a-z0-9-]{1,20}$ (api, frontend, 2)")
    return f"/start {key} {label}"


def _arg(req: dict, name: str) -> str | None:
    v = (req.get("args") or {}).get(name)
    return v.strip() if isinstance(v, str) and v.strip() else None


def unmerged_branches(cfg: ml.Config, proj: dict) -> list[str]:
    """The project's tracked branches that exist and are not merged, or hold unpushed commits."""
    out = []
    for spec in (proj.get("touches") or {}).get("branches") or []:
        info = snap_mod.branch_info(cfg, spec)
        if info.get("error") or not info.get("exists") or info.get("is_default"):
            continue
        if not info.get("merged_into"):
            out.append(f"{spec} (not merged)")
        elif info.get("unpushed"):
            out.append(f"{spec} ({info['unpushed']} unpushed)")
    return out


def act_close(cfg: ml.Config, req: dict) -> dict:
    key = _key(req)
    path = cfg.projects_dir / key / "project.toml"
    if not path.is_file():
        raise Refused(f"no project {key}")
    status = CLOSE_FOR[req["action"]]
    if status == "done":
        open_ = unmerged_branches(cfg, ml.load_project(path))
        if open_:
            raise Refused(f"{key} has branches not merged: {'; '.join(open_)}. Decide in the planner: /close {key} done")
    msg = _meta(meta.cmd_close, key=key, status=status, reason=_arg(req, "reason") or "from Anubis", commit=True)
    return {"kind": "done", "message": msg, "refresh": True}


def act_add(cfg: ml.Config, req: dict) -> dict:
    key = _key(req)
    status = _arg(req, "status") or "candidate"
    msg = _meta(meta.cmd_add, key=key, title=_arg(req, "title"), status=status, commit=True)
    return {"kind": "done", "message": msg, "refresh": True}


def slugify(text: str) -> str:
    return re.sub(r"-{2,}", "-", re.sub(r"[^a-z0-9]+", "-", text.lower())).strip("-")[:60].strip("-")


def act_new_project(cfg: ml.Config, req: dict) -> dict:
    title = _arg(req, "title")
    raw = _arg(req, "key")
    if raw:
        key = checked_key(raw)
    else:
        slug = slugify(_arg(req, "slug") or title or "")
        if not slug:
            raise Refused("a new project needs a key, a slug or a title")
        key = "NOJIRA-" + slug
    if not (cfg.projects_dir / key / "project.toml").is_file():
        _meta(meta.cmd_add, key=key, title=title, status="candidate", commit=True)
    return {"kind": "type", "line": f"/start {key}"}


def _prio(p: dict) -> tuple:
    pr = int(p.get("priority") or 0)
    return (pr if pr > 0 else 10_000, p.get("key", ""))


def next_items(cfg: ml.Config) -> list[dict]:
    """META's ranking without Claude: needs you, then continue, then can start (each by priority, unranked last)."""
    snap = snap_mod.build(cfg, git=False, agents_timeout=AGENTS_TIMEOUT)
    projects = snap["projects"]
    items: list[dict] = []
    seen: set[str] = set()

    def add(key, reason, action):
        if key in seen or not meta.KEY_RE.fullmatch(key):
            return
        seen.add(key)
        items.append({"key": key, "title": projects[key].get("title") or "", "reason": reason, "action": action})

    # 1. needs you: a live session of the project waiting on the user, then a project's own reason
    waiting = sorted((s for s in snap["sessions"] if s.get("needs_you") and s.get("project") in projects),
                     key=lambda s: (s.get("status") != "waiting", _prio(projects[s["project"]])))
    for s in waiting:
        add(s["project"], f"{s.get('name')} waits for you", "continue")
    for p in sorted((p for p in projects.values() if p.get("needs_you") and p.get("status") not in ml.CLOSED), key=_prio):
        if p.get("status") in CONTINUE or p.get("status") in CAN_START:
            add(p["key"], p["needs_you"], "continue" if p.get("status") in CONTINUE else "start")
    # 2. continue: the active projects
    for p in sorted((p for p in projects.values() if p.get("status") in CONTINUE), key=_prio):
        add(p["key"], f"{p['status']}: {p.get('next_step') or 'no next step recorded'}", "continue")
    # 3. can start: candidates and ready ones whose check says ok or warn, never a reassigned one
    for p in sorted((p for p in projects.values() if p.get("status") in CAN_START and not p.get("reassigned")), key=_prio):
        v = snap["collisions"].get(p["key"]) or {}
        if v.get("verdict") in ("ok", "warn"):
            why = "; ".join(r.get("detail", "") for r in v.get("reasons") or []) or "no collision"
            add(p["key"], f"can start ({v['verdict']}): {why}", "start")
    return items[:MAX_LIST]


# ---------------------------------------------------------------- import

HANDOFF_RE = re.compile(r"^handoff-(\d{4}-\d{2}-\d{2})-.*\.md$")


def _handoff_info(folder: Path) -> tuple[str, str, str] | None:
    """(date, title, Status line) of the newest handoff in a plan folder."""
    found = sorted(((p.stat().st_mtime, p) for p in folder.glob("handoff-*.md") if p.is_file()), reverse=True)
    if not found:
        return None
    path = found[0][1]
    m = HANDOFF_RE.match(path.name)
    title, status = "", ""
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for i, line in zip(range(20), fh):
                if i == 0 and line.startswith("#"):
                    title = re.sub(r"^#+\s*(Continuation:\s*)?", "", line).strip()
                sm = re.search(r"\*\*Status:\*\*\s*(.+?)(?:\s{2,}\*\*|$)", line)
                if sm and not status:
                    status = sm.group(1).strip()
    except OSError:
        return None
    return (m.group(1) if m else ""), title, status


def from_plans(cfg: ml.Config) -> list[dict]:
    out = []
    root = cfg.plans_root
    if not root.is_dir():
        return out
    folders = [(ml.norm_key(p.name), p) for p in root.iterdir() if p.is_dir() and p.name != "no-jira"]
    nojira = root / "no-jira"
    if nojira.is_dir():
        folders += [("NOJIRA-" + slugify(p.name), p) for p in nojira.iterdir() if p.is_dir()]
    for key, folder in sorted(folders):
        if not meta.KEY_RE.fullmatch(key):
            continue
        info = _handoff_info(folder)
        if info is None:
            continue
        date, title, status = info
        active = status.lower().startswith("active")
        out.append({"key": key, "title": title or key, "status": "running" if active else "parked",
                    "source": "plans", "reason": f"plan folder, newest handoff {date or '?'}: {status or 'no status'}"})
    return out


def _repo_dirs(cfg: ml.Config) -> list[Path]:
    out = []
    for root in cfg.workspace_roots:
        if root.is_dir():
            out += sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith("."))
    return out


def from_orchestrator_repos(cfg: ml.Config) -> list[dict]:
    out = []
    for repo in _repo_dirs(cfg):
        if repo.resolve() == cfg.root.resolve():
            continue
        if (repo / "CLAUDE.md").is_file() and any((repo / "work").glob("*/prompt.md")):
            out.append({"key": "NOJIRA-" + slugify(repo.name), "title": repo.name, "status": "running",
                        "source": "orchestrator", "repo": str(repo), "reason": f"orchestrator repo {repo}"})
    return out


def _claude_dir_name(path: Path) -> str:
    return re.sub(r"[^A-Za-z0-9]", "-", str(path))


def from_sessions(cfg: ml.Config) -> list[dict]:
    """Repos with a Claude session in the last 30 days: the events logs' cwd, else the transcript folder names
    (names and times only; a transcript is never opened)."""
    cutoff = time.time() - IMPORT_DAYS * 86400
    repos = _repo_dirs(cfg)
    used: set[Path] = set()
    for ev in ml.read_events(cfg):
        cwd = ev.get("cwd")
        if not isinstance(cwd, str) or not cwd:
            continue
        try:
            ts = dt.datetime.fromisoformat(str(ev.get("ts"))).timestamp()
        except ValueError:
            continue
        if ts < cutoff:
            continue
        for r in repos:
            if ml._under(cwd, r):
                used.add(r)
    if not used:
        tdir = Path(str(cfg.get("paths", "claude_projects", "") or Path.home() / ".claude" / "projects")).expanduser()
        if tdir.is_dir():
            names = {p.name: p.stat().st_mtime for p in tdir.iterdir() if p.is_dir()}
            for r in repos:
                enc = _claude_dir_name(r)
                if any(t >= cutoff and (n == enc or n.startswith(enc + "-")) for n, t in names.items()):
                    used.add(r)
    return [{"key": "NOJIRA-" + slugify(r.name), "title": r.name, "status": "candidate", "source": "sessions",
             "repo": str(r), "reason": f"Claude sessions in {r} in the last {IMPORT_DAYS} days"}
            for r in sorted(used) if r.resolve() != cfg.root.resolve()]


def _list_arg(req: dict, name: str) -> list:
    """An import argument Anubis sends as text (its args are scalars): a JSON list, or keys separated by
    commas or white space."""
    raw = _arg(req, name)
    if not raw:
        return []
    try:
        val = json.loads(raw)
        return val if isinstance(val, list) else []
    except ValueError:
        return [k for k in re.split(r"[\s,]+", raw) if k]


def from_args(req: dict) -> list[dict]:
    out = []
    for it in _list_arg(req, "jira"):
        key, title = (it, "") if isinstance(it, str) else (it.get("key"), it.get("title") or "")
        if isinstance(key, str) and meta.KEY_RE.fullmatch(ml.norm_key(key)):
            out.append({"key": ml.norm_key(key), "title": str(title) or ml.norm_key(key), "status": "candidate",
                        "source": "jira", "reason": "in the Jira sprint"})
    for it in _list_arg(req, "builtin"):
        if not isinstance(it, dict) or not isinstance(it.get("key"), str):
            continue
        key = ml.norm_key(it["key"])
        if meta.KEY_RE.fullmatch(key):
            out.append({"key": key, "title": str(it.get("title") or key),
                        "status": BUILTIN_STATUS.get(str(it.get("status")), "candidate"),
                        "source": "builtin", "reason": "in Anubis's project list"})
    return out


def import_items(cfg: ml.Config, req: dict) -> list[dict]:
    errors: list = []
    projects = ml.load_projects(cfg, errors)
    taken_repos = set()
    for p in projects.values():
        for r in p["touches"].get("repos") or []:
            taken_repos.add(str(cfg.repo_path(str(r)).resolve()))
        if p.get("docs"):
            taken_repos.add(str(Path(p["docs"]).resolve()))
    merged: dict[str, dict] = {}
    # the more specific source first: a later one never overrides an earlier one's status or title
    for c in from_args(req) + from_plans(cfg) + from_orchestrator_repos(cfg) + from_sessions(cfg):
        if c["key"] in projects:
            continue
        if c.get("repo") and str(Path(c["repo"]).resolve()) in taken_repos:
            continue
        if c["key"] in merged:
            merged[c["key"]]["reason"] += f"; {c['reason']}"
            continue
        if c.get("source") == "sessions" and c.get("repo") and any(
                m.get("repo") == c["repo"] for m in merged.values()):
            continue
        merged[c["key"]] = c
    return [{"key": c["key"], "title": c["title"], "reason": c["reason"], "action": "add", "status": c["status"],
             "source": c["source"]} for c in merged.values()][:MAX_LIST]


# ---------------------------------------------------------------- main

_CFG: ml.Config


def run_action(cfg: ml.Config, req: dict) -> dict:
    global _CFG
    _CFG = cfg
    if not isinstance(req, dict) or req.get("action") not in ACTIONS:
        return {"kind": "error", "message": f"unknown action {req.get('action') if isinstance(req, dict) else req!r}"}
    a = req["action"]
    try:
        if a in ("start", "continue"):
            return {"kind": "type", "line": start_line(_key(req), _arg(req, "label"))}
        if a == "add":
            return act_add(cfg, req)
        if a in CLOSE_FOR:
            return act_close(cfg, req)
        if a == "newProject":
            return act_new_project(cfg, req)
        if a == "next":
            return {"kind": "list", "items": next_items(cfg)}
        return {"kind": "list", "items": import_items(cfg, req)}
    except Refused as exc:
        return {"kind": "error", "message": str(exc)}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="META's Anubis provider (protocol 1)")
    ap.add_argument("command", choices=("snapshot", "action"))
    ap.add_argument("--config")
    args = ap.parse_args(argv)
    try:
        cfg = ml.Config.load(args.config)
    except Exception as exc:
        print(f"config: {type(exc).__name__}: {exc}", file=sys.stderr)
        return 1
    if args.command == "snapshot":
        out = build_snapshot(cfg)
    else:
        try:
            req = json.loads(sys.stdin.read() or "{}")
        except ValueError as exc:
            req = None
            out = {"kind": "error", "message": f"the input is not JSON: {exc}"}
        if req is not None:
            out = run_action(cfg, req)
    print(json.dumps(out, ensure_ascii=False, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
