"""harness/questions.py: the native twin of harness/questions.mjs's third part. Every gold query of
data/questions.json runs on a companies store built natively, opened read-only, and must return the rows
it returned on WASM. run.sh gives it the file the site offers (dist/database.json names it; NOTES D58);
harness/store.py's work/companies.rl is the same content.

    uv run --project ../.. python -I harness/questions.py --rows out/questions-rows.json \\
        --store dist/assets/companies-database-<hash>/companies.rl --out out

Reads questions-rows.json (written by harness/questions.mjs: per question its columns, its rows and
their digest, and the parameters it ran with), data/questions.json (the gold queries) and, for a news
question, data/embeddings.json (the vector of its search_text, keyed by the SHA-256 of the text) or
the stand-in chunk's stored embedding. Writes OUT/questions-native.txt (byte-stable: no paths or
timings). A question whose rows differ from WASM's prints `PIN: ...` on stderr, and the run exits 1
after writing the report.

The digest is questions.mjs's: the first 16 hex digits of the SHA-256 of JSON.stringify([columns,
...rows]), each row its values in column order, numbers as JavaScript prints them (`js_json`), so
36000000000.0 counts as 36000000000. The binding gives a DATE as datetime.date, which the WASM
envelope gives as its ISO text (NOTES P31): it is compared as that text.

stdlib only, plus the repository's binding (`relate-db`, `import relate`). Every statement passed to
execute() is a gold query read from the file, or a constant here; values travel as parameters.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import math
import sys
from pathlib import Path

import relate

EX = Path(__file__).resolve().parents[1]
STAND_IN = "MATCH (c:Chunk {id: $id}) RETURN c.embedding AS v"
failed = False


def pin(what: str) -> None:
    global failed
    failed = True
    print(f"PIN: {what}", file=sys.stderr)


def yes(b: bool) -> str:
    return "yes" if b else "NO"


def js_number(v: float) -> str:
    """A float as JavaScript's Number.prototype.toString prints it (the shortest round trip)."""
    if not math.isfinite(v):
        return "null"  # JSON.stringify's
    if v == 0:
        return "0"
    sign = "-" if v < 0 else ""
    s = repr(abs(v))
    mant, _, exp = s.partition("e")
    whole, _, frac = mant.partition(".")
    digits = (whole + frac).lstrip("0")
    # the value is 0.<digits> * 10**n
    n = len(whole.lstrip("0")) if whole.lstrip("0") else -(len(frac) - len(frac.lstrip("0")))
    n += int(exp or 0)
    digits = digits.rstrip("0") or "0"
    k = len(digits)
    if k <= n <= 21:
        return sign + digits + "0" * (n - k)
    if 0 < n <= 21:
        return sign + digits[:n] + "." + digits[n:]
    if -6 < n <= 0:
        return sign + "0." + "0" * (-n) + digits
    e = n - 1
    es = f"e{'+' if e >= 0 else '-'}{abs(e)}"
    return sign + (digits if k == 1 else digits[0] + "." + digits[1:]) + es


def plain(v):
    """A native value as the WASM envelope carries it."""
    if isinstance(v, (datetime.datetime, datetime.date, datetime.time)):
        return v.isoformat()
    if isinstance(v, list):
        return [plain(x) for x in v]
    if isinstance(v, dict):
        return {k: plain(x) for k, x in v.items()}
    return v


def js_json(v) -> str:
    """JSON.stringify of a plain value."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return js_number(v)
    if isinstance(v, str):
        return json.dumps(v, ensure_ascii=False)
    if isinstance(v, list):
        return "[" + ",".join(js_json(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + js_json(x) for k, x in v.items()) + "}"
    raise TypeError(f"no JSON form for {type(v).__name__}")


def digest(columns: list[str], rows: list[list]) -> str:
    text = js_json([columns, *rows])
    return hashlib.sha256(text.encode("utf-8")).hexdigest()[:16]


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--rows", required=True, help="questions-rows.json from harness/questions.mjs")
    ap.add_argument("--store", required=True, help="a native companies.rl (the shipped one, or harness/store.py's)")
    ap.add_argument("--out", required=True, help="the directory for questions-native.txt")
    a = ap.parse_args()
    wasm = json.loads(Path(a.rows).read_text(encoding="utf-8"))
    if relate.__version__ != wasm["relate"]:
        print(f"questions.py: FAIL: the binding is Relate {relate.__version__}, the rows were made on {wasm['relate']}", file=sys.stderr)
        return 1
    questions = {q["id"]: q for q in json.loads((EX / "data/questions.json").read_text(encoding="utf-8"))["questions"]}
    emb = json.loads((EX / "data/embeddings.json").read_text(encoding="utf-8"))
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)

    L = [f"# The gold queries on native Relate {relate.__version__} (harness/questions.py), against the WASM run's rows", ""]
    conn = relate.connect(a.store, read_only=True)
    same = 0
    for w in wasm["questions"]:
        q = questions.get(w["id"])
        if q is None:
            pin(f"{w['id']}: in questions-rows.json, not in data/questions.json")
            continue
        params = None
        sv = w["parameters"].get("search_vector")
        if sv is not None and "search_text" in sv:
            key = hashlib.sha256(sv["search_text"].encode("utf-8")).hexdigest()
            vec = emb["vectors"].get(key)
            if vec is None:
                pin(f"{w['id']}: data/embeddings.json has no vector for {json.dumps(sv['search_text'])} (node harness/embed.mjs)")
                continue
            params = {"search_vector": vec}
        elif sv is not None:
            got = conn.execute(STAND_IN, {"id": sv["stand_in_chunk"]}).fetchall()
            if not got:
                pin(f"{w['id']}: the stand-in chunk {sv['stand_in_chunk']} is not in the store")
                continue
            v = got[0].get("v")
            params = {"search_vector": list(getattr(v, "values", v))}
        try:
            cur = conn.execute(q["gold"], params) if params is not None else conn.execute(q["gold"])
            records = cur.fetchall()
        except Exception as e:  # noqa: BLE001 - the engine's error is the finding
            pin(f"{w['id']}: the gold query fails natively: {str(e).splitlines()[0]}")
            L.append(f"FAILED  {w['id']}")
            continue
        columns = w["columns"]
        rows = [[plain(r.get(c)) for c in columns] for r in records]
        d = digest(columns, rows)
        ok = d == w["digest"] and len(rows) == len(w["rows"])
        if ok:
            same += 1
        else:
            pin(f"{w['id']}: native rows differ from WASM's ({len(rows)} rows, digest {d}; WASM {len(w['rows'])} rows, {w['digest']})")
        n = len(rows)
        L.append(f"{'ok' if ok else 'DIFFERENT'}  {w['id']}  {n:>3} row{' ' if n == 1 else 's'}  {d}")
    conn.close()
    L += ["", f"the same rows as WASM, in the same order: {same} of {len(wasm['questions'])} questions"]
    L.append(f"$search_vector: {wasm['search_vector']}")
    missing = sorted(set(questions) - {w["id"] for w in wasm["questions"]})
    if missing:
        pin(f"questions with no WASM rows: {', '.join(missing)}")
    L.append(f"every question of data/questions.json compared: {yes(not missing)}")
    (out / "questions-native.txt").write_text("\n".join(L) + "\n", encoding="utf-8")
    print(f"questions.py: wrote questions-native.txt{' (with PIN failures)' if failed else ''}", file=sys.stderr)
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
