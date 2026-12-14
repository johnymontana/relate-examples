# Read existing memory layouts

From the [example 04 directory](../../) run

```sh
uv run demo --example adapters
```

**Three synthetic layouts, one recovered link each**

`claude` preserves a descriptive name that conflicts with the filename. `openclaw` selects MEMORY.md and dated daily files, excluding USER.md. `basic` recognizes explicit relation bullets and observations. Unknown targets are logged and skipped. These fixtures illustrate documented conventions. No third-party clients or real memories are loaded.

```sh
uv run vault-project basic examples/05-memory-adapters/basic basic-vault
relate query -d basic-vault --read-only "$(cat examples/05-memory-adapters/links.cypher)"
```

Use a curated input and a fresh destination. The adapters copy bodies and selected metadata. Generated keys can change between builds. Join on `path` across snapshots.

## From a relation to an edge

Compare [Payments.md](basic/Payments.md) with `basic-vault/Note/n0002.md` after running the commands above.

| Original entry | Generated frontmatter |
| --- | --- |
| `permalink: payments` | `permalink: "payments"` |
| `- [fact] Payments need a persistent receipt.` | `observations: ["[fact] Payments need a persistent receipt."]` |
| `- depends_on [[Ledger]]` | `BM_DEPENDS_ON: ["[[Note/n0001]]"]` |
| `- depends_on [[Unknown]]` | No edge. The original bullet stays in the body. |

The generated note keeps `path: "Payments.md"`. Use that path to identify the note across rebuilds.
