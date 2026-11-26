# Where `data/` comes from

Two datasets live here. `tables/` is a slice of Neo4j's companies2 demo database (the first section
below). Everything else is the corporate-events demo (the second section).

## `tables/`: a companies2 snapshot

**What it is.** A slice of `companies2`, Neo4j's public demo database at `demo.neo4jlabs.com`:
Diffbot knowledge-graph entities (organizations, people, places, industries, technologies, funding
rounds) joined with SEC filings, patents and news articles split into chunks. The snapshot was
read on **2026-11-26** (`fetchedAt` 2026-11-26T20:00:24Z) from Neo4j 2026.05.0 enterprise, when
the database held 568,315 nodes and 2,530,106 relationships. The repository's owner cleared the
article text (chunk text and titles) for publishing here.

**Real companies and people appear**, as the source described them on that day. The data is a
dated snapshot of an automatically built knowledge graph: it may be out of date, incomplete or
wrong (for example, organizations often carry several "primary" offices, and some company names
and rankings are odd). Nothing here is checked against any other source.

**How it is made.** Two scripts, both run by hand from the repository root, never by `run.sh`:

1. `harness/fetch.py` (online) copies a generous superset, anchored on the top 500 organizations by
   `importance`, into a local Relate database, `.cache/ex02/companies2.rl` (git-ignored). It reads
   only named properties, so the excluded ones below never leave the server.
2. `harness/export.py` (offline) opens that database read-only through the `relate-db` binding,
   selects the slice below with Cypher, reshapes it, checks it, and writes `tables/`.
   `tables/manifest.json` describes every file exactly: kind, label or type, end labels, key,
   every column's property and type, row count, byte size and sha256, the rules and caps, and the
   snapshot.

### The slice

Anchored on the **top 150 organizations by `importance`** (ties broken by `uri`).

| Part | Rule | Rows |
|---|---|---|
| Organizations | the anchors, plus every organization that invested in an anchor's funding round; a profile-less duplicate by name is merged into the other (3) | 398 |
| Company links | `HAS_SUBSIDIARY`, `HAS_COMPETITOR`, `HAS_SUPPLIER`, `HAS_CUSTOMER`, `HAS_PARTNER`, `PREDECESSOR` between kept organizations, as recorded (no reverse edges added) | 6,155 |
| People | every CEO, board member and founder of an anchor, and every person who invested in a kept round, less scraped profiles and non-business roles (28) | 2,905 |
| Funding rounds | every round an anchor received, with every investor | 456 rounds, 484 `INVESTED_IN` |
| Places | at most one `IN_CITY` per organization and city: an anchor keeps up to 10 primary offices and up to 5 other current ones, preferring cities where most organizations are; any other kept organization keeps the 10 offices the fetch read for it, primary first; their regions and countries | 650 cities, 260 regions, 59 countries |
| Industry | every industry category and NAICS code of a kept organization, plus the NAICS codes above them | 203 categories, 713 codes |
| Revenue | one `AnnualRevenue` per year and currency of a kept organization, less one under 1,000,000 | 2,412 |
| Filings | per anchor, every 10-K, 20-F, 40-F, DEF 14A and S-1, and the latest 8 other filings | 1,065 |
| Patents | per anchor, the 15 patents with details of highest `importance`; `APPLIED_FOR` and `ASSIGNED` edges from the anchors (the fetch read patent edges of its anchors only); citations among them; their CPC classes held by at least two kept patents | 1,464 patents, 1,530 CPC classes |
| Technology | per anchor, from the 60 technologies the fetch kept for it (the ones most anchors use): up to 30 with a category other than the generic "Software", used by at least 3 anchors, the least common first | 204 |
| Articles | per anchor, the latest 8 English, dated articles that mention it | 1,012 |
| Chunks | the first 4 chunks of each kept article, with its 384-d vector, less junk (76) | 1,845 |

In all 15,176 nodes and 38,984 relationships, 9.6 MB of CSV and 2.8 MB of vectors.

### Reshaped

- **`Investor`** is a second label on every kept organization and person with an `INVESTED_IN`
  edge (`investor-organization.csv`, `investor-person.csv`), so `INVESTED_IN` starts at one label.
  Its key is `uri`, which both carry.
- **`Place`** is a second label on every City and Region (`place-city.csv`, `place-region.csv`),
  so `IN_COUNTRY` starts at one label. Its key is `id`: a City's `id` as in the source
  (`name|region|country`), and a Region's `id`, which holds the source's Region `uri` (renamed so
  the two members share a key name).
- **City location.** `latitude` and `longitude` become one `location` POINT (WGS-84).
- **Head office.** The source flags several current offices of one organization as `isPrimary`
  (Apple has ten). `IN_CITY.isHeadOffice` marks one where the data says which: the only current
  primary city, else the only current primary city that the organization's own summary or
  description names. It is `true` on that edge and `false` on the organization's other edges. Where
  neither settles it (148 of the 214 organizations that have offices) it is empty on all of them.
  Read `isPrimary` as "a main office".
