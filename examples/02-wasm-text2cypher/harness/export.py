"""Example 02's slice of companies2: curated with Cypher from the staging database, written as tables.

    uv run python -I examples/02-wasm-text2cypher/harness/export.py            # write data/tables/
    uv run python -I examples/02-wasm-text2cypher/harness/export.py --check    # rebuild in a temporary directory, compare
    uv run python -I examples/02-wasm-text2cypher/harness/export.py --out DIR  # write somewhere else

Offline. It opens `.cache/ex02/companies2.rl` (written by harness/fetch.py, online, by hand) read-only
through the `relate-db` binding, selects the slice with Cypher, reshapes it, and writes one CSV per
node label, one per relationship type and pair of end labels, one per shared label and member
label, the chunk vectors as one Float32 file, and `manifest.json`, which describes every file
exactly (the loader and the ontology's table mappings are written from it). It is not part of
run.sh. Run it from the repository root; tuning a cap means editing SLICE and re-running this
script, never the fetch.

The slice is anchored on the top SLICE["anchors"] organizations by `importance` (ties by `uri`).
Every rule is in SLICE and in the functions below, in the order of data/SOURCE.md's table.

The file contract (data/SOURCE.md repeats it):
- RFC 4180 CSV, UTF-8 without BOM, LF line ends, a header row, a final newline; rows sorted by key
  (a relationship's two end keys) in UTF-8 byte order; the key column(s) first, then a fixed
  column order. A missing value is an empty cell; an empty string is never written as a value.
- Cells: STRING as is; INTEGER; FLOAT in Python's shortest round-trip form (repr); BOOLEAN
  true/false; DATE YYYY-MM-DD; ZONED DATETIME ISO 8601 in UTC with `Z`; POINT
  `{latitude: <float>, longitude: <float>}` (WGS-84); LIST<STRING> joined with LIST_DELIMITER.
- `chunk-embeddings.f32`: little-endian Float32, VECTOR_DIM values per chunk, in chunk.csv's row order.

The export fails loudly (exit 1, `export: FAIL: ...`) when a key repeats, a relationship end is
missing from its node table, a cell does not parse as its declared type, an e-mail address, phone
number, social link or @handle is left in a free-text value (or an image URL in any value), a cap
is exceeded, or the staging database is not what it expects. It builds into a temporary directory
beside --out and swaps it in only when every gate has passed.
Two runs on one staging database write identical bytes (`--check` proves it against the committed
files).
"""

from __future__ import annotations

import argparse
import csv
import datetime as _dt
import hashlib
import html
import io
import json
import math
import re
import shutil
import struct
import sys
import tempfile
from collections import Counter, defaultdict
from pathlib import Path

import relate

ROOT = Path(__file__).resolve().parents[3]
EX = ROOT / "examples" / "02-wasm-text2cypher"
STAGING = ROOT / ".cache" / "ex02" / "companies2.rl"
OUT = EX / "data" / "tables"

LIST_DELIMITER = ";"
VECTOR_DIM = 384
VECTOR_FILE = "chunk-embeddings.f32"

# The slice rules. Each one is applied by the function named in its comment.
SLICE = {
    "anchors": 150,                     # anchors(): organizations with `importance`, by importance desc, uri
    "company_links": ["HAS_SUBSIDIARY", "HAS_COMPETITOR", "HAS_SUPPLIER", "HAS_CUSTOMER", "HAS_PARTNER", "PREDECESSOR"],
    "people": ["HAS_CEO", "HAS_BOARD_MEMBER", "FOUNDED_BY"],                               # of the anchors, all
    "primary_offices_per_org": 10,      # places(): IN_CITY with isPrimary; current first, then busiest city (staged organizations), then city id
    "other_offices_per_org": 5,         # places(): current IN_CITY without isPrimary; busiest city first, then city id
    "filings_all_forms": ["10-K", "20-F", "40-F", "DEF 14A", "S-1"],                       # filings(): all of these
    "filings_other_per_anchor": 8,      # filings(): the latest others, by filingDate desc, id
    "patents_per_anchor": 15,           # patents(): with patentNumber, by importance desc, uri
    "cpc_min_patents": 2,               # patents(): a CPC class is kept when at least this many kept patents have it
    "technology_min_anchors": 3,        # technologies(): used by at least this many anchors
    "technologies_per_anchor": 30,      # technologies(): fewest anchors using it first, then name
    "technology_generic_categories": ["Software"],   # technologies(): a technology needs a category not listed here
    "chunk_min_characters": 80,         # clean_chunks(): shorter chunks are left out
    "revenue_floor": 1000000,           # revenue(): a yearly revenue below this, in any currency, is left out as implausible
    "investment_earliest_year": 1960,   # node_rows(): an Investment dated before this year has no date
    "articles_per_anchor": 8,           # articles(): English, dated, latest first (date desc, uri)
    "chunks_per_article": 4,            # articles(): lowest `index` first
}

# The same rules in words, part by part (manifest.json and data/SOURCE.md carry them).
RULES = {
    "Organizations": "the anchors, plus every organization that invested in an anchor's funding round; an organization with no "
                     "profile that shares its name with another kept organization is merged into it (the profiled one, else the lowest uri)",
    "Company links": "HAS_SUBSIDIARY, HAS_COMPETITOR, HAS_SUPPLIER, HAS_CUSTOMER, HAS_PARTNER and PREDECESSOR between kept "
                     "organizations, as the source records them (direction kept, no reverse edges added); self-loops left out",
    "People": "every CEO, board member and founder of an anchor, and every person who invested in a kept round; a person whose summary is a "
              "scraped profile or a role outside business (student, intern, staff and the like) is left out",
    "Funding rounds": "every Investment an anchor received (HAS_INVESTMENT), with every investor (INVESTED_IN)",
    "Places": "at most one IN_CITY edge per organization and city. An anchor keeps up to 10 with isPrimary (current first, then the "
              "city with the most organizations in the staging database, then city id) and up to 5 other current offices (same order); "
              "any other kept organization keeps the 10 offices the fetch read for it, primary first. isHeadOffice marks one city per "
              "organization where the data says which: the only current primary city, else the only current primary city the "
              "organization's own summary or description names; elsewhere it is empty. The regions of those cities, and the "
              "countries of those cities and regions",
    "Industry": "every IndustryCategory and NAICS code of a kept organization, plus the NAICS codes above them (BROADER)",
    "Revenue": "one AnnualRevenue per year and currency in a kept organization's yearlyRevenues",
    "Filings": "per anchor, every 10-K, 20-F, 40-F, DEF 14A and S-1, and the latest 8 other filings",
    "Patents": "per anchor, the 15 patents with details (patentNumber) of highest importance among those it applied for or "
               "was assigned; every APPLIED_FOR and ASSIGNED edge from an anchor to them (the fetch read patent edges of its anchors only); CITES among them; "
               "their CPC classes held by at least two kept patents",
    "Technology": "per anchor, from the 60 technologies the fetch kept for it (the ones most anchors use): up to 30 that have a category "
                  "other than the generic \"Software\" and are used by at least 3 anchors, those fewest anchors use first, then name",
    "Articles": "per anchor, the latest 8 English, dated articles that mention it; MENTIONS to any kept organization",
    "Chunks": "the first 4 chunks (lowest index) of each kept article, with the source's 384-d all-MiniLM-L6-v2 vector; chunks under 80 "
              "characters, without prose, in another language, with broken encoding or repeating another's text are left out",
}

# Free-text columns where contact details are replaced (press releases quote contacts, profiles link
# to social networks) and where HTML is unescaped. Anywhere else an e-mail address or image link fails
# the export, and in these columns so does anything REDACTIONS missed (LEAKS, in the gate).
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")
EMAIL_MARK = "[e-mail removed]"
IMAGE_MARK = "[image link removed]"
IMAGE_RE = re.compile(r"(?i)\b(?:https?://|www\.)\S+?\.(?:png|jpe?g|gif|svg|webp|bmp|ico|tiff?)(?=$|[\s?#\"'),;\]])")
PHONE_MARK = "[phone number removed]"
SOCIAL_MARK = "[social link removed]"
HANDLE_MARK = "[handle removed]"
# E-mail written to dodge harvesters: "name ( @ ) company dot com", "name [at] company [dot] com", "name at company dot com".
OBFUSCATED_EMAIL_RE = re.compile(
    r"(?i)[\w.+-]+[ \t]*(?:\([ \t]*@[ \t]*\)|\[[ \t]*@[ \t]*\]|\[at\]|\(at\)|\{at\})[ \t]*[\w-]+(?:[ \t]*(?:\.|\[dot\]|\(dot\)|\bdot\b)[ \t]*[\w-]*)*"
    r"|\b[\w.+-]+ at [\w-]+(?: dot [\w-]+)+\b")
