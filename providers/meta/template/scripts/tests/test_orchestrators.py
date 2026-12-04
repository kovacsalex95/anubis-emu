"""Several orchestrators per project: project.toml's list (an old single field read as one), meta.py add-orch and
set, the snapshot and provider output, `/start <KEY> <label>`, and the manifest's type patterns."""

import json
import re
from pathlib import Path

import pytest

import meta
import metalib as ml
import migrate
import provider
import registry
import snapshot

TEMPLATE = Path(__file__).resolve().parent.parent.parent


def run(cfg, *argv):
    return meta.main(["--config", str(cfg.root / "config.toml"), *argv])


def project(cfg, key):
    return ml.load_project(cfg.projects_dir / key / "project.toml")


def test_an_old_single_field_reads_as_a_list_and_is_written_as_one(cfg, add_project):
    add_project("ABC-1", "running", orchestrator_session="ABC-1 · orch")
    add_project("ABC-2", "candidate")                                   # orchestrator_session = ""
    add_project("ABC-3", "running", orchestrator_sessions=["ABC-3 · orch", "ABC-3 · orch api", "ABC-3 · orch"])
    assert project(cfg, "ABC-1")["orchestrator_sessions"] == ["ABC-1 · orch"]
    assert "orchestrator_session" not in project(cfg, "ABC-1")
    assert project(cfg, "ABC-2")["orchestrator_sessions"] == []
    assert project(cfg, "ABC-3")["orchestrator_sessions"] == ["ABC-3 · orch", "ABC-3 · orch api"]
    ml.write_project(cfg, project(cfg, "ABC-1"))
    text = (cfg.projects_dir / "ABC-1" / "project.toml").read_text(encoding="utf-8")
    assert 'orchestrator_sessions = ["ABC-1 · orch"]' in text and "orchestrator_session =" not in text


def test_new_projects_start_with_an_empty_list(cfg, capsys):
    run(cfg, "new", "ABC-9", "--title", "t")
    assert project(cfg, "ABC-9")["orchestrator_sessions"] == []


def test_set_orchestrator_session_replaces_the_first(cfg, add_project, capsys):
    add_project("ABC-1", "planning", orchestrator_session="ABC-1 · plan")
    run(cfg, "add-orch", "ABC-1", "api")
    assert project(cfg, "ABC-1")["orchestrator_sessions"] == ["ABC-1 · plan", "ABC-1 · orch api"]
    run(cfg, "set", "ABC-1", "orchestrator_session=ABC-1 · orch", "status=running")
    assert project(cfg, "ABC-1")["orchestrator_sessions"] == ["ABC-1 · orch", "ABC-1 · orch api"]
    run(cfg, "set", "ABC-1", 'orchestrator_sessions=["ABC-1 · orch", "ABC-1 · orch 2", "ABC-1 · orch"]')
    assert project(cfg, "ABC-1")["orchestrator_sessions"] == ["ABC-1 · orch", "ABC-1 · orch 2"]
    with pytest.raises(SystemExit):
        run(cfg, "set", "ABC-1", "orchestrator_sessions=3")


def test_add_orch_adds_once_after_the_main_one(cfg, add_project, capsys):
    add_project("ABC-1", "ready", docs="/home/you/dev/docs")
    run(cfg, "add-orch", "ABC-1", "web")                                # none yet: the main one comes first
    assert project(cfg, "ABC-1")["orchestrator_sessions"] == ["ABC-1 · orch", "ABC-1 · orch web"]
    run(cfg, "add-orch", "ABC-1", "2")
    run(cfg, "add-orch", "ABC-1", "web")
    assert project(cfg, "ABC-1")["orchestrator_sessions"] == ["ABC-1 · orch", "ABC-1 · orch web", "ABC-1 · orch 2"]
    assert "already recorded" in capsys.readouterr().out
    for bad in ("API", "a b", "a_b", "x" * 21, ""):
        with pytest.raises(SystemExit):
            run(cfg, "add-orch", "ABC-1", bad)
    with pytest.raises(SystemExit):
        run(cfg, "add-orch", "ABC-404", "api")


