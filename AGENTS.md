# AGENTS.md

Guidance for coding agents working in this repository. Claude Code reads it through `CLAUDE.md`,
which imports this file. Keep the guidance here, not in `CLAUDE.md`.

## What this repo is

Runnable examples for Relate, an embedded openCypher graph database (one binary; a database is a
directory, a single `.rl` file or `:memory:`). Everything targets **Relate 1.3.0**: the `relate` CLI
on `PATH` (`relate --version`'s first line is `Relate v1.3.0`), the `relate-db==1.3.0` Python binding
(root `pyproject.toml`, `uv.lock`; `import relate`), and the npm package `@relate/relate-wasm@1.3.0`
(pinned in each browser example's `package.json` and `package-lock.json`). Browser examples are
published as a static GitHub Pages project site, `https://johnymontana.github.io/relate-examples/`.

There are three examples, each with a `README.md` that describes it as built and a `NOTES.md` that
lists every behaviour it depends on or pins (each row with a minimal repro) plus the design ids the
code cites. Read both before changing an example.
- `examples/01-wasm-extract/`: markdown to a knowledge graph in a browser tab. GLiNER2.5 through
  gliner-rs WASM, Relate's WASM build in OPFS, NVL, and a read-only Cypher console. Rows `R1`…`R24`;
  design ids D, E, G, O, V, X, Y.
- `examples/02-wasm-text2cypher/`: Text2Cypher with an ontology, on real companies, in a browser
  tab. A slice of Neo4j's companies2 demo database (`data/tables/`, 15,176 nodes) is loaded into
  Relate's WASM build, in memory, under the graph type, constraints and indexes its curated
  Ontology Graph Spec document (`data/companies.ontology.yaml`) declares; a second in-memory store
  holds that document as a graph, searched to build a focused prompt. For each question a model
  writes two queries, one from the store's introspected schema (`data/companies.schema.json`) and
  one grounded in the document; both are linted against the document, run behind a write guard,
  scored against a reference query (43 questions, `data/questions.json`) and compared. The answers
  are gpt-6.2-sol's, recorded (`data/recorded/`), WebLLM's (Qwen3.5) on WebGPU, or an OpenAI
  model's, called from the tab with a key the visitor pastes and holds in page memory only; vectors are
  all-MiniLM-L6-v2's, committed in `data/embeddings.json`. The page follows the Relate brand kit
  (`data/brand/`) and draws the ontology with NVL. Its Ontology view is where a visitor explores the
  model: each entry of the document beside what the store holds of it (counted by Relate when it
  opens, the engine's `profile` op), a search by meaning over the ontology (the focused prompt's
  retrieval) and what each query of an ask used, lit on the picture. Its Ask view shows what each
  prompt is made of, layer by layer, with switches that change a live model's next prompt, and draws
  a result as a graph (NVL), every read through the engine's guard. Node captions come from the
  document's `extensions.display.custom.relate-examples.caption`. Rows `P1`…`P37` (P8 retired),
  `Y1`…`Y11`, `W1`…`W6`, `T1`, `T2`, `O1`…`O7`, `B1`, `V1`; ids `D3`…`D42` (D1, D2, D4 and D7 retired).
- `examples/03-wasm-agent-memory/`: the Relate playground as an agent's memory. A scripted chat
  (no language model on the page) writes memories into Relate's WASM build, in memory under a graph
  type, and recalls them with one statement (vector and full-text search, then graph hops); NVL
  draws the store and selects the returned paths, and the page follows the Relate brand kit
  (`data/brand/`). Vectors are real (all-MiniLM-L6-v2): precomputed for the scripts' texts in
  `data/embeddings.json`, and made in the tab with Transformers.js for typed text. The model is
  also written down as an Ontology Graph Spec document (`data/agent-memory.ontology.json`), which
  an Ontology tab draws with NVL, searches and checks the store against.
  Rows `M1`…`M8`, `N1`…`N8`, `T1`…`T5` and `S1`…`S3`; ids D.

Examples 01 and 02 read Ontology Graph Spec 1.1 documents through the official SDK (npm
`@neo4j/ontology-graph-spec` 0.13.0) via `lib/ogs.mjs`. Example 03's document describes its own
schema: its harness validates it through the same SDK, and its page reads it as written
(`web/ontology.js`) and does not ship the SDK (03's D10).

The decisions the repository is built on are ADRs in `docs/adr/` (see "Decisions" below). The
browser-site contract is in `site/README.md`, and CI's steps and pins are in `ci/README.md`.

## Decisions (ADRs)

- **Read before changing.** Read `docs/adr/README.md`'s index, then every ADR a change touches. The
  rules below name the ADR behind each one. A change that contradicts an accepted ADR is a new
  decision, so write a new ADR first.
- **When to write one.** Write an ADR when a decision is hard to reverse, would surprise a reader
  without context, and came from a real trade-off. If any of the three is missing, it is not an
  ADR. Engine and library behaviours go in the example's `NOTES.md` as a row with a minimal repro.
  Small design choices the code cites stay as `NOTES.md` design ids, and a design id that carries a
  repository-level decision points to its ADR.
- **How.** Use the next free number, `docs/adr/NNNN-short-slug.md`, with the title and one line:
  `Status: … · Decided: … · Scope: …`. Then write the context, the decision and why, in a few
  sentences. Add **Considered options** and **Consequences** only when they add something. Add the
  ADR to the index in `docs/adr/README.md`.
- **Changing one.** Never rewrite an accepted ADR's decision. Write a new ADR, set the old one's
  status to `superseded by ADR-NNNN`, and update the index. Fixing a typo or a link in place is fine.
- **Plans are not records.** A plan document may guide work in progress. When the work lands, every
  decision in it that meets the bar above becomes an ADR. Code and docs never cite the plan.
- Update the ADRs in the same change as the code: a reviewer should never find code that
  contradicts an accepted ADR.

## Setup and commands

```bash
curl -sSfL https://relatedb.ai/install.sh | bash   # relate CLI (installs the latest release: check it says v1.3.0)
uv sync                                             # relate-db 1.3.0 + pytest
rustup toolchain install 1.97.1 --profile minimal --target wasm32-unknown-unknown
scripts/build-gliner-wasm.sh [--check|--force]      # gliner-rs v0.3.1 (4fa741e) → .cache/gliner-wasm/; prints GLINER_WASM_DIR
scripts/fetch-gliner.sh small|base [--check|--pin]  # GLiNER2.5 weights → .cache/gliner/, checked against ci/gliner2.5-*.sha256
(cd examples/01-wasm-extract && npm ci --omit=peer && npm run vendor && npx playwright install chromium)
(cd examples/02-wasm-text2cypher && ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer)
(cd examples/03-wasm-agent-memory && ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer)

uv run pytest -q                                    # lib/tests; testpaths = examples + lib/tests, so run from the root
examples/01-wasm-extract/run.sh                     # offline, ~8-10 min, diffed against expected/ (caffeinate -i on a laptop)
examples/01-wasm-extract/run.sh --update            # rewrite expected/ (only after reading the diff)
examples/01-wasm-extract/run.sh --site              # dist/ served as Pages serves it, on EX01_PORT (default 8701)
examples/01-wasm-extract/run.sh --serve             # development server from web/ (?models=local: weights from .cache/gliner)
node examples/01-wasm-extract/harness/convert.mjs [--check]   # regenerate (or compare) the bundled ontologies
examples/02-wasm-text2cypher/run.sh                 # offline, 3-6 min: Node, Chromium (recorded answers, ?test=1; OpenAI against a local mock, needs openssl), native
examples/02-wasm-text2cypher/run.sh --site          # dist/ served as Pages serves it, on EX02_PORT (default 8702)
examples/02-wasm-text2cypher/run.sh --llm-eval      # local only: both in-browser models on the 43 questions in the system Chrome (WebGPU; its own profile in .cache/ex02/chrome/), never diffed
source scripts/env.sh && uv run --group fetch python -I examples/02-wasm-text2cypher/harness/fetch.py   # by hand, online: companies2 into a local staging store (EX02_NEO4J_* in .env)
uv run python -I examples/02-wasm-text2cypher/harness/export.py [--check]   # by hand, offline: the slice into data/tables/ (or compare)
node examples/02-wasm-text2cypher/harness/introspect.mjs [--check]          # by hand: data/companies.schema.json from the loaded store (or compare)
node examples/02-wasm-text2cypher/harness/embed.mjs [--check]               # by hand, after a searched text changes: data/embeddings.json (Chromium)
(cd examples/02-wasm-text2cypher && npm run build && node harness/embed.mjs --page)   # by hand, online: the page's own embedder against the committed vectors (02's T2)
bash -c 'cd examples/02-wasm-text2cypher && source ../../scripts/env.sh && node harness/llm-eval.mjs [--run <model>:<variant>,...] [--record] [--import <file>]...'   # by hand, online: the hosted models (OPENAI_API_KEY), never diffed; --import adds an in-browser run's rows (llm-eval-webllm.mjs --out <dir>, <dir>/<model>.json)
bash -c 'cd examples/02-wasm-text2cypher && npm run build && source ../../scripts/env.sh && node harness/openai.mjs --live'   # by hand, online: the page's OpenAI provider on the real API with OPENAI_API_KEY (gpt-6-luna, two questions, a fraction of a cent), never diffed
examples/03-wasm-agent-memory/run.sh                # offline, a few seconds: Node, Chromium, native
examples/03-wasm-agent-memory/run.sh --site         # dist/ served as Pages serves it, on EX03_PORT (default 8703)
node examples/03-wasm-agent-memory/harness/embed.mjs [--check]   # by hand, after a scripted text changes: data/embeddings.json
node site/build.mjs [--no-build]                    # the Pages site into site/dist/
python3 -I lib/opfsfmt.py check|to-dir|to-tar ...   # strict guard for a store exported from OPFS
```

While iterating on 01, run one section's harness directly from the example's directory, after
`source ../../scripts/env.sh` (`node harness/probes.mjs 1.3.0 > out/probes.txt`,
`node harness/run.mjs 1.3.0 --out out`, `node harness/drive.mjs --out out/browser.txt`,
`uv run --project ../.. python -I harness/native.py`) instead of the whole `run.sh`. Example 03's
run is quick enough to run whole; one Node section alone is `node harness/run.mjs --only scenarios`
(or `statements`, `typed`, `probes`, `ontology`). Each of 02's sections runs alone the same way,
`node harness/<name>.mjs --out out` (`probes`, `document`, `store`, `store-checks`, `prompts`,
`questions --vectors data/embeddings.json`, `lint`, `retrieval`, `recorded`, `session`, `explore`,
`ask-view`, ...; the list is in its `run.sh` and README). Its browser section, `node harness/drive.mjs --out
out/browser.txt`, needs `npm run build`, the `session` section's `out/session-asks.json`, the
`explore` section's `out/explore.json` and the `ask-view` section's `out/ask-view.json` first;
its OpenAI section, `node harness/openai.mjs --out out/openai.txt`, needs `npm run build` and openssl.
Each section builds its own store, so iterate on one, not the whole run.

## The `run.sh` contract (ADR-0004)

- `set -euo pipefail`, `cd` to its own directory, `source ../../scripts/env.sh` (loads the root
  `.env` without overriding shell variables; sets `RELATE_MAX_ROWS=0`, `RELATE_AGENT_MODE=0`,
  `RELATE_TELEMETRY=off`).
- It deletes `out/` and `work/`, writes its outputs to `out/`, then `diff -u`s each against
  `expected/`; `--update` copies them over instead. That diff is the regression test.
- Output is byte-identical across runs: no timestamps, pids, temp paths or timings in a diffed file;
  stderr (`out/*.err`) never goes into a diff. A pinned engine behaviour that stops reproducing fails
  the run with a `PIN: <row> changed` line on stderr: update the code, `NOTES.md`, `expected/` and
  the README together.
- Re-record `expected/` only after reading the diff and being able to classify every change
  (a rename or version string, a deliberate design change, or a Relate behaviour change recorded in
  `NOTES.md`). Extraction and score numbers should not move without a reason you can name.
- Never run two `run.sh` in one example directory at once (each deletes `out/` and `work/`). Check
  for leftover servers and Chromium processes after a browser run.
- Each browser example's `screenshot.png` is the picture on its card on the Pages index
  (`site.json` `screenshot`; `summary` is the card's text). It is committed, never diffed, and
  retaken by hand after a visible change: `node harness/drive.mjs --smoke --screenshot screenshot.png`
  (01 also needs `--base-url` of a local `./run.sh --site`).
- `EXAMPLES_REQUIRE` (comma list): a missing optional dependency prints `SKIP:` and exits 0 unless
  its key is named, then it fails. 01's keys: `wasm` (Node 20+, the pinned bundle, npm pins, NVL
  vendor bundle, gliner-rs build), `gliner` (small-v1 weights), `browser` (Playwright's Chromium;
  only that section skips). 02's and 03's keys: `wasm` (Node 20+, the pinned bundle, npm pins) and
  `browser`. 01's native section needs `relate` 1.3.0 on `PATH` and the matching binding, 02's and
  03's the binding; a different version fails at once. 02's models never run in `run.sh` (no GPU in
  CI; their output is not byte-stable): its browser section uses `?test=1` with the recorded
  answers (`?provider=recorded`, the default), asks all 43 questions and compares each with the
  Node harness's. 03's embedding model never
  runs in `run.sh` either: the scripts' vectors are committed, and its browser section uses
  `?test=1`, which turns off animation, pacing and the model in the tab.

## Shared code (ADR-0008)

- `lib/relate_wasm.mjs`: ESM for Node and the browser. `find`/`check`/`loadNode(ver)` locate the
  bundle (`node_modules/@relate/relate-wasm`, or `RELATE_WASM_DIR`) and refuse it unless
  `dbms.components()` reports that version; `exec`/`script` refuse a null, undefined, NaN or missing
  top-level parameter (unless `{allowNull: true}`) and throw `RelateWasmError` with a `category`;
  `classify`, `version`, `isTrap`.
- `lib/ogs.mjs`: the Ontology Graph Spec 1.1 through its official SDK. It imports nothing:
  `createOgs({yaml, sdk})` takes each example's pinned js-yaml and SDK. It provides `parse` (js-yaml),
  `decode` (`GraphSpec.Json`; never the SDK's YAML decoder, which misreads plain YAML: Y1),
  `validate(doc, sets)` and `encode`. Also `isDraft`/`fromDraft`/`DRAFT_MAPPING` (example 01's
  earlier draft format, converted losslessly) and `layoutPoint`.
- `lib/serve.mjs`: an example's `dist/` served as GitHub Pages serves it (`start({example, …})`, or
  `node lib/serve.mjs --example <name>`); 01's `harness/serve.mjs --site` delegates to it.
- `lib/replay.mjs` and `lib/replay.py`: `dump`/`load`/`digest`/`content_digest` in one JSON format
  that both write byte for byte alike, graph types included. The JS side has its own parser: never
  pass a dump through `JSON.parse`/`JSON.stringify`/`postMessage` (send `canon(d)` text).
- `lib/opfsfmt.py` (stdlib) and its browser twin `examples/01-wasm-extract/web/opfs.js`: the strict
  format guard, pinned by `VERIFIED = "1.3.0"`; exit 3 on anything else.
- `lib/tests/`: `test_opfsfmt.py`, `test_replay.py`, `test_replay_js.py`, `test_site_build.py`
  (`conftest.py` puts `lib/` on `sys.path`; `lib/` is a plain directory, not a package).
- `scripts/env.sh`, `scripts/build-gliner-wasm.sh`, `scripts/fetch-gliner.sh` (each `--check` mode
  reads only the cache and prints an `export` line).

## Hard rules

- **Names.** The engine had an earlier product name; it must never appear in any tracked file (code,
  identifiers, comments, file names, outputs, sample documents, docs, package names). Check before
  finishing: `git ls-files -co --exclude-standard | xargs grep -il <that name>` and
  `git ls-files -co --exclude-standard | grep -i <that name>` both empty. Native directory databases
  still contain role-marker and lease dot files spelled with it, so code never names them: dot
  entries are skipped by one generic rule (any path part starting with `.`), and nothing here writes
  one into a store, a download or a restore (R10, R22).
- **Citations.** Cite engine behaviours by the example's `NOTES.md` row ids (`R1`…), and decisions
  by this repository's ADRs (`ADR-0002`). `ADR-NNNN` always means `docs/adr/`. Never cite another
  repository's issue rows, ADRs (Relate's own included) or plan documents, and never cite a plan
  document of this repository either. Add a `NOTES.md` row instead, re-verified on 1.3.0, with a
  minimal repro, or an ADR.
- **Hosting is GitHub Pages only** (ADR-0002). No custom headers: every HTML page carries one CSP
  `<meta http-equiv>` in `<head>` before any script (no `frame-ancestors`, `report-uri`,
  `report-to`, `sandbox`), relative URLs only (no `"/x"` or `"//x"`), unchanging files under
  versioned `assets/<name>-<version>/`, and `.nojekyll`. `site/build.mjs` enforces this.
  `lib/serve.mjs` emulates Pages (base `/relate-examples/`, no custom headers, `max-age=600`, 301
  to the trailing slash, 404 otherwise); keep it faithful.
- **Per-origin names** (ADR-0003) carry the example's prefix (`ex01-…`/`ex02-…` stores and caches,
  `ex01.*`, `ex02.*` and `ex03.*` `localStorage` keys, `EX01_*`/`EX02_*`/`EX03_*` env vars): every
  example shares one origin. The one exception is a library's own fixed names, recorded in that
  example's NOTES.md (02's W1: WebLLM's `webllm/*` caches). The embedding models' caches are `ex03-models`
  (03's T1) and `ex02-models` (02's D30, ADR-0021).
- **Engine pins move together** (ADR-0005, ADR-0007). A Relate upgrade bumps `@relate/relate-wasm` (package.json and
  lockfile), `relate-db` (pyproject and `uv.lock`), `ci/relate-<ver>.sha256`, `RELATE_VERSION` in
  `examples.yml`, `ver` in each `run.sh`, `RELATE` in each `build.mjs` and worker (03's is in
  `web/memory.js`, 02's in `web/engine.js`) and in 02's `web/app.js`, `harness/companies.mjs`,
  `harness/store.mjs` and `harness/conformance.mjs` (each its own `RELATE`), 02's `web/prompts.js`
  `RELATE_VERSION` (its instructions name the release), 01's `web/console.js` `VERSION` and `GLUE` and
  `web/worker.js` `GLUE`, `VER` in 01's `harness/drive.mjs` and `harness/native.py`, `VERIFIED` in
  `lib/opfsfmt.py` and in its twin 01's `web/opfs.js`, then every `NOTES.md` row is re-checked. The
  Ontology Graph Spec SDK is pinned in each example's package.json; 01's `web/ogs.js` `SDK_VERSION`,
  01's `build.mjs` `OGS_SDK_VERSION` and 02's `web/app.js` `SDK_VERSION` move with it, and so does
  both examples' vendored schema (`data/ontology-spec/`, from the SDK's release tag; 02's pin is
  `SCHEMA_SHA256` in `harness/document.mjs`).
- **Third-party code** (ADR-0009): ship only what may be redistributed, with its licence under
  `assets/<name>-<version>/`. Fetch everything else at run time, at a pinned revision. Every new
  component goes into the example's `THIRD_PARTY.md` and its `site.json` `credits`. Examples 02 and
  03 also ship Relate's logo, favicon and mascot (ADR-0015 and 03's D9; ADR-0023 and 02's D29),
  each from its own `data/brand/`: they are trademarks, used as `data/brand/README.txt` says (never
  retype or recolour the logo), not under this repository's licence. Example 02 also ships its
  data (ADR-0019): change `data/tables/` only through `harness/export.py`, and keep
  `data/SOURCE.md` in step.
- **Example 03's vectors** (ADR-0017, 03's D3, T5): a scripted text (a memory, a recalled question,
  a `try` chip, a typed turn in `harness/typed.mjs`) needs its vector in `data/embeddings.json`.
  After changing one, run `node examples/03-wasm-agent-memory/harness/embed.mjs` (Playwright's
  Chromium; online the first time, for the model), then re-record `expected/`. Never edit the file
  by hand, and never compute it with the library's Node backend: its vectors differ from the tab's.
