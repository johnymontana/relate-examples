# Investigate Relate’s own ADRs

From the [example 04 directory](../../) run

```sh
uv run demo --example adrs
```

**145 paths vs. 144**

[Explore the report](https://johnymontana.github.io/relate-examples/04-markdown/adr-report/). The demo materializes 749 short ADRs in a temporary directory from [the v1.6.0 metadata](../../docs/adr-report/nodes.json). It runs seven read-only Cypher queries, including a title search for `checkpoint`. Bodies are omitted. Counts cover 332 accepted, 324 proposed and 93 superseded records, 3,084 citations and 124 replacements.

[omitted.cypher](omitted.cypher) asks whether one particular accepted replacement was omitted (145 paths, 86 distinct readers). [none.cypher](none.cypher) asks whether the reader cites zero accepted replacements (144 paths, 85 readers). ADR-0155 cites ADR-0144 and ADR-0158 but omits ADR-0176. Inspect the reason for a citation before changing it.

To independently reproduce the snapshot, run from the example 04 directory. The script compares the original results with those from the compact vault. Add `--save` to regenerate the report after a successful comparison.

```sh
git clone --depth 1 --branch v1.6.0 https://github.com/relatedb/relate.git working/relate
uv run examples/03-relate-adrs/analyze.py --docs working/relate/docs
```
