# 02 · Text2Cypher with an ontology, on real companies, in a browser tab

Ask a question about real companies, and a model writes two Cypher queries for it:
- one from the database's schema alone (labels, relationship types, property names and types);
- one grounded in an [Ontology Graph Spec](https://neo4j.com/docs/ontology-graph-spec/) 1.1 document
  that says what the data means: descriptions, aliases, vocabularies, rules and worked examples.

Relate 1.3.0, compiled to WebAssembly, loads a 15,176-node slice of Neo4j's companies2 demo
database into the tab and runs both queries. The page marks what the ontology's linter found in
each query, scores each answer against a reference query, and lists what the ontology changed. Each
difference opens the ontology entry behind it. Nothing runs on a server of ours.

By default the answers are a hosted model's real replies, recorded (gpt-6.2-sol). With WebGPU, a
Qwen3.5 model in your browser writes them instead.

Live: <https://johnymontana.github.io/relate-examples/02-wasm-text2cypher/> (deployed by the first
push to `main` that contains this example and passes CI).

The ids cited below are defined in [NOTES.md](NOTES.md):
- `P1`…: the Relate 1.3.0 behaviours this example pins;
- `Y`, `W`, `T` and `O`: the SDK's, WebLLM's, Transformers.js's and OpenAI's behaviours;
- `D3`…: its design decisions.

The larger decisions are ADRs in [`docs/adr/`](../../docs/adr/README.md):
- this example's own:
  - ADR-0019: a slice of companies2, no longer a port;
  - ADR-0020: the models (recorded answers, WebLLM with a focused prompt, OpenAI with the visitor's
    key);
  - ADR-0021: the ontology as a searched graph, with committed vectors;
  - ADR-0022: the store, built in memory from the document, behind a write guard;
  - ADR-0023: Relate's brand;
- the repository's, which it follows: ADR-0002 to ADR-0009, and ADR-0018.

```bash
./run.sh              # offline, three to five minutes: the Node sections, Chromium (recorded answers), native Relate; diffed against expected/
./run.sh --site       # build dist/ and serve it at http://127.0.0.1:8702/relate-examples/02-wasm-text2cypher/ as Pages would
./run.sh --llm-eval   # the in-browser models on the 43 questions, in your system Chrome (WebGPU; downloads 3.5 GB once); never diffed
./run.sh --update     # accept this run's output as expected/
```

## Using the page

The page has two views, **Ask** and **Ontology**. A status line shows the store loading: about 8 to
9 seconds in headless Chromium for the whole load. The store answers as soon as the structured
tables are in, while the news chunks are still loading.

**Ask.**
- **A question.** Type one, pick one of the 10 suggested questions, or browse all 43.
- **A provider:**
  - **Recorded** (the default) replays gpt-6.2-sol's real answers. It answers only the 43 known
    questions. Typed text is matched to one ignoring case and trailing punctuation. Anything else
    disables Ask, and the page says why (D26).
  - **In your browser** runs Qwen3.5 2B or 4B through WebLLM. It needs WebGPU with 16-bit shaders
    and a one-time download. It answers any question, and its grounded side gets the focused prompt.
- **Ask** fills two columns as the ask goes: *schema only* and *grounded in the ontology*
  (grounded first: D3). Each column shows:
  - the prompt it got (a dialog);
  - the query, with the linter's findings marked in place;
  - whether it ran, and its rows (up to 50 drawn);
  - for a known question, whether it matches the reference answer.
  
  When the grounded side used the focused prompt, a dialog lists what retrieval selected and why.
- **What the ontology changed** lists the differences between the two answers, most telling first:
  outcome, rows, columns, direction, currency, vocabulary, names (D22). Each one opens the ontology
  entry behind it.
- **About the data** says where the data comes from, as of when, and what it holds.

**Ontology.** The companies model is drawn with NVL from the document's own layout and colours.
Each node type is sized by how many the store holds. An index of every node and relationship type
sits beside the picture. Selecting a type shows:
- its description, aliases and reference;
- its labels, or its ends;
- its properties, with type, constraints, indexes, vocabulary, pattern and range;
- the rules and worked examples that name it.

On first view, the Ontology Graph Spec SDK checks the document and reports what it found: nothing,
on the shipped document (D6, D28).

**URL parameters.**
- `?test=1`: no animation, no pacing of recorded replies, no in-browser model. This is the browser
  test's mode.
- `?provider=recorded|browser`: which provider asks.
- `?view=ask|ontology` and `?entry=<ref>` (`node:organization`, `property:organization.name`): which
  view and entry open.
- `?ask=<question id>`: asks that question once the page is ready.

