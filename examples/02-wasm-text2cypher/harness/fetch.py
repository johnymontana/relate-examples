"""Example 02's one online step: a generous superset of the slice, copied from companies2 into Relate.

    source scripts/env.sh && uv run --group fetch python -I examples/02-wasm-text2cypher/harness/fetch.py

Run by hand from the repository root, online, in bash (scripts/env.sh is a bash script; from
another shell, wrap the line in `bash -c '...'`). Never by run.sh or CI: the `neo4j` driver is the
`fetch` dependency group (a plain `uv sync` does not install it), and the login comes from the
environment: EX02_NEO4J_URI (TLS: neo4j+s://), EX02_NEO4J_USER, EX02_NEO4J_PASSWORD and
EX02_NEO4J_DATABASE, which `scripts/env.sh` loads from the root `.env` without overriding shell
variables. The values are never printed, logged or stored. A missing variable stops the run at once.

What it writes: `.cache/ex02/companies2.rl`, a local Relate database shaped like the source (the same
labels, relationship types, directions and property names; the source's values, with Neo4j's dates,
date-times and the 384-d `embedding_sbert` turned into Relate's DATE, ZONED DATETIME and
VECTOR<FLOAT32>(384); patent dates, which the source stores as strings, stay strings), plus one
`(:Snapshot)` node. harness/export.py curates the final tables from it with Cypher, so tuning a cap
means re-running the export, never this fetch.

The superset is anchored on the top ANCHORS organizations by `importance` (ties by `uri`). It is
read with ordered, read-only queries (batches of anchors or keys, keyset paging on a key where a
whole label is taken), so a run is deterministic for a given source state. It is built into a
temporary path next to the target and renamed at the end; a failed run leaves the old file alone.

Never fetched, by projection (the server is asked for named properties only): email addresses, phone
numbers, image and logo URLs, social-media and data-aggregator links, traffic and remote scores,
the 1536-d vectors, and on a Person anything but `uri`, `name`, `summary`. See DROPPED.
"""

from __future__ import annotations

import datetime as _dt
import json
import os
import re
import sys
import time
from collections import defaultdict
from pathlib import Path

import relate
from neo4j import GraphDatabase, unit_of_work
from neo4j.exceptions import ClientError, DriverError, Neo4jError, ServiceUnavailable, SessionExpired, TransientError
from neo4j.time import Date as NeoDate
from neo4j.time import DateTime as NeoDateTime

ROOT = Path(__file__).resolve().parents[3]
TARGET = ROOT / ".cache" / "ex02" / "companies2.rl"

# The caps this run uses, written into the Snapshot node. Tuning one later is the export's job.
CAPS = {
    "anchors": 500,                       # organizations with `importance`, by importance desc, uri
    "batch": 25,                          # anchors (or keys) per source query
    "write_batch": 1000,                  # rows per UNWIND statement into Relate (chunks: 250)
    "stub_links_per_anchor_type_direction": 25,   # one-hop organizations outside the kept set
    "investors_per_round": 30,
    "in_city_per_anchor": 40,             # primary, then current, then cities where most organizations are, then city id
    "in_city_per_other_kept_org": 10,
    "filings_other_per_anchor": 30,       # latest by filingDate, beyond the annual and registration forms
    "filings_all_forms": ["10-K", "20-F", "40-F", "DEF 14A", "S-1"],
    "patents_per_anchor": 40,             # with details (patentNumber), by importance desc, uri
    "inventors_per_patent": 5,
    "examiners_per_patent": 2,
    "technologies_per_anchor": 60,        # ranked by the number of anchors using it, then name
    "articles_per_anchor": 16,            # English, dated, latest first
    "chunks_per_article": 6,              # lowest `index` first
}

# Per label: the key, and the properties kept, by how they are stored in Relate. `plain` goes in as
# is (string, integer, float, boolean, list of strings); `date`, `datetime` and `vector` are converted.
SPECS: dict[str, dict] = {
    "Organization": dict(key="uri", plain=[
        "allNames", "capitalizationCurrency", "capitalizationValue", "description", "foundingDatePrecision",
        "fullName", "homepageUri", "importance", "isAcquired", "isDissolved", "isNonProfit", "isPublic", "motto",
        "name", "nbEmployees", "revenueCurrency", "revenueValue", "stockExchange", "stockSymbol", "summary",
        "totalInvestmentCurrency", "totalInvestmentValue", "uri", "wikipediaUri", "yearlyRevenues"],
        date=["foundingDate", "ipoDate", "stockFromDate"]),
    "Person": dict(key="uri", plain=["uri", "name", "summary"]),
    "Investment": dict(key="id", plain=["id", "amount", "currency", "series"], date=["date"]),
    "SECFiling": dict(key="id", plain=["id", "documentUrl", "filingUrl", "formType"], date=["filingDate", "periodOfReport"]),
    "Patent": dict(key="uri", plain=[
        "uri", "name", "abstract", "applicationDate", "applicationNumber", "grantedDate", "importance",
        "patentNumber", "status"]),
    "CPCClass": dict(key="code", plain=["code", "name"]),
    "IPCClass": dict(key="code", plain=["code", "name"]),
    "Technology": dict(key="name", plain=["name", "categories"]),
    "Article": dict(key="uri", plain=["uri", "language", "pageUrl", "sentiment", "siteName", "title"], datetime=["date"]),
    "Chunk": dict(key="id", plain=["id", "index", "language", "sentiment", "siteName", "text", "tokenSize"],
                  datetime=["date"], vector=["embedding_sbert"]),
    "City": dict(key="id", plain=["id", "name", "latitude", "longitude", "postalCode"]),
    "Region": dict(key="uri", plain=["uri", "name"]),
    "Country": dict(key="uri", plain=["uri", "name"]),
    "IndustryCategory": dict(key="uri", plain=["uri", "name", "level", "isPrimary"]),
    "NAICSCode": dict(key="code", plain=["code", "name", "level"]),
}
VECTOR_DIM = 384

