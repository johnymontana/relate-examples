# Give an agent project context

From the [example 04 directory](../../) run

```sh
uv run demo --example context
```

**ADR-12 and the Coverage test**

In fictional Better Cartography, the old single-raster decision governs Exporter. The accepted replacement requires incremental tile updates. Follow [AGENTS.md](AGENTS.md) in this folder to find the replacement, requirement and test. Compare the proposed streaming idea and rejected cloud-only approach. The query assumes one replacement step. For longer chains choose an explicit policy and check for forks and cycles. See the [controlled task](../../experiments/agent-lab/).
