import collisions
import metalib as ml


def run(cfg, key, sessions=None, worktree=False):
    return collisions.check(cfg, key, ml.load_projects(cfg), sessions, worktree)


def kinds(res):
    return sorted((r["check"], r["severity"]) for r in res["reasons"])


def test_ok_when_nothing_overlaps(cfg, add_project):
    add_project("ABC-1", "running", repos=["a"], branches=["a:x"], resources=["staging"], people=["Alice"])
    add_project("ABC-2", "candidate", repos=["b"], branches=["b:y"], resources=[], people=["Lee"])
    res = run(cfg, "ABC-2")
    assert res["verdict"] == "ok" and res["reasons"] == []


def test_branch_blocks(cfg, add_project):
    add_project("ABC-1", "running", repos=["a"], branches=["a:x"])
    add_project("ABC-2", "candidate", repos=["a"], branches=["a:x"])
    res = run(cfg, "ABC-2", worktree=True)
    assert res["verdict"] == "block" and kinds(res) == [("branch", "block")]


def test_repo_checkout_blocks_and_a_worktree_clears_it(cfg, add_project):
    add_project("ABC-1", "running", repos=["a"], branches=["a:x"])
    add_project("ABC-2", "candidate", repos=["a"], branches=["a:y"])
    res = run(cfg, "ABC-2")
    assert res["verdict"] == "block" and kinds(res) == [("repo", "block")] and res["worktree_clears"]
    assert run(cfg, "ABC-2", worktree=True)["verdict"] == "ok"


def test_mutable_resource_blocks_budget_resource_warns(cfg, add_project):
    add_project("ABC-1", "running", repos=["a"], resources=["staging", "ci"])
    add_project("ABC-2", "candidate", repos=["b"], resources=["staging", "ci"])
    res = run(cfg, "ABC-2")
    assert res["verdict"] == "block"
    assert kinds(res) == [("resource", "block"), ("resource", "warn")]
    assert not res["worktree_clears"]


def test_unknown_resource_kind_blocks(cfg, add_project):
    add_project("ABC-1", "running", repos=["a"], resources=["devdb"])
    add_project("ABC-2", "candidate", repos=["b"], resources=["devdb"])
    assert run(cfg, "ABC-2")["verdict"] == "block"


def test_person_warns(cfg, add_project):
    add_project("ABC-1", "waiting", repos=["a"], people=["Alice"])
    add_project("ABC-2", "candidate", repos=["b"], people=["Alice"])
    res = run(cfg, "ABC-2")
    assert res["verdict"] == "warn" and kinds(res) == [("person", "warn")]


def test_capacity_blocks_and_waiting_does_not_count(cfg, add_project):
    add_project("ABC-1", "running", repos=["a"])
    add_project("ABC-2", "waiting", repos=["b"])
    add_project("ABC-9", "candidate", repos=["z"])
    assert run(cfg, "ABC-9")["verdict"] == "ok"           # 1 of 2 counts
    add_project("ABC-3", "planning", repos=["c"])
    res = run(cfg, "ABC-9")
    assert res["verdict"] == "block" and kinds(res) == [("capacity", "block")]


def test_inactive_projects_are_ignored(cfg, add_project):
    for st in ("parked", "done", "archived", "ready", "candidate"):
        add_project(f"ABC-{st}", st, repos=["a"], branches=["a:x"], resources=["staging"])
    add_project("ABC-2", "candidate", repos=["a"], branches=["a:x"], resources=["staging"])
    assert run(cfg, "ABC-2")["verdict"] == "ok"


def test_unknown_session_in_a_touched_repo_warns(cfg, add_project):
    add_project("ABC-2", "candidate", repos=["shared-mono"])
    sessions = collisions.live_sessions(cfg)
    res = run(cfg, "ABC-2", sessions)
    assert res["verdict"] == "warn" and kinds(res) == [("session", "warn")]
    assert "shared-mono-66" in res["reasons"][0]["detail"]


def test_session_mapped_to_a_project_does_not_warn(cfg, add_project):
    add_project("ABC-0001", "running", repos=["app-orchestrator"])
    add_project("ABC-2", "candidate", repos=["app-orchestrator"])
    res = run(cfg, "ABC-2", collisions.live_sessions(cfg), worktree=True)
    assert ("session", "warn") not in kinds(res)


def test_unknown_without_project_or_touches(cfg, add_project):
    res = run(cfg, "ABC-404")
    assert res["verdict"] == "unknown" and "plan first" in res["reasons"][0]["detail"]
    add_project("ABC-5", "candidate")
    assert run(cfg, "ABC-5")["verdict"] == "unknown"


def test_cli_json(cfg, add_project, meta_root, capsys):
    import json
    add_project("ABC-2", "candidate", repos=["b"])
    collisions.main(["abc-2", "--json", "--config", str(meta_root / "config.toml")])
    out = json.loads(capsys.readouterr().out)
    assert out["key"] == "ABC-2" and out["verdict"] == "ok"


def test_agents_failure_is_an_error_not_a_crash(cfg):
    cfg.data["sources"]["agents_cmd"] = ["false"]
    errors = []
    assert collisions.live_sessions(cfg, errors) == [] and errors


def test_archived_is_closed_like_done(cfg, add_project):
    import metalib as ml
    assert "archived" in ml.STATUSES and "archived" in ml.CLOSED and "archived" not in ml.ACTIVE
    assert "archived" not in ml.INBOX_STATUSES
    assert not ml.parse_inbox_line("- 2026-12-03 10:00 · archived · gone")["valid"]
    add_project("ABC-A", "archived", repos=["a"], branches=["a:x"], resources=["staging"])
    add_project("ABC-2", "candidate", repos=["a"], branches=["a:x"], resources=["staging"])
    assert run(cfg, "ABC-2")["verdict"] == "ok"
