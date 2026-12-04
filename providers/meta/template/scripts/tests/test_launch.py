"""/start's prompt + launch file (for Anubis)."""

import datetime as dt
import io
import json
import shlex

import pytest

import meta


def write(meta_root, monkeypatch, capsys, *args, text="# prompt\nbody ü\n"):
    monkeypatch.setattr("sys.stdin", io.StringIO(text))
    meta.main(["--config", str(meta_root / "config.toml"), "write-prompt", *args])
    return json.loads(capsys.readouterr().out)


def test_prompt_and_launch_file_agree(cfg, add_project, meta_root, monkeypatch, capsys):
    add_project("ABC-124", "ready")
    cwd = cfg.workspace_roots[0] / "app-v3"
    cwd.mkdir()
    out = write(meta_root, monkeypatch, capsys, "ABC-124", "orchestrator", "--cwd", str(cwd),
                "--name", "ABC-124 · orch")
    prompt = meta_root / "projects" / "ABC-124" / "prompts" / f"{dt.date.today():%Y-%m-%d}-orchestrator.md"
    assert out["prompt"] == str(prompt) and prompt.read_text() == "# prompt\nbody ü\n"
    launch = json.loads((prompt.parent / (prompt.name + ".launch.json")).read_text(encoding="utf-8"))
    assert set(launch) == {"version", "key", "cwd", "name", "promptPath", "worktree", "permissionMode", "createdAt"}
    assert launch["version"] == 1 and launch["key"] == "ABC-124" and launch["worktree"] is None
    assert launch["permissionMode"] == "default" and launch["promptPath"] == str(prompt)
    assert dt.datetime.fromisoformat(launch["createdAt"]).utcoffset() is not None
    # the printed launch line says the same thing
    words = shlex.split(out["launch_line"])
    assert words[:3] == ["cd", launch["cwd"], "&&"]
    assert words[3:6] == ["claude", "-n", launch["name"]]
    assert words[6] == f"$(cat {launch['promptPath']})"
    assert out["launch_file"] == str(prompt.parent / (prompt.name + ".launch.json"))


def test_worktree_and_permission_mode(cfg, add_project, meta_root, monkeypatch, capsys):
    add_project("ABC-1", "candidate")
    (cfg.workspace_roots[0] / "r").mkdir()
    out = write(meta_root, monkeypatch, capsys, "abc-1", "planning", "--cwd", str(cfg.workspace_roots[0] / "r"),
                "--name", "ABC-1 · plan", "--worktree", "abc-1-plan", "--permission-mode", "plan")
    launch = json.loads(open(out["launch_file"], encoding="utf-8").read())
    assert launch["worktree"] == "abc-1-plan" and launch["permissionMode"] == "plan"
    words = shlex.split(out["launch_line"])
    assert words[3:8] == ["claude", "-n", "ABC-1 · plan", "-w", "abc-1-plan"]
    assert "--permission-mode" in words and words[words.index("--permission-mode") + 1] == "plan"


def test_never_rewrites_an_earlier_launch_file(cfg, add_project, meta_root, monkeypatch, capsys):
    add_project("ABC-1", "candidate")
    (cfg.workspace_roots[0] / "r").mkdir()
    args = ["ABC-1", "resume", "--cwd", str(cfg.workspace_roots[0] / "r"), "--name", "ABC-1 · orch"]
    first = write(meta_root, monkeypatch, capsys, *args, text="one\n")
    before = open(first["launch_file"]).read()
    second = write(meta_root, monkeypatch, capsys, *args, text="two\n")
    assert second["prompt"] != first["prompt"] and second["prompt"].endswith("-resume-2.md")
    assert open(first["launch_file"]).read() == before and open(first["prompt"]).read() == "one\n"


