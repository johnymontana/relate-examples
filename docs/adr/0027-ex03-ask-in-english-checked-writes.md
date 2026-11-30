# Example 03's console takes requests in English: a small model writes one statement, and a change runs only after a dry run and a confirmation

Status: accepted · Decided: 2026-11-27 (03's D12 to D14) · Scope: example 03 · Amended by ADR-0028 (the default once the weights are published)

ADR-0017 keeps example 03's agent scripted, and rejects a language model in the tab for three
reasons: a gigabyte before the first reply, WebGPU only, and nothing to diff. The repository owner
then asked for an "Ask in English" input in the page's Cypher console, backed by a small model
fine-tuned for this one graph model (Qwen2.5-Coder-0.5B-Instruct, Apache-2.0, about 290 MB as
4-bit weights), which writes Cypher both to read the memory and to change it. Each of the three
reasons had to be answered, and writes raise a fourth: Relate's WASM build has no transactions
(ADR-0006), so a statement a model wrote cannot be tried on the store and rolled back.

**The console only.** The chat stays scripted, as ADR-0017 decided: the agent's replies and
extractions are still the scenario files', and a typed turn is still routed by rules (03's D8).
This amends one sentence of ADR-0017, its rejection of a language model in the tab, and only for
the console; its decision stands.

**The model is optional, and off by default until it is published** (D12). `?nl=` picks one of
three modes:

- `canned`, the default, answers a fixed set of sample requests from the model's recorded replies
  (`data/nl-canned.json`) and says plainly that it knows nothing else. The weights are not
  published yet, so this is what a visitor gets. `?test=1` means `canned`.
- `live` loads the model in the tab through WebLLM 0.2.89 on WebGPU, as example 02 does
  (ADR-0020), with the WebGPU library its base model already has (L4). Nothing is fetched until
  the visitor asks, and the page states the size first. Without WebGPU, or with no weights to
  load, it says why and falls back to the recordings.
- `off` removes the block, and the engine worker then keeps no log.

The scripted conversations never touch any of it, so the page still starts at once in any browser.

**A reply is one Cypher statement or a refusal, and it is checked, not constrained** (D13). The
prompt is a card of what the store holds and the visitor's words; the card's last line says what
the visitor has allowed (`read`, `read-write`, `read-write-delete`), which is what the two switches
set. `web/nl.js` builds the prompt and screens a statement's text. It is the file the model was
trained and scored with, copied byte for byte and never adapted here: the prompt the page sends
must be the prompt the model learnt.

**A read** passes a screen of its text, `EXPLAIN` (M9) and a run on a scratch copy before the
console's own `query()` runs it on the store. A statement that does not pass is shown read-only,
and never put in the console's box.

**A change never reaches the store before it has run on a copy.** The engine worker logs every
statement that wrote to the store or by its text could have, with its raw parameters, a refused
one included: it changed nothing, but it spent engine ids (M10). A scratch copy is a second
database in the same WASM instance, rebuilt by replaying that log (M11), and it must equal the
store before anything is tried on it: nodes, relationships, engine ids and a fingerprint of
every vector. On the copy, a generated change must: pass the screen; run; leave standing every
rule the engine does not enforce (the ontology's rules through `web/ontology.js`, D11, and an
entity's key as its folded name); stay within its footprint (at most one new memory, message
and session, under ids the page supplies and without a vector; at most one node that was there
changed, and nothing protected on it; nothing removed that may not be); and change nothing when
run a second time, judged by the copy's state (M12). The visitor then sees the statement, what
it would add, change and remove, and each check's result. **Apply** makes the worker check it
once more, run it, and hold the store against what the copy became; **Undo last change**
rebuilds the store from the log without it. The worker's apply operation runs nothing that has
not just passed there, whatever the page thread sends it. That is said of this one operation:
the console's own operation runs whatever the visitor types, as it always did, and the read
operation the Ontology tab uses is unchecked, and stops the page if a statement it ran wrote.

**The model never runs in `run.sh`** (ADR-0004). The recorded replies are the real model's, made
by `harness/nl-record.mjs` in the system Chrome and never edited. Each is kept under the sha256 of
its prompt, so the run fails with a `PIN:` line when the page would no longer send that prompt,
and each is marked right, wrong or refused by a check, judged against a reference statement
(D14). `out/nl.txt` holds every reply with everything the page does to it, and the browser section
holds the page to the same.

## Considered options

- **Grammar-constrained decoding, or a JSON wrapper** as example 02 uses (its W2). The model was
  trained to reply with a bare statement, a wrapper costs tokens on every reply, and a grammar
  needs a parser for the Cypher subset. Checking after the fact needs neither. Kept in reserve.
- **Tool calls for changes**, as the page's own `remember` is. Safe by construction, but it is not
  text to Cypher, which is what the model is for.
- **Trusting the graph type.** It accepts a replaced memory made current again (M8), a memory with
  no source message, and even a node of a label it does not declare (M9).
- **The shared dump helper** (`lib/replay.mjs`) to make the copy. It refuses temporal and vector
  properties, which this store has. The log replays the statements themselves.
- **Running the model in the regression run.** CI has no GPU, and the output is not byte-stable
  across machines.
- **`live` as the default.** Not while the weights are unpublished. Once they are pinned
  (`web/nl-model.js` `PUBLISHED_MODEL`), which mode is the default is a decision to take then.

## Consequences

- A statement that passes every check can still be the wrong change: one recorded sample stores a
  new memory beside the one it should have replaced. The preview, which shows that nothing is
  replaced, and the recorded verdicts are what address this. No check does.
- The copy is only as faithful as the log. Three things can make a replay differ from the
  store, and each was met: a statement that stores what a clock or a random function returned
  (M15), a statement the engine refused, which spends engine ids (M10), and a statement that
  moves no counter and spends one all the same (M12). The log therefore holds every statement
  that could write, and nothing rests on it being complete: the copy must equal the store
  before a change is tried, the store must equal what the copy became once it is applied, and
  Undo is offered only while a replay of the whole log is the store. When one of these fails
  the page says which and what differs, and tries or undoes nothing until the conversation is
  restarted.
- What reads a statement's text (the screens for a clock, a random number, an engine id, a
  vector written by name) is an early refusal with a plain reason, not a guarantee: a name in
  backticks can hide from a pattern. The guarantees are the equalities above, the rules and
  the footprint, which look at what the statement did to the copy.
- The checks hold a store to all of its rules, so a store that a console write has already broken
  refuses every generated change until the visitor restarts the conversation.
- WebLLM's Cache API names are a second library exception to ADR-0003 (L1). The CSP's
  `connect-src` gains `raw.githubusercontent.com`, for the model library, which is fetched and
  never shipped (ADR-0009). `dist/` grows by 6.2 MB (WebLLM), requested only in `live` mode.
- `data/embeddings.json` gains the text of the one note the run applies, so that the run gives a
  stored memory its vector without a model (ADR-0017's rule for scripted texts).
- A new model means one command, `node harness/nl-record.mjs --model <dir>`, then reading what
  moved in `out/nl.txt`. Publishing the weights means filling in `PUBLISHED_MODEL`, the credits
  and, if they are not on the Hugging Face Hub, `site.json` `connect`, then recording again.
