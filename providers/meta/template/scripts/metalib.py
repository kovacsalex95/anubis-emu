"""Shared helpers for META's scripts. Standard library only.

Everything takes a `Config`, built from a config.toml path; the repository root is the directory that holds it.
Tests build a Config from a temporary config.toml, so nothing here touches the real ~/.claude unless the real
config points there.

Paths (config [paths]): `workspace_roots` (the folders holding the repos; an old config's `dev_root` is read as a
one-item list), `plans_root`, and `events_dir` (Anubis's hook log, default: see `default_events_dir`; META's own
hook, scripts/events.py, writes to state/ and is read too).
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import re
import sys
import tomllib
from dataclasses import dataclass, field
from pathlib import Path

STATUSES = ("candidate", "planning", "ready", "running", "waiting", "parked", "done", "archived")
CLOSED = ("done", "archived")                         # never active, never a candidate; out of every list
INBOX_STATUSES = tuple(s for s in STATUSES if s != "archived")   # archiving is the user's (/close), not an inbox line
ACTIVE = ("planning", "running", "waiting")          # what a candidate is checked against
COUNTS_AGAINST_CAPACITY = ("planning", "running")
DEFAULT_ROOT = Path(__file__).resolve().parent.parent


def default_events_dir(platform: str = sys.platform, env: dict | None = None) -> Path:
    """Where Anubis's hook writes its events log: macOS `~/Library/Application Support/anubis-emu/events`; elsewhere
    (Linux, and Linux inside WSL) `$XDG_STATE_HOME/anubis-emu/events`, default `~/.local/state/anubis-emu/events`."""
    env = os.environ if env is None else env
    if platform == "darwin":
        return Path.home() / "Library" / "Application Support" / "anubis-emu" / "events"
    state = env.get("XDG_STATE_HOME") or ""
    base = Path(state) if state.startswith("/") else Path.home() / ".local" / "state"
    return base / "anubis-emu" / "events"

# The order of keys in project.toml. Unknown keys are kept, after these.
PROJECT_FIELDS = ("key", "title", "jira", "status", "since", "size", "docs", "orchestrator_sessions",
                  "waiting_on", "next_step", "priority")
ORCH_LABEL_RE = re.compile(r"^[a-z0-9-]{1,20}$")      # `<KEY> · orch <label>` (Anubis's)
TOUCHES_FIELDS = ("repos", "branches", "resources", "people")


@dataclass
class Config:
    root: Path
    data: dict = field(default_factory=dict)

    @classmethod
    def load(cls, path: str | os.PathLike | None = None) -> "Config":
        if path is None:
            path = os.environ.get("META_CONFIG") or DEFAULT_ROOT / "config.toml"
        path = Path(path).resolve()
        with open(path, "rb") as fh:
            data = tomllib.load(fh)
        return cls(root=path.parent, data=data)

    def get(self, section: str, key: str, default=None):
        return self.data.get(section, {}).get(key, default)

    @property
    def workspace_roots(self) -> list[Path]:
        """The work folders, in order. `workspace_roots` wins; an old config's `dev_root` is a one-item list."""
        roots = self.get("paths", "workspace_roots")
        if roots is None:
            old = self.get("paths", "dev_root")
            roots = [old] if old else []
        if isinstance(roots, str):
            roots = [roots]
        out: list[Path] = []
        for r in roots:
            if isinstance(r, str) and r.strip():
                p = Path(r).expanduser()
                if p.is_absolute() and p not in out:
                    out.append(p)
        return out

    def under_roots(self, path: str | os.PathLike) -> Path | None:
        """The root a path lies under (by real path; the deepest one when roots nest), or None."""
        best = None
        for root in self.workspace_roots:
            if _under(str(path), root) and (best is None or len(root.resolve().parts) > len(best.resolve().parts)):
                best = root
        return best

    @property
    def events_dir(self) -> Path:
        raw = self.get("paths", "events_dir")
        if not raw:
            return default_events_dir()
        p = Path(raw).expanduser()
        return p if p.is_absolute() else self.root / p

    @property
    def me_names(self) -> list[str]:
        """Names a `waiting_on` entry may start with to mean the user (besides me / you / the user)."""
        return [str(n) for n in self.get("me", "names", []) if str(n).strip()]

    @property
    def plans_root(self) -> Path:
        return Path(self.get("paths", "plans_root", str(Path.home() / ".claude" / "plans"))).expanduser()

    @property
    def max_active(self) -> int:
        return int(self.get("capacity", "max_active_projects", 3))

    @property
    def agents_cmd(self) -> list[str]:
        return list(self.get("sources", "agents_cmd", ["claude", "agents", "--json"]))

    @property
    def projects_dir(self) -> Path:
        return self.root / "projects"

    @property
    def inbox_dir(self) -> Path:
        return self.root / "inbox"

    @property
    def state_dir(self) -> Path:
        return self.root / "state"

    @property
    def journal_dir(self) -> Path:
        return self.root / "journal"

    def resource_kind(self, name: str) -> str:
        """block for mutable resources, warn for budget ones. Unknown resources block (the safe side)."""
        return self.get("resource_kinds", name, "block")

    def repo_path(self, repo: str) -> Path:
        """An absolute repo stays; a name is looked up under each root in order (the first that has it, else the
        first root). With no root, the name is returned as it is (it will not exist)."""
        p = Path(repo)
        if p.is_absolute():
            return p
        roots = self.workspace_roots
        for root in roots:
            if (root / repo).exists():
                return root / repo
        return roots[0] / repo if roots else p