SOCIAL_RE = re.compile(
    r"(?i)(?<![\w.-])(?:https?://)?(?:[\w-]+\.)*(?:twitter\.com|x\.com|facebook\.com|fb\.com|fb\.me|linkedin\.com|lnkd\.in|instagram\.com|"
    r"instagr\.am|tiktok\.com|t\.co|youtu\.be|snapchat\.com|pinterest\.com|wa\.me|t\.me)(?:/[^\s)\]>,;\"']*)?")
PHONE_RES = [
    # "Tel: 0049 ...", "Mobile: +1 (717) 645-6553", "Fax:+49 621 60-92693" (one line: the digits stop at a line end)
    re.compile(r"(?i)\b(?:tel(?:ephone)?|phone|fax|mobile|mob|cell(?:ular)?)\b\.?[ \t]*(?:no\.?|number|#)?[ \t]*[:.]?[ \t]*[+(]?[ \t]*\d[\d ().\-/\u00a0]{4,}\d"),
    # international: +49 621 60-99123, +1 (717) 645-6553
    re.compile(r"(?<![\w+])\+\d{1,3}[ .\-\u00a0]?(?:\(\d{1,5}\)[ .\-]?)?\d[\d .\-\u00a0]{4,14}\d"),
    # North American: (717) 645-6553, 845-591-4428, 1-800-555-0100
    re.compile(r"(?<![\w$.,\-])(?:1[ .\-])?\(?\d{3}\)?[ .\-]\d{3}[ .\-]\d{4}(?![\d\-])"),
    # national, with a trunk 0 and groups: 0800 505 555, 0917 706 5393; or ten digits or more in a row: 7724256658
    re.compile(r"(?<![\w$.,/:\-])(?:0\d{2,4}[ .\-]\d{3,4}[ .\-]\d{3,4}|\d{10,13})(?![\d.,%\-])"),
]
HANDLE_RE = re.compile(r"(?<![\w@])@[A-Za-z0-9_]{1,30}\b")
TRUNCATED_EMAIL_RE = re.compile(r"\b\w+[.\-_][\w.\-]*@[A-Za-z][\w-]*\b")    # "buyer-support@gasgoo": a cut-off address
# What must not survive in a REDACT column: the patterns above.
LEAKS = [("an e-mail address", EMAIL_RE), ("an obfuscated e-mail address", OBFUSCATED_EMAIL_RE), ("a social link", SOCIAL_RE),
         ("a cut-off e-mail address", TRUNCATED_EMAIL_RE),
         ("a phone number", PHONE_RES[0]), ("a phone number", PHONE_RES[1]), ("a phone number", PHONE_RES[2]), ("a phone number", PHONE_RES[3]),
         ("an @handle", HANDLE_RE)]
# Replacements, in this order (a link first, so that "twitter.com/@name" is one link).
REDACTIONS = [("social links", SOCIAL_RE, SOCIAL_MARK), ("image links", IMAGE_RE, IMAGE_MARK),
              ("obfuscated e-mail addresses", OBFUSCATED_EMAIL_RE, EMAIL_MARK), ("e-mail addresses", EMAIL_RE, EMAIL_MARK),
              ("cut-off e-mail addresses", TRUNCATED_EMAIL_RE, EMAIL_MARK),
              ("labelled phone numbers", PHONE_RES[0], PHONE_MARK), ("international phone numbers", PHONE_RES[1], PHONE_MARK),
              ("North American phone numbers", PHONE_RES[2], PHONE_MARK), ("other phone numbers", PHONE_RES[3], PHONE_MARK), ("@handles", HANDLE_RE, HANDLE_MARK)]
REDACT = {("Chunk", "text"), ("Patent", "abstract"), ("Organization", "description"),
          ("Organization", "summary"), ("Person", "summary"), ("Article", "title"), ("IN_CITY", "address")}
# Amounts the source stores as 32-bit floats (they come back as 249999998976.0 for 250 billion).
FLOAT32_AMOUNTS = {("Organization", "capitalizationValue"), ("Organization", "totalInvestmentValue"),
                   ("Organization", "revenueValue"), ("Investment", "amount")}
HTML_TAG_RE = re.compile(r"</?[A-Za-z][^<>\n]{0,300}>|<!--.*?-->", re.S)
BORN_RE = re.compile(r"[ \t]*\((?:born |b\. ?)?\d{4}\)")     # "Kevin Systrom, ... (born 1983)": a birth year is not a business role

ENGLISH_STOPWORDS = frozenset("the of and to in a is that for it on with as was by at from this are be have has an or not but which "
                              "their its were been will they more also had than said would who about after over his her he she we you".split())
MOJIBAKE_RE = re.compile("\u00e2\u20ac|\u00c3[\u0080-\u00bf\u00a1-\u00ff]|\u00c2[\u00a0-\u00bf]|\ufffd")
PROSE_MIN_WORDS = 10
ENGLISH_MIN_STOPWORD_SHARE = 0.12


def chunk_problem(text: str | None) -> str | None:
    """Why a chunk is not worth returning from a search by meaning, or None."""
    if text is None or len(text.strip()) < SLICE["chunk_min_characters"]:
        return "shorter than the minimum"
    if MOJIBAKE_RE.search(text):
        return "broken encoding"
    words = re.findall(r"[^\W\d_]+", text)
    if len(words) < PROSE_MIN_WORDS:
        return "no prose"
    letters = [c for c in text if c.isalpha()]
    if sum(1 for c in letters if ord(c) > 0x24F) / len(letters) > 0.2:
        return "not in Latin script"
    if sum(1 for w in words if w.lower() in ENGLISH_STOPWORDS) / len(words) < ENGLISH_MIN_STOPWORD_SHARE:
        return "not English prose (a list, a table, a menu or another language)"
    return None


def clean_chunks(nodes: dict, vectors: dict, sl: Slice, report: Counter) -> None:
    """Leave out the chunks a reader would call junk, and all but the first of chunks with one text (the
    boilerplate that several sites repeat). Their HAS_CHUNK edges go with them."""
    drop: dict[str, str] = {}
    first: dict[str, str] = {}
    for k in sorted(nodes["Chunk"], key=b):
        text = nodes["Chunk"][k]["text"]
        why = chunk_problem(text)
        if why is None:
            if text.strip() in first:
                why = "the same text as another chunk"
            else:
                first[text.strip()] = k
        if why:
            drop[k] = why
    for k, why in drop.items():
        del nodes["Chunk"][k]
        del vectors[k]
        report[f"chunks left out: {why}"] += 1
    sl.rels[("Article", "HAS_CHUNK", "Chunk")] = {e: p for e, p in sl.rels[("Article", "HAS_CHUNK", "Chunk")].items() if e[1] not in drop}
    sl.notes["articles_left_with_no_chunk"] = sum(
        1 for a in nodes["Article"] if not any(e[0] == a for e in sl.rels[("Article", "HAS_CHUNK", "Chunk")]))


# Node tables: file stem, label, columns (property, type), the key first. Region's key `id` holds
# the staging database's Region.uri (the Place label needs one key name on City and Region).
NODES = [
    ("organization", "Organization", [
        ("uri", "STRING"), ("name", "STRING"), ("fullName", "STRING"), ("summary", "STRING"), ("description", "STRING"),
        ("homepageUri", "STRING"), ("importance", "FLOAT"), ("nbEmployees", "INTEGER"),
        ("foundingDate", "DATE"), ("foundingDatePrecision", "INTEGER"),
        ("isPublic", "BOOLEAN"), ("isAcquired", "BOOLEAN"), ("isDissolved", "BOOLEAN"), ("isNonProfit", "BOOLEAN"),
        ("stockExchange", "STRING"), ("stockSymbol", "STRING"), ("ipoDate", "DATE"),
        ("revenueValue", "FLOAT"), ("revenueCurrency", "STRING"),
        ("capitalizationValue", "FLOAT"), ("capitalizationCurrency", "STRING"),
        ("totalInvestmentValue", "FLOAT"), ("totalInvestmentCurrency", "STRING")]),
    ("person", "Person", [("uri", "STRING"), ("name", "STRING"), ("summary", "STRING")]),
    ("investment", "Investment", [("id", "STRING"), ("series", "STRING"), ("amount", "FLOAT"), ("currency", "STRING"), ("date", "DATE")]),
    ("annual-revenue", "AnnualRevenue", [("id", "STRING"), ("year", "INTEGER"), ("value", "FLOAT"), ("currency", "STRING")]),
    ("sec-filing", "SECFiling", [("id", "STRING"), ("formType", "STRING"), ("filingDate", "DATE"), ("periodOfReport", "DATE"),
                                 ("documentUrl", "STRING")]),
    ("patent", "Patent", [("uri", "STRING"), ("patentNumber", "STRING"), ("name", "STRING"), ("status", "STRING"),
                          ("applicationNumber", "STRING"), ("applicationDate", "DATE"), ("grantedDate", "DATE"),
                          ("importance", "FLOAT"), ("abstract", "STRING")]),
    ("cpc-class", "CPCClass", [("code", "STRING"), ("name", "STRING")]),
    ("technology", "Technology", [("name", "STRING"), ("categories", "LIST<STRING>")]),
    ("industry-category", "IndustryCategory", [("uri", "STRING"), ("name", "STRING"), ("level", "INTEGER")]),
    ("naics-code", "NAICSCode", [("code", "STRING"), ("name", "STRING"), ("level", "INTEGER")]),
    ("city", "City", [("id", "STRING"), ("name", "STRING"), ("location", "POINT")]),
    ("region", "Region", [("id", "STRING"), ("name", "STRING")]),
    ("country", "Country", [("uri", "STRING"), ("name", "STRING")]),
    ("article", "Article", [("uri", "STRING"), ("title", "STRING"), ("date", "ZONED DATETIME"), ("siteName", "STRING"),
                            ("sentiment", "FLOAT"), ("pageUrl", "STRING")]),
    ("chunk", "Chunk", [("id", "STRING"), ("index", "INTEGER"), ("text", "STRING"), ("sentiment", "FLOAT")]),
]
NODE = {label: {"stem": stem, "key": cols[0][0], "cols": cols} for stem, label, cols in NODES}
FILE_STEM = {label: spec["stem"] for label, spec in NODE.items()}

