# Follow Obsidian wikilinks

From the [example 04 directory](../../) run

```sh
uv run demo --example obsidian
```

**Which trip needs review?**

The winter trip links to Trails, which links to a closed route notice. The summer trip follows Valley. [Trips to review](closures.cypher) follows both hops and checks the tags and notice status.

```sh
dir=examples/07-obsidian
uv run vault-project obsidian "$dir/notes" maps-vault
relate query -d maps-vault --read-only --mode table "$(cat "$dir/closures.cypher")"
relate query -d maps-vault --read-only --mode table "$(cat "$dir/backlinks.cypher")"
```

Choose a fresh output directory. In the [playground](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=obsidian), reopen the route and repeat the first query. No trip qualifies. The [backlinks](backlinks.cypher) to Trails still include Winter and Atlas. Atlas mentions Trails twice, by section and alias. The adapter deduplicates the pair, retains tags and skips inline code and ambiguous aliases. It supports a subset of Obsidian syntax. Compare projected notes by their original path because generated IDs can change.