# What the source has and this fetch leaves out, per label (for the report; the projection never asks).
DROPPED = {
    "Organization": ["angellistUri", "crunchbaseUri", "emailAddresses", "facebookUri", "githubUri", "imageUrl",
                     "linkedInUri", "logoUrl", "monthlyTraffic", "monthlyTrafficGrowth", "phoneNumbers",
                     "remoteScore", "twitterUri"],
    "Person": ["imageUrl"],
    "Chunk": ["embedding_3_small"],
}

# Every relationship pattern the source has: (from label, type, to label) -> property names kept.
# `fetched` says how; the 30th, Chunk-NEXT-Chunk, is the reading order beside `index`.
EDGES: dict[tuple[str, str, str], list[str]] = {
    ("Organization", "HAS_INVESTMENT", "Investment"): [],
    ("Organization", "INVESTED_IN", "Investment"): [],
    ("Person", "INVESTED_IN", "Investment"): [],
    ("Organization", "HAS_SUBSIDIARY", "Organization"): [],
    ("Organization", "HAS_COMPETITOR", "Organization"): [],
    ("Organization", "HAS_SUPPLIER", "Organization"): [],
    ("Organization", "HAS_CUSTOMER", "Organization"): [],
    ("Organization", "HAS_PARTNER", "Organization"): [],
    ("Organization", "PREDECESSOR", "Organization"): [],
    ("Organization", "HAS_CEO", "Person"): [],
    ("Organization", "HAS_BOARD_MEMBER", "Person"): [],
    ("Organization", "FOUNDED_BY", "Person"): [],
    ("Organization", "IN_CITY", "City"): ["address", "isCurrent", "isPrimary", "street"],
    ("City", "IN_REGION", "Region"): [],
    ("City", "IN_COUNTRY", "Country"): [],
    ("Region", "IN_COUNTRY", "Country"): [],
    ("Organization", "HAS_CATEGORY", "IndustryCategory"): [],
    ("Organization", "CLASSIFIED_AS", "NAICSCode"): [],
    ("Organization", "FILED", "SECFiling"): [],
    ("Organization", "APPLIED_FOR", "Patent"): [],
    ("Organization", "ASSIGNED", "Patent"): [],
    ("Person", "INVENTED", "Patent"): [],
    ("Person", "EXAMINED", "Patent"): [],
    ("Patent", "CITES", "Patent"): [],
    ("Patent", "HAS_CPC_CLASS", "CPCClass"): [],
    ("Patent", "HAS_IPC_CLASS", "IPCClass"): [],
    ("Organization", "USES_TECHNOLOGY", "Technology"): [],
    ("Article", "MENTIONS", "Organization"): [],
    ("Article", "HAS_CHUNK", "Chunk"): [],
    ("Chunk", "NEXT", "Chunk"): [],
}
LINKS = ["HAS_SUBSIDIARY", "HAS_COMPETITOR", "HAS_SUPPLIER", "HAS_CUSTOMER", "HAS_PARTNER", "PREDECESSOR"]


_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def ident(name: str) -> str:
    """A label, relationship type, property name or constraint name, checked before it is put into
    Cypher (identifiers cannot be parameters; every value stays one). Returns it unchanged."""
    if not isinstance(name, str) or _IDENT.fullmatch(name) is None:
        raise ValueError(f"not a safe Cypher identifier: {name!r}")
    return name


def say(msg: str) -> None:
    print(f"fetch: {msg}", file=sys.stderr, flush=True)