# Shared labels (one source label per relationship type in a graph type): label -> (key, members).
SHARED = {"Investor": ("uri", ["Organization", "Person"]), "Place": ("id", ["City", "Region"])}

# Relationship tables: (from label, type, to label) -> properties (name, type). The shared label a
# graph type uses for the start, where there is one, is in START_VIA.
RELS: dict[tuple[str, str, str], list[tuple[str, str]]] = {
    **{("Organization", t, "Organization"): [] for t in SLICE["company_links"]},
    **{("Organization", t, "Person"): [] for t in SLICE["people"]},
    ("Organization", "HAS_INVESTMENT", "Investment"): [],
    ("Organization", "INVESTED_IN", "Investment"): [],
    ("Person", "INVESTED_IN", "Investment"): [],
    ("Organization", "REPORTED", "AnnualRevenue"): [],
    ("Organization", "IN_CITY", "City"): [("isPrimary", "BOOLEAN"), ("isCurrent", "BOOLEAN"), ("isHeadOffice", "BOOLEAN"), ("address", "STRING")],
    ("City", "IN_REGION", "Region"): [],
    ("City", "IN_COUNTRY", "Country"): [],
    ("Region", "IN_COUNTRY", "Country"): [],
    ("Organization", "HAS_CATEGORY", "IndustryCategory"): [],
    ("Organization", "CLASSIFIED_AS", "NAICSCode"): [],
    ("NAICSCode", "BROADER", "NAICSCode"): [],
    ("Organization", "FILED", "SECFiling"): [],
    ("Organization", "APPLIED_FOR", "Patent"): [],
    ("Organization", "ASSIGNED", "Patent"): [],
    ("Patent", "CITES", "Patent"): [],
    ("Patent", "HAS_CPC_CLASS", "CPCClass"): [],
    ("Organization", "USES_TECHNOLOGY", "Technology"): [],
    ("Article", "MENTIONS", "Organization"): [],
    ("Article", "HAS_CHUNK", "Chunk"): [],
}
START_VIA = {("Organization", "INVESTED_IN", "Investment"): "Investor", ("Person", "INVESTED_IN", "Investment"): "Investor",
             ("City", "IN_COUNTRY", "Country"): "Place", ("Region", "IN_COUNTRY", "Country"): "Place"}

YEARLY_RE = re.compile(r"^(\d{4}): (-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?) ([A-Z]{3})$")
NO_YEAR_RE = re.compile(r"^None: -?\d+(?:\.\d+)?(?:[eE][-+]?\d+)? [A-Z]{3}$")


_IDENT = re.compile(r"[A-Za-z_][A-Za-z0-9_]*")


def ident(name: str) -> str:
    """A label, relationship type, property name or constraint name, checked before it is put into
    Cypher (identifiers cannot be parameters; every value stays one). Returns it unchanged."""
    if not isinstance(name, str) or _IDENT.fullmatch(name) is None:
        raise ValueError(f"not a safe Cypher identifier: {name!r}")
    return name


def say(msg: str) -> None:
    print(f"export: {msg}", file=sys.stderr, flush=True)


