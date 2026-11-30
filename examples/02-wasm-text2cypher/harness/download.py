"""harness/download.py: the database file the site offers (NOTES D58), as a visitor gets it. It reads the
manifest the build wrote beside the page (dist/database.json), opens the file it names read-only with the
binding and with the relate CLI, and must find the WASM store's content digest and the reference answers.

    uv run --project ../.. python -I harness/download.py --dist dist --plan out/store-plan.json \\
        --wasm out/store-wasm.json --rows out/questions-rows.json --docview out/docview.json --out out

Reads dist/database.json and the files it names; store-plan.json and store-wasm.json (harness/store.mjs:
the digest's sections and the WASM store's digest); questions-rows.json (harness/questions.mjs: each
reference query's rows on WASM); docview.json (harness/docview.mjs: the commands the page shows, from
web/database.js openCommands); data/tables/manifest.json and data/SOURCE.md. Writes OUT/download.txt
(byte-stable: no paths, sizes, timings or ids that a build changes). The rest of the reference queries run
on the same file in harness/questions.py. A check that fails prints `PIN: ...` on stderr and exits 1, after
writing the report.

The CLI runs each command as the page shows it, split as a POSIX shell splits it, in the file's directory,
with the output mode made explicit (`--mode jsonl` after `relate`) and RELATE_AGENT_MODE=0 (AGENTS.md).

stdlib only, plus the repository's binding (`relate-db`, `import relate`) and the relate CLI on PATH.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shlex
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import relate

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))  # -I leaves the script's directory off sys.path; store.py is the digest's twin

from store import digest, digest_lines  # noqa: E402

EX = HERE.parent
DIR_RE = re.compile(r"^assets/companies-database-([0-9a-f]{12})/$")
# The engine's earlier product name (AGENTS.md, "Names"): no tracked file may hold it, so it is matched by its
# length and its sha-256, and never written here. A published file must not hold it either.
OLD_NAME_SHA256 = "e48b4b186c316ac789a362ce390d061245b6fb1eae45bef6803b86b6d95fa76f"
OLD_NAME_LEN = 10
WRITE = "CREATE (:DownloadCheck)"
failed = False


def pin(what: str) -> None:
    global failed
    failed = True
    print(f"PIN: {what}", file=sys.stderr)


def check(ok: bool, what: str) -> str:
    if not ok:
        pin(what)
    return "yes" if ok else "NO"


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with p.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def holds_old_name(p: Path) -> bool:
    """Any run of letters, of any case, that holds the earlier name: every window of its length, hashed."""
    data = p.read_bytes().lower()
    for m in re.finditer(rb"[a-z]{%d,}" % OLD_NAME_LEN, data):
        run = m.group()
        for i in range(len(run) - OLD_NAME_LEN + 1):
            if hashlib.sha256(run[i:i + OLD_NAME_LEN]).hexdigest() == OLD_NAME_SHA256:
                return True
    return False


def listing(d: Path) -> list[str]:
    return sorted(x.name for x in d.iterdir())


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--dist", required=True, help="the built page (npm run build), with database.json")
    ap.add_argument("--plan", required=True, help="store-plan.json from harness/store.mjs")
    ap.add_argument("--wasm", required=True, help="store-wasm.json from harness/store.mjs")
    ap.add_argument("--rows", required=True, help="questions-rows.json from harness/questions.mjs")
    ap.add_argument("--docview", required=True, help="docview.json from harness/docview.mjs")
    ap.add_argument("--out", required=True, help="the directory for download.txt")
    a = ap.parse_args()
    dist = Path(a.dist)
    spec = json.loads(Path(a.plan).read_text(encoding="utf-8"))
    wasm = json.loads(Path(a.wasm).read_text(encoding="utf-8"))
    rows = {q["id"]: q for q in json.loads(Path(a.rows).read_text(encoding="utf-8"))["questions"]}
    page = json.loads(Path(a.docview).read_text(encoding="utf-8"))["database"]
    tables = json.loads((EX / "data/tables/manifest.json").read_text(encoding="utf-8"))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    L = [f"# The database file the site offers, on native Relate {relate.__version__} (harness/download.py)", ""]

    def finish() -> int:
        (out / "download.txt").write_text("\n".join(L) + "\n", encoding="utf-8")
        print(f"download.py: wrote download.txt{' (with PIN failures)' if failed else ''}", file=sys.stderr)
        return 1 if failed else 0

    # ---- what the build shipped ---------------------------------------------------------------------
    L += ["## What the build shipped (database.json, beside the page)", ""]
    mpath = dist / "database.json"
    if not mpath.is_file():
        pin("dist/database.json is missing: the build shipped no database file (npm run build with the relate-db binding)")
        L.append("database.json: missing")
        return finish()
    m = json.loads(mpath.read_text(encoding="utf-8"))
    d = m.get("contentDigest", "")
    folder, _, name = m.get("file", "").rpartition("/")
    dm = DIR_RE.match(f"{folder}/")
    L.append(f"format {m.get('format')}; {m.get('file')}; engine Relate {m.get('relate')}; snapshot {m.get('snapshot')}")
    L.append(f"the file sits in the directory its content digest names, as {m.get('name')}: "
             f"{check(bool(dm) and d.startswith(dm.group(1) if dm else '-') and name == m.get('name') == 'companies.rl', 'the manifest does not name the file by its digest')}")
    f = dist / m["file"]
    fdir = f.parent
    L.append(f"its directory holds {', '.join(listing(fdir)) if fdir.is_dir() else 'nothing'}, nothing else and no name starting with \".\": "
             f"{check(fdir.is_dir() and listing(fdir) == ['SOURCE.md', 'companies.rl'], 'the database directory holds something else')}")
    st = f.lstat() if f.exists() else None
    regular = st is not None and stat.S_ISREG(st.st_mode)
    L.append(f"one regular file, not a link, that everyone may read (mode {oct(st.st_mode & 0o777)[2:] if st else '-'}): "
             f"{check(regular and (st.st_mode & 0o777) == 0o644, 'the file is not a regular file of mode 644')}")
    if not regular:
        return finish()
    L.append(f"its size is the manifest's: {check(st.st_size == m.get('bytes'), 'the size differs from the manifest')}")
    L.append(f"SOURCE.md beside it is data/SOURCE.md, byte for byte, and the manifest's notes: "
             f"{check((fdir / 'SOURCE.md').read_bytes() == (EX / 'data/SOURCE.md').read_bytes() and m.get('source', {}).get('notes') == f'{folder}/SOURCE.md', 'SOURCE.md beside the file is not data/SOURCE.md')}")
    T = tables["totals"]
    same_data = (m.get("snapshot") == tables["source"]["fetchedAt"][:10] and m.get("nodes") == T["nodeCount"]
                 and m.get("relationships") == T["relationshipCount"] and m.get("source", {}).get("name") == tables["source"]["name"])
    L.append(f"its snapshot, nodes ({m.get('nodes')}) and relationships ({m.get('relationships')}) are data/tables/manifest.json's: "
             f"{check(same_data, 'the manifest describes other data than data/tables/manifest.json')}")
    L.append(f"its engine is the binding's, Relate {relate.__version__}: {check(m.get('relate') == relate.__version__, 'the manifest names another engine')}")
    L.append(f"the engine's earlier product name is nowhere in its bytes (AGENTS.md, \"Names\"): {check(not holds_old_name(f), 'the file holds the earlier product name')}")

    # ---- opened read-only with the binding --------------------------------------------------------------
    L += ["", "## Opened read-only with the binding", ""]
    before = sha256(f)
    conn = relate.connect(str(f), read_only=True)
    D = digest(spec["digest"], lambda c: conn.execute(c).fetchall())
    counts = conn.execute("MATCH (n) RETURN count(n) AS n").fetchall()[0]["n"], conn.execute("MATCH ()-[r]->() RETURN count(r) AS n").fetchall()[0]["n"]
    try:
        conn.execute(WRITE)
        refused = "accepted"
    except Exception as e:  # noqa: BLE001 - the engine's refusal is the finding
        refused = str(e).splitlines()[0]
    conn.close()
    L.append("the content digest (NOTES D12) of the file:")
    L += digest_lines(D)[:1]
    L.append(f"=> the WASM store's (store-wasm.json) and the manifest's: {check(D['sha256'] == wasm['digest']['sha256'] == d, "the file does not have the WASM store's digest")}")
    if D["sha256"] != wasm["digest"]["sha256"]:
        diff = [t for t in D["sections"] if D["sections"][t] != wasm["digest"]["sections"].get(t)]
        pin(f"the shipped file differs from the WASM store in {', '.join(diff)}")
    L.append(f"{counts[0]} nodes and {counts[1]} relationships, the manifest's: {check(counts == (m.get('nodes'), m.get('relationships')), 'the counts differ from the manifest')}")
    L.append(f"a write is refused: {check('WriteOnReadOnlyAccessDatabase' in refused, f'a write on the read-only file: {refused}')} ({refused.split(':')[1].strip() if ':' in refused else refused})")
    L.append(f"its bytes after the read-only open are the bytes before (sha-256): {check(sha256(f) == before, 'opening the file read-only changed it')}")

    # ---- the page's commands, with the CLI --------------------------------------------------------------
    L += ["", "## The commands the page shows, with the relate CLI, in the file's directory", ""]
    cli = shutil.which("relate")
    if cli is None:
        pin("no relate CLI on PATH (AGENTS.md setup)")
        L.append("no relate CLI on PATH")
        return finish()
    env = {**os.environ, "RELATE_AGENT_MODE": "0", "RELATE_MAX_ROWS": "0", "RELATE_TELEMETRY": "off"}
    files_before = listing(fdir)
    for c in page["commands"]:
        argv = shlex.split(c["text"])
        L.append(f"$ {c['text']}")
        if argv[0] != "relate":
            pin(f"{c['id']}: the command does not start with relate")
            continue
        run = [cli, *argv[1:]]
        if c["id"] == "query":
            run = [cli, "--mode", "jsonl", *argv[1:]]
        r = subprocess.run(run, cwd=fdir, env=env, capture_output=True, text=True, timeout=300)
        if c["id"] == "version":
            line = r.stdout.splitlines()[0] if r.stdout else ""
            L.append(f"  exit {r.returncode}; its first line: {line}: {check(r.returncode == 0 and line == f'Relate v{relate.__version__}', "relate --version is not the binding's release")}")
        elif c["id"] == "info":
            got = {k: int(v) for k, v in re.findall(r"^(nodes|relationships|indexes|constraints)\b[^:\n]*:\s*(\d+)\s*$", r.stdout, re.M)}
            L.append(f"  exit {r.returncode}; it reports {got.get('nodes')} nodes, {got.get('relationships')} relationships, {got.get('indexes')} indexes and {got.get('constraints')} constraints: "
                     f"{check(r.returncode == 0 and got.get('nodes') == counts[0] and got.get('relationships') == counts[1] and bool(got.get('indexes')) and bool(got.get('constraints')), 'relate info does not report the counts')}")
        else:
            w = rows.get(c.get("question", ""))
            try:
                got = [json.loads(x) for x in r.stdout.splitlines() if x.strip()]
            except ValueError:
                got = None
            want = [dict(zip(w["columns"], row)) for row in w["rows"]] if w else None
            L.append(f"  (run with --mode jsonl) exit {r.returncode}; {len(got or [])} row{'' if len(got or []) == 1 else 's'}: {json.dumps(got, ensure_ascii=False) if got and len(got) <= 3 else '…'}")
            L.append(f"  the rows {c.get('question')}'s reference query returned on WASM (questions-rows.json): "
                     f"{check(r.returncode == 0 and got is not None and got == want, f"the page's query on the CLI: exit {r.returncode}, {r.stderr.strip()[:200]}")}")
    L.append(f"after the commands, the file's bytes are the bytes before and its directory holds nothing new: "
             f"{check(sha256(f) == before and listing(fdir) == files_before, 'the CLI changed the file or its directory')}")
    return finish()


if __name__ == "__main__":
    raise SystemExit(main())
