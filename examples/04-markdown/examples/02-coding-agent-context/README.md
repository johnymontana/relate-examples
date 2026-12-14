# Give an agent project context

From the [example 04 directory](../../) run

```sh
uv run demo --example context
```

**ADR-12 and the Coverage test**

In fictional Better Cartography, the old single-raster decision governs Exporter. The accepted replacement requires incremental tile updates. Follow [AGENTS.md](AGENTS.md) in this folder to find the replacement, requirement and test. Compare the proposed streaming idea and rejected cloud-only approach. The query assumes one replacement step. For longer chains choose an explicit policy and check for forks and cycles. See the [controlled task](../../experiments/agent-lab/).

[Offline](vault/Requirement/Offline.md) requires a crew to update one area without connectivity and keep the other tiles. [Coverage](vault/Test/Coverage.md) describes how to check both conditions. Download tiles A and B, disconnect the device, update A and open both tiles offline. A should have changed and B should be intact.

The two optional patterns in [context.cypher](context.cypher) preserve the requirement when the test link disappears. In [Architecture](https://johnymontana.github.io/relate-examples/04-markdown/playground/#context), remove VERIFIES and rerun. [untested.cypher](untested.cypher) now lists Offline. A linked Markdown test describes a check. It cannot tell you whether the code passed.

The [chain](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=chain) accepts ADR-19. Compare [endpoint selection](chain.cypher) with [checking each step](strict.cypher) after rejecting ADR-12. The [partial replacement](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=aspect) adds a fictional ADR-20 to separate delivery from storage. [delivery.cypher](delivery.cypher) reads the aspect of the relationship. Change ADR-20’s aspect to storage. Its text still describes delivery. The mismatch is intentional, so compare the relationship property with the note before acting. Both exercises use variations on the base notes generated in [exercises.py](../../browser/exercises.py).

## Remove a test link locally

Run from the example 04 directory. This copies the fixture, removes the verification link in the copy and keeps the test description.

```sh
dir=examples/02-coding-agent-context
sample=$(mktemp -d)
cp -R "$dir/vault/." "$sample/"
sed '/^VERIFIES:/d' "$dir/vault/Test/Coverage.md" > "$sample/Test/Coverage.md"
relate query -d "$sample" --read-only --mode table \
  --param 'component="Exporter"' "$(cat "$dir/context.cypher")"
relate query -d "$sample" --read-only --mode table "$(cat "$dir/untested.cypher")"
```

The first result keeps ADR-12 and Offline with empty test fields. The second flags Offline. In the browser, **Trace matching links** shrinks from four links to three. A missing link tells us to check the documentation and the actual tests.

If a replacement retires only the delivery policy, storage can still depend on the original decision. Check for conflicts within each aspect before changing the status of the whole document.

The longer traversal follows one to eight replacement links. A decision nine links away is out of range. Neither traversal detects cycles. In the partial replacement fixture, a plain wikilink list on ADR-19 establishes the relationship type. The other two notes use a list of `target` and `aspect` pairs to put properties on those edges.
