import subprocess

import metalib as ml
import report_data


def _repo(cfg, name):
    repo = cfg.workspace_roots[0] / name
    repo.mkdir()
    env = {"HOME": str(cfg.root), "PATH": "/usr/bin:/bin"}

    def git(*a, email="me@x", date="2026-11-25T10:00:00+01:00"):
        e = {**env, "GIT_AUTHOR_NAME": "a", "GIT_AUTHOR_EMAIL": email, "GIT_COMMITTER_NAME": "a",
             "GIT_COMMITTER_EMAIL": email, "GIT_AUTHOR_DATE": date, "GIT_COMMITTER_DATE": date}
        subprocess.run(["git", "-C", str(repo), *a], check=True, capture_output=True, env=e)

    git("init", "-q", "-b", "main")
    return repo, git


def commit(repo, git, fname, msg, **kw):
    (repo / fname).write_text(msg)
    git("add", fname, **kw)
    git("commit", "-qm", msg, **kw)


def test_period_and_attribution(cfg, add_project, meta_root):
    cfg.data.setdefault("me", {})["git_email"] = "me@x"
    add_project("ABC-1", "running", repos=["back"], branches=["back:feat"])
    add_project("ABC-2", "running", repos=["back", "front"])
    add_project("ABC-3", "done", repos=["front"])
    add_project("ABC-4", "waiting", repos=["front"])
    p4 = cfg.projects_dir / "ABC-4" / "project.toml"
    p4.write_text(p4.read_text().replace("since = 2026-12-01", "since = 2026-10-01"))   # waiting since before: not live
    back, gb = _repo(cfg, "back")
    commit(back, gb, "a", "base on main ABC-2 fix")
    gb("checkout", "-qb", "feat")
    commit(back, gb, "b", "feature work")
    commit(back, gb, "c", "someone else", email="other@x")
    commit(back, gb, "d", "too old", date="2026-10-01T10:00:00+01:00")
    front, gf = _repo(cfg, "front")
    commit(front, gf, "x", "shared repo commit")
    lone, gl = _repo(cfg, "lone")
    commit(lone, gl, "y", "outside work")
    commit(lone, gl, "z", "ABC-999 untracked ticket")
    wt = cfg.workspace_roots[0] / "lone-wt"
    gl("worktree", "add", "-q", str(wt))
    (meta_root / "journal").mkdir()
    (meta_root / "journal" / "2026-11-26.md").write_text("# 2026-11-26 (Thu)\n- 09:00 · start · ABC-1 orchestrator\n")
    (meta_root / "journal" / "2026-10-01.md").write_text("# old\n- 09:00 · log · ABC-1 old\n")
    (meta_root / "inbox" / "ABC-1.md").write_text("- 2026-11-27 10:00 · running · milestone 3 merged\n")
    (cfg.plans_root / "ABC-2").mkdir(parents=True)
    (cfg.plans_root / "ABC-2" / "handoff-2026-11-28-x.md").write_text("# Continuation: thing\n")
    (cfg.plans_root / "ABC-2" / "handoff-2026-10-28-x.md").write_text("# old\n")
    import datetime as dt
    d = report_data.build(cfg, "2026-11-19", dt.date(2026, 12, 3))
    p = d["projects"]
    assert [c["subject"] for c in p["ABC-1"]["commits"]] == ["feature work"]
    assert p["ABC-1"]["commits"][0]["attributed_by"] == "branch"
    subjects = {c["subject"]: c["attributed_by"] for c in d["unattributed_commits"]}
    assert subjects["ABC-999 untracked ticket"] == "outside: ABC-999"
    assert len(d["unattributed_commits"]) == 3          # the worktree dir is not scanned twice
    assert subjects["shared repo commit"] == "shared: ABC-2, ABC-3, ABC-4"
    assert subjects["outside work"] == "outside any project"
    assert [c["subject"] for c in p["ABC-2"]["commits"]] == ["base on main ABC-2 fix"]
    add_project("ABC-5", "running", repos=["solo"])
    assert report_data.attribute({"repo": "solo", "ref": "x", "subject": "y"}, ml.load_projects(cfg),
                                 dt.date(2026, 11, 19)) == ("ABC-5", "repo")
    assert [j["text"] for j in p["ABC-1"]["journal"]] == ["ABC-1 orchestrator"]
    assert p["ABC-1"]["inbox"][0]["text"] == "milestone 3 merged"
    assert [h["date"] for h in p["ABC-2"]["handoffs"]] == ["2026-11-28"]
    assert "## ABC-1" in report_data.to_md(d)


def test_since_auto(cfg, meta_root):
    import datetime as dt
    until = dt.date(2026, 12, 3)
    assert report_data.resolve_since(cfg, "auto", until) == (dt.date(2026, 11, 19), "report_every_days")
    (meta_root / "reports").mkdir()
    (meta_root / "reports" / "2026-11-20-report.md").write_text("---\nsince: 2026-11-06\nuntil: 2026-11-20\n---\n")
    assert report_data.resolve_since(cfg, "auto", until)[0] == dt.date(2026, 11, 20)
    assert report_data.resolve_since(cfg, "2026-11-01", until)[0] == dt.date(2026, 11, 1)
