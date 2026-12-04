#!/usr/bin/env python3
"""META's own hook handler, **only for an instance used without Anubis**: with Anubis, its own hook
(Settings → Integrations) writes the same fields to its own events log (~/.local/state/anubis-emu/events/ on Linux),
and META reads that
(`[paths] events_dir`). Installed at user level for SessionStart, Stop, Notification, SessionEnd.

Reads the hook JSON on stdin and appends one line to <repo>/state/events-<YYYY-MM>.jsonl.
Rules: never fails the session (always exit 0, stdout empty), no subprocess, no network, one O_APPEND write
under ~4 KB, metadata plus at most 200 characters of text, no prompts and no tool input or output.
META_STATE_DIR overrides the state folder (tests).

Field names are read by Anubis: keep them stable.
"""

import os
import sys

EXCERPT = 200
MAX_LINE = 4000


def _record(payload: dict) -> dict:
    import datetime

    def s(key, limit=512):
        v = payload.get(key)
        return v[:limit] if isinstance(v, str) else None

    event = s("hook_event_name", 64)
    text = payload.get("last_assistant_message") if event == "Stop" else None
    if event == "Notification":
        text = payload.get("message")
    excerpt = text[:EXCERPT] if isinstance(text, str) else None
    return {
        "ts": datetime.datetime.now().astimezone().isoformat(timespec="seconds"),
        "event": event,
        "session_id": s("session_id", 128),
        "cwd": s("cwd", 1024),
        "source": s("source", 64),                       # SessionStart: startup|resume|clear|compact|fork
        "notification_type": s("notification_type", 64),  # Notification: permission_prompt|idle_prompt|…
        "reason": s("reason", 128),                      # SessionEnd
        "excerpt": excerpt,
        "transcript_path": s("transcript_path", 1024),
    }


def main() -> None:
    import json

    raw = sys.stdin.buffer.read(4 * 1024 * 1024)
    try:
        payload = json.loads(raw.decode("utf-8", errors="replace"))
    except ValueError:
        payload = None
    if not isinstance(payload, dict):
        payload = {"hook_event_name": "malformed"}
    rec = _record(payload)
    line = json.dumps(rec, ensure_ascii=False, separators=(",", ":"))
    if len(line.encode("utf-8")) > MAX_LINE:
        rec["excerpt"] = None
        rec["transcript_path"] = None
        line = json.dumps(rec, ensure_ascii=False, separators=(",", ":"))
    state = os.environ.get("META_STATE_DIR") or os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "state")
    os.makedirs(state, exist_ok=True)
    path = os.path.join(state, f"events-{rec['ts'][:7]}.jsonl")
    fd = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o644)
    try:
        os.write(fd, (line + "\n").encode("utf-8"))
    finally:
        os.close(fd)


if __name__ == "__main__":
    try:
        main()
    except BaseException:  # never fail the session, never print
        pass
    os._exit(0)