Outside test mode, the page keeps `ask`, `view` and `entry` in the URL. It stores only `ex02.theme`
and `ex02.model` in `localStorage`. A loaded model stays in WebLLM's own caches (W1).

## The data, and its limits

`data/tables/` is a slice of `companies2`, Neo4j's public demo database at `demo.neo4jlabs.com`,
read on 2026-11-26 ([data/SOURCE.md](data/SOURCE.md); ADR-0019). It is Diffbot knowledge-graph
entities joined with SEC filings, patents and news, anchored on the top 150 organizations by
`importance`. In all: 15,176 nodes and 38,984 relationships, in 47 CSV tables (9.6 MB) plus
`chunk-embeddings.f32` (2.8 MB, 1,845 news chunks of 384 float32 values each). `manifest.json`
lists every table, column, type, key, row count and sha256.

What the slice holds:
- 398 organizations;
- 2,905 people (CEOs, board members, founders, investors);
- 456 funding rounds;
- 650 cities in 260 regions and 59 countries;
- industries and a NAICS hierarchy;
- 2,412 yearly revenue figures;
- 1,065 SEC filings;
- 1,464 patents with their citations and CPC classes;
- 204 technologies;
- 1,012 articles.

Four things were reshaped:
- Investor and Place became shared labels (P10, D11);
- city coordinates became a POINT;
- patent dates became DATEs;
- yearly revenue became nodes.

Contact details are removed from free text. The repository owner cleared the article text for
publishing.

The limits, plainly:
- **Real companies and people appear** as the source described them that day. It is an
  automatically built graph, not checked against anything else, so it may be out of date,
  incomplete or wrong.
- **The source is noisy.** An organization often has several "primary" offices. The head office is
  marked only where the data says which (66 of 214 organizations). A few people of one name appear
  twice, because nothing tells two people from one.
- **A slice is not the database.** A question about an organization outside the slice, or about
  links to one, has no answer here.

## The two documents

- **`data/companies.ontology.yaml`**, the curated document:
  - 17 node entries (Investor and Place are shared labels), 26 relationship types and 83 properties;
  - keys, existence constraints and 18 indexes;
  - tables and mappings that load the store;
  - its meaning: a description of every element, aliases, references, `one_of` vocabularies,
    patterns and end counts;
  - under `extensions.custom.relate-examples`, guidance, value ranges and a cookbook of 16 worked
    queries.
- **`data/companies.schema.json`**: the same store as the engine describes it. `harness/introspect.mjs`
  generates it from the engine's catalogue of the loaded store (P21, D15), never from the curated
  document.

The two have exactly the same structure: the same labels, relationship types with their ends,
properties and types, keys and indexes. The run pins this. What separates them is meaning, and
`introspect.txt` counts it by layer. The schema-only prompt is made from the second document. The
grounded prompt is made from the first, and with every meaning layer off it is the schema-only
prompt byte for byte (D16).

## The store

The store is built from the curated document alone, in memory, on every visit (D8 to D13,
ADR-0022):
- `web/ddl.js` `storeSchema` derives the graph type, constraints and indexes;
- `web/load.js` `loadPlan` turns the mappings into a plan;
- `runPlan` runs the plan, reading the tables with `web/csv.js`.

The structured tables load first, then the news chunks and their vectors. Relate refuses every
write the document forbids (P3). The build takes about 4 to 6 seconds in Node and 8 to 9 seconds in
headless Chromium. `harness/store.py` runs the same plan natively and reaches the same content
digest (D12). `web/conformance.js` turns every rule of the document into Cypher checks (D14). None
of the 221 is broken on the loaded store.

In the tab, the engine worker (`web/engine.js`, D25) holds two stores:
- the data store;
- the ontology as a graph, which only retrieval reaches (P32, ADR-0021).

## How a question becomes two queries

`web/session.js` runs one ask. The Node harness and the page run the same module.

1. **Retrieval**, for the focused prompt only. `web/ontograph.js` searches the ontology store with
   the question's words and its committed vector, in one statement (P30). It keeps every alias
   match, adds the nearest elements by meaning, then hops to what each needs (D19).
2. **Two prompts** (`web/prompts.js`, D16, D17). One instruction text leads every prompt: the task,
   the reply contract, and Relate 1.3.0's Cypher as a query writer needs it (P23 to P29). By the
   harness's deliberately high estimate:
   - *schema only*: about 3,100 tokens;
   - *grounded*, the whole document: about 21,100;
   - *focused*, the whole structure plus the meaning of the selected elements: about 6,000.
3. **Two replies** from the provider (`web/providers.js`), each `{cypher, search_text}` under one
   JSON Schema (O1, W2). A reply that is not a usable query is a stated outcome: a refusal, a reply
   cut off, invalid JSON, a stale recording.
