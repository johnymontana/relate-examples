# Fix a stale runbook

From the [example 04 directory](../../) run

```sh
uv run demo --example fundamentals
```

**One stale instruction becomes zero**

To try this by hand, make a temporary copy of the vault. Run both queries before editing.

```sh
vault=$(mktemp -d)
cp -R examples/01-fundamentals/vault/. "$vault/"
echo "$vault/Runbook/retry.md"
relate query -d "$vault" --snapshot-format markdown --read-only --mode table "$(cat examples/01-fundamentals/stale.cypher)"
relate query -d "$vault" --read-only --mode table "$(cat examples/01-fundamentals/missing.cypher)"
```

In the file printed above, change `queue` to `outbox`. Repeat just the two `relate query` commands. Both return zero rows.

Try `queu` instead. [Stale runbooks](stale.cypher) misses this typo. [Missing or inactive](missing.cypher) catches runbooks without a link to an accepted decision.

## Convert the vault and back

From the example 04 directory, pack the original notes into a Parquet-backed Relate file, then convert it to a fresh Markdown directory.

```sh
work=$(mktemp -d)
relate clone --to-snapshot-format parquet \
  examples/01-fundamentals/vault "$work/copy.rl"
relate clone --to-snapshot-format markdown \
  "$work/copy.rl" "$work/converted"
relate query -d "$work/converted" --read-only --mode table \
  "$(cat examples/01-fundamentals/stale.cypher)"
```

The original links survive the round trip. Compare the converted notes with the originals if you need to check for whitespace or frontmatter changes.
