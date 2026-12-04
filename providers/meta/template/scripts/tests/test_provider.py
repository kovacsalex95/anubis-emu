"""Workspace roots, the events folder, meta.py add / close, migrate.py, and Anubis provider (provider.py)."""

import io
import json
import subprocess
import sys
from pathlib import Path

import pytest

import meta
import metalib as ml
import migrate
import provider

SCRIPTS = Path(__file__).resolve().parent.parent


def cfgarg(root):
    return ["--config", str(root / "config.toml")]


def act(cfg, **req):
    return provider.run_action(cfg, req)


def git_init(path: Path):
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@x", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@x",
           "HOME": str(path), "PATH": "/usr/bin:/bin"}

    def git(*a):
        return subprocess.run(["git", "-C", str(path), *a], check=True, capture_output=True, text=True, env=env)
    git("init", "-q", "-b", "main")
    return git


# ---------------------------------------------------------------- roots and events

def test_workspace_roots_and_old_dev_root(tmp_path):
    a, b = tmp_path / "a", tmp_path / "b"
    (a / "one").mkdir(parents=True)
    (b / "two").mkdir(parents=True)
    conf = tmp_path / "config.toml"
    conf.write_text(f'[paths]\nworkspace_roots = ["{a}", "{b}", "{a}", "relative"]\n')
    cfg = ml.Config.load(conf)
    assert cfg.workspace_roots == [a, b]
    assert cfg.repo_path("two") == b / "two" and cfg.repo_path("one") == a / "one"
    assert cfg.repo_path("new") == a / "new"
    assert cfg.under_roots(b / "two" / "x") == b and cfg.under_roots(tmp_path) is None
    conf.write_text(f'[paths]\ndev_root = "{a}"\n')
    assert ml.Config.load(conf).workspace_roots == [a]
    conf.write_text("")
    assert ml.Config.load(conf).workspace_roots == [] and ml.Config.load(conf).repo_path("x") == Path("x")


def test_nested_roots_pick_the_deepest(tmp_path):
    outer, inner = tmp_path / "dev", tmp_path / "dev" / "work"
    inner.mkdir(parents=True)
    conf = tmp_path / "config.toml"
    conf.write_text(f'[paths]\nworkspace_roots = ["{outer}", "{inner}"]\n')
    assert ml.Config.load(conf).under_roots(inner / "x") == inner


def test_events_read_from_the_anubis_log_and_state(cfg, meta_root, tmp_path):
    month = ml.now().strftime("%Y-%m")
    ev_dir = tmp_path / "events"
    ev_dir.mkdir()
    (ev_dir / f"events-{month}.jsonl").write_text(json.dumps({"ts": "2026-12-01T10:00:00+01:00", "session_id": "c"}) + "\n")
    (meta_root / "state" / f"events-{month}.jsonl").write_text(
        json.dumps({"ts": "2026-12-01T09:00:00+01:00", "session_id": "m"}) + "\n")
    assert [e["session_id"] for e in ml.read_events(cfg)] == ["m", "c"]
    assert cfg.events_dir == ev_dir


def test_events_dir_default_and_relative(tmp_path):
    conf = tmp_path / "config.toml"
    conf.write_text("")
    assert ml.Config.load(conf).events_dir == ml.default_events_dir()
    assert ml.default_events_dir("linux", {}) == Path.home() / ".local/state/anubis-emu/events"
    assert ml.default_events_dir("linux", {"XDG_STATE_HOME": "/x"}) == Path("/x/anubis-emu/events")
    assert ml.default_events_dir("darwin", {}) == Path.home() / "Library/Application Support/anubis-emu/events"
    conf.write_text('[paths]\nevents_dir = "state"\n')
    assert ml.Config.load(conf).events_dir == tmp_path / "state"


