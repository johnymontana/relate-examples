# 02 · Text2Cypher with an ontology, on real companies, in a browser tab

The browser and native checks run on Relate 1.7.0. The saved replies and evaluation scores
come from 1.3.0. Replay reconstructs the prompt version that each model saw and checks its
hash before using the reply. New requests use 1.7.0. See the [migration notes](../../docs/relate-1.6.md).

Ask a question about real companies, and a model writes two Cypher queries for it:
- one from the database's schema alone (labels, relationship types, property names and types);
- one grounded in an [Ontology Graph Spec](https://neo4j.com/docs/ontology-graph-spec/) 1.1 document
  that says what the data means: descriptions, aliases, vocabularies, rules and worked examples.

Relate 1.7.0, compiled to WebAssembly, loads a 15,176-node slice of Neo4j's companies2 demo
database into the tab and runs both queries. The page marks what the ontology's linter found in
each query, scores each answer against a reference query, and lists what the ontology changed. Each
difference opens the ontology entry behind it. Nothing runs on a server of ours.

The page has three views. **Ask** is the comparison. **Ontology** is the model itself: explore the
document beside the data it describes, check that it is true of that data, read it in six forms and
download it, and the data as a native Relate database file. **Evidence** is what the evaluation of
four hosted models and two in-browser ones measured on the 43 questions.

By default the answers are a hosted model's real replies, recorded (gpt-6.2-sol). With WebGPU, a
Qwen3.5 model in your browser writes them instead. With an OpenAI API key you paste, an OpenAI model
writes them, called from your tab (see "OpenAI with your own key").

Live: <https://johnymontana.github.io/relate-examples/02-wasm-text2cypher/> (deployed by the first
push to `main` that contains this example and passes CI).

The ids cited below are defined in [NOTES.md](NOTES.md):
- `P1`…: the Relate 1.7.0 behaviours this example pins;
- `Y`, `W`, `T`, `O` and `B`: the SDK's, WebLLM's, Transformers.js's, OpenAI's and Playwright's behaviours;
- `D3`…: its design decisions.

The larger decisions are ADRs in [`docs/adr/`](../../docs/adr/README.md):
- this example's own:
  - ADR-0019: a slice of companies2, no longer a port;
  - ADR-0020: the models (recorded answers, WebLLM with a focused prompt, OpenAI with the visitor's
    key);
  - ADR-0021: the ontology as a searched graph, with committed vectors and the same model in the tab;
  - ADR-0022: the store, built in memory from the document, behind a write guard;
  - ADR-0023: Relate's brand;
- the repository's, which it follows: ADR-0002 to ADR-0009, and ADR-0018.

```bash
./run.sh              # offline, three to seven minutes: the Node sections, the build, Chromium (recorded answers, then OpenAI against a local mock), native Relate; diffed against expected/
./run.sh --site       # build dist/ and serve it at http://127.0.0.1:8702/relate-examples/02-wasm-text2cypher/ as Pages would
./run.sh --llm-eval   # the in-browser models on the 43 questions, in your system Chrome (WebGPU; downloads 3.5 GB once); never diffed
./run.sh --update     # accept this run's output as expected/
```

## Using the page

The page has three views, **Ask**, **Ontology** and **Evidence**. A status line shows the store loading: about 8 to
9 seconds in headless Chromium for the whole load. The store answers as soon as the structured
tables are in, while the news chunks are still loading. A question can be asked before that: the Ask
box says the data is still loading, and the side waiting on it says so, with how far the load is (D3).

**Ask.**
- **A question.** Type one, pick one of the 10 suggested questions, or browse all 43.
- **A provider:**
  - **Recorded** (the default) replays gpt-6.2-sol's real answers. It answers only the 43 known
    questions. Typed text is matched to one ignoring case and trailing punctuation. Anything else
    disables Ask, and the page says why (D26).
  - **In your browser** runs Qwen3.5 2B or 4B through WebLLM. It needs WebGPU with 16-bit shaders
    and a one-time download. It answers any question, and its grounded side gets the focused prompt.
    A question of your own is embedded in the tab for retrieval, by the model the committed vectors
    were made with (D30). It is fetched the first time it is needed (24 MB), and the side shows the
    download.
  - **OpenAI** calls an OpenAI model from your tab with an API key you paste. It answers any
    question. The grounded side gets the whole ontology by default, or the focused prompt by a
    switch. The section "OpenAI with your own key" says what is sent, what it costs and what the
    page cannot protect (D33).
- **Inside the two prompts** (a button under the providers; each side's **Inside the prompt** opens
  it too, D41) teaches what grounding is made of. Both prompts side by side; the grounded one divided
  into its layers (structure, descriptions, aliases, vocabularies, shared labels and end counts,
  rules, worked examples), each with its name, a quiet colour, its estimated tokens and its share of
  the whole, as a bar, a list and the two texts, run by run. For the focused prompt it lists, by
  kind, what retrieval kept (given its meaning) and what it left with its structure only.
  - With a model in your browser or OpenAI, each layer but structure has a switch that changes the
    prompt the next ask sends: switch the worked examples off and ask again. The side's panel then
    says "without: worked examples", and so does the Ask box.
  - With the recorded answers the switches are shown disabled, and the dialog says why: the recording
    holds answers to the whole prompt only.
  - Where the evaluation measured a layer's absence (`data/eval/summary.txt`), its row says what
    leaving it out cost: gpt-6-luna answered 34 of 43 without the worked examples (41 with them), for
    example, and gpt-6.2-sol 43 (42). The token figures are the page's estimate, and it says so.
