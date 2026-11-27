# 02 · Ontology-grounded Text2Cypher in a browser tab: Relate WASM, WebLLM and the Ontology Graph Spec

Ask a question in English and watch two Cypher queries get written for it:
- one from a bare schema (labels, relationship types, property names);
- one from an [Ontology Graph Spec](https://neo4j.com/docs/ontology-graph-spec/) document's
  descriptions, `one_of` vocabularies, judgment-property guidance and query cookbook.

Both are checked, run on the same knowledge graph, and compared. Nothing runs on a server.

- **The model** runs on your GPU through [WebLLM](https://github.com/mlc-ai/web-llm): Qwen3.5 2B by
  default, or Qwen3.5 4B. It is downloaded once from the Hugging Face Hub and cached by the browser.
  Without WebGPU, the page answers with the source app's reference queries, and everything else runs
  the same.
- **The ontology** (`data/corporate-events.ontology.yaml`) is read with the official Ontology Graph
  Spec SDK, npm `@neo4j/ontology-graph-spec`, through [`lib/ogs.mjs`](../../lib/ogs.mjs), shared with
  example 01. It produces the prompt, the static checks, and the store's schema.
- **Relate 1.3.0**, compiled to WebAssembly (npm `@relate/relate-wasm`), holds the graph in the tab.
  It enforces a graph type derived from the same ontology (endpoints and typed properties on every
  write), plus the ontology's constraints and indexes. It plans each generated query (`EXPLAIN`)
  before running it.

This example ports the repository owner's ontospec-knowledge-graph-extraction web app (FastAPI,
OpenAI, Neo4j or a toy in-memory evaluator) to a static page. The prompts, validator, DDL,
comparison, reference queries and demo graph come over unchanged; the harness holds the JavaScript
ports to the Python byte for byte.

Live: <https://johnymontana.github.io/relate-examples/02-wasm-text2cypher/> (deployed by the first
push to `main` that contains this example and passes CI).

The ids cited below are defined in [NOTES.md](NOTES.md):
- `P1`…: the Relate 1.3.0 behaviours this example pins;
- `Y`/`W`/`T`/`O`: the SDK's, WebLLM's, Transformers.js's and OpenAI's behaviours;
- `D1`…: its design decisions.

The larger decisions are ADRs in [`docs/adr/`](../../docs/adr/README.md):
- this example's own:
  - ADR-0011: a port held to the source;
  - ADR-0012: WebLLM with a canned fallback;
  - ADR-0013: an in-memory store under the ontology's graph type;
- the repository's, which it follows: ADR-0002 to ADR-0009.

```bash
./run.sh              # offline, about a minute and a half: Node, then Chromium (canned mode), then native Relate; diffed against expected/
./run.sh --site       # build dist/ and serve it at http://127.0.0.1:8702/relate-examples/02-wasm-text2cypher/ as Pages would
./run.sh --llm-eval   # both models on the page's questions in your system Chrome (WebGPU; downloads 3.5 GB once); never diffed
./run.sh --update     # accept this run's output as expected/
```

## Using the page

| Panel | What it does |
|---|---|
| Ontology | **Browser**: every node with its description, properties (type, flags, vocabularies), constraints and indexes, every relationship with its endpoints and cardinality, and the query cookbook from `extensions.custom`. **JSON document**: the document as the SDK read it. **Checks**: the SDK's verdict per validation set (the page needs `decode` and `core` clean), and the graph type Relate enforces (`SHOW CURRENT GRAPH TYPE`). |
| Knowledge graph | The demo graph (38 nodes, 43 relationships) drawn with NVL. Asserted edges are green, rumoured, denied and forward-looking ones orange. Clicking shows a node's properties or an edge's assertion, support probability and evidence. **Ontology (metamodel)** draws the ontology itself. |
| Model | Whether this browser has a usable WebGPU (with 16-bit shaders), the two models with size and licence, **Load model**, a progress bar, and **canned answers** to switch back to the reference queries. **repair once** (off by default) sends a refused or failed query back to the model once, with the check's issues or Relate's error, for both variants alike (D7). A model already in the browser's cache loads by itself. |
| Ask | A question (or one of the 11 suggested ones). **Generate & run** writes the ontology-grounded query first and shows it checked and run, then writes the bare one, then lists what the ontology changed. **What the model reads** shows both prompts. **Run your own Cypher** puts any query through the same checks on the same store. |

