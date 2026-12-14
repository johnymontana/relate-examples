# Investigate Relate’s own ADRs

From the [example 04 directory](../../) run

```sh
uv run demo --example adrs
```

**145 paths vs. 144**

[Explore the report](https://johnymontana.github.io/relate-examples/04-markdown/adr-report/). The demo materializes 749 short ADRs in a temporary directory from [the v1.6.0 metadata](../../docs/adr-report/nodes.json). It runs eight read-only Cypher queries, including a title search for `checkpoint`. Bodies are omitted. Counts cover 332 accepted, 324 proposed and 93 superseded records, 3,084 citations and 124 replacements.

[omitted.cypher](omitted.cypher) asks whether one particular accepted replacement was omitted (145 paths, 86 distinct readers). [none.cypher](none.cypher) asks whether the reader cites zero accepted replacements (144 paths, 85 readers). ADR-0155 cites ADR-0144 and ADR-0158 but omits ADR-0176. Inspect the reason for a citation before changing it.

## When was the replacement recorded?

[chronology.cypher](chronology.cypher) returns the same 145 paths as the first query, with the citing ADR’s date and the replacement’s date. In the [explorer](https://johnymontana.github.io/relate-examples/04-markdown/adr-report/), select **Replacement dates** to filter these paths. The demo prints the counts under `chronology`.

| Replacement relative to citing ADR | Paths |
| --- | ---: |
| Later | 47 |
| Earlier | 29 |
| Same day | 8 |
| At least one date missing | 61 |

The query compares ISO dates from the frontmatter. Only 84 paths have both dates. ADR-0155 is dated October 1, 2026 and ADR-0176 October 7. These dates tell us nothing about when an editor last changed the links. Each row counts a path, so a citing decision can appear more than once.

## Reproduce the results on the full release

Run these commands from the [example 04 directory](../../#quick-start). The first command downloads the Relate source. Skip it if you already have v1.6.0 in `working/relate`. The analysis script compares all eight results against the compact vault. Add `--save` to regenerate the report after a successful comparison.

```sh
git clone --depth 1 --branch v1.6.0 \
  https://github.com/relatedb/relate.git working/relate
docs=working/relate/docs
queries=examples/03-relate-adrs
uv run "$queries/analyze.py" --docs "$docs"
relate query -d "$docs" --read-only --max-rows 0 --json \
  "$(cat "$queries/omitted.cypher")"
relate query -d "$docs" --read-only --mode table \
  --param 'term="checkpoint"' "$(cat "$queries/search.cypher")"
```

The first CLI query returns all 145 paths as JSON. The second searches the full-text title index declared in `docs/ontology.yaml`. Look for ADR-0163, which describes snapshot conversion. Try [the browser exercise](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=search) to run both citation queries against 14 records with the links between them. **Missing at least one** finds 0155 → 0144 ← 0176. **Missing all** returns zero. **Replacement dates** shows the six-day gap. Choose **Cite ADR-0176** and rerun the first query. Both now return zero. For a title search, switch to **Title index** and change `checkpoint` to `imports`.

### Timing the citation query

On an Apple M4 Max, I warmed the filesystem cache with one run of `omitted.cypher` against the full `docs/` directory, then timed ten fresh CLI processes. The median was 74 ms from launch to receiving all 145 rows as JSON. Relate reported a median of 2.4 ms for the query itself.
