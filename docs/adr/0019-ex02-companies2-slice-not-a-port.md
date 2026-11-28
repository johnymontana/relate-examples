# Example 02 runs on a slice of the companies2 demo database, and is no longer a port

Status: accepted · Decided: 2026-11-26 (02's D8, D12, D15, D23) · Scope: example 02 · Supersedes ADR-0011

ADR-0011 made example 02 a port of the repository owner's FastAPI app. The prompts, validator,
DDL and comparison were held byte for byte to that app's outputs, on its 38-node corporate-events
demo graph. That kept the browser version honest to its source. But on a graph that small, with a
document that used only the basics of the specification, the page could not show what an ontology
does for Text2Cypher. A model with the bare schema got most questions right, and there was nothing
to measure.

**Example 02 now runs on real data.** `data/tables/` is a slice of `companies2`, Neo4j's public
demo database at `demo.neo4jlabs.com`: Diffbot knowledge-graph entities joined with SEC filings,
patents and news. It is anchored on the top 150 organizations by `importance`, and holds 15,176 nodes
and 38,984 relationships, including 1,845 news chunks with their 384-d vectors. It was read on
2026-11-26. `data/SOURCE.md` records how it was cut, reshaped (shared labels: P10, D11; yearly
revenue as nodes; a NAICS hierarchy; points and dates) and cleaned, with the counts. It is
published on this basis:
- the source is a public demo database;
- the repository owner cleared the article text for publishing;
- contact details are removed from free text, and the export fails if any survive;
- `data/SOURCE.md`, the page's "About the data" panel and `site.json` say that it is a dated snapshot
  of an automatically built graph, and may be out of date or wrong.

The data is described by an Ontology Graph Spec 1.1 document written for it
(`data/companies.ontology.yaml`), and by the store's own account of itself
(`data/companies.schema.json`, D15). Nothing is held to an outside app any more. **What replaced the
byte-for-byte reference as the test:**
- **The reference queries.** 43 questions, each with a gold query and the ontology elements it uses
  (`data/questions.json`, D23). Every gold query returns the same rows in WASM and natively
  (`questions.txt`, `questions-native.txt`), and every answer is scored against those rows (D18).
- **The store digest.** The store is built from the document alone (D8 to D11). Its content digest
  (D12) is the same in WASM and in native Relate (`store.txt`, `native.txt`), and moves with every
  change it must see.
- **The document's gates.** The published JSON Schema, every SDK validation set with no issue, the
  document against the tables cell by cell (`document.txt`), its structure equal to the introspected
  document (`introspect.txt`), and all 245 of its rules, and the 6 lists whose every value must occur, holding on the loaded store
  (`store-checks.txt`, D14).

**The site also offers the data as a native Relate database file** (02's D58), so a visitor can keep
exploring it with the relate CLI. Git holds only the tables. The site's build makes `companies.rl` from
them with native Relate (`harness/store.py`, the same plan the tab runs), and publishes it with a
manifest, `database.json`, that the page reads before it offers the file. Two builds of the same
statements hold the same content in different bytes (P22), so the file is pinned by its content
digest (D12), the digest the WASM store has: the build refuses a file without it, the directory is
named by it, and the page states it. The Pages workflow installs the `relate-db` binding and fails
rather than publish a page without the file; a local build without the binding ships none and the
page says so.

The corporate-events document, demo graph, canned answers and captured reference outputs are
deleted. `harness/capture_reference.py` and `harness/run.mjs` are deleted too. Only the
behaviours the new code still uses kept their NOTES rows.

## Considered options

- **Commit the database file, or pin its bytes.** A 61 MB binary in Git would grow the history with
  every refresh, and its bytes cannot be reproduced by a rebuild (P22), so a byte hash could only pin
  one build. Rejected for a build-time file pinned by content.

- **Keep the port and add the real data beside it.** This was tried, and the two stood side by side
  for a while. It kept two pipelines in one page, and the port's byte-for-byte holds tested code the
  page no longer ran. Rejected.
- **Load the whole of companies2** (568,315 nodes). This is far beyond what a tab should download
  and load on every visit. Rejected for a slice anchored on the most important organizations.

## Consequences

- The page shows real companies and people as the source described them on 2026-11-26. A refresh
  (`harness/fetch.py` online, then `harness/export.py`) moves rows. It must be followed by the data
  diff read, `expected/`, the vectors and the recorded answers re-made, and `data/SOURCE.md`
  re-dated.
- `dist/` carries the tables (about 13 MB) and the database file (61 MB, downloaded only when a
  visitor asks for it). A first visit downloads about 21 MB.
- The Pages workflow needs uv and the `relate-db` binding as well as Node, and its build takes about
  half a minute longer (`ci/README.md`).
