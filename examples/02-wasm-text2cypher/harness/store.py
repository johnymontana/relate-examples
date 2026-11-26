"""harness/store.py: the native twin of harness/store.mjs. It runs the same load plan on native Relate
into a fresh `.rl` bundle and must reproduce the WASM store's counts and content digest.

    uv run --project ../.. python -I harness/store.py --plan out/store-plan.json --wasm out/store-wasm.json \\
        --work work --out out

Reads store-plan.json and store-wasm.json (written by harness/store.mjs), the tables the plan names,
and manifest.json. Writes OUT/store-native.txt (byte-stable: no paths, timings or ids) and the bundle
WORK/companies.rl. The bundle is built as WORK/companies.building.rl and renamed only once the whole
plan ran and every check passed (the counts, the digest against WASM's, the changes and their
undoing), so a `companies.rl` is always a complete, verified store (the file's completion marker); a
stopped or failed build leaves only the `.building.rl`, which the next run deletes.

The twin of web/load.js runPlan (`run_plan`) and of harness/store.mjs digest() (`digest`): change
each pair together. Tables are read with the csv module (RFC 4180; the twin refuses any `\\r` when
records end with `\\n`, as web/csv.js refuses one outside a quoted cell). A difference from WASM
prints `PIN: ...` on stderr and exits 1, after writing the report.

stdlib only, plus the repository's binding (`relate-db`, `import relate`).
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import os
import re
import struct
import sys
from pathlib import Path

import relate

EX = Path(__file__).resolve().parents[1]
PLAN_FORMAT = 1
MISSING = object()
failed = False


TWIN_PLAN = ("CREATE (:A {x: 1})", "CREATE (:A {x: 2})")
TWIN_READ = "MATCH (n:A) RETURN n.x AS x ORDER BY x"


def pin(what: str) -> None:
    global failed
    failed = True
    print(f"PIN: {what}", file=sys.stderr)


class LoadError(Exception):
    pass


def yes(b: bool) -> str:
    return "yes" if b else "NO"


# ---- the plan's runner (twin of web/load.js runPlan) ----------------------------------------------


def py_pattern(p: str) -> str:
    """A JavaScript pattern as Python reads it: a final `$` matches at the very end only (as in JS)."""
    return p[:-1] + r"\Z" if p.endswith("$") and not p.endswith("\\$") else p


def convert(text: str, typ: str, cells: dict, missing: str):
    """web/load.js convertCell."""
    if text == missing:
        return MISSING
    rule = cells.get(typ, {})
    pat = rule.get("pattern")
    if pat is not None and not re.search(py_pattern(pat), text):
        raise LoadError(f"{json.dumps(text)} is not a valid {typ} cell ({pat})")
    if typ in ("STRING", "DATE", "ZONED DATETIME"):
        return text
    if typ == "INTEGER":
        v = int(text)
        if abs(v) > 2**53 - 1:
            raise LoadError(f"{json.dumps(text)} is not an INTEGER JSON carries exactly")
        return v
    if typ == "FLOAT":
        v = float(text)
        if not math.isfinite(v):
            raise LoadError(f"{json.dumps(text)} is not a finite FLOAT")
        if (v == 0 and math.copysign(1, v) < 0) or (v == int(v) and abs(v) >= 2**63):
            raise LoadError(f"{json.dumps(text)}: a FLOAT JSON cannot carry exactly")
        return v
    if typ == "BOOLEAN":
        if text == rule["true_text"]:
            return True
        if text == rule["false_text"]:
            return False
        raise LoadError(f"{json.dumps(text)} is neither {rule['true_text']} nor {rule['false_text']}")
    if typ == "POINT":
        m = re.search(py_pattern(rule["pattern"]), text)
        p = {}
        for i, g in enumerate(rule["groups"]):
            try:
                p[g] = float(m.group(i + 1))
            except ValueError:
                raise LoadError(f"{json.dumps(text)}: {g} is not a number") from None
            if not math.isfinite(p[g]):
                raise LoadError(f"{json.dumps(text)}: {g} is not a number")
        p["crs"] = rule["crs"]
        return p
    if typ == "LIST<STRING>":
        return text.split(rule["delimiter"])
    raise LoadError(f"no cell encoding for {typ}")


def step_rows(step: dict, plan: dict, read_file) -> list[dict]:
    """web/load.js stepRows: the file read, parsed, checked and converted."""
    raw = read_file(step["file"])
    text = raw.decode("utf-8")  # strict, as TextDecoder({fatal: true})
    if not plan["csv"]["bom"] and text.startswith("﻿"):
        raise LoadError(f"{step['file']}: a byte-order mark, and the document says bom: false")
    if plan["csv"]["lineEnd"] == "\n" and "\r" in text:
        raise LoadError(f"{step['file']}: a \\r, and records end with \\n")
    records = list(csv.reader(io.StringIO(text, newline=""), strict=True))
    header = records[0] if records else []
    if header != step["header"]:
        raise LoadError(f"{step['file']}: the header is {','.join(header)}, the table declares {','.join(step['header'])}")
    index = {h: i for i, h in enumerate(header)}
    key_at = [index[k] for k in step["primaryKey"]]
    keys = set()
    rows = []
    for r, cells in enumerate(records[1:], start=1):
        if len(cells) != len(header):
            raise LoadError(f"{step['file']} row {r}: {len(cells)} cells, the header has {len(header)}")
        key = "\0".join(cells[i] for i in key_at)
        if key in keys:
            raise LoadError(f"{step['file']} row {r}: the primary key ({', '.join(step['primaryKey'])}) repeats an earlier row's")
        keys.add(key)
        row: dict = {}
        for v in step["values"]:
            try:
                value = convert(cells[index[v["column"]]], v["type"], plan["cells"], plan["csv"]["missing"])
            except (LoadError, ValueError) as e:
                raise LoadError(f"{step['file']} row {r} column {v['column']}: {e}") from None
            if value is MISSING:
                if not v["nullable"]:
                    raise LoadError(f"{step['file']} row {r} column {v['column']}: empty, and the column is not nullable")
                continue
            if len(v["at"]) == 1:
                row[v["at"][0]] = value
            else:
                row.setdefault(v["at"][0], {})[v["at"][1]] = value
        rows.append(row)
    vec = step.get("vectors")
    if vec:
        data = read_file(vec["file"])
        dim = vec["dimension"]
        if len(data) != len(rows) * dim * 4:
            raise LoadError(f"{vec['file']}: {len(data)} bytes, {len(rows)} rows of {dim} float32 need {len(rows) * dim * 4}")
        fmt = f"<{dim}f"
        for r, row in enumerate(rows):
            v = list(struct.unpack_from(fmt, data, r * dim * 4))
            if not all(math.isfinite(x) for x in v):
                raise LoadError(f"{vec['file']} row {r + 1}: a coordinate is not finite")
            a = vec["at"]
            if len(a) == 1:
                row[a[0]] = v
            else:
                row.setdefault(a[0], {})[a[1]] = v
    return rows


def run_plan(plan: dict, execute, read_file) -> dict:
    """web/load.js runPlan: every step's effect checked; raises LoadError on the first that fails."""
    if plan.get("format") != PLAN_FORMAT:
        raise LoadError(f"plan format {plan.get('format')}, this runner reads {PLAN_FORMAT}")
    loaded: dict[str, int] = {}
    steps, counts = [], []

    def one(statement: str):
        rows, _ = execute(statement, None)
        return rows[0]["n"] if rows else None

    for s in plan["steps"]:
        kind = s["kind"]
        rep = {"id": s["id"], "kind": kind, "phase": s["phase"]}
        if kind == "check":
            n = one(s["statement"])
            if n != s["expect"]:
                raise LoadError(f"{s['id']}: {n}, not {s['expect']}")
        elif kind == "schema":
            _, stats = execute(s["statement"], None)
            for k, v in (s.get("effect") or {}).items():
                if stats.get(k, 0) != v:
                    raise LoadError(f"{s['id']}: {k} {stats.get(k, 0)}, not {v}: {s['statement']}")
        elif kind == "readback":
            rows, _ = execute(s["statement"], None)
            if not rows or rows[0]["s"] != s["expect"]:
                raise LoadError(f"{s['id']}: the engine's graph type is not the derived one")
        elif kind == "count":
            expected = sum(loaded.get(i, 0) for i in s["of"])
            got = one(s["statement"])
            counts.append({"id": s["id"], "expected": expected, "got": got})
            if got != expected:
                raise LoadError(f"{s['id']}: {got} in the store, {expected} rows loaded")
        else:
            rows = step_rows(s, plan, read_file)
            batches = 0
            for at in range(0, len(rows), s["batch"]):
                part = rows[at:at + s["batch"]]
                _, stats = execute(s["statement"], {"rows": part})
                if stats.get(s["stat"], 0) != len(part):
                    raise LoadError(f"{s['id']}: rows {at + 1}-{at + len(part)}: {s['stat']} {stats.get(s['stat'], 0)}, not {len(part)}")
                batches += 1
            loaded[s["id"]] = len(rows)
            rep.update(table=s["table"], rows=len(rows), batches=batches)
        steps.append(rep)
    return {"complete": True, "steps": steps, "counts": counts,
            "nodes": one("MATCH (n) RETURN count(n) AS n"), "relationships": one("MATCH ()-[r]->() RETURN count(r) AS n")}