4. **The linter** (`web/lint.js`, D22) checks each query against the document:
   - undeclared names, with a suggestion;
   - a wrong direction or wrong ends;
   - a link that must be matched without direction;
   - a value outside a vocabulary;
   - an amount without its currency;
   - a write.

   Relate's `EXPLAIN` adds syntax. Findings are shown, not blocking, except a write or a syntax
   error, which are not run.
5. **A vector**, when a reply names a `search_text`: its committed vector is bound as
   `$search_vector`, so the query can search the news by meaning (D17, D20).
6. **The run**, on the data store, behind the guard (D24). A write is refused by the linter or by
   the engine's own plan (P34). A statement whose counters move anyway has the store rebuilt before
   its answer (P33). Rows come back with their column types, and vectors are summarised (P35).
7. **The score**, for a known question: the rows are compared by value with the reference query's
   (`web/score.js`, D18).
8. **The comparison**: `web/compare.js` `compareRuns` lists what differs between the two answers.

## What the evaluation showed

`harness/llm-eval.mjs` asked two hosted OpenAI models, gpt-6.2-sol and gpt-6-luna, every question
under each prompt, on 2026-11-26. Each reply was linted, run on the store and scored against the
reference query. The results are in `data/eval/results.json` and `summary.txt`. The whole
evaluation, reruns included, cost about $2.2. Correct answers, of 43 (the 15 controls, then the
28 traps):

| | schema only | grounded | focused | grounded, one layer left out |
|---|---|---|---|---|
| gpt-6.2-sol | 33 (controls 14/15, traps 19/28) | 42 (14/15, 28/28) | - | 42 or 43 |
| gpt-6-luna | 28 (14/15, 14/28) | 41 (15/15, 26/28) | 40 (15/15, 25/28), at about 4,900 prompt tokens against 17,100 | 34 to 41 |

A **control** is a question the schema and the shared instructions are enough for. Four controls
(tag `dialect`) rest on a rule of Relate's Cypher that the instructions state for every prompt. A
**trap** has something only the ontology says (D23):
- a direction, or a link stored one way;
- the funding round between company and investor;
- a coded value, or an alias;
- money and its currency;
- the head office;
- the NAICS tree, or yearly revenue;
- patent applicant and owner, or citations;
- names found by a word.

What it showed:
- **Grounding fixes the traps that bite, and broke none here.** For sol, the ontology turned 9 wrong
  answers right (`recorded.txt` lists them):
  - the one-way and direction questions: `customers-goldman-sachs`, `competitors-count-microsoft`,
    `partners-nike`;
  - the spelled values: `ticker-ba-nyse`, `listed-tokyo`, `grants-energy-department`;
  - `head-office-ups`, `patents-count-microsoft` and `naics-sector-of-513210`.

  Read against the replies, `naics-sector-of-513210` is not a direction fix: the schema-only reply
  walked `BROADER` the right way and picked the sector by the shape of its code, where the ontology
  says a sector is level 1.
- **How many traps bite depends on the model.** With the schema alone, sol passes 19 of the 28 traps
  and luna 14.
- **Not every flip is the ontology's.** `word-bank-count` is a control. sol gets it wrong with both
  prompts, for a reason unrelated to the ontology: the replies write `\b` in a Cypher string, where
  it is a backspace, and count 0. luna's grounded reply happened to escape it and passed, so one of
  luna's fixes is luck. sol's 42 of 43 grounded is this one miss.
- **The focused prompt works for a small model.** luna got 40 of 43 at about a quarter of the full
  prompt's size. It missed `grants-energy-department`, `revenue-2020-microsoft` and `ceo-costco`.
- **Retrieval** (`retrieval.txt`, ADR-0021). The selection held 216 of the 217 elements the
  reference queries use, at 24.8 elements a question. The alias match alone held 212 (97.7%) at
  18.4: on these questions, which are worded close to the ontology, it did nearly all the work. On
  ten paraphrases worded away from it (`data/paraphrases.json`), the alias match alone found 20 of
  49 elements, and the vector search and the combination 46. That is where the vector stage earns
  its place.
- **For sol, no single layer is the one that matters. For luna, the cookbook matters.** sol is at
  the ceiling: leaving out a layer costs it at most one question, because the layers repeat each
  other. luna lost 7 questions without the cookbook (34, against 41), and 3 or fewer without any
  other layer.
- **What luna still gets wrong when told.** On `revenue-over-300-billion` it reads the yearly
  `AnnualRevenue` figures instead of the headline revenue. On `ceo-costco` it matches the exact
  name 'Costco', which the guidance warns against.