def test_snapshot_sends_the_list_and_the_first_as_the_old_field(cfg, add_project):
    add_project("ABC-1", "running", orchestrator_sessions=["ABC-1 · orch", "ABC-1 · orch api"])
    add_project("ABC-2", "running", orchestrator_session="ABC-2 · orch")
    add_project("ABC-3", "candidate")
    snap = snapshot.build(cfg, git=False)
    p = snap["projects"]
    assert p["ABC-1"]["orchestrator_sessions"] == ["ABC-1 · orch", "ABC-1 · orch api"]
    assert p["ABC-1"]["orchestrator_session"] == "ABC-1 · orch"
    assert p["ABC-2"]["orchestrator_sessions"] == ["ABC-2 · orch"]
    assert p["ABC-3"]["orchestrator_sessions"] == [] and p["ABC-3"]["orchestrator_session"] == ""
    md = snapshot.to_md(snap)
    assert "ABC-1 · orch, ABC-1 · orch api (not live)" in md
    json.dumps(snap, default=str)                                       # stays serialisable


def test_provider_sends_orchestrator_sessions(cfg, add_project):
    add_project("ABC-1", "running", orchestrator_sessions=["ABC-1 · orch", "ABC-1 · orch api", "bad\nname"])
    add_project("ABC-2", "candidate")
    by = {p["key"]: p for p in provider.build_snapshot(cfg)["projects"]}
    assert by["ABC-1"]["orchestratorSessions"] == ["ABC-1 · orch", "ABC-1 · orch api"]   # a bad name is left out
    assert by["ABC-1"]["orchestratorSession"] == "ABC-1 · orch"
    assert by["ABC-2"]["orchestratorSessions"] == [] and by["ABC-2"]["orchestratorSession"] is None


def test_start_with_a_label_types_start_key_label(cfg, add_project):
    add_project("ABC-1", "running")
    assert provider.run_action(cfg, {"action": "start", "key": "ABC-1"}) == {"kind": "type", "line": "/start ABC-1"}
    assert provider.run_action(cfg, {"action": "start", "key": "ABC-1", "args": {"label": "api"}}) == \
        {"kind": "type", "line": "/start ABC-1 api"}
    assert provider.run_action(cfg, {"action": "continue", "key": "NOJIRA-side-tool", "args": {"label": "2"}}) == \
        {"kind": "type", "line": "/start NOJIRA-side-tool 2"}
    bad = provider.run_action(cfg, {"action": "start", "key": "ABC-1", "args": {"label": "a; rm"}})
    assert bad["kind"] == "error" and "label" in bad["message"]


def test_the_manifest_lets_the_labelled_start_through_and_nothing_more():
    pats = [re.compile(p) for p in json.loads((TEMPLATE / "anubis-provider.json").read_text())["planner"]["typePatterns"]]
    ok = lambda line: any(p.fullmatch(line) for p in pats)  # noqa: E731
    for line in ("/start ABC-1", "/start ABC-1 api", "/start NOJIRA-side-tool", "/start NOJIRA-side-tool front-end",
                 "/start ABC-1 2", "/next", "/day"):
        assert ok(line), line
    for line in ("/start ABC-1 API", "/start ABC-1 a b", "/start ABC-1 a_b", "/start ABC-1 " + "x" * 21,
                 "/start ABC-1 api; rm -rf ~", "/start abc-1 api"):
        assert not ok(line), line


def test_registry_lists_every_orchestrator(cfg, add_project):
    add_project("ABC-1", "running", orchestrator_sessions=["ABC-1 · orch", "ABC-1 · orch api"])
    assert "| ABC-1 · orch; ABC-1 · orch api |" in registry.render(ml.load_projects(cfg))


def test_version_3_needs_no_data_step(tmp_path):
    conf = tmp_path / "config.toml"
    conf.write_text('[paths]\nworkspace_roots = ["/home/you/dev"]\n')
    assert migrate.template_version() >= 3
    assert migrate.migrate(conf, 2) == []
    assert conf.read_text() == '[paths]\nworkspace_roots = ["/home/you/dev"]\n'