- **Example 02's vectors and recorded answers** (ADR-0020, ADR-0021; 02's D20, D21, T1): a text
  searched by meaning (an ontology element's text as `web/ontograph.js` `elements` writes it, a
  question, a paraphrase in `data/paraphrases.json`, a `search_text` in `data/questions.json` or in
  a recording, an example search in `web/explore.js` `SEARCH_EXAMPLES`) needs its vector in
  `data/embeddings.json`; the run fails with
  `PIN: the embeddings: …` otherwise. The recording answers known questions only, so a new question
  also needs a recording before the page can answer it. After the ontology document, `web/prompts.js`,
  `data/companies.schema.json` or a question changes, in this order: re-record
  (`bash -c 'cd examples/02-wasm-text2cypher && source ../../scripts/env.sh && node harness/llm-eval.mjs
  --run gpt-6.2-sol:schema,grounded --record'`: `OPENAI_API_KEY` in the root `.env`, which zsh does
  not load, hence `bash -c`; answers already in `.cache/ex02/llm/` cost nothing), then
  `node examples/02-wasm-text2cypher/harness/embed.mjs` (Playwright's Chromium; online the first
  time, for the model), then re-record `expected/` after reading the diff. The run fails with `PIN:
  the recorded answers: … made with another … prompt` when a prompt changed, and `… another
  wording of …` when a question's text did. Never edit either file by hand, and never
  embed with the library's Node backend. `data/eval/` is evidence, not a test: re-run the
  evaluation when README's "What the evaluation showed" would no longer be true.