The limits, plainly:
- There is one run per cell, with no seed. Differences of one or two questions are within noise.
- The people who wrote the ontology also wrote the questions, the reference queries and the scorer,
  and repaired them on these same questions. After the first run, the scorer, three reference
  queries, the instructions and retrieval were repaired. With the first, too strict scorer, the
  figures were 27 and 31 for sol, 23 and 35 for luna. A later review found:
  - four "traps" were controls;
  - the document stated three answers outright.

  Those were retagged and taken out of the document, and the questions moved to cases it does not
  state. The citation guidance was also edited during the evaluation, next to the questions that
  need it. Everything after the repair was re-run.
- Several traps are a cookbook entry's pattern with another entity (D23). They measure how well the
  document's examples transfer, which is what a cookbook is for.
- Some traps are weak. A schema-only model passes `chain-above-youtube`, `predecessor-yum` and
  `successor-merrill-lynch` anyway. A directed `HAS_COMPETITOR` passes
  `news-toyota-rivals-batteries` by luck.
- The schema-only baseline is names and types by design, with no sampled values (D16). Many
  Text2Cypher tools also show a sample of each low-cardinality property's values. That alone would
  likely close several vocabulary and alias traps. This comparison does not say how much of the
  ontology's gain a value-sampling schema would keep.
- **The two hosted models are not the in-browser ones.** Qwen3.5 has not yet been run on these
  questions (`./run.sh --llm-eval`).

`run.sh` never asks a model. It replays the recording of gpt-6.2-sol through the page's own checks
and pins every outcome. It checks `results.json` only for consistency (D21).

## `run.sh`

| Mode | Does |
|---|---|
| *(none)* | Offline: the Node sections, then the browser section, then the native section; diffs `out/` against `expected/`. |
| `--update` | Rewrites `expected/` from this run. Read the diff first, and classify every change. |
| `--site` | `npm run build`, then serves `dist/` at `/relate-examples/02-wasm-text2cypher/` as GitHub Pages does (`lib/serve.mjs`; `EX02_PORT`, default 8702). |
| `--llm-eval` | `npm run build`, then `harness/llm-eval-webllm.mjs --model all` in the system Chrome. Prints a summary and writes `out/llm/<model>.txt`; never diffed. |

**`EXAMPLES_REQUIRE` keys.** Without a key, a missing piece prints `SKIP:` with the fix and exits 0.
When `EXAMPLES_REQUIRE` names the key, it fails instead (CI names both).

| Key | Needs | Without it |
|---|---|---|
| `wasm` | Node 20+, the Relate bundle reporting 1.3.0, every npm package at its pin | the whole example SKIPs |
| `browser` | Playwright's Chromium | the browser section is skipped (a note on stderr) |

The native section needs the project env's `relate-db` 1.3.0 (`uv sync`); another version fails.

### What the run checks

