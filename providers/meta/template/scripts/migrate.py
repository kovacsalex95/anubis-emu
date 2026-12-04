#!/usr/bin/env python3
"""An instance's migration steps, run once after an upgrade has copied the template's code over the instance.

    python3 scripts/migrate.py --from N [--config PATH]

N is the instance's version before the upgrade (its old `.meta-version`; an instance without one is version 1).
Every step from N+1 up to this template's version runs in order. A step changes data files (config.toml) only in
the smallest way, keeps comments, and is safe to run twice. Prints one line per change.

Versions:
  2  [paths] dev_root = "X"  →  workspace_roots = ["X"]   (Anubis's several work folders)
  3  no data step: project.toml's `orchestrator_session` is read as `orchestrator_sessions` (several orchestrators)
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from pathlib import Path

HERE = Path(__file__).resolve().parent
VERSION_FILE = HERE.parent / ".meta-version"


def template_version() -> int:
    return int(VERSION_FILE.read_text(encoding="utf-8").strip())


def step_2(config: Path) -> list[str]:
    if not config.is_file():
        return []
    text = config.read_text(encoding="utf-8")
    data = tomllib.loads(text)
    paths = data.get("paths", {})
    if "workspace_roots" in paths or not isinstance(paths.get("dev_root"), str):
        return []
    line_re = re.compile(r'^(\s*)dev_root\s*=\s*("(?:[^"\\]|\\.)*"|\'[^\']*\')(.*)$', re.MULTILINE)
    m = line_re.search(text)
    if not m:
        return [f"{config.name}: dev_root not on one line; set workspace_roots by hand"]
    new = f'{m.group(1)}workspace_roots = [{json.dumps(paths["dev_root"], ensure_ascii=False)}]{m.group(3)}'
    out = text[:m.start()] + new + text[m.end():]
    tomllib.loads(out)   # never write a config that does not parse
    tmp = config.with_suffix(".toml.tmp")
    tmp.write_text(out, encoding="utf-8")
    tmp.replace(config)
    return [f"{config.name}: dev_root → workspace_roots = [{paths['dev_root']}]"]


STEPS = {2: step_2}


def migrate(config: Path, from_version: int) -> list[str]:
    done = []
    for v in range(from_version + 1, template_version() + 1):
        step = STEPS.get(v)
        if step:
            done += step(config)
    return done


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="run an instance's migration steps")
    ap.add_argument("--from", dest="from_version", type=int, required=True)
    ap.add_argument("--config")
    a = ap.parse_args(argv)
    config = Path(a.config) if a.config else HERE.parent / "config.toml"
    for line in migrate(config, a.from_version):
        print(line)
    return 0


if __name__ == "__main__":
    sys.exit(main())
