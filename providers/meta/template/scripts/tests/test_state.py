import json
import datetime as dt

import collisions
import meta
import metalib as ml
import registry
import snapshot


def cfgarg(meta_root):
    return ["--config", str(meta_root / "config.toml")]


# ---------------------------------------------------------------- session -> project mapping

def test_maps_by_name_prefix(cfg, add_project):
    add_project("ABC-0001", "running", repos=["x"])
    s = {"name": "ABC-0001 · w 12-D", "cwd": "/elsewhere"}
    assert ml.map_session(cfg, s, ml.load_projects(cfg)) == {"project": "ABC-0001", "by": "name", "candidates": []}
    assert ml.map_session(cfg, {"name": "abc-0001 orch", "cwd": ""}, ml.load_projects(cfg))["project"] == "ABC-0001"


def test_name_must_be_the_whole_first_token(cfg, add_project):
    add_project("ABC-1", "running", repos=["x"])
    assert ml.map_session(cfg, {"name": "ABC-12 · orch", "cwd": "/nowhere"}, ml.load_projects(cfg))["project"] is None


def test_maps_by_cwd_including_worktrees(cfg, add_project):
    add_project("ABC-7", "running", repos=["backend"])
    sessions = collisions.live_sessions(cfg)
    worker = next(s for s in sessions if s["sessionId"] == "s-worker")
    m = ml.map_session(cfg, worker, ml.load_projects(cfg))
    assert m == {"project": "ABC-7", "by": "cwd", "candidates": []}


def test_cwd_maps_only_to_active_projects_and_reports_ambiguity(cfg, add_project):
    add_project("ABC-7", "running", repos=["backend"])
    add_project("ABC-8", "done", repos=["backend"])
    s = {"name": "x", "cwd": str(cfg.workspace_roots[0] / "backend")}
    assert ml.map_session(cfg, s, ml.load_projects(cfg))["project"] == "ABC-7"
    add_project("ABC-9", "waiting", repos=["backend"])
    m = ml.map_session(cfg, s, ml.load_projects(cfg))
    assert m["project"] is None and sorted(m["candidates"]) == ["ABC-7", "ABC-9"]


def test_meta_session_is_meta(cfg):
    assert ml.map_session(cfg, {"name": "META", "cwd": "/x"}, {})["by"] == "meta"
    assert ml.map_session(cfg, {"name": "y", "cwd": str(cfg.root)}, {})["by"] == "meta"


# ---------------------------------------------------------------- inbox cursor

def test_inbox_cursor(cfg, add_project, meta_root):
    add_project("ABC-1", "running", repos=["a"])
    inbox = meta_root / "inbox" / "ABC-1.md"
    inbox.write_text("- 2026-12-03 14:05 · running · milestone 12 merged (c471c37); 13 next\n")
    new, total = ml.new_inbox(cfg, "ABC-1")
    assert total == 1 and new[0]["status"] == "running" and new[0]["valid"] and new[0]["time"] == "14:05"
    meta.main(cfgarg(meta_root) + ["ack-inbox", "ABC-1=1"])
    assert ml.new_inbox(cfg, "ABC-1") == ([], 1)
    with open(inbox, "a") as fh:
        fh.write("- 2026-12-04 10:30 · waiting · Bob's batch sent: X-20–X-43\n")
        fh.write("- garbage line\n")
    new, total = ml.new_inbox(cfg, "ABC-1")
    assert total == 3 and [n["valid"] for n in new] == [True, False]
    assert new[0]["text"] == "Bob's batch sent: X-20–X-43"


