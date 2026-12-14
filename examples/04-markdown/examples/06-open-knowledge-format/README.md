# Read an Open Knowledge Format bundle

From the [example 04 directory](../../) run

```sh
uv run demo --example okf
```

## Original bundle · Browser or CLI

Relate reads the [Acme Retail files](acme_retail/) as nine nodes with no edges. The 17 Markdown files include seven indexes and one log. Only the nine concept files become nodes. [sources.cypher](sources.cypher) joins the `sources` list on each `:metrics` node to the relative path of a `:policies` node.

```sh
relate query -d examples/06-open-knowledge-format/acme_retail --read-only --mode table \
  "$(cat examples/06-open-knowledge-format/sources.cypher)"
```

Expect three rows. Gross margin cites two policies and revenue cites one.

## Projected vault · Browser or CLI

In the [OKF playground](https://johnymontana.github.io/relate-examples/04-markdown/playground/#okf), choose **Original** and run **Metric policies** to repeat the join. Run **Count notes and links** in both views. Switching views keeps the selected query when both views support it. **Projected** uses `:Note` nodes. The original join returns zero rows here. Run **Retired metrics** to find two documents that cite the legacy formula, then **Shared policy** to see which metrics depend on revenue recognition.

To see which citations depend on status, choose **Mark legacy metric stable** and rerun **Retired metrics**. The two rows disappear. Edits stay in each copy independently. The browser does not rerun Python.

To build the same projection locally, choose a fresh output directory.

```sh
uv run vault-project okf examples/06-open-knowledge-format/acme_retail acme-vault
relate query -d acme-vault --read-only --mode table "$(cat examples/06-open-knowledge-format/retired.cypher)"
relate query -d acme-vault --read-only --mode table "$(cat examples/06-open-knowledge-format/shared.cypher)"
```

The [sample metric definition](acme_retail/metrics/gross-margin.md) reports a drop of four to six percentage points. This example follows citations without recalculating the metric from transactions.

The adapter skips `index.md` and `log.md`, resolves local links and bundle-relative resource references, and deduplicates by endpoints and type. The result has 14 `LINKS_TO` and 8 `SOURCED_FROM` edges. The original files stay untouched.