# ---------------------------------------------------------------- projects

def orchestrator_sessions(proj: dict) -> list[str]:
    """The project's orchestrator sessions, the first (main) one first. An older project.toml holds one
    `orchestrator_session`; it is read as a one-item list."""
    raw = proj.get("orchestrator_sessions")
    if not isinstance(raw, list) or not raw:
        one = proj.get("orchestrator_session")
        raw = [one] if isinstance(one, str) else []
    out: list[str] = []
    for s in raw:
        s = str(s).strip()
        if s and s not in out:
            out.append(s)
    return out


def orch_session_name(key: str, label: str | None = None) -> str:
    """`KEY · orch`, or `KEY · orch <label>` for a further orchestrator."""
    return f"{key} · orch {label}" if label else f"{key} · orch"


def load_project(path: Path) -> dict:
    with open(path, "rb") as fh:
        proj = tomllib.load(fh)
    # one list, whatever the file's age: the next write stores only the list
    proj["orchestrator_sessions"] = orchestrator_sessions(proj)
    proj.pop("orchestrator_session", None)
    proj.setdefault("key", path.parent.name)
    proj.setdefault("status", "candidate")
    touches = proj.setdefault("touches", {})
    for f in TOUCHES_FIELDS:
        touches.setdefault(f, [])
    for f in ("jira", "waiting_on"):
        proj.setdefault(f, [])
    proj.setdefault("priority", 0)
    return proj


def load_projects(cfg: Config, errors: list | None = None) -> dict[str, dict]:
    out: dict[str, dict] = {}
    if not cfg.projects_dir.is_dir():
        return out
    for path in sorted(cfg.projects_dir.glob("*/project.toml")):
        try:
            proj = load_project(path)
        except Exception as exc:  # a broken file is an error entry, not a crash
            if errors is not None:
                errors.append({"source": str(path), "error": f"{type(exc).__name__}: {exc}"})
            continue
        out[proj["key"]] = proj
    return out


def has_touches(proj: dict | None) -> bool:
    return bool(proj and proj.get("touches", {}).get("repos"))


def _toml_value(v) -> str:
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, (_dt.date, _dt.datetime)):
        return v.isoformat()
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, (list, tuple)):
        return "[" + ", ".join(_toml_value(x) for x in v) + "]"
    raise TypeError(f"cannot write {type(v).__name__} to TOML")


