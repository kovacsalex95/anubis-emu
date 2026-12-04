#!/usr/bin/env python3
"""One picture of everything a META skill needs.

    python3 scripts/snapshot.py            JSON (the default, for skills and Anubis)
    python3 scripts/snapshot.py --md       a readable dump for the user
    --config PATH                          another config.toml (tests)
    --no-git                               skip the repo and branch checks (fast)

Sources: projects/*/project.toml (+ new inbox lines, the last notes), `claude agents --json` (live sessions,
mapped to projects), the hook's events-*.jsonl (Anubis's events_dir and state/; the last event per session,
"needs you"), git (read-only, 5 s each),
the newest handoff per project, the collision verdict for each candidate and ready project, priorities.md, the
cached Jira result in state/jira-cache.json, and who each project's Jira task is assigned to
(state/jira-assignees.json, written by /day's Jira step). A failing source becomes an entry in "errors", never a
crash.

It reads only: it never moves the inbox cursor (scripts/meta.py ack-inbox does).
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
import collisions  # noqa: E402
import metalib as ml  # noqa: E402

GIT_TIMEOUT = 5
HANDOFF_RE = re.compile(r"^handoff-(\d{4}-\d{2}-\d{2})-.*\.md$")


# ---------------------------------------------------------------- git (read-only)

def _git(repo: Path, *args: str) -> str | None:
    try:
        out = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=GIT_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return out.stdout.strip() if out.returncode == 0 else None


def repo_info(cfg: ml.Config, repo: str) -> dict:
    path = cfg.repo_path(repo)
    if not (path / ".git").exists():
        return {"repo": repo, "path": str(path), "error": "not a git checkout"}
    branch = _git(path, "rev-parse", "--abbrev-ref", "HEAD")
    status = _git(path, "status", "--porcelain")
    ahead = _git(path, "rev-list", "--count", "@{upstream}..HEAD")
    return {"repo": repo, "path": str(path), "branch": branch,
            "dirty": None if status is None else len([ln for ln in status.splitlines() if ln.strip()]),
            "unpushed": int(ahead) if ahead and ahead.isdigit() else None}


def default_branch(path: Path) -> str | None:
    head = _git(path, "symbolic-ref", "--short", "refs/remotes/origin/HEAD")
    if head:
        return head
    for b in ("origin/main", "origin/master", "main", "master"):
        if _git(path, "rev-parse", "--verify", "--quiet", b) is not None:
            return b
    return None


def branch_info(cfg: ml.Config, spec: str) -> dict:
    """spec = 'repo:branch'. exists, unpushed (vs its origin copy), merged into the default branch."""
    repo, _, branch = spec.partition(":")
    path = cfg.repo_path(repo)
    info = {"spec": spec, "repo": repo, "branch": branch}
    if not branch or not (path / ".git").exists():
        info["error"] = "no such repo or no branch in the spec"
        return info
    local = _git(path, "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}")
    remote = _git(path, "rev-parse", "--verify", "--quiet", f"refs/remotes/origin/{branch}")
    info["exists"] = bool(local or remote)
    info["pushed"] = bool(remote)
    if local and remote:
        ahead = _git(path, "rev-list", "--count", f"origin/{branch}..{branch}")
        info["unpushed"] = int(ahead) if ahead and ahead.isdigit() else None
    elif local:
        info["unpushed"] = None   # never pushed
    base = default_branch(path)
    info["is_default"] = bool(base) and base.split("/", 1)[-1] == branch
    tip = local or remote
    if base and tip:
        try:
            r = subprocess.run(["git", "-C", str(path), "merge-base", "--is-ancestor", tip, base],
                               capture_output=True, timeout=GIT_TIMEOUT)
            info["merged_into"] = base if r.returncode == 0 else None
        except (OSError, subprocess.TimeoutExpired):
            info["merged_into"] = None
    return info


# ---------------------------------------------------------------- handoffs, priorities, jira

def newest_handoff(cfg: ml.Config, key: str) -> dict | None:
    folder = ml.plans_dir_for(cfg, key)
    if not folder.is_dir():
        return None
    found = []
    for p in folder.glob("handoff-*.md"):
        m = HANDOFF_RE.match(p.name)
        found.append((m.group(1) if m else "", p.stat().st_mtime, p))
    if not found:
        return None
    date, _, path = max(found)
    status = None
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            for _, line in zip(range(15), fh):
                m = re.search(r"\*\*Status:\*\*\s*(.+?)(?:\s{2,}\*\*|$)", line)
                if m:
                    status = m.group(1).strip()
                    break
    except OSError:
        pass
    consumed = bool(status and "consumed" in status)
    return {"path": str(path), "date": date or None, "status": status, "consumed": consumed,
            "count": len(found)}


PRIO_RE = re.compile(r"^\s*(\d+)\.\s+([A-Za-z]+-[\w-]+)\s*(?:[—–-]\s*(.*))?$")


def read_priorities(cfg: ml.Config) -> dict | None:
    path = cfg.projects_dir / "priorities.md"
    if not path.is_file():
        return None
    text = path.read_text(encoding="utf-8")
    m = re.search(r"^#\s*Priorities\b\D*(\d{4}-\d{2}-\d{2})", text, re.M)
    items = []
    for line in text.splitlines():
        pm = PRIO_RE.match(line)
        if pm:
            items.append({"rank": int(pm.group(1)), "key": ml.norm_key(pm.group(2)), "note": (pm.group(3) or "").strip()})
    return {"date": m.group(1) if m else None, "items": items}


def read_jira_cache(cfg: ml.Config) -> dict | None:
    path = cfg.state_dir / "jira-cache.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    try:
        fetched = dt.datetime.fromisoformat(data.get("fetched_at"))
        data["age_hours"] = round((ml.now() - fetched).total_seconds() / 3600, 1)
    except (TypeError, ValueError):
        data["age_hours"] = None
    return data


ASSIGNEES_MAX_AGE_DAYS = 7


def read_jira_assignees(cfg: ml.Config, errors: list | None = None) -> dict | None:
    """state/jira-assignees.json, as /day writes it, with `age_hours`; None when missing or unreadable."""
    path = cfg.state_dir / "jira-assignees.json"
    if not path.is_file():
        return None
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict) or not isinstance(data.get("issues", {}), dict):
            raise ValueError("not an object with an 'issues' object")
    except (OSError, ValueError) as exc:
        if errors is not None:
            errors.append({"source": str(path), "error": str(exc)})
        return None
    try:
        checked = dt.datetime.fromisoformat(data.get("checked_at"))
        if checked.tzinfo is None:
            checked = checked.astimezone()
        data["age_hours"] = round((ml.now() - checked).total_seconds() / 3600, 1)
    except (TypeError, ValueError):
        data["age_hours"] = None
    return data


def assignee_fields(proj: dict, assignees: dict | None) -> dict:
    """`assignee` always (display name or None); `reassigned` and `jira_done` only with fresh data
    (checked within ASSIGNEES_MAX_AGE_DAYS) for the project's first jira key."""
    out: dict = {"assignee": None}
    keys = proj.get("jira") or []
    if not keys or not assignees:
        return out
    age = assignees.get("age_hours")
    if age is None or age > ASSIGNEES_MAX_AGE_DAYS * 24:
        return out
    issue = (assignees.get("issues") or {}).get(ml.norm_key(str(keys[0])))
    if not isinstance(issue, dict):
        return out
    out["assignee"] = issue.get("assignee") or None
    me, acc = assignees.get("me"), issue.get("account_id")
    if me:
        out["reassigned"] = bool(acc) and acc != me
    out["jira_done"] = issue.get("category") == "done" and proj.get("status") not in ml.CLOSED
    return out


