"""Compare the offline four-note exercise with the original Git trees, without a checkout."""
import argparse
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from relate_markdown_examples import adr
from relate_markdown_examples.store import query, run, version

MIGRATION = "2517a16d2c8193111ca14069dfefc52d5cc1a336"
CORRECTION = "ca8e72b57a97984cf911e9dfe91fb3f9d365e868"


def snapshot(repo, revision, dest, names=None):
    def git(*args):
        return subprocess.check_output(["git", "-C", repo, *args])

    paths = git("ls-tree", "-r", "--name-only", revision, "--", "docs/adr/").decode().splitlines()
    paths = [p for p in paths if p.endswith(".md") and (names is None or Path(p).stem in names)]
    # Read the pinned blobs in one process. Only these notes enter the temporary vault.
    data = subprocess.check_output(
        ["git", "-C", repo, "cat-file", "--batch"],
        input="".join(f"{revision}:{p}\n" for p in paths).encode(),
    )
    (dest / "adr").mkdir(parents=True)
    offset = 0
    for path in paths:
        line = data.index(b"\n", offset)
        size = int(data[offset:line].split()[-1])
        (dest / "adr" / Path(path).name).write_bytes(data[line + 1:line + 1 + size])
        offset = line + size + 2


def compare(repo, root):
    summary = {}
    release = json.loads((adr.REPORT / "report.json").read_text())["chronology"]
    for label, rev in [("Nov 19", MIGRATION), ("Dec 1", CORRECTION)]:
        dest = root / label
        snapshot(repo, rev, dest)
        rows = run(dest, query(3, "chronology"))
        summary[label] = {"paths": len(rows), "later": sum(r["timing"] == "later" for r in rows)}
    summary["release"] = {"paths": len(release), "later": sum(r["timing"] == "later" for r in release)}
    if not all(r in rows for r in release if r["timing"] == "later"):
        raise ValueError("A later replacement in the release is missing on Dec 1")
    # Unrelated files in the parent contain invalid YAML. Isolate the four files.
    sample = adr.history_notes()
    dest = root / "before"
    snapshot(repo, CORRECTION + "^", dest, sample)
    original = adr.extract(dest)
    for props in original.values():
        for field in ("REFERENCES", "SUPERSEDES"):
            props[field] = [target for target in props[field] if target in sample]
    if original != sample:
        raise ValueError("The offline exercise differs from the four historical records")
    statement = query(3, "omitted")
    before = run(dest, statement)
    note = next((dest / "adr").glob("0144-*.md"))
    note.write_text(note.read_text().replace("status: proposed", "status: superseded", 1))
    result = {"before": before, "after": run(dest, statement)}
    if result != adr.replay(root / "compact"):
        raise ValueError("The historical experiment differs from the offline replay")
    return {**summary, "four_files": result}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("repo", type=Path, help="Relate Git repository containing both commits and their parents")
    args = parser.parse_args()
    print(version())
    with TemporaryDirectory() as temp:
        print(json.dumps(compare(args.repo, Path(temp)), indent=2))