def dump_project(proj: dict) -> str:
    lines = []
    keys = [k for k in PROJECT_FIELDS if k in proj] + \
           [k for k in proj if k not in PROJECT_FIELDS and not isinstance(proj[k], dict)]
    for k in keys:
        lines.append(f"{k} = {_toml_value(proj[k])}")
    for table in [k for k in proj if isinstance(proj[k], dict)]:
        lines.append("")
        lines.append(f"[{table}]")
        sub = proj[table]
        order = [k for k in TOUCHES_FIELDS if k in sub] if table == "touches" else []
        order += [k for k in sub if k not in order]
        for k in order:
            lines.append(f"{k} = {_toml_value(sub[k])}")
    return "\n".join(lines) + "\n"


def write_project(cfg: Config, proj: dict) -> Path:
    path = cfg.projects_dir / proj["key"] / "project.toml"
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".toml.tmp")
    tmp.write_text(dump_project(proj), encoding="utf-8")
    tomllib.loads(tmp.read_text(encoding="utf-8"))  # never write a file that does not parse back
    tmp.replace(path)
    return path


def norm_key(key: str) -> str:
    """ABC-123 stays; abc-123 -> ABC-123; nojira-Foo -> NOJIRA-foo (the slug is lower case)."""
    key = key.strip()
    if key.upper().startswith("NOJIRA-"):
        return "NOJIRA-" + key[len("NOJIRA-"):].lower()
    return key.upper()


def plans_dir_for(cfg: Config, key: str) -> Path:
    """ABC-123 -> plans_root/ABC-123; NOJIRA-side-tool -> plans_root/no-jira/side-tool."""
    if key.upper().startswith("NOJIRA-"):
        return cfg.plans_root / "no-jira" / key[len("NOJIRA-"):]
    return cfg.plans_root / key


# ---------------------------------------------------------------- notes, inbox, journal

INBOX_RE = re.compile(r"^-\s*(\d{4}-\d{2}-\d{2})\s+(\d{1,2}:\d{2})\s*·\s*([a-z]+)\s*·\s*(.+?)\s*$")


def parse_inbox_line(line: str) -> dict:
    m = INBOX_RE.match(line.strip())
    if not m:
        return {"raw": line.rstrip("\n"), "valid": False}
    date, time, status, text = m.groups()
    return {"date": date, "time": time, "status": status, "text": text,
            "valid": status in INBOX_STATUSES, "raw": line.rstrip("\n")}


def inbox_lines(cfg: Config, key: str) -> list[str]:
    path = cfg.inbox_dir / f"{key}.md"
    if not path.is_file():
        return []
    return [ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.strip().startswith("-")]


def read_cursor(cfg: Config) -> dict[str, int]:
    path = cfg.state_dir / "inbox-cursor.json"
    try:
        return {k: int(v) for k, v in json.loads(path.read_text(encoding="utf-8")).items()}
    except (OSError, ValueError, AttributeError):
        return {}


def write_cursor(cfg: Config, cursor: dict[str, int]) -> None:
    cfg.state_dir.mkdir(parents=True, exist_ok=True)
    path = cfg.state_dir / "inbox-cursor.json"
    tmp = path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(cursor, indent=1, sort_keys=True), encoding="utf-8")
    tmp.replace(path)


def new_inbox(cfg: Config, key: str, cursor: dict[str, int] | None = None) -> tuple[list[dict], int]:
    """The inbox lines past the cursor, and the total count (the value to ack)."""
    cursor = read_cursor(cfg) if cursor is None else cursor
    lines = inbox_lines(cfg, key)
    seen = cursor.get(key, 0)
    if seen > len(lines):   # the file shrank (someone edited it): show everything again
        seen = 0
    return [parse_inbox_line(ln) for ln in lines[seen:]], len(lines)


def notes_tail(cfg: Config, key: str, n: int = 3) -> list[str]:
    path = cfg.projects_dir / key / "notes.md"
    if not path.is_file():
        return []
    lines = [ln for ln in path.read_text(encoding="utf-8").splitlines() if ln.startswith("- ")]
    return lines[:n]   # newest first


def now() -> _dt.datetime:
    return _dt.datetime.now().astimezone()


WEEKDAYS = ("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")


