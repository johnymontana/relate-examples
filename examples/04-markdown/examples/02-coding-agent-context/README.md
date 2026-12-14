# Give an agent project context

From the [example 04 directory](../../) run

```sh
uv run demo --example context
```

**ADR-12 and the Coverage test**

In fictional Better Cartography, the old single-raster decision governs Exporter. The accepted replacement requires incremental tile updates. Follow [AGENTS.md](AGENTS.md) in this folder to find the replacement, requirement and test. Compare the proposed streaming idea and rejected cloud-only approach. The query assumes one replacement step. For longer chains choose an explicit policy and check for forks and cycles. See the [controlled task](../../experiments/agent-lab/).

The two optional patterns in [context.cypher](context.cypher) preserve the requirement when the test link disappears. In [Architecture](https://johnymontana.github.io/relate-examples/04-markdown/playground/#context), remove VERIFIES and rerun. [untested.cypher](untested.cypher) now lists Offline. A linked Markdown test describes a check. It cannot tell you whether the code passed.

The [chain](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=chain) accepts ADR-19. Compare [endpoint selection](chain.cypher) with [checking each step](strict.cypher) after rejecting ADR-12. The [partial replacement](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=aspect) adds a fictional ADR-20 to separate delivery from storage. [delivery.cypher](delivery.cypher) reads the aspect of the relationship. Both exercises use variations on the base notes generated in [exercises.py](../../browser/exercises.py).