@pytest.mark.parametrize("bad", [
    ["--cwd", "/etc", "--name", "ABC-1 · orch"],                                   # outside dev_root
    ["--cwd", "DEV/r", "--name", "ABC-1 · orch; rm -rf"],                          # bad name characters
    ["--cwd", "DEV/r", "--name", "ABC-1 · " + "x" * 60],                           # too long
    ["--cwd", "DEV/r", "--name", "ABC-1 · orch", "--worktree", "Bad Name"],
    ["--cwd", "DEV/r", "--name", "ABC-1 · orch", "--permission-mode", "bypassPermissions"],
    ["--cwd", "DEV/missing", "--name", "ABC-1 · orch"],                            # no such folder
])
def test_refuses_bad_fields(cfg, add_project, meta_root, monkeypatch, capsys, bad):
    add_project("ABC-1", "candidate")
    (cfg.workspace_roots[0] / "r").mkdir()
    bad = [str(cfg.workspace_roots[0]) + a[3:] if a.startswith("DEV/") else a for a in bad]
    with pytest.raises(SystemExit):
        write(meta_root, monkeypatch, capsys, "ABC-1", "orchestrator", *bad)
    assert not (meta_root / "projects" / "ABC-1" / "prompts").exists() or \
        not list((meta_root / "projects" / "ABC-1" / "prompts").iterdir())


def test_refuses_empty_or_huge_prompt_and_unknown_kind(cfg, add_project, meta_root, monkeypatch, capsys):
    add_project("ABC-1", "candidate")
    (cfg.workspace_roots[0] / "r").mkdir()
    base = ["ABC-1", "orchestrator", "--cwd", str(cfg.workspace_roots[0] / "r"), "--name", "ABC-1 · orch"]
    for text in ("", " \n", "x" * (120 * 1024)):
        with pytest.raises(SystemExit):
            write(meta_root, monkeypatch, capsys, *base, text=text)
    with pytest.raises(SystemExit):
        write(meta_root, monkeypatch, capsys, "ABC-1", "worker", *base[2:])


# ---------------------------------------------------------------- write-launch (worker prompts, by an orchestrator)

def wl(meta_root, capsys, *args):
    meta.main(["--config", str(meta_root / "config.toml"), "write-launch", *args])
    return json.loads(capsys.readouterr().out)


@pytest.fixture
def worker(cfg, add_project):
    add_project("ABC-123", "running")
    repo = cfg.workspace_roots[0] / "app-orchestrator"
    job = repo / "work" / "2026-12-04-13-A"
    job.mkdir(parents=True)
    prompt = job / "prompt.md"
    prompt.write_text("# job 13-A\n", encoding="utf-8")
    return repo, prompt


def test_write_launch_writes_beside_the_prompt(cfg, meta_root, capsys, worker):
    repo, prompt = worker
    out = wl(meta_root, capsys, "--key", "abc-123", "--prompt", str(prompt), "--cwd", str(cfg.workspace_roots[0]),
             "--name", "ABC-123 · w 13-A", "--worktree", "abc-123-13a", "--note", "after 12-C commits ü",
             "--after", "12-C")
    path = prompt.parent / "prompt.md.launch.json"
    assert out["launch_file"] == str(path)
    launch = json.loads(path.read_text(encoding="utf-8"))
    assert set(launch) == {"version", "key", "cwd", "name", "promptPath", "worktree", "permissionMode", "createdAt",
                           "note", "after"}
    assert launch["key"] == "ABC-123" and launch["promptPath"] == str(prompt) and launch["version"] == 1
    assert launch["note"] == "after 12-C commits ü" and launch["after"] == "12-C"
    assert dt.datetime.fromisoformat(launch["createdAt"]).utcoffset() is not None
    words = shlex.split(out["launch_line"])
    assert words[:8] == ["cd", str(cfg.workspace_roots[0]), "&&", "claude", "-n", "ABC-123 · w 13-A", "-w", "abc-123-13a"]
    assert words[-1] == f"$(cat {prompt})"
    assert sorted(p.name for p in prompt.parent.iterdir()) == ["prompt.md", "prompt.md.launch.json"]


