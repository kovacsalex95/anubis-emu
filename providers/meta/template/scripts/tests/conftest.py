"""Fixtures: a throw-away META root with its own config.toml. Nothing touches the real ~/.claude or runs claude."""

import json
import sys
from pathlib import Path

import pytest

SCRIPTS = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(SCRIPTS))

import metalib as ml  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def write_project(root: Path, key: str, status: str, repos=(), branches=(), resources=(), people=(), **extra):
    proj = {"key": key, "title": f"title {key}", "jira": [key], "status": status, "since": "2026-12-01",
            "size": "medium", "docs": "", "orchestrator_session": "", "waiting_on": [], "next_step": "",
            "priority": 0, **extra}
    lines = []
    for k, v in proj.items():
        if k == "since":
            lines.append(f"since = {v}")
        else:
            lines.append(f"{k} = {json.dumps(v, ensure_ascii=False)}")
    lines.append("[touches]")
    for k, v in (("repos", repos), ("branches", branches), ("resources", resources), ("people", people)):
        lines.append(f"{k} = {json.dumps(list(v), ensure_ascii=False)}")
    d = root / "projects" / key
    d.mkdir(parents=True, exist_ok=True)
    (d / "project.toml").write_text("\n".join(lines) + "\n", encoding="utf-8")


@pytest.fixture
def meta_root(tmp_path):
    root = tmp_path / "meta"
    dev = tmp_path / "dev"
    plans = tmp_path / "plans"
    for p in (root / "projects", root / "inbox", root / "state", dev, plans):
        p.mkdir(parents=True)
    agents = (FIXTURES / "agents.json").read_text().replace("/DEV", str(dev)).replace("/META", str(root))
    (tmp_path / "agents.json").write_text(agents)
    (root / "config.toml").write_text(f'''
[capacity]
max_active_projects = 2
[paths]
workspace_roots = ["{dev}"]
events_dir = "{tmp_path / 'events'}"
plans_root = "{plans}"
[sources]
agents_cmd = ["cat", "{tmp_path / 'agents.json'}"]
[shared_resources]
staging = "the shared staging stack"
ci = "CI budget"
[resource_kinds]
e1 = "block"
ci = "warn"
''')
    return root


@pytest.fixture
def cfg(meta_root):
    return ml.Config.load(meta_root / "config.toml")


@pytest.fixture
def add_project(meta_root):
    def _add(key, status, **kw):
        write_project(meta_root, key, status, **kw)
    return _add