def append_journal(cfg: Config, kind: str, text: str, when: _dt.datetime | None = None) -> Path:
    when = when or now()
    path = cfg.journal_dir / f"{when:%Y-%m-%d}.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    if not path.exists():
        path.write_text(f"# {when:%Y-%m-%d} ({WEEKDAYS[when.weekday()]})\n", encoding="utf-8")
    with open(path, "a", encoding="utf-8") as fh:
        fh.write(f"- {when:%H:%M} · {kind} · {text}\n")
    return path


def prepend_note(cfg: Config, key: str, text: str, when: _dt.date | None = None) -> Path:
    when = when or now().date()
    path = cfg.projects_dir / key / "notes.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    head, body = f"# {key} — notes (newest first)\n", []
    if path.exists():
        lines = path.read_text(encoding="utf-8").splitlines()
        if lines and lines[0].startswith("#"):
            head, lines = lines[0] + "\n", lines[1:]
        body = [ln for ln in lines if ln.strip()]
    body.insert(0, f"- {when.isoformat()} · {text}")
    path.write_text(head + "\n" + "\n".join(body) + "\n", encoding="utf-8")
    return path


# ---------------------------------------------------------------- events

def read_events(cfg: Config, months: int = 2) -> list[dict]:
    """The events of the current and previous month(s), oldest first, from Anubis's log (`events_dir`) and
    META's own hook log (state/), whichever exist. Broken lines are skipped."""
    files = []
    for folder in dict.fromkeys((cfg.events_dir, cfg.state_dir)):
        files += sorted(folder.glob("events-*.jsonl"))[-months:]
    out = []
    for path in files:
        try:
            with open(path, encoding="utf-8", errors="replace") as fh:
                for line in fh:
                    try:
                        ev = json.loads(line)
                    except ValueError:
                        continue
                    if isinstance(ev, dict):
                        out.append(ev)
        except OSError:
            continue
    out.sort(key=lambda e: str(e.get("ts", "")))
    return out


def last_event_by_session(events: list[dict]) -> dict[str, dict]:
    last: dict[str, dict] = {}
    for ev in events:
        sid = ev.get("session_id")
        if sid:
            last[sid] = ev
    return last


NEEDS_YOU_TYPES = ("permission_prompt", "idle_prompt")


def needs_you(last_event: dict | None, status: str | None = None) -> bool:
    if status == "waiting":       # `claude agents` says so while a permission prompt is open (2.1.335)
        return True
    if not last_event or status == "busy":
        return False
    return last_event.get("event") == "Notification" and last_event.get("notification_type") in NEEDS_YOU_TYPES


# ---------------------------------------------------------------- sessions -> projects

def key_from_name(name: str | None, keys) -> str | None:
    if not name:
        return None
    head = re.split(r"\s*·\s*|\s+", name.strip(), maxsplit=1)[0].upper()
    for k in keys:
        if head == k.upper():
            return k
    return None


def _under(path: str, root: Path) -> bool:
    try:
        Path(path).resolve().relative_to(root.resolve())
        return True
    except (ValueError, OSError):
        return False


def map_session(cfg: Config, session: dict, projects: dict[str, dict]) -> dict:
    """{'project': KEY|None, 'by': 'name'|'cwd'|'meta'|None, 'candidates': [...]}"""
    name, cwd = session.get("name"), session.get("cwd") or ""
    if (name or "").strip().upper() == "META" or (cwd and _under(cwd, cfg.root)):
        return {"project": None, "by": "meta", "candidates": []}
    key = key_from_name(name, projects.keys())
    if key:
        return {"project": key, "by": "name", "candidates": []}
    matches = []
    for k, p in projects.items():
        if p.get("status") not in ACTIVE:   # only an active project has sessions; a candidate's repos prove nothing
            continue
        paths = [cfg.repo_path(r) for r in p["touches"].get("repos", [])]
        if p.get("docs"):
            paths.append(Path(p["docs"]))
        if cwd and any(_under(cwd, rp) for rp in paths):
            matches.append(k)
    if len(matches) == 1:
        return {"project": matches[0], "by": "cwd", "candidates": []}
    return {"project": None, "by": None, "candidates": matches}


def session_touches_repo(cfg: Config, session: dict, repo: str) -> bool:
    cwd = session.get("cwd") or ""
    return bool(cwd) and _under(cwd, cfg.repo_path(repo))
