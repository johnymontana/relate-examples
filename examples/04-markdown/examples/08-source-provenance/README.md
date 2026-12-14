# How many sources do three reports cite?

From the example 04 directory, run the full experiment or inspect the two queries separately.

```sh
uv run demo --example provenance
dir=examples/08-source-provenance
relate query -d "$dir/vault" --read-only --mode table "$(cat "$dir/counts.cypher")"
relate query -d "$dir/vault" --read-only --mode table "$(cat "$dir/sources.cypher")"
```

[Three reports](vault/Report/) describe a bridge opening. [Count their sources](counts.cypher) and [find the pair that shares one](sources.cypher).

| Valley cites | Reports | Distinct sources | Pair sharing a source |
| --- | ---: | ---: | --- |
| Bulletin | 3 | 2 | Alpine and Valley |
| Interview | 3 | 2 | FieldNotes and Valley |

The demo changes Valley’s citation in a temporary copy. The counts stay the same while the pair changes. Distinct sources can still rely on the same account. Read them before treating their claims as independent evidence.