def fail(msg: str) -> "None":
    print(f"fetch: FAIL: {msg}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def proj(label: str, var: str = "n") -> str:
    """A map projection naming exactly the kept properties, so nothing else leaves the server."""
    s = SPECS[label]
    names = s["plain"] + s.get("date", []) + s.get("datetime", []) + s.get("vector", [])
    return ident(var) + "{" + ", ".join("." + ident(n) for n in names) + "}"


def chunked(seq, n):
    for i in range(0, len(seq), n):
        yield seq[i:i + n]


class Source:
    """Read-only access to the Neo4j database, with retries on transient trouble."""

    def __init__(self) -> None:
        env = {}
        for name in ("EX02_NEO4J_URI", "EX02_NEO4J_USER", "EX02_NEO4J_PASSWORD", "EX02_NEO4J_DATABASE"):
            if not os.environ.get(name):
                fail(f"{name} is not set (put it in the root .env, or export it; scripts/env.sh loads the .env)")
            env[name] = os.environ[name]
        if not env["EX02_NEO4J_URI"].startswith(("neo4j+s://", "bolt+s://")):
            fail("EX02_NEO4J_URI must use TLS (neo4j+s:// or bolt+s://): the login is not sent over any other scheme")
        self.database = env["EX02_NEO4J_DATABASE"]
        self.driver = GraphDatabase.driver(env["EX02_NEO4J_URI"], auth=(env["EX02_NEO4J_USER"], env["EX02_NEO4J_PASSWORD"]))
        self.queries = 0

    def q(self, cypher: str, **params) -> list[dict]:
        delay = 2.0
        for attempt in range(1, 7):
            try:
                with self.driver.session(database=self.database) as session:
                    @unit_of_work(timeout=300)
                    def work(tx):
                        return [dict(r.items()) for r in tx.run(cypher, params)]
                    rows = session.execute_read(work)
                self.queries += 1
                return rows
            except (ServiceUnavailable, SessionExpired, TransientError, OSError) as e:
                err = f"{type(e).__name__}"
            except ClientError as e:
                if "TimedOut" not in str(getattr(e, "code", "")):
                    fail(f"the source refused a query ({e.code}): {str(e.message)[:300]}")
                err = "TransactionTimedOut"
            except Neo4jError as e:
                fail(f"the source failed a query ({e.code}): {str(e.message)[:300]}")
            except DriverError as e:
                err = type(e).__name__
            if attempt == 6:
                fail(f"a source query kept failing ({err}); stopped after {attempt} attempts")
            say(f"transient {err}; retry {attempt} in {delay:.0f}s")
            time.sleep(delay)
            delay *= 2
        raise AssertionError("unreachable")

    def close(self) -> None:
        self.driver.close()


def to_relate(value, what: str):
    """A plain value as the binding takes it. Temporal values must not reach here."""
    if isinstance(value, (NeoDate, NeoDateTime)):
        fail(f"{what} is a Neo4j temporal value but the spec lists it as plain")
    if isinstance(value, list):
        return [to_relate(v, what) for v in value]
    if isinstance(value, (str, int, float, bool)):
        return value
    fail(f"{what} has a value of type {type(value).__name__} the fetch does not know")


def row_for(label: str, props: dict) -> dict:
    spec = SPECS[label]
    row: dict = {"k": props[spec["key"]], "p": {}, "d": {}, "t": {}, "v": {}}
    for name in spec["plain"]:
        if props.get(name) is not None:
            row["p"][name] = to_relate(props[name], f"{label}.{name}")
    for name in spec.get("date", []):
        v = props.get(name)
        if v is not None:
            if not isinstance(v, NeoDate):
                fail(f"{label}.{name} is {type(v).__name__}, not a Neo4j Date")
            row["d"][name] = v.to_native().isoformat()
    for name in spec.get("datetime", []):
        v = props.get(name)
        if v is not None:
            if not isinstance(v, NeoDateTime) or v.tzinfo is None:
                fail(f"{label}.{name} is not a Neo4j DateTime with a zone")
            row["t"][name] = v.to_native().astimezone(_dt.timezone.utc).isoformat()
    for name in spec.get("vector", []):
        v = props.get(name)
        if v is not None:
            if not isinstance(v, list) or len(v) != VECTOR_DIM:
                fail(f"{label}.{name} is not a list of {VECTOR_DIM} numbers")
            row["v"][name] = [float(x) for x in v]
    return row


def node_statement(label: str) -> str:
    spec = SPECS[label]
    parts = [f"UNWIND $rows AS r MERGE (n:{ident(label)} {{{ident(spec['key'])}: r.k}}) SET n += r.p"]
    for name in map(ident, spec.get("date", [])):
        parts.append(f"SET n.{name} = CASE WHEN r.d.{name} IS NULL THEN n.{name} ELSE date(r.d.{name}) END")
    for name in map(ident, spec.get("datetime", [])):
        parts.append(f"SET n.{name} = CASE WHEN r.t.{name} IS NULL THEN n.{name} ELSE datetime(r.t.{name}) END")
    for name in map(ident, spec.get("vector", [])):
        parts.append(f"SET n.{name} = CASE WHEN r.v.{name} IS NULL THEN n.{name} ELSE vector(r.v.{name}, {int(VECTOR_DIM)}, FLOAT32) END")
    parts.append("RETURN count(n) AS n")
    return " ".join(parts)


def key_statement(label: str) -> str:
    """The KEY constraint on a label's key. DDL takes no parameters, so the names are checked."""
    name, key = ident(label.lower() + "_key"), ident(SPECS[label]["key"])
    return "CREATE CONSTRAINT " + name + " IF NOT EXISTS FOR (n:" + ident(label) + ") REQUIRE n." + key + " IS KEY"


# The verification counts take the label and the type as values, so nothing is put into their text.
COUNT_NODES = "MATCH (n) WHERE $label IN labels(n) RETURN count(n) AS n"
COUNT_EDGES = ("MATCH (a)-[x]->(b) WHERE type(x) = $type AND $from IN labels(a) AND $to IN labels(b) "
               "RETURN count(x) AS n")


class Stage:
    """The Relate database being built, and what has been written to it."""

    def __init__(self, path: Path) -> None:
        for p in (path, Path(str(path) + "-wal")):
            if p.exists():
                p.unlink() if p.is_file() else None
        self.path = path
        self.db = relate.connect(str(path))
        self.seen: dict[str, set] = defaultdict(set)
        self.edges: dict[tuple[str, str, str], dict] = defaultdict(dict)   # pattern -> {source relationship id: (from, to, props)}
        self.written_edges: dict[tuple[str, str, str], int] = {}
        for label in SPECS:
            self.db.execute(key_statement(label))
        self.db.execute("CREATE CONSTRAINT snapshot_key IF NOT EXISTS FOR (n:Snapshot) REQUIRE n.id IS KEY")
        self.statements = {label: node_statement(label) for label in SPECS}

    def nodes(self, label: str, props_list: list[dict]) -> int:
        """Write the nodes not seen yet; returns how many were new."""
        key = SPECS[label]["key"]
        rows = []
        for props in props_list:
            if props is None:
                continue
            k = props[key]
            if k in self.seen[label]:
                continue
            self.seen[label].add(k)
            rows.append(row_for(label, props))
        size = 250 if label == "Chunk" else CAPS["write_batch"]
        for batch in chunked(rows, size):
            got = list(self.db.execute(self.statements[label], {"rows": batch}))[0]["n"]
            if got != len(batch):
                fail(f"{label}: wrote {got} of {len(batch)} nodes")
        return len(rows)

    def edge(self, a: str, t: str, b: str, rid: str, f, to, props: dict | None = None) -> None:
        self.edges[(a, t, b)][rid] = (f, to, props or {})

    def write_edges(self) -> None:
        for (a, t, b), edges in sorted(self.edges.items()):
            ka, kb = SPECS[a]["key"], SPECS[b]["key"]
            names = EDGES[(a, t, b)]
            rows = []
            dangling = 0
            for rid in sorted(edges, key=lambda r: (edges[r][0], edges[r][1], r)):
                f, to, props = edges[rid]
                if f not in self.seen[a] or to not in self.seen[b]:
                    dangling += 1
                    continue
                rows.append({"f": f, "t": to, "p": {n: props[n] for n in names if props.get(n) is not None}})
            if dangling:
                fail(f"{a}-[:{t}]->{b}: {dangling} edges have an end that was not fetched (a bug in the fetch)")
            sets = " SET x += r.p" if names else ""
            stmt = (f"UNWIND $rows AS r MATCH (a:{ident(a)} {{{ident(ka)}: r.f}}) MATCH (b:{ident(b)} {{{ident(kb)}: r.t}}) "
                    f"CREATE (a)-[x:{ident(t)}]->(b){sets} RETURN count(x) AS n")
            total = 0
            for batch in chunked(rows, CAPS["write_batch"]):
                got = list(self.db.execute(stmt, {"rows": batch}))[0]["n"]
                if got != len(batch):
                    fail(f"{a}-[:{t}]->{b}: wrote {got} of {len(batch)} relationships")
                total += got
            self.written_edges[(a, t, b)] = total
            say(f"wrote {total:>7,} (:{a})-[:{t}]->(:{b})")


def main() -> int:
    started = time.time()
    src = Source()
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    partial = TARGET.with_name("companies2.partial.rl")
    stage = Stage(partial)
    N = CAPS["batch"]

    comp = src.q("CALL dbms.components() YIELD name, versions, edition RETURN name, versions[0] AS version, edition")[0]
    total_nodes = src.q("MATCH (n) RETURN count(n) AS n")[0]["n"]
    total_rels = src.q("MATCH ()-[r]->() RETURN count(r) AS n")[0]["n"]
    say(f"source: {comp['name']} {comp['version']} {comp['edition']}, database {src.database}: {total_nodes:,} nodes, {total_rels:,} relationships")

    # 1. Anchors.
    rows = src.q(f"MATCH (o:Organization) WHERE o.importance IS NOT NULL WITH o ORDER BY o.importance DESC, o.uri LIMIT $n RETURN {proj('Organization', 'o')} AS o", n=CAPS["anchors"])
    anchors = [r["o"]["uri"] for r in rows]
    if len(anchors) != CAPS["anchors"]:
        fail(f"only {len(anchors)} profiled organizations")
    stage.nodes("Organization", [r["o"] for r in rows])
    anchor_set = set(anchors)
    say(f"anchors: {len(anchors)}")

    # 2. Funding rounds and their investors.
    round_ids: list[str] = []
    for batch in chunked(anchors, N * 2):
        rows = src.q(
            f"UNWIND $u AS u MATCH (a:Organization {{uri: u}})-[h:HAS_INVESTMENT]->(i:Investment) "
            f"RETURN a.uri AS f, elementId(h) AS rid, {proj('Investment', 'i')} AS i ORDER BY f, i.date DESC, i.id", u=batch)
        stage.nodes("Investment", [r["i"] for r in rows])
        for r in rows:
            stage.edge("Organization", "HAS_INVESTMENT", "Investment", r["rid"], r["f"], r["i"]["id"])
            round_ids.append(r["i"]["id"])
    round_ids = sorted(set(round_ids))
    investor_orgs = 0
    for batch in chunked(round_ids, 100):
        rows = src.q(
            f"UNWIND $ids AS id MATCH (i:Investment {{id: id}}) "
            f"CALL (i) {{ MATCH (i)<-[e:INVESTED_IN]-(x) WITH x, e ORDER BY x.uri LIMIT $cap RETURN x, e }} "
            f"RETURN i.id AS i, elementId(e) AS rid, CASE WHEN x:Organization THEN 'Organization' ELSE 'Person' END AS l, "
            f"CASE WHEN x:Organization THEN {proj('Organization', 'x')} ELSE {proj('Person', 'x')} END AS x ORDER BY i, x.uri",
            ids=batch, cap=CAPS["investors_per_round"])
        for r in rows:
            investor_orgs += stage.nodes(r["l"], [r["x"]]) if r["l"] == "Organization" else 0
            if r["l"] == "Person":
                stage.nodes("Person", [r["x"]])
            stage.edge(r["l"], "INVESTED_IN", "Investment", r["rid"], r["x"]["uri"], r["i"])
    kept_orgs = sorted(stage.seen["Organization"])
    say(f"rounds: {len(round_ids):,}; investor organizations added: {investor_orgs:,}; kept organizations: {len(kept_orgs):,}")

    # 3. Company links among kept organizations, then stubs one hop out from the anchors.
    for batch in chunked(kept_orgs, 50):
        rows = src.q(
            "UNWIND $u AS u MATCH (a:Organization {uri: u})-[r:" + "|".join(LINKS) + "]->(b:Organization) WHERE b.uri IN $kept "
            "RETURN a.uri AS f, b.uri AS t, type(r) AS ty, elementId(r) AS rid", u=batch, kept=kept_orgs)
        for r in rows:
            stage.edge("Organization", r["ty"], "Organization", r["rid"], r["f"], r["t"])
    kept_set = set(kept_orgs)
    stubs = 0
    for ty in LINKS:
        for direction in ("out", "in"):
            pat = f"(a)-[r:{ident(ty)}]->(o:Organization)" if direction == "out" else f"(a)<-[r:{ident(ty)}]-(o:Organization)"
            for batch in chunked(anchors, N * 2):
                rows = src.q(
                    f"UNWIND $u AS u MATCH (a:Organization {{uri: u}}) "
                    f"CALL (a) {{ MATCH {pat} WHERE NOT o.uri IN $kept WITH o, r ORDER BY coalesce(o.importance, -1.0) DESC, o.uri LIMIT $cap RETURN o, r }} "
                    f"RETURN a.uri AS a, elementId(r) AS rid, {proj('Organization', 'o')} AS o ORDER BY a, o.uri",
                    u=batch, kept=kept_orgs, cap=CAPS["stub_links_per_anchor_type_direction"])
                stubs += stage.nodes("Organization", [r["o"] for r in rows])
                for r in rows:
                    f, to = (r["a"], r["o"]["uri"]) if direction == "out" else (r["o"]["uri"], r["a"])
                    stage.edge("Organization", ty, "Organization", r["rid"], f, to)
        say(f"links {ty}: stub organizations so far {stubs:,}")
    all_orgs = sorted(stage.seen["Organization"])

    # 4. People of the anchors.
    for batch in chunked(anchors, N * 2):
        rows = src.q(
            f"UNWIND $u AS u MATCH (a:Organization {{uri: u}})-[r:HAS_CEO|HAS_BOARD_MEMBER|FOUNDED_BY]->(p:Person) "
            f"RETURN a.uri AS f, type(r) AS ty, elementId(r) AS rid, {proj('Person', 'p')} AS p ORDER BY f, ty, p.uri", u=batch)
        stage.nodes("Person", [r["p"] for r in rows])
        for r in rows:
            stage.edge("Organization", r["ty"], "Person", r["rid"], r["f"], r["p"]["uri"])
    say(f"people so far: {len(stage.seen['Person']):,}")

    # 5. Places: whole countries and regions, cities of the kept organizations.
    last = ""
    while True:
        rows = src.q(f"MATCH (n:Country) WHERE n.uri > $last RETURN {proj('Country')} AS n ORDER BY n.uri LIMIT 1000", last=last)
        if not rows:
            break
        stage.nodes("Country", [r["n"] for r in rows])
        last = rows[-1]["n"]["uri"]
    last = ""
    while True:
        rows = src.q(f"MATCH (n:Region) WHERE n.uri > $last RETURN {proj('Region')} AS n ORDER BY n.uri LIMIT 1000", last=last)
        if not rows:
            break
        stage.nodes("Region", [r["n"] for r in rows])
        last = rows[-1]["n"]["uri"]
    for batch in chunked(sorted(stage.seen["Region"]), 500):
        for r in src.q("UNWIND $u AS u MATCH (a:Region {uri: u})-[e:IN_COUNTRY]->(b:Country) RETURN a.uri AS f, b.uri AS t, elementId(e) AS rid", u=batch):
            stage.edge("Region", "IN_COUNTRY", "Country", r["rid"], r["f"], r["t"])
    kept_cities = 0
    for caps, group in ((CAPS["in_city_per_anchor"], anchors),
                        (CAPS["in_city_per_other_kept_org"], [u for u in kept_orgs if u not in anchor_set])):
        for batch in chunked(group, N * 2):
            rows = src.q(
                f"UNWIND $u AS u MATCH (o:Organization {{uri: u}}) "
                f"CALL (o) {{ MATCH (o)-[r:IN_CITY]->(c:City) WITH r, c, COUNT {{ (c)<-[:IN_CITY]-() }} AS offices "
                f"ORDER BY coalesce(r.isPrimary, false) DESC, coalesce(r.isCurrent, false) DESC, offices DESC, c.id LIMIT $cap RETURN r, c }} "
                f"RETURN o.uri AS f, elementId(r) AS rid, r{{.address, .isCurrent, .isPrimary, .street}} AS rp, {proj('City', 'c')} AS c ORDER BY f, rp.isPrimary DESC, c.id",
                u=batch, cap=caps)
            kept_cities += stage.nodes("City", [r["c"] for r in rows])
            for r in rows:
                stage.edge("Organization", "IN_CITY", "City", r["rid"], r["f"], r["c"]["id"], r["rp"])
    for batch in chunked(sorted(stage.seen["City"]), 500):
        for r in src.q("UNWIND $ids AS id MATCH (c:City {id: id})-[e:IN_REGION|IN_COUNTRY]->(x) RETURN c.id AS f, x.uri AS t, type(e) AS ty, labels(x)[0] AS l, elementId(e) AS rid", ids=batch):
            stage.edge("City", r["ty"], r["l"], r["rid"], r["f"], r["t"])
    say(f"places: {len(stage.seen['City']):,} cities, {len(stage.seen['Region']):,} regions, {len(stage.seen['Country']):,} countries")

    # 6. Industry: both taxonomies whole, edges from the kept organizations.
    for label, key in (("IndustryCategory", "uri"), ("NAICSCode", "code")):
        last = ""
        while True:
            rows = src.q(f"MATCH (n:{ident(label)}) WHERE n.{ident(key)} > $last RETURN {proj(label)} AS n ORDER BY n.{ident(key)} LIMIT 1000", last=last)
            if not rows:
                break
            stage.nodes(label, [r["n"] for r in rows])
            last = rows[-1]["n"][key]
    for batch in chunked(kept_orgs, 50):
        for r in src.q(
                "UNWIND $u AS u MATCH (o:Organization {uri: u})-[e:HAS_CATEGORY|CLASSIFIED_AS]->(x) "
                "RETURN o.uri AS f, type(e) AS ty, labels(x)[0] AS l, CASE WHEN x:IndustryCategory THEN x.uri ELSE x.code END AS t, elementId(e) AS rid", u=batch):
            stage.edge("Organization", r["ty"], r["l"], r["rid"], r["f"], r["t"])
    say(f"industry: {len(stage.seen['IndustryCategory']):,} categories, {len(stage.seen['NAICSCode']):,} NAICS codes")

    # 7. SEC filings of the anchors.
    for batch in chunked(anchors, N):
        rows = src.q(
            f"UNWIND $u AS u MATCH (a:Organization {{uri: u}}) "
            f"CALL (a) {{ MATCH (a)-[r:FILED]->(s:SECFiling) WHERE s.formType IN $forms RETURN s, r "
            f"UNION MATCH (a)-[r:FILED]->(s:SECFiling) WHERE NOT s.formType IN $forms WITH s, r ORDER BY s.filingDate DESC, s.id LIMIT $cap RETURN s, r }} "
            f"RETURN a.uri AS f, elementId(r) AS rid, {proj('SECFiling', 's')} AS s ORDER BY f, s.filingDate DESC, s.id",
            u=batch, forms=CAPS["filings_all_forms"], cap=CAPS["filings_other_per_anchor"])
        stage.nodes("SECFiling", [r["s"] for r in rows])
        for r in rows:
            stage.edge("Organization", "FILED", "SECFiling", r["rid"], r["f"], r["s"]["id"])
    say(f"filings: {len(stage.seen['SECFiling']):,}")

    # 8. Patents with details, their classes, citations among them, and a few people.
    for batch in chunked(anchors, N * 2):
        rows = src.q(
            f"UNWIND $u AS u MATCH (a:Organization {{uri: u}}) "
            f"CALL (a) {{ MATCH (a)-[:APPLIED_FOR|ASSIGNED]->(p:Patent) WHERE p.patentNumber IS NOT NULL WITH DISTINCT p ORDER BY p.importance DESC, p.uri LIMIT $cap RETURN p }} "
            f"RETURN {proj('Patent', 'p')} AS p ORDER BY p.uri", u=batch, cap=CAPS["patents_per_anchor"])
        stage.nodes("Patent", [r["p"] for r in rows])
    patents = sorted(stage.seen["Patent"])
    for batch in chunked(patents, 200):
        for r in src.q(
                "UNWIND $ids AS id MATCH (a:Organization)-[e:APPLIED_FOR|ASSIGNED]->(p:Patent {uri: id}) WHERE a.uri IN $anchors "
                "RETURN a.uri AS f, p.uri AS t, type(e) AS ty, elementId(e) AS rid", ids=batch, anchors=anchors):
            stage.edge("Organization", r["ty"], "Patent", r["rid"], r["f"], r["t"])
        for cls, ty, key in (("CPCClass", "HAS_CPC_CLASS", "code"), ("IPCClass", "HAS_IPC_CLASS", "code")):
            rows = src.q(f"UNWIND $ids AS id MATCH (p:Patent {{uri: id}})-[e:{ident(ty)}]->(c:{ident(cls)}) RETURN p.uri AS f, elementId(e) AS rid, {proj(cls, 'c')} AS c ORDER BY f, c.code", ids=batch)
            stage.nodes(cls, [r["c"] for r in rows])
            for r in rows:
                stage.edge("Patent", ty, cls, r["rid"], r["f"], r["c"]["code"])
        for r in src.q("UNWIND $ids AS id MATCH (p:Patent {uri: id})-[e:CITES]->(q:Patent) WHERE q.uri IN $all RETURN p.uri AS f, q.uri AS t, elementId(e) AS rid", ids=batch, all=patents):
            stage.edge("Patent", "CITES", "Patent", r["rid"], r["f"], r["t"])
        for ty, cap in (("INVENTED", CAPS["inventors_per_patent"]), ("EXAMINED", CAPS["examiners_per_patent"])):
            rows = src.q(
                f"UNWIND $ids AS id MATCH (p:Patent {{uri: id}}) "
                f"CALL (p) {{ MATCH (x:Person)-[e:{ident(ty)}]->(p) WITH x, e ORDER BY x.uri LIMIT $cap RETURN x, e }} "
                f"RETURN p.uri AS t, elementId(e) AS rid, {proj('Person', 'x')} AS x ORDER BY t, x.uri", ids=batch, cap=cap)
            stage.nodes("Person", [r["x"] for r in rows])
            for r in rows:
                stage.edge("Person", ty, "Patent", r["rid"], r["x"]["uri"], r["t"])
    say(f"patents: {len(patents):,}; CPC {len(stage.seen['CPCClass']):,}, IPC {len(stage.seen['IPCClass']):,}; people so far {len(stage.seen['Person']):,}")

    # 9. Technologies: every anchor's usage edges are read, then 60 per anchor are kept, the ones used by most anchors first.
    usage: dict[str, list[tuple[str, str]]] = defaultdict(list)   # anchor -> [(technology name, relationship id)]
    for batch in chunked(anchors, N):
        for r in src.q("UNWIND $u AS u MATCH (a:Organization {uri: u})-[e:USES_TECHNOLOGY]->(t:Technology) RETURN a.uri AS f, t.name AS t, elementId(e) AS rid", u=batch):
            usage[r["f"]].append((r["t"], r["rid"]))
    users: dict[str, int] = defaultdict(int)
    for edges in usage.values():
        for name, _ in edges:
            users[name] += 1
    chosen: list[tuple[str, str, str]] = []
    for a in anchors:
        best = sorted(usage.get(a, []), key=lambda e: (-users[e[0]], e[0]))[:CAPS["technologies_per_anchor"]]
        chosen += [(a, name, rid) for name, rid in best]
    names = sorted({name for _, name, _ in chosen})
    for batch in chunked(names, 500):
        rows = src.q(f"UNWIND $n AS name MATCH (t:Technology {{name: name}}) RETURN {proj('Technology', 't')} AS t ORDER BY t.name", n=batch)
        stage.nodes("Technology", [r["t"] for r in rows])
    for a, name, rid in chosen:
        stage.edge("Organization", "USES_TECHNOLOGY", "Technology", rid, a, name)
    say(f"technologies: {len(names):,} for {len(chosen):,} usage edges (of {sum(len(v) for v in usage.values()):,} anchor edges read)")

    # 10. Articles mentioning an anchor: English, dated, the latest first; their mentions; the first chunks.
    for batch in chunked(anchors, N * 2):
        rows = src.q(
            f"UNWIND $u AS u MATCH (a:Organization {{uri: u}}) "
            f"CALL (a) {{ MATCH (x:Article)-[:MENTIONS]->(a) WHERE x.language = 'en' AND x.date IS NOT NULL WITH x ORDER BY x.date DESC, x.uri LIMIT $cap RETURN x }} "
            f"RETURN {proj('Article', 'x')} AS x ORDER BY x.uri", u=batch, cap=CAPS["articles_per_anchor"])
        stage.nodes("Article", [r["x"] for r in rows])
    articles = sorted(stage.seen["Article"])
    for batch in chunked(articles, 200):
        for r in src.q("UNWIND $ids AS id MATCH (x:Article {uri: id})-[e:MENTIONS]->(o:Organization) WHERE o.uri IN $orgs RETURN x.uri AS f, o.uri AS t, elementId(e) AS rid", ids=batch, orgs=all_orgs):
            stage.edge("Article", "MENTIONS", "Organization", r["rid"], r["f"], r["t"])
        rows = src.q(
            f"UNWIND $ids AS id MATCH (x:Article {{uri: id}}) "
            f"CALL (x) {{ MATCH (x)-[e:HAS_CHUNK]->(c:Chunk) WITH e, c ORDER BY c.index, c.id LIMIT $cap RETURN e, c }} "
            f"RETURN x.uri AS f, elementId(e) AS rid, {proj('Chunk', 'c')} AS c ORDER BY f, c.index",
            ids=batch, cap=CAPS["chunks_per_article"])
        stage.nodes("Chunk", [r["c"] for r in rows])
        for r in rows:
            stage.edge("Article", "HAS_CHUNK", "Chunk", r["rid"], r["f"], r["c"]["id"])
    chunks = sorted(stage.seen["Chunk"])
    for batch in chunked(chunks, 500):
        for r in src.q("UNWIND $ids AS id MATCH (c:Chunk {id: id})-[e:NEXT]->(d:Chunk) WHERE d.id IN $all RETURN c.id AS f, d.id AS t, elementId(e) AS rid", ids=batch, all=chunks):
            stage.edge("Chunk", "NEXT", "Chunk", r["rid"], r["f"], r["t"])
    say(f"articles: {len(articles):,}; chunks: {len(chunks):,}")

    # Relationships last, once both ends of every one are in; then the snapshot.
    stage.write_edges()
    fetched_at = _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0)
    caps = dict(CAPS)
    stage.db.execute(
        "MERGE (s:Snapshot {id: 'companies2'}) SET s.fetchedAt = datetime($at), s.neo4jVersion = $v, s.neo4jEdition = $e, "
        "s.database = $d, s.sourceNodes = $n, s.sourceRelationships = $r, s.caps = $c, s.anchors = $a",
        {"at": fetched_at.isoformat(), "v": comp["version"], "e": comp["edition"], "d": src.database,
         "n": total_nodes, "r": total_rels, "c": json.dumps(caps, sort_keys=True), "a": CAPS["anchors"]})

    # Verify against what was fetched.
    for label in SPECS:
        n = list(stage.db.execute(COUNT_NODES, {"label": label}))[0]["n"]
        if n != len(stage.seen[label]):
            fail(f"{label}: Relate has {n}, the fetch sent {len(stage.seen[label])}")
    for (a, t, b), want in stage.written_edges.items():
        n = list(stage.db.execute(COUNT_EDGES, {"type": t, "from": a, "to": b}))[0]["n"]
        if n != want:
            fail(f"(:{a})-[:{t}]->(:{b}): Relate has {n}, the fetch wrote {want}")
    stage.db.close()
    for sidecar in partial.parent.glob("companies2.partial.rl*"):
        if sidecar != partial:
            say(f"leftover next to the build: {sidecar.name}")
    os.replace(partial, TARGET)
    src.close()
    say(f"done in {time.time() - started:.0f}s, {src.queries:,} source queries; {TARGET.relative_to(ROOT)} is {TARGET.stat().st_size / 1e6:.1f} MB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
