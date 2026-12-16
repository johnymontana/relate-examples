# Investigate Relate’s own ADRs

From the [example 04 directory](../../) run

```sh
uv run demo --example adrs
```

**145 paths vs. 144**

[Explore the report](https://johnymontana.github.io/relate-examples/04-markdown/adr-report/). The demo materializes 749 short ADRs in a temporary directory from [the v1.6.0 metadata](../../docs/adr-report/nodes.json). It runs eight read-only Cypher queries with the v1.7.0 CLI, including a title search for `checkpoint`. Bodies are omitted. Counts cover 332 accepted, 324 proposed and 93 superseded records, 3,084 citations and 124 replacements.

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

## What changed on December 1?

[Replay the correction](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=history) or inspect `december_1` in `uv run demo --example adrs`. The offline sample keeps the metadata and internal links of four decisions. ADR-0144 starts as proposed. Two accepted decisions already supersede it. Run **Missing at least one**, choose **Correct ADR-0144** and rerun. Changing only its status reveals the path from ADR-0155 through ADR-0144 to ADR-0176.

The [earliest public version](https://github.com/relatedb/relate/blob/eb2e7a3a1b528c7103f20db3095fdc34b49e29ff/docs/adr/0155-bulk-writes-batched-unwind.md) already mentioned the test suite. The November migration turned that prose reference into a graph edge. The December commit marked 63 accepted and 23 proposed decisions as superseded. These 86 records are distinct from the 86 citing ADRs in the release query. None of the IDs overlap.

Of the 145 paths in the release, **139 pass through one of 29 decisions corrected on December 1**. See `corrections` in the history script’s output. It compares the status change with the middle node of each path. The totals below reflect every change between snapshots.

| Relate snapshot | Missing at least one | Replacement dated later |
| --- | ---: | ---: |
| [November 19 migration](https://github.com/relatedb/relate/commit/2517a16d2c8193111ca14069dfefc52d5cc1a336) | 10 | 4 |
| [December 1 corrections](https://github.com/relatedb/relate/commit/ca8e72b57a97984cf911e9dfe91fb3f9d365e868) | 116 | 47 |
| 1.6.0 | 145 | 47 |

To check the historical records, use a full Git clone with both commits and their parents. Skip the clone if you already have one and pass its path to [history.py](history.py).

```sh
git clone https://github.com/relatedb/relate.git working/relate-history
uv run examples/03-relate-adrs/history.py working/relate-history
```

The script reads Git objects into temporary directories. It checks all 47 later paths against the December snapshot and verifies the compact exercise against the four original files from the parent of the December commit. Unrelated files in that parent contain invalid YAML, so the before/after comparison opens only those four files.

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