def test_launch_cwd_in_a_second_root(meta_root, tmp_path, add_project, capsys):
    other = tmp_path / "other"
    (other / "repo").mkdir(parents=True)
    conf = meta_root / "config.toml"
    conf.write_text(conf.read_text().replace(f'workspace_roots = ["{tmp_path / "dev"}"]',
                                             f'workspace_roots = ["{tmp_path / "dev"}", "{other}"]'))
    add_project("ABC-1", "running")
    prompt = other / "repo" / "p.md"
    prompt.write_text("do it")
    meta.main(cfgarg(meta_root) + ["write-launch", "--key", "ABC-1", "--prompt", str(prompt), "--cwd",
                                   str(other / "repo"), "--name", "ABC-1 · w 1"])
    assert json.loads(capsys.readouterr().out)["launch_file"].endswith("p.md.launch.json")
    with pytest.raises(SystemExit, match="workspace root"):
        meta.main(cfgarg(meta_root) + ["write-launch", "--key", "ABC-1", "--prompt", str(prompt), "--cwd",
                                       str(tmp_path), "--name", "ABC-1 · w 2"])


def test_report_key_pattern(cfg):
    import report_data
    assert report_data.find_keys(cfg, "ABC-12 and UTF8 and NOJIRA-x-y") == ["ABC-12", "NOJIRA-x-y"]
    cfg.data.setdefault("report", {})["key_pattern"] = r"(?i)\b(XY-\d+)\b"
    assert report_data.find_keys(cfg, "xy-3 ABC-12") == ["XY-3"]


# ---------------------------------------------------------------- meta.py add / close

def test_add_registers_a_candidate_with_journal_and_registry(cfg, meta_root, capsys):
    meta.main(cfgarg(meta_root) + ["add", "abc-7", "--title", "  A   thing "])
    assert "ABC-7 added as candidate" in capsys.readouterr().out
    p = ml.load_project(meta_root / "projects" / "ABC-7" / "project.toml")
    assert p["title"] == "A thing" and p["status"] == "candidate" and p["jira"] == ["ABC-7"]
    assert "ABC-7" in (meta_root / "projects" / "README.md").read_text()
    assert "· add · ABC-7 candidate: A thing" in next((meta_root / "journal").glob("*.md")).read_text()
    with pytest.raises(SystemExit, match="already a project"):
        meta.main(cfgarg(meta_root) + ["add", "ABC-7"])
    with pytest.raises(SystemExit, match="not a project key"):
        meta.main(cfgarg(meta_root) + ["add", "no key"])
    meta.main(cfgarg(meta_root) + ["add", "NOJIRA-Side-Thing", "--status", "parked"])
    q = ml.load_project(meta_root / "projects" / "NOJIRA-side-thing" / "project.toml")
    assert q["title"] == "NOJIRA-side-thing" and q["status"] == "parked" and q["jira"] == []


def test_close_sets_status_note_journal(cfg, meta_root, add_project, capsys):
    add_project("ABC-1", "waiting", waiting_on=["QA"])
    meta.main(cfgarg(meta_root) + ["close", "ABC-1", "parked", "--reason", "later"])
    p = ml.load_project(meta_root / "projects" / "ABC-1" / "project.toml")
    assert p["status"] == "parked" and p["waiting_on"] == ["QA"] and p["since"] == ml.now().date()
    meta.main(cfgarg(meta_root) + ["close", "ABC-1", "done"])
    p = ml.load_project(meta_root / "projects" / "ABC-1" / "project.toml")
    assert p["status"] == "done" and p["waiting_on"] == []
    notes = (meta_root / "projects" / "ABC-1" / "notes.md").read_text()
    assert "closed as done (was parked)" in notes and "closed as parked (was waiting): later" in notes
    assert "## Closed" in (meta_root / "projects" / "README.md").read_text()
    with pytest.raises(SystemExit, match="must be one of"):
        meta.main(cfgarg(meta_root) + ["close", "ABC-1", "running"])
    with pytest.raises(SystemExit, match="no project"):
        meta.main(cfgarg(meta_root) + ["close", "ABC-9", "done"])


def test_commit_only_its_own_paths(cfg, meta_root, capsys):
    git = git_init(meta_root)
    (meta_root / "other.txt").write_text("x")
    git("add", "other.txt")                   # staged by someone else: must stay out of META's commit
    out = meta.cmd_add(cfg, meta.argparse.Namespace(key="ABC-3", title="t", status="candidate", commit=True))
    assert out.endswith("committed: meta: add ABC-3")
    files = git("show", "--name-only", "--format=", "HEAD").stdout.split()
    assert "other.txt" not in files and "projects/ABC-3/project.toml" in files and "projects/README.md" in files
    assert "other.txt" in git("diff", "--cached", "--name-only").stdout
    assert "not a git repository" in meta._commit(ml.Config(root=meta_root / "projects"), [], "x")