- **Example 02's OpenAI key** (ADR-0020, 02's D33): the visitor's key lives in one variable of
  `web/page-providers.js`'s closure and nowhere else (no storage, OPFS, URL, console, DOM, page
  state, `window.ex02`, or a message the page posts to a worker or port; a worker's own console
  is not watched); a new page path that touches it must keep `harness/openai.mjs` green, which
  searches all of those after every step, and the report it writes before it is written. Offline tests use the fake key there; the
  real `OPENAI_API_KEY` is read from the environment only by `harness/llm-eval.mjs` and
  `harness/openai.mjs --live`, never printed, logged, cached by value or put on a command line.
- **Example 03's ontology** (03's D10, D11, M8): `data/agent-memory.ontology.json` describes
  `web/memory.js` `SCHEMA`, and `SCHEMA` stays what the engine is given. Change the two together:
  the run fails with `PIN: the ontology: …` when the graph type derived from the document is no
  longer the engine's own, when a store breaks one of the document's rules, or when the document
  has a field the specification lacks. What the repository adds to the document goes under
  `extensions.custom.relate-examples`. The page's tab and the harness both read the document
  through `web/ontology.js`: put new logic there, not in either.
- **CI** (ADR-0018, `ci/README.md`): a pull request runs only the examples whose inputs it changed
  (`ci/changed-examples.sh`); a push to `main` runs all of them. A green pull request therefore
  says nothing about an example it did not touch: run that example's `run.sh` yourself when a
  change could reach it. A new shared input needs no change (an unknown path runs everything); to
  exempt a path, add it to the script and to `lib/tests/test_changed_examples.py`.
