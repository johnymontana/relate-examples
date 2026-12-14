# Read an Open Knowledge Format bundle

From the [example 04 directory](../../) run

```sh
uv run demo --example okf
```

**9 concepts, 14 links and 8 source edges**

The [Acme Retail Markdown](acme_retail/) is included. Run [sources.cypher](sources.cypher) directly on the bundle for a join using nested metadata. Native loading yields zero typed edges. Build a separate projection for repeated traversals.

```sh
uv run vault-project okf examples/06-open-knowledge-format/acme_retail acme-vault
relate query -d acme-vault --read-only "$(cat examples/06-open-knowledge-format/shared.cypher)"
```

Gross margin and revenue share the revenue recognition policy. [retired.cypher](retired.cypher) finds two documents citing the legacy metric. Read both before proposing edits. The adapter skips index.md and log.md, resolves local Markdown links and bundle-relative source resources, and deduplicates by endpoints and type. Trust policies and round-trip export are outside its scope.