# ---------------------------------------------------------------- migrate.py

def test_migrate_dev_root_to_workspace_roots(tmp_path):
    conf = tmp_path / "config.toml"
    conf.write_text('[me]\nx = 1\n\n[paths]\ndev_root = "/home/u/dev"   # the repos\nplans_root = "/p"\n')
    assert migrate.migrate(conf, 1) == ["config.toml: dev_root → workspace_roots = [/home/u/dev]"]
    text = conf.read_text()
    assert 'workspace_roots = ["/home/u/dev"]   # the repos' in text and "dev_root" not in text
    assert ml.Config.load(conf).workspace_roots == [Path("/home/u/dev")]
    assert migrate.migrate(conf, 1) == []                    # twice is fine
    assert migrate.migrate(conf, migrate.template_version()) == []


def test_template_version_file():
    assert migrate.template_version() >= 2


# ---------------------------------------------------------------- provider: snapshot

def test_provider_snapshot_shape(cfg, meta_root, add_project, tmp_path):
    (tmp_path / "dev" / "back").mkdir()
    add_project("ABC-1", "running", repos=["back", "gone"], next_step="milestone 2", priority=1,
                orchestrator_session="ABC-1 · orch", docs=str(tmp_path / "dev" / "back"), waiting_on=["QA"])
    add_project("ABC-2", "candidate", repos=["back"])
    add_project("ABC-3", "candidate")
    (meta_root / "projects" / "bad key").mkdir()
    (meta_root / "projects" / "bad key" / "project.toml").write_text('key = "bad key"\nstatus = "candidate"\n')
    out = provider.build_snapshot(cfg)
    assert out["protocol"] == 1 and out["statuses"] == list(ml.STATUSES) and out["generatedAt"]
    by = {p["key"]: p for p in out["projects"]}
    assert set(by) == {"ABC-1", "ABC-2", "ABC-3"}
    p1 = by["ABC-1"]
    assert p1 == {"key": "ABC-1", "title": "title ABC-1", "status": "running", "since": "2026-12-01", "priority": 1,
                  "nextStep": "milestone 2", "waitingOn": ["QA"], "needsYou": None, "assignee": None,
                  "docs": str(tmp_path / "dev" / "back"), "orchestratorSession": "ABC-1 · orch",
                  "orchestratorSessions": ["ABC-1 · orch"],
                  "repos": [str((tmp_path / "dev" / "back").resolve())]}
    assert by["ABC-2"]["canStart"] == "block" and "same checkout" in by["ABC-2"]["canStartReasons"][0]
    assert "canStart" not in by["ABC-3"]                      # unknown: plan first, never "ok"
    assert any("bad key" in e for e in out["errors"])


def test_provider_cli_snapshot_and_action(meta_root, add_project):
    add_project("ABC-1", "ready")
    env = {"PATH": "/usr/bin:/bin", "META_CONFIG": str(meta_root / "config.toml")}
    r = subprocess.run([sys.executable, str(SCRIPTS / "provider.py"), "snapshot"], capture_output=True, text=True,
                       env=env, timeout=30)
    assert r.returncode == 0 and json.loads(r.stdout)["projects"][0]["key"] == "ABC-1"
    r = subprocess.run([sys.executable, str(SCRIPTS / "provider.py"), "action"], input='{"action":"start","key":"ABC-1"}',
                       capture_output=True, text=True, env=env, timeout=30)
    assert json.loads(r.stdout) == {"kind": "type", "line": "/start ABC-1"}
    r = subprocess.run([sys.executable, str(SCRIPTS / "provider.py"), "action"], input="nope", capture_output=True,
                       text=True, env=env, timeout=30)
    assert json.loads(r.stdout)["kind"] == "error"
    r = subprocess.run([sys.executable, str(SCRIPTS / "provider.py"), "snapshot", "--config", "/nonexistent.toml"],
                       capture_output=True, text=True, timeout=30)
    assert r.returncode == 1 and r.stderr.startswith("config:")


# ---------------------------------------------------------------- provider: actions

