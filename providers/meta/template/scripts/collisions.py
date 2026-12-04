#!/usr/bin/env python3
"""The parallelism check: can candidate C start beside the active projects A?

CLI:  python3 scripts/collisions.py ABC-124 [--json] [--worktree] [--no-sessions] [--config PATH]
Output: {"key", "verdict": "ok|warn|block|unknown", "reasons": [{"check", "severity", "detail"}], "worktree_clears"}

"unknown" means C has no project.toml or no touches yet: plan it first. It is never read as "ok".
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import metalib as ml  # noqa: E402

SEVERITY_ORDER = {"ok": 0, "warn": 1, "block": 2}


def check(cfg: ml.Config, key: str, projects: dict[str, dict], sessions: list[dict] | None = None,
          worktree: bool = False) -> dict:
    cand = projects.get(key)
    if not ml.has_touches(cand):
        why = "no project.toml" if cand is None else "no touches recorded"
        return {"key": key, "verdict": "unknown", "worktree_clears": False,
                "reasons": [{"check": "unknown", "severity": "unknown", "detail": f"{why}: plan first"}]}

    t = cand["touches"]
    active = {k: p for k, p in projects.items() if k != key and p.get("status") in ml.ACTIVE}
    reasons: list[dict] = []

    def add(check_name, severity, detail):
        reasons.append({"check": check_name, "severity": severity, "detail": detail})

    repo_blocks = 0
    for k, a in sorted(active.items()):
        at = a["touches"]
        for b in sorted(set(t["branches"]) & set(at["branches"])):
            add("branch", "block", f"{k} works on the same branch {b}")
        shared_repos = sorted(set(t["repos"]) & set(at["repos"]))
        if shared_repos and not worktree:
            repo_blocks += 1
            add("repo", "block", f"{k} uses the same checkout of {', '.join(shared_repos)}: start in a worktree (claude -w)")
        for r in sorted(set(t["resources"]) & set(at["resources"])):
            sev = "warn" if cfg.resource_kind(r) == "warn" else "block"
            add("resource", sev, f"{k} also uses {r}")
        for person in sorted(set(t["people"]) & set(at["people"])):
            add("person", "warn", f"{k} also waits on {person}: slower answers")

    counting = sorted(k for k, a in active.items() if a.get("status") in ml.COUNTS_AGAINST_CAPACITY)
    if cand.get("status") not in ml.COUNTS_AGAINST_CAPACITY and len(counting) >= cfg.max_active:
        add("capacity", "block", f"{len(counting)} of {cfg.max_active} slots taken ({', '.join(counting)})")

    for s in sessions or []:
        mapping = ml.map_session(cfg, s, projects)
        if mapping["project"] or mapping["by"] == "meta":
            continue
        for repo in t["repos"]:
            if ml.session_touches_repo(cfg, s, repo):
                add("session", "warn", f"an unknown session ({s.get('name') or s.get('sessionId')}) works in {repo}")
                break

    verdict = "ok"
    for r in reasons:
        if SEVERITY_ORDER[r["severity"]] > SEVERITY_ORDER[verdict]:
            verdict = r["severity"]
    other_blocks = sum(1 for r in reasons if r["severity"] == "block" and r["check"] != "repo")
    return {"key": key, "verdict": verdict, "reasons": reasons,
            "worktree_clears": repo_blocks > 0 and other_blocks == 0}


def live_sessions(cfg: ml.Config, errors: list | None = None, timeout: int = 15) -> list[dict]:
    try:
        out = subprocess.run(cfg.agents_cmd, capture_output=True, text=True, timeout=timeout)
        if out.returncode != 0:
            raise RuntimeError(out.stderr.strip()[:300] or f"exit {out.returncode}")
        data = json.loads(out.stdout)
        if not isinstance(data, list):
            raise ValueError("agents output is not a list")
        return data
    except Exception as exc:
        if errors is not None:
            errors.append({"source": "claude agents --json", "error": f"{type(exc).__name__}: {exc}"})
        return []


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    ap.add_argument("key")
    ap.add_argument("--json", action="store_true", help="JSON output (default is plain words)")
    ap.add_argument("--worktree", action="store_true", help="the start will use claude -w or a separate checkout")
    ap.add_argument("--no-sessions", action="store_true", help="skip the live-session check")
    ap.add_argument("--config")
    args = ap.parse_args(argv)
    cfg = ml.Config.load(args.config)
    errors: list = []
    projects = ml.load_projects(cfg, errors)
    sessions = [] if args.no_sessions else live_sessions(cfg, errors)
    res = check(cfg, ml.norm_key(args.key), projects, sessions, args.worktree)
    if errors:
        res["errors"] = errors
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=1))
    else:
        print(f"{res['key']}: {res['verdict']}")
        for r in res["reasons"]:
            print(f"  - [{r['severity']}] {r['check']}: {r['detail']}")
        if res["worktree_clears"]:
            print("  (a worktree start clears every block)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