- Every change must pass offline. Don't commit or push unless asked.

## Relate 1.3.0 rules for code here (details and repros in 01's NOTES.md)

- **CLI grammar:** `relate [flags] -d DB 'Q'`; a piped script needs the verb,
  `relate query [flags] -d DB < script`; read-only is `relate --read-only -d DB 'Q'`; also
  `relate info -d DB`, `relate clone SRC DEST`. Pass the output mode explicitly (`--mode jsonl`,
  `--json`). Single-file bundles end in `.rl`.
- **WASM has no transactions** (R2, ADR-0006): every `execute` autocommits; write idempotent `MERGE`s and a
  completion marker last.
- **Parameters** (R3): a null parameter in a property map now matches nothing and a missing one is
  `ParameterMissing`, but keep refusing null/missing arguments (`relate_wasm.exec`) and guard on the
  parameter side (`WHERE $p IS NOT NULL`), so a forgotten value is loud.
- **Numbers** (R4, R5): `JSON.parse` loses integers above 2^53; an integral JS number binds as
  INTEGER, so `toFloat()` every float parameter. Alias every RETURN column you read (R6).
- **Key order** (R4): result keys come in the engine's order, not sorted: a row's in the RETURN's
  column order, a node's as `{kind, id, labels, properties}` (WASM and the CLI's `--mode jsonl`);
  property maps still have sorted keys. Read every value by name, never by key order.