def test_start_continue_type_the_line(cfg):
    assert act(cfg, action="start", key="abc-5") == {"kind": "type", "line": "/start ABC-5"}
    assert act(cfg, action="continue", key="NOJIRA-x") == {"kind": "type", "line": "/start NOJIRA-x"}
    assert act(cfg, action="start")["kind"] == "error"
    assert act(cfg, action="start", key="rm -rf")["kind"] == "error"
    assert act(cfg, action="frob")["kind"] == "error"


def test_add_and_close_actions(cfg, meta_root, add_project):
    r = act(cfg, action="add", key="ABC-8", args={"title": "Eight", "status": "ready"})
    assert r == {"kind": "done", "message": "ABC-8 added as ready; not a git repository: not committed", "refresh": True}
    assert act(cfg, action="add", key="ABC-8")["message"].startswith("ABC-8 is already a project")
    assert act(cfg, action="add", key="ABC-9", args={"status": "bogus"})["kind"] == "error"
    assert act(cfg, action="park", key="ABC-8")["kind"] == "done"
    assert ml.load_project(meta_root / "projects/ABC-8/project.toml")["status"] == "parked"
    assert act(cfg, action="archive", key="ABC-8")["kind"] == "done"
    assert ml.load_project(meta_root / "projects/ABC-8/project.toml")["status"] == "archived"
    assert act(cfg, action="done", key="ABC-404") == {"kind": "error", "message": "no project ABC-404"}


def test_done_refused_with_an_unmerged_branch(cfg, meta_root, add_project, tmp_path):
    repo = tmp_path / "dev" / "back"
    repo.mkdir()
    git = git_init(repo)
    (repo / "f").write_text("1")
    git("add", "f")
    git("commit", "-qm", "base")
    git("checkout", "-qb", "feat")
    (repo / "f").write_text("2")
    git("commit", "-qam", "work")
    git("checkout", "-q", "main")
    add_project("ABC-1", "running", repos=["back"], branches=["back:feat", "back:main", "back:never"])
    r = act(cfg, action="done", key="ABC-1")
    assert r["kind"] == "error" and "back:feat (not merged)" in r["message"] and "/close ABC-1 done" in r["message"]
    assert "main" not in r["message"].split("merged:")[1].split(".")[0] and "never" not in r["message"]
    git("merge", "-q", "feat")
    assert act(cfg, action="done", key="ABC-1")["kind"] == "done"


def test_new_project(cfg, meta_root):
    r = act(cfg, action="newProject", args={"title": "Price calculator v2!"})
    assert r == {"kind": "type", "line": "/start NOJIRA-price-calculator-v2"}
    assert (meta_root / "projects/NOJIRA-price-calculator-v2/project.toml").is_file()
    assert act(cfg, action="newProject", args={"key": "abc-11", "title": "Eleven"}) == {"kind": "type",
                                                                                         "line": "/start ABC-11"}
    assert ml.load_project(meta_root / "projects/ABC-11/project.toml")["title"] == "Eleven"
    # an existing key is only started
    assert act(cfg, action="newProject", args={"key": "ABC-11"})["line"] == "/start ABC-11"
    assert act(cfg, action="newProject", args={})["kind"] == "error"


def test_next_orders_needs_you_continue_can_start(cfg, add_project):
    add_project("ABC-1", "candidate", repos=["z"], priority=2)
    add_project("ABC-2", "candidate", repos=["y"], priority=1)
    add_project("ABC-3", "running", repos=["a"], next_step="m2", priority=5)
    add_project("ABC-4", "waiting", repos=["b"], waiting_on=["me: review"])
    add_project("ABC-5", "candidate", repos=["a"])            # blocks on ABC-3's checkout
    add_project("ABC-6", "parked", repos=["c"])
    r = act(cfg, action="next")
    assert r["kind"] == "list"
    keys = [i["key"] for i in r["items"]]
    assert keys[0] == "ABC-4" and r["items"][0]["reason"] == "waits on you: me: review"
    assert keys.index("ABC-3") < keys.index("ABC-2") < keys.index("ABC-1")
    assert "ABC-5" not in keys and "ABC-6" not in keys
    assert {i["action"] for i in r["items"] if i["key"] in ("ABC-1", "ABC-2")} == {"start"}
    assert all(i["action"] == "continue" for i in r["items"] if i["key"] in ("ABC-3", "ABC-4"))


