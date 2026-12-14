"""Run one or all of the ten Markdown recipes. Uses only disposable working directories."""

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from . import adr, hybrid, memory
from .project import project
from .store import folder, query, run, version


def example(n, work):
    home = folder(n)
    vault = home / "vault"
    out = work / "vault"
    if n == 1:
        shutil.copytree(vault, out)

        def stale():
            return run(out, query(1, "stale"))

        before = stale()
        queue = out / "Decision/queue.md"
        original = queue.read_text()
        queue.write_text(original.replace("status: superseded", "status: accepted"))
        inconsistent = {k: run(out, query(1, k)) for k in ("targets", "stale", "inconsistent")}
        queue.write_text(original)
        path = out / "Runbook/retry.md"
        path.write_text(path.read_text().replace("Decision/queue", "Decision/outbox"))
        after = stale()
        audit = shutil.copytree(vault, work / "audit")
        shutil.copytree(home / "audit", audit, dirs_exist_ok=True)
        checks = {name: run(audit, query(1, name)) for name in ("stale", "missing", "targets")}
        bundle = work / "copy.rl"
        converted = work / "converted"
        for src, dest, codec in [
            (out, bundle, "parquet"),
            (bundle, converted, "markdown"),
        ]:
            subprocess.run(
                ["relate", "clone", "--to-snapshot-format", codec, str(src), str(dest)],
                check=True,
                capture_output=True,
                text=True,
            )
        edges = "MATCH (a)-[r]->(b) RETURN a.name AS src,type(r) AS edge,b.name AS dest ORDER BY src LIMIT 10"
        return {"before": before, "after": after, "audit": checks, "queue_still_accepted": inconsistent, "roundtrip": run(converted, edges)}
    if n == 2:
        return {
            "context": run(
                vault, query(n, "context"), params={"component": "Exporter"}
            ),
            "untested": run(vault, query(n, "untested")),
            "alternatives": run(vault, query(n, "alternatives")),
        }
    if n == 3:
        return {**adr.summary(adr.analyze()), "december_1": adr.replay(out)}
    if n == 4:
        return memory.lifecycle(out)
    if n == 5:
        result = {}
        for mode in ["claude", "openclaw", "basic"]:
            source = home / mode
            # The Claude-style example deliberately uses a different descriptive name.
            try:
                direct = run(source, "MATCH (n) RETURN count(n) AS notes")
                direct += run(source, "MATCH ()-[r]->() RETURN count(r) AS edges")
            except RuntimeError as exc:
                if mode != "claude" or "does not match its filename" not in str(exc):
                    raise
                direct = "Expected key mismatch between name and filename"
            project(mode, source, work / mode)
            result[mode] = {
                "direct": direct,
                "projected": run(work / mode, query(n, "links")),
            }
        return result
    if n == 6:
        source = home / "acme_retail"
        project("okf", source, out)
        return {
            "notes": run(source, "MATCH (a) RETURN count(a) AS notes"),
            "native": run(source, "MATCH ()-[r]->() RETURN count(r) AS edges"),
            "policies": run(source, query(6, "sources")),
            "edges": run(
                out,
                "MATCH ()-[r]->() RETURN type(r) AS edge, count(*) AS n ORDER BY edge LIMIT 10",
            ),
            "shared": run(out, query(6, "shared")),
            "retired": run(out, query(6, "retired")),
        }
    if n == 7:
        project("obsidian", home / "notes", out)
        return {name: run(out, query(7, name)) for name in ("closures", "backlinks")}
    if n == 8:
        shutil.copytree(vault, out)

        def citations():
            return {**run(out, query(8, "counts"))[0], "pairs": run(out, query(8, "sources"))}

        before = citations()
        report = out / "Report/Valley.md"
        report.write_text(report.read_text().replace("Source/Bulletin", "Source/Interview"))
        return {"before": before, "after": citations()}
    if n == 9:
        return hybrid.lifecycle(work)
    if n == 10:
        if not shutil.which("node") or int(subprocess.check_output(
            ["node", "-p", "process.versions.node.split('.')[0]"], text=True
        )) < 22:
            return "Use Node 22+ for this check, or open https://johnymontana.github.io/relate-examples/04-markdown/playground/"
        return subprocess.check_output(
            ["node", str(home / "demo.mjs")], text=True
        ).splitlines()
    raise ValueError(n)


NAMES = [
    "fundamentals",
    "context",
    "adrs",
    "memory",
    "adapters",
    "okf",
    "obsidian",
    "provenance",
    "hybrid",
    "browser",
]


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    group = cli.add_mutually_exclusive_group()
    group.add_argument("--all", action="store_true")
    group.add_argument("--example", help="Number or name: " + ", ".join(NAMES))
    args = cli.parse_args()
    print(version())
    selection = args.example
    if not args.all and not selection and sys.stdin.isatty():
        for i, name in enumerate(NAMES, 1):
            print(f"  {i:02}  {name}")
        selection = input("Number, name or Enter for all > ").strip()
    if selection and selection != "all":
        try:
            n = int(selection) if selection.isdecimal() else NAMES.index(selection) + 1
            if n < 1 or n > 10:
                raise ValueError
        except ValueError:
            cli.error("Choose 1–10 or " + ", ".join(NAMES))
        numbers = [n]
    else:
        numbers = range(1, 11)
    for n in numbers:
        print(f"\n{n:02}  {NAMES[n - 1]}")
        with TemporaryDirectory() as tmp:
            print(json.dumps(example(n, Path(tmp)), indent=2, ensure_ascii=False))
