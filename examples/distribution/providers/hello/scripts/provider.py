#!/usr/bin/env python3
"""An example bundled provider (provider protocol 1). It ships inside the app, so it never writes its own folder."""
import json
import sys

PROJECTS = [
    {"key": "ABC-123", "title": "Example project", "status": "ready", "priority": 1, "canStart": "ok"},
    {"key": "NOJIRA-onboarding", "title": "Read the team handbook", "status": "candidate", "priority": 2},
]


def snapshot():
    print(json.dumps({
        "protocol": 1,
        "generatedAt": "2026-01-01T00:00:00+00:00",
        "statuses": ["candidate", "planning", "ready", "running", "waiting", "parked", "done", "archived"],
        "projects": PROJECTS,
        "errors": [],
    }))


def action():
    req = json.loads(sys.stdin.read() or "{}")
    if req.get("action") == "next":
        print(json.dumps({"kind": "list", "items": [
            {"key": p["key"], "title": p["title"], "reason": "example", "action": "start"} for p in PROJECTS]}))
    else:
        print(json.dumps({"kind": "error", "message": "the example provider is read only"}))


if __name__ == "__main__":
    {"snapshot": snapshot, "action": action}[sys.argv[1]]()
