# Promote a lesson from an event trace

From the [example 04 directory](../../) run

```sh
uv run demo --example hybrid
```

**Three events become one proposal**

A deterministic [query](events.cypher) recognizes a failed export, a preview and a successful retry in `events.rl`. The script creates a proposed memory with a session pointer. Run once in a clean workspace.

```sh
uv run examples/09-hybrid-memory/hybrid.py
uv run vault-memory --vault working/hybrid/vault recall --project maps
cat working/hybrid/vault/Memory/preview.md
uv run vault-memory --vault working/hybrid/vault approve preview
uv run vault-memory --vault working/hybrid/vault recall --project maps
```

The first recall is empty. The second returns the preview instruction. The trace remains in the separate database. Decide which evidence may be copied into version control before using real data.