| File | From | What |
|---|---|---|
| `probes.txt` | `harness/probes.mjs` | P1, P2, P4, P5, P7 and P9, each a minimal repro on Relate 1.3.0 WASM. |
| `document.txt` | `harness/document.mjs` | The curated document: the published JSON Schema, every SDK set with no issue, its round trips (what the Aura format loses, printed: Y5), the document against `data/tables/` cell by cell, its meaning counted, and Y4, Y7 and Y11. |
| `conformance.txt` | `harness/conformance.mjs` | `web/conformance.js` on a fixture that keeps some rules of every kind and breaks others: each check finds exactly the violations written into it. |
| `ddl.cypher`, `store.txt` | `harness/store.mjs` | The store on WASM: the statements in load order; `web/csv.js`; the graph type read back; every table against the manifest; the content digest and the changes it must see; the writes the graph type refuses (P3, P10); a load that stops or repeats; what the plan refuses. |
| `store-checks.txt` | `harness/store-checks.mjs` | The loaded store against its document: every rule of `web/conformance.js` (221, none broken), every element the meaning names, every cookbook query (a row each, nothing written), and P11 to P20. |
| `introspect.txt` | `harness/introspect.mjs --check` | `data/companies.schema.json` equal to what the engine's catalogue says; the data against it; the curated document's structure equal to it; what the curated document adds, by layer; Y6, Y8, Y9 and Y10. |
| `embeddings.txt` | `harness/embed.mjs --check` | Every text searched by meaning has its vector in `data/embeddings.json`, made with the pinned model and rounding, and every vector has its text (D20). |
| `prompt-schema-only.txt`, `prompt-grounded.txt`, `prompt-focused.txt`, `prompts.txt` | `harness/prompts.mjs` | The three prompts as sent; sizes per variant and layer against an 8k context; that a layer switched off removes exactly its segments, and that the grounded prompt's structure is the schema-only prompt; the reply schema; every statement the instructions make about Relate's Cypher, run (P23 to P29). |
| `questions.txt`, `questions-rows.json` | `harness/questions.mjs` | The 43 questions' shape and tags; every element reference resolved and equal to what its reference query uses; every reference query's rows on the store; `web/score.js` on edge cases, altered results and real wrong and right queries (D18). |
| `lint.txt` | `harness/lint.mjs` | Every rule of `web/lint.js` on fixtures it must flag and must leave alone, `EXPLAIN` as a finding, the 16 cookbook queries unflagged, and `compareRuns` on query pairs run on the store (D22). |
| `retrieval.txt` | `harness/retrieval.mjs` | The ontology store; a probe of the two searches (P28 to P30); for every question, what retrieval selects and why; the recall and size of the alias match alone, the vector search alone and the combination, on the questions and on `data/paraphrases.json` (D19). |
| `recorded.txt` | `harness/recorded.mjs` | The recording replayed with the prompts as they are now (a stale one fails the run, saying how to re-record); every reply linted, run and scored; what `compareRuns` reports; `data/eval/results.json` checked for consistency; OpenAI's error replies intercepted, with no key kept (O4, O5) (D21). |
| `session.txt` | `harness/session.mjs` | `web/engine.js` served on a MessageChannel to `web/engine-client.js`: the protocol, a query answered while the chunks load, the transfer form of rows (P35); 27 write shapes refused and six reads passed, with the store's digest unchanged, and the counters on their own (P33, P34, D24); every recorded question asked through `web/session.js`; every ordinary failure a stated outcome; a worker that traps or times out replaced (D25). It also writes `out/session-asks.json` (not diffed) for the browser section. |
| `browser.txt` | `harness/drive.mjs` | The built page in headless Chromium, from `dist/` at the Pages sub-path with its production CSP, under `?test=1` with the recorded answers. Checks the boot with no console error or CSP violation, and every request to the page's own origin. Checks the store's counts against the manifest. Asks all 43 questions, and checks each side's query, rows, verdict and differences against `session-asks.json`, in the state and in the DOM. Exercises a chip, the Ask box, a typed known question, a question the recording lacks, both prompt dialogs and the retrieval dialog. Checks the Ontology view, with NVL holding all 17 node types and 26 relationship types inside its panel, a clean SDK check, and entries opened from differences. Checks the in-browser provider, unavailable under `?test=1` with no model fetched, and that every storage name is `ex02`. |
| `native.txt` | `harness/store.py` | The same plan on native Relate 1.3.0 into `work/companies.rl`: the same counts and content digest as WASM, the same changes moving it to the same digests, and the bundle renamed only once complete (P22). |
| `questions-native.txt` | `harness/questions.py` | Every reference query on that bundle, opened read-only: the same rows in the same order as on WASM (P31). |

Each section runs alone from this directory, after `source ../../scripts/env.sh`. Each writes its
report into the directory given:

```bash
node harness/probes.mjs --out out
node harness/document.mjs --out out
node harness/conformance.mjs --out out
node harness/store.mjs --out out                                    # also out/store-plan.json and store-wasm.json for store.py
node harness/store-checks.mjs --out out
node harness/introspect.mjs --check --out out
node harness/embed.mjs --check --out out
node harness/prompts.mjs --out out
node harness/questions.mjs --out out --vectors data/embeddings.json
node harness/lint.mjs --out out
node harness/retrieval.mjs --out out
node harness/recorded.mjs --out out
node harness/session.mjs --out out                                  # before drive.mjs, which reads out/session-asks.json
npm run build && node harness/drive.mjs --out out/browser.txt       # --sample: the 10 suggested questions only
uv run --project ../.. --quiet python -I harness/store.py --plan out/store-plan.json --wasm out/store-wasm.json --work work --out out
uv run --project ../.. --quiet python -I harness/questions.py --rows out/questions-rows.json --store work/companies.rl --out out
```

## By hand

None of these runs in `run.sh` or CI. Each changes a committed file; read its diff before
committing.

