#!/usr/bin/env python3
"""Everything /report needs for a period, in one call, grouped by project.

    python3 scripts/report_data.py [--since auto|YYYY-MM-DD] [--until YYYY-MM-DD] [--md] [--config PATH]

since=auto: the `until` of the newest reports/*-report.md, else config [report] default_since (an ISO date), else
until minus report_every_days. Sources: journal lines, inbox lines, git commits by the user's email (every git
checkout directly under a workspace root; merges excluded), handoffs written in the period. Jira is not here: the skill asks the
Atlassian MCP. Read-only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import metalib as ml  # noqa: E402

GIT_TIMEOUT = 20
# A ticket key in a commit subject, a branch or a journal line. config [report] key_pattern overrides it (one
# capturing group or none; matched case-insensitively when it says so with (?i)).
DEFAULT_KEY_PATTERN = r"\b([A-Z][A-Z0-9]{1,9}-\d+|NOJIRA-[a-z0-9][a-z0-9-]*)\b"


def key_re(cfg: ml.Config) -> re.Pattern:
    return re.compile(str(cfg.get("report", "key_pattern", "") or DEFAULT_KEY_PATTERN))


def find_keys(cfg: ml.Config, text: str) -> list[str]:
    return [ml.norm_key(m.group(1) if m.groups() else m.group(0)) for m in key_re(cfg).finditer(text)]


def resolve_since(cfg: ml.Config, since: str, until: dt.date) -> tuple[dt.date, str]:
    if since and since != "auto":
        return dt.date.fromisoformat(since), "argument"
    reports = sorted((cfg.root / "reports").glob("*-report.md"))
    for path in reversed(reports):
        m = re.search(r"^until:\s*(\d{4}-\d{2}-\d{2})", path.read_text(encoding="utf-8"), re.MULTILINE)
        if m:
            return dt.date.fromisoformat(m.group(1)), f"last report {path.name}"
    default = cfg.get("report", "default_since", "last-report")
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", str(default)):
        return dt.date.fromisoformat(default), "config default_since"
    return until - dt.timedelta(days=int(cfg.get("report", "report_every_days", 14))), "report_every_days"


def in_period(date: str, since: dt.date, until: dt.date) -> bool:
    try:
        d = dt.date.fromisoformat(date[:10])
    except ValueError:
        return False
    return since <= d <= until


def journal_lines(cfg: ml.Config, since, until) -> list[dict]:
    out = []
    for path in sorted(cfg.journal_dir.glob("*.md")):
        if not in_period(path.stem, since, until):
            continue
        for line in path.read_text(encoding="utf-8").splitlines():
            m = re.match(r"^-\s*(\d{1,2}:\d{2})\s*·\s*(\w+)\s*·\s*(.*)$", line)
            if m:
                out.append({"date": path.stem, "time": m.group(1), "kind": m.group(2), "text": m.group(3),
                            "keys": sorted(set(find_keys(cfg, m.group(3))))})
    return out


def git_email(cfg: ml.Config) -> str | None:
    if cfg.get("me", "git_email"):          # tests; the real config reads git's own setting
        return cfg.get("me", "git_email")
    try:
        out = subprocess.run(["git", "config", "--global", "user.email"], capture_output=True, text=True, timeout=5)
        return out.stdout.strip() or None
    except (OSError, subprocess.TimeoutExpired):
        return None


def git_repos(cfg: ml.Config, projects: dict) -> list[str]:
    names = {r for p in projects.values() for r in p["touches"]["repos"]}
    for root in cfg.workspace_roots:
        if root.is_dir():
            # a .git *file* is a linked worktree: its commits come with its main checkout (--all), so skip it
            names |= {p.name for p in root.iterdir() if (p / ".git").is_dir()}
    return sorted(names)


def commits(cfg: ml.Config, repo: str, email: str, since, until, errors: list) -> list[dict]:
    path = cfg.repo_path(repo)
    if not (path / ".git").exists():
        return []
    cmd = ["git", "-C", str(path), "log", "--all", "--no-merges", "--source", f"--author={email}",
           f"--since-as-filter={since.isoformat()} 00:00", f"--until={until.isoformat()} 23:59:59",
           "--date=iso-strict", "--format=%H%x09%S%x09%ad%x09%s"]
    try:
        out = subprocess.run(cmd, capture_output=True, text=True, timeout=GIT_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired) as exc:
        errors.append({"source": f"git log {repo}", "error": str(exc)})
        return []
    if out.returncode != 0:
        errors.append({"source": f"git log {repo}", "error": out.stderr.strip()[:200]})
        return []
    seen, res = set(), []
    for line in out.stdout.splitlines():
        parts = line.split("\t", 3)
        if len(parts) != 4 or parts[0] in seen:
            continue
        seen.add(parts[0])
        ref = re.sub(r"^refs/(heads|remotes/origin|remotes/[^/]+)/", "", parts[1])
        ref = re.sub(r"^worktrees/([^/]+)/HEAD$", r"(worktree \1)", ref)
        res.append({"repo": repo, "hash": parts[0][:9], "ref": ref, "date": parts[2], "subject": parts[3]})
    return res


def attribute(c: dict, projects: dict, since: dt.date | None = None, cfg: ml.Config | None = None) -> tuple[str | None, str]:
    """Which project a commit belongs to: its branch is in touches.branches; else a key in ref or subject (a key
    META does not track makes it "outside: <key>"); else the only project touching the repo that was live in the
    period (planning or running, or whose status changed in it). Returns (key, how)."""
    spec = f"{c['repo']}:{c['ref']}"
    for k, p in projects.items():
        if spec in p["touches"]["branches"]:
            return k, "branch"
    text = f"{c['ref']} {c['subject']}"
    found = find_keys(cfg, text) if cfg else [ml.norm_key(m.group(1)) for m in re.finditer(DEFAULT_KEY_PATTERN, text)]
    for f in found:
        if f in projects:
            return f, "key"
    if found:
        return None, f"outside: {found[0]}"

    def live(p):
        ps = p.get("since")
        return p.get("status") in ("planning", "running") or (
            since is not None and isinstance(ps, dt.date) and ps >= since and p.get("status") != "candidate")

    # the repo fallback holds only for a repo that one project alone touches (a shared monolith proves nothing)
    owners = [k for k, p in projects.items() if c["repo"] in p["touches"]["repos"]]
    if len(owners) == 1 and live(projects[owners[0]]):
        return owners[0], "repo"
    if len(owners) == 1:
        return None, f"repo of {owners[0]} (not live in the period)"
    return None, ("shared: " + ", ".join(owners)) if owners else "outside any project"


def handoffs(cfg: ml.Config, projects: dict, since, until) -> list[dict]:
    out = []
    if not cfg.plans_root.is_dir():
        return out
    for path in sorted(cfg.plans_root.glob("**/handoff-*.md")):
        m = re.match(r"handoff-(\d{4}-\d{2}-\d{2})-", path.name)
        if not m or not in_period(m.group(1), since, until):
            continue
        rel = path.relative_to(cfg.plans_root).parts
        key = ("NOJIRA-" + rel[1]) if rel[0] == "no-jira" and len(rel) > 2 else rel[0]
        title = ""
        try:
            title = path.read_text(encoding="utf-8", errors="replace").splitlines()[0].lstrip("# ").strip()
        except (OSError, IndexError):
            pass
        out.append({"key": ml.norm_key(key) if len(rel) > 1 else None, "date": m.group(1), "path": str(path),
                    "title": title})
    return out


def build(cfg: ml.Config, since_arg: str = "auto", until: dt.date | None = None) -> dict:
    errors: list = []
    until = until or ml.now().date()
    since, since_from = resolve_since(cfg, since_arg, until)
    projects = ml.load_projects(cfg, errors)
    email = git_email(cfg)
    by_project: dict[str, dict] = {k: {"title": p.get("title"), "status": p.get("status"),
                                       "next_step": p.get("next_step"), "waiting_on": p.get("waiting_on"),
                                       "commits": [], "journal": [], "inbox": [], "handoffs": []}
                                   for k, p in projects.items()}
    unattributed = []
    if email:
        for repo in git_repos(cfg, projects):
            for c in commits(cfg, repo, email, since, until, errors):
                key, how = attribute(c, projects, since, cfg)
                c["attributed_by"] = how
                (by_project[key]["commits"] if key else unattributed).append(c)
    else:
        errors.append({"source": "git config user.email", "error": "not set"})
    for j in journal_lines(cfg, since, until):
        for k in j["keys"]:
            if k in by_project:
                by_project[k]["journal"].append(j)
    for k in by_project:
        for ln in ml.inbox_lines(cfg, k):
            rec = ml.parse_inbox_line(ln)
            if rec.get("date") and in_period(rec["date"], since, until):
                by_project[k]["inbox"].append(rec)
    loose_handoffs = []
    for h in handoffs(cfg, projects, since, until):
        (by_project[h["key"]]["handoffs"] if h["key"] in by_project else loose_handoffs).append(h)
    return {"since": since.isoformat(), "until": until.isoformat(), "since_from": since_from,
            "git_email_set": bool(email), "projects": by_project, "unattributed_commits": unattributed,
            "unattributed_handoffs": loose_handoffs,
            "journal_all": journal_lines(cfg, since, until), "errors": errors}


def to_md(d: dict) -> str:
    out = [f"# Report data {d['since']} → {d['until']} (since from {d['since_from']})", ""]
    for k, p in d["projects"].items():
        if not (p["commits"] or p["journal"] or p["inbox"] or p["handoffs"]):
            continue
        out.append(f"## {k} — {p['title']} [{p['status']}]")
        for c in p["commits"]:
            out.append(f"- {c['date'][:10]} {c['repo']}@{c['ref']} {c['hash']} {c['subject']} ({c['attributed_by']})")
        for j in p["journal"]:
            out.append(f"- journal {j['date']} {j['kind']}: {j['text']}")
        for i in p["inbox"]:
            out.append(f"- inbox {i['date']} {i['status']}: {i['text']}")
        for h in p["handoffs"]:
            out.append(f"- handoff {h['date']}: {h['title']}")
        out.append("")
    if d["unattributed_commits"]:
        out.append("## Commits outside any one project")
        for c in d["unattributed_commits"]:
            out.append(f"- {c['date'][:10]} {c['repo']}@{c['ref']} {c['hash']} {c['subject']} ({c['attributed_by']})")
        out.append("")
    if d["unattributed_handoffs"]:
        out.append("## Handoffs outside any project")
        for h in d["unattributed_handoffs"]:
            out.append(f"- {h['date']} {h['path']}")
        out.append("")
    if d["errors"]:
        out.append("## Errors")
        out += [f"- {e['source']}: {e['error']}" for e in d["errors"]]
    return "\n".join(out).rstrip() + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--since", default="auto")
    ap.add_argument("--until")
    ap.add_argument("--md", action="store_true")
    ap.add_argument("--config")
    a = ap.parse_args(argv)
    cfg = ml.Config.load(a.config)
    d = build(cfg, a.since, dt.date.fromisoformat(a.until) if a.until else None)
    sys.stdout.write(to_md(d) if a.md else json.dumps(d, ensure_ascii=False, indent=1) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