def fail(msg: str) -> "None":
    print(f"export: FAIL: {msg}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def kebab(name: str) -> str:
    return re.sub(r"_", "-", name.lower())


def rel_stem(a: str, t: str, b: str) -> str:
    return f"{FILE_STEM[a]}-{kebab(t)}-{FILE_STEM[b]}"


def b(s: str) -> bytes:
    return s.encode("utf-8")


class Stage:
    """The staging database, read-only."""

    def __init__(self, path: Path) -> None:
        if not path.is_file():
            fail(f"{path.relative_to(ROOT)} is missing: build it first with harness/fetch.py "
                 "(online, by hand, from the repository root: `bash -c 'source scripts/env.sh && uv run --group fetch "
                 "python -I examples/02-wasm-text2cypher/harness/fetch.py'`)")
        self.db = relate.connect(str(path), read_only=True)

    def q(self, cypher: str, **params) -> list[dict]:
        return [dict(r) for r in self.db.execute(cypher, params)]

    def close(self) -> None:
        self.db.close()


# ---------------------------------------------------------------------------------------------
# Selection. Each function adds node keys to `keep` and relationship rows to `rels`.

class Slice:
    def __init__(self) -> None:
        self.keep: dict[str, set] = defaultdict(set)
        self.rels: dict[tuple[str, str, str], dict[tuple, dict]] = defaultdict(dict)
        self.notes: dict[str, object] = {}

    def rel(self, a: str, t: str, b_: str, f, to, props: dict | None = None) -> None:
        self.rels[(a, t, b_)][(f, to)] = props or {}


def anchors(st: Stage, sl: Slice) -> list[str]:
    rows = st.q("MATCH (o:Organization) WHERE o.importance IS NOT NULL "
                "RETURN o.uri AS uri, o.importance AS importance ORDER BY importance DESC, uri LIMIT $n", n=SLICE["anchors"] + 1)
    if len(rows) <= SLICE["anchors"]:
        fail(f"the staging database has only {len(rows)} organizations with importance")
    out = [r["uri"] for r in rows[:SLICE["anchors"]]]
    sl.notes["anchor_tie_at_cut"] = rows[SLICE["anchors"] - 1]["importance"] == rows[SLICE["anchors"]]["importance"]
    sl.keep["Organization"].update(out)
    return out


def rounds(st: Stage, sl: Slice, anchor: list[str]) -> list[str]:
    for r in st.q("UNWIND $u AS u MATCH (a:Organization {uri: u})-[:HAS_INVESTMENT]->(i:Investment) RETURN a.uri AS f, i.id AS t", u=anchor):
        sl.keep["Investment"].add(r["t"])
        sl.rel("Organization", "HAS_INVESTMENT", "Investment", r["f"], r["t"])
    for r in st.q("UNWIND $ids AS id MATCH (x)-[:INVESTED_IN]->(i:Investment {id: id}) "
                  "RETURN CASE WHEN x:Organization THEN 'Organization' WHEN x:Person THEN 'Person' ELSE '' END AS l, x.uri AS f, i.id AS t",
                  ids=sorted(sl.keep["Investment"])):
        if r["l"] not in ("Organization", "Person"):
            fail(f"an investor in {r['t']} is neither an Organization nor a Person")
        sl.keep[r["l"]].add(r["f"])
        sl.rel(r["l"], "INVESTED_IN", "Investment", r["f"], r["t"])
    return sorted(sl.keep["Organization"])


def company_links(st: Stage, sl: Slice, kept: list[str]) -> None:
    pattern = "|".join(map(ident, SLICE["company_links"]))
    loops = Counter()
    for r in st.q(f"UNWIND $u AS u MATCH (a:Organization {{uri: u}})-[r:{pattern}]->(o:Organization) WHERE o.uri IN $kept "
                  "RETURN a.uri AS f, type(r) AS ty, o.uri AS t", u=kept, kept=kept):
        if r["f"] == r["t"]:
            loops[r["ty"]] += 1         # "Disney HAS_SUBSIDIARY Disney": the source's, and meaningless
            continue
        sl.rel("Organization", r["ty"], "Organization", r["f"], r["t"])
    sl.notes["company_link_self_loops_left_out"] = dict(sorted(loops.items()))


def people(st: Stage, sl: Slice, anchor: list[str]) -> None:
    pattern = "|".join(map(ident, SLICE["people"]))
    for r in st.q(f"UNWIND $u AS u MATCH (a:Organization {{uri: u}})-[r:{pattern}]->(p:Person) RETURN a.uri AS f, type(r) AS ty, p.uri AS t", u=anchor):
        sl.keep["Person"].add(r["t"])
        sl.rel("Organization", r["ty"], "Person", r["f"], r["t"])


def places(st: Stage, sl: Slice, kept: list[str]) -> None:
    """Primary offices (the source's head-office flag, which several cities of one organization can
    carry) and a few other current offices, at most one edge per organization and city."""
    rows = st.q(
        "UNWIND $u AS u MATCH (o:Organization {uri: u})-[r:IN_CITY]->(c:City) "
        "RETURN o.uri AS f, c.id AS t, c.name AS city, r.isPrimary AS isPrimary, r.isCurrent AS isCurrent, r.address AS address, "
        "COUNT { (c)<-[:IN_CITY]-(:Organization) } AS offices, coalesce(o.summary, '') + ' ' + coalesce(o.description, '') AS about", u=kept)
    per: dict[str, dict[str, dict]] = defaultdict(dict)
    for r in rows:
        best = per[r["f"]].get(r["t"])
        rank = (not r["isPrimary"], not r["isCurrent"], b(r["address"] or ""))
        if best is None or rank < best["rank"]:
            per[r["f"]][r["t"]] = {**r, "rank": rank}
    capped = Counter()
    heads = Counter()
    for org in sorted(per, key=b):
        edges = list(per[org].values())
        # The head office: the only current primary city, else the only current primary city the organization's own
        # summary or description names. Where neither settles it nobody is flagged (an empty cell, not false).
        current = [e for e in edges if e["isPrimary"] and e["isCurrent"]]
        named = [e for e in current if e["city"] and re.search(r"\b" + re.escape(e["city"]) + r"\b", e["about"])]
        head = current[0]["t"] if len(current) == 1 else (named[0]["t"] if len(named) == 1 else None)
        heads["decided" if head else "undecided"] += 1
        primary = sorted((e for e in edges if e["isPrimary"]), key=lambda e: (e["t"] != head, not e["isCurrent"], -e["offices"], b(e["t"])))
        other = sorted((e for e in edges if not e["isPrimary"] and e["isCurrent"]), key=lambda e: (-e["offices"], b(e["t"])))
        if len(primary) > SLICE["primary_offices_per_org"]:
            capped["primary"] += 1
        for e in primary[:SLICE["primary_offices_per_org"]] + other[:SLICE["other_offices_per_org"]]:
            sl.keep["City"].add(e["t"])
            sl.rel("Organization", "IN_CITY", "City", org, e["t"],
                   {"isPrimary": e["isPrimary"], "isCurrent": e["isCurrent"], "address": e["address"],
                    "isHeadOffice": None if head is None else e["t"] == head})
    sl.notes["orgs_with_primary_offices_capped"] = capped["primary"]
    sl.notes["orgs_with_a_head_office_flagged"] = heads["decided"]
    sl.notes["orgs_with_offices_and_no_head_office_flagged"] = heads["undecided"]
    cities = sorted(sl.keep["City"])
    for r in st.q("UNWIND $ids AS id MATCH (c:City {id: id})-[:IN_REGION]->(g:Region) RETURN c.id AS f, g.uri AS t", ids=cities):
        sl.keep["Region"].add(r["t"])
        sl.rel("City", "IN_REGION", "Region", r["f"], r["t"])
    for r in st.q("UNWIND $ids AS id MATCH (c:City {id: id})-[:IN_COUNTRY]->(k:Country) RETURN c.id AS f, k.uri AS t", ids=cities):
        sl.keep["Country"].add(r["t"])
        sl.rel("City", "IN_COUNTRY", "Country", r["f"], r["t"])
    for r in st.q("UNWIND $ids AS id MATCH (g:Region {uri: id})-[:IN_COUNTRY]->(k:Country) RETURN g.uri AS f, k.uri AS t", ids=sorted(sl.keep["Region"])):
        sl.keep["Country"].add(r["t"])
        sl.rel("Region", "IN_COUNTRY", "Country", r["f"], r["t"])


def merge_organizations(st: Stage, sl: Slice) -> None:
    """One node per organization name: an organization with no profile (no `importance`) that shares its
    name with another kept organization is the same entity seen from another page, so it is merged into
    the profiled one (else into the lowest uri) and its edges are moved."""
    rows = st.q("UNWIND $u AS u MATCH (o:Organization {uri: u}) RETURN o.uri AS uri, o.name AS name, o.importance AS importance",
                u=sorted(sl.keep["Organization"], key=b))
    groups: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        if r["name"]:
            groups[r["name"].casefold()].append(r)
    alias: dict[str, str] = {}
    for g in groups.values():
        if len(g) > 1:
            target = min(g, key=lambda r: (r["importance"] is None, b(r["uri"])))
            for r in g:
                if r["uri"] != target["uri"] and r["importance"] is None:
                    alias[r["uri"]] = target["uri"]
    for key in list(sl.rels):
        a, t, z = key
        if "Organization" not in (a, z):
            continue
        moved: dict[tuple, dict] = {}
        for (f, to), props in sl.rels[key].items():
            f2 = alias.get(f, f) if a == "Organization" else f
            t2 = alias.get(to, to) if z == "Organization" else to
            if a == z == "Organization" and f2 == t2:
                continue
            moved.setdefault((f2, t2), props)
        sl.rels[key] = moved
    sl.keep["Organization"] -= set(alias)
    sl.notes["duplicate_organizations_merged"] = [f"{k} -> {v}" for k, v in sorted(alias.items())]


# A summary that is a scraped profile, or a role that is not a business role.
NOT_BUSINESS_RE = re.compile(r"(?i)eingeloggte Mitglieder|^\s*(?:former )?(?:student|intern|estagi\w*|bachelorand|praktikant\w*|employee|"
                             r"assurance staff|dishwasher|retired|im ruhestand|salari\w*|follower of|planta de)\b")


def prune_people(st: Stage, sl: Slice) -> None:
    rows = st.q("UNWIND $u AS u MATCH (p:Person {uri: u}) RETURN p.uri AS uri, p.summary AS summary", u=sorted(sl.keep["Person"], key=b))
    drop = {r["uri"] for r in rows if r["summary"] and NOT_BUSINESS_RE.search(r["summary"])}
    for key in list(sl.rels):
        a, t, z = key
        if "Person" in (a, z):
            sl.rels[key] = {e: p for e, p in sl.rels[key].items() if (e[0] if a == "Person" else e[1] if z == "Person" else None) not in drop}
    sl.keep["Person"] -= drop
    sl.notes["people_left_out_for_a_profile_summary_or_a_non_business_role"] = len(drop)


def naics_parent(code: str, level: int) -> str:
    """The code one level up: level L has L+1 significant digits (level 1 is the two-digit sector)."""
    return code[:level] + "0" * (6 - level)


def industry(st: Stage, sl: Slice, kept: list[str]) -> None:
    for r in st.q("UNWIND $u AS u MATCH (o:Organization {uri: u})-[:HAS_CATEGORY]->(c:IndustryCategory) RETURN o.uri AS f, c.uri AS t", u=kept):
        sl.keep["IndustryCategory"].add(r["t"])
        sl.rel("Organization", "HAS_CATEGORY", "IndustryCategory", r["f"], r["t"])
    for r in st.q("UNWIND $u AS u MATCH (o:Organization {uri: u})-[:CLASSIFIED_AS]->(c:NAICSCode) RETURN o.uri AS f, c.code AS t", u=kept):
        sl.keep["NAICSCode"].add(r["t"])
        sl.rel("Organization", "CLASSIFIED_AS", "NAICSCode", r["f"], r["t"])
    levels = {r["code"]: r["level"] for r in st.q("MATCH (c:NAICSCode) RETURN c.code AS code, c.level AS level")}
    for code, level in levels.items():
        if not re.fullmatch(r"\d{6}", code) or not isinstance(level, int) or not 1 <= level <= 5 or code[level + 1:].strip("0"):
            fail(f"NAICS code {code!r} at level {level!r} does not follow the six-digit, zero-padded scheme")
    todo = sorted(sl.keep["NAICSCode"])
    added = 0
    while todo:
        code = todo.pop()
        level = levels[code]
        if level == 1:
            continue
        parent = naics_parent(code, level)
        if parent not in levels or levels[parent] != level - 1:
            fail(f"NAICS code {code} (level {level}) has no parent {parent} at level {level - 1} in the taxonomy")
        sl.rel("NAICSCode", "BROADER", "NAICSCode", code, parent)
        if parent not in sl.keep["NAICSCode"]:
            sl.keep["NAICSCode"].add(parent)
            todo.append(parent)
            added += 1
    sl.notes["naics_parents_added"] = added


def revenue(st: Stage, sl: Slice, kept: list[str], rows_out: dict) -> None:
    """`yearlyRevenues` strings become AnnualRevenue nodes, one per year and currency (the source
    sometimes gives a year in two currencies); the organization keeps revenueValue/Currency. A
    second value for the same year and currency (a restatement) is dropped: the one the source lists
    first is kept. Values without a year ("None: 4999999.0 USD", a revenue band) are skipped."""
    skipped_no_year: list[str] = []
    rows = st.q("UNWIND $u AS u MATCH (o:Organization {uri: u}) WHERE o.yearlyRevenues IS NOT NULL "
                "RETURN o.uri AS uri, o.yearlyRevenues AS ys, o.revenueValue AS rv, o.revenueCurrency AS rc", u=kept)
    mismatched: list[str] = []
    two_currencies: list[str] = []
    second_values: list[str] = []
    implausible: list[str] = []
    for r in rows:
        years: dict[tuple[int, str], float] = {}
        for s in r["ys"]:
            m = YEARLY_RE.match(s)
            if not m:
                if NO_YEAR_RE.match(s):
                    skipped_no_year.append(f"{r['uri']}: {s}")
                    continue
                fail(f"{r['uri']}: yearlyRevenues value {s!r} does not parse")
            year, value, cur = int(m.group(1)), float(m.group(2)), m.group(3)
            if (year, cur) in years:
                if years[(year, cur)] != value:
                    second_values.append(f"{r['uri']}: {s!r} (kept {years[(year, cur)]!r}, listed first)")
                continue
            years[(year, cur)] = value
        for (year, cur), value in sorted(years.items()):
            if value < SLICE["revenue_floor"]:
                implausible.append(f"{r['uri']}: {year}: {value!r} {cur}")
                continue
            rid = f"{r['uri']}:revenue:{year}:{cur}"
            rows_out[rid] = {"id": rid, "year": year, "value": value, "currency": cur}
            sl.keep["AnnualRevenue"].add(rid)
            sl.rel("Organization", "REPORTED", "AnnualRevenue", r["uri"], rid)
        if len({y for y, _ in years}) != len(years):
            two_currencies.append(r["uri"])
        if years:
            last = max(y for y, _ in years)
            if r["rv"] is not None and years.get((last, r["rc"])) != r["rv"]:
                mismatched.append(r["uri"])
    sl.notes["revenue_values_without_year_skipped"] = skipped_no_year
    sl.notes["revenue_value_not_the_latest_year"] = len(mismatched)
    sl.notes["revenue_orgs_with_a_year_in_two_currencies"] = two_currencies
    sl.notes["revenue_second_values_for_a_year_dropped"] = second_values
    sl.notes["revenue_values_below_the_floor_left_out"] = implausible


def filings(st: Stage, sl: Slice, anchor: list[str]) -> None:
    rows = st.q(
        "UNWIND $u AS u MATCH (a:Organization {uri: u}) "
        "CALL (a) { MATCH (a)-[:FILED]->(s:SECFiling) WHERE s.formType IN $forms RETURN s, true AS listed "
        "UNION MATCH (a)-[:FILED]->(s:SECFiling) WHERE NOT s.formType IN $forms OR s.formType IS NULL "
        "WITH s ORDER BY s.filingDate DESC, s.id LIMIT $cap RETURN s, false AS listed } "
        "RETURN a.uri AS f, s.id AS t, listed", u=anchor, forms=SLICE["filings_all_forms"], cap=SLICE["filings_other_per_anchor"])
    other = Counter()
    for r in rows:
        sl.keep["SECFiling"].add(r["t"])
        sl.rel("Organization", "FILED", "SECFiling", r["f"], r["t"])
        other[r["f"]] += 0 if r["listed"] else 1
    if other and max(other.values()) > SLICE["filings_other_per_anchor"]:
        fail("filings: the cap on other forms was exceeded")


def patents(st: Stage, sl: Slice, anchor: list[str]) -> None:
    rows = st.q(
        "UNWIND $u AS u MATCH (a:Organization {uri: u}) "
        "CALL (a) { MATCH (a)-[:APPLIED_FOR|ASSIGNED]->(p:Patent) WHERE p.patentNumber IS NOT NULL "
        "WITH DISTINCT p ORDER BY p.importance DESC, p.uri LIMIT $cap RETURN p } RETURN a.uri AS a, p.uri AS p",
        u=anchor, cap=SLICE["patents_per_anchor"])
    per = Counter(r["a"] for r in rows)
    if per and max(per.values()) > SLICE["patents_per_anchor"]:
        fail("patents: the cap per anchor was exceeded")
    sl.keep["Patent"].update(r["p"] for r in rows)
    kept = sorted(sl.keep["Patent"])
    for r in st.q("UNWIND $ids AS id MATCH (a:Organization)-[e:APPLIED_FOR|ASSIGNED]->(p:Patent {uri: id}) WHERE a.uri IN $orgs "
                  "RETURN a.uri AS f, type(e) AS ty, p.uri AS t", ids=kept, orgs=anchor):
        sl.rel("Organization", r["ty"], "Patent", r["f"], r["t"])
    cpc = st.q("UNWIND $ids AS id MATCH (p:Patent {uri: id})-[:HAS_CPC_CLASS]->(c:CPCClass) RETURN p.uri AS f, c.code AS t", ids=kept)
    holders = Counter(r["t"] for r in cpc)
    for r in cpc:
        if holders[r["t"]] >= SLICE["cpc_min_patents"]:
            sl.keep["CPCClass"].add(r["t"])
            sl.rel("Patent", "HAS_CPC_CLASS", "CPCClass", r["f"], r["t"])
    sl.notes["cpc_classes_held_by_one_kept_patent_left_out"] = sum(1 for n in holders.values() if n < SLICE["cpc_min_patents"])
    for r in st.q("UNWIND $ids AS id MATCH (p:Patent {uri: id})-[:CITES]->(q:Patent) WHERE q.uri IN $ids RETURN p.uri AS f, q.uri AS t", ids=kept):
        sl.rel("Patent", "CITES", "Patent", r["f"], r["t"])


def technologies(st: Stage, sl: Slice, anchor: list[str]) -> None:
    """Of the technologies the fetch kept for each anchor (its 60 that most anchors use), those with a category
    beyond the generic ones, used by several anchors, the ones fewest anchors use first."""
    rows = st.q("UNWIND $u AS u MATCH (a:Organization {uri: u})-[:USES_TECHNOLOGY]->(t:Technology) RETURN a.uri AS a, t.name AS t, t.categories AS c", u=anchor)
    users = Counter(r["t"] for r in rows)
    generic = set(SLICE["technology_generic_categories"])
    specific = {r["t"] for r in rows if any(c not in generic for c in (r["c"] or []))}
    per: dict[str, set[str]] = defaultdict(set)
    for r in rows:
        if r["t"] in specific and users[r["t"]] >= SLICE["technology_min_anchors"]:
            per[r["a"]].add(r["t"])
    sl.notes["technologies_left_out_for_a_generic_category_only"] = len({r["t"] for r in rows} - specific)
    for a, names in per.items():
        for name in sorted(names, key=lambda n: (users[n], b(n)))[:SLICE["technologies_per_anchor"]]:
            sl.keep["Technology"].add(name)
            sl.rel("Organization", "USES_TECHNOLOGY", "Technology", a, name)


def articles(st: Stage, sl: Slice, anchor: list[str]) -> None:
    rows = st.q(
        "UNWIND $u AS u MATCH (a:Organization {uri: u}) "
        "CALL (a) { MATCH (x:Article)-[:MENTIONS]->(a) WHERE x.language = 'en' AND x.date IS NOT NULL "
        "WITH x ORDER BY x.date DESC, x.uri LIMIT $cap RETURN x } RETURN a.uri AS a, x.uri AS x",
        u=anchor, cap=SLICE["articles_per_anchor"])
    per = Counter(r["a"] for r in rows)
    if per and max(per.values()) > SLICE["articles_per_anchor"]:
        fail("articles: the cap per anchor was exceeded")
    sl.keep["Article"].update(r["x"] for r in rows)
    kept = sorted(sl.keep["Article"])
    for r in st.q("UNWIND $ids AS id MATCH (x:Article {uri: id})-[:MENTIONS]->(o:Organization) WHERE o.uri IN $orgs "
                  "RETURN x.uri AS f, o.uri AS t", ids=kept, orgs=sorted(sl.keep["Organization"])):
        sl.rel("Article", "MENTIONS", "Organization", r["f"], r["t"])
    rows = st.q(
        "UNWIND $ids AS id MATCH (x:Article {uri: id}) "
        "CALL (x) { MATCH (x)-[:HAS_CHUNK]->(c:Chunk) WITH c ORDER BY c.index, c.id LIMIT $cap RETURN c } "
        "RETURN x.uri AS f, c.id AS t, c.index AS i", ids=kept, cap=SLICE["chunks_per_article"])
    per = Counter(r["f"] for r in rows)
    if per and max(per.values()) > SLICE["chunks_per_article"]:
        fail("chunks: the cap per article was exceeded")
    for r in rows:
        sl.keep["Chunk"].add(r["t"])
        sl.rel("Article", "HAS_CHUNK", "Chunk", r["f"], r["t"])


# ---------------------------------------------------------------------------------------------
# Values and cells.

def redact(v: str, what: str, report: Counter) -> str:
    """HTML unescaped, contact details and links replaced by their marks, a birth year dropped from a person's summary."""
    w = HTML_TAG_RE.sub("", v)
    if w != v:
        report[f"values with HTML tags stripped in {what}"] += 1
    u = html.unescape(w)
    if u != w:
        report[f"values with HTML entities unescaped in {what}"] += 1
    v = u
    for name, rx, mark in REDACTIONS:
        v, n = rx.subn(mark, v)
        if n:
            report[f"{name} replaced in {what}"] += n
    if what == "Person.summary":
        v, n = BORN_RE.subn("", v)
        report["birth years dropped in Person.summary"] += n
    return v


def to_value(label: str, prop: str, typ: str, v, report: Counter):
    """A staging value as the exported type, or None. Fails on a value of the wrong kind."""
    if v is None:
        return None
    what = f"{label}.{prop}"
    if typ == "STRING":
        if not isinstance(v, str):
            fail(f"{what}: {type(v).__name__} where STRING was expected")
        if (label, prop) == ("Article", "pageUrl") and SOCIAL_RE.search(v):
            report["article page URLs on a social network left empty"] += 1      # a post by a private person, not a news page
            return None
        if (label, prop) in REDACT:
            v = redact(v, what, report)
        if not v.strip():
            report[f"empty strings left out in {what}"] += 1
            return None
        return v
    if typ == "INTEGER":
        if isinstance(v, bool) or not isinstance(v, int):
            fail(f"{what}: {v!r} is not an INTEGER")
        return v
    if typ == "FLOAT":
        if isinstance(v, bool) or not isinstance(v, (int, float)):
            fail(f"{what}: {v!r} is not a FLOAT")
        if isinstance(v, int):
            report[f"integers widened to FLOAT in {what}"] += 1
        v = float(v)
        if not math.isfinite(v):
            fail(f"{what}: {v!r} is not finite")
        if (label, prop) in FLOAT32_AMOUNTS and v == int(v) and abs(v) >= 2 ** 24 and struct.unpack("<f", struct.pack("<f", v))[0] == v:
            v = float(f"{v:.7g}")       # stored as a 32-bit float at the source: 249999998976.0 is 250000000000.0
            report[f"32-bit float amounts rounded to 7 digits in {what}"] += 1
        return v
    if typ == "BOOLEAN":
        if not isinstance(v, bool):
            fail(f"{what}: {v!r} is not a BOOLEAN")
        return v
    if typ == "DATE":
        if isinstance(v, _dt.datetime) or not isinstance(v, _dt.date):
            fail(f"{what}: {v!r} is not a DATE")
        return v
    if typ == "ZONED DATETIME":
        if not isinstance(v, _dt.datetime) or v.utcoffset() != _dt.timedelta(0):
            fail(f"{what}: {v!r} is not a ZONED DATETIME in UTC")
        return v
    if typ == "LIST<STRING>":
        if not isinstance(v, list) or not all(isinstance(x, str) and x.strip() for x in v):
            fail(f"{what}: {v!r} is not a list of non-empty strings")
        for x in v:
            if LIST_DELIMITER in x:
                fail(f"{what}: {x!r} contains the list delimiter {LIST_DELIMITER!r}")
        return list(v) or None
    if typ == "POINT":
        return v   # built by the caller from latitude and longitude
    fail(f"{what}: unknown type {typ}")


def cell(typ: str, v) -> str:
    if v is None:
        return ""
    if typ == "STRING":
        return v
    if typ == "INTEGER":
        return str(v)
    if typ == "FLOAT":
        return repr(v)
    if typ == "BOOLEAN":
        return "true" if v else "false"
    if typ == "DATE":
        return v.isoformat()
    if typ == "ZONED DATETIME":
        s = v.astimezone(_dt.timezone.utc).replace(tzinfo=None).isoformat()
        return s + "Z"
    if typ == "POINT":
        lat, lon = v
        return f"{{latitude: {lat!r}, longitude: {lon!r}}}"
    if typ == "LIST<STRING>":
        return LIST_DELIMITER.join(v)
    raise AssertionError(typ)


DATETIME_RE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$")
POINT_RE = re.compile(r"^\{latitude: (\S+), longitude: (\S+)\}$")


def parses(typ: str, s: str) -> bool:
    """Whether a non-empty cell is a value of its declared type, in exactly the written form."""
    try:
        if typ == "STRING":
            return bool(s.strip())
        if typ == "INTEGER":
            return re.fullmatch(r"-?(0|[1-9]\d*)", s) is not None
        if typ == "FLOAT":
            f = float(s)
            return math.isfinite(f) and repr(f) == s
        if typ == "BOOLEAN":
            return s in ("true", "false")
        if typ == "DATE":
            return _dt.date.fromisoformat(s).isoformat() == s
        if typ == "ZONED DATETIME":
            return DATETIME_RE.match(s) is not None and _dt.datetime.fromisoformat(s[:-1] + "+00:00") is not None
        if typ == "POINT":
            m = POINT_RE.match(s)
            if not m:
                return False
            lat, lon = float(m.group(1)), float(m.group(2))
            return repr(lat) == m.group(1) and repr(lon) == m.group(2) and -90 <= lat <= 90 and -180 <= lon <= 180
        if typ == "LIST<STRING>":
            return all(x.strip() for x in s.split(LIST_DELIMITER))
    except ValueError:
        return False
    return False


# ---------------------------------------------------------------------------------------------
# Reading node rows from the staging database.

def node_rows(st: Stage, sl: Slice, report: Counter, revenue_rows: dict, bad_dates: list[str]) -> tuple[dict, dict]:
    """label -> {key: {property: value}}, and the chunk vectors by chunk key."""
    out: dict[str, dict] = {}
    vectors: dict[str, list[float]] = {}
    for label, spec in NODE.items():
        keys = sorted(sl.keep[label], key=b)
        if label == "AnnualRevenue":
            out[label] = {k: revenue_rows[k] for k in keys}
            continue
        props = {p: t for p, t in spec["cols"]}
        skey = "uri" if label == "Region" else spec["key"]       # Region's key `id` is the staging `uri`
        reads = [p for p in props if p not in ("location",) and not (label == "Region" and p == "id")]
        if label == "City":
            reads += ["latitude", "longitude"]
        if label == "Chunk":
            reads.append("embedding_sbert")
        proj = ", ".join(f"n.{ident(p)} AS {ident(p)}" for p in reads)
        rows = {}
        for i in range(0, len(keys), 2000):
            for r in st.q(f"UNWIND $keys AS k MATCH (n:{ident(label)} {{{ident(skey)}: k}}) RETURN n.{ident(skey)} AS __key, {proj}", keys=keys[i:i + 2000]):
                rows[r["__key"]] = r
        missing = [k for k in keys if k not in rows]
        if missing:
            fail(f"{label}: {len(missing)} kept keys are not in the staging database (first: {missing[0]})")
        table = {}
        for k in keys:
            r = rows[k]
            row = {}
            for p, t in spec["cols"]:
                if label == "Region" and p == "id":
                    row[p] = k
                elif label == "City" and p == "location":
                    lat, lon = r["latitude"], r["longitude"]
                    if lat is None or lon is None:
                        report["cities without latitude/longitude"] += 1
                        row[p] = None
                    else:
                        row[p] = (to_value(label, "latitude", "FLOAT", lat, report), to_value(label, "longitude", "FLOAT", lon, report))
                elif label == "Patent" and p in ("applicationDate", "grantedDate"):
                    v = r[p]
                    if v is None:
                        row[p] = None
                    else:
                        if not isinstance(v, str):
                            fail(f"Patent.{p}: {v!r} is not the source's date string")
                        try:
                            d = _dt.date.fromisoformat(v)
                            if d.isoformat() != v:
                                raise ValueError(v)
                            row[p] = d
                        except ValueError:
                            bad_dates.append(f"{k} {p} {v!r}")
                            row[p] = None
                else:
                    row[p] = to_value(label, p, t, r[p], report)
                    if label == "Investment" and p == "date" and row[p] is not None and row[p].year < SLICE["investment_earliest_year"]:
                        report["investment dates before the earliest year left empty"] += 1
                        row[p] = None
            if row[spec["key"]] is None:
                fail(f"{label}: a row has no key")
            table[k] = row
            if label == "Chunk":
                v = r["embedding_sbert"]
                values = getattr(v, "values", None)
                if values is None or len(values) != VECTOR_DIM:
                    fail(f"Chunk {k}: no {VECTOR_DIM}-d embedding_sbert")
                vectors[k] = list(values)
        out[label] = table
    return out, vectors


# ---------------------------------------------------------------------------------------------
# Writing.

def write_csv(path: Path, header: list[str], rows: list[list[str]]) -> None:
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n", quoting=csv.QUOTE_MINIMAL)
    w.writerow(header)
    w.writerows(rows)
    path.write_bytes(buf.getvalue().encode("utf-8"))


def file_entry(path: Path) -> dict:
    data = path.read_bytes()
    return {"bytes": len(data), "sha256": hashlib.sha256(data).hexdigest()}


def build(st: Stage, out: Path) -> dict:
    report: Counter = Counter()
    sl = Slice()
    anchor = anchors(st, sl)
    kept = rounds(st, sl, anchor)
    company_links(st, sl, kept)
    people(st, sl, anchor)
    places(st, sl, kept)
    industry(st, sl, kept)
    revenue_rows: dict = {}
    revenue(st, sl, kept, revenue_rows)
    filings(st, sl, anchor)
    patents(st, sl, anchor)
    technologies(st, sl, anchor)
    articles(st, sl, anchor)
    merge_organizations(st, sl)
    prune_people(st, sl)

    bad_dates: list[str] = []
    nodes, vectors_by_key = node_rows(st, sl, report, revenue_rows, bad_dates)
    clean_chunks(nodes, vectors_by_key, sl, report)
    vectors = [vectors_by_key[k] for k in sorted(nodes["Chunk"], key=b)]

    # Shared labels: members by label.
    members: dict[str, dict[str, list[str]]] = {
        "Investor": {"Organization": sorted({f for (f, _t) in sl.rels[("Organization", "INVESTED_IN", "Investment")]}, key=b),
                     "Person": sorted({f for (f, _t) in sl.rels[("Person", "INVESTED_IN", "Investment")]}, key=b)},
        "Place": {"City": sorted(nodes["City"], key=b), "Region": sorted(nodes["Region"], key=b)},
    }

    # Gates on the selection: keys unique per shared label, both ends of every relationship kept.
    for shared, (key, labels) in SHARED.items():
        seen: dict[str, str] = {}
        for label in labels:
            if NODE[label]["key"] != key:
                fail(f"{shared}: member {label} has key {NODE[label]['key']}, not {key}")
            for k in members[shared][label]:
                if k in seen:
                    fail(f"{shared}: key {k} is both a {seen[k]} and a {label}")
                seen[k] = label
    for (a, t, z), rows in sl.rels.items():
        for (f, to) in rows:
            if f not in nodes[a] or to not in nodes[z]:
                fail(f"(:{a})-[:{t}]->(:{z}): an end of {f} -> {to} is not in its node table")

    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    tables: dict[str, dict] = {}

    for stem, label, cols in NODES:
        rows = [[cell(t, nodes[label][k][p]) for p, t in cols] for k in sorted(nodes[label], key=b)]
        path = out / f"{stem}.csv"
        write_csv(path, [p for p, _ in cols], rows)
        tables[path.name] = {"kind": "node", "label": label, "key": [cols[0][0]],
                             "columns": [{"name": p, "property": p, "type": t} for p, t in cols],
                             "rows": len(rows), **file_entry(path)}
        if label == "Chunk":
            tables[path.name]["vectors"] = VECTOR_FILE

    for (a, t, z), props in sorted(RELS.items(), key=lambda kv: rel_stem(*kv[0])):
        ka, kz = NODE[a]["key"], NODE[z]["key"]
        edges = sl.rels.get((a, t, z), {})
        rows = []
        for (f, to) in sorted(edges, key=lambda e: (b(e[0]), b(e[1]))):
            p = edges[(f, to)]
            rows.append([f, to] + [cell(pt, to_value(f"{t}", pn, pt, p.get(pn), report)) for pn, pt in props])
        path = out / f"{rel_stem(a, t, z)}.csv"
        header = [f"from:{ka}", f"to:{kz}"] + [pn for pn, _ in props]
        write_csv(path, header, rows)
        entry = {"kind": "relationship", "type": t,
                 "from": {"label": a, "key": ka}, "to": {"label": z, "key": kz},
                 "key": header[:2],
                 "columns": [{"name": header[0], "end": "from", "property": ka, "type": "STRING"},
                             {"name": header[1], "end": "to", "property": kz, "type": "STRING"}]
                            + [{"name": pn, "property": pn, "type": pt} for pn, pt in props],
                 "rows": len(rows), **file_entry(path)}
        if (a, t, z) in START_VIA:
            entry["from"]["sharedLabel"] = START_VIA[(a, t, z)]
        tables[path.name] = entry

    for shared, (key, labels) in SHARED.items():
        for label in labels:
            path = out / f"{kebab(shared)}-{FILE_STEM[label]}.csv"
            keys = members[shared][label]
            write_csv(path, [key], [[k] for k in keys])
            tables[path.name] = {"kind": "label", "label": shared, "member": label, "key": [key],
                                 "columns": [{"name": key, "property": key, "type": "STRING"}],
                                 "rows": len(keys), **file_entry(path)}

    vpath = out / VECTOR_FILE
    with vpath.open("wb") as fh:
        for v in vectors:
            fh.write(struct.pack(f"<{VECTOR_DIM}f", *v))
    tables[VECTOR_FILE] = {"kind": "vectors", "label": "Chunk", "property": "embedding", "sourceProperty": "embedding_sbert",
                           "type": f"VECTOR<FLOAT32>({VECTOR_DIM})", "dimension": VECTOR_DIM, "encoding": "float32-le",
                           "rowsOf": "chunk.csv", "rows": len(vectors), **file_entry(vpath)}

    gate_files(out, tables)
    return {"tables": tables, "slice": sl, "report": report, "bad_dates": bad_dates, "anchors": anchor, "nodes": nodes,
            "members": members}


# ---------------------------------------------------------------------------------------------
# Gates on the written files: each is read back and checked against its manifest entry.

def redacted_label(e: dict) -> str:
    """The label a REDACT entry names: a node's label, or a relationship's type."""
    return e["label"] if e["kind"] == "node" else e.get("type", "")


def gate_files(out: Path, tables: dict) -> None:
    keysets: dict[str, set] = {}
    for name, e in sorted(tables.items()):
        if e["kind"] == "vectors":
            continue
        data = (out / name).read_bytes()
        if data.startswith(b"\xef\xbb\xbf"):
            fail(f"{name}: has a BOM")
        if b"\r" in data:
            fail(f"{name}: holds a carriage return (line ends are LF, and no value may contain CR)")
        if not data.endswith(b"\n"):
            fail(f"{name}: no final newline")
        text = data.decode("utf-8")
        rows = list(csv.reader(io.StringIO(text, newline="")))
        header, body = rows[0], rows[1:]
        if header != [c["name"] for c in e["columns"]]:
            fail(f"{name}: header {header} is not the manifest's")
        if len(body) != e["rows"]:
            fail(f"{name}: {len(body)} rows, the manifest says {e['rows']}")
        nkey = len(e["key"])
        keys = [tuple(r[:nkey]) for r in body]
        if any(not all(k) for k in keys):
            fail(f"{name}: a row has an empty key")
        if len(set(keys)) != len(keys):
            dup = next(k for k, n in Counter(keys).items() if n > 1)
            fail(f"{name}: key {dup} repeats")
        if keys != sorted(keys, key=lambda k: tuple(b(x) for x in k)):
            fail(f"{name}: rows are not sorted by key in UTF-8 byte order")
        for r in body:
            if len(r) != len(header):
                fail(f"{name}: a row has {len(r)} cells, the header {len(header)}")
            for c, s in zip(e["columns"], r):
                if s == "":
                    continue
                if not parses(c["type"], s):
                    fail(f"{name}: column {c['name']} holds {s[:80]!r}, which is not a {c['type']}")
                if EMAIL_RE.search(s):
                    fail(f"{name}: column {c['name']} holds an e-mail address")
                if IMAGE_RE.search(s):
                    fail(f"{name}: column {c['name']} holds an image URL: {IMAGE_RE.search(s).group(0)[:100]}")
                if (e.get("label"), c["property"]) == ("Article", "pageUrl") and SOCIAL_RE.search(s):
                    fail(f"{name}: column {c['name']} holds a social link: {SOCIAL_RE.search(s).group(0)[:100]}")
                if (redacted_label(e), c["property"]) in REDACT:
                    for what, rx in LEAKS:
                        m = rx.search(s)
                        if m:
                            fail(f"{name}: column {c['name']} holds {what}: {s[max(0, m.start() - 20):m.end() + 20]!r}")
        if e["kind"] == "node":
            keysets[e["label"]] = {k[0] for k in keys}
        e["_keys"] = keys
    for name, e in tables.items():
        keys = e.pop("_keys", None)
        if e["kind"] == "relationship":
            for f, to in keys:
                if f not in keysets[e["from"]["label"]] or to not in keysets[e["to"]["label"]]:
                    fail(f"{name}: {f} -> {to} has an end missing from its node table")
        elif e["kind"] == "label":
            if not {k[0] for k in keys} <= keysets[e["member"]]:
                fail(f"{name}: a member key is missing from {e['member']}")
    v = tables[VECTOR_FILE]
    if v["bytes"] != v["rows"] * VECTOR_DIM * 4 or v["rows"] != tables["chunk.csv"]["rows"]:
        fail(f"{VECTOR_FILE}: {v['bytes']} bytes for {v['rows']} rows of {VECTOR_DIM}; chunk.csv has {tables['chunk.csv']['rows']}")
    for name, e in tables.items():
        if e["kind"] == "node":
            for c in e["columns"]:
                if c["property"] in DROPPED_EVERYWHERE:
                    fail(f"{name}: column {c['property']} is one of the excluded properties")


DROPPED_EVERYWHERE = {"emailAddresses", "phoneNumbers", "imageUrl", "logoUrl", "facebookUri", "twitterUri", "linkedInUri",
                      "githubUri", "angellistUri", "crunchbaseUri", "monthlyTraffic", "monthlyTrafficGrowth", "remoteScore",
                      "embedding_3_small", "allNames", "yearlyRevenues"}


# ---------------------------------------------------------------------------------------------

def manifest(st: Stage, built: dict) -> dict:
    snap = st.q("MATCH (s:Snapshot {id: 'companies2'}) RETURN s.fetchedAt AS fetchedAt, s.neo4jVersion AS v, s.neo4jEdition AS e, "
                "s.database AS d, s.sourceNodes AS n, s.sourceRelationships AS r, s.caps AS caps")
    if len(snap) != 1:
        fail("the staging database has no Snapshot node: rebuild it with harness/fetch.py")
    s = snap[0]
    tables = built["tables"]
    nodes = Counter()
    rels = Counter()
    for e in tables.values():
        if e["kind"] == "node":
            nodes[e["label"]] += e["rows"]
        elif e["kind"] == "relationship":
            rels[e["type"]] += e["rows"]
    return {
        "format": 1,
        "source": {
            "name": "companies2",
            "description": "Neo4j's public companies2 demo database: Diffbot knowledge-graph entities joined with SEC filings, patents and news",
            "fetchedAt": cell("ZONED DATETIME", s["fetchedAt"]),
            "neo4jVersion": s["v"], "neo4jEdition": s["e"], "database": s["d"],
            "sourceNodes": s["n"], "sourceRelationships": s["r"],
            "fetch": json.loads(s["caps"]),
        },
        "slice": SLICE,
        "rules": RULES,
        "anchorRule": f"the top {SLICE['anchors']} Organization nodes with importance, by importance descending, then uri ascending",
        "csv": {"encoding": "utf-8", "bom": False, "lineEnd": "\n", "header": True, "quoting": "RFC 4180, minimal",
                "missing": "empty cell", "listDelimiter": LIST_DELIMITER, "rowOrder": "key columns, UTF-8 bytes ascending",
                "cells": {"STRING": "as is", "INTEGER": "decimal", "FLOAT": "shortest round-trip (Python repr)",
                          "BOOLEAN": "true or false", "DATE": "YYYY-MM-DD", "ZONED DATETIME": "ISO 8601 in UTC, ending in Z",
                          "POINT": "{latitude: <float>, longitude: <float>}, WGS-84 (SRID 4326)",
                          "LIST<STRING>": f"items joined with {LIST_DELIMITER!r}; no item contains it"}},
        "sharedLabels": {k: {"key": key, "members": labels} for k, (key, labels) in SHARED.items()},
        "redactions": {"columns": sorted(f"{l}.{p}" for l, p in REDACT),
                       "email": {"pattern": EMAIL_RE.pattern, "replacement": EMAIL_MARK},
                       "imageLink": {"pattern": IMAGE_RE.pattern, "replacement": IMAGE_MARK}},
        "tables": {k: tables[k] for k in sorted(tables)},
        "totals": {
            "nodes": dict(sorted(nodes.items())), "relationships": dict(sorted(rels.items())),
            "nodeCount": sum(nodes.values()), "relationshipCount": sum(rels.values()),
            "files": len(tables) + 1,
            "bytes": sum(e["bytes"] for e in tables.values()),
            "bytesWithoutVectors": sum(e["bytes"] for k, e in tables.items() if k != VECTOR_FILE),
        },
    }


def write_manifest(out: Path, m: dict) -> None:
    (out / "manifest.json").write_bytes((json.dumps(m, indent=2, sort_keys=True, ensure_ascii=False) + "\n").encode("utf-8"))


def run(out: Path, staging: Path) -> dict:
    st = Stage(staging)
    try:
        built = build(st, out)
        m = manifest(st, built)
    finally:
        st.close()
    write_manifest(out, m)
    built["manifest"] = m
    return built


def summarize(built: dict) -> None:
    t = built["tables"]
    rows = lambda *names: sum(t[n]["rows"] for n in names)
    links = [f"organization-{kebab(x)}-organization.csv" for x in SLICE["company_links"]]
    parts = {
        "Organizations": rows("organization.csv"),
        "Company links": rows(*links),
        "People": rows("person.csv"),
        "Funding rounds": rows("investment.csv"),
        "Places": rows("city.csv", "region.csv", "country.csv"),
        "Industry": rows("industry-category.csv", "naics-code.csv"),
        "Revenue": rows("annual-revenue.csv"),
        "Filings": rows("sec-filing.csv"),
        "Patents": rows("patent.csv", "cpc-class.csv"),
        "Technology": rows("technology.csv"),
        "Articles": rows("article.csv"),
        "Chunks": rows("chunk.csv"),
    }
    for part, n in parts.items():
        say(f"{part:15} {n:>7,}")
    for k, v in sorted(built["report"].items()):
        if v:
            say(f"{k}: {v}")
    for k, v in sorted(built["slice"].notes.items()):
        say(f"{k}: {len(v) if isinstance(v, list) else v}")
        if isinstance(v, list) and len(v) <= 5:
            for x in v:
                say(f"  {x}")
    say(f"patent dates that do not parse (left empty): {len(built['bad_dates'])}")
    for x in built["bad_dates"]:
        say(f"  {x}")
    tot = built["manifest"]["totals"]
    say(f"{tot['nodeCount']:,} nodes, {tot['relationshipCount']:,} relationships, {tot['files']} files, "
        f"{tot['bytes'] / 1e6:.2f} MB ({tot['bytesWithoutVectors'] / 1e6:.2f} MB without the vectors)")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=OUT, help="output directory (default: data/tables/)")
    ap.add_argument("--check", action="store_true", help="build in a temporary directory and compare with --out")
    ap.add_argument("--staging", type=Path, default=STAGING, help="the staging database (default: .cache/ex02/companies2.rl)")
    args = ap.parse_args()
    if args.check:
        with tempfile.TemporaryDirectory(prefix="ex02-export-") as tmp:
            built = run(Path(tmp) / "tables", args.staging)
            summarize(built)
            a = {p.name: p.read_bytes() for p in (Path(tmp) / "tables").iterdir()}
            want = {p.name: p.read_bytes() for p in args.out.iterdir()} if args.out.is_dir() else {}
            diff = sorted(n for n in set(a) | set(want) if a.get(n) != want.get(n))
            if diff:
                for n in diff:
                    say(f"differs: {n}" + ("" if n in want else " (not committed)") + ("" if n in a else " (no longer built)"))
                fail(f"{len(diff)} files differ from {args.out}")
            say(f"{len(a)} files match {args.out}")
        return 0
    out = args.out.resolve()
    if out.exists() and (not out.is_dir() or (any(out.iterdir()) and not (out / "manifest.json").is_file())):
        fail(f"{out} exists and is not a previous export (no manifest.json): it is not touched")
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=f".{out.name}-export-", dir=out.parent))
    try:
        built = run(tmp / "tables", args.staging)       # every gate runs here; `out` is replaced only when all passed
        summarize(built)
        if out.exists():
            shutil.rmtree(out)
        (tmp / "tables").rename(out)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    say(f"wrote {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
