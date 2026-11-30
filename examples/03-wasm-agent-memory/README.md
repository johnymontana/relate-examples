# 03 · The Relate playground as an agent's memory: a chat, Relate WASM, and the graph it fills, drawn with NVL

A conversation on the left, the agent's memory on the right. As the conversation goes on, the agent
writes what it learns into Relate, and the memory grows as a graph in front of you. In a later
session the agent is asked something, reads its memory back, and the page lights the paths that
read returned.

This is a new take on the [Relate playground](https://relatedb.ai/playground/). That page is a
query editor over a sample social graph. It shows that Relate runs Cypher, and it looks like the
console of a graph database. This one shows what Relate is for: a database an agent keeps inside
its own process and thinks with. The Cypher is still there, one tab away. The page wears Relate's
own brand: its colours, typefaces, logo and mascot.

- **The agent is scripted.** Its replies, and the entities and memories it extracts from each
  message, are written ahead of time: the two things a language model would produce. No language
  model takes part in the conversation, so the page starts at once in any browser.
- **Its memory is real.** Every remember and recall is a statement that Relate 1.3.0, compiled to
  WebAssembly (npm `@relate/relate-wasm`), runs in the tab. A graph type makes the shape of a
  memory something the engine enforces. Recall is one statement: a vector search and a full-text
  search, fused, then two steps through the graph.
- **Its vectors are real too.** Every memory and every question is embedded with all-MiniLM-L6-v2,
  a 23 MB sentence-embedding model, so recall matches by meaning: "Who should I page about a
  billing outage?" finds "Dana owns the payments service", which shares no word with it. The
  scripts' vectors are computed ahead of time and come with the page; what you type is embedded
  by the same model in the tab, fetched the first time you type.
- **The page draws what the engine returns.** The graph is the store after each call, drawn with
  NVL, the Neo4j Visualization Library. The highlight is the paths the recall statement returned. A scripted reply may cite only memories its tool
  returned, and the run fails on any other citation.
- **The shape of the memory is written down.** An ontology, a document in Neo4j's
  [Ontology Graph Spec](https://neo4j.com/docs/ontology-graph-spec/), says what each label,
  property and relationship type means, and which rules the engine enforces and which it leaves
  to the agent. The page draws it, searches it and checks the store against it, and the run
  fails when it stops describing the schema the engine holds.
- **The console can be asked in English.** A small language model, fine-tuned for this one graph,
  turns a request into one Cypher statement. Relate checks the statement on a copy of the store
  before it runs, and a change is shown as a preview and waits for you to apply it. The model's
  weights are on the Hugging Face Hub, and the page loads them only when you ask it to. Until
  then it replays the model's recorded replies to a set of sample requests: its own words, right
  or wrong, never edited.

Live: <https://johnymontana.github.io/relate-examples/03-wasm-agent-memory/> (deployed by the first
push to `main` that contains this example and passes CI).

The ids cited below are defined in [NOTES.md](NOTES.md): `M1`… are the Relate 1.3.0 behaviours this
example pins, and `D1`… its design decisions. The larger decisions are ADRs in
[`docs/adr/`](../../docs/adr/README.md):
- this example's own:
  - ADR-0017: a scripted agent, a real memory and real vectors (it supersedes ADR-0014);
  - ADR-0015: the graph drawn with NVL, the page in Relate's brand;
  - ADR-0016: one typed `:Memory` label, in a store that lives in memory;
  - ADR-0027: the console's "Ask in English", a small model whose changes run only after a dry
    run and a confirmation;
- the repository's, which it follows: ADR-0002 to ADR-0009.

```bash
./run.sh              # offline, a few seconds: Node, then Chromium, then native Relate; diffed against expected/
./run.sh --site       # build dist/ and serve it at http://127.0.0.1:8703/relate-examples/03-wasm-agent-memory/ as Pages would
./run.sh --update     # accept this run's output as expected/
node harness/embed.mjs                  # after changing a scripted text: recompute data/embeddings.json (--check compares)
node harness/run.mjs --only ontology    # after changing the schema or the ontology: out/ontology.txt alone (after source ../../scripts/env.sh)
node harness/drive.mjs --smoke --live   # by hand, online: the embedding model in the tab (fetches 23 MB from the Hugging Face Hub)
node harness/nl-record.mjs --published   # by hand, online, system Chrome and a GPU: record the published model's replies again (data/nl-canned.json); --check compares and writes nothing
node harness/nl-record.mjs --published --smoke   # the same, recording nothing: load the model, ask a question no sample has, apply a change and undo it
node harness/nl-record.mjs --model <dir> --serve   # for a model not yet published: serve the page with its weights beside it, to try ?nl=live&nl-model=
```

## Using the page

Pick one of three conversations, each two sessions and nine or ten turns:

| Conversation | What it shows |
|---|---|
| A teammate that remembers | An assistant hears who leads what and which database was chosen. Three days later it knows, and notices that the decision has since changed. Asked whom to page about a billing outage and whether anyone is unavailable, in words it was never told, it finds the memories by meaning and the people affected through the graph. |
| A travel planner | A planner hears a few preferences. Asked later about dietary needs and about spending on accommodation, words none of its memories use, it finds them by meaning, and the graph adds who they apply to. |
| A coding agent's notes | A coding agent is told a repository's house rules. With an empty context the next day, it recalls where tests go, how to run them and whose module it is about to touch, and answers questions about invoicing and sign-in from the rules for the billing and auth modules. |

| Part of the page | What it does |
|---|---|
| The conversation | **Send the next message** plays one turn, **Play** plays the rest. Between the user's message and the reply, a card shows each thing the agent did with its memory: **remember** (what it stored), **recall** (what it found, and how each row was found: by meaning, with its cosine similarity to the question, by its words, or through the graph), **connect** (the chain between two entities) or **trace** (the message a memory came from). Each card opens to the statements Relate ran. A numbered mark in a reply is a citation: click it to see that memory in the graph. |
| Your own turns | Type a question and it goes to the same recall statement. Type anything else and it is stored as a note, linked to the entities it names. Rules decide which, not a model (D8), and the reply says so. Your text does get a real vector: the first time you type something the scripts did not foresee, the page fetches the embedding model (23 MB from the Hugging Face Hub, then cached) and embeds it in the tab; a line under the box says how it went. If the model cannot be loaded, your text is stored and searched by its words. Nothing you type leaves the tab. |
| Memory | The store, drawn with NVL. A large node is an entity, coloured by kind, and it grows as more is learnt about it. A smaller node between entities is a memory, carrying two or three words of it. A paler one has been replaced, and the memory that replaced it points at it. Every relationship shows its type (`ABOUT`, `SUPERSEDES`, and with provenance on, `FROM` and `IN_SESSION`). New nodes grow in, and the view eases to keep the whole graph in the panel. After a recall, the paths it returned are selected hop by hop, each node pulsing as the path reaches it, everything else steps back, and the caption says what you are looking at. Hover a row in a recall card to see that row's path alone. Hover a node for its text, click it for its details, drag it, zoom and pan. **Messages and sessions** adds the provenance. |
| What it knows | The same store as a list: what the agent believes now about each entity, and what each belief replaced. |
| Ontology | The model the memory keeps to, as its document says it (D10, D11). A picture, drawn with NVL: a circle per label, an arrow per relationship type, and the properties of the label you click around it. A search over names, aliases, allowed values and descriptions (try `decision`, `replaces`, `vector`), which leaves what it found lit in the picture. Under the picture, what the document says of the part you picked, what the engine enforces of it, and **show in Memory**, which lights every node or relationship it describes in the graph. **Check the store** runs the 17 rules the engine does not enforce, each a statement that returns its violations. The eight questions the model was written to answer run on the store when clicked, each parameter starting on a value the store holds. A node's details in the Memory tab link back to its label here. |
| Under the hood | Every statement run, in order, with its parameters, counters and time. The graph type as the engine reads it back. **Ask in English** (the next section). A box to run your own Cypher on the same store: two of the samples are writes the graph type refuses, and one is a write it accepts and the model forbids, which the Ontology tab's check then finds. Nodes and paths in a result are highlighted in the graph. |

URL parameters: `?scenario=team|trip|code`, `?autoplay=1`, `?test=1` (no animation, no pacing and
no model in the tab: the browser section's mode), `?embed=off|live` (the embedding model in the
tab off or on, whatever `?test` says), `?nl=off|canned|live` (Ask in English: off, the recorded
replies alone, or the model offered in the tab; `live` unless it says otherwise, and `canned`
under `?test=1`) and, for development, `?nl-model=<URL on the page's own origin>` (other weights
for `live` to load).

## Ask in English

Above the console's Cypher box (`web/ask.js`; ADR-0027, D12 to D14). You type a request, or pick
a sample, and a language model writes one Cypher statement for it.

**The model** is small and knows one thing: Qwen2.5-Coder-0.5B-Instruct (494M parameters),
fine-tuned for this graph model and run as 4-bit weights, about 290 MB. It learnt the labels,
properties and write idioms in training. At run time it is told only what the store holds, as a
short card (the entities with their keys, the sessions, the slots or the current memories), then
your words. It replies with one statement, or with `UNSUPPORTED` and a reason: the mode does not
allow the change (`write`), the change would touch something a generated statement may not
(`protected`), or the request is not about this memory (`out_of_scope`).

**Where the reply comes from.** The weights are published on the Hugging Face Hub
([`johnymontana/agent-memory-text2cypher-q4f16_1-MLC`](https://huggingface.co/johnymontana/agent-memory-text2cypher-q4f16_1-MLC)), and the page pins them at a commit. It offers the
model and fetches nothing until you press the button that states the size, about 295 MB once; the
model then runs in the tab through WebLLM on WebGPU (`?nl=live`, the default: ADR-0028). Until it
is loaded, and where there is no WebGPU with 16-bit shaders, the page says so and replays what
the model replied when each sample request was recorded; it then knows nothing but the samples.
`?nl=canned` replays the recordings and offers nothing else, which is what `?test=1` means.
Everything after the reply is live either way.

**A question** is checked on a scratch copy of the store (one statement, nothing that writes,
names the model has, a run that changes nothing). One that passes is put in the Cypher box and
run by the console itself; you can edit it and run it again. One that does not pass is shown in
the block, read-only, with the check that stopped it. It is never put in the box, because the box
runs whatever it holds, unchecked.

**A change** needs "Allow changes", and a delete needs "Allow deleting" as well. The switches are
what the model is told: with both off its card ends `mode: read`, and it declines a change. A
change is never run on the store first. Relate's WASM build has no transactions, so the engine
worker keeps a log of every statement that wrote to the store or could have, and rebuilds a
scratch copy by replaying it. A statement the engine refused is in the log too: it changed
nothing, but it spent engine ids, and the copy must spend the same (M10). The copy must be the
store before anything is tried on it: the same nodes, relationships and engine ids, and the same
fingerprint of every vector. On the copy the statement must then:

- pass the screen, which reads the statement's text: one statement built from `MERGE`, no schema
  clause or procedure call, only the three parameters the page supplies (the session, the
  message with your words, the new memory's id), no vector written by name, no clock, no random
  number and no engine id. This is an early refusal with a plain reason, not the guarantee: a
  name in backticks can hide from it, and what follows does not read the text;
- run, and change something;
- leave every rule standing that the engine does not enforce: the Ontology tab's 17, and that an
  entity's key is its name folded;
- stay within its footprint, judged by what changed on the copy: at most one new memory, message
  and session, the memory without a vector; at most one node that was already there changed,
  and nothing protected on it (an id, a key, an entity's name, a message, a stored memory's
  text, kind, slot, time or vector); no node removed unless deleting is allowed, and then at
  most one memory, message and session; no relationship removed but one `ABOUT`;
- change nothing when run a second time.

You then see the statement, what it would add, change and remove, and each check's result.
**Apply** has the worker check it once more and run it, and then hold the store against what the
copy became: if the two ever differ, the page says the change was applied but not as previewed,
and stops offering changes. The page gives a stored memory its vector when it has one to give.
**Undo last change** rebuilds the store from the log without it. It is offered for a change
made here, while that is the last thing to have changed the store and a replay of the whole log
is the store. A console write that stores the time it ran at ends that, and so does anything
else that makes a replay differ; the page then says what differs.

**The samples** are 26 requests over the three conversations (`harness/nl-samples.mjs`), each
recorded in all three modes, so the switches do what they would with the model loaded. Of the 78
replies, the run finds 71 right, 2 wrong and 5 stopped by a check. Three samples are there
because the model gets them wrong:

- *Remember that Tomás is back from Lisbon on the 20th* (the first conversation): it writes the
  entity keys `tomás` and `lisboa`, which would add a second Tomás and a second Lisbon, named
  Lisboa. The rule that a key is its name folded catches `tomás`, and Apply is withheld.
- *Where do tests live now, and where did they live before?* (the third): it reads a property the
  model does not have, `prevSlot`. `EXPLAIN` stops it before it runs.
- *Maya is vegan now* (the second): it stores a new fact and does not replace the memory that
  says she is pescatarian. Every check passes, because the store is still sound; the reply is
  just not what was asked. The preview shows that nothing is replaced. No check can tell you a
  sound change is the wrong one.

The samples were picked from about 120 requests tried on the model, most of them ones it answers
well, so those counts flatter it. Among the rest it declined plain questions ("Who owns the
payments service?"), stored a correction beside what it should have replaced, and unlinked the
wrong entity. [`expected/nl.txt`](expected/nl.txt) has every recorded reply with what the page
makes of it.

## What a turn does

`web/agent.js` runs each turn the same way, whether it comes from a script or from the input box.
The engine worker and the Node harness call the same code.

1. **Read memory.** A turn that asks something calls one tool: `recall` with the user's words and
   their vector, `connect` with two entity names, or `trace` with a memory's id.
2. **Write memory.** A turn that tells something calls `remember` with the message and its
   extraction: three statements (the message and its entities; the memories, each with its vector;
   the supersessions).
3. **Reply.** A scripted reply is text with `[[memory-id]]` citations, resolved against what step 1
   returned. A typed turn's reply is assembled from the tool's rows.

After every tool call the worker returns the statements that ran and the whole store, and the page
redraws from that.

## The memory

```
(:Message)-[:IN_SESSION]->(:Session)      what was said, and in which conversation
(:Message)-[:MENTIONS]->(:Entity)         the people, projects and places a message names
(:Memory)-[:FROM]->(:Message)             a fact, decision, preference or note, and where it came from
(:Memory)-[:ABOUT]->(:Entity)             what it is about: a memory links the entities it names
(:Memory)-[:SUPERSEDES]->(:Memory)        a newer memory in the same slot; nothing is deleted
```

The model follows Relate's cookbook recipes on agent memory (`data/SOURCE.md`); D2 lists what is
different here. `web/memory.js` holds the schema and every statement, and
[`expected/statements.cypher`](expected/statements.cypher) prints them as the page runs them.
[`data/agent-memory.ontology.json`](data/agent-memory.ontology.json) describes the same model as a
Neo4j Ontology Graph Spec 1.1 document: what each label, property and relationship type means,
the constraints and indexes, and the rules the engine does not enforce (`data/SOURCE.md` says
what it holds). The Ontology tab reads it, and "The ontology" below says how the two are kept
saying the same thing.

**A graph type declares all of it**: four labels, five relationship types, every property with its
type, the vector as `VECTOR<FLOAT32>(384)`. The engine then refuses, on every write, a
memory without its text or its kind, a vector of the wrong length, and an `ABOUT` edge between two
entities (M1). The vector is typed but not required, so a memory can be stored before it has one. The model has one `:Memory` label with a `kind`, not a label per kind, because a
graph type takes one source label per relationship type (ADR-0016). After the graph type come four
uniqueness constraints, a vector index on `Memory.embedding` (cosine) and a full-text index on
`Memory.text`.

**A memory with a slot replaces the current one in that slot.** "Use CockroachDB for the checkout
rewrite" has the slot `checkout rewrite/database`, as "Use Postgres…" had. The older memory gets
`current = false` and a `supersededAt`, and the newer one points at it with `SUPERSEDES`. Nothing
is deleted, so the agent can say what used to be true.

**The store is in memory** and rebuilt when a conversation starts (D4). What the page calls a new
session is a divider in one conversation on one store: the agent's context is empty by
construction, since a scripted turn sees nothing but its own tool's rows. In an application, the
two sessions would be two processes opening one `agent.rl` file. A store that outlives the tab
(OPFS) was left out of this version (ADR-0016).

## The ontology

A graph type is what the engine can be told. An ontology says the rest: what a `Memory` is and is
not, that `kind` is one of four words, that a memory comes from exactly one message, that at most
one memory in a slot is current. The document
([`data/agent-memory.ontology.json`](data/agent-memory.ontology.json)) follows the Neo4j
[Ontology Graph Specification](https://neo4j.com/docs/ontology-graph-spec/) 1.1, so other tools
can read it, and `web/ontology.js` reads it for the page and for the run alike.

**The schema stays where it was** (D10). `web/memory.js` `SCHEMA` is what the engine is given.
The document describes it, and the run fails when the two disagree: the graph type derived from
the document must be, byte for byte, the one the engine reads back, and the engine's 55
constraints and two search indexes must be the ones the document lists (M8). The tab shows the
same comparison as one line.

**What the engine does not enforce is checked by statements** (D11). Seventeen rules come out of
the document: the allowed values of `Memory.kind` and `Message.role`, the patterns of
`Entity.key` and `Memory.slot`, how many relationships a node has at each end, five invariants
that the document carries as Cypher, and that nothing stored is undeclared. Each is a statement
that returns its violations. The run holds every store the conversations build against them
after every turn. In the page, **Check the store** runs them on the store as it is: after
`MATCH (m:Memory) WHERE NOT m.current SET m.current = true`, which the graph type accepts, two of
them say what broke.

**The specification's SDK validates the document in the run, not in the page.** `harness/run.mjs`
decodes it with npm `@neo4j/ontology-graph-spec` through `lib/ogs.mjs` (ADR-0007) and runs all six
validation sets. The SDK ignores a field it does not know, so the run also compares the SDK's own
encoding of the document with the document, field by field (S1 to S3). The page reads the same
file as plain JSON and does not ship the SDK.

## Recall, in one statement

`RECALL` in `web/memory.js` (M5):

1. **Two searches** over every memory, current or not: the vector index, by meaning (keeping hits
   whose cosine similarity with the question is at least 0.2: M3, D3), and the full-text index, by
   words (M4). Each list is ranked, and the two are fused by reciprocal rank, so a memory both
   searches found comes first. Each row says which search found it, and how similar it was.
2. **Each of the best four is followed to its current version**, along `SUPERSEDES` (M6). A search
   may well find what used to be true. Asked "Did we pick Postgres for checkout?", the best match
   is the Postgres decision, and the graph knows it was replaced: the row that comes back is the
   CockroachDB decision, marked `update`, with the Postgres one as what it replaced.
3. **From there, out through shared entities**, up to two entities away, over current memories
   only. A memory reached this way scores half its seed's score per entity crossed (D7).

Every row carries the path that reached it, as node and relationship ids (M7), and the entities
the memory is about. That is what the page selects in NVL (N4).

The first step is why the vectors matter, and the third is why the memory is a graph. "Who should
I page about a billing outage?" shares no word with anything the agent was told, so the full-text
search finds nothing. The vector search finds four memories: Dana owns the payments service (a
cosine of 0.40), the checkout rewrite depends on it, Priya leads the rewrite, and Tomás works on
it. Nobody said Tomás is unreachable, and no search finds it: the memory that he is away next week
comes back through the graph, one entity away from the memory that he works on the rewrite.
[`expected/scenarios.txt`](expected/scenarios.txt) has every row of every recall, with its score,
how it was found and its path.

## What is scripted, and what an application would change

| On this page | In an application |
|---|---|
| The extraction for each message is in the scenario file (`remember.entities`, `remember.memories`). | A language model returns it as structured output. |
| The reply is in the scenario file, with citations checked against the tool's rows. | A language model writes it from the tool's rows. |
| Vectors come from all-MiniLM-L6-v2 (D3): from `data/embeddings.json` for the scripts' texts, from the model in the tab for typed ones. | The same call, to whichever embedding model the application uses. The index, the search and the recall statement take whatever vectors they are given; the graph type's dimension changes with the model. |
| A typed message is routed by rules (D8). | The model chooses the tool. |
| The console's Ask in English replays a small model's recorded replies, or runs it in the tab. Either way the statement is checked on a copy, and a change waits for you. | The same checks would stand between any model and the store. A larger model would be right more often; the checks would not be needed less. |
| The schema, the three remember statements, and the recall, connect and trace statements | The same. Over `relate serve --mcp` they are `write_cypher` and `read_cypher` calls. |
| The ontology is shown, searched and checked. | The same document is also what an extraction prompt is written from, and its rules can run after every write. |

## Setup

From the repository root, the shared setup (README.md): `uv sync` (the `relate-db` 1.3.0 binding,
for the native section). Then:

```bash
cd examples/03-wasm-agent-memory
ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer   # exact pins: @relate/relate-wasm 1.3.0, NVL 2.0.0, Transformers.js 4.3.2, WebLLM 0.2.89, the two typefaces, @neo4j/ontology-graph-spec 0.13.0, esbuild 0.28.2, playwright 1.63.0
npx playwright install chromium    # Playwright 1.63.0's Chromium, for the browser section (the same as examples 01 and 02)
./run.sh
```

- **Pins.** The Relate WASM bundle is pinned by its npm integrity in `package-lock.json`, and
  `lib/relate_wasm.mjs` refuses one that does not report 1.3.0. NVL and the two typefaces are
  pinned exactly in `package.json` and by integrity in the lockfile. `--omit=peer` skips NVL's
  unused neo4j-driver peer. The brand files are in `data/brand/` (`data/SOURCE.md`).
  Transformers.js is pinned the same way, and brings the onnxruntime-web it was built against.
  It also depends on `onnxruntime-node`, which nothing here loads: `ONNXRUNTIME_NODE_INSTALL=skip`
  stops that package's install script from fetching CUDA libraries on linux.
  The embedding model is pinned in `web/embed.js` `MODEL`: its Hub revision and the size and
  sha256 of each of its four files. `data/embeddings.json` names the model it was made with, and
  `build.mjs` refuses one made with another.
- **The embedding model is never needed to run or build.** `harness/embed.mjs` needs it, by hand,
  when a scripted text changes: it fetches the four files into `<repo>/.cache/ex03-embedder/`
  once, then works offline.
- **Nor is the model that writes Cypher.** WebLLM is pinned like the other packages and shipped
  as example 02 ships it. Its WebGPU model library is pinned in `web/nl-model.js` `MODEL_LIB`
  (a commit and an SRI hash), and `PUBLISHED_MODEL` in the same file pins the weights: their repository on
  the Hugging Face Hub at a commit, their size, and the hashes of their chat config and
  tokenizer. `harness/nl-record.mjs` needs the system's Chrome and a GPU, by hand, when a sample
  request or the model changes: with `--published` it loads the pinned weights from the Hub as
  a visitor's browser does (with `--model <dir>`, weights from a directory, for a model not yet
  published), records every sample through the page itself, and rewrites
  `data/nl-canned.json`. Then `./run.sh` shows what moved.
- **A new Relate release** moves with the repository's other pins (ADR-0005; AGENTS.md, "Engine
  pins move together"): here `package.json` and its lockfile, `ver` in `run.sh`, and `RELATE` in
  `web/memory.js` and `build.mjs`. Re-run `./run.sh` and re-check every NOTES.md row.
- **The Ontology Graph Spec SDK** is a development dependency, pinned at the version examples 01
  and 02 pin (0.13.0). Only `harness/run.mjs` loads it.
- **Node** 20 or later.

## `run.sh`

| Mode | Does |
|---|---|
| *(none)* | Offline: the Node sections, then the browser section, then the native section; diffs `out/` against `expected/`. |
| `--update` | Rewrites `expected/` from this run. Read the diff first. |
| `--site` | `npm run build`, then serves `dist/` at `/relate-examples/03-wasm-agent-memory/` as GitHub Pages does (`lib/serve.mjs`; `EX03_PORT`, default 8703). |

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
| `statements.cypher` | `harness/run.mjs` | The schema and the statement behind each tool, as the page runs them. |
| `scenarios.txt` | `harness/run.mjs` | All three conversations through `web/agent.js` and `web/memory.js` on Relate 1.3.0 WASM: every tool call's rows (score, how each memory was reached, its path), what each remember stored, every reply and its citations. Then every remember run a second time, which must change nothing. |
| `ontology.txt` | `harness/run.mjs` | The ontology (D10, D11). What the specification's SDK says of the document: all six validation sets, and that it has no field the specification lacks. The document against the engine: the same property types, required properties, uniqueness constraints, relationship ends and search indexes, and a derived graph type that is the engine's own, byte for byte. The 17 rules the engine does not enforce, each with its statement, held against every store after every turn (41 turns), and against two stores that a write the graph type accepts has broken. What each of the document's questions returns, and the parameters the tab picks for it on each store. What the tab's search finds for nine queries, and where its picture puts each circle. What the document says about the page (colours, the kinds' colour groups, the embedding model, which statement writes each relationship) against the code. |
| `typed.txt` | `harness/run.mjs` | Twelve turns nobody scripted: questions, one that shares no word with the note it finds, one that asks for a source, two entities to connect, notes that name known entities; then a note and a question that have no vector, stored and found by their words. |
| `probes.txt` | `harness/run.mjs` | M1–M7, each a minimal repro on Relate 1.3.0 WASM, with vectors made for the probe so every similarity is known exactly. Then what the model's vectors say about eight pairs of the scripts' texts: five that share no word and are found by meaning, one found both ways, two unrelated. |
| `nl.txt` | `harness/nl.mjs` | Ask in English, without the model. The prompt: each conversation's card in each mode, and the sha256 of `web/nl.js`. The screens against 26 statements, good and bad, and what the clock, engine-id and may-write tests make of a statement's text. M9–M15, each a minimal repro. 37 statements the checks stop, each by the check that is there for it: a vector written behind backticks, a bulk edit, every link removed and two memories deleted at once among them. Then the 78 recorded replies: that each prompt is the one the page builds today, the reply, each check's result, a read's rows, a change's additions, changes and removals with its counters and its second run, and whether it is right, judged against a reference statement that is itself held to the checks. Last, a change applied, held against what its copy became, given its vector and undone; the same after a console statement the engine refused and after one that moved no counter, both of which spend engine ids; the two cases where a clock in the log withholds Undo or stops changes; and what happens if a store is ever not what its copy became. A recorded prompt the page would no longer send, or a verdict that no longer holds, fails the run. |
| `browser.txt` | `harness/drive.mjs` | The page in headless Chromium against `dist/` at the Pages sub-path, with its production CSP: boot; the logo and both typefaces loaded; every scripted turn (equal to the Node section's, with what NVL holds equal to the store, what NVL has selected equal to the returned paths, and the rest disabled); the buttons; typed turns, found by meaning with the vectors that come with the page, and two without a vector, found by words; the list; the console, with two refused writes and a result whose paths get highlighted; the toggles, a theme change among them; the whole graph inside the panel once the layout rests (N3); the Ontology tab, equal to the Node section's findings throughout (the picture NVL holds, with each label opened and every circle inside the panel; the search, typed into its box; a part's detail; the way from the model to the store and back; the rules, on the store and on the two broken ones; every question, with its parameters and rows; a theme change); Ask in English from the recorded replies (all 78, equal to the Node section's in outcome, problems, changes and rows; a read the checks stop shown read-only and kept out of the console's box; then a question, a request that is no sample, the two switches, a note previewed, applied, given its vector and undone, a change the checks stop, the console's own refused sample run between a preview and Apply, a preview gone stale and made again, a delete, Undo withheld after a console write; then `?nl=off`, `?nl=live` with no WebGPU, a `?nl-model=` that is no URL, and `?nl=live` given a stand-in adapter: the model offered, nothing loaded, and the recordings answering); nothing requested from any other origin; no console errors or CSP violations. NVL draws to a canvas, so these read NVL's own state, not pixels (N4, N5). |
| `native.txt` | `harness/native.py` | Every statement the conversations ran (55), and every read among the recorded replies that the checks pass (14), replayed on native Relate 1.3.0 with the same parameters: the same rows, ids, scores and paths included. The graph type refuses the same writes natively. |

## The GitHub Pages site

`dist/` follows the site contract (site/README.md, ADR-0002):
- One CSP `<meta>`: `script-src 'self' 'wasm-unsafe-eval'`, `worker-src 'self'`,
  `connect-src 'self' https://huggingface.co https://*.hf.co https://raw.githubusercontent.com`.
  The scripted conversations and the recorded replies fetch nothing from any other origin. The
  embedding model's four files come from the Hugging Face Hub the first time the visitor types
  something the page has no vector for. The model that writes Cypher comes from the Hub too, and its
  WebGPU library from `raw.githubusercontent.com`, both only when the visitor presses Load
  (`site.json` `connect`).
- Relative URLs only.
- Every dependency in a versioned `assets/<name>-<version>/` directory, with its licence:
  - `relate-1.3.0`, 6.7 MB, of which the WASM is 2.5 MB compressed;
  - `nvl-2.0.0`, 1.3 MB;
  - `transformers-4.3.2`, 14.9 MB (3.9 MB compressed): Transformers.js and onnxruntime-web's
    WebAssembly build, requested only when the embedding model is (T2);
  - `web-llm-0.2.89`, 6.2 MB (2.2 MB compressed): WebLLM, requested only when the visitor loads
    the model that writes Cypher;
  - `public-sans-5.3.0` and `ibm-plex-mono-5.3.0`;
  - `relate-brand-1.0`: the logo, favicons and mascot.
- `data/embeddings.json`, 172 kB (55 kB compressed): the scripts' vectors.
- `data/agent-memory.ontology.json`, 29 kB (8 kB compressed): the ontology, as it is written.
- `data/nl-canned.json`, 29 kB (6.5 kB compressed): the model's recorded replies.
- 63 files, 30.3 MB (9.2 MB compressed). Without the embedding runtime and WebLLM, which a visit
  that plays the scripts and asks the samples never requests, 9.2 MB (3.2 MB compressed).

`build.mjs` bundles the page and its three workers with esbuild and keeps Relate, NVL,
Transformers.js and WebLLM outside the bundles, so a code change never invalidates the versioned
assets. It fails if the stylesheet's brand colours differ from the kit's, if the page names an
asset the build did not write, or if a sample request lacks a recorded reply in any mode.

The page writes one storage key, `ex03.theme` in `localStorage` (ADR-0003). The origin is shared
with every other Pages site of the account (example 01's NOTES.md, "Changes the port made"): keep
nothing private in it. A typed note stays in the tab's memory and is gone when the tab closes.
The embedding model's files are kept in the Cache API as `ex03-models`. Once the model is loaded, WebLLM
keeps its files under its own names, `webllm/config`, `webllm/model` and `webllm/wasm`,
which it gives no way to change (L1): the one exception to the `ex03` prefix.

## Browser support

A current browser with module workers and WebAssembly; the browser section runs it in Chromium.
Nothing needs WebGPU or OPFS, and the scripted conversations need no download beyond the page. Typing your own text fetches the embedding model once (23 MB, and the 15 MB runtime from this site); it runs on WebAssembly, one thread. Asking the console in English replays recorded replies, which needs nothing more. Running the model itself fetches about 295 MB once, when you press Load, and needs WebGPU with 16-bit shaders: Chrome or Edge on desktop, Safari 26, Firefox on Windows or macOS. The graph needs a canvas. On a narrow screen the conversation sits
above the memory.

## Credits and licences

[THIRD_PARTY.md](THIRD_PARTY.md) has every component. In short:
- Relate 1.3.0 (Apache-2.0).
- NVL 2.0.0 (proprietary, used with Neo4j's permission).
- Transformers.js 4.3.2 (Apache-2.0) and onnxruntime-web (MIT), shipped; all-MiniLM-L6-v2
  (Apache-2.0), fetched from the Hugging Face Hub at a pinned revision and never shipped.
- WebLLM 0.2.89 (Apache-2.0), shipped. Its WebGPU model library comes from
  `mlc-ai/binary-mlc-llm-libs` at a pinned commit, checked against an SRI hash and never shipped.
- The model that writes Cypher: a fine-tune of Qwen2.5-Coder-0.5B-Instruct (Qwen team,
  Apache-2.0) made by the repository owner for this graph model. Its weights (Apache-2.0) are
  fetched from the Hugging Face Hub at a pinned commit when the visitor loads the model, and
  never shipped; its recorded replies ship as data.
- Public Sans and IBM Plex Mono (SIL Open Font License 1.1).
- The Relate logo, favicon and mascot, from the Relate brand kit v1.0: Relate's trademarks,
  supplied by the repository owner and used as the kit's rules say (NOTES.md D9).
- The memory model and the shape of the recall statement follow Relate's cookbook
  (<https://relatedb.ai/cookbook/>, Apache-2.0); nothing is copied from it (`data/SOURCE.md`).
- The ontology is written for this example, in the format of the Neo4j Ontology Graph
  Specification 1.1.0 (Apache-2.0). Its SDK (Apache-2.0) is used by the run and not shipped.
- The conversations were written for this example. The people and projects are invented.

## Files

| Path | What |
|---|---|
| `web/` | the page: `index.html`, `style.css`, `app.js` (the page thread), `engine.worker.js` (Relate, and the log of its writes), `embed.worker.js` (the embedding model, started only for typed text), `llm.worker.js` (WebLLM, started only when the model that writes Cypher is loaded). The modules: `memory.js` (the schema and the tool statements), `agent.js` (scripted and typed turns), `embed.js` (the pinned model, and where a text's vector comes from), `graph.js` (the drawing, with NVL), `ontology.js` (the ontology read as written: its graph type, rules, search and picture, for the page and the run alike), `ontology-tab.js` (the Ontology tab). Ask in English: `nl.js` (the prompt, the reply's forms and the screens: the file the model was trained with, copied byte for byte), `nl-model.js` (where the model is pinned, and how a recorded reply is found), `nl-check.js` (the checks on a scratch copy, the log, undo: for the worker and the run alike), `ask.js` (the block in the console). `vendor-entry.mjs` is NVL's bundle entry. |
| `data/` | `scenarios/` (the three conversations), `embeddings.json` (the vector of every text the scripts use), `agent-memory.ontology.json` (the memory model as an Ontology Graph Spec 1.1 document), `nl-canned.json` (the model's recorded replies to the sample requests), `brand/` (the brand kit's files the page uses), `SOURCE.md` (formats and provenance), `LICENSE-relate.txt`, `LICENSE-onnxruntime.txt` |
| `harness/` | `run.mjs` (the Node sections, the ontology's among them), `typed.mjs` (the typed turns it plays), `nl.mjs` (the Ask in English section, and how a recorded reply is judged), `nl-samples.mjs` (the sample requests and their references), `nl-record.mjs` (writes `data/nl-canned.json` from the real model, by hand), `embed.mjs` (writes `data/embeddings.json`, by hand), `drive.mjs` (Chromium; `--smoke` against a deployed URL, `--live` for the embedding model in the tab), `native.py` |
| `build.mjs`, `site.json`, `run.sh` | the static site, its entry in the Pages site, the regression run |
| `screenshot.png` | the picture on this example's card on the Pages index: turn 7 of the first conversation, dark theme. Retake it with `node harness/drive.mjs --smoke --screenshot screenshot.png` after `npm run build` |
| `expected/` | what `run.sh` diffs against |
| [`../../lib/relate_wasm.mjs`](../../lib/relate_wasm.mjs), [`../../lib/serve.mjs`](../../lib/serve.mjs), [`../../lib/ogs.mjs`](../../lib/ogs.mjs) | shared with the other examples: the Relate WASM helpers, the Pages emulator, and the Ontology Graph Spec through its SDK (the run only) |
