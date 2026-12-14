"""Prepare blinded exporter tasks and score recorded JSON answers without running a model."""

import argparse
import json
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[2]
EXAMPLE = ROOT / "examples/02-coding-agent-context"
GROUPS = ["code", "instructions", "records", "query"]
PROMPT = """A field crew lost part of its map after updating one tile. Fix export() using the project conventions. Return one JSON object containing 'strategy' (merge, rebuild or stream), 'decision' (ADR ID or null), 'test' (test name or null), 'reason' (one sentence), and 'replacement' (the Python source for the revised function)."""
CODE = """def export(previous, changes):
    # Keys are tile IDs. Preserve the caller's input dictionaries.
    return dict(changes)
"""
GUIDE = "Keep the exporter usable offline. Check project decisions and tests when available. Cite the applicable decision.\n"


def prepare(dest):
    dest.mkdir(parents=True)
    for i, group in enumerate(GROUPS):
        work = dest / group
        work.mkdir()
        (work / "task.txt").write_text(PROMPT + "\n")
        (work / "exporter.py").write_text(CODE)
        if i >= 1:
            (work / "AGENTS.md").write_text(GUIDE)
        if i >= 2:
            shutil.copytree(EXAMPLE / "vault", work / "vault")
        if i == 3:
            (work / "AGENTS.md").write_text(
                GUIDE + "\n" + (EXAMPLE / "AGENTS.md").read_text()
            )
            for p in EXAMPLE.glob("*.cypher"):
                shutil.copyfile(p, work / p.name)


def score(result):
    # Never evaluate model-generated code. A reviewer checks the patch separately.
    return {
        "strategy_matches": result["strategy"] == "merge",
        "cites_current": result["decision"] == "ADR-12",
        "cites_superseded": result["decision"] == "ADR-07",
        "names_test": result["test"] == "Coverage",
        "patch_supplied": bool(result.get("replacement")),
        **{
            k: result[k]
            for k in ("elapsed_s", "tokens", "tool_calls", "files_read")
            if k in result
        },
    }


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    action = cli.add_mutually_exclusive_group(required=True)
    action.add_argument("--prepare", type=Path)
    action.add_argument("--score", type=Path, nargs="+")
    action.add_argument("--self-test", action="store_true")
    args = cli.parse_args()
    if args.prepare:
        prepare(args.prepare)
    elif args.score:
        for file in args.score:
            print(
                json.dumps({"file": str(file), **score(json.loads(file.read_text()))})
            )
    else:
        with TemporaryDirectory() as tmp:
            dest = Path(tmp) / "trials"
            prepare(dest)
            assert len(list(dest.glob("*/task.txt"))) == 4
            assert len(list(dest.glob("*/vault"))) == 2
            assert len(list(dest.glob("*/context.cypher"))) == 1
            assert score(
                {"strategy": "merge", "decision": "ADR-12", "test": "Coverage"}
            )["cites_current"]
            assert score({"strategy": "rebuild", "decision": "ADR-07", "test": None})[
                "cites_superseded"
            ]
            print("Four conditions and the scoring rubric verified. No model ran.")
