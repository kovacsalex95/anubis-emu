#!/usr/bin/env python3
"""A fixture provider (provider protocol 1) for Anubis's tests.

Its behaviour comes from the file `mode` beside the manifest (not a command file, so changing it does not pause the
provider): `ok` (default), `sleep` (never answers), `big` (3 MB on stdout), `badline` (asks to type a line outside its
patterns), `fail` (stderr and exit 1). Every action is appended to `actions.log`.
"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def mode():
    try:
        with open(os.path.join(HERE, "mode"), encoding="utf-8") as f:
            return f.read().strip() or "ok"
    except OSError:
        return "ok"


def common(m):
    if m == "sleep":
        time.sleep(60)
    if m == "big":
        sys.stdout.write("x" * (3 * 1024 * 1024))
        sys.exit(0)
    if m == "fail":
        sys.stderr.write("\nfixture failed on purpose\nsecond line\n")
        sys.exit(1)


def snapshot():
    print(json.dumps({
        "protocol": 1,
        "generatedAt": "2026-12-03T10:00:00+01:00",
        "statuses": ["candidate", "planning", "ready", "running", "waiting", "parked", "done", "archived"],
        "projects": [
            {"key": "FIX-1", "title": "Ready thing", "status": "ready", "priority": 1, "canStart": "ok"},
            {"key": "NOJIRA-fixture-run", "title": "Running thing", "status": "running", "priority": 2,
             "orchestratorSession": "NOJIRA-fixture-run · orch"},
            {"key": "FIX-2", "title": "Two orchestrators", "status": "running", "priority": 3,
             "orchestratorSessions": ["FIX-2 · orch", "FIX-2 · orch api"]},
            {"key": "bad key", "title": "dropped", "status": "ready"},
        ],
        "errors": [],
    }))


def action():
    req = json.loads(sys.stdin.read() or "{}")
    with open(os.path.join(HERE, "actions.log"), "a", encoding="utf-8") as f:
        f.write(json.dumps(req) + "\n")
    m = mode()
    if m == "badline":
        print(json.dumps({"kind": "type", "line": "rm -rf ~"}))
        return
    a, key = req.get("action"), req.get("key", "")
    if a in ("start", "continue"):
        label = (req.get("args") or {}).get("label")
        print(json.dumps({"kind": "type", "line": f"/start {key} {label}" if label else f"/start {key}"}))
    elif a in ("done", "park"):
        print(json.dumps({"kind": "done", "message": f"{key}: {a}", "refresh": True}))
    elif a == "next":
        print(json.dumps({"kind": "list", "items": [{"key": "FIX-1", "title": "Ready thing", "reason": "rank 1", "action": "start"}]}))
    else:
        print(json.dumps({"kind": "error", "message": f"cannot {a}"}))


if __name__ == "__main__":
    common(mode())
    {"snapshot": snapshot, "action": action}[sys.argv[1]]()