# ---- the content digest (twin of harness/store.mjs digest; NOTES D12) -------------------------------


def _utf8(s: str) -> bytes:
    return s.encode("utf-8")


def digest(sections: list[dict], query) -> dict:
    out = {}
    h = hashlib.sha256()
    for s in sections:
        lines = []
        for row in query(s["cypher"]):
            vals = []
            for i in range(s["cols"]):
                v = row.get(f"c{i}")
                if i in s["sorted"] and isinstance(v, list):
                    v = sorted(v, key=_utf8)
                vals.append(v)
            lines.append(json.dumps(vals, ensure_ascii=False, separators=(",", ":")))  # == JSON.stringify here
        lines.sort(key=_utf8)
        sh = hashlib.sha256("\n".join(lines).encode("utf-8")).hexdigest()
        out[s["tag"]] = {"rows": len(lines), "sha256": sh}
        h.update(f"{s['tag']}\n{sh}\n".encode("utf-8"))
    return {"sha256": h.hexdigest(), "sections": out}


def digest_lines(d: dict) -> list[str]:
    return [f"sha256 {d['sha256']}"] + [f"  {t:<22} {v['rows']:>6} rows  {v['sha256'][:16]}" for t, v in d["sections"].items()]


# ---- main --------------------------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--plan", required=True, help="store-plan.json from harness/store.mjs")
    ap.add_argument("--wasm", required=True, help="store-wasm.json from harness/store.mjs")
    ap.add_argument("--work", required=True, help="the directory for companies.rl")
    ap.add_argument("--out", required=True, help="the directory for store-native.txt")
    a = ap.parse_args()
    spec = json.loads(Path(a.plan).read_text(encoding="utf-8"))
    wasm = json.loads(Path(a.wasm).read_text(encoding="utf-8"))
    plan = spec["plan"]
    if relate.__version__ != spec["relate"]:
        print(f"store.py: FAIL: the binding is Relate {relate.__version__}, the plan was made on {spec['relate']}", file=sys.stderr)
        return 1
    data = (EX / spec["document"]).parent / plan["directory"]
    manifest = json.loads((data / spec["manifest"]).read_text(encoding="utf-8"))
    work = Path(a.work)
    out = Path(a.out)
    work.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    final = work / "companies.rl"
    building = work / "companies.building.rl"
    for p in (final, building):
        if p.exists():
            p.unlink()

    L = [f"# The companies store on native Relate {relate.__version__} (harness/store.py), from the WASM run's plan", ""]
    conn = relate.connect(str(building))

    def execute(statement, params):
        cur = conn.execute(statement, params) if params is not None else conn.execute(statement)
        return cur.fetchall(), dict(cur.stats or {})

    def query(cypher):
        return conn.execute(cypher).fetchall()

    try:
        report = run_plan(plan, execute, lambda name: (data / name).read_bytes())
    except LoadError as e:
        conn.close()
        print(f"store.py: FAIL: the load: {e}", file=sys.stderr)
        return 1
    L.append(f"plan: {len(plan['steps'])} steps, batches of {plan['batch']} rows: complete")
    loaded = [s for s in report["steps"] if "rows" in s]
    rows_ok = all(manifest["tables"][next(x for x in plan["steps"] if x["id"] == s["id"])["file"]]["rows"] == s["rows"] for s in loaded)
    L.append(f"rows per table equal to manifest.json: {yes(rows_ok)} ({len(loaded)} tables, {sum(s['rows'] for s in loaded)} rows)")
    if not rows_ok:
        pin("rows per table differ from manifest.json")

    # counts, in harness/store.mjs's words
    T = manifest["totals"]
    lines = [f"nodes {report['nodes']} (manifest {T['nodeCount']}), relationships {report['relationships']} (manifest {T['relationshipCount']})"]
    for c in report["counts"]:
        name = c["id"].removeprefix("count ")
        label = re.fullmatch(r"\(:(.+)\)", name)
        typ = re.fullmatch(r"\[:(.+)\]", name)
        if label and label.group(1) in manifest["sharedLabels"]:
            want = sum(t["rows"] for t in manifest["tables"].values() if t["kind"] == "label" and t["label"] == label.group(1))
        elif label:
            want = T["nodes"][label.group(1)]
        else:
            want = T["relationships"][typ.group(1)]
        ok = c["got"] == want == c["expected"]
        lines.append(f"{name} {c['got']} (manifest {want}){'' if ok else ' DIFFERENT'}")
    same_counts = lines == wasm["counts"]
    if not same_counts:
        pin("the native counts differ from WASM's (store-wasm.json)")
    L += ["", "## The store: nodes and relationships per label and type (as harness/store.mjs prints them)", "", *lines]
    L.append(f"=> the same lines as WASM's: {yes(same_counts)}")

    D = digest(spec["digest"], query)
    same = D["sha256"] == wasm["digest"]["sha256"]
    if not same:
        diff = [t for t in D["sections"] if D["sections"][t] != wasm["digest"]["sections"].get(t)]
        pin(f"the native content digest differs from WASM's in {', '.join(diff)}")
    L += ["", "## The content digest", "", *digest_lines(D), f"=> equal to the WASM store's: {yes(same)}"]

    L += ["", "## The same changes as on WASM: each moves the digest, to the same value as on WASM", ""]
    for m in spec["mutations"]:
        conn.execute(m["apply"])
        d = digest(spec["digest"], query)
        conn.execute(m["undo"])
        changed = [t for t in D["sections"] if D["sections"][t]["sha256"] != d["sections"][t]["sha256"]]
        ok = d["sha256"] != D["sha256"] and changed == m["changes"] and d["sha256"] == wasm["mutations"].get(m["id"])
        if not ok:
            pin(f"the native digest after {m['id']} (changed: {', '.join(changed) or 'nothing'}) is not WASM's")
        L.append(f"{'ok' if ok else 'DIFFERENT'}  {m['id']}: changes {', '.join(changed) or 'nothing'}  {d['sha256'][:16]}")
    back = digest(spec["digest"], query)
    if back["sha256"] != D["sha256"]:
        pin("the native store does not come back to its digest after every change is undone")
    L.append(f"every change undone: the digest is the loaded store's again: {yes(back['sha256'] == D['sha256'])}")

    conn.close()
    if failed:
        # the rename is the completion marker: a store that failed a check stays companies.building.rl
        (out / "store-native.txt").write_text("\n".join(L) + "\n", encoding="utf-8")
        print(f"store.py: wrote store-native.txt; {building.name} not renamed (PIN failures)", file=sys.stderr)
        return 1
    os.replace(building, final)
    ro = relate.connect(str(final), read_only=True)
    reopened = digest(spec["digest"], lambda c: ro.execute(c).fetchall())
    ro.close()
    if reopened["sha256"] != D["sha256"]:
        pin("companies.rl, reopened read-only, does not have the loaded store's digest")
    L += ["", "## The bundle", "", f"companies.rl closed, renamed into place and reopened read-only: the same digest: {yes(reopened['sha256'] == D['sha256'])}"]

    # P22's second half, on a plan small enough to build twice: the same rows, other bytes
    twin = []
    for name in ("twin-a.rl", "twin-b.rl"):
        t = work / name
        if t.exists():
            t.unlink()
        c = relate.connect(str(t))
        for statement in TWIN_PLAN:
            c.execute(statement)
        c.close()
        r = relate.connect(str(t), read_only=True)
        twin.append((r.execute(TWIN_READ).fetchall(), t.read_bytes()))
        r.close()
        t.unlink()
    same_rows, same_bytes = twin[0][0] == twin[1][0], twin[0][1] == twin[1][1]
    if not same_rows or same_bytes:
        pin(f"P22 changed: two builds of one plan give {'other rows' if not same_rows else 'the same rows'} and {'the same bytes' if same_bytes else 'other bytes'}")
    L.append(f"two builds of one two-statement plan, each closed and reopened read-only: the same rows: {yes(same_rows)}; different bytes: {yes(not same_bytes)} (NOTES.md P22: a bundle's bytes are not a content address, so the digest above is)")

    (out / "store-native.txt").write_text("\n".join(L) + "\n", encoding="utf-8")
    print(f"store.py: wrote store-native.txt and {final.name}{' (with PIN failures)' if failed else ''}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