| What | Command (from the repository root unless noted) | When |
|---|---|---|
| fetch | `bash -c 'source scripts/env.sh && uv run --group fetch python -I examples/02-wasm-text2cypher/harness/fetch.py'` | Online. Copies a superset of companies2 into a local staging store (`.cache/ex02/companies2.rl`). Needs `EX02_NEO4J_URI`, `_USER`, `_PASSWORD` and `_DATABASE` in the root `.env`. |
| export | `uv run python -I examples/02-wasm-text2cypher/harness/export.py [--check]` | Offline. Cuts the slice from that store into `data/tables/`; `--check` compares instead. Update `data/SOURCE.md`'s date and counts with it. |
| introspect | `node examples/02-wasm-text2cypher/harness/introspect.mjs` | After the tables or the curated document's structure change: rewrites `data/companies.schema.json`. |
| record | `bash -c 'cd examples/02-wasm-text2cypher && source ../../scripts/env.sh && node harness/llm-eval.mjs --run gpt-6.2-sol:schema,grounded --record'` | After the document, `web/prompts.js`, `data/companies.schema.json` or a question changes. Needs `OPENAI_API_KEY` in the root `.env`; answers already in `.cache/ex02/llm/` cost nothing. |
| embed | `node examples/02-wasm-text2cypher/harness/embed.mjs` | After a searched text changes, and after recording (a new `search_text`). Runs in Playwright's Chromium, online the first time for the model. |
| evaluate | the same `llm-eval.mjs` with `--run <model>:<variant>,…` (variants `schema`, `grounded`, `focused`, `grounded-minus-<layer>`) | When "What the evaluation showed" would no longer be true. Writes `data/eval/`. |
| the in-browser models | `examples/02-wasm-text2cypher/run.sh --llm-eval` | Locally, with a WebGPU-capable system Chrome. |
| the screenshot | in this directory, `npm run build && node harness/drive.mjs --smoke --screenshot screenshot.png` | After a visible change: the picture on the Pages index card. |

The order after a text changes is: record, embed, then `./run.sh --update` after reading the diff
(AGENTS.md, "Example 02's vectors and recorded answers").

## Testing

CI runs `run.sh` with `EXAMPLES_REQUIRE=wasm,browser`. No model runs there. CI has no GPU:
Playwright's Chromium gets SwiftShader, without 16-bit shaders (W4). A model's output depends on the
GPU anyway. So the browser section uses the recorded answers and `?test=1`, and checks everything
around the model.

`harness/drive.mjs` reads the page through these `data-testid` hooks:
- **Shell:** `tabs`, `tab-ask`, `tab-ontology`, `view-ask`, `view-ontology`, and `load-status`
  (`data-phase` `documents|schema|load|deferred|verify|complete|failed|restarting`, `data-ready`).
  The body carries `data-boot=ready`, `data-ready=0|partial|1|failed` and `data-view`.
- **Ask:**
  - the question and its controls: `question`, `ask`, `ask-hint`, `chips`, `chip[data-id]`, `browse`,
    `browse-panel`, `browse-question`;
  - the providers: `provider` (fieldset), `provider-recorded`, `provider-browser`,
    `provider-<id>-state`, `provider-note`, `model-select`, `load-model`, `model-progress`;
  - the data: `data-line`, `about-data`, `about-dialog`;
  - the results: `results`, `results-empty`, `asked`, `asked-question`, `side-schema` and
    `side-grounded` (`data-stage`), `{v}-prompt`, `{v}-prompt-view`, `retrieved`, `{v}-status`
    (`data-state`, `data-outcome`), `{v}-query`, `{v}-findings`, `{v}-rows` (`data-rows`) and
    `{v}-verdict` (`data-verdict` `correct|wrong|none`);
  - the differences: `differences-section`, `differences`, `difference` (`data-kind`,
    `data-element`), `differences-none`, `differences-pending`, `open-entry` (`data-ref`);
  - the dialogs and errors: `prompt-dialog`, `prompt-text`, `retrieval-dialog`, `ask-error`,
    `boot-error`.
- **Ontology:** `onto-entry` (`data-ref`, `data-focus`), `onto-entry-title`, `onto-property`
  (`data-ref`), `onto-graph`, `onto-index`, `onto-index-item` (`data-ref`), `onto-status`,
  `onto-document`.

`window.ex02` is the test's handle:
- `ready`;
- `store()`;
- `ask({question, questionId?, choice?})`, which resolves to the finished ask;
- `openEntry(ref)` and `showView(id)`;
- `ontologyStats()`, NVL's state read back.

Asking the recording with `choice: {grounded: 'focused'}` shows the retrieval dialog, with a stale
grounded reply.

What the run cannot cover:
- the in-browser model itself, and WebGPU;
- the model's download and cache;
- WebLLM's chat on the focused prompt.

`harness/llm-eval-webllm.mjs` (`./run.sh --llm-eval`) measures those locally. It drives the system
Chrome, which reaches the real GPU even headless, with a persistent profile in
`.cache/ex02-chrome/` and a fixed port (`EX02_EVAL_PORT`, default 8712), because the browser's
caches are per origin. It asks the 43 questions through `window.ex02.ask` with
`?provider=browser`, and collects what the page decided. It has not yet been run against a real
model.

## The in-browser models