def test_write_launch_optional_fields_absent(cfg, meta_root, capsys, worker):
    _, prompt = worker
    out = wl(meta_root, capsys, "--key", "ABC-123", "--prompt", str(prompt), "--cwd", str(cfg.workspace_roots[0]),
             "--name", "ABC-123 · w 13-A")
    launch = json.loads(open(out["launch_file"], encoding="utf-8").read())
    assert "note" not in launch and "after" not in launch and "orchestrator" not in launch and launch["worktree"] is None


@pytest.mark.parametrize("orch", ["ABC-123 · orch", "ABC-123 · orch api", "ABC-123 · orch 2"])
def test_write_launch_names_its_orchestrator(cfg, meta_root, capsys, worker, orch):
    _, prompt = worker
    out = wl(meta_root, capsys, "--key", "ABC-123", "--prompt", str(prompt), "--cwd", str(cfg.workspace_roots[0]),
             "--name", "ABC-123 · w 13-A", "--orchestrator", orch)
    assert json.loads(open(out["launch_file"], encoding="utf-8").read())["orchestrator"] == orch


def test_write_launch_never_overwrites(cfg, meta_root, capsys, worker):
    _, prompt = worker
    args = ["--key", "ABC-123", "--prompt", str(prompt), "--cwd", str(cfg.workspace_roots[0]), "--name", "ABC-123 · w 13-A"]
    first = wl(meta_root, capsys, *args)
    before = open(first["launch_file"]).read()
    with pytest.raises(SystemExit):
        wl(meta_root, capsys, *args, "--note", "other")
    assert open(first["launch_file"]).read() == before


@pytest.mark.parametrize("bad", [
    {"--cwd": "/etc"},                                  # outside dev_root
    {"--name": "ABC-123 · w 13-A; rm -rf"},            # bad characters
    {"--name": "ABC-1 · w 13-A"},                       # another key's name
    {"--prompt": "PROMPT.missing"},                     # no such prompt
    {"--prompt": "DIR"},                                # a folder, not a file
    {"--key": "ABC-9999"},                              # not a registered project
    {"--note": "x" * 201},                              # note too long
    {"--note": "two\nlines"},
    {"--after": "12 C; x"},
    {"--worktree": "Bad Name"},
    {"--permission-mode": "bypassPermissions"},
    {"--orchestrator": "ABC-1 · orch"},                 # another key's orchestrator
    {"--orchestrator": "ABC-123 · orch API"},           # not a label
    {"--orchestrator": "ABC-123 · w 13-A"},             # not an orchestrator
    {"--orchestrator": "ABC-123 · orch "},
])
def test_write_launch_refuses(cfg, meta_root, capsys, worker, bad):
    _, prompt = worker
    args = {"--key": "ABC-123", "--prompt": str(prompt), "--cwd": str(cfg.workspace_roots[0]), "--name": "ABC-123 · w 13-A"}
    for k, v in bad.items():
        args[k] = {"PROMPT.missing": str(prompt) + ".missing", "DIR": str(prompt.parent)}.get(v, v)
    if bad.get("--key") == "ABC-9999":
        args["--name"] = "ABC-9999 · w 1"
    with pytest.raises(SystemExit):
        wl(meta_root, capsys, *[x for kv in args.items() for x in kv])
    assert not (prompt.parent / "prompt.md.launch.json").exists()


def test_write_launch_note_at_the_limit(cfg, meta_root, capsys, worker):
    _, prompt = worker
    out = wl(meta_root, capsys, "--key", "ABC-123", "--prompt", str(prompt), "--cwd", str(cfg.workspace_roots[0]),
             "--name", "ABC-123 · w 13-A", "--note", "n" * 200)
    assert json.loads(open(out["launch_file"]).read())["note"] == "n" * 200
