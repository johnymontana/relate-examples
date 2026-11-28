# Example 02 holds the ontology as a graph, searches it for a focused prompt, and commits its vectors

Status: accepted · Decided: 2026-11-26, revised 2026-11-27 (02's D17, D19, D20, D30, D39; P28–P30, P32, T1, T2) · Scope: example 02

The companies ontology's full grounded prompt is about 21,000 tokens by the harness's estimate
(D16). The in-browser models have an 8k context (ADR-0020). They need the part of the ontology a
question is about. A missed element should cost detail, never existence.

**The document is also a graph, in a second in-memory store** (`web/ontograph.js`, D19). It is a
separate `RelateDb` handle beside the data store (P32), so a generated query can never see it, and
only the engine's `retrieve` op reaches it. It holds 168 `Element` nodes: one per node type,
relationship type, property, guidance note and cookbook entry. They are linked by `HAS_PROPERTY`,
`FROM`, `TO` and `USES`, under a VECTOR index (384, cosine) and a FULLTEXT index. **One statement
runs both searches** (P30): a full-text search on the question's content words (P29) and a vector
search on its vector (P28). Then:
- the alias match comes first and is always kept whole;
- the vector search only adds to it, within a score floor and a margin;
- when neither finds anything, the few elements nearest in meaning are kept anyway, marked as below
  the floor, so a question worded far from the ontology still gets the parts nearest it;
- hops add what each seed needs: a relationship's ends, a property's owner, a node type's finders,
  the notes and examples that use it, and the relationship types between selected node types.

The **focused** prompt is the whole structure, plus the meaning layers of the selected elements
only (D17). The Ontology view's search runs the same retrieval, so a visitor sees what the focused
prompt would be given for their words, and why (D39).

**The vectors are committed, made in Chromium** (D20, T1), as example 03's are (ADR-0017). Every
text searched by meaning has its all-MiniLM-L6-v2 vector (q8, at a pinned revision) in
`data/embeddings.json`: each element's text, each question and paraphrase, and each `search_text`
of a question or a recording, and the Ontology view's example searches, 230 vectors in all. Each is keyed by the sha256 of its text.
`harness/embed.mjs` makes them in Playwright's Chromium with the tab's settings, never with the
library's Node backend, whose numbers differ (03's T5). They are rounded to 5 decimals. The news
chunks' vectors are the same model's (`data/SOURCE.md`), so a reply's `search_text` can search the
news by meaning. The regression run checks the file and never embeds.

**What the measurements showed** (`retrieval.txt`; gold elements are the ones each reference query
uses):

| | 43 questions: gold elements found | per question | 10 paraphrases: found | per question |
|---|---|---|---|---|
| alias match alone | 215 of 217 (99.1%) | 19.9 | 20 of 49 (40.8%) | 11.0 |
| vector search alone | 198 (91.2%) | 21.8 | 46 (93.9%) | 22.4 |
| both, as built | 216 (99.5%; all of them for 42 questions) | 25.9 | 46 (93.9%) | 24.6 |

These are the figures after the revision of 2026-11-27 (D19): a plural in -ies now meets its
singular ('companies', 'company'), the full-text search returns 16 hits instead of 12, and the
nearest elements are kept when nothing else is found. Before it, the alias match alone held 212 in
18.4 elements a question and the combination 216 in 24.8; the paraphrases did not move.

**On the 43 questions, the alias match alone did better than the vector search.** The
questions are worded close to the ontology's names and aliases. The vector stage adds 1 gold
element there, for 6.0 more elements a question. It earns its place on the ten paraphrases
(`data/paraphrases.json`), which are worded away from the ontology: there the alias match finds
fewer than half and the vector search does the work. An earlier recipe fused the two ranked lists by
reciprocal rank. It found 208 of 217, fewer than the alias match alone, and was replaced. The recipe
was tuned on these same questions, so the figures flatter it.

In the evaluation (`data/eval/`), gpt-6-luna on the focused prompt answered 42 of 43 (15 of 15
controls, 27 of 28 traps), at about 5,000 prompt tokens. On the full grounded prompt, at about
17,100, it answered 41. Qwen3.5 4B in the tab, for which the focused prompt exists, answered 24 of
43 with it and 7 with the schema alone (README, "What the evaluation showed"). The focused rows were
asked again after the revision of 2026-11-27, which changed 17 of the 43 focused prompts; before
it, luna had 40 and the 4B model 25.

## Considered options

- **Alias matching alone, with no vectors**: no file to keep in step and no model, and as good on
  the 43 questions. But a visitor's own wording is the case that matters, and there it found 40.8%.
  Rejected.
- **The ontology in the data store**: one handle fewer, but a generated query could read or match
  it, and its label would have to enter the data's graph type. Rejected.
- **Searching in JavaScript** over an array: it would work. But the page is about Relate, and one
  statement that combines vector search, full-text search and graph hops is what example 03 shows
  for memory. Rejected.
- **Embedding in the tab at start-up**: every vector would be fresh, but the page would need a model
  download before the first ask, and the run would need the network. Rejected, as in ADR-0017.

## Consequences

- A page worker that holds both stores pays for both in its one WebAssembly memory: 17.8 to
  35.7 MB more (P32).
- A searched text that changes needs `node harness/embed.mjs` run again. The run fails with
  `PIN: the embeddings: …` until it is (AGENTS.md, "Example 02's vectors and recorded answers").
- **A text the file lacks is embedded in the tab** (D30), as ADR-0017 does for example 03:
  Transformers.js and onnxruntime-web's WebAssembly build ship with the page, and the model's files
  are fetched from the Hub at the pinned revision, checked against their sha256s and cached as
  `ex02-models` (ADR-0003). That is a question of the visitor's own, asked with the focused prompt,
  and a model's `search_text`. The committed vector always comes first, so the model starts only
  then, never under `?test=1` and never for the recorded answers. It gives the committed vectors
  exactly (T2). When it cannot load, retrieval uses the question's words alone (`mode: 'words'`),
  which the paraphrase figures above show is weaker, and a reply whose `search_text` has no vector is
  not run (`no-vector`). The page says which, and why.
