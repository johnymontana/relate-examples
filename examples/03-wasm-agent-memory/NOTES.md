# Example 03: the behaviours it depends on

Every engine and library behaviour this example depends on or pins, one row each. The ids are what the code,
the harnesses and `expected/` cite. **Pinned by** names the file whose run fails when the behaviour
changes (a `PIN:` line on stderr, or a diff against `expected/`). Every row was checked on
2026-11-26 against Relate 1.3.0 (npm `@relate/relate-wasm@1.3.0` and the `relate-db` 1.3.0 binding),
NVL 2.0.0 and Transformers.js 4.3.2 (with the onnxruntime-web it pins, 1.31.0-dev.20260914), and
S1 to S3 against the Ontology Graph Spec SDK 0.13.0 (npm `@neo4j/ontology-graph-spec`). The rows
were first written on Relate 1.2.0 and SDK 0.12.2. Only M4 changed with 1.3.0 (an empty or
modified full-text query is refused, and a `WHERE` is accepted); M3 and the rest held. Another
change reaches the printed output and no row: a result row's keys come in the order of the
`RETURN`, not sorted (01's R4), which reordered the keys in one line of the rules' violations.
M9 to M15, L1 to L4 and D12 to D14 were added on 2026-11-27, on Relate 1.2.0. M9 to M15 were
checked again on 1.3.0 on 2026-11-30 by the run's own repros, and the L rows against WebLLM 0.2.89
(npm `@mlc-ai/web-llm`) in Chrome 158 and in Playwright 1.63.0's Chromium.

Rows of the other examples hold here too, where this one touches the same engine surface. From
example 01's `NOTES.md`: no transactions in WASM (R2), the JSON envelope (R4), an integral number
binding as INTEGER (R5), and a trap leaving the handle unusable (R14). From example 02's: a graph
type owns the existence constraints on its labels and an `ALTER` drops the constraints already
there (P1, P2), so the graph type is applied first. The rows below are this example's own.

## Engine behaviours (Relate 1.3.0)

| id | behaviour | minimal repro | how the example copes | pinned by |
|---|---|---|---|---|
| M1 | A graph type with typed properties, required ones (`text :: STRING NOT NULL`) and optional ones (`rationale :: STRING`, and a sized vector, `embedding :: VECTOR<FLOAT32>(384)`), refuses a malformed node or edge on every write. A missing required property: `ConstraintValidationFailed: … requires properties`. A vector of the wrong length, or a value of the wrong type: `… property type`. An edge between the wrong labels: `endpoint label presence verification failed: expected Memory`. A node without an optional property is accepted (its `embedding IS NULL`), and so is a property the type does not declare. | `CREATE (:Memory {id: 'oops', text: 'no kind'})` | `web/memory.js` `SCHEMA[0]` declares the whole memory model, so a bad extraction, a vector from a model of another size or a stray edge is refused by the engine instead of being stored. The vector is typed but not required, so a memory stored while the embedding model is unavailable is kept and found by its words (D3). The console offers two refusals as samples. | probes.txt, native.txt (natively), browser.txt (from the console) |
| M2 | Under a graph type, `MERGE (n:L {key: …}) ON CREATE SET …` may fill the required properties: the check runs when the statement ends, not when the node is created. A `MERGE` on the key alone is refused (`requires properties`). | `MERGE (s:Session {id: 'n'})` | Every write is a `MERGE` with `ON CREATE SET` (`REMEMBER_MESSAGE`, `REMEMBER_MEMORIES`), which keeps remember idempotent (ADR-0006) under the graph type. | probes.txt, scenarios.txt (every remember replayed) |
| M3 | `SEARCH n IN (VECTOR INDEX … FOR <vector> LIMIT k) SCORE AS s` returns the k nearest, with `s = (1 + cosine) / 2`: 1 for the same direction, 0.5 for no similarity. It returns k rows however poor the match, a zero vector returns none, `LIMIT` inside the search is required, and a plain list parameter is accepted as the query vector. A node without a vector is never returned. | the probe's four memories, with vectors made for it (b at a cosine of 0.4 to a; c and d at 0), searched with a's: `a 1, b 0.7, c 0.5, d 0.5` | `RECALL` filters `WHERE similarity >= $floor` (0.6, a cosine of 0.2: D3) after the search, so an unrelated memory is not a hit, and returns the cosine itself (`2 * s - 1`). A question without a vector is searched with a zero vector, which finds nothing and leaves the full-text search to answer. Vectors go through `toFloat()` (R5). | probes.txt |
| M4 | `SEARCH n IN (FULLTEXT INDEX … FOR <text> LIMIT k)` ORs the text's terms and matches whole words: no stemming ("test" does not find "tests"). Since 1.3.0 the text is a query, not just words. An empty or blank text is refused (`Invalid fulltext query '': the query is empty`; it found nothing on 1.2.0). A `-`, `+` or `!` modifier on a term, grouping parentheses and a quoted multi-word phrase are refused (`Invalid fulltext query term '-y': a `-` clause modifier is not supported`; `… 'kenji bun': a literal term the analyzer reads as several is a phrase, which is not supported`), `*` matches every memory, `?` stands for one character, and a text with no word in it (`%`) finds nothing. Upper-case `AND` makes it a conjunction. A `WHERE` inside the search is accepted (1.2.0 refused it: `WHERE cannot be used together with 'FULLTEXT INDEX'`), under the vector filter's rules: comparisons joined by `AND` (`WHERE m.current = true`, `m.seq > 1`), while a bare boolean (`WHERE m.current`) is refused with `InvalidSearchFilterPredicate`. | `… FOR 'kenji bun' LIMIT 8` finds the memory with either word; `… FOR '' LIMIT 8` is refused; `… FOR 'kenji bun' WHERE m.current = true LIMIT 8` keeps the current ones | `web/embed.js` `terms()` gives the search a question's content words only (letters and digits, lower case), so "what", "do" and "you" are not terms and no operator can reach the engine. When a question has no content word but has a vector, `recall` passes `NO_WORDS` (`%`, in `web/memory.js`) instead of the empty text, so the full-text list is empty and the vector search answers alone. The statement uses no `WHERE` in the search. The vector search, which matches by meaning, covers the word forms and synonyms the full-text search misses. | probes.txt |
| M5 | One statement can hold two `SEARCH`es joined by `UNION ALL` inside `CALL () { … }` (a branch may return `null` for a column the other fills), aggregates over the union (the reciprocal-rank sum, `collect` of which search found each memory, `max` of the similarity), a quantified path, and a second `CALL (now, history) { … UNION ALL … }` whose branches return lists built from two paths. | `web/memory.js` `RECALL` | recall is that one statement: an agent logs, replays and evaluates one string, and the page shows one. | probes.txt, scenarios.txt, native.txt (the same rows natively) |
| M6 | Quantified path patterns: `(seed)<-[:SUPERSEDES]-*(now)` matches the seed itself at length 0; a predicate inside the repeated part (`(m:Memory WHERE m.current)`) keeps a path off replaced memories; `ANY SHORTEST` keeps one path per pair of ends. | Kenji to bun: 2 paths, `ANY SHORTEST` 1; repo to pnpm, linked only by a replaced memory: 0 | `RECALL` follows a hit to its current version and walks out over current memories only; `CONNECT` returns one chain. | probes.txt |
| M7 | A path arrives as a flat list (node, relationship, node, …), every node whole, its vector included (`{dim, type, values}`, 384 numbers). `id(n)` and `id(r)` are the elements' integer ids, and native Relate assigns the same ids to the same writes. | `MATCH p = (m:Memory)-[:SUPERSEDES]->(o) RETURN p` | The tools return `[n IN nodes(p) \| id(n)]` and the relationship ids instead of the path: a few integers per row, which is all the page needs to light it. The console still shows whole paths, and summarises a vector as `<vector of 384>`. | probes.txt, native.txt |
| M8 | `SHOW CURRENT GRAPH TYPE YIELD specification` prints the graph type with labels, relationship types and constraints each in name order, every name in backticks, a vector as `VECTOR<FLOAT32 NOT NULL>(384)`, and the uniqueness constraints created after it. `SHOW CONSTRAINTS` lists what the graph type holds under names the engine makes up (`constraint_<hex>`): one `NODE_PROPERTY_TYPE` per declared property, one `NODE_PROPERTY_EXISTENCE` per `NOT NULL`, a `RELATIONSHIP_SOURCE_LABEL` and a `RELATIONSHIP_TARGET_LABEL` per relationship type; 55 with the four named uniqueness constraints, each of which owns a `RANGE` index of its own name. The graph type says nothing of a property's values or of how many relationships a node has: `MATCH (m:Memory) WHERE NOT m.current SET m.current = true` is accepted. | `SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s` after `web/memory.js` `SCHEMA` | `web/ontology.js` `graphType` spells the graph type the document describes the same way, and the run fails unless the two texts are equal (D10): the document then declares exactly what the engine enforces. The document names only the uniqueness constraints. What the graph type does not say is the document's rules (D11), checked by statements. | ontology.txt, browser.txt (the tab's status line) |
| M9 | `EXPLAIN <statement>` plans a statement and runs nothing. Its envelope carries a `notifications` list: an `Unknown…Warning` for each label, relationship type or property key the statement reads and the store does not know. That includes a property the graph type declares and no node has yet (`rationale` on an empty store). A statement that does not parse, or names an undefined variable, comes back as an `error`. A parameter the statement names and the caller did not send is a warning, not an error. It is silent about a name a write would introduce: `EXPLAIN MERGE (t:Task {id: 'ship'}) ON CREATE SET t.importance = 3` draws no warning, and the graph type then accepts that node, of a label it does not declare. | `EXPLAIN MATCH (d:Decision)-[:CONCERNS]->(e:Entity) RETURN d.summary AS summary`: three warnings | `web/nl-check.js` runs `EXPLAIN` on a generated statement before anything else touches it, and counts as unknown only a name outside the graph model (`web/nl.js` `LABELS`, `TYPES`, `PROPERTIES`), since the engine also warns of a declared name no data uses yet. What `EXPLAIN` is silent about, the rule that nothing stored is undeclared catches on the copy (D13). | nl.txt |
| M10 | A statement the engine refuses applies nothing, whichever of its clauses is at fault: two sound `MERGE`s followed by one that breaks the graph type leave the store as it was. There are no transactions (01's R2), but one statement is all or nothing. It is not without trace, though: the engine ids its clauses took are spent. After a refused `CREATE` of a node, the next node is given a higher id than it would have been, and a refused relationship does the same to the next relationship. A second database given the same refused statement spends the same ids. | two `MERGE`s that fit the graph type, then `MERGE (m:Memory {id: 'oops'}) ON CREATE SET m.text = 'no kind'`: refused, no node stored, and the next node created is given id 5, not 0 | A generated change is one statement (the screen refuses a second), so on the store it happens whole or not at all. That is what lets the page offer one **Apply** for a change that stores a session, a message, entities and a memory. And a refused statement belongs in the log of what the store ran (`web/nl-check.js` `record`), replayed to be refused again: otherwise a replay numbers what comes next differently, and the copy is no longer the store. The console's own two refused samples are such statements. | nl.txt, browser.txt (a refused console sample, then Apply and Undo) |
| M11 | A second database in the same WASM instance (`new RelateDb()`), given the same statements with the same parameters in the same order, is the same store: the same nodes and relationships under the same engine ids, the same vectors to the last digit, the same graph type. "The same statements" means every statement that could write: the ones the engine refused (M10) and the ones that moved no counter (M12) among them. | replay the 18 statements of the team conversation into a new database and compare `id(n)`, `properties(n)`, `id(r)` and every `embedding` | The engine worker logs every statement that wrote to the store, or by its text could have, with its raw parameters and whether it was refused (`web/nl-check.js` `createGuard`). A scratch copy is that log replayed, and a generated statement runs there first. Nothing is taken on trust: before a change is tried, the copy must equal the store (nodes, relationships, engine ids, a fingerprint of each vector), and after it is applied the store must equal what the copy became (`settle`). Undo is the same replay without the last change, and because ids come out the same, what NVL holds stays valid. `lib/replay.mjs` cannot make the copy: it refuses temporal and vector properties. | nl.txt |
| M12 | The change counters are not the store. The engine counts a `SET` that writes the value already there: `SET e.kind = 'place'` on an entity whose kind is `place` reports `properties_set 1`, and so does `MERGE … ON MATCH SET` of the same value. And it counts nothing for a node created and deleted within one statement, `CREATE (e) WITH e DELETE e`, though that statement spends an engine id. | `MATCH (e:Entity {key: 'lisbon'}) SET e.kind = 'place'`, twice; `CREATE (e) WITH e DELETE e`, then create a node and read its id | Whether a second run of a change changes anything (ADR-0006) is judged by the copy's state before and after, never by the counters. Whether a statement goes into the log is decided by its text as well as its counters (`mayWrite`): one with a clause that can write is logged whatever it counted. The counters are compared once, beside the stores themselves: the store's must equal the copy's when a change is applied. | nl.txt |
| M13 | A statement whose last `MATCH` finds nothing returns no row, and what its earlier clauses wrote is kept. A memory stored in a slot nothing holds, by a statement that ends `WITH m MATCH (old:Memory {slot: m.slot}) WHERE old.current AND old.id <> m.id … RETURN m.id AS stored, old.id AS replaced`, is stored and returns nothing. | that statement with the slot `checkout rewrite/cache`: 0 rows, 1 node created | The preview and the vector step read what a change stored from the copy's changes, never from the returned rows (`web/nl-check.js` `write`: `stored`). | nl.txt |
| M14 | A memory stored without a vector can be given one by a later statement, `SET m.embedding = vector(…)`, and the vector index finds it from then on. | store a memory without `embedding`, search with a vector: not found; `SET` that vector; search again: found, score 1 | A generated change may not carry a vector, and that is checked two ways. The screen refuses a statement that names one (`vector(`, `.embedding`). The footprint refuses what the copy shows: a new memory that has a vector, and a stored memory whose vector was added, removed or replaced, which a view of the store shows as `embedded` and a fingerprint of the vector (so a name in backticks, which the screen cannot read, does not get one through). After a change is applied, the page gives the stored memory its vector with a statement of its own (`web/nl-check.js` `SET_VECTOR`), when it has one to give: the text's own from `data/embeddings.json`, or the embedding model's once that is loaded in the tab. The statement sets a vector only where there is none, so it too can run twice. Otherwise the memory is found by its words (D3). | nl.txt, browser.txt |
| M15 | `datetime()`, `date()`, `time()`, `localdatetime()`, `localtime()`, their `.transaction()`, `.statement()` and `.realtime()` forms, `.truncate('day')` with nothing to truncate, `timestamp()` and `rand()` read the clock or draw a number each time they run, so a statement that stores what one returned gives another store when replayed. A function name may be written in backticks, `` `rand`() ``. `randomUUID()` draws a new id each time as well. On Relate 1.2.0 it stopped the WASM engine instead (a Rust panic, `time not implemented on this platform`); 1.3.0 answers. | `RETURN randomUUID() AS id` on a scratch copy, and again on another | A generated statement runs on a scratch copy first, so a trap costs the copy and never the store, and the page says so. What is guaranteed does not rest on reading a statement for these names: the copy must equal the store before a change is tried, the store must equal what the copy became once it is applied, and Undo needs a replay of the whole log to be the store. On top of that, as an early refusal with a plain reason, the screen refuses a generated change that calls one of them (`web/nl-check.js` `replaysDifferently`, which reads backticked names too), and Undo is withheld while the log holds a console write that does, even one whose replay happens to match today. A console write that calls one stays possible, as before. | nl.txt |

## Library behaviours (NVL 2.0.0)

Example 01's findings about NVL (its V3–V8) hold here too: how it is bundled, that it renders in
headless Chromium, and that its `d3Force` layout is deterministic. These are this example's own.

| id | behaviour | how the example copes | pinned by |
|---|---|---|---|
| N1 | The canvas renderer writes a node's caption inside its circle, at a size that follows the node's, and cuts what does not fit. `captionAlign` moves the text within the circle, not outside it. `captionSize` takes whole numbers: with 1.5 the caption is not drawn at all. A relationship's caption runs along its line and is cut to the line's length. | A memory is a node large enough to hold two or three words (radius 30, an entity 34 to 49), and its `gist` is that short. The full text is in the tooltip, the inspector and the list. Nodes are kept small against the gap the layout leaves between them, so a relationship has room for its type. | not pinned (what NVL paints) |
| N2 | The default `forceDirected` layout spreads a graph of 15 nodes so widely that `fit` zooms out until NVL stops drawing captions. `d3Force` keeps the same graph compact. | `layout: 'd3Force'`, in the page and in the test alike. | not pinned (what NVL paints) |
| N3 | `fit(ids)` leaves a small graph in about half the panel, and jumps there. Nodes added to a running layout keep it moving after `onLayoutDone` has fired for the earlier ones. Any update to a node (its size, its `selected` flag) sets the layout moving again; `pinned: true` holds a node where it is. | `web/graph.js` has its own camera: `frame()` measures the graph from `getNodes()` and `tick()` eases `setZoomAndPan` towards it until it arrives, then leaves the camera alone until the graph next changes (or for good, once the visitor zooms, pans or drags). While a path is being lit every node is pinned, so a pulsing node does not push its neighbours. | browser.txt (every node inside the panel once the layout rests) |
| N4 | `addAndUpdateElementsInGraph` adds what is new and restyles what is there; `selected` draws a ring (and a glow on a relationship) in `styling.selectedBorderColor`, `disabled` greys an element out in `styling.disabledItemColor`. `getNodes()` and `getRelationships()` return each element with those flags as they were last set. `restart(options, true)` redraws with new styling and keeps positions. | The highlight is nothing but those two flags. `stats()` reads them back, and the browser section checks them against the store and the returned paths after every turn, and again after a theme change. | browser.txt |
| N5 | NVL draws to canvases (two of them) and adds no element per node, so no selector can find a node. Ids must be strings, unique across nodes and relationships. | Elements are `n<id>` and `r<id>` from the engine's integer ids. Hover and click come from NVL's interaction handlers, and the tooltip and inspector are the page's own HTML. | browser.txt |

| N6 | NVL works in device pixels. On a screen with a pixel ratio of 2, a node of size s is drawn with a radius of 2s layout units and the layout leaves twice the gap, so proportions hold; a layout point p lands on the screen at `(p - pan) * scale / ratio + centre`; and `fit` picks about the same `scale` whatever the ratio, which draws everything at half size. | Sizes are plain CSS pixels and never multiplied by the ratio. The camera's arithmetic carries it: a node's radius is `size * ratio` when measuring, and the fitting scale is multiplied by the ratio, so the graph is the same size on any screen. Measured at ratios 1 and 2: the same scale, 1.2 for five nodes and about 0.83 for fifteen. | browser.txt (at ratio 1) |
| N7 | With `layout: 'free'` NVL moves nothing: a node stays where `setNodePositions` puts it, in layout units (N6), and stays there when it is restyled, selected or disabled. A relationship from a node to itself is drawn as a small loop, and its caption is cut to the loop (`SUPE…`). | The Ontology tab's picture (`web/ontology-tab.js`) uses the free layout: `web/ontology.js` `picture` says where each circle goes, in CSS pixels, and the tab multiplies by the pixel ratio. Nothing moves unless the visitor drags it, so the camera is set once per picture (`web/graph.js` `frameOf`, shared with the Memory tab). The loop's full name is in its tooltip and in the detail under the picture. Seen at ratios 1 and 2: the same picture. | browser.txt (every circle inside the panel after each label is opened, at ratio 1) |
| N8 | A caption's size is the node's diameter divided by a step that `captionSize` picks (1, 2 or 3), and smaller again for a longer caption. A word too long for its line is broken with a hyphen, and what does not fit is cut with an ellipsis: at size 2 a seven-letter word breaks (`Messag-e`), at size 1 it fits. Two captions on a node are joined with a comma. | In the picture a label is one word at size 1, and a property's name is drawn at size 3, where the long ones break (`super-seded…`): the tooltip and the table under the picture have every name whole. How many nodes the store holds of each label is a line of text under the canvas, not a second caption. | not pinned (what NVL paints) |

## Library behaviours (Transformers.js 4.3.2, onnxruntime-web 1.31.0-dev)

The embedding model in the tab (`web/embed.worker.js`, D3). `run.sh` is offline and never loads the
model, so these are pinned by a check run by hand, online: `node harness/drive.mjs --smoke --live`.

| id | behaviour | how the example copes | pinned by |
|---|---|---|---|
| T1 | Transformers.js keeps every file it fetches in the Cache API, under one name for any page on the origin (`transformers-cache`), keyed by the file's Hub URL, and looks there before fetching. It does not check what it fetched against anything. | `env.cacheKey = 'ex03-models'` (ADR-0003). The worker fetches the model's four files itself, checks each against the sha256 pinned in `web/embed.js` `MODEL`, and only then puts it in that cache at the URL the library will ask for. The library finds all four there and fetches nothing. A file that does not match is refused and the page falls back to words. | `--live`: the only requests to another origin are the worker's four, and a second tab makes none |
| T2 | The library imports `onnxruntime-web/webgpu`, whose loader asks for the WebGPU-capable `.wasm` (27 to 28 MB), and by default loads the runtime's files from jsDelivr. Without cross-origin isolation, which GitHub Pages cannot provide (ADR-0002), there is no `SharedArrayBuffer` and so one thread. | `build.mjs` bundles the library with `onnxruntime-web/webgpu` aliased to `onnxruntime-web/wasm`, so the 14.3 MB `ort-wasm-simd-threaded.wasm` ships and nothing else is asked for. `env.backends.onnx.wasm.wasmPaths` is the page's own versioned directory, `numThreads` is 1, and the pipeline's `device` is `'wasm'`. One short text takes 10 to 50 ms. | `--live`: the runtime's files come from the site; browser.txt: the scripted page requests none of them |
| T3 | Given a `revision`, the pipeline still asks for `config.json` and `tokenizer_config.json` at `main` as well. | `env.remotePathTemplate` names the pinned revision outright, so every request the library makes is for a file the worker has already verified and cached. | `--live` (no request leaves the cache) |
| T4 | The npm packages `onnxruntime-web` and `onnxruntime-common` say `"license": "MIT"` and carry the notice in their source headers, but ship no licence file. | `data/LICENSE-onnxruntime.txt` is the MIT License with the copyright line of those headers (Microsoft Corporation), shipped next to the runtime; `build.mjs` checks its sha256. | the build |
| T5 | The model is dynamically quantised (q8), and its output depends on more than the text. In a batch, a text's vector shifts with its neighbours: a batch of 16 against one text at a time differs by up to 0.017 per component (a cosine of 0.994 between the two). And onnxruntime's native kernels (Transformers.js in Node) and its WebAssembly ones (the tab) differ by up to 0.03 per component for the same text. The WebAssembly build, on one thread, gives the same numbers every time. | Both `harness/embed.mjs` and the worker embed one text at a time, and `harness/embed.mjs` makes `data/embeddings.json` with the page's own worker in headless Chromium, not with the library's Node backend. A text then has the same vector in the file and in a visitor's tab. | `--live`: the tab's vectors for every text of the file differ from it by 0; `harness/embed.mjs --check` |

## Library behaviours (WebLLM 0.2.89)

The model that writes Cypher from English (`web/nl-model.js`, D12), in `?nl=live`. `run.sh` never
loads it, so L1, L2 and L4 are pinned by a check run by hand, on a machine with a GPU:
`node harness/nl-record.mjs --published` (or `--model <dir>`), which prints one line for each before it records.
Example 02 found the first three for its own models (its W1, W3, W4); they are re-verified here.

| id | behaviour | minimal repro | how the example copes | pinned by |
|---|---|---|---|---|
| L1 | WebLLM keeps what it fetches in the Cache API under fixed names, `webllm/config`, `webllm/model` and `webllm/wasm`, keyed by URL. Its `AppConfig` has no option to rename them. | load the model, then `await caches.keys()` | The one exception to this example's `ex03` prefix (ADR-0003; `site/README.md` lists it). The caches are keyed by URL, so another example on the origin that pinned the same file would share the download, which is harmless. The page's own names keep the prefix. | `harness/nl-record.mjs` (prints the names after loading) |
| L2 | WebLLM checks a `ModelRecord`'s `integrity` (SRI hashes of the model library, the chat config and the tokenizer files) before it uses each file. A file that does not match stops the load with `IntegrityError: Integrity verification failed for <url>`. A file with no hash given is not checked. | `CreateMLCEngine` with `integrity.model_lib` set to another hash | `web/nl-model.js` `MODEL_LIB` pins the model library's URL at a commit and its sha256, checked on every load. `PUBLISHED_MODEL` pins the weights' URL at a commit of their repository, with the hashes of their chat config and tokenizer, checked on every load; weights named by `?nl-model=`, for development, have none, and can only come from the page's own origin. | `harness/nl-record.mjs` (a wrong hash is refused) |
| L3 | The weights are 4-bit with 16-bit floats (`q4f16_1`), so they need a WebGPU adapter with `shader-f16`. Playwright's headless Chromium offers none: on macOS `navigator.gpu.requestAdapter()` resolves to null there, and example 02 met a software adapter without the feature (its W4). The system Chrome reaches the real GPU even headless (`channel: 'chrome'`). | `?nl=live&nl-model=models/x/` in Playwright's Chromium: the block says the browser cannot run the model | The page asks for an adapter with `shader-f16` before it offers to load anything, and without one says why and answers from the recordings. The regression run uses the recordings (`?test=1`); `harness/nl-record.mjs` uses the system Chrome, with a throwaway profile, so no earlier model's weights are served from a cache. | browser.txt (the fallback); `harness/nl-record.mjs` |
| L4 | A WebLLM model is weights and a WebGPU library compiled for one architecture and one quantisation. Fine-tuning changes the weights only, so fine-tuned weights run with the prebuilt library of their base model. WebLLM adds `resolve/main/` to a model URL that has no `/resolve/` in it, and inside a worker resolves a relative one against the origin, not the page. | load the fine-tuned weights with `Qwen2-0.5B-Instruct-q4f16_1_cs1k-webgpu.wasm` | Nothing is compiled here: `MODEL_LIB` is the library of Qwen2.5-Coder-0.5B-Instruct at `q4f16_1`, from the commit example 02 pins. The page makes the weights' URL absolute before handing it over. Requests are greedy (`temperature: 0`, `seed: 0`), so a prompt gets the reply it got when it was recorded. | `harness/nl-record.mjs` (it loads, and every prompt's hash is the Node section's) |

## Library behaviours (Ontology Graph Spec SDK 0.13.0)

The SDK that examples 01 and 02 read their ontologies with (ADR-0007), here in the harness only:
`harness/run.mjs` validates `data/agent-memory.ontology.json` through `lib/ogs.mjs` (D10). Example
01's Y1 (the SDK's YAML decoder) does not arise: the document is JSON.

| id | behaviour | minimal repro | how the example copes | pinned by |
|---|---|---|---|---|
| S1 | The decoder ignores a field the specification does not have (example 01's Y2): a misspelt `must_exist` decodes, and every validation set passes. | a property `{"type": "STRING", "requried": true}` | The SDK's own encoding of the document keeps only what it understood. The run compares it with the document as written, field by field, and lists what is missing with the reason (S2). Any other missing field fails the run as one the specification does not have. | ontology.txt |
| S2 | The encoder writes the long form and leaves out defaults: `label` becomes `labels.identifier`, `must_exist: true` an `EXISTS` constraint named `<property>_<Label>_exists`, and `vector.similarity_function: cosine`, the default, is dropped. | `GraphSpec.Json.encodeToString(GraphSpec.Json.decodeFromString(text))` | `web/ontology.js` reads the document as written and takes either form (`labelOf`, `constraintsOf`). The names the SDK gives the constraints it expands are not the engine's (M8), which is why the document writes `must_exist` short and names nothing but the uniqueness constraints. | ontology.txt (4 `label`, 19 `must_exist`, 1 default) |
| S3 | The `consistentSchema` validation set reports `missing_property_name` for every property that does not set `name`, though the specification makes `name` optional. | validate a document whose properties have no `name` with `Validations.consistentSchema` | Every property names itself (`"name": "kind"`), so the document passes all six sets. | ontology.txt |

## Design ids

The ids that carry a larger decision point to its ADR in [`docs/adr/`](../../docs/adr/README.md).

- **D1** (ADR-0017) The agent is scripted. A scenario file (`data/scenarios/*.json`, described in
  `data/SOURCE.md`) carries, per turn, what a model would have produced: the extraction for the
  user's message and the reply. `web/agent.js` runs the tools in between. A reply cites memories as
  `[[id]]`, and may cite only what its tool returned: `harness/run.mjs` fails on any other citation.
- **D2** (ADR-0016) The memory model follows Relate's cookbook recipes on agent memory, with these
  differences: one `:Memory` label with a `kind` (fact, decision, preference, note) instead of
  `:Fact` and `:Decision`, so that a graph type can declare every endpoint (01's R16); a `current`
  flag beside `supersededAt`; a `gist` of two or three words, which is what the graph draws; an
  explicit `id`; and a vector on each memory, typed by the graph type but not required (M1).
- **D3** (ADR-0017) The vectors are real: all-MiniLM-L6-v2, 8-bit quantised, 384 dimensions,
  mean-pooled and normalised (`web/embed.js` `MODEL` pins the revision and each file's sha256). The
  vector of every text the scripts use is in `data/embeddings.json`, made by `harness/embed.mjs`:
  each memory, each recalled question, each suggested message and the typed turns of the
  regression run. The page and the run read that file, so the scripted conversations load no
  model. A text the visitor types is embedded in the tab by the same model (`web/embed.worker.js`,
  T1 to T5), which is fetched the first time it is needed: 23 MB from the Hugging Face Hub and the
  15 MB runtime from the site, a few seconds on a fast connection, then cached. `?test=1` keeps
  the model off, and `?embed=off` or `?embed=live` overrides either way. Without a vector a text
  is stored and searched by its words, and the page says so. A vector hit needs a cosine of at
  least 0.2 (`RECALL_DEFAULTS.floor`, 0.6 on the engine's scale: M3): the model gives about 0 to
  unrelated sentences and 0.2 to 0.9 to a question and the memory that answers it. `probes.txt`
  prints pairs on both sides of that line.
- **D4** (ADR-0016) The store is in memory and rebuilt whenever a conversation starts or restarts.
  A new session is a divider in one conversation on one store. Typed turns go into a third session,
  "Your turn". Only messages that taught something are stored: a question leaves no `:Message`.
- **D5** (ADR-0015) The graph is drawn with NVL 2.0.0 (`web/graph.js`). An entity is a large node
  carrying its name, coloured by kind, and it grows with each current memory about it (up to
  five), so what the conversation keeps returning to stands out. A memory is a smaller node between
  the entities it is about, carrying its gist; a replaced memory is smaller and paler, with its
  gist in italics. Every relationship drawn carries its type: `ABOUT`, `SUPERSEDES`, `FROM`,
  `IN_SESSION`. Messages and sessions are provenance, hidden until asked for or until a highlighted
  path runs through them. `MENTIONS` relationships are stored and never drawn. A highlight is NVL's
  own `selected` and `disabled` (N4). Three things move: a new node grows in; the camera eases to
  keep the whole graph in view (N3, N6); a lit path is selected hop by hop, each node pulsing as
  the path reaches it. With `?test=1` or reduced motion, none of it is animated.
- **D6** (ADR-0017) The page draws only what the engine returns. The graph is `snapshot()` after
  each tool call. The highlight is the paths the tool's rows carry: a row the reply cites is
  selected, with the entities its memory is about; what the other rows touch is left as it is; the
  rest is disabled. The list ("What it knows") is read from the same snapshot.
- **D7** recall's ranking. Each search keeps 4; a memory's score is the sum of `1 / (60 + rank)`
  over the lists that found it; the best 4 are followed to their current versions; a memory reached
  through the graph scores half its seed's score per entity crossed, up to two entities away; the
  best path per memory wins and 8 rows come back. `via` says how each was reached: `search`,
  `update` (the current version of a hit that had been replaced) or `graph`. `by` says which
  search found the row's seed (`meaning`, `words` or both) and `similarity` is the seed's cosine
  with the question: the page's badge on each row ("meaning 0.40", "words", "graph").
- **D8** Typed turns have rules, not a model (`web/agent.js` `freeTurn`). Text that ends in a
  question mark or opens with a question word is a question: it goes to `connect` when it names two
  known entities and asks how they are linked, to `recall` otherwise, and on to `trace` when it
  asks for a source ("how do you know…"). Anything else is stored as a `note`, linked to the
  entities whose names it contains. The question or the note gets its vector as D3 says.
  `expected/typed.txt` has one of each, and a note and a question without a vector.
- **D9** (ADR-0015) The page follows the Relate brand kit v1.0 (`data/brand/README.txt`, supplied
  by the repository owner). Colours: navy, cyan, lime, blue, forest and white, declared in
  `web/style.css` as the kit's `relate-colors.json` gives them (`build.mjs` checks); dark is white
  on navy with cyan, light is navy on white with blue; surfaces and lines are navy stepped towards
  white, and the graph's two paler entity colours are blue and forest stepped the same way. The one
  colour outside the kit is `--danger`, for an engine error. Type: Public Sans (headings SemiBold,
  body Regular) and IBM Plex Mono for code, shipped from their fontsource packages. The logo is the
  supplied artwork, never retyped: white on navy, navy on white, 123px wide (the kit's minimum is
  120), with the kit's clear space. The favicon is the kit's. Archie, the mascot, appears once, in
  the empty memory, in the flair version on navy and the plain one on white. The "by Neo4j" lockup
  is not used.
- **D10** The memory model is also written down as a document of the Neo4j Ontology Graph
  Specification 1.1 (`data/agent-memory.ontology.json`; `data/SOURCE.md` says what it holds). It
  describes `web/memory.js` `SCHEMA` and adds what a schema cannot say: what each label, property
  and relationship type means, and the rules the engine does not enforce. `SCHEMA` stays what the
  engine is given. Example 02 derives its graph type from its ontology (ADR-0013); here the schema
  statements are themselves something the page shows and `expected/statements.cypher` pins, so
  they stay as written, and the run fails when the two stop agreeing: the graph type derived from
  the document (`web/ontology.js` `graphType`) must be the engine's own, byte for byte, and the
  engine's 55 constraints and two search indexes must be the ones the document lists (M8). The
  rules the engine does not enforce are held against every store the conversations build, after
  every turn (`expected/ontology.txt`). The harness validates the document through the
  specification's SDK and `lib/ogs.mjs`, as ADR-0007 has it (S1 to S3). The page reads the same
  file as written and does not ship the SDK: the document is fixed and already checked, and the
  SDK is 0.6 MB as example 02 ships it. What this repository adds to the document sits under
  `extensions.custom.relate-examples`, as the specification asks of custom data.
- **D11** The Ontology tab shows that document (`web/ontology-tab.js`), and everything it knows of
  it comes from `web/ontology.js`, which the harness calls too:
  - **The picture**, drawn with NVL in its free layout (N7, N8): a circle per label where the
    document's `display` puts it, a relationship per relationship type, and the properties of the
    label that is open on an arc on its far side from the others.
  - **Search** over names, aliases, allowed values and descriptions. Every word typed must be
    found, whole or as the beginning of a word, and what was found is left lit in the picture.
  - **One part's detail**: what the document says of it, what the engine enforces of it, and a
    link that lights the nodes or relationships it describes in the Memory tab. A node's
    inspector there links back to its label.
  - **The rules the engine does not enforce**: a property's allowed values and pattern, the
    number of relationships at each end, the document's five invariants, and that nothing stored
    is undeclared. Each is a statement that returns its violations, run when the visitor asks:
    a check is 18 statements, logged under the hood as `check`, which is why it does not run
    after every turn. A verdict is marked as of another store once the store changes. The
    console's last sample is a write the graph type accepts and two rules catch.
  - **The questions the document lists**, each run on the store when clicked (logged as `ask`).
    A parameter says which property it takes a value of, and the tab starts it on a value the
    store holds (`bind`): the document's example when the store has it, else the best-connected
    node.
  The tab only reads. Its statements go through the worker's `read` op.
- **D12** (ADR-0024) "Ask in English", in the console (`web/ask.js`). A small model fine-tuned for
  this one graph model (`web/nl-model.js`: Qwen2.5-Coder-0.5B-Instruct, 494M parameters, as 4-bit
  weights, about 290 MB) is given a card of what the store holds and the visitor's words, and
  replies with one Cypher statement or with `UNSUPPORTED` and a reason (`web/nl.js`). `?nl=`
  says where the reply comes from: `live` (the default, ADR-0025) offers the model, which loads
  from its published weights through WebLLM on WebGPU (L1 to L4) once the visitor asks, and
  answers the sample requests from the model's recorded replies until then and where it cannot
  run; `canned` (what `?test=1` means) replays the recordings and knows nothing else; `off`
  removes the block. Two switches,
  "Allow changes" and "Allow deleting", are what the model is told the visitor allows: the card's
  last line is `mode: read`, `read-write` or `read-write-delete`. `web/nl.js` is the file the
  model was trained and scored with, copied byte for byte (`out/nl.txt` prints its sha256): it is
  never adapted here, and what the page needs beside it is in `web/nl-model.js` and
  `web/nl-check.js`. The chat is untouched: the agent stays scripted (D1, D8).
- **D13** (ADR-0024) What a generated statement must pass (`web/nl-check.js`, run by the engine
  worker and by `harness/nl.mjs` alike). Everything it does, it does to a scratch copy first, a
  second database rebuilt by replaying the worker's log of the store's statements (M11). The log
  holds every statement that wrote or by its text could have, refused ones included (M10, M12).
  - **a read**: the screen (one statement, no clause that writes, no procedure call, no
    parameter), `EXPLAIN` (M9), and a run that moves no counter. One that passes is put in the
    console's box and run by the console's own `query()`, so the result table and the highlight
    are the console's. One that does not is shown in the block, read-only, with what stopped
    it: the box runs what it holds unchecked, so nothing refused goes there.
  - **a change**: the screen, which reads the text (one statement built from `MERGE`, only the
    three parameters the page supplies, no vector by name, no clock, random number or engine
    id: M15); the copy equal to the store; `EXPLAIN`; a run on the copy (M10); a change to
    something; every rule of `web/ontology.js` `writeRules` still standing, which is the 17
    rules of D11 and one more, that an entity's key is its name folded; the footprint
    (`web/nl.js` `footprint`, on what changed: at most one new memory, message and session,
    under the ids the page supplies, the memory without a vector; at most one node that was
    there changed, and nothing protected on it; at most one memory, message and session
    removed, and only when deleting is allowed; no relationship removed but one `ABOUT`); and a
    second run that leaves the copy as the first did (M12, ADR-0006).
  The screen is an early refusal. What is guaranteed are equalities between stores: the copy is
  the store before a change is tried, and the store is what the copy became after it is
  applied, engine ids and vector fingerprints included.
  The visitor sees the statement, what it would add, change and remove (a vector added, removed
  or replaced among them), and each check's result. **Apply** has the worker check it again on
  the store as it is by then, run it, and hold the store against the copy (`settle`). Should
  they differ, which a faithful log rules out, the change is on the store all the same: the
  page says it was applied and not as previewed, and from then on tries and undoes nothing. A
  preview made before anything else reached the store's log is made again instead of applied.
  The page then gives a stored memory its vector (M14). **Undo last change** rebuilds the store
  from the log without the last change. It is offered only when that change came from here, no
  earlier statement in the log reads a clock, and a replay of the whole log is the store, which
  the worker checks before it offers it. A refused statement after the change does not stand
  in the way: it changed nothing. A generated change takes the conversation's next sequence
  number when it stores the message that carries it, as a typed turn does, and gives it back
  when undone. The rule that nothing stored is undeclared is what stops a property or a label
  the graph type lets through (M9). The worker's `nlApply` runs nothing that has not just
  passed; its `query` op is the console and runs what the visitor types, as before, and its
  `read` op, which the Ontology tab uses unchecked, stops the page if a statement it ran moved
  a counter.
- **D14** (ADR-0024) The recorded replies (`data/nl-canned.json`) are the model's own, made by
  `harness/nl-record.mjs` from the page itself in the system Chrome, and never edited. The sample
  requests are in `harness/nl-samples.mjs`: per conversation four or five questions, three or
  four changes and one request to decline, each put to the model in all three modes on the store
  as the scripted conversation leaves it, so that the switches do what they would with the model
  loaded. Each reply is kept under the sha256 of the messages the model was given: the run fails
  when the page would no longer send that prompt, and the page says whether a reply answers
  exactly the prompt it would send now, or was recorded on a store the visitor has since
  changed. Each is marked `right`, `wrong` or `refused` (the checks stop it), judged by
  `harness/nl.mjs` against a reference statement written for the request: a read must return the
  reference's rows, and a change must leave the store the reference leaves, a memory's wording
  and the kind of a newly made entity aside. The samples were chosen from about 120 requests
  tried on the model, mostly ones it gets right, and keep three it does not on purpose: a change
  the checks stop (it gives `Tomás` the key `tomás`), a read they stop (it invents a property),
  and a correction that passes every check and is still wrong (it stores a new memory beside
  the one it should replace). The reference is not shown in the page. One note among the
  samples is applied, given its vector and undone by the run, so its text has a vector in
  `data/embeddings.json` (D3).