- **Ask** fills two columns as the ask goes: *schema only* and *grounded in the ontology*
  (grounded first: D3). Each column shows:
  - the prompt it got: its size by the page's estimate (which runs high), beside it, for a recorded
    answer, the prompt tokens OpenAI reported when it was recorded (D57), a bar of its layers, and
    what it left out, if anything;
  - the query, with the linter's findings marked in place;
  - whether it ran, and its rows (up to 50 drawn), as a table, as passages (news) or as a graph;
  - for a known question, whether it matches the reference answer.

  A query that searches the news says what text it searched for, and whether that text's vector
  came with the page or was made in this tab. Rows that carry a passage of news are drawn to be read:
  the article's title and date when the query returned them, the other columns as small labels, and
  an excerpt that opens to the whole passage. A switch over the rows shows them as a table or a graph
  instead (D31).

  **Graph** draws the result with NVL (D42). When the query returned nodes, relationships or paths,
  they are drawn. When it returned plain columns, the page finds the entities the rows name: a column
  that is a node type's key, a unique property or its caption (read from the query's own patterns),
  and an entity the query names by a literal or finds through a full-text search; it looks each
  one up in the store (a name shared by many nodes, such as a year, names none, and the picture says
  how many it matches) and reads the
  relationships between them, so every line is one the store holds. A result that names no entity
  (a count, a sum) says so, and why. Colours and captions are the ontology document's display
  settings, as on the Ontology view, so one entity looks the same on both sides; an entity both
  answers name is marked `A B`. Click a node, or pick it from the list under the picture, to see its
  properties, what it is linked to in the picture (each line's type, direction and other end), and
  its neighbours five at a time, most telling first: one of each kind of relationship before a second
  of any, the kinds it has fewest of first, each kind's best-connected neighbour first (P43; a
  company's chief executive and founders before the hundredth patent). The picture holds at most 60
  nodes and says when it is full. Every read goes through the engine's guard. The layout stays still: nothing moves unless
  you drag it. A caption is cut only where its neighbour is too close for it (the list and the node's
  panel have the whole name); on a phone a picture of up to 24 nodes is laid out in two columns under
  its centre, so each caption has half the width (D46). The wheel scrolls the page; hold ctrl or cmd with it, or use the plus and
  minus buttons, to zoom.

  When the grounded side used the focused prompt, a dialog lists what retrieval selected and why,
  and a line says what retrieval searched with: the question's words and its meaning, or its words
  alone, and why (no model in the tab, or it could not load).
- **What the ontology changed** lists the differences between the two answers, most telling first:
  outcome, rows, columns, direction, currency, vocabulary, names (D22). Each one opens the ontology
  entry behind it. When both answers match the reference, it says so first, and the ways the two
  queries were written differently follow as detail (D32).
- **About the data** says where the data comes from, as of when, and what it holds.
- **See how this question went for every model**, under a known question, opens the Evidence view on
  that question's row (D48).

**Ontology.** Where a visitor comes to understand the model, in three sections: **Explore**, the
document shown beside the data it describes (D36 to D40), **Checks**, whether the document is true
of that data (D50 to D53), and **Document**, the file itself (D54 to D56). Tabs under the view's heading
switch between them (the arrow keys too).

*Explore.*
- **The picture.** NVL draws the companies model from the document's own layout and colours. Each
  node type is sized by how many the store holds, and labelled under its circle, never broken inside
  a word. Every relationship type is named on its line, legible at the size that shows the whole
  model; one that starts and ends at the same node type (Organization's six) is named under that
  type's label, after ↻ (D40, V2). Where the picture is too small for every name at once, and on a
  phone, the open entry's lines and what is lit are named. On a phone the picture is drawn from the
  document's second layout, made for a tall screen. A legend says what every circle, line, ring, grey
  and mark means, and names the document's colour families. Clicking a type opens it. The open
  entry's types are ringed.
- **An entry** for every node type, relationship type, vocabulary, rule and worked example. An index
  lists them all, for the keyboard. An entry shows everything the document says:
  - for a node type: its description, aliases, reference, labels and key, its relationships, and a
    row per property (type, badges in words for key, required, unique and indexed, the values it must
    take, a pattern, a range, its own description);
  - for a relationship type: both ends, what it means, the direction rule a query writer must follow,
    and the count it declares per node at each end;
  - for a vocabulary, a rule or a worked example: its text and the elements it is about.

  Everything that names another element opens it.
- **Beside it, the store.** When an entry opens, Relate counts what the store in the tab holds of it
  (the engine's `profile` op, D37):
  - a node type's count;
  - per property, how many carry it, and its range (numbers and dates), its most common values with
    counts (short texts, booleans and vocabularies; a value `one_of` does not allow is flagged), or its
    length range (long texts), checked against the range the document records (those ranges were
    read from this slice, so the check shows the document still describes it; it is not a limit the
    data was held to, except where a range is a real bound such as a score of 0 to 100);
  - per relationship type, its count, and how many it has per node at each end (least, typical, most),
    set against the count the document declares.

  Each figure's query is a click away. Until the store has finished loading, the entry says so and
  how far it is. On the shipped data, every declared count and range holds and no value is flagged
  (`explore.txt`).
- **Search by meaning.** A search box over the ontology runs the focused prompt's retrieval through
  the engine (D19, D39). It lists what it found, each with why: a word it is called by, closeness in
  meaning with its score, or reached from a hit. The picture lights what was found and greys the
  rest. Five example searches have committed vectors, so they work with no model. A search of your
  own uses the embedding model in the tab when it can load (24 MB, once), and its words alone when
  it cannot; the page says which.
- **What each query used.** After an ask, **See what each query used, on the ontology** (on the Ask
  view, beside "What the ontology changed") lights the elements the two queries used, and so does
  every difference's link. Each type is marked `A` (the schema-only query), `B` (the grounded one),
  `!` where a query used it against the document's rules, and `R` where retrieval gave it to the
  focused prompt. A list beside the picture says what both queries used, what only one did, each use
  against the rules in the linter's words, and retrieval's selection with its scores (D38).

- **Its checks.** A node type, relationship type or vocabulary says how many of the document's rules
  can be checked on it, and, once the checks have run, whether they hold; its link opens them in
  Checks.

On first view, the Ontology Graph Spec SDK checks the document and reports what it found: nothing,
on the shipped document (D6, D28). **See the checks**, beside that line, opens the Checks section.

*Checks.* Is the document true of the data it claims to describe, and how do we know? Four parts:
1. **The document against the specification.** Each of the SDK's validation sets the run uses (core,
   labelled, consistent schema, mappable, bulk importable, well constrained, structured import), what
   it checks in a sentence and the names of its rules, and its result on the curated document and on
   the schema-only one, each issue linked to its element. Both pass every set. The schema-only document
   passes the two import sets only because it has no tables or mappings for them to check, and no set
   asks what an element means, so the sets cannot tell the two documents apart: the page says so (D50).
2. **The store against the document.** **Run the 251 checks** has Relate run the document's rules as
   queries on the store in this tab, a dozen at a time once the store has loaded, with a progress bar
   and a Stop button; nothing runs until asked, and nothing is written. Then tiles (checks, hold,
   broken, could not run), a sentence, and what each check can show (D51): **Relate enforces it** (181:
   the store's graph type and constraints come from the same document, so a write that broke the rule
   was refused), **describes this slice** (20: a range or count whose bounds are the slice's own least
   and greatest values, read from the data, so it cannot fail on it) and **tests the data** (50: what
   nothing holds the data to). By kind (types, required properties, keys, unique properties, allowed
   values, listed values in use, patterns, ranges, counts per node, relationship ends) and by element,
   each chart with its table. All 251 hold on the shipped data.
3. **What a broken rule looks like.** The store refuses writes, so three rules the document does not
   make, each one of its own made stricter, are checked on the same store by the same code: 238 of 398
   organizations have no stock symbol, 261 no CEO, 14 fewer than 1,000 employees, each with the first
   five and the query (D52). Each is labelled as an example, with what the document says instead.
4. **Every check**, grouped by node and relationship type: what it asserts, its element (a link that
   opens the entry in Explore), what it can show and why, the store's extent for a range or a count,
   its result, and the queries behind it. Filters by element, kind, standing and result; what no check
   can test is listed with the reason.

*Document.* For the reader who wants the artefact itself. Three parts:
1. **Read the document.** The file as YAML or JSON, in the form the SDK offers: *as written* (the file
   itself with its comments; as JSON, the same content converted by the page), *longhand* and *shorthand*
   (the SDK's own rewrite of the document, with constraints spelled out or folded into flags). A contents list
   of 51 parts (identity, every node type and relationship type, the tables, the mappings, the rules,
   vocabularies, ranges and worked examples) jumps to a part; the frame takes the keyboard and says which part
   it is reading; **Copy this text** copies the form shown. A form is drawn a slice at a time, its first
   lines at once and the rest just after, so a switch answers at once on a slow phone (D54). Keys, strings, numbers and comments are coloured by
   the page's own scanner. A panel says what the SDK really offers, with this document's numbers: its rewrite
   leaves out 51 values that equal its own defaults and changes nothing else, and its shorthand folds 13 node
   labels and no flag, because the document names all 59 of its constraints (D54).
2. **What people added.** The schema-only document against the curated one, by kind of addition (descriptions,
   other names, vocabularies, rules, worked examples, declared counts, shared labels, reference links, display
   settings, tables and mappings): how many each document holds (counted by the same code, so the schema-only
   document's zeros are counts), where each sits (by type of element, and under which node and relationship
   types, each a link to its entry), one example, and which layer of the grounded prompt it feeds. It is the
   difference the two prompts are built from, and links to "Inside the two prompts". Below, one node type or
   relationship type at a time, with its two versions side by side: what both say, a row per facet with each
   document's words or "nothing", and a row per property (D56).
3. **Take it away.** Five files, each made from the document in the tab: the YAML, the JSON, the model in the
   Aura Data Importer's format (which leaves out the rules, worked examples, vocabulary notes, ranges and
   display settings), the Relate graph type with its constraints and indexes (the statements the page builds
   its store with), and the schema-only document, each with what it is for (D55). A sixth item is the data
   itself as a Relate database file, `companies.rl` (61 MB), which the site's build made with native Relate
   from the same tables: the page says what it holds, its size, the snapshot it came from (with a link to
   `SOURCE.md`), its content digest (which the example's tests compute, so a download is checked by the
   counts and indexes `relate info` prints), and three commands for the relate CLI 1.7.0, the version, `relate info`
   and one of the page's reference queries opened `--read-only`, each with a Copy button. It is offered only
   when the build's manifest, `database.json`, says the file is there; a copy of the page built without it
   says so (D58).

**Evidence.** One ask is an anecdote; this view shows what the evaluation measured ("What the
evaluation showed"), so a sceptical reader can judge the claim (D47 to D49). It reads
`data/eval/evidence.json`, derived from `results.json`, fetched only when the view is first shown.
Six sections, each with its numbers as a table under its chart:
1. **Does grounding help, and how much?** Each model's right answers under each prompt, as a count
   of 43 and a share, the hosted models and the in-browser ones apart; a prompt a model was not asked
   says so, and why. Under it, for each lift, how many questions went wrong to right and how many
   right to wrong, with an exact McNemar p value.
2. **Where does it help?** Controls against traps for every model and prompt; then every tag with what
   it tests in a few words, for the four hosted models together (schema only against the whole
   ontology) or for any one model with every prompt it was asked.
3. **Which questions, exactly?** A grid of the 43 questions against the 14 cells, each mark a symbol
   (✓ right, ✗ wrong, ! did not run, – no query) with a spoken label. Over it, four lists read from
   the marks: the questions every hosted model got wrong with the schema alone, those a hosted model
   got wrong even when grounded, those grounding turned from right to wrong, and the traps every hosted
   model passed with the schema alone. Three orders. A question opens on the Ask view (with the recorded
   answers it is asked at once); a mark opens what that model wrote, the scorer's reason, the linter's
   findings and the same question's other cells. The arrow keys move in the grid; it scrolls inside its
   frame with its question column and heads in view.
4. **Which part of the ontology does the work?** The layer ablations for gpt-6.2-sol and gpt-6-luna,
   as the net change against the whole prompt, with the questions each one lost or gained. Each
   section ends with a link back to the contents.
5. **What does it cost?** Each question's prompt tokens under each prompt, as a strip; the focused
   prompt's saving set against its accuracy; what OpenAI billed (the whole prompt was mostly cached, the
   focused one not at all); and the retrieval the focused prompt rests on, on the questions and on the
   paraphrases.
6. **What are the limits?** All of them; each is also shown beside the numbers it qualifies.

On a screen at least 1240 pixels wide the contents stay under the page's header while the view
scrolls, with the section in view marked (D49).

**URL parameters.**
- `?test=1`: no animation, no pacing of recorded replies, no in-browser model and no embedding
  model. This is the browser test's mode.
- `?provider=recorded|browser|openai`: which provider asks. No key ever comes with the URL.
- `?view=ask|ontology|evidence`, with `?section=explore|checks|document` (the Ontology view's section), `?question=<question id>` (the Evidence view's row to show), and `?entry=<ref>` (`node:organization`, `property:organization.name`,
  `relationship:has-ceo`, `vocabulary:investment.series`, `guidance:names-are-exact`,
  `cookbook:parent-company`): which view and entry open.
- `?ask=<question id>` fills the Ask box and starts an ask when the selected provider is ready.

Outside test mode, the page keeps `ask`, `view`, `section`, `entry` and `question` in the URL. It stores only `ex02.theme`
and `ex02.model` in `localStorage`, and the embedding model's four files in the Cache API as
`ex02-models`, once it has needed them. A loaded language model stays in WebLLM's own caches (W1).
An OpenAI key is never stored: it stays in the tab's memory until Forget key or a reload.

## OpenAI with your own key

Choose **OpenAI** under "Answers from", paste an API key and press **Check the key** (ADR-0020, D33).

- **The check comes first.** The page asks OpenAI which models the key may use (GET `/v1/models`)
  before it sends anything else. A wrong key on the chat endpoint fails like a network error, so this
  is where it is caught (O4). The field is emptied as soon as the page has read it, whatever the
  check finds.
- **The model list** is the account's own, filtered to the chat models that write text. gpt-6.2-sol,
  gpt-6.2-astra, gpt-6.1-terra and gpt-6-luna come first when the account has them, and gpt-6.2-sol
  is chosen by default, because the recorded answers are its. The evaluation measured all four on the
  43 questions ("What the evaluation showed"), and the list marks them; a model it did not measure
  says so.
- **What is sent:** the question and the two prompts, with the key in the request's header, from
  your browser straight to `api.openai.com`. Nothing from the store is sent: the queries run in the
  tab. The request carries no cookie and no referrer, and follows no redirect.
- **What it costs:** each question is two requests, billed to the key's account. Before an ask the
  panel shows the page's estimate of each prompt (about 3,100 and 21,100 tokens, deliberately high);
  the recording was billed about 2,300 and 17,100 a question. After a reply, each side shows the usage
  OpenAI reported. Use a project key with a spend limit, and revoke it when you are done.
- **The key** is held in one variable in the tab's memory: never in `localStorage`,
  `sessionStorage`, IndexedDB, the Cache API, a cookie, the URL, the console, the page's HTML or
  state, or a message to a worker. **Forget key** drops it, with the model list and any request in
  flight; a reload drops it too. Every error message OpenAI sends back passes through `redactKey`, and a
  refused key's message is fixed text (O5). The key's field is a password field, so a browser's
  password manager may offer to save what you typed: decline.
- **A request** can be cancelled, shows its elapsed time while it waits, and is given up after
  120 seconds. Each failure says what it is and what to do: a refused key, no quota
  (`insufficient_quota`), a rate limit, a model that refuses the request's parameters, a refusal, a
  reply cut off at the token limit, the network or a blocked request, a timeout, a cancel. None of
  them is judged a wrong answer, and nothing is compared (D33).

**What the page cannot protect.** OpenAI's own advice is never to put an API key in code that runs
in a browser. The page has no server of its own (ADR-0002), so it cannot protect the key from:
- anything else running in its origin, `johnymontana.github.io`, which every other Pages site of the
  account shares (example 01's NOTES.md);
- browser extensions;
- a compromised script shipped with the page;
- your own devtools;
- your browser's password manager, which may offer to save what you typed in the field (decline).

If that is not acceptable, the recorded answers need no key. The page links to this list beside the
field.

**Checked.** `harness/openai.mjs` drives the built page offline, against a local server that answers
as `api.openai.com` does, with a fake key (`openai.txt`, below). Once, by hand, on 2026-11-27, it ran
against the real API with the owner's key and gpt-6-luna (`--live`, O6): the key was checked, and the
two known questions `customers-goldman-sachs` and `ceo-microsoft` were answered on both sides. The
grounded answers matched the reference on both; the schema-only answer missed the four customers stored as
`HAS_SUPPLIER` on the first and matched on the second. It cost about $0.002, and the key was found
nowhere the page keeps anything.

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
    queries;
  - under each node's `extensions.display`, its position and colour, and in its
    `custom.relate-examples` its theme, its caption (the property a drawn node is labelled by) and
    `tall`, its position on a picture taller than wide (a phone). The positions feed no prompt.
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
digest (D12). `web/conformance.js` turns every rule of the document into Cypher checks (D14, D50). None
of the 251 (245 rules and 6 lists whose every value must occur) is broken on the loaded store; the
Ontology view's Checks section runs them in the tab.

In the tab, the engine worker (`web/engine.js`, D25) holds two stores:
- the data store;
- the ontology as a graph, which only retrieval reaches (P32, ADR-0021).

The Ontology view's figures come from the data store too: the engine's `profile` op builds an
entry's statements from the document and runs each through the same guard as a generated query
(D37), and its `checks` op does the same with the document's rules, named by id (D50).

## How a question becomes two queries

`web/session.js` runs one ask. The Node harness and the page run the same module.

1. **Retrieval**, for the focused prompt only. `web/ontograph.js` searches the ontology store with
   the question's words and its vector, in one statement (P30). It keeps every alias match, adds the
   nearest elements by meaning, then hops to what each needs (D19). A known question's vector is
   committed; a question of one's own is embedded in the tab (`web/embedder.js`, D30). Without a
   vector, retrieval uses the words alone.
2. **Two prompts** (`web/prompts.js`, D16, D17). One instruction text leads every prompt: the task,
   the reply contract, and Relate 1.7.0's Cypher as a query writer needs it (P23 to P29). By the
   harness's deliberately high estimate:
   - *schema only*: about 3,100 tokens;
   - *grounded*, the whole document: about 21,100;
   - *focused*, the whole structure plus the meaning of the selected elements: about 6,000 (6,191 for `customers-goldman-sachs`).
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
5. **A vector**, when a reply names a `search_text`: its committed vector, or one made in the tab
   when the file lacks it, is bound as `$search_vector`, so the query can search the news by meaning
   (D17, D20, D30). Without one, the query is not run, and the page says why.
6. **The run**, on the data store, behind the guard (D24). A write is refused by the linter or by
   the engine's own plan (P34). A statement whose counters move anyway has the store rebuilt before
   its answer (P33). Rows come back with their column types, and vectors are summarised (P35).
7. **The score**, for a known question: the rows are compared by value with the reference query's
   (`web/score.js`, D18).
8. **The comparison**: `web/compare.js` `compareRuns` lists what differs between the two answers.

## What the evaluation showed

Every question was asked under each prompt. Each reply was linted, run on the store and scored
against the reference query. The results are in `data/eval/results.json` and `summary.txt`; the
page's Evidence view shows all of it, reply by reply, from `data/eval/evidence.json`
(`harness/evidence.mjs` derives it from `results.json`, and the run checks that it still does).
- The hosted models: `harness/llm-eval.mjs` asked four OpenAI models, gpt-6.2-sol, gpt-6.2-astra,
  gpt-6.1-terra and gpt-6-luna, on 2026-11-26 and 2026-11-27. The first evaluation (sol and luna,
  with the layer ablations, reruns included) cost about $2.2. The cells added on the second day cost
  $1.41 by the usage the API returned, at the prices in `harness/prices.mjs`: gpt-6.2-sol focused
  $0.45, gpt-6.2-astra schema $0.18 and grounded $0.68, gpt-6.1-terra $0.10. After retrieval's
  revision of 2026-11-27 (D19) the focused cells of sol and luna were asked again, the same day: the
  revision had changed 17 of the 43 focused prompts, and only those 34 requests were sent; the other
  26 questions were the same requests as before, answered from the cache with the same replies. That
  cost $0.20 ($0.19 and $0.01).
- The in-browser models: `harness/llm-eval-webllm.mjs` asked Qwen3.5 2B and 4B all 43 questions
  through the page, in the system Chrome with WebGPU (headless, Apple Metal), on 2026-11-27. Its rows
  were added to `results.json` with `llm-eval.mjs --import`. An ask runs both sides: the schema-only
  prompt, and the focused prompt on the grounded side, because the whole ontology does not fit these
  models' context (D16, D17). So the "focused" rows of the Qwen models are the page's grounded side.
  An ask took 70 seconds on average for 2B and 90 for 4B, both sides, so about 50 and 64 minutes
  of asking. Nothing was left out. After retrieval's revision, the same day and on the same machine,
  both models were asked all 43 again and their focused rows were replaced
  (`llm-eval-webllm.mjs --variants focused`). The schema-only side was asked too, as every ask on the
  page does, and gave the same 43 replies as the first run (W7), so its rows were kept. That run took 24
  and 35 seconds an ask.

Correct answers, of 43 (controls of 15, then traps of 28). "Prompt" is the mean prompt size in
tokens as the model's own tokenizer or API counted it:

| | schema only | grounded (whole ontology) | focused |
|---|---|---|---|
| prompt | about 2,330 (2,358 for Qwen) | about 17,090 | about 5,010 (5,210 for Qwen) |
| gpt-6.2-sol | 33 (14, 19) | 42 (14, 28) | 43 (15, 28) |
| gpt-6.2-astra | 35 (15, 20) | 43 (15, 28) | - |
| gpt-6.1-terra | 30 (15, 15) | 43 (15, 28) | - |
| gpt-6-luna | 28 (14, 14) | 41 (15, 26) | 42 (15, 27) |
| Qwen3.5 4B | 7 (5, 2) | not asked | 24 (10, 14) |
| Qwen3.5 2B | 0 (0, 0) | not asked | 6 (2, 4) |

The layer ablations (the grounded prompt with one layer left out) were run for sol and luna only;
`summary.txt` has them.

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
- **The ontology lifts every hosted model, and the lift is on the traps.** From the schema alone to
  the whole ontology, sol went from 33 to 42, astra from 35 to 43, terra from 30 to 43 and luna
  from 28 to 41. With the schema alone the models pass 14 to 20 of the 28 traps and, apart from
  one control each for sol and luna, every control. With the whole ontology the three larger models
  pass all 28 traps, and luna 26.
  - Seven questions are wrong for all four hosted models with the schema alone, and right for sol,
    astra and terra with the ontology: `customers-goldman-sachs`, `competitors-count-microsoft`,
    `partners-nike`, `ticker-ba-nyse`, `listed-tokyo`, `naics-sector-of-513210` and
    `patents-count-microsoft`. Three are one-way or direction questions, two are spelled values, and
    the others are the NAICS sector and the patent count.
  - Read against the replies, `naics-sector-of-513210` is not a direction fix: the schema-only reply
    walked `BROADER` the right way and picked the sector by the shape of its code, where the
    ontology says a sector is level 1.
- **Grounding broke nothing for sol, astra and terra; for luna, one question, with the whole
  ontology and with the focused prompt.** luna's schema-only reply to `ceo-costco` was right and its
  grounded and focused replies were wrong: they match the exact name 'Costco', which the guidance
  warns against.
- **Not every miss is the ontology's.** `word-bank-count` is a control. sol gets it wrong with the
  whole ontology, and with three of the layer ablations and with the schema alone, for a reason
  unrelated to the ontology: the replies write `\b` in a Cypher string, where it is a backspace,
  and count 0. The cells that pass wrote a full-text `SEARCH`, or a pattern that avoids or escapes
  `\b` (luna's grounded reply escapes it). sol's 42 of 43 grounded is this one miss. luna misses
  it another way, with the schema alone and in four of the ablations: `CONTAINS 'Bank'` also counts
  names where it is part of a longer word (SoftBank Group, DekaBank), 30 or 34 against 27.
- **The focused prompt cost the hosted models no accuracy here, and saves about 70% of the
  prompt.** At about 5,010 tokens against 17,090 (71% fewer), sol went from 42 to 43 and luna from 41
  to 42. luna's one focused miss is `ceo-costco`; its grounded misses are `revenue-over-300-billion`
  and `ceo-costco`. One run per cell: a difference of one or two is within noise.
  - Before retrieval's revision, luna's focused cell was 40: on the 17 prompts the revision changed,
    `grants-energy-department` and `revenue-2020-microsoft` went from wrong to right, and nothing
    went the other way. sol's stayed at 43. On the 26 prompts it did not change, the replies were
    the same.
  - The saving is in tokens, not in this table's dollars. The full prompt is the same for every
    question, and the API reported 97.6% of those prompt tokens as cached (sol: 716,940 of 734,889).
    The focused prompt changes with the question, and none of its tokens were cached. So sol's
    focused cell cost $0.46 and its grounded cell $0.14. The Ask view shows no price; the Evidence
    view shows what each evaluated cell was billed.
- **Qwen3.5 4B with the focused prompt gets 24 of 43; with the schema alone, 7.** It passes 10 of
  the 15 controls and 14 of the 28 traps. By tag, it gets all 3 one-way questions, both head-office
  and both yearly-revenue questions, 1 of 6 direction questions, 1 of 4 money questions and neither
  citations question. The focused prompt turned 19 wrong answers right and 2 right ones wrong
  (`chain-above-youtube`, which then did not parse, and `headcount-top-three`). Of its 43 focused
  replies, 34 ran. Of the 9 that did not, 8 were refused by Relate's parser or planner (for example
  `ORDER BY` on an aggregate, `IN` on a map, an unexpected `WHERE`, a variable used out of its
  scope), and one used `$search_vector` without a `search_text`. Of the 10 that ran and were wrong,
  7 returned no rows where the answer has some. Its misses include 5 controls: `ceo-of-two`,
  `shared-board-apple-disney`, `boards-three-or-more`, `headcount-top-three` and
  `news-toyota-rivals-batteries`.
  - Before retrieval's revision it got 25. On the 17 prompts the revision changed, one answer went
    from right to wrong: `grants-energy-department`, where it now matches the funding round's series
    as 'grant' and the stored value is 'Grant'. `Investment.series` is the one reference element
    retrieval does not select for that question, before the revision and after. One more stayed
    wrong but no longer ran (`funding-total-alibaba`). On the 26 prompts the revision did not change,
    every reply was the same as in the first run, and so was every schema-only reply: on this
    machine, the model's greedy decoding repeated itself exactly (W7).
- **Qwen3.5 2B can hardly write a query that runs here.** With the schema alone, none of its 43 is
  right, 10 replies were cut off at the 512-token limit, 29 did not parse or plan and 4 ran and were wrong.
  With the focused prompt, 6 are right (`ceo-microsoft`, `board-size-ibm`, `successor-merrill-lynch`,
  `head-office-meta`, `head-office-ups`, `revenue-2020-microsoft`), 25 did not parse or plan and 12
  ran and were wrong. Before retrieval's revision it got 5, and 24 of its focused replies ran: on the
  17 prompts the revision changed, `revenue-2020-microsoft` went from wrong to right (the reply now
  returns the currency beside the figure), and 6 replies that had run no longer parsed or planned.
  The page's
  default model, then, is a demonstration of the path (a model in the tab, a prompt that fits,
  retrieval, scoring), not a Text2Cypher tool for this store.
- **Retrieval** (`retrieval.txt`, ADR-0021). The selection held 216 of the 217 elements the
  reference queries use, at 25.9 elements a question. The alias match alone held 215 (99.1%) at
  19.9: on these questions, which are worded close to the ontology, it did nearly all the work.
  These are the figures after retrieval's revision of 2026-11-27 (D19), and every focused row above
  answered the prompt it builds: the Evidence view checks each focused reply's prompt against
  today's by its hash. Before the revision the selection held the same 216 at 24.8 elements. On
  ten paraphrases worded away from it (`data/paraphrases.json`), the alias match alone found 20 of
  49 elements, and the vector search and the combination 46. That is where the vector stage earns
  its place.
- **For sol, no single layer is the one that matters. For luna, the cookbook matters.** sol is at
  the ceiling: leaving out a layer cost it nothing (it gained one question, `word-bank-count`, in
  three of the ablations), because the layers repeat each other. luna was 7 questions down, net,
  without the cookbook (34, against 41: 9 lost and 2 gained), and 3 or fewer without any other
  layer. These are net changes: a question that flips for a reason unrelated to the layer, as
  `word-bank-count` does, moves a count either way.
- **The lift, paired.** Counting the same 43 questions under the two prompts, the Evidence view
  gives for each model how many went from wrong to right and how many from right to wrong, with an
  exact two-sided McNemar p value. With one run per cell it is a guide to what stands out from
  noise, not a proof.
- **What luna still gets wrong when told.** On `revenue-over-300-billion` it reads the yearly
  `AnnualRevenue` figures instead of the headline revenue; on `ceo-costco`, see above.
- **No question is wrong in every cell.** The questions that a hosted model gets wrong with the
  whole ontology or the focused prompt are `revenue-over-300-billion` (luna's grounded cell),
  `word-bank-count` (sol's grounded cell) and `ceo-costco` (luna's grounded and focused cells), each
  in one or two of the six hosted cells with the whole ontology or the focused prompt. Counting the
  layer ablations, `word-bank-count` fails in the most cells, 10 of the 22 hosted ones, and
  `grants-energy-department` in 9. The Qwen models' misses are
  listed in `results.json`; they are many and different, and this section does not read them one by
  one.

The limits, plainly:
- There is one run per cell. The hosted models were asked without a seed; the in-browser models decode greedily with seed 0, so asking again on the same machine repeats their replies (NOTES W7) and a difference for them shows how much the prompt matters, not chance. Differences of one or two questions are within noise.
- The in-browser runs depend on the GPU and the browser (W4, W6). Each cell is one run, on one
  machine, with the repetition penalty and the 512-token limit the page uses. A reply cut off at the
  limit counts as wrong in these tables (the page shows it as not scored): 11 replies, 10 of them
  2B's schema-only ones. The prompt sizes of the Qwen rows are the model's tokenizer's count, the hosted ones
  OpenAI's.
- The hosted and in-browser models were not given the same task: the hosted models answer under
  strict Structured Outputs, the Qwen models under WebLLM's JSON-schema constraint (W2), and the
  Qwen models got the focused prompt only, since the whole ontology does not fit their context. So
  the Qwen rows say how small models do on this page, not how they compare to the hosted models
  at equal footing.
- The people who wrote the ontology also wrote the questions, the reference queries and the scorer,
  and repaired them on these same questions. After the first run, the scorer, three reference
  queries, the instructions and retrieval were repaired. With the first, too strict scorer, the
  figures were 27 and 31 for sol, 23 and 35 for luna. Reading the questions again found:
  - four "traps" were controls;
  - the document stated three answers outright.

  Those were retagged and taken out of the document, and the questions moved to cases it does not
  state. The citation guidance was also added during the evaluation, next to the questions that
  need it. Everything after the repair was re-run, the cells added on 2026-11-27 included.
- Several traps are a cookbook entry's pattern with another entity (D23). They measure how well the
  document's examples transfer, which is what a cookbook is for.
- Some traps are weak. 12 of the 28 were answered right by all four hosted models with the schema
  alone, so for those models they cannot show what grounding adds; among them
  `chain-above-youtube`, `predecessor-yum` and `successor-merrill-lynch` (the Evidence view lists the
  twelve). A directed `HAS_COMPETITOR` passes `news-toyota-rivals-batteries` by luck.
- The schema-only baseline is names and types by design, with no sampled values (D16). Many
  Text2Cypher tools also show a sample of each low-cardinality property's values. That alone would
  likely close several vocabulary and alias traps. This comparison does not say how much of the
  ontology's gain a value-sampling schema would keep.
- Nothing here says why one model does better than another: the cells show what happened, and the
  differences between the models (size, training, reasoning) were not varied.

`run.sh` never asks a model. It replays the recording of gpt-6.2-sol through the page's own checks
and pins every outcome. It checks `results.json` only for consistency (D21).

## `run.sh`

| Mode | Does |
|---|---|
| *(none)* | Offline: the Node sections, `npm run build` (the database file included), then the browser section, then the native section; diffs `out/` against `expected/`. |
| `--update` | Rewrites `expected/` from this run. Read the diff first, and classify every change. |
| `--site` | `npm run build`, then serves `dist/` at `/relate-examples/02-wasm-text2cypher/` as GitHub Pages does (`lib/serve.mjs`; `EX02_PORT`, default 8702). |
| `--llm-eval` | `npm run build`, then `harness/llm-eval-webllm.mjs --model all` in the system Chrome, with its own profile in `.cache/ex02/chrome/`. Prints a summary and writes `out/llm/<model>.txt`; never diffed. |

**`EXAMPLES_REQUIRE` keys.** Without a key, a missing piece prints `SKIP:` with the fix and exits 0.
When `EXAMPLES_REQUIRE` names the key, it fails instead (CI names all three).

| Key | Needs | Without it |
|---|---|---|
| `wasm` | Node 20+, the Relate bundle reporting 1.7.0, every npm package at its pin | the whole example SKIPs |
| `browser` | Playwright's Chromium (and `openssl`, for the OpenAI section's local certificate), and a build that shipped the database file (it needs the binding below) | the browser and OpenAI sections are skipped (a note on stderr) |
| `native` | uv with the project env's `relate-db` 1.7.0 (`uv sync`), and the relate CLI 1.7.0 on `PATH` | the native section is skipped (a note on stderr) |

A binding or a CLI of another version fails the run. When the native section can run, the build must
ship the database file (`run.sh` adds `native` to `EXAMPLES_REQUIRE` for it); otherwise it ships none
and says so in `out/build.err`.

### What the run checks

| File | From | What |
|---|---|---|
| `probes.txt` | `harness/probes.mjs` | P1, P2, P4, P5, P7 and P9, each a minimal repro on Relate 1.7.0 WASM. |
| `document.txt` | `harness/document.mjs` | The curated document: the published JSON Schema, every SDK set with no issue, its round trips (what the Aura format loses, printed: Y5), the document against `data/tables/` cell by cell, its meaning counted, and Y4, Y7 and Y11. |
| `conformance.txt` | `harness/conformance.mjs` | `web/conformance.js` on a fixture that keeps some rules of every kind (ranges included, with their extents) and breaks others: each check finds exactly the violations written into it. |
| `ddl.cypher`, `store.txt` | `harness/store.mjs` | The store on WASM: the statements in load order; `web/csv.js`; the graph type read back; every table against the manifest; the content digest and the changes it must see; the writes the graph type refuses (P3, P10); a load that stops or repeats; what the plan refuses. |
| `store-checks.txt` | `harness/store-checks.mjs` | The loaded store against its document: every rule of `web/conformance.js` (245, none broken; a range's or a count's extent under it) and the 6 lists' coverage, every element the meaning names, every cookbook query (a row each, nothing written), and P11 to P20 and P39. It also writes `out/store-checks.json` (not diffed), every result, for the checks section. |
| `docview.txt`, `docview.json` | `harness/docview.mjs` | The Ontology view's Document section without a browser (D54 to D56): the six forms (`web/docforms.js`: the file, its content as JSON, the SDK's longhand and shorthand in YAML and in JSON), each parsing to the same document; what the SDK's rewrite left out (51 values equal to its defaults, none added or changed) and what its shorthand folded, read back through the SDK; the highlighter joined again equal to every line, with as many key pieces as the value has keys; the 51 parts located in each form, on the line that names each, in order, their lengths adding up; the five downloads (bytes and sha-256; the YAML and schema-only document equal the committed files; the Relate script equal to the statements of `ddl.cypher` and, run statement by statement on a fresh store, giving the graph type the document derives; the Aura file the SDK's export); every kind of addition counted in both documents (`web/curation.js`) against counts made another way, and all 43 node and relationship types compared with their twins (same structure, nothing else in the schema-only document). It writes `out/docview.json` (not diffed) for the browser section. |
| `checks.txt` | `harness/checks.mjs` | The Ontology view's Checks section without a browser (D50 to D53): the SDK's sets on both documents, each with its rules (Y12), and what the comparison found; a broken copy's issues each linked to an entry; every check through the engine's `checks` op, batch by batch (one asked while the store loads waits), each result equal to `store-checks.json`'s, none refused, nothing written, and the requests the op refuses; the totals, standings, kinds and elements the section shows, every range and count with its standing and why, what each Explore entry says it has; the three what-if rules with their violations. It also writes `out/checks.json` (not diffed) for the browser section. |
| `introspect.txt` | `harness/introspect.mjs --check` | `data/companies.schema.json` equal to what the engine's catalogue says; the data against it; the curated document's structure equal to it; what the curated document adds, by layer; Y6, Y8, Y9 and Y10. |
| `embeddings.txt` | `harness/embed.mjs --check` | Every text searched by meaning (the Ontology view's example searches included) has its vector in `data/embeddings.json`, made with the pinned model and rounding, and every vector has its text (D20). |
| `prompt-schema-only.txt`, `prompt-grounded.txt`, `prompt-focused.txt`, `prompts.txt` | `harness/prompts.mjs` | The three prompts as sent; sizes per variant and layer against an 8k context; that a layer switched off removes exactly its segments, and that the grounded prompt's structure is the schema-only prompt; the reply schema; every statement the instructions make about Relate's Cypher, run (P23 to P29). |
| `questions.txt`, `questions-rows.json` | `harness/questions.mjs` | The 43 questions' shape and tags; every element reference resolved and equal to what its reference query uses; every reference query's rows on the store; `web/score.js` on edge cases, altered results and real wrong and right queries (D18). |
| `lint.txt` | `harness/lint.mjs` | Every rule of `web/lint.js` on fixtures it must flag and must leave alone, `EXPLAIN` as a finding, the 16 cookbook queries unflagged, and `compareRuns` on query pairs run on the store (D22). |
| `retrieval.txt` | `harness/retrieval.mjs` | The ontology store; a probe of the two searches (P28 to P30); for every question, what retrieval selects and why; the recall and size of the alias match alone, the vector search alone and the combination, on the questions and on `data/paraphrases.json` (D19). It also writes `out/retrieval.json` (not diffed), the totals and each question's focused prompt (its sha256 and size), for the evidence section. |
| `recorded.txt` | `harness/recorded.mjs` | The recording replayed with the original version of each prompt (a stale one fails the run, saying how to re-record); every reply linted, run and scored; what `compareRuns` reports; `data/eval/results.json` checked for consistency; OpenAI's error replies intercepted, with no key kept (O4, O5) (D21). |
| `evidence.txt` | `harness/evidence.mjs --check` | `data/eval/evidence.json` equal, byte for byte, to what `results.json`, `questions.json` and retrieval's totals give; every cell's counts, mean prompt tokens and cost equal `results.json`'s own aggregates, its counts by tag too; one token count per kind of model; how many of each cell's replies answered the prompt built now, by its hash (or its size, for a row recorded without one); then every number and verdict the Evidence view shows, from `web/evidence.js`: accuracy with the paired counts and McNemar p (recounted from `results.json`), controls and traps, every tag for every choice of whose answers, the grid's marks, groups and orders, the ablations with the questions each moved, the prompts' tokens, the saving, what was billed, retrieval, and the limits (D47 to D49). It also writes `out/evidence-view.json` (not diffed) for the browser section. |
| `session.txt` | `harness/session.mjs` | `web/engine.js` served on a MessageChannel to `web/engine-client.js`: the protocol, a query answered while the chunks load, the transfer form of rows (P35); 30 write shapes refused and six reads passed, with the store's digest unchanged, and the counters on their own (P33, P34, D24); every recorded question asked through `web/session.js`; every ordinary failure a stated outcome, and a reply with nothing to judge (a refusal, a reply cut off, a provider error, a timeout, a cancel) not judged and not compared (D33); where a vector came from (made in the tab, or none and why: D30); a gold result that failed not kept; a worker that traps or times out replaced (D25). It also writes `out/session-asks.json` (not diffed) for the browser section. |
| `openai.txt` | `harness/openai.mjs` | The OpenAI provider on the built page, in Chromium, with a fake key. Chromium reaches `api.openai.com` at a local HTTPS server (a host-resolver rule and a certificate openssl makes in `work/`), so its own CORS checks apply, preflight included (B1); every other host resolves to nothing. Checks the CSP (`api.openai.com` allowed, another origin blocked); the key check first, a refused key, the account's models filtered and ordered, gpt-6.2-sol chosen, a model the list lacks refused; one full ask, each request's URL, headers and body (the side's prompt and the question, the strict reply schema, `max_completion_tokens`, `reasoning_effort`, no `temperature`, `top_p` or `seed`, nothing from the store), the usage drawn; the focused switch; a layer switched off in the dialog, the next grounded request's system message equal to the prompt the harness builds without that layer, byte for byte; each failure with its words and advice, never judged, including a chat request refused without CORS headers (O4) and a timeout (Playwright's clock); Cancel, Forget key with a request in flight, a reload, and a redirect that must not be followed. After each step, the failures and Cancel included, the key must be in no storage (the origin private file system too), URL, console message, HTML, field, page state or message the page posts to a worker; the report is searched too before it is written. A worker's own console is not watched. |
| `ask-view.txt` | `harness/ask-view.mjs` | The Ask view's two additions without a browser (D41, D42). Inside the two prompts: each part of the schema-only, grounded and focused prompts with its tokens and share; every division joined again is the prompt the session sends; each layer switched off removes exactly its segments, and the session sends that prompt for a choice with those layers; every meaning layer off is the schema-only prompt; what a focused prompt kept; the layer ablations read from `data/eval/summary.txt`, each count checked against `results.json`. A result as a graph: `web/lint.js` `shape` on fixtures; nodes, relationships and paths drawn as returned; every recorded answer's picture (its entities, the relationships between them, what both sides name, or why it names nothing), every node keyed by its type's key in its display colour, every relationship drawn counted again in the store (P37), and every relationship each expansion adds; a node's first neighbours, one of each kind of relationship in order of how few it has, each kind's best-connected first, counted another way (P43); an entity found only through a full-text `SEARCH` drawn; a caption with several values counted per value, none cut short by a common one (D43); a node's neighbours five at a time up to the limit; every read through the engine's guarded query. It also writes `out/ask-view.json` (not diffed) for the browser section. |
| `explore.txt` | `harness/explore.mjs` | The Ontology view's Explore section without a browser (D36 to D39): all 95 entries of `web/ontology.js`, every element each names opening an entry, the direction rules and declared end counts; the engine's `profile` op through a MessageChannel, asked while the store loads (it waits) and on every node type, relationship type and vocabulary, each figure printed and checked against the manifest's counts, the KEY and EXISTS constraints, `one_of`, the declared ranges and end counts (P36), and every vocabulary value counted again by a statement of its own (D44); `web/uses.js` on every gold query (exactly the elements `data/questions.json` lists, none against the rules) and on the recording; the five example searches through `retrieve`, with their committed vectors and by their words alone, and a far-worded question by its words. It also writes `out/explore.json` (not diffed) for the browser section. |
| `browser.txt` | `harness/drive.mjs` | The built page in headless Chromium, from `dist/` at the Pages sub-path with its production CSP, under `?test=1` with the recorded answers. Checks the boot with no console error or CSP violation, and every request to the page's own origin; and, in a context of its own with the tables held back, the first seconds: the Ask box saying the data is loading, and an ask made then saying it waits for it, then running. Checks the store's counts against the manifest. Asks all 43 questions, and checks each side's query, rows, verdict and differences against `session-asks.json`, in the state and in the DOM, and each side's prompt tokens as OpenAI reported them in the recording, beside the page's estimate: rows that carry a passage drawn as passages, field by field (D31), the search note with a committed vector, and "both match" leading where both answers are right (D32). Exercises a chip, the Ask box, a typed known question, a question the recording lacks, each side's "Inside the prompt" (its text the prompt it was sent) and the retrieval dialog, a question of one's own retrieved by its words (the embedding model is off under `?test=1`, and the side says so), and the passages switched to a table and back. Checks inside the two prompts against `out/ask-view.json`: the parts with their tokens and shares, the recording's switches disabled with the reason, each layer's measured cost as `summary.txt` has it, a live provider's switch changing the next prompt (and the Ask box saying so), a side saying what its prompt left out, and the focused prompt's kept and left; and results drawn as graphs on six questions (every node, caption, colour, relationship, note and reason, the `A B` marks, the keyboard list, and that no two captions overlap, none is cut to a few letters and none leaves the panel, at the desktop's width and at 390 pixels, with no stray `null` printed), a node opened from the list with its neighbours shown and its panel listing what it is linked to, and both at 390 pixels wide (two columns, no caption cut under 120 pixels). Checks the Ontology view, with NVL holding all 17 node types and 26 relationship types inside its panel, a clean SDK check, and entries opened from differences with what the ask's queries used lit. Checks the Explore section against `out/explore.json`: every label whole under its circle, every relationship type named on its line or, a loop, under its node type's label, and no label or name over another, over another type's circle or outside the panel (with Organization open, for every example search and two asks' uses, and on a phone with Person open), no two circles touching (at 1280 and at 390 pixels), the legend, every node type, relationship type and vocabulary opened with the figures the visitor reads (counts, how many carry each property, ranges, values, checks, the queries behind them, both ends) equal to the harness's, a property opening its holder marked, a rule and a worked example opening their elements, every example search grouped and lit as the harness found it, a typed search by its words alone under `?test=1`, what each query of two asks used from the Ask view's action (groups, uses against the rules, the marks on the picture, a loop's mark on its node type's label), the focused prompt's retrieval with its scores, and the picture at 390 pixels wide. Checks the Checks section against `out/checks.json`: an Explore entry's count of its checks, the section tabs from the keyboard, nothing run until asked, the SDK's sets and findings, a run through the engine with its progress and no write, the tiles, summary, standings, kinds and elements, every row's mark, result words, standing badge, why and extent and every group's summary, the stacked bars' drawn lengths, a check's queries opened, the three what-ifs with their first violations, an entry's link landing on its checks and a check's link opening its entry, and 390 pixels wide with no sideways scroll. Checks the Document section against `out/docview.json`: the section tabs from the keyboard, each of the six forms drawn a slice at a time, then whole, with the text, lines and bytes the harness has (by hash), the contents list with its lines, Enter on an entry landing on its line with the list marking it, the frame under PageDown, Copy against the clipboard, what the SDK offers, every kind of addition with its counts, where, and holders, the link to the two prompts, three elements compared facet by facet and property by property, every element's comparison free of a stray `null`, and each of the five files downloaded and compared byte for byte; and 390 pixels wide with no sideways scroll. Checks the Evidence view against `out/evidence-view.json`: the evidence file fetched only when the view is first shown; every accuracy bar, controls and traps meter, tag bar (for each choice of whose answers) and ablation bar, each drawn as long as its numbers say, the paired counts, grid mark (verdict, symbol, spoken label, and the evidence file's own mark), group, order, ablation bar, token dot and mean, saving, billed line and retrieval figure equal to the harness's; a group's question landing on its row; the grid's keyboard (one tab stop, the arrows, Home and End); a mark of each kind opening what the model wrote, as the file has it, and another cell from inside it; each note read from the replies by hand in its question's dialog, word for word; an ablation's lost question opening that ablation's reply; every limit beside the section it qualifies; a table under every chart; the contents staying under the header at 1280 pixels, marking the section in view, with nothing the keyboard reaches under them, and not following the scroll on a phone; the Ask view's "See how this question went for every model" landing on the row, in view and focused, and a row asking its question on the Ask view with the recorded answers; and the view at 390 pixels wide (no sideways scroll but the grid's, its question column sticky, no figure clipped). Checks the in-browser provider, unavailable under `?test=1` with no model fetched, and that every storage name is `ex02`. |
| `native.txt` | `harness/store.py` | The same plan on native Relate 1.7.0 into `work/companies.rl`: the same counts and content digest as WASM, the same changes moving it to the same digests, and the bundle renamed only once complete (P22). |
| `download.txt` | `harness/download.py` | The database file the build shipped, as a visitor gets it (D58): `dist/database.json` and the directory its digest names (only `companies.rl` and `SOURCE.md`, no dot-named file), mode 644, the manifest's size, snapshot, counts and engine; no earlier product name in its bytes; opened read-only with the binding, the WASM store's content digest, a write refused and the bytes unchanged (P42); the three commands the page shows (`out/docview.json`) run with the relate CLI in its directory, the query giving the reference rows, and the file and directory unchanged after (P41). |
| `questions-native.txt` | `harness/questions.py` | Every reference query on that shipped file, opened read-only: the same rows in the same order as on WASM (P31). |

Each section runs alone from this directory, after `source ../../scripts/env.sh`. Each writes its
report into the directory given:

```bash
node harness/probes.mjs --out out
node harness/document.mjs --out out
node harness/conformance.mjs --out out
node harness/store.mjs --out out                                    # also out/store-plan.json and store-wasm.json for store.py
node harness/store-checks.mjs --out out                             # also out/store-checks.json, for checks.mjs
node harness/checks.mjs --out out                                   # after store-checks.mjs; before drive.mjs, which reads out/checks.json
node harness/docview.mjs --out out                                  # after store.mjs (out/ddl.cypher); before drive.mjs, which reads out/docview.json
node harness/introspect.mjs --check --out out
node harness/embed.mjs --check --out out
node harness/prompts.mjs --out out
node harness/questions.mjs --out out --vectors data/embeddings.json
node harness/lint.mjs --out out
node harness/retrieval.mjs --out out
node harness/recorded.mjs --out out
node harness/evidence.mjs --check --out out                         # after retrieval.mjs, which writes out/retrieval.json; before drive.mjs, which reads out/evidence-view.json
node harness/session.mjs --out out                                  # before drive.mjs, which reads out/session-asks.json
node harness/explore.mjs --out out                                  # before drive.mjs, which reads out/explore.json
node harness/ask-view.mjs --out out                                 # before drive.mjs, which reads out/ask-view.json
npm run build && node harness/drive.mjs --out out/browser.txt       # --sample: the 10 suggested questions only; the build needs the binding for the database file
node harness/openai.mjs --out out/openai.txt                        # after npm run build; needs openssl
uv run --project ../.. --quiet python -I harness/store.py --plan out/store-plan.json --wasm out/store-wasm.json --work work --out out
uv run --project ../.. --quiet python -I harness/download.py --dist dist --plan out/store-plan.json --wasm out/store-wasm.json --rows out/questions-rows.json --docview out/docview.json --out out   # after npm run build
uv run --project ../.. --quiet python -I harness/questions.py --rows out/questions-rows.json --store dist/assets/companies-database-<hash>/companies.rl --out out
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
| the page's embedder | in this directory, `npm run build && node harness/embed.mjs --page` | Online. After a change to `web/embed.worker.js`, Transformers.js or the model's pin: the page's own embedder, in Playwright's Chromium, must give the committed vectors of 8 texts within one step of the fifth decimal (T2). It changes no file. |
| evaluate | the same `llm-eval.mjs` with `--run <model>:<variant>,…` (variants `schema`, `grounded`, `focused`, `grounded-minus-<layer>`) | When "What the evaluation showed" would no longer be true. Writes `data/eval/`. |
| the live OpenAI check | in this directory, `npm run build && bash -c 'source ../../scripts/env.sh && node harness/openai.mjs --live [--model gpt-6-luna] [--questions <id>,<id>]'` | Online, a few tenths of a cent. After a change to the OpenAI provider: the real page, the real API and `OPENAI_API_KEY` from the root `.env`, read in the Node process and typed with `page.fill`. No trace, video, HAR or screenshot is taken, and the key is never printed. It prints the verdicts, the usage and the spend, and changes no file. |
| the in-browser models | `examples/02-wasm-text2cypher/run.sh --llm-eval`, or in this directory `npm run build && node harness/llm-eval-webllm.mjs [--model <id>] [--questions <id>,…] [--typed "<question>"] [--variants schema,focused] [--out <dir>]` | Locally, with a WebGPU-capable system Chrome. It changes no committed file: it writes `<dir>/<model>.txt` and `.json` (`out/llm/` by default); 43 questions took 50 and 64 minutes on the first run, 17 and 25 on the second (2B, 4B). `--variants focused` puts only the focused rows into the `.json`, so an import replaces that cell alone (D34). |
| add them to the evaluation | `node harness/llm-eval.mjs --import <dir>/<model>.json [--import …]` | (D34) After an in-browser run, to put its rows into `data/eval/results.json` and `summary.txt` (it asks no hosted model). |
| the Evidence view's file | in this directory, `node harness/retrieval.mjs --out out && node harness/evidence.mjs` | (D47) After `data/eval/results.json` changes (evaluate, add), or anything that moves retrieval's figures or a prompt (the document, `web/ontograph.js`, `web/prompts.js`, a question or a paraphrase): rewrites `data/eval/evidence.json`. A cell whose replies answered an earlier prompt is then disclosed on the view until it is asked again. Then make "What the evaluation showed" say what the view says. |
| the screenshot | in this directory, `npm run build && node harness/drive.mjs --smoke --screenshot screenshot.png` | After a visible change: the picture on the Pages index card. |
| the type check | in this directory, `npx --yes -p typescript@5.9.3 -p @types/node@22.19.1 tsc --noEmit --allowJs --checkJs false --strictNullChecks --target es2022 --module esnext --moduleResolution bundler --lib es2023,dom,dom.iterable,webworker.importscripts --skipLibCheck --resolveJsonModule web/*.js ../../lib/ogs.mjs ../../lib/serve.mjs` | Online the first time (TypeScript from npm; nothing is added to `package.json`). After a change to `web/` or those two `lib/` modules: TypeScript checks every one that starts with `// @ts-check` against its JSDoc, with null checks, and prints nothing when all is well. It changes no file. Run on 2026-11-27, it found a `null` printed under "It has no properties." in 25 of the Document section's 43 comparisons (now fixed, and checked by the browser test). |

The order after a text changes is: record, embed, then `./run.sh --update` after reading the diff
(AGENTS.md, "Example 02's vectors and recorded answers").

## Testing

CI runs `run.sh` with `EXAMPLES_REQUIRE=wasm,browser,native`. No model runs there. CI has no GPU:
Playwright's Chromium gets SwiftShader, without 16-bit shaders (W4). A model's output depends on the
GPU anyway. So the browser section uses the recorded answers and `?test=1`, and checks everything
around the model.

TypeScript's checker is run by hand over every module of `web/` and `lib/ogs.mjs` and `lib/serve.mjs` that starts
with `// @ts-check` ("By hand", the type check); it passes with no finding.

`harness/drive.mjs` reads the page through these `data-testid` hooks:
- **Shell:** `tabs`, `tab-ask`, `tab-ontology`, `tab-evidence`, `view-ask`, `view-ontology`, `view-evidence`, and `load-status`
  (`data-phase` `documents|schema|load|deferred|verify|complete|failed|restarting`, `data-ready`).
  The body carries `data-boot=ready`, `data-ready=0|partial|1|failed` and `data-view`.
- **Ask:**
  - the question and its controls: `question`, `ask`, `ask-hint`, `chips`, `chip[data-id]`, `browse`,
    `browse-panel`, `browse-question`;
  - the providers: `provider` (fieldset), `provider-recorded`, `provider-browser`, `provider-openai`,
    `provider-<id>-state`, `provider-note`, `model-select`, `load-model`, `model-progress`;
  - OpenAI: `openai-panel`, `openai-info`, `openai-limits` and `openai-limits-dialog`, `openai-key`,
    `openai-check`, `openai-key-state` (`data-state` `none|checking|held|refused`), `openai-held`,
    `openai-forget`, `openai-model`, `openai-model-note`, `openai-prompt` with `openai-prompt-full` and
    `openai-prompt-focused`, `openai-tokens`; on a side, `{v}-elapsed`, `cancel`, `{v}-advice` and
    `{v}-usage`;
  - the data: `data-line`, `about-data`, `about-dialog`;
  - inside the two prompts: `prompt-anatomy` and `layers-state` (`data-off`) in the Ask box,
    `prompt-dialog`, `prompt-as-sent` (`data-sent`), `prompt-schema`, `prompt-grounded`,
    `prompt-grounded-tokens`, `prompt-without`, `prompt-switch-why`, `prompt-part-{schema|grounded}`
    (`data-part`, `data-tokens`, `data-share`), `layer-<layer>` (the switches), `prompt-cost`
    (`data-part`), `prompt-selection` with `prompt-kept` (`data-kind`, `data-kept`, `data-left`),
    `prompt-focused-wait`, `prompt-texts` with `prompt-text-{schema|grounded}`;
  - the results: `results`, `results-empty`, `asked`, `asked-question`, `side-schema` and
    `side-grounded` (`data-stage`), `{v}-prompt`, `{v}-prompt-counted` (`data-counted`: OpenAI's count for a recorded answer), `{v}-prompt-view`, `{v}-without` (`data-off`), `retrieved`, `retrieval-note`
    (`data-mode`, `data-source`), `{v}-embedding` (`data-state`), `{v}-status` (`data-state`,
    `data-outcome`), `{v}-query`, `{v}-reply-text` (an unusable reply's text), `{v}-vector` (`data-outcome`, `data-source`), `{v}-findings`,
    `{v}-rows` (`data-rows`, `data-layout` `table|passages|graph`), `{v}-view` with
    `{v}-view-{passages|table|graph}` (`aria-pressed`), `{v}-passages` with `news-item`
    (`data-row`, each field `data-col`), and `{v}-verdict` (`data-verdict` `correct|wrong|none`);
  - a result as a graph: `{v}-graph` (`data-mode` `pending|graph|entities|none|failed`,
    `data-nodes`, `data-rels`), `{v}-graph-head`, `{v}-graph-common` (`data-n`), `{v}-graph-why`,
    `{v}-graph-note`, `{v}-graph-reset`, `graph-label` (`data-id`, `data-shared`), `graph-node-item`
    (`data-id`), `{v}-graph-node` (`data-id`) with `graph-links`, `graph-link` (`data-type`, `data-other`, `data-out`), `graph-expand` (`data-shown`, `data-total`),
    `graph-expand-count` and `graph-full`;
  - the differences: `differences-section`, `differences`, `difference` (`data-kind`,
    `data-element`), `differences-none`, `differences-both-correct`, `differences-secondary`, `differences-engine`, `differences-provider`,
    `differences-pending`, `open-entry` (`data-ref`);
  - the dialogs and errors: `retrieval-dialog`, `ask-error`, `boot-error`;
  - the way to the Evidence view: `see-evidence`.
- **Ontology:**
  - the sections: `onto-sections`, `onto-tab-explore`, `onto-tab-checks`, `onto-tab-document`, `onto-section-explore`, `onto-section-checks`, `onto-section-document`
    (its root carries `data-state` and `data-done` of the run); on an entry `onto-checks` (`data-checks`, `data-held`) and
    `onto-checks-link`; `onto-status-checks`;
  - Checks: `ck-section-<spec|store|whatif|all>`, `ck-spec` (`data-done`), `ck-sets`, `ck-set` (`data-set`, `data-rules`)
    with `ck-set-result` (`data-doc`, `data-issues`, `data-vacuous`) and `ck-issue` (`data-ref`), `ck-spec-findings`,
    `ck-spec-error`; `ck-run`, `ck-run-go`, `ck-run-stop`, `ck-progress` (`aria-valuenow`), `ck-run-status` (`data-state`),
    `ck-summary`, `ck-tile` (`data-tile`, `data-n`), `ck-summary-words`, `ck-standing-bar`, `ck-legend-item`
    (`data-standing`, `data-n`), `ck-standing-table`, `ck-kinds`, `ck-kind` (`data-kind`, `data-checks`, `data-held`,
    `data-broken`) with `ck-kind-bar`, `ck-kinds-table`, `ck-elements`, `ck-element-table`, `ck-element` (`data-ref`,
    `data-checks`, `data-held`); `ck-whatifs`, `ck-whatif` (`data-id`, `data-violations`), `ck-whatif-result`,
    `ck-whatif-words`, `ck-whatif-extent`, `ck-whatif-examples`; `ck-filter-<element|kind|standing|outcome>`,
    `ck-filter-clear`, `ck-shown` (`data-shown`), `ck-groups`, `ck-group` (`data-ref`, `data-checks`, `data-held`),
    `ck-row` (`data-id`, `data-kind`, `data-outcome`, `data-standing`, `data-violations`), `ck-queries`, `ck-skipped`;
  - Document: `doc-section-<read|curation|take>`, `doc-format-<yaml|json>`, `doc-form-<written|longhand|shorthand>`, `doc-words`, `doc-stats`
    (`data-lines`, `data-bytes`), `doc-frame` (`data-format`, `data-form`, `data-lines`), `doc-toc`, `doc-toc-item` (`data-part`,
    `data-line`, `data-lines`), `doc-frame`'s `data-rendered` (`all`, or how many lines are drawn so far), `doc-reading` (`data-part`), `doc-copy`, `doc-copy-status`, `doc-sdk-offers` (`data-ready`), `doc-sdk-rewrite`,
    `doc-sdk-folds`, `doc-inside-prompts`; `cur-kinds`, `cur-kind` (`data-kind`, `data-schema`, `data-curated`, `data-elements`) with `cur-sits`,
    `cur-layer`, `cur-holders`, `cur-example`; `cur-pick`, `cur-compare` (`data-ref`), `cur-shared`, `cur-facet` (`data-facet`), `cur-prop`
    (`data-name`, `data-adds`, `data-same`); `dl-items`, `dl-item` (`data-id`, `data-file`, `data-bytes`), `dl-get`, `dl-saved`; the database file: `dl-database` (`data-state` `loading|shipped|absent|error`, `data-file`, `data-bytes`, `data-digest`), `db-size`, `db-data`, `db-source`, `db-digest`, `db-made`, `db-cmd` (`data-id`), `db-copy`, `db-copied`, `db-get`, `db-absent`;
  - the entry: `onto-entry` (`data-ref`, `data-focus`, `data-kind`, `data-profile`
    `pending|done|failed`), `onto-entry-title`, `onto-count` (`data-value`), `onto-property`
    (`data-ref`) with `onto-figure` (`data-carried`, `data-of`), `onto-figure-words`,
    `onto-figure-range` (`data-within`), `onto-figure-unlisted` (`data-nodes`, `data-rule`),
    `onto-values` and `onto-value` (`data-value`, `data-n`, `data-listed`), `onto-query`;
    `onto-direction` (`data-undirected`), `onto-ends`, `onto-end` (`data-side`) with
    `onto-end-words`; `onto-vocab`, `onto-vocab-rest`;
  - the picture: `onto-graph`, `onto-label` (`data-ref`), `onto-rel-label` and `onto-role-label` (a name on a line), `onto-loops`
    with `onto-loop` (`data-ref`, `data-lit`) and `onto-loops-folded`, `onto-legend`, `onto-lit` (`data-lit`),
    `onto-lit-text`, `onto-clear`;
  - the search: `onto-search`, `onto-search-input`, `onto-search-go`, `onto-search-chip`
    (`data-text`), `onto-search-status` (`data-state`, `data-mode`, `data-source`), `onto-panel`,
    `onto-search-group` (`data-group` `words|meaning|reached`), `onto-search-item` (`data-ref`);
  - what each query used: `onto-uses-group` (`data-group` `both|schema|grounded`),
    `onto-uses-item`, `onto-misused` and `onto-misused-item` (`data-ref`, `data-side`,
    `data-rule`), `onto-retrieved` and `onto-retrieved-item` (`data-ref`, `data-score`); on the Ask
    view, `see-on-ontology`;
  - the rest: `onto-index`, `onto-index-item` (`data-ref`), `onto-status`, `onto-document`.
- **Evidence** (the view's root carries `data-loaded="1"` once drawn):
  - the frame: `ev-loading`, `ev-error`, `ev-toc` with `ev-toc-<section>`, `ev-section-<accuracy|where|grid|ablations|cost|limits>`, `ev-limit`
    (`data-limit`), `ev-limits-item` (`data-limit`), and a table under each chart: `ev-acc-table`, `ev-split-table`,
    `ev-tags-table`, `ev-abl-table`, `ev-tokens-table`, `ev-saving-table`, `ev-retrieval-table`;
  - accuracy: `ev-acc-summary`, `ev-acc-group` (`data-kind`), `ev-acc-row` (`data-model`), `ev-acc-bar` (`data-model`,
    `data-variant`, `data-correct`, `data-n`);
  - where: `ev-split-summary`, `ev-split-row` (`data-model`, `data-variant`) with `ev-split-meter` (`data-part`, `data-c`,
    `data-n`); `ev-tags-select`, `ev-tags-note`, `ev-tags`, `ev-tag-row` (`data-tag`) with `ev-tag-bar` (`data-variant`,
    `data-correct`, `data-n`);
  - the grid: `ev-group` (`data-group`, `data-n`) with `ev-group-item` (`data-q`), `ev-grid-legend`, `ev-grid-order`,
    `ev-grid-wrap`, `ev-grid`, `ev-row` (`data-q`), `ev-q` (`data-q`), `ev-mark` (`data-cell`, `data-mark`, `data-q`);
    a mark's dialog `ev-mark-dialog` with `ev-answer-question`, `ev-answer-verdict` (`data-mark`), `ev-answer-reason`,
    `ev-answer-read`, `ev-answer-query`, `ev-answer-error`, `ev-answer-findings`, `ev-other` (`data-cell`, `aria-pressed`)
    and `ev-answer-ask`;
  - the ablations: `ev-abl-summary`, `ev-abl-row` (`data-layer`), `ev-abl-bar` (`data-model`, `data-without`,
    `data-delta`), `ev-abl-q` (`data-q`, `data-cell`);
  - the cost: `ev-strip`, `ev-strip-row` (`data-group`, `data-variant`, `data-mean`), `ev-token-row`, `ev-saving-row`
    (`data-model`, `data-from`), `ev-billing`, `ev-retrieval` (`data-set`) with `ev-retrieval-row` (`data-mode`,
    `data-got`, `data-gold`), `ev-retrieval-evaluated`.

`window.ex02` is the test's handle:
- `ready`;
- `store()`;
- `ask({question, questionId?, choice?})`, which resolves to the finished ask;
- `openEntry(ref, {lit?})`, `search(text)`, `showUses()` and `showView(id)`;
- `documentStats()` (`{format, form, lines, parts, part, top, ...}`: the Document section's reader);
- `showChecks(ref?)`, `runChecks()` (resolves the run's final state) and `checksStats()` (`{state, done, total, shown, open,
  filters}`);
- `showEvidence(questionId?)` and `evidenceStats()` (`{loaded, rows, hit, focus}`: the Evidence view's row marked and where the keyboard is);
- `ontologyStats()`, NVL's state read back (what it holds, what is selected and lit, each lit
  type's marks, whether the picture is narrowed for a tall panel);
- `graphStats(side)` and `graphExpand(side, id)`, a side's result graph read back, and a node of it
  opened with its next neighbours shown (D42);
- `setLayer(layer, on)`, a layer of the grounded prompt switched for a live model's next ask (D41);
- `embedInTab(texts)`, the embedding model in the tab on any texts (`harness/embed.mjs --page`; it
  rejects under `?test=1`).

Asking the recording with `choice: {grounded: 'focused'}` shows the retrieval dialog, with a stale
grounded reply.

On a loaded machine the run waits long rather than fail: the harness's own engine client gives an
op 10 minutes (`EX02_HARNESS_TIMEOUT_MS`), the browser driver waits up to 10 minutes
(`EX02_DRIVE_WAIT_MS`) and asks a question again, at most twice, when a side ended in an engine
failure. The page's own 30-second limit on a running query is not changed (D25).

What the run cannot cover:
- GitHub Pages serving the database file: `lib/serve.mjs` serves it as `application/octet-stream`, as
  Pages serves a type it does not know; `drive.mjs --smoke --base-url <the live page>` checks the live
  manifest and the file's status, type and size after a deploy;
- the relate CLI on other platforms than the run's, and other versions of Relate;
- the real OpenAI API (`harness/openai.mjs --live` checks it by hand: O6);
- the in-browser model itself, and WebGPU;
- the models' downloads and caches, the embedding model's included (`harness/embed.mjs --page`
  checks that one by hand: T2);
- WebLLM's chat on the focused prompt.

`harness/llm-eval-webllm.mjs` (`./run.sh --llm-eval`) measures those locally. It drives the system
Chrome, which reaches the real GPU even headless, with a dedicated profile in `.cache/ex02/chrome/`
(never your own Chrome profile) and a fixed port (`EX02_EVAL_PORT`, default 8712), because the
browser's caches are per origin. The page's own files are fetched again each run (the profile's
HTTP cache would otherwise keep an old `app.js` for ten minutes). It asks the known questions, and
any typed with `--typed`, through `window.ex02.ask` with `?provider=browser`, and collects what
the page decided.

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

The context is 8,192 tokens. Thinking is off, temperature is 0, and a repetition penalty of 1.1
keeps the 2B model from looping until the token limit (W6). The reply is constrained to the reply
schema (W2), and the empty think block a Qwen3.5 reply opens with is dropped (W5). A reply that
still hits the 512-token limit is shown as cut off, with what the model wrote.

**In the tab, 2026-11-27** (the system Chrome 158, headless, Apple M4 Max). A load from the
profile's cache took 2 to 4 seconds. The measurement is in "What the evaluation showed": Qwen3.5 4B
got 24 of the 43 questions with the focused prompt and 7 with the schema alone, and 2B got 6 and 0.
An ask, both sides, took 70 seconds for 2B and 90 for 4B on average in the first run, and 24 and 35
when the focused rows were measured again after retrieval's revision (the schema side's replies
were the same both times: W7). To repeat it: `npm run build && node harness/llm-eval-webllm.mjs
--model Qwen3.5-2B-q4f16_1-MLC --out <dir>`, then `--model Qwen3.5-4B-q4f16_1-MLC`, which write
`<dir>/<model>.txt` and `<dir>/<model>.json`; then `node harness/llm-eval.mjs --import
<dir>/<model>.json ...` puts the rows into `data/eval/`. With `--variants focused` the `.json` holds
the focused rows alone, so an import replaces only that cell. WebLLM is fetched only when a model
is loaded. The models were chosen for their licence: Qwen2.5-Coder-3B is not Apache-2.0, and
Neo4j's Gemma 3 Text2Cypher fine-tune exists only as a GGUF WebLLM cannot load (D5).

## Setup

From the repository root, the shared setup (README.md): `uv sync` (the `relate-db` 1.7.0 binding,
for the native section and the database file the build makes) and the relate CLI 1.7.0 on `PATH` (the
native section runs the commands the page shows with it). Then:

```bash
cd examples/02-wasm-text2cypher
ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer   # exact pins: @relate/relate-wasm 1.7.0, @mlc-ai/web-llm 0.2.89, @neo4j/ontology-graph-spec 0.13.0, NVL 2.0.0, js-yaml 4.3.2, the two fontsource packages, @huggingface/transformers 4.3.2 (the page's embedder and harness/embed.mjs)
npx playwright install chromium    # Playwright 1.63.0's Chromium, for the browser section and harness/embed.mjs
./run.sh
```

- **Pins.**
  - The Relate WASM bundle is pinned by its npm integrity in `package-lock.json`, and
    `lib/relate_wasm.mjs` refuses one that does not report 1.7.0.
  - Every other package is pinned exactly in `package.json`, and by integrity in the lockfile.
  - The models are pinned by revision and SRI hash (`web/llm.js`), and all-MiniLM-L6-v2 by revision
    and the sha256 of each file (`web/ontograph.js` `MODEL`).
- **A new Relate release** moves with the repository's other pins (ADR-0005; AGENTS.md, "Engine
  pins move together"). Re-run `./run.sh` and re-check every NOTES.md row.
- **Node** 20 or later.
- **`ONNXRUNTIME_NODE_INSTALL=skip`.** Transformers.js depends on `onnxruntime-node`. Nothing here
  loads it (the vectors are made in Chromium, and the page uses onnxruntime-web: T1), and on Linux its
  install script would fetch CUDA libraries. CI sets it too.

## The GitHub Pages site

`dist/` follows the site contract (site/README.md, ADR-0002):
- One CSP `<meta>`: `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`, and
  `connect-src 'self' https://huggingface.co https://*.hf.co https://raw.githubusercontent.com https://api.openai.com`
  (the in-browser models' weights and pinned libraries, the embedding model's files, and OpenAI when
  the visitor chooses it).
- Relative URLs only.
- `app.js`, `engine.worker.js`, `llm.worker.js`, `embed.worker.js`, `index.html`, `style.css`,
  `THIRD_PARTY.md` and `.nojekyll`.
- Every dependency in a versioned `assets/<name>-<version>/` directory:
  - `relate-1.7.0` (the WASM bundle and its license);
  - `web-llm-0.2.89` (6.2 MB, loaded only with a model);
  - `transformers-4.3.2` (14.9 MB, Transformers.js and onnxruntime-web's WebAssembly build, loaded
    only when a text has no committed vector);
  - `nvl-2.0.0` (1.3 MB, loaded with the Ontology view);
  - `ontology-graph-spec-0.13.0` (0.6 MB, loaded for the document check);
  - `js-yaml-4.3.2`;
  - `public-sans-5.3.0` and `ibm-plex-mono-5.3.0`;
  - `relate-brand-1.0`.
- The data as a native Relate database in `assets/companies-database-<12 hex>/`: `companies.rl` (61 MB)
  and `SOURCE.md`, named by the file's content digest (D12), since its bytes differ from build to build
  (P22); `database.json` beside `index.html` says what the build shipped (D58). Pages serves the file as
  `application/octet-stream`, and the page's link saves it as `companies.rl`. `build.mjs --no-database`
  leaves it out, and so does a build without the binding.
- The data in `assets/companies-<12 hex>/` (14 MB, the Evidence view's `eval/evidence.json` included). It is named by a hash of its files, so a data
  change is a new URL (D27).

In all, 121 files and 106 MB, 61 MB of it the database file. A first visit downloads about 21 MB; the Evidence view's file (418 kB, 34 kB compressed) only when that view is opened. `build.mjs` bundles the
page and its three workers with esbuild and keeps those packages external, so a code change never
invalidates the versioned assets.

A module worker runs with no CSP of its own, because Pages sends no headers. The LLM worker and the
embedding worker fetch their models themselves, so `connect-src` is what the page declares, not an
enforced limit on the workers. The origin is shared with every other Pages site of the account (example 01's
NOTES.md): keep nothing private in it.

## Browser support

Everything except the in-browser model needs a current browser with module workers and
WebAssembly. The browser section runs it in Chromium. The hashing of texts needs `crypto.subtle`,
which a browser offers only in a secure context: GitHub Pages (https) and `localhost` qualify, a
plain-http address does not.

The in-browser model needs WebGPU with `shader-f16`: Chrome or Edge on desktop (Windows, macOS,
ChromeOS; Linux on some GPUs), Safari 26, or Firefox on Windows or macOS. It also needs about 1.1 GB
(2B) or 2.4 GB (4B) of free site storage, and 3 to 5 GB of GPU memory at the 8k context.

## Credits and licences

[THIRD_PARTY.md](THIRD_PARTY.md) has every component. In short:
- Relate 1.7.0 (Apache-2.0).
- WebLLM 0.2.89 (Apache-2.0).
- Qwen3.5 2B and 4B (Apache-2.0), fetched from the Hugging Face Hub.
- The Ontology Graph Spec SDK 0.13.0 and its Kotlin runtime (Apache-2.0). The specification's JSON
  Schema is vendored in `data/ontology-spec/` for the run, not shipped.
- NVL 2.0.0 (proprietary, used with Neo4j's permission).
- js-yaml 4.3.2 (MIT).
- Public Sans and IBM Plex Mono (SIL OFL 1.1).
- The Relate logo, favicon and mascot (Relate's trademarks, used as `data/brand/README.txt` says).
- The data: a slice of Neo4j's public companies2 demo database, as `data/SOURCE.md` describes it; the
  database file holds the same data, on the same basis.
- The vectors and the embedding model in the tab: all-MiniLM-L6-v2 (Apache-2.0), fetched from the
  Hugging Face Hub, through Transformers.js 4.3.2 (Apache-2.0) and onnxruntime-web (MIT), which ship
  under `assets/transformers-4.3.2/`.
- The recorded answers: gpt-6.2-sol's replies to this repository's prompts.
- OpenAI's API, called from the visitor's browser with the visitor's own key, only when chosen.

## Files

| Path | What |
|---|---|
| `web/` | The page: `index.html`, `style.css`, `app.js` (the entry: data, engine client, session, tabs, URL, `window.ex02`), `state.js` (the one store), `ask-events.js` (session events into state), `view-ask.js`, `view-prompt.js` (inside the two prompts), `view-graph.js` (a result as a graph), `view-ontology.js` (its sections and Explore), `view-checks.js` (the Ontology view's Checks section), `view-document.js` (its Document section), `view-evidence.js` (the Evidence view), `dom.js`, `page-providers.js` (the three providers; the OpenAI key lives in its closure), `webllm.js` and `embedder.js` (where a vector comes from: the committed file, else the model in the tab). The workers: `engine.worker.js` (Relate, serving `engine.js`), `llm.worker.js` (WebLLM) and `embed.worker.js` (Transformers.js). The modules the page and the harnesses share: `engine.js` and `engine-client.js`, `session.js`, `ddl.js`, `load.js` and `csv.js` (the store), `conformance.js`, `checks.js` (the Checks section's words and numbers, the what-ifs, the SDK's sets), `docforms.js` (the Document section's forms, highlighter, parts and downloads), `curation.js` (what people added: the kinds, the element comparison), `ontology.js` (the document's words for the Ontology view and the linter), `ontograph.js` (retrieval), `profile.js` (what the store holds of an entry), `uses.js` (what a query uses), `anatomy.js` (what each prompt is made of), `resultgraph.js` (a result as a graph), `explore.js` (the Explore section's words and groups, the example searches), `evidence.js` (the Evidence view's numbers and words, from the evidence file), `database.js` (the database file's manifest, words and commands), `prompts.js`, `providers.js`, `llm.js`, `lint.js`, `score.js` and `compare.js`. `vendor-entry.mjs` is NVL's bundle entry. |
| `data/` | `tables/` (the slice and its manifest), `SOURCE.md`, `companies.ontology.yaml`, `companies.schema.json`, `questions.json`, `paraphrases.json` (retrieval's reworded questions), `embeddings.json`, `recorded/` (the replayed answers), `eval/` (the evaluation's evidence: `results.json`, `summary.txt`, and `evidence.json`, the Evidence view's file derived from it), `ontology-spec/` (the vendored JSON Schema), `brand/` (the Relate brand kit's files), `LICENSE-*.txt` |
| `harness/` | The run's sections: `probes.mjs`, `document.mjs`, `conformance.mjs`, `store.mjs` and its native twin `store.py`, `store-checks.mjs`, `checks.mjs`, `docview.mjs`, `introspect.mjs`, `embed.mjs`, `prompts.mjs`, `questions.mjs` and its twin `questions.py`, `download.py` (the database file the build shipped), `lint.mjs` with `lint-fixtures.mjs`, `retrieval.mjs`, `recorded.mjs`, `evidence.mjs` (also by hand: it writes `data/eval/evidence.json`), `session.mjs`, `explore.mjs`, `ask-view.mjs`, `drive.mjs` and `openai.mjs` (Chromium), with `companies.mjs` (shared) and `fixtures/`. By hand: `fetch.py` and `export.py`, `llm-eval.mjs` (the hosted models, with its worker `llm-eval-store.mjs` and `prices.mjs`, which `openai.mjs --live` shares), `openai.mjs --live` (the real API), `llm-eval-webllm.mjs` (the in-browser models, WebGPU) and `embed.mjs` without `--check` (`--page`: the page's embedder against the committed vectors). |
| `build.mjs`, `site.json`, `run.sh` | the static site, its entry in the Pages site, the regression run |
| `expected/` | what `run.sh` diffs against (28 files) |
| `screenshot.png` | the picture on the Pages index card |
| [`../../lib/ogs.mjs`](../../lib/ogs.mjs), [`../../lib/serve.mjs`](../../lib/serve.mjs), [`../../lib/relate_wasm.mjs`](../../lib/relate_wasm.mjs) | shared: the Ontology Graph Spec through the SDK, the Pages emulator, the Relate WASM helpers |
