"""The Jira assignee check: state/jira-assignees.json -> `assignee`, `reassigned`, `jira_done` in the snapshot."""

import datetime as dt
import json

import metalib as ml
import snapshot

ME = "acc-me"


def _write(meta_root, issues, age_days=0.0, me=ME):
    checked = (ml.now() - dt.timedelta(days=age_days)).isoformat(timespec="seconds")
    data = {"checked_at": checked, "issues": issues}
    if me is not None:
        data["me"] = me
    (meta_root / "state" / "jira-assignees.json").write_text(json.dumps(data))


def _issue(name, acc, category="indeterminate", status="In Progress"):
    return {"assignee": name, "account_id": acc, "status": status, "category": category}


def test_mine(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    _write(meta_root, {"ABC-1": _issue("Pat Doe", ME)})
    p = snapshot.build(cfg, git=False)["projects"]["ABC-1"]
    assert p["assignee"] == "Pat Doe" and p["reassigned"] is False and p["jira_done"] is False
    assert p["needs_you"] is None


def test_another_person(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    _write(meta_root, {"ABC-1": _issue("Coworker B", "acc-other")})
    snap = snapshot.build(cfg, git=False)
    p = snap["projects"]["ABC-1"]
    assert p["assignee"] == "Coworker B" and p["reassigned"] is True
    assert p["needs_you"] == "assigned to Coworker B in Jira, still running here"
    assert "- ABC-1: assigned to Coworker B in Jira, still running here" in snapshot.to_md(snap)
    assert snap["jira_assignees"]["fresh"] is True


def test_reassigned_joins_an_existing_needs_you(cfg, add_project, meta_root):
    add_project("ABC-1", "waiting", waiting_on=["me: review"])
    _write(meta_root, {"ABC-1": _issue("Coworker B", "acc-other")})
    p = snapshot.build(cfg, git=False)["projects"]["ABC-1"]
    assert p["needs_you"] == "assigned to Coworker B in Jira, still waiting here; waits on you: me: review"


def test_reassigned_but_parked_is_quiet(cfg, add_project, meta_root):
    add_project("ABC-1", "parked")
    _write(meta_root, {"ABC-1": _issue("Coworker B", "acc-other")})
    p = snapshot.build(cfg, git=False)["projects"]["ABC-1"]
    assert p["reassigned"] is True and p["needs_you"] is None


def test_unassigned(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    _write(meta_root, {"ABC-1": _issue(None, None)})
    p = snapshot.build(cfg, git=False)["projects"]["ABC-1"]
    assert p["assignee"] is None and p["reassigned"] is False and p["needs_you"] is None


def test_file_missing(cfg, add_project):
    add_project("ABC-1", "running")
    snap = snapshot.build(cfg, git=False)
    p = snap["projects"]["ABC-1"]
    assert p["assignee"] is None and "reassigned" not in p and "jira_done" not in p
    assert snap["jira_assignees"] is None and not snap["errors"]
    assert "never checked" in snapshot.to_md(snap)


def test_file_eight_days_old_is_absent(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    _write(meta_root, {"ABC-1": _issue("Coworker B", "acc-other", category="done")}, age_days=8)
    snap = snapshot.build(cfg, git=False)
    p = snap["projects"]["ABC-1"]
    assert p["assignee"] is None and "reassigned" not in p and "jira_done" not in p and p["needs_you"] is None
    assert snap["jira_assignees"]["fresh"] is False


def test_jira_done_while_running(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    add_project("ABC-2", "done")
    _write(meta_root, {"ABC-1": _issue("Pat Doe", ME, category="done", status="Done"),
                       "ABC-2": _issue("Pat Doe", ME, category="done", status="Done")})
    snap = snapshot.build(cfg, git=False)
    p1, p2 = snap["projects"]["ABC-1"], snap["projects"]["ABC-2"]
    assert p1["jira_done"] is True and p1["reassigned"] is False
    assert p1["needs_you"] == "done in Jira, still running here"
    assert p2["jira_done"] is False and p2["needs_you"] is None


def test_first_key_only_and_no_me(cfg, add_project, meta_root):
    add_project("ABC-1", "running", jira=["ABC-1", "ABC-9"])
    add_project("NOJIRA-x", "running", jira=[])
    _write(meta_root, {"ABC-9": _issue("Coworker B", "acc-other")})
    projects = snapshot.build(cfg, git=False)["projects"]
    assert projects["ABC-1"]["assignee"] is None and "reassigned" not in projects["ABC-1"]
    assert projects["NOJIRA-x"]["assignee"] is None and "reassigned" not in projects["NOJIRA-x"]
    _write(meta_root, {"ABC-1": _issue("Coworker B", "acc-other")}, me=None)
    p = snapshot.build(cfg, git=False)["projects"]["ABC-1"]
    assert p["assignee"] == "Coworker B" and "reassigned" not in p


def test_broken_file_is_an_error_not_a_crash(cfg, add_project, meta_root):
    add_project("ABC-1", "running")
    (meta_root / "state" / "jira-assignees.json").write_text("{nope")
    snap = snapshot.build(cfg, git=False)
    assert snap["projects"]["ABC-1"]["assignee"] is None
    assert any("jira-assignees" in e["source"] for e in snap["errors"])
