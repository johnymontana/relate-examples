# Fix a stale runbook

From the [example 04 directory](../../) run

```sh
uv run demo --example fundamentals
```

**One stale instruction becomes zero**

Read [stale.cypher](stale.cypher). Change `queue` to `outbox` in a copy of [retry.md](vault/Runbook/retry.md) and re-run it. The demo also clones the edited vault to a Parquet-backed .rl and back to a new directory. Compare the two resulting links, since formatting can change.

```sh
cd examples/01-fundamentals
relate query -d vault --snapshot-format markdown --read-only --mode table "$(cat stale.cypher)"
relate query -d vault --read-only "$(cat missing.cypher)"
```

Try `queu` instead. The stale query misses this typo. The second query catches runbooks without a link to an accepted decision. A missing target can exist in the graph as a stub.
