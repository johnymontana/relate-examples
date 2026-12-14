# Moving the examples from Relate 1.3.0 to 1.6.0

These observations come from the examples and the two pinned WASM builds. Each section
links to a regression test or a runnable reproduction.

## A full-text filter that changed

Run these statements separately against a new database.

```cypher
CREATE FULLTEXT INDEX memory_text FOR (m:Memory) ON EACH [m.text];

CREATE (:Memory {current:true, text:'kenji bun'}),
       (:Memory {current:false, text:'bun'});

MATCH (m:Memory)
SEARCH m IN (FULLTEXT INDEX memory_text FOR 'kenji bun' WHERE m.current = true LIMIT 8)
SCORE AS s
RETURN m.text AS text;
```

On 1.3.0 WASM the last statement returns `kenji bun`. On 1.6.0 WASM and the 1.6.0 CLI,
`m.current = true` is rejected as an invalid search predicate. Replacing the value with
a parameter also fails on the CLI. A diagnostic that identifies the supported predicate
or required index declaration would help when migrating an existing query.

This version works on both WASM builds.

```cypher
MATCH (m:Memory)
SEARCH m IN (FULLTEXT INDEX memory_text FOR 'kenji bun' LIMIT 8)
SCORE AS s
WITH m, s WHERE m.current = true
RETURN m.text AS text;
```

The filter runs **after** the limit. A current note ranked ninth would never reach the
filter. Check your recall requirements before changing the order. On the same index,
`FOR '"kenji bun"'` without the predicate now matches the phrase. Version 1.3.0 rejected
the quoted query. See [example 03, M4](../examples/03-wasm-agent-memory/NOTES.md).

## Checksums based on text

```cypher
RETURN toString(40175000000.0) AS revenue
```

The first annual revenue in the companies CSV renders as `40175000000.0` in 1.3.0 WASM
and `4.0175E10` in 1.6.0 WASM. The number is the same. Hashes of its text differ.
The store check saw changes for AnnualRevenue, Investment and Organization. The native and
WASM digests agree on 1.6.0, and the 43 reference queries still return the same rows.
`toString([1, 2])` now returns `[1, 2]`. Earlier it failed.
See [example 02, P15](../examples/02-wasm-text2cypher/NOTES.md).

## Browser storage and transactions

The [extraction demo](../examples/01-wasm-extract/NOTES.md) checks the catalog before
exporting the snapshot. Its older fixtures use JSON value encoding 2 and `MDBWAL01`.
New snapshots use encoding 4 and `MDBWAL03` (R10). The format guards read both pairs.
A writable open of a legacy snapshot can generate a schema mirror even if the first
statement only reads the graph (R22). A documented snapshot export and restore API would
let clients avoid tracking these internal formats.

The WASM handle exposes `begin()`, `commit()` and `rollback()`. Sending `BEGIN` as
Cypher still produces a syntax error. The [R2 probe](../examples/01-wasm-extract/harness/probes.mjs)
checks rollback, commit and partial completion of an autocommitted script.

## Markdown references

In the [rename exercise](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=rename)
two stale links still join on the same stub. A built-in query for unresolved targets
with their referring files would make this easy to check in CI. In the demo the browser
can compare the graph with the original file list.