| | Qwen3.5 2B (default) | Qwen3.5 4B |
|---|---|---|
| WebLLM model | `Qwen3.5-2B-q4f16_1-MLC` | `Qwen3.5-4B-q4f16_1-MLC` |
| weights | `mlc-ai/Qwen3.5-2B-q4f16_1-MLC` at `dd74e9c`, 1.08 GB | `mlc-ai/Qwen3.5-4B-q4f16_1-MLC` at `44b4246`, 2.39 GB |
| licence | Apache-2.0 | Apache-2.0 |

`web/llm.js` pins everything WebLLM fetches:
- the weights, at a Hugging Face commit;
- the WebGPU model library, at a commit of `mlc-ai/binary-mlc-llm-libs`;
- SRI hashes for the library, the chat config and the tokenizer, which WebLLM checks (W3).

The context is 8,192 tokens. Thinking is off, and temperature is 0. The reply is constrained to the
reply schema (W2), and the empty think block a Qwen3.5 reply opens with is dropped (W5). WebLLM is
fetched only when a model is loaded. The models were chosen for their licence: Qwen2.5-Coder-3B is
not Apache-2.0, and Neo4j's Gemma 3 Text2Cypher fine-tune exists only as a GGUF WebLLM cannot load
(D5).

## Setup

From the repository root, the shared setup (README.md): `uv sync` (the `relate-db` 1.3.0 binding,
for the native section). Then:

```bash
cd examples/02-wasm-text2cypher
ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer   # exact pins: @relate/relate-wasm 1.3.0, @mlc-ai/web-llm 0.2.89, @neo4j/ontology-graph-spec 0.13.0, NVL 2.0.0, js-yaml 4.3.2, the two fontsource packages, @huggingface/transformers 4.3.2 (for harness/embed.mjs)
npx playwright install chromium    # Playwright 1.63.0's Chromium, for the browser section and harness/embed.mjs
./run.sh
```

- **Pins.**
  - The Relate WASM bundle is pinned by its npm integrity in `package-lock.json`, and
    `lib/relate_wasm.mjs` refuses one that does not report 1.3.0.
  - Every other package is pinned exactly in `package.json`, and by integrity in the lockfile.
  - The models are pinned by revision and SRI hash (`web/llm.js`), and all-MiniLM-L6-v2 by revision
    (`harness/embed.mjs`).
- **A new Relate release** moves with the repository's other pins (ADR-0005; AGENTS.md, "Engine
  pins move together"). Re-run `./run.sh` and re-check every NOTES.md row.
- **Node** 20 or later.
- **`ONNXRUNTIME_NODE_INSTALL=skip`.** Transformers.js depends on `onnxruntime-node`. Nothing here
  loads it (the vectors are made in Chromium: T1), and on Linux its install script would fetch CUDA
  libraries. CI sets it too.

## The GitHub Pages site

