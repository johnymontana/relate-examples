import json
import shutil
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
EXAMPLES = ROOT / "examples"


def folder(number):
    return next(EXAMPLES.glob(f"{number:02}-*"))


def version():
    if not shutil.which("relate"):
        raise SystemExit("Install Relate 1.7.0 from https://relatedb.ai/docs/ first.")
    actual = subprocess.check_output(["relate", "--version"], text=True).splitlines()[0]
    if actual != "Relate v1.7.0":
        raise SystemExit(f"Expected Relate v1.7.0, found {actual}.")
    return actual


def run(path, statement, *, write=False, sections=False, params=None):
    """Read only by default. Bind all values as JSON, including numeric-looking IDs."""
    cmd = [
        "relate",
        "query",
        "-d",
        str(path),
        "--mode",
        "jsonl",
        "--max-rows",
        "0",
        "--timeout",
        "30s",
    ]
    if path.suffix != ".rl":
        cmd.extend(["--snapshot-format", "markdown"])
    if not write:
        cmd.append("--read-only")
    if sections:
        cmd.extend(["--markdown-body-properties", "body;Memory=instruction,evidence"])
    for key, value in (params or {}).items():
        cmd.extend(["--param", f"{key}={json.dumps(value)}"])
    result = subprocess.run(
        [*cmd, statement], text=True, capture_output=True, timeout=60
    )
    if result.returncode:
        raise RuntimeError(result.stderr or result.stdout)
    return [json.loads(line) for line in result.stdout.splitlines() if line.strip()]


def query(number, name):
    return (folder(number) / (name + ".cypher")).read_text(encoding="utf-8")


def files(path):
    return {
        p.relative_to(path).as_posix(): p.read_text(encoding="utf-8")
        for p in sorted(path.rglob("*.md"))
        if not p.name.startswith(".")
    }