def test_inbox_cursor_resets_when_the_file_shrinks(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    (meta_root / "inbox" / "ABC-1.md").write_text("- 2026-12-03 14:05 · done · delivered\n")
    ml.write_cursor(cfg, {"ABC-1": 5})
    assert len(ml.new_inbox(cfg, "ABC-1")[0]) == 1


# ---------------------------------------------------------------- registry

def test_registry_render(cfg, add_project, meta_root):
    add_project("ABC-2", "candidate", repos=["b"])
    add_project("ABC-1", "running", repos=["a"], waiting_on=["Alice: X-1 | X-2"], next_step="milestone 13",
                priority=1, orchestrator_session="ABC-1 · orch")
    registry.main(cfgarg(meta_root))
    text = (meta_root / "projects" / "README.md").read_text()
    rows = [ln for ln in text.splitlines() if ln.startswith("| [")]
    assert rows[0].startswith("| [ABC-1]") and rows[1].startswith("| [ABC-2]")
    assert "Alice: X-1 \\| X-2" in rows[0] and "ABC-1 · orch" in rows[0]
    assert "1 running, 1 candidate" in text


def test_registry_closed_table(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    add_project("ABC-2", "done")
    add_project("ABC-3", "archived")
    text = registry.render(ml.load_projects(cfg))
    main, _, closed = text.partition("## Closed")
    assert "| [ABC-1]" in main and "| [ABC-2]" not in main and "| [ABC-3]" not in main
    rows = [ln for ln in closed.splitlines() if ln.startswith("| [")]
    assert rows[0].startswith("| [ABC-2]") and rows[1].startswith("| [ABC-3]")
    assert "Counts: 1 running, 1 done, 1 archived" in main


def test_registry_without_closed_has_no_closed_table(cfg, add_project):
    add_project("ABC-1", "running")
    assert "## Closed" not in registry.render(ml.load_projects(cfg))


def test_close_archived_through_set(cfg, add_project, meta_root):
    add_project("ABC-1", "waiting", waiting_on=["Alice"])
    meta.main(cfgarg(meta_root) + ["set", "ABC-1", "status=archived", "waiting_on=[]"])
    p = ml.load_project(meta_root / "projects" / "ABC-1" / "project.toml")
    assert p["status"] == "archived" and p["waiting_on"] == []


def test_registry_empty(cfg):
    assert "no projects yet" in registry.render({})


# ---------------------------------------------------------------- meta.py writes

def test_new_set_note_journal(cfg, meta_root):
    meta.main(cfgarg(meta_root) + ["new", "abc-77", "--title", "Café “quoted” \"x\""])
    meta.main(cfgarg(meta_root) + ["set", "ABC-77", "status=running", 'touches.repos=["a","b"]', "priority=2",
                                   "next_step=phase A"])
    p = ml.load_project(meta_root / "projects" / "ABC-77" / "project.toml")
    assert p["title"] == "Café “quoted” \"x\"" and p["status"] == "running" and p["priority"] == 2
    assert p["touches"]["repos"] == ["a", "b"] and p["since"] == dt.date.today()
    meta.main(cfgarg(meta_root) + ["note", "ABC-77", "second"])
    notes = (meta_root / "projects" / "ABC-77" / "notes.md").read_text().splitlines()
    assert notes[2].endswith("· second") and notes[3].endswith("· registered as candidate")
    assert ml.notes_tail(cfg, "ABC-77", 1) == [notes[2]]
    meta.main(cfgarg(meta_root) + ["journal", "log", "decided X"])
    j = (meta_root / "journal" / f"{dt.date.today():%Y-%m-%d}.md").read_text().splitlines()
    assert j[0].startswith(f"# {dt.date.today():%Y-%m-%d} (") and j[1].endswith(" · log · decided X")


def test_override_is_journaled(cfg, add_project, meta_root):
    add_project("ABC-1", "running", repos=["a"], branches=["a:x"])
    add_project("ABC-2", "candidate", repos=["a"], branches=["a:x"])
    assert collisions.check(cfg, "ABC-2", ml.load_projects(cfg))["verdict"] == "block"
    meta.main(cfgarg(meta_root) + ["journal", "start", "ABC-2 override of block (branch a:x shared with ABC-1)"])
    j = (meta_root / "journal" / f"{dt.date.today():%Y-%m-%d}.md").read_text()
    assert "· start · ABC-2 override of block" in j


def test_bad_status_is_refused(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    import pytest
    with pytest.raises(SystemExit):
        meta.main(cfgarg(meta_root) + ["set", "ABC-1", "status=busy"])


def test_nojira_keys(cfg):
    assert ml.norm_key("nojira-Side-Tool") == "NOJIRA-side-tool"
    assert ml.plans_dir_for(cfg, "NOJIRA-side-tool") == cfg.plans_root / "no-jira" / "side-tool"


# ---------------------------------------------------------------- snapshot

def _events(meta_root, *evs):
    month = dt.datetime.now().strftime("%Y-%m")
    with open(meta_root / "state" / f"events-{month}.jsonl", "a") as fh:
        for e in evs:
            fh.write(json.dumps(e) + "\n")
        fh.write("not json\n")


def test_snapshot_end_to_end(cfg, add_project, meta_root, capsys):
    add_project("ABC-0001", "running", repos=["app-orchestrator"], people=["Alice"],
                orchestrator_session="ABC-0001 · orch")
    add_project("ABC-7", "waiting", repos=["backend"], waiting_on=["QA"])
    add_project("ABC-9", "candidate", repos=["other"], people=["Alice"])
    add_project("ABC-10", "ready")
    (meta_root / "inbox" / "ABC-7.md").write_text("- 2026-12-03 09:00 · waiting · QA round\n")
    (meta_root / "inbox" / "ABC-404.md").write_text("- 2026-12-03 09:00 · running · who am I\n")
    plans = cfg.plans_root / "ABC-7"
    plans.mkdir(parents=True)
    (plans / "handoff-2026-11-30-a.md").write_text("# x\n**Status:** active → consumed 2026-12-01    **Branch:** `m`\n")
    (plans / "handoff-2026-12-02-b.md").write_text("# y\n**Status:** active    **Branch:** `m`\n")
    (meta_root / "projects" / "priorities.md").write_text(
        "# Priorities — 2026-12-02\nSource: the user.\n1. ABC-0001 — keep going\n2. abc-9 — next\n")
    _events(meta_root,
            {"ts": "2026-12-03T09:00:00+01:00", "event": "Stop", "session_id": "s-orch"},
            {"ts": "2026-12-03T09:01:00+01:00", "event": "Notification", "session_id": "s-orch",
             "notification_type": "idle_prompt"},
            {"ts": "2026-12-03T09:02:00+01:00", "event": "Notification", "session_id": "s-worker",
             "notification_type": "permission_prompt"})
    snap = snapshot.build(cfg, git=False)
    by_id = {s["session_id"]: s for s in snap["sessions"]}
    assert by_id["s-orch"]["project"] == "ABC-0001" and by_id["s-orch"]["needs_you"]
    assert by_id["s-worker"]["project"] == "ABC-7" and by_id["s-worker"]["mapped_by"] == "cwd"
    assert not by_id["s-worker"]["needs_you"]          # busy now: the prompt was answered
    assert by_id["s-meta"]["mapped_by"] == "meta"
    assert by_id["s-stray"]["project"] is None
    assert snap["projects"]["ABC-7"]["inbox_new"][0]["text"] == "QA round"
    h = snap["projects"]["ABC-7"]["handoff"]
    assert h["date"] == "2026-12-02" and h["status"] == "active" and not h["consumed"] and h["count"] == 2
    assert snap["collisions"]["ABC-9"]["verdict"] == "warn"
    assert snap["collisions"]["ABC-10"]["verdict"] == "unknown"
    assert [i["key"] for i in snap["priorities"]["items"]] == ["ABC-0001", "ABC-9"]
    assert snap["capacity"] == {"max_active_projects": 2, "active": ["ABC-0001"]}
    assert any("unknown project" in e["error"] for e in snap["errors"])
    md = snapshot.to_md(snap)
    assert "ABC-0001 · orch" in md and "NEEDS YOU" in md and "handoff 2026-12-02 not consumed" in md
    json.dumps(snap, default=str)
    snapshot.main(cfgarg(meta_root) + ["--no-git"])
    assert json.loads(capsys.readouterr().out)["projects"]["ABC-7"]["status"] == "waiting"


def test_snapshot_survives_failing_sources(cfg, add_project, meta_root):
    cfg.data["sources"]["agents_cmd"] = ["/nonexistent/claude"]
    (meta_root / "projects" / "BROKEN").mkdir()
    (meta_root / "projects" / "BROKEN" / "project.toml").write_text("key = [unterminated\n")
    add_project("ABC-1", "running", repos=["missing-repo"], branches=["missing-repo:x"])
    snap = snapshot.build(cfg, git=True)
    sources = [e["source"] for e in snap["errors"]]
    assert "claude agents --json" in sources and any("BROKEN" in s for s in sources)
    assert snap["repos"][0]["error"] == "not a git checkout"
    assert "error" in snap["branches"][0]
    assert "## Errors" in snapshot.to_md(snap)


def test_snapshot_git_on_a_real_temp_repo(cfg, add_project):
    import subprocess
    repo = cfg.workspace_roots[0] / "r"
    repo.mkdir()
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t",
           "HOME": str(cfg.root), "PATH": "/usr/bin:/bin"}
    run = lambda *a: subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, env=env)
    run("init", "-q", "-b", "main")
    (repo / "f").write_text("1")
    run("add", "f"); run("commit", "-qm", "1")
    run("checkout", "-qb", "feat")
    (repo / "g").write_text("2")
    run("add", "g"); run("commit", "-qm", "2")
    (repo / "dirty").write_text("x")
    add_project("ABC-1", "running", repos=["r"], branches=["r:feat", "r:main"])
    snap = snapshot.build(cfg)
    assert snap["repos"][0]["branch"] == "feat" and snap["repos"][0]["dirty"] == 1
    b = {x["branch"]: x for x in snap["branches"]}
    assert b["feat"]["exists"] and not b["feat"]["pushed"] and b["feat"]["merged_into"] is None
    assert b["main"]["merged_into"] == "main"


def test_needs_you_waits_and_merged_hint(cfg, add_project):
    import datetime as dt
    old = (dt.date.today() - dt.timedelta(days=20)).isoformat()
    cfg.data.setdefault("me", {})["names"] = ["Pat"]
    add_project("ABC-1", "waiting", waiting_on=["Pat: review the PR"])
    add_project("ABC-4", "waiting", waiting_on=["the user: decide"])
    add_project("ABC-2", "waiting", waiting_on=["QA"])
    add_project("ABC-3", "waiting", waiting_on=["QA"])
    p3 = cfg.projects_dir / "ABC-3" / "project.toml"
    p3.write_text(p3.read_text().replace("since = 2026-12-01", f"since = {old}"))
    p2 = cfg.projects_dir / "ABC-2" / "project.toml"
    p2.write_text(p2.read_text().replace("since = 2026-12-01", f"since = {dt.date.today().isoformat()}"))
    snap = snapshot.build(cfg, git=False)
    assert snap["projects"]["ABC-1"]["needs_you"] == "waits on you: Pat: review the PR"
    assert snap["projects"]["ABC-4"]["needs_you"] == "waits on you: the user: decide"
    assert snap["projects"]["ABC-2"]["needs_you"] is None
    assert snap["projects"]["ABC-3"]["needs_you"].startswith("waiting 20 days on QA")
    assert snap["projects"]["ABC-1"]["branches_all_merged"] is False


# ---------------------------------------------------------------- the snapshot JSON contract (Anubis reads it)

def test_snapshot_json_field_names_are_pinned(cfg, add_project, meta_root):
    add_project("ABC-1", "running", repos=["a"])
    add_project("ABC-2", "candidate", repos=["b"])
    (meta_root / "projects" / "priorities.md").write_text("# Priorities — 2026-12-02\n1. ABC-1 — x\n")
    snap = json.loads(json.dumps(snapshot.build(cfg, git=False), default=str))
    assert {"generated_at", "root", "capacity", "projects", "sessions", "repos", "branches", "collisions",
            "priorities", "jira_cache", "jira_assignees", "errors"} <= set(snap)
    assert isinstance(snap["generated_at"], str) and isinstance(snap["errors"], list)
    for p in snap["projects"].values():
        assert {"key", "title", "status", "since", "next_step", "needs_you", "priority", "waiting_on",
                "inbox_new", "assignee"} <= set(p)
        assert p["assignee"] is None or isinstance(p["assignee"], str)
        assert isinstance(p["waiting_on"], list) and isinstance(p["inbox_new"], list)
        assert p["needs_you"] is None or isinstance(p["needs_you"], str)
    assert snap["sessions"]
    for s in snap["sessions"]:
        assert {"name", "project", "status", "needs_you"} <= set(s) and isinstance(s["needs_you"], bool)
    assert {"rank", "key"} <= set(snap["priorities"]["items"][0])


def test_agents_waiting_status_means_needs_you(cfg, add_project):
    """Claude Code 2.1.335 reports status "waiting" while a permission prompt is open, even with no hook event."""
    snap = snapshot.build(cfg, git=False)
    by_id = {s["session_id"]: s for s in snap["sessions"]}
    assert by_id["s-perm"]["status"] == "waiting" and by_id["s-perm"]["last_event"] is None
    assert by_id["s-perm"]["needs_you"] is True
    md = snapshot.to_md(snap)
    assert "- session **s-perm-name** (no project): waiting at a prompt (claude agents)" in md
    assert "NEEDS YOU" in md.split("**s-perm-name** · waiting")[1].splitlines()[0]


def test_snapshot_keeps_archived_in_json_not_in_md(cfg, add_project):
    add_project("ABC-1", "running")
    add_project("ABC-2", "archived", repos=["a"], branches=["a:x"])
    snap = snapshot.build(cfg, git=False)
    assert snap["projects"]["ABC-2"]["status"] == "archived"
    assert "ABC-2" not in snap["collisions"] and snap["capacity"]["active"] == ["ABC-1"]
    md = snapshot.to_md(snap)
    assert "| ABC-2 |" not in md and "Archived (not listed): 1" in md