def test_import_sources(cfg, meta_root, add_project, tmp_path):
    plans, dev = tmp_path / "plans", tmp_path / "dev"
    (plans / "ABC-20").mkdir()
    (plans / "ABC-20" / "handoff-2026-11-30-x.md").write_text("# Continuation: the twenty\n**Status:** active  **B:** x\n")
    (plans / "ABC-21").mkdir()
    (plans / "ABC-21" / "handoff-2026-11-01-x.md").write_text("# Old one\n**Status:** done\n")
    (plans / "no-jira" / "side").mkdir(parents=True)
    (plans / "no-jira" / "side" / "handoff-2026-11-02-y.md").write_text("# Side\n")
    (plans / "ABC-22").mkdir()                                  # no handoff: not offered
    (plans / "ABC-1").mkdir()
    (plans / "ABC-1" / "handoff-2026-11-30-x.md").write_text("# known\n")
    add_project("ABC-1", "running", repos=["taken"])
    (dev / "taken").mkdir()
    orch = dev / "big-orchestrator"
    (orch / "work" / "job1").mkdir(parents=True)
    (orch / "CLAUDE.md").write_text("x")
    (orch / "work" / "job1" / "prompt.md").write_text("x")
    (dev / "busy").mkdir()
    month = ml.now().strftime("%Y-%m")
    (tmp_path / "events").mkdir()
    (tmp_path / "events" / f"events-{month}.jsonl").write_text("\n".join(json.dumps(e) for e in [
        {"ts": ml.now().isoformat(), "cwd": str(dev / "busy" / "sub")},
        {"ts": ml.now().isoformat(), "cwd": str(dev / "taken")},
        {"ts": "2020-01-01T00:00:00+00:00", "cwd": str(orch)},
    ]) + "\n")
    r = act(cfg, action="import", args={"jira": json.dumps([{"key": "ABC-30", "title": "Sprint item"}, "ABC-1"]),
                                        "builtin": json.dumps([{"key": "NOJIRA-mine", "title": "Mine",
                                                                "status": "active"}])})
    assert r["kind"] == "list"
    by = {i["key"]: i for i in r["items"]}
    assert set(by) == {"ABC-30", "NOJIRA-mine", "ABC-20", "ABC-21", "NOJIRA-side", "NOJIRA-big-orchestrator",
                       "NOJIRA-busy"}
    assert by["ABC-20"]["title"] == "the twenty" and by["ABC-20"]["status"] == "running"
    assert by["ABC-21"]["status"] == "parked" and by["NOJIRA-side"]["status"] == "parked"
    assert by["NOJIRA-mine"]["status"] == "running" and by["ABC-30"]["title"] == "Sprint item"
    assert by["NOJIRA-big-orchestrator"]["status"] == "running" and by["NOJIRA-busy"]["status"] == "candidate"
    assert all(i["action"] == "add" for i in r["items"])
    # keys only, as text
    r = act(cfg, action="import", args={"jira": "ABC-40, ABC-41"})
    assert {"ABC-40", "ABC-41"} <= {i["key"] for i in r["items"]}


def test_import_falls_back_to_transcript_folder_names(cfg, meta_root, tmp_path):
    dev = tmp_path / "dev"
    (dev / "web.app").mkdir()
    tdir = tmp_path / "claude-projects"
    (tdir / provider._claude_dir_name(dev / "web.app")).mkdir(parents=True)
    cfg.data["paths"]["claude_projects"] = str(tdir)
    keys = {i["key"] for i in act(cfg, action="import")["items"]}
    assert "NOJIRA-web-app" in keys


def test_manifest_matches_the_protocol():
    m = json.loads((SCRIPTS.parent / "anubis-provider.json").read_text())
    assert m["protocol"] == 1 and m["commands"]["action"] == ["python3", "scripts/provider.py", "action"]
    import re
    pats = [re.compile(p) for p in m["planner"]["typePatterns"]]
    for line in ("/start ABC-1", "/start NOJIRA-price-calculator-v2", "/next", "/day", "/report 2026-12-01 en"):
        assert any(p.fullmatch(line) for p in pats), line
    assert not any(p.fullmatch("/start ABC-1; rm") for p in pats)
    assert set(m["capabilities"]) >= set(provider.ACTIONS) - {"newProject", "import"} | {"projects"}