- **Indexes** (R9): every store has two built-in LOOKUP indexes; `OPTIONS {indexProvider: …}` is a
  syntax error; never create an index equivalent to a UNIQUE constraint (refused either order).
- **One opener per OPFS store**, read-only included, across tabs and workers (R11): retry
  `storage locked` on reopen. `free()` is the only checkpoint (R12). WASM memory never shrinks
  (R13): recycle workers. A trapped handle is unusable (R14): replace the worker.
- **Graph types** (R16): a successful `ALTER CURRENT GRAPH TYPE SET` drops every other constraint
  (re-create them), allows one source and one target label per relationship type, and is refused
  by existing data with `ConstraintCreationFailed`.
- **No `system_ontologies`**; `db.ontology.*` is preview-gated and unreachable from WASM (R17).
- After an aggregating `RETURN`, `ORDER BY` may use only projected expressions (R20).
- **Search** (03's M3, M4): `SEARCH n IN (VECTOR INDEX … FOR $v LIMIT k) SCORE AS s` needs the
  `LIMIT`, scores `(1 + cosine) / 2` and returns k rows however poor the match, so filter on the
  score. A full-text `SEARCH` ORs whole words with no stemming, and its text is a query: an empty
  text, a `-`, `+` or `!` modifier, grouping parentheses and a quoted phrase are refused, `*` matches everything, so
  pass content words only (03's `NO_WORDS` when there are none). A `WHERE` inside it takes the vector
  filter's rules: `AND`-joined comparisons filter, a bare boolean is refused.
- **Paths** (03's M7): a returned path carries every node whole, vectors included. Return
  `[n IN nodes(p) | id(n)]` when ids are all the caller needs.
- **Snapshots** (R22): a directory with only `graph.json` + `manifest.json` is adopted by a plain
  writable open (`mkdir db && tar -xf <store>.relate.tar -C db && relate -d db 'Q'`); a read-only
  open or `relate clone` refuses it until then; a directory with `wal/` but no markers is refused.
  Adoption writes markers, leases and a WAL; the `.relate/schema/` mirror appears only with the
  first statement that changes the graph (R10), natively and in OPFS. Nothing here needs the mirror.
- Set `RELATE_MAX_ROWS=0` and `RELATE_AGENT_MODE=0` for any script that pipes CLI output: under an
  agent harness the CLI otherwise switches piped output to toon and caps it at 100 rows.
