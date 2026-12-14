# Follow Obsidian wikilinks

From the [example 04 directory](../../) run

```sh
uv run demo --example obsidian
```

**One backlink to Trails**

The Atlas links to a section in Trails and to the same file by alias. The adapter deduplicates the pair, retains frontmatter tags and skips inline code. Run `uv run vault-project obsidian examples/07-obsidian/notes maps-vault` and query [backlinks.cypher](backlinks.cypher). This handles a small subset of Obsidian syntax. Ambiguous aliases are skipped.