HELD = ("planning", "ready", "running", "waiting")   # statuses a reassigned / Jira-done project goes "needs you" in


# ---------------------------------------------------------------- the snapshot

def build(cfg: ml.Config, git: bool = True, agents_timeout: int = 15) -> dict:
    errors: list = []
    projects = ml.load_projects(cfg, errors)
    cursor = ml.read_cursor(cfg)
    assignees = read_jira_assignees(cfg, errors)

    proj_out = {}
    for key, p in projects.items():
        new, total = ml.new_inbox(cfg, key, cursor)
        orchs = ml.orchestrator_sessions(p)
        # the list, and the first one as the older single field (an older Anubis reads only that)
        proj_out[key] = {**p, "orchestrator_sessions": orchs, "orchestrator_session": orchs[0] if orchs else "",
                         "inbox_new": new, "inbox_total": total, "notes_tail": ml.notes_tail(cfg, key),
                         "handoff": None, **assignee_fields(p, assignees)}
        try:
            proj_out[key]["handoff"] = newest_handoff(cfg, key)
        except OSError as exc:
            errors.append({"source": f"handoffs {key}", "error": str(exc)})
    # an inbox file for a key META does not know yet
    if cfg.inbox_dir.is_dir():
        for path in sorted(cfg.inbox_dir.glob("*.md")):
            if path.stem not in projects:
                errors.append({"source": str(path), "error": "inbox for an unknown project"})

    raw_sessions = collisions.live_sessions(cfg, errors, timeout=agents_timeout)
    last = ml.last_event_by_session(ml.read_events(cfg))
    sessions = []
    for s in raw_sessions:
        mapping = ml.map_session(cfg, s, projects)
        ev = last.get(s.get("sessionId"))
        sessions.append({
            "name": s.get("name"), "session_id": s.get("sessionId"), "cwd": s.get("cwd"), "pid": s.get("pid"),
            "kind": s.get("kind"), "status": s.get("status"),
            "started_at": _ms_to_iso(s.get("startedAt")),
            "project": mapping["project"], "mapped_by": mapping["by"], "project_candidates": mapping["candidates"],
            "last_event": ev, "needs_you": ml.needs_you(ev, s.get("status")),
        })

    repos, branches = [], []
    if git:
        active = [p for p in projects.values() if p.get("status") in ml.ACTIVE]
        for repo in sorted({r for p in active for r in p["touches"]["repos"]}):
            repos.append(repo_info(cfg, repo))
        not_done = [p for p in projects.values() if p.get("status") not in ml.CLOSED]
        for spec in sorted({b for p in not_done for b in p["touches"]["branches"]}):
            branches.append(branch_info(cfg, spec))

    # hints: a wait that is the user's to chase, and projects whose branches are all merged (a /close candidate)
    today = ml.now().date()
    names = ["me", "you", "the user", *cfg.me_names]
    mine_re = re.compile(r"(?i)^\s*(" + "|".join(re.escape(n) for n in names) + r")\b")
    stale_days = int(cfg.get("capacity", "stale_wait_days", 14))
    by_spec = {b["spec"]: b for b in branches}
    for key, p in proj_out.items():
        reason = None
        if p.get("status") == "waiting":
            mine = [w for w in p.get("waiting_on") or [] if mine_re.match(w)]
            since = p.get("since")
            age = (today - since).days if isinstance(since, dt.date) else None
            if mine:
                reason = f"waits on you: {'; '.join(mine)}"
            elif age is not None and age >= stale_days:
                reason = f"waiting {age} days on {'; '.join(p.get('waiting_on') or ['?'])}: chase or close"
        # Jira says it is no longer the user's (or already done) while META still holds it
        stale = None
        if p.get("status") in HELD:
            if p.get("reassigned"):
                stale = f"assigned to {p.get('assignee') or 'someone else'} in Jira, still {p['status']} here"
            elif p.get("jira_done"):
                stale = f"done in Jira, still {p['status']} here"
        if stale:
            reason = f"{stale}; {reason}" if reason else stale
        p["needs_you"] = reason
        specs = p["touches"]["branches"]
        infos = [by_spec.get(sp) for sp in specs]
        infos = [i for i in infos if not (i and i.get("is_default"))]   # "repo:main" says nothing about merging
        p["branches_all_merged"] = bool(infos) and all(i and i.get("merged_into") for i in infos)

    verdicts = {}
    for key, p in projects.items():
        if p.get("status") in ("candidate", "ready"):
            verdicts[key] = collisions.check(cfg, key, projects, raw_sessions)

    counting = sorted(k for k, p in projects.items() if p.get("status") in ml.COUNTS_AGAINST_CAPACITY)
    return {
        "generated_at": ml.now().isoformat(timespec="seconds"),
        "root": str(cfg.root),
        "capacity": {"max_active_projects": cfg.max_active, "active": counting},
        "projects": proj_out,
        "sessions": sessions,
        "repos": repos,
        "branches": branches,
        "collisions": verdicts,
        "priorities": read_priorities(cfg),
        "jira_cache": read_jira_cache(cfg),
        "jira_assignees": None if assignees is None else
        {"checked_at": assignees.get("checked_at"), "age_hours": assignees.get("age_hours"),
         "fresh": assignees.get("age_hours") is not None and assignees["age_hours"] <= ASSIGNEES_MAX_AGE_DAYS * 24},
        "errors": errors,
    }


