import json
import os
import subprocess
import sys
from pathlib import Path

EVENTS = Path(__file__).resolve().parent.parent / "events.py"


def run(stdin: bytes, state: Path):
    env = {**os.environ, "META_STATE_DIR": str(state)}
    return subprocess.run([sys.executable, str(EVENTS)], input=stdin, capture_output=True, env=env, timeout=10)


def lines(state: Path):
    out = []
    for f in sorted(state.glob("events-*.jsonl")):
        out += [json.loads(ln) for ln in f.read_text().splitlines()]
    return out


def test_stop_event(tmp_path):
    payload = {"hook_event_name": "Stop", "session_id": "abc", "cwd": "/x", "transcript_path": "/t.jsonl",
               "last_assistant_message": "done", "prompt": "SECRET PROMPT", "tool_input": {"a": "SECRET"}}
    r = run(json.dumps(payload).encode(), tmp_path)
    assert r.returncode == 0 and r.stdout == b"" and r.stderr == b""
    [ev] = lines(tmp_path)
    assert ev["event"] == "Stop" and ev["session_id"] == "abc" and ev["excerpt"] == "done"
    assert set(ev) == {"ts", "event", "session_id", "cwd", "source", "notification_type", "reason", "excerpt",
                       "transcript_path"}
    assert "SECRET" not in json.dumps(ev)


def test_notification_and_session_events(tmp_path):
    run(json.dumps({"hook_event_name": "Notification", "session_id": "s", "notification_type": "permission_prompt",
                    "message": "Claude needs your permission"}).encode(), tmp_path)
    run(json.dumps({"hook_event_name": "SessionStart", "session_id": "s", "source": "resume"}).encode(), tmp_path)
    run(json.dumps({"hook_event_name": "SessionEnd", "session_id": "s", "reason": "logout"}).encode(), tmp_path)
    evs = lines(tmp_path)
    assert evs[0]["notification_type"] == "permission_prompt" and evs[0]["excerpt"].startswith("Claude needs")
    assert evs[1]["source"] == "resume" and evs[2]["reason"] == "logout"


def test_malformed_stdin(tmp_path):
    for junk in (b"", b"{not json", b"[1,2]", b"\xff\xfe"):
        r = run(junk, tmp_path)
        assert r.returncode == 0 and r.stdout == b""
    assert all(ev["event"] == "malformed" for ev in lines(tmp_path))


def test_unwritable_state_still_exits_zero(tmp_path):
    state = tmp_path / "ro"
    state.mkdir()
    state.chmod(0o500)
    try:
        r = run(json.dumps({"hook_event_name": "Stop", "session_id": "s"}).encode(), state)
        assert r.returncode == 0 and r.stdout == b"" and r.stderr == b""
        assert not list(state.iterdir())
    finally:
        state.chmod(0o700)
    (tmp_path / "file-not-dir").write_text("")
    r = run(b"{}", tmp_path / "file-not-dir" / "x")   # the state path cannot even be created
    assert r.returncode == 0 and r.stdout == b"" and r.stderr == b""


def test_huge_message_is_cut(tmp_path):
    big = "é" * 50_000
    run(json.dumps({"hook_event_name": "Stop", "session_id": "s", "last_assistant_message": big}).encode(), tmp_path)
    [ev] = lines(tmp_path)
    assert len(ev["excerpt"]) == 200
    raw = next(tmp_path.glob("events-*.jsonl")).read_bytes()
    assert len(raw) < 4096


def test_concurrent_appends(tmp_path):
    script = (
        "import json,subprocess,sys,os\n"
        "for i in range(60):\n"
        "    subprocess.run([sys.executable, sys.argv[1]], input=json.dumps({'hook_event_name':'Stop',"
        "'session_id':sys.argv[2]+str(i),'last_assistant_message':'x'*190}).encode())\n"
    )
    env = {**os.environ, "META_STATE_DIR": str(tmp_path)}
    procs = [subprocess.Popen([sys.executable, "-c", script, str(EVENTS), tag], env=env) for tag in ("a", "b")]
    for p in procs:
        assert p.wait(timeout=120) == 0
    evs = lines(tmp_path)  # every line parses
    assert len(evs) == 120
    assert {e["session_id"] for e in evs} == {f"{t}{i}" for t in "ab" for i in range(60)}
