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

## Audit four runbooks

The demo also layers [three more runbooks](audit/Runbook/) over the original vault. Start from a fresh copy for this check.

```sh
audit=$(mktemp -d)
dir=examples/01-fundamentals
cp -R "$dir/vault/." "$audit/"
cp -R "$dir/audit/Runbook/." "$audit/Runbook/"
for check in stale missing targets; do
  relate query -d "$audit" --read-only --mode table "$(cat "$dir/$check.cypher")"
done
```

The last query checks the label and status of *every* `USES` target. It also reports a runbook with no such link. Try adding `[[Note/other]]` beside `[[Decision/outbox]]` in the copy of `reconciliation.md`. Even an accepted `Note` fails this check. The output is capped at 20 findings. Remove `LIMIT 20` and use `--max-rows 0` for a full report.

Before editing, only retry cites a superseded decision. Settlement has no link. Refund cites outbox **and** a typo, so only [targets.cypher](targets.cypher) flags it. Reconciliation passes all three. The [rename exercise](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=rename) shows why checking for empty status and body can help locate a stub. A real sparse note can match too. See [Relate issue #1957](https://github.com/relatedb/relate/issues/1957).

## When the status disagrees with the links

Reset the [runbook playground](https://johnymontana.github.io/relate-examples/04-markdown/playground/#runbook) and select **Mark queue accepted**. The same experiment runs under `queue_still_accepted` in the fundamentals demo.

```sh
copy=$(mktemp -d)
dir=examples/01-fundamentals
cp -R "$dir/vault/." "$copy/"
sed 's/status: superseded/status: accepted/' "$dir/vault/Decision/queue.md" > "$copy/Decision/queue.md"
for check in targets stale inconsistent; do
  relate query -d "$copy" --read-only --mode table "$(cat "$dir/$check.cypher")"
done
```

**Check every target** returns zero rows because queue is an accepted Decision. **Stale runbooks** still finds retry. [Inconsistent status](inconsistent.cypher) identifies queue and its accepted replacement outbox, even if no runbook uses queue.

In CI, check target validity, follow replacement edges and compare statuses independently. This consistency check assumes a complete replacement. For [partial replacements](../02-coding-agent-context/) review the affected aspect first.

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