- **Patent dates.** `applicationDate` and `grantedDate`, strings in the source, become DATE. All
  values parsed; one that did not would be left empty and listed by the export.
- **Yearly revenue.** Each `yearlyRevenues` string ("2025: 281724000000.0 USD") becomes
  `(:Organization)-[:REPORTED]->(:AnnualRevenue {id, year, value, currency})`, keyed
  `<organization uri>:revenue:<year>:<currency>` (the source sometimes gives one year in two
  currencies). Where the source lists a second value for the same year and currency (a
  restatement), the one listed first is kept. The organization keeps its own `revenueValue` and
  `revenueCurrency`, which is usually the latest audited year and not always the newest
  `AnnualRevenue`.
- **NAICS hierarchy.** `(:NAICSCode)-[:BROADER]->(:NAICSCode)`, from narrower to broader, is derived
  from the six-digit, zero-padded codes and their `level` (a level-L code has L+1 significant
  digits; its parent keeps the first L). The range sectors are several level-1 codes with one
  name in the source (310000, 320000 and 330000 are all "Manufacturing"; 440000 and 450000
  "Retail Trade"; 480000 and 490000 "Transportation and Warehousing"), and each subsector rolls up
  to the code its digits name.
- **Chunk vectors** go in `chunk-embeddings.f32` (little-endian Float32, 384 per chunk, in
  `chunk.csv`'s row order) as the property `embedding`. They are the source's `embedding_sbert`,
  sentence-transformers all-MiniLM-L6-v2, unit length, unchanged.

### Cleaned

- Free text (chunk text, article titles, office addresses, organization and person summaries, patent
  abstracts) has contact details replaced by marks: e-mail addresses, including ones written to dodge
  harvesters ("name ( @ ) company dot com") and cut-off ones (`[e-mail removed]`, 86 replacements), phone
  and fax numbers (`[phone number removed]`, 68), social-network links (`[social link removed]`, 26),
  @handles (`[handle removed]`, 92) and image links (`[image link removed]`, 1). A birth year in a
  person's summary ("(born 1983)") is dropped (58). HTML tags are stripped and entities unescaped
  (15 values). The counts include text of chunks left out below. The export fails if any pattern survives. The vectors were made by the source before
  that, from the original text. An article's `pageUrl` that points at a social network is left empty (1).
- Chunks are left out when they are junk for a search by meaning (76 of the 1,921 the selection
  read): under 80 characters (28), not English prose, such as lists of share prices, tables and a
  few other-language texts (42), in another script (1), with broken encoding (2), or the same text as
  another chunk (3, the first is kept). 20 articles are left with no chunk.
- Duplicates by name: an organization with no profile that shares its name with another kept one
  (Barclays, SoftBank Group, Technology Venture Partners) is merged into it and its edges are moved.
  Persons are not merged: the source gives each its own `uri` and nothing here can tell two people
  of one name from one person, so a few names appear twice (Frank Weber, for one).
- People whose summary is a scraped profile ("Der Unternehmensname ist nur für eingeloggte Mitglieder
  sichtbar.") or whose role is not a business one (student, intern, employee, staff, retired and the
  like) are left out (28).
- Values that cannot be right are corrected or left out: amounts the source stores as 32-bit floats
  are rounded to seven digits (`249999998976.0` is `250000000000.0`; 493 values), a yearly revenue
  under 1,000,000 is left out (one: 19.22 EUR), and a funding round dated before 1960 has no date
  (one, 1922). Rounds dated before an organization's `foundingDate` are kept: the source's founding
  date is often a later reorganisation.
- Self-loops among company links (79 `HAS_SUBSIDIARY` edges from an organization to itself) are left
  out; so are relationship duplicates, empty strings and a second `IN_CITY` to the same city.

### Left out

E-mail addresses, phone numbers, image and logo URLs, social and data-aggregator links, traffic and
remote-work scores (never fetched as properties; the same kinds of detail inside free text are
replaced, see "Cleaned"); the 1536-d OpenAI vectors; `allNames` (noisy: unrelated
companies' names appear in it); `yearlyRevenues` (reshaped above); `motto`, `wikipediaUri` and
`stockFromDate` on organizations; `filingUrl` (the index page; `documentUrl` is kept); `postalCode`
on cities (one arbitrary code per city); `isPrimary` on industry categories (what it means on a
category shared by many organizations is not recorded); `language` (always English here), `siteName`, `date`,
`tokenSize` on chunks (constant or repeated from the article) and the `NEXT` chain between chunks
(the same order as `index`); `IN_CITY.street` (part of `address`); IPC classes (CPC classifies the same
patents), inventors and examiners; organizations one hop out from the anchors that are not kept.

### Files

One CSV per node label, one per relationship type and pair of end labels
(`<from>-<type>-<to>.csv`, end keys as `from:<key>` and `to:<key>`), one per shared label and member
label, the vector file, and `manifest.json`. RFC 4180, UTF-8 without BOM, LF line ends, a header
row and a final newline; rows sorted by key in UTF-8 byte order; the key column(s) first. A missing
value is an empty cell. Cells: STRING as is, INTEGER, FLOAT in shortest round-trip form, BOOLEAN
`true`/`false`, DATE `YYYY-MM-DD`, ZONED DATETIME ISO 8601 in UTC ending in `Z`, POINT
`{latitude: …, longitude: …}`, LIST<STRING> joined with `;`.

### Refreshing

```bash
bash -c 'source scripts/env.sh && uv run --group fetch python -I examples/02-wasm-text2cypher/harness/fetch.py'
uv run python -I examples/02-wasm-text2cypher/harness/export.py
git diff --stat examples/02-wasm-text2cypher/data/tables/   # then read the data diff before committing
```

The fetch needs the network and `EX02_NEO4J_URI`, `_USER`, `_PASSWORD` and `_DATABASE` in the root
`.env`. The export fails loudly on a repeated key, a relationship end missing from its node table,
a cell that does not parse as its type, an image link left in any value, an e-mail address, phone
number, social link or @handle left in free text, or a cap exceeded. `export.py --check` rebuilds into a temporary directory and compares with the
committed files. The source changes over time, so a refresh moves rows: update this section's
date and counts with it.

## The corporate-events demo

Everything here except this file is taken from the author's ontospec-knowledge-graph-extraction
project: an ontology-driven Text2Cypher web app (FastAPI, OpenAI, Neo4j), which this example ports
to a browser tab with no backend. That project is the repository owner's own work and is not
published; the owner moved these files here, and they carry this repository's terms.

| Here | From the source project | How |
|---|---|---|
| `corporate-events.ontology.yaml` | `ontologies/corporate-events.ontology.yaml` | copied, then the three changes below |
| `demo-graph.json` | `ontospec_kg/demo_graph.py` `NODES` and `EDGES` (the judged, entity-resolved demo graph) | `harness/capture_reference.py` |
| `canned.json` | `app/main.py` `CANNED`, `FALLBACK` and `SUGGESTED` (the offline answers) | `harness/capture_reference.py` |
| `reference/briefing-grounded.txt`, `reference/briefing-bare.txt` | `ontospec_kg/text2cypher.py` `build_schema_prompt(doc)` and `build_schema_prompt(doc, bare=True)` | `harness/capture_reference.py` |
| `reference/ddl.cypher` | `ontospec_kg/cypher.py` `all_statements(doc)`, one statement per line | `harness/capture_reference.py` |
| `reference/validate.json` | `ontospec_kg/text2cypher.py` `validate_cypher` on the script's `VALIDATE_CASES` | `harness/capture_reference.py` |
| `reference/compare.json` | `app/main.py` `_compare` on the script's `COMPARE_CASES` | `harness/capture_reference.py` |

**Changes to the ontology** (the document otherwise parses to the source's object; the capture
script checks that, ignoring `schema`):

1. `schema` points at the current published spec: `https://neo4j.com/docs/ontology-graph-spec/1.1.0/schema.json`
   instead of `…/1.0.0/schema.json`. 1.1.0 only adds optional `aliases` on properties, so the
   document needs nothing else.
2. The three type tokens with angle brackets are quoted: `type: "LIST<STRING>"` (twice) and
   `type: "VECTOR<FLOAT32>"`. Unquoted they are valid YAML, but the Ontology Graph Spec SDK's own
   YAML decoder (`@neo4j/ontology-graph-spec` 0.13.0) misreads them and refuses the document
   (`Neo4jType does not contain element with name ''`). The example never uses that decoder
   (lib/ogs.mjs parses YAML with js-yaml and hands the SDK JSON), but quoting keeps the file
   readable by the SDK's YAML decoder as well (checked: it reads this file).
3. The comment on line 9 names how this example validates the document instead of the source
   project's validation script.

**The ports must reproduce the reference files.** `web/briefing.js`, `web/ddl.js`,
`web/validate.js` and `web/compare.js` port the Python byte for byte; `harness/run.mjs` compares
them with `reference/` on every run and fails (`PIN: … changed`) when one stops matching.

**Re-capturing** (only after a change to the source project, never in `run.sh`):

```bash
uv run --no-project --with pyyaml==6.0.3 --with jsonschema==4.25.1 \
    python -I harness/capture_reference.py --source <ontospec-knowledge-graph-extraction checkout>
```

It refuses to write anything when `corporate-events.ontology.yaml` no longer parses to the source's
document; copy it again and re-apply the changes above first.