def _ms_to_iso(ms) -> str | None:
    try:
        return dt.datetime.fromtimestamp(ms / 1000).astimezone().isoformat(timespec="seconds")
    except (TypeError, ValueError, OverflowError, OSError):
        return None


# ---------------------------------------------------------------- markdown

STATUS_ORDER = {s: i for i, s in enumerate(("running", "planning", "waiting", "ready", "candidate", "parked", "done", "archived"))}


def to_md(snap: dict) -> str:
    out = [f"# META snapshot — {snap['generated_at']}", ""]
    cap = snap["capacity"]
    out.append(f"Capacity: {len(cap['active'])} of {cap['max_active_projects']} "
               f"({', '.join(cap['active']) or 'none'})")
    out.append("")

    needs = [s for s in snap["sessions"] if s["needs_you"]]
    unconsumed = [(k, p["handoff"]) for k, p in snap["projects"].items()
                  if p["handoff"] and not p["handoff"]["consumed"] and p.get("status") not in ("done", "parked", "archived")]
    waiting = [(k, p) for k, p in snap["projects"].items() if p.get("needs_you")]
    out.append("## Needs you")
    if not (needs or unconsumed or waiting):
        out.append("- nothing")
    for s in needs:
        ev = s["last_event"] or {}
        if s["status"] == "waiting":
            what = "waiting at a prompt (claude agents)"
        else:
            what = f"{ev.get('notification_type')} since {ev.get('ts', '?')[11:16]}"
        out.append(f"- session **{s['name']}** ({s['project'] or 'no project'}): {what}")
    for k, p in waiting:
        out.append(f"- {k}: {p['needs_you']}")
    for k, h in unconsumed:
        out.append(f"- {k}: handoff {h['date']} not consumed — `{h['path']}`")
    out.append("")

    out.append("## Projects")
    out.append("| Key | Status | Since | Prio | Session | Next step | Inbox new | Handoff |")
    out.append("|---|---|---|---|---|---|---|---|")
    live_by_project = {}
    for s in snap["sessions"]:
        if s["project"]:
            live_by_project.setdefault(s["project"], []).append(s)
    for k, p in sorted(snap["projects"].items(),
                       key=lambda kv: (STATUS_ORDER.get(kv[1].get("status"), 9), kv[1].get("priority") or 99, kv[0])):
        if p.get("status") == "archived":       # in the JSON, out of every list
            continue
        live = live_by_project.get(k, [])
        sess = ", ".join(f"{s['name']} ({s['status']}{', by cwd' if s['mapped_by'] == 'cwd' else ''})" for s in live)
        orchs = ml.orchestrator_sessions(p)
        sess = sess or (f"{', '.join(orchs)} (not live)" if orchs else "—")
        h = p["handoff"]
        hand = f"{h['date']} {'consumed' if h['consumed'] else (h['status'] or '?')}" if h else "—"
        out.append(f"| {k} | {p.get('status')} | {p.get('since', '')} | {p.get('priority') or '—'} | {sess} | "
                   f"{p.get('next_step') or '—'} | {len(p['inbox_new'])} | {hand} |")
    archived = sorted(k for k, p in snap["projects"].items() if p.get("status") == "archived")
    if archived:
        out.append("")
        out.append(f"Archived (not listed): {len(archived)}")
    out.append("")

    out.append("## Live sessions")
    for s in snap["sessions"]:
        proj = s["project"] or ("META" if s["mapped_by"] == "meta" else "unmapped")
        if s["mapped_by"] == "cwd":
            proj += " (by cwd)"
        if s["project_candidates"]:
            proj += f" (ambiguous: {', '.join(s['project_candidates'])})"
        ev = s["last_event"]
        last = f"; last event {ev.get('event')} {ev.get('ts', '')[5:16]}" if ev else ""
        flag = " **NEEDS YOU**" if s["needs_you"] else ""
        out.append(f"- **{s['name']}** · {s['status']} · {s['cwd']} · {proj}{last}{flag}")
    if not snap["sessions"]:
        out.append("- none")
    out.append("")

    if snap["repos"] or snap["branches"]:
        out.append("## Repos (active projects)")
        for r in snap["repos"]:
            if "error" in r:
                out.append(f"- {r['repo']}: {r['error']}")
            else:
                out.append(f"- {r['repo']}: on `{r['branch']}`, {r['dirty']} dirty, "
                           f"{'?' if r['unpushed'] is None else r['unpushed']} unpushed")
        for b in snap["branches"]:
            if "error" in b:
                out.append(f"- `{b['spec']}`: {b['error']}")
                continue
            bits = ["exists" if b.get("exists") else "missing"]
            if b.get("exists"):
                bits.append("pushed" if b.get("pushed") else "never pushed")
                if b.get("unpushed"):
                    bits.append(f"{b['unpushed']} unpushed")
                bits.append(f"merged into {b['merged_into']}" if b.get("merged_into") else "not merged")
            out.append(f"- `{b['spec']}`: {', '.join(bits)}")
        out.append("")

    if snap["collisions"]:
        out.append("## Can start?")
        for k, v in snap["collisions"].items():
            why = "; ".join(f"{r['severity']}: {r['detail']}" for r in v["reasons"]) or "no collision"
            out.append(f"- {k}: **{v['verdict']}** — {why}")
        out.append("")

    pr = snap["priorities"]
    out.append("## Priorities" + (f" (as of {pr['date']})" if pr and pr["date"] else ""))
    if pr and pr["items"]:
        for it in pr["items"]:
            out.append(f"{it['rank']}. {it['key']}{' — ' + it['note'] if it['note'] else ''}")
    else:
        out.append("- none recorded")
    out.append("")

    new_lines = [(k, ln) for k, p in snap["projects"].items() for ln in p["inbox_new"]]
    if new_lines:
        out.append("## New inbox lines")
        for k, ln in new_lines:
            out.append(f"- {k}: {ln['raw'].lstrip('- ')}")
        out.append("")

    merged = [k for k, p in snap["projects"].items()
              if p.get("branches_all_merged") and p.get("status") not in ml.CLOSED]
    if merged:
        out.append("## Hints")
        out.append(f"- every tracked branch merged (a `/close` candidate?): {', '.join(merged)}")
        out.append("")

    jc = snap["jira_cache"]
    out.append("## Jira cache")
    out.append(f"- fetched {jc.get('fetched_at')} ({jc.get('age_hours')} h ago), "
               f"{len(jc.get('issues', []))} issues" if jc else "- none")
    out.append("")

    ja = snap.get("jira_assignees")
    out.append("## Jira assignees")
    out.append(f"- checked {ja.get('checked_at')} ({ja.get('age_hours')} h ago"
               f"{'' if ja.get('fresh') else ', stale: ignored'})" if ja else "- never checked (/day's Jira step)")
    out.append("")

    if snap["errors"]:
        out.append("## Errors")
        for e in snap["errors"]:
            out.append(f"- {e['source']}: {e['error']}")
    return "\n".join(out).rstrip() + "\n"


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="META's one-call snapshot")
    ap.add_argument("--md", action="store_true")
    ap.add_argument("--json", action="store_true", help="the default")
    ap.add_argument("--no-git", action="store_true")
    ap.add_argument("--config")
    args = ap.parse_args(argv)
    try:
        cfg = ml.Config.load(args.config)
    except Exception as exc:
        print(json.dumps({"errors": [{"source": "config", "error": str(exc)}]}))
        return 0
    snap = build(cfg, git=not args.no_git)
    if args.md:
        sys.stdout.write(to_md(snap))
    else:
        print(json.dumps(snap, ensure_ascii=False, indent=1, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