URL parameters: `?llm=canned` (the reference queries only; CI's mode), `?model=<id>`
(`Qwen3.5-2B-q4f16_1-MLC` or `Qwen3.5-4B-q4f16_1-MLC`).

## From the server app to the page

| The source app (server) | Here (in the tab) |
|---|---|
| `GET /api/ontology`, `/api/ontology/raw`: PyYAML plus a JSON Schema check | `lib/ogs.mjs`: js-yaml, then the SDK's `GraphSpec.Json` decode and its validation sets (`web/ontology.js`) |
| `text2cypher.build_schema_prompt` (grounded and bare) | `web/briefing.js`, byte for byte (`briefing.txt`) |
| one OpenAI call per variant (gpt-4o-mini) | WebLLM in a worker (`web/llm.worker.js`), the briefing as the system message, the reply constrained to `{"cypher": …}` by JSON-schema decoding (W2); or the canned reference queries |
| `validate_cypher`: read-only, known labels and types, legal endpoints | `web/validate.js`, byte for byte (`validate.txt`), plus Relate's `EXPLAIN` notifications (P5) |
| Neo4j via the Python driver, or `demo_graph.run`, a toy evaluator of one query shape | Relate 1.3.0 WASM in a worker (`web/engine.worker.js`), real Cypher: every query shape runs |
| `cypher.all_statements` applied to Neo4j by `load_demo.py` | `web/ddl.js`: a graph type derived from the ontology (P1, P3, P4), then the same DDL (`ddl.cypher`), then the graph (`web/load.js`) |
| `main._compare` | `web/compare.js`, byte for byte |
| the page's `/api/*` calls | `web/app.js`, which calls the modules directly |

`harness/capture_reference.py` captured the Python's outputs once into `data/reference/`
(data/SOURCE.md). `harness/run.mjs` fails a run whose port stops reproducing them.

## How a generated query is checked

`web/run.js` `runVariant` runs every query the same way, whether the model wrote it, it was canned,
or you typed it. The engine worker and the Node harness call the same function.

1. **The ontology check** (`web/validate.js`, the source app's rules): no write clause, only labels
   and relationship types the ontology declares, and each relationship between the endpoints it
   allows. A query that fails is shown with its reasons and not run.
2. **Relate plans it** (`EXPLAIN`). A query Relate cannot plan (a syntax error) is not run. Unknown
   labels, relationship types or property keys come back as advisory notes ("Relate: unknown
   property key"); they do not block, since a property the ontology declares but the demo data
   lacks is still a fair question (P5).
3. **Relate runs it** on the in-memory store. A write that got past step 1 would move the result's
   counters (P7): the store is then rebuilt from the demo graph, and the report says so. (A
   read-only in-memory handle cannot be loaded first, P6.)

## The ontology and the store

The page needs the SDK's `decode` and `core` clean. It shows the other validation sets for
information:
- `consistentSchema` reports 66 issues. In 65 of them a property lacks an explicit database `name`.
  The other is the existence constraint on `Company.name`, which the SDK reports as conflicting with
  a composite constraint on `Company`.
- `mappable` checks the import mappings, and reports 9 issues.

`web/ddl.js` turns the ontology into the store's schema, applied in this order (`ddl.cypher`):

1. **A graph type** (`ALTER CURRENT GRAPH TYPE SET`). Every node label comes with its declared
   properties and their types, `NOT NULL` for `key` and `must_exist`. Every relationship type comes
   with its one source and one target label and its typed properties. The spec's tokens map onto
   Relate's: `LIST<STRING>` becomes `LIST<STRING NOT NULL>`, and a `VECTOR<FLOAT32>` with
   `dimension: 1536` becomes `VECTOR<FLOAT32>(1536)` (P4).

   The graph type has to come first. It owns the existence constraints on its labels (P1), and an
   ALTER drops the constraints already there (P2).
2. **The source app's DDL**, unchanged: node keys, existence and uniqueness constraints, a
   composite unique constraint, a FULLTEXT index and a VECTOR index.
3. **The demo graph**, with the source app's `MERGE` statements. Dynamic labels and types are used,
   and `toFloat()` keeps `supported` a FLOAT (P8).

The engine then refuses every write the ontology forbids: an edge from a Product to a Person typed
`CEO_OF`, a number in a STRING property, a node without its `name` (P3). Native Relate refuses the
same (`native.txt`).

The store is in memory and rebuilt on every visit, in milliseconds (D2): no OPFS, no locks between
tabs, nothing to migrate.

## The companies store (built and checked, not yet on the page)

The page still shows the corporate-events demo described above. Beside it, the example now holds
the real data it will move to, the documents that describe it, and the store built from them. Each is
checked on every run:
- **`data/tables/`**: a slice of Neo4j's companies2 demo database, 15,176 nodes and 38,984
  relationships, as 47 CSV tables plus `chunk-embeddings.f32` (1,845 news chunks, 384 float32 values
  each). `manifest.json` lists every table, column, type and key; `data/SOURCE.md` says where the data
  comes from and how the slice was cut.
- **`data/companies.ontology.yaml`**: the curated Ontology Graph Spec 1.1 document. It has 17 node
  entries (Investor and Place are shared labels: P10, D11), 26 relationship types, 83 properties, keys,
  existence constraints and 18 indexes. Its tables and mappings load the store. Its meaning is a
  description of every element, aliases, references, `one_of` vocabularies, patterns and end counts,
  plus guidance, a vocabulary, value ranges and a cookbook of 16 worked queries under
  `extensions.custom.relate-examples`.
- **`data/companies.schema.json`**: the same store described only by what the engine says about it,
  generated by `harness/introspect.mjs` (D15). The two documents have exactly the same structure. What
  differs is the meaning, which `introspect.txt` counts: that difference is what the page will
  compare.
- **The store** is built from the curated document alone (D8 to D11). `web/ddl.js` `storeSchema`
  derives the graph type, constraints and indexes. `web/load.js` `loadPlan` turns the mappings into a
  plan, and `runPlan` runs it, reading the tables with `web/csv.js`. In Node on a laptop, the load takes
  about 3 seconds and 240 MB of WASM memory. `harness/store.py` runs the same plan natively and reaches
  the same content digest (D12).
- **`web/conformance.js`** turns every rule of the document into Cypher checks (D14). The run finds
  none of the 221 broken on the loaded store, and it runs every cookbook query.

From this directory, after `source ../../scripts/env.sh`, each part runs alone:

```bash
node harness/document.mjs --out out       # the document's gates -> out/document.txt
node harness/store.mjs --out out          # the store on WASM -> out/store.cypher, store.txt, and the plan for store.py
node harness/store-checks.mjs --out out   # the store against the document, and the cookbook -> out/store-checks.txt
node harness/introspect.mjs               # rewrite data/companies.schema.json (--check compares instead) -> out/introspect.txt
uv run --project ../.. --quiet python -I harness/store.py --plan out/store-plan.json --wasm out/store-wasm.json --work work --out out
```

The tables are regenerated by hand only. `harness/fetch.py` copies companies2 into a local staging
database; it is online and needs the `EX02_NEO4J_*` login in the root `.env`. `harness/export.py` then
cuts the slice from that database, offline. Their commands are in AGENTS.md.

## Text2Cypher on the companies store (built and checked, not yet on the page)

Everything the page will need to ask a model the same question twice, once with the schema alone and
once grounded in the ontology, now exists as pure ES modules beside the page (no DOM; the Node
harness runs them today, and the page will import them). The page imports none of it yet, but
`web/compare.js` imports `web/lint.js` and `web/score.js` for `compareRuns`, so `dist/app.js` already
carries their code, unused.
- **`web/prompts.js`** builds the prompts (D16, D17). *Schema only* comes from
  `data/companies.schema.json`: labels, relationship signatures with their ends, property names and
  types, keys and indexes. *Grounded* comes from the curated document, in seven layers: structure,
  descriptions, aliases, vocabularies, labels, guidance and cookbook. With every meaning layer off,
  it is the schema-only prompt byte for byte. *Focused* keeps the whole structure and adds meaning
  only for the elements retrieval selects, for models with an 8k context. The reply is
  `{cypher, search_text}`. A `search_text` is embedded and bound as `$search_vector`, so a query can
  search the news by meaning. By the harness's deliberately high estimate, schema only is 3,055
  tokens, grounded 21,082 and focused about 6,000.
- **`data/questions.json`**: 43 questions with gold queries (D23). 15 are controls: the schema and
  the instructions both variants get are enough. Four of those rest on a rule of Relate's Cypher the
  shared instructions state (the `dialect` tag: nulls sort first in a descending sort, a vector
  `SEARCH` is written inside the pattern that restricts it, a full-text text is whole words), so the
  ontology adds nothing to them. The other 28 are potential traps, questions with something only the
  ontology says: a direction, a link stored one way, the funding round between company and investor,
  a coded value, an alias, money and its currency, the head office, the NAICS tree, yearly revenue,
  patent applicant and owner, citations, and names found by a word. Whether a trap bites depends on
  the model: gpt-6.2-sol with the schema alone passes 19 of the 28. **`web/score.js`** judges a
  result by its values against gold's (D18).
- **`web/ontograph.js`** holds the ontology as a graph in a second in-memory store and retrieves the
  focused prompt's elements. One statement runs a vector and a full-text search, fused by rank, and
  hops then add what each hit needs (D19). The vectors are all-MiniLM-L6-v2's, made in Chromium by
  `harness/embed.mjs` and committed in `data/embeddings.json` (D20, T1).
- **`web/lint.js`** checks a query against the document: undeclared names (with a suggestion), a
  wrong direction or wrong ends, a link that must be matched without direction, a value outside a
  vocabulary, an amount without its currency, a write; Relate's `EXPLAIN` adds syntax (D22).
  **`web/compare.js`** `compareRuns` lists what differs between the two answers, each difference
  with the ontology element behind it.
- **`web/providers.js`**: one request shape. It has an OpenAI transport (plain `fetch`, strict
  Structured Outputs: O1 to O5), a seam for WebLLM, and a recorded transport that replays
  `data/recorded/<model>.json` with no network (D21).

### What the evaluation showed

`harness/llm-eval.mjs` asked two hosted OpenAI models, gpt-6.2-sol and gpt-6-luna, every question
under each prompt, on 2026-11-26. Each reply was linted, run on the store and scored against gold.
The results are in `data/eval/results.json` and `summary.txt`. The whole evaluation, reruns
included, cost about $2.2. Correct answers, of 43 (the 15 controls, then the 28 traps):

| | schema only | grounded | focused | grounded, one layer left out |
|---|---|---|---|---|
| gpt-6.2-sol | 33 (controls 14/15, traps 19/28) | 42 (14/15, 28/28) | - | 42 or 43 |
| gpt-6-luna | 28 (14/15, 14/28) | 41 (15/15, 26/28) | 38 (15/15, 23/28), at about 4,800 prompt tokens against 17,100 | 34 to 41 |

- **Grounding fixes some traps.** The one control either model missed with the schema alone,
  `word-bank-count`, sol also missed grounded (below). For sol, the ontology turned 9 wrong answers
  right and broke none (`recorded.txt` lists them): the one-way and direction questions
  (`customers-goldman-sachs`, `competitors-count-microsoft`, `partners-nike`), the spelled values
  (`ticker-ba-nyse`, `listed-tokyo`, `grants-energy-department`), `head-office-ups`,
  `patents-count-microsoft` and `naics-sector-of-513210`. Read against the replies, `naics-sector-of-513210`
  is not a direction fix: the schema-only reply walked `BROADER` the right way and picked the sector by
  the shape of its code, where the ontology says a sector is level 1.
- **Not every flip is the ontology's.** `word-bank-count` is a control, and it is wrong for sol in
  both variants for a reason that has nothing to do with the ontology: the replies write `\b` in a
  Cypher string, where it is a backspace (`'\\b'` is the word boundary), and count 0. luna's
  schema-only reply used `CONTAINS 'Bank'` (30, not 27), and its grounded reply happened to write the
  escaped `'\\b'` and passed, so luna's 14 fixes include one that is luck. The shared instructions say
  `=~` exists and say nothing of escaping. sol's 42 of 43 grounded is this one miss; it
  passes all 28 traps. A figure for the traps alone is the clearer one.
- **How many traps bite depends on the model.** gpt-6.2-sol with the schema alone passes 19 of the
  28 traps (it misses 9: the three one-way questions, the two exchange questions, the grants, UPS's head
  office, a NAICS sector and patents counted by one relationship), and
  gpt-6-luna passes 14. "Grounding fixes the traps" holds for the traps that bite.
- **The focused prompt works for a small model, less well than it did.** luna got 38 of 43 at about
  a quarter of the grounded prompt's size, and missed the two full-text-name questions and
  three others. Retrieval put 208 of the 217 elements the gold queries use into the selection; without
  the vector search, the alias match alone put 212 (97.7%) into smaller slices (18.4 elements a
  question against 23.3, D19): the vector stage is not shown to help on these questions. It may on
  questions worded unlike the ontology, which these are not.
- **No single layer is the one that matters for sol, and the cookbook matters for luna.** sol is at the
  ceiling, so leaving a layer out costs it at most one question; the layers repeat each other. luna
  lost 7 questions without the cookbook (34, against 41), and 3 or fewer without any other layer.
  luna's scores move by a few questions between single runs, so only the cookbook's size is more than
  noise.
- **What luna still gets wrong when told:** on `revenue-over-300-billion` it reads the yearly
  `AnnualRevenue` figures instead of the headline revenue (10 companies, not the 7), and on `ceo-costco` it
  matches the exact name 'Costco', which the guidance warns against.

The limits, plainly:
- There is one run per cell, with no seed. Differences of one or two questions are within noise.
- The 43 questions, their gold queries and the scorer were written by the people who wrote the
  ontology, and they were repaired on these same questions, three times. After the first run, the
  scorer, three gold queries, the instructions and retrieval were repaired (the first run's figures,
  with a scorer that was too strict, were 27 and 31 for sol and 23 and 35 for luna). A later review
  found that four questions called traps were controls (their dialect rules are in the shared
  instructions: the nulls sort and the news search) and that the document stated three answers
  outright (the predecessor edges, the ticker `BA` as Boeing's, the three Manufacturing codes). They
  were retagged and taken out of the document, and the questions were moved to cases it does not state
  (`naics-retail-count`, `ceo-costco`, `ceo-hyundai`, `chain-above-youtube`, `annual-report-filers`
  and others); the document's citation guidance (`WHERE citing <> cited`) was also edited during the
  evaluation, next to the citation questions that need it. Everything after the repair was re-run.
- Several traps are the cookbook's or the guidance's own patterns with another entity, which is what a
  cookbook is for, but it means they measure how well the document's examples transfer. The
  cookbook entries and their near twins here: `competitors-undirected` and `competitors-count-microsoft`,
  `where-headquartered` and `head-office-meta` and `head-office-ups`, `patents-applicant-not-owner` and
  `patents-fujitsu-applicants`, `investor-portfolio` and `portfolio-count-nvidia`,
  `revenue-ranking-one-currency` and `revenue-over-300-billion`, `most-cited-patents` and
  `citing-walmart-patents`, `revenue-over-time` and `revenue-2020-microsoft`, `news-by-meaning` and
  the two news questions, `name-full-text-search` and `ceo-costco`. Without the cookbook, sol is
  unchanged (43 of 43) and luna drops by 7: the examples carry more weight for the small model.
- Some traps are weak. A schema-only model passes `chain-above-youtube`, `predecessor-yum` and
  `successor-merrill-lynch` anyway. A directed `HAS_COMPETITOR` passes `news-toyota-rivals-batteries`
  by luck, and a search over the whole index passes `news-boeing-labour` when its `search_text` names
  Boeing.
- The schema-only baseline is a names-and-types schema, by design (D16): labels, relationship ends,
  property names and types, keys and indexes, with no sampled values. Many Text2Cypher tools also give
  the model a sample of each low-cardinality property's values. That alone would likely close several
  vocabulary and alias traps (the exchanges, the series `Post Ipo Debt`, the patent status `Active`,
  the form types): this comparison does not say how much of the ontology's gain a value-sampling
  schema would keep.
- Two hosted models are not the in-browser ones the page defaults to. Qwen3.5 has not yet been run
  on these questions.

`run.sh` never asks a model. It replays the recording of gpt-6.2-sol (schema only and grounded)
through the page's own checks and pins every outcome. It checks `results.json` only for consistency
(D21).

From this directory, after `source ../../scripts/env.sh`, each part runs alone (each harness writes
its report into the directory given):

```bash
node harness/prompts.mjs --out out                                  # the prompts and their sizes -> out/prompt-*.txt, prompts.txt
node harness/questions.mjs --out out --vectors data/embeddings.json   # every gold query -> out/questions.txt, questions-rows.json
node harness/lint.mjs --out out                                     # the linter's and compareRuns' fixtures -> out/lint.txt
node harness/retrieval.mjs --out out                                # retrieval and its recall, per question -> out/retrieval.txt
node harness/recorded.mjs --out out                                 # the recorded answers replayed and scored -> out/recorded.txt
node harness/embed.mjs --check --out out                            # every text has its vector, offline -> out/embeddings.txt
uv run --project ../.. --quiet python -I harness/questions.py --rows out/questions-rows.json --store work/companies.rl --out out
```

By hand, when a text changes (AGENTS.md, "Example 02's vectors and recorded answers"):
- `node harness/embed.mjs` re-embeds in Chromium. It needs the network the first time, for the model.
- `bash -c 'source ../../scripts/env.sh && node harness/llm-eval.mjs …'` re-runs the evaluation. It
  needs `OPENAI_API_KEY` in the root `.env`, and answers already in `.cache/ex02/llm/` cost nothing.

## The models

| | Qwen3.5 2B (default) | Qwen3.5 4B |
|---|---|---|
| WebLLM model | `Qwen3.5-2B-q4f16_1-MLC` | `Qwen3.5-4B-q4f16_1-MLC` |
| weights | `mlc-ai/Qwen3.5-2B-q4f16_1-MLC` at `dd74e9c`, 1.08 GB | `mlc-ai/Qwen3.5-4B-q4f16_1-MLC` at `44b4246`, 2.39 GB |
| GPU memory (WebLLM's figure at 4k context; the page uses 8k) | about 2.2 GB | about 3.9 GB |
| licence | Apache-2.0 | Apache-2.0 |

`web/llm.js` pins everything WebLLM fetches:
- the weights at a Hugging Face commit;
- the WebGPU model library at a commit of `mlc-ai/binary-mlc-llm-libs`;
- SRI hashes for the library, the chat config and the tokenizer, which WebLLM checks (W3).

The context window is raised to 8192 tokens, because the grounded briefing is about 3k. Thinking is
off. Temperature is 0. Weights stay in the browser's cache under WebLLM's own names (W1); the page
asks for persistent storage.

**Why these two** (D5):
- Both are Apache-2.0, and WebLLM ships prebuilt libraries for them.
- Qwen2.5-Coder-3B was left out because its licence is not Apache-2.0.
- Neo4j's Text2Cypher fine-tune of Gemma 3 exists only as a community GGUF, which WebLLM cannot load.

**Without WebGPU**, the page uses the source app's canned reference queries (D4). That covers older
Safari, Firefox on Linux, many Linux Chrome setups, and a GPU without 16-bit shaders. The checks,
Relate and the comparison run as they would with a model.

## How well the models do

Measured with `harness/llm-eval-webllm.mjs` on 2026-11-23, on an Apple M4 Max (64 GB, Metal) in Chrome
through WebGPU. These are not in `expected/`: another GPU, driver or browser can give other numbers
(W4). There are 11 questions; each answer is scored against a reference query (below).

| | grounded: passes the check / runs / covers the reference | bare: passes / runs / covers | seconds per query (grounded, bare) |
|---|---|---|---|
| Qwen3.5 2B | 11 / 8 / 4 | 9 / 2 / 2 | 5.0, 2.7 |
| Qwen3.5 2B, repair once | 11 / 9 / 5 | 9 / 2 / 2 | 6.2, 5.6 |
| Qwen3.5 4B | 11 / 11 / 7 | 11 / 11 / 4 | 11.2, 2.5 |
| Qwen3.5 4B, repair once | 11 / 11 / 7 | 11 / 11 / 4 | 9.8, 2.2 |

How the scoring works:
- **Covers the reference** means as many rows as the reference query, with each reference row's
  values found in a row of its own. Extra columns are allowed.
- **The reference** is the ontology's cookbook query for the six cookbook questions, an exact
  answer. The grounded prompt shows the cookbook as examples, so those six are the easy case.
- For the other five questions, the reference is the canned entry the question routes to by
  keyword. Those entries are often broader than the question: "Who supplies Halcyon?" routes to
  every asserted supply edge. A correct, narrower query therefore does not cover them, and the
  numbers on those five understate both models.
- Loading a cached model takes 5 s (2B) or 10 s (4B). The first download takes minutes.

What the numbers show:
- **The 4B model** answers all six cookbook questions with exactly the reference rows. Every one of
  its queries, grounded or bare, passes the check and runs. The bare ones run but leave out what
  the ontology adds, as the comparison panel shows: the assertion and support filters, and the
  alias match.
- **The 2B model** writes grounded queries that all pass the ontology check. Three of the eleven
  fail in Relate. Two use a variable they never bound (a filter on `r`, or a `p` that only appears
  in a pattern predicate). One returns `r.evidence` twice, a column-name conflict. "Repair once"
  fixes that third one. Its bare queries are mostly not Cypher at all (SQL-style
  subqueries, `p:name` for `p.name`), which is the source app's argument made by a small model.
- Both prompts lean on the model's general Cypher. On this graph the 4B model is the reliable
  choice, at about 2.2 GB more download and twice the time per query.

The full queries, with every check's issues and Relate's errors, are in
`out/llm/<model>[-repair].txt` after a run.

## Setup

From the repository root, the shared setup (README.md): `uv sync` (the `relate-db` 1.3.0 binding,
for the native section). Then:

```bash
cd examples/02-wasm-text2cypher
ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer   # exact pins: @relate/relate-wasm 1.3.0, @mlc-ai/web-llm 0.2.89, @huggingface/transformers 4.3.2, @neo4j/ontology-graph-spec 0.13.0, NVL 2.0.0, js-yaml 4.3.2
npx playwright install chromium    # Playwright 1.63.0's Chromium, for the browser section (the same as example 01's)
./run.sh
```

- **Pins.**
  - The Relate WASM bundle is pinned by its npm integrity in `package-lock.json`, and
    `lib/relate_wasm.mjs` refuses one that does not report 1.3.0.
  - Every other package is pinned exactly in `package.json` and by integrity in the lockfile.
  - The models are pinned by revision and SRI hash (`web/llm.js`).
- **A new Relate release** moves with the repository's other pins (ADR-0005; AGENTS.md, "Engine
  pins move together"). Re-run `./run.sh` and re-check every NOTES.md row.
- **Node** 20 or later.
- **`ONNXRUNTIME_NODE_INSTALL=skip`.** Transformers.js depends on `onnxruntime-node`, which nothing here loads (the vectors are made in Chromium: T1), and whose install script would fetch CUDA libraries on linux. CI sets it too.

## `run.sh`

| Mode | Does |
|---|---|
| *(none)* | Offline: the Node sections, then the browser section, then the native section; diffs `out/` against `expected/`. |
| `--update` | Rewrites `expected/` from this run. Read the diff first. |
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
| `ontology.txt` | `harness/run.mjs` | The SDK on the ontology: decode, issues per validation set, the core issues (none), the legal relationships. |
| `briefing.txt` | `harness/run.mjs` | Both prompts, each equal to the Python's (`data/reference/`). |
| `ddl.cypher` | `harness/run.mjs` | The graph type, then the DDL, equal to the Python's. |
| `queries.txt` | `harness/run.mjs` | The store built as the page builds it, the graph type read back, constraints and indexes. Every canned query (both variants, with the A/B notes), the fallback and the cookbook run through `web/run.js`; which canned entry each suggested question takes. |
| `validate.txt` | `harness/run.mjs` | The validator on 17 cases and `compare` on 3, each equal to the Python's; `parseReply` on five reply shapes (W5); Relate's `EXPLAIN` notes. |
| `probes.txt` | `harness/run.mjs` | P1–P9, each a minimal repro on Relate 1.3.0 WASM. |
| `browser.txt` | `harness/drive.mjs` | The page in headless Chromium against `dist/` at the Pages sub-path, with its production CSP: boot, the SDK's checks, NVL, every suggested question (its rows equal the Node section's), the Ask button, the own-query box (a read, a blocked write, a syntax error, an unknown property), the no-WebGPU fallback, and no console errors or CSP violations. |
| `native.txt` | `harness/native.py` | The same store built by native Relate 1.3.0 (the graph type refusing the same bad edge), and all 32 queries returning the same rows as WASM. |
| `document.txt` | `harness/document.mjs` | The companies document: the published JSON Schema, every SDK set with no issue, its round trips (what the Aura format loses, printed: Y5), the document against `data/tables/` cell by cell, its meaning counted, and Y4, Y7 and Y11. |
| `conformance.txt` | `harness/conformance.mjs` | `web/conformance.js` on a fixture that keeps some rules of every kind and breaks others: each check finds exactly the violations written into it. |
| `store.cypher`, `store.txt` | `harness/store.mjs` | The companies store on WASM: the statements in load order; `web/csv.js`; the graph type read back; every table against the manifest; the content digest and the changes it must see; the writes the graph type refuses; a load that stops or repeats; what the plan refuses. |
| `store-checks.txt` | `harness/store-checks.mjs` | The loaded store against its document: every rule of `web/conformance.js` (221, none broken), every element the meaning names, every cookbook query (a row each, nothing written), and P11 to P20. |
| `introspect.txt` | `harness/introspect.mjs --check` | `data/companies.schema.json` equal to what the engine's catalogue says; the data against it; the curated document's structure equal to it; what the curated document adds, by layer; Y6, Y8, Y9 and Y10. |
| `embeddings.txt` | `harness/embed.mjs --check` | Every text searched by meaning (each ontology element, each question, each `search_text` of a question or a recording) has its vector in `data/embeddings.json`, made with the pinned model and rounding, and every vector a text (D20). |
| `prompt-schema-only.txt`, `prompt-grounded.txt`, `prompt-focused.txt`, `prompts.txt` | `harness/prompts.mjs` | The three prompts as sent; sizes per variant and layer against an 8k context; that a layer switched off removes exactly its segments and that the grounded prompt's structure is the schema-only prompt; the reply schema; every statement the instructions make about Relate's Cypher, run (P23 to P29). |
| `questions.txt`, `questions-rows.json` | `harness/questions.mjs` | The 43 questions' shape and tags; every element reference resolved and equal to what its gold query uses; every gold query's rows on the store (news questions with their committed vectors); `web/score.js` on edge cases, altered gold results and real wrong and right queries (D18). |
| `lint.txt` | `harness/lint.mjs` | Every rule of `web/lint.js` on fixtures it must flag and must leave alone, `EXPLAIN` as a finding, the 16 cookbook queries unflagged, and `compareRuns` on query pairs run on the store (D22). |
| `retrieval.txt` | `harness/retrieval.mjs` | The ontology store, a probe of the fused search (P28 to P30), and for every question what retrieval selects and why, with its recall against the gold query's elements (D19). |
| `recorded.txt` | `harness/recorded.mjs` | The recording replayed with the prompts as they are now (a stale one fails the run, saying how to re-record), every reply linted, run and scored, what `compareRuns` reports, and `data/eval/results.json` checked for consistency (D21). |
| `store-native.txt` | `harness/store.py` | The same plan on native Relate 1.3.0 into `work/companies.rl`: the same counts and content digest as WASM, and the same changes moving it to the same digests. |
| `questions-native.txt` | `harness/questions.py` | Every gold query on that bundle, opened read-only: the same rows in the same order as on WASM (P31). |

## Testing the model

The models never run in `run.sh` or CI (D4). CI has no GPU: Playwright's Chromium gets SwiftShader,
without 16-bit shaders (W4). And a model's output depends on the GPU, so it could not be diffed
anyway. CI therefore tests everything around the model: the prompts are the source app's byte for
byte, every query path goes through the same checks, and the page falls back as designed.

`harness/llm-eval-webllm.mjs` (`./run.sh --llm-eval`) measures the models locally:
- It drives the system Chrome, which reaches the real GPU even headless.
- It keeps a persistent profile in `.cache/ex02-chrome/` and serves on a fixed port (8712), because
  the browser's caches are per origin.
- Each model downloads once.
- It asks the 11 suggested questions (the ontology's 6 cookbook questions are among them) exactly
  as the Ask button does, and scores each query against the canned reference: valid (passes the
  ontology check), ran (Relate planned and ran it), and the same rows (values compared; column names
  and order ignored).

## The GitHub Pages site

`dist/` follows the site contract (site/README.md, ADR-0002):
- One CSP `<meta>`: `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, and
  `connect-src 'self' https://huggingface.co https://*.hf.co https://raw.githubusercontent.com` (the
  weights, and the pinned model libraries).
- Relative URLs only.
- Every dependency in a versioned `assets/<name>-<version>/` directory:
  - `relate-1.3.0`;
  - `web-llm-0.2.89`, 5.9 MB minified;
  - `ontology-graph-spec-0.13.0`, 0.6 MB;
  - `nvl-2.0.0`;
  - `js-yaml-4.3.2`.

`build.mjs` bundles the page and its two workers with esbuild, keeping those packages external, so a
code change never invalidates the 13 MB of versioned assets.

A module worker runs with no CSP of its own, because Pages sends no headers. The LLM worker fetches
the weights and libraries itself, so `connect-src` is what the page declares, not an enforced limit
on the worker. The origin is shared with every other Pages site of the account (example 01's
NOTES.md, "Changes the port made"): keep nothing private in it.

## Browser support

Everything except the model needs a current browser with module workers and WebAssembly; the
browser section runs it in Chromium.

The model needs WebGPU with `shader-f16`: Chrome or Edge on desktop (Windows, macOS, ChromeOS; Linux
on some GPUs), Safari 26, or Firefox on Windows or macOS. It also needs about 1.1 GB (2B) or 2.4 GB
(4B) of free site storage, and 3–5 GB of GPU memory at the 8k context.

## Credits and licences

[THIRD_PARTY.md](THIRD_PARTY.md) has every component. In short:
- Relate 1.3.0 (Apache-2.0).
- WebLLM 0.2.89 (Apache-2.0).
- Qwen3.5 2B and 4B (Apache-2.0), fetched from the Hugging Face Hub.
- The Ontology Graph Spec SDK 0.13.0 and its Kotlin runtime (Apache-2.0).
- NVL 2.0.0 (proprietary, used with Neo4j's permission).
- js-yaml 4.3.2 (MIT).
- The ontology, demo graph and reference queries: the repository owner's own project (data/SOURCE.md).

## Files

| Path | What |
|---|---|
| `web/` | the page: `index.html`, `style.css`, `app.js`. The workers: `engine.worker.js` (Relate) and `llm.worker.js` (WebLLM). The modules: `ontology.js`, `briefing.js`, `validate.js`, `ddl.js`, `load.js`, `run.js`, `canned.js`, `compare.js`, `llm.js` and `py.js` (Python's semantics the ports need). `vendor-entry.mjs` is NVL's bundle entry. Beside them, not yet imported by the page: `prompts.js`, `score.js`, `ontograph.js`, `lint.js` (which `compare.js` now also uses) and `providers.js`. |
| `data/` | the ontology, the demo graph, the canned answers, `reference/` (the Python's outputs) and `SOURCE.md`; for the companies store, `tables/`, the two documents, `questions.json`, `embeddings.json`, `recorded/` (the replayed answers) and `eval/` (the evaluation's evidence) |
| `harness/` | `run.mjs` (the Node sections), `drive.mjs` (Chromium; `--smoke`, and `--smoke --screenshot screenshot.png` retakes the picture on the Pages index), `native.py`, `llm-eval-webllm.mjs` (local, WebGPU), `llm-eval.mjs` (the hosted models and the prompt variants; local, never diffed; its worker `llm-eval-store.mjs`), `capture_reference.py` (by hand, against the source). For the companies store: `companies.mjs` (shared), `document.mjs`, `conformance.mjs`, `store.mjs` and its twin `store.py`, `store-checks.mjs`, `introspect.mjs`, `prompts.mjs`, `questions.mjs` and its twin `questions.py`, `lint.mjs` with `lint-fixtures.mjs`, `retrieval.mjs`, `recorded.mjs`, `embed.mjs` (by hand, Chromium), `fetch.py` and `export.py` (by hand) |
| `build.mjs`, `site.json`, `run.sh` | the static site, its entry in the Pages site, the regression run |
| `expected/` | what `run.sh` diffs against |
| [`../../lib/ogs.mjs`](../../lib/ogs.mjs), [`../../lib/serve.mjs`](../../lib/serve.mjs), [`../../lib/relate_wasm.mjs`](../../lib/relate_wasm.mjs) | shared with example 01: the Ontology Graph Spec through the SDK, the Pages emulator, the Relate WASM helpers |
