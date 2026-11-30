# Example 02's data store is built in memory from the ontology document, behind a write guard

Status: accepted · Decided: 2026-11-26, revised 2026-11-27 (02's D8–D10, D13, D24, D25, D37, D42 to D45, D50; P1–P3, P6, P33–P39) · Scope: example 02 · Supersedes ADR-0013

ADR-0013 kept example 02's store in memory, rebuilt on every visit, under a graph type derived from
the ontology. Its reasons rested on a 38-node demo graph that loaded in milliseconds. That made two
things cheap: a rebuild after any query whose counters moved, and running the source app's DDL
unchanged after the graph type. The store now holds a 15,176-node slice of companies2 (ADR-0019). It
is built from the document's own mappings (D8). The build takes about 4 to 6 seconds in Node and
8 to 9 seconds in headless Chromium, and the page asks dozens of queries of it. A second store
holds the ontology (ADR-0021).

**The store stays in memory and is built on every visit**, in the engine worker (`web/engine.js`).
There is no OPFS store. The build serves queries early: the structured tables load first, and a
query runs between batches while the news chunks still load. Its answer says so
(`store.complete` false; D9).

**The ontology is still the engine's contract.** `web/ddl.js` `storeSchema` derives, from the
curated document alone:
- the graph type, with typed properties, NOT NULL, and one source and one target label per
  relationship type, which needs shared labels (P10);
- the KEY constraints, then the constraints the graph type must already carry (P12);
- every index.

The DDL is strict (D13), and the order is forced (P1, P2). Relate refuses every write the document
forbids (P3, `store.txt`). The load MERGEs nodes and CREATEs relationships (D10). That is
consistent with ADR-0006, because the unit is the whole load: it runs only on an empty store, a
failed load is thrown away with its handle and never resumed, and `runPlan`'s report is the
completion marker.

**A generated query runs on the writable store, behind a guard that stops a write before it runs**
(D24). The guard keeps ADR-0013's rebuild after a write, but as the last of three steps, because a
rebuild now costs seconds and a write should usually be stopped before it runs:
1. the linter's write rule refuses a write keyword in code, or a procedure call not on its
   read-only list (D22);
2. the engine's own plan (`EXPLAIN`, never run: P5) refuses an operator that writes (P34);
3. if a statement's counters move anyway (P33), the store is built again in a fresh handle before
   the answer (`outcome: 'wrote'`).

The queries the page builds itself go the same way: the Ontology view's figures (the engine's
`profile` op, D37), its Checks section (the document's rules as checks, the engine's `checks` op,
which the page asks for by id, D50) and the Ask view's result graph (the entities a result names, the
relationships between them and a node's neighbours, D42) are statements made from the document, each
run through `query`, under the guard.

Each step covers a gap in another. The query plan hides a subquery's body, which the linter reads.
The linter misses `ALTER CURRENT GRAPH TYPE ADD`, which the query plan shows. `session.txt` pins the guard on
30 write shapes and six reads: the linter stopped 29 writes and the query plan one, and the store's digest
did not change. Steps 1 and 2 are best-effort, reading text and a plan: only step 3, the counters, is
complete. A read-only in-memory handle is still no way out, because it starts empty (P6).

**A worker that traps or stalls is replaced, never reused** (D25). `web/engine-client.js` gives an
op 30 seconds, then spawns a new worker, sends `init` and the last `build` again, and fails the op
that stalled without retrying it (01's R14). Rows cross the worker boundary in a transfer form: at
most 1,000 by default, column types beside them, and vectors and long strings summarised (P35).

## Considered options

- **An OPFS store kept between visits**: a return visit would skip the build. But it brings one
  opener per store across tabs (01's R11), a layout to migrate whenever the data or Relate changes,
  and a store that every other site on the shared origin can alter (01's NOTES). The build is short
  and the page usable during it. Rejected.
- **A rebuild after a write as the only guard** (ADR-0013's, now step 3): kept as the last step; alone, every write would cost seconds and a rebuild.
- **The linter alone, or the query plan alone**: each misses a shape the other catches (above). Rejected.
- **A read-only handle**: impossible in memory (P6).

## Consequences

- WebAssembly cannot be interrupted from outside. A runaway query is stopped only by the client's
  30-second timeout, and the worker's replacement then rebuilds the store, about 9 seconds in
  headless Chromium.
- Steps 1 and 2 are heuristics. A write shape both miss is caught by step 3 only after it ran, with
  the rebuild's cost. The linter's read-only procedure list is a copy of the engine's `READ` modes
  on 1.3.0: a procedure it lacks is refused.
- The 30-second timeout counts only the time an op runs. An op that waits for the store is not
  timed, but one that stalls once it runs still costs a rebuild, and is shown as an engine failure,
  never as a verdict on the query.
- ADR-0013's other reasons still hold. An in-memory store has no lock between tabs and no layout to
  migrate. A visitor cannot leave it corrupted.