`dist/` follows the site contract (site/README.md, ADR-0002):
- One CSP `<meta>`: `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, and
  `connect-src 'self' https://huggingface.co https://*.hf.co https://raw.githubusercontent.com`
  (the in-browser models' weights and pinned libraries).
- Relative URLs only.
- `app.js`, `engine.worker.js`, `llm.worker.js`, `index.html`, `style.css`, `THIRD_PARTY.md` and
  `.nojekyll`.
- Every dependency in a versioned `assets/<name>-<version>/` directory:
  - `relate-1.3.0` (6.7 MB);
  - `web-llm-0.2.89` (5.9 MB, loaded only with a model);
  - `nvl-2.0.0` (1.3 MB, loaded with the Ontology view);
  - `ontology-graph-spec-0.13.0` (0.6 MB, loaded for the document check);
  - `js-yaml-4.3.2`;
  - `public-sans-5.3.0` and `ibm-plex-mono-5.3.0`;
  - `relate-brand-1.0`.
- The data in `assets/companies-<12 hex>/` (13 MB). It is named by a hash of its files, so a data
  change is a new URL (D27).

In all, about 107 files and 29 MB. A first visit downloads about 21 MB. `build.mjs` bundles the
page and its two workers with esbuild and keeps those packages external, so a code change never
invalidates the versioned assets.

A module worker runs with no CSP of its own, because Pages sends no headers. The LLM worker fetches
the weights and libraries itself, so `connect-src` is what the page declares, not an enforced limit
on the worker. The origin is shared with every other Pages site of the account (example 01's
NOTES.md): keep nothing private in it.

## Browser support

Everything except the in-browser model needs a current browser with module workers and
WebAssembly. The browser section runs it in Chromium. The hashing of texts needs `crypto.subtle`,
which a browser offers only in a secure context: GitHub Pages (https) and `localhost` qualify, a
plain-http address does not.

The in-browser model needs WebGPU with `shader-f16`: Chrome or Edge on desktop (Windows, macOS,
ChromeOS; Linux on some GPUs), Safari 26, or Firefox on Windows or macOS. It also needs about 1.1 GB
(2B) or 2.4 GB (4B) of free site storage, and 3 to 5 GB of GPU memory at the 8k context.

## Not built yet

- OpenAI with a key the visitor pastes, held in page memory only (decided: ADR-0020).
- The embedding model in the tab. Until it exists, a typed question is retrieved by its words
  alone, and a `search_text` with no committed vector is not run (ADR-0021).
- The Qwen3.5 models measured on the 43 questions.
- More of the page:
  - property profiles from the store;
  - a search box over the ontology;
  - the elements each query used, lit on the picture;
  - prompt layer switches;
  - results drawn as a graph;
  - evidence and conformance tabs;
  - document tools and downloads, including a native `companies.rl`.

  The engine's `checks` and `profile` ops are reserved for these (D25).

## Credits and licences

[THIRD_PARTY.md](THIRD_PARTY.md) has every component. In short:
- Relate 1.3.0 (Apache-2.0).
- WebLLM 0.2.89 (Apache-2.0).
- Qwen3.5 2B and 4B (Apache-2.0), fetched from the Hugging Face Hub.
- The Ontology Graph Spec SDK 0.13.0 and its Kotlin runtime (Apache-2.0). The specification's JSON
  Schema is vendored in `data/ontology-spec/` for the run, not shipped.
- NVL 2.0.0 (proprietary, used with Neo4j's permission).
- js-yaml 4.3.2 (MIT).
- Public Sans and IBM Plex Mono (SIL OFL 1.1).
- The Relate logo, favicon and mascot (Relate's trademarks, used as `data/brand/README.txt` says).
- The data: a slice of Neo4j's public companies2 demo database, as `data/SOURCE.md` describes it.
- The vectors: all-MiniLM-L6-v2's (Apache-2.0). This repository's are made with Transformers.js
  4.3.2 (Apache-2.0), which does not ship.
- The recorded answers: gpt-6.2-sol's replies to this repository's prompts.

## Files

| Path | What |
|---|---|
| `web/` | The page: `index.html`, `style.css`, `app.js` (the entry: data, engine client, session, tabs, URL, `window.ex02`), `state.js` (the one store), `ask-events.js` (session events into state), `view-ask.js`, `view-ontology.js`, `dom.js`, `page-providers.js` and `webllm.js`. The workers: `engine.worker.js` (Relate, serving `engine.js`) and `llm.worker.js` (WebLLM). The modules the page and the harnesses share: `engine.js` and `engine-client.js`, `session.js`, `ddl.js`, `load.js` and `csv.js` (the store), `conformance.js`, `ontology.js` (the document's words for the Ontology view and the linter), `ontograph.js` (retrieval), `prompts.js`, `providers.js`, `llm.js`, `lint.js`, `score.js` and `compare.js`. `vendor-entry.mjs` is NVL's bundle entry. |
| `data/` | `tables/` (the slice and its manifest), `SOURCE.md`, `companies.ontology.yaml`, `companies.schema.json`, `questions.json`, `paraphrases.json` (retrieval's reworded questions), `embeddings.json`, `recorded/` (the replayed answers), `eval/` (the evaluation's evidence), `ontology-spec/` (the vendored JSON Schema), `brand/` (the Relate brand kit's files), `LICENSE-*.txt` |
| `harness/` | The run's sections: `probes.mjs`, `document.mjs`, `conformance.mjs`, `store.mjs` and its native twin `store.py`, `store-checks.mjs`, `introspect.mjs`, `embed.mjs`, `prompts.mjs`, `questions.mjs` and its twin `questions.py`, `lint.mjs` with `lint-fixtures.mjs`, `retrieval.mjs`, `recorded.mjs`, `session.mjs` and `drive.mjs` (Chromium), with `companies.mjs` (shared) and `fixtures/`. By hand: `fetch.py` and `export.py`, `llm-eval.mjs` (the hosted models, with its worker `llm-eval-store.mjs`), `llm-eval-webllm.mjs` (the in-browser models, WebGPU) and `embed.mjs` without `--check`. |
| `build.mjs`, `site.json`, `run.sh` | the static site, its entry in the Pages site, the regression run |
| `expected/` | what `run.sh` diffs against (21 files) |
| `screenshot.png` | the picture on the Pages index card |
| [`../../lib/ogs.mjs`](../../lib/ogs.mjs), [`../../lib/serve.mjs`](../../lib/serve.mjs), [`../../lib/relate_wasm.mjs`](../../lib/relate_wasm.mjs) | shared: the Ontology Graph Spec through the SDK, the Pages emulator, the Relate WASM helpers |
