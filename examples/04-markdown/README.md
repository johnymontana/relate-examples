# Relate Markdown examples

[Edit a vault in your browser](https://johnymontana.github.io/relate-examples/04-markdown/playground/) · [Explore 749 architecture decisions](https://johnymontana.github.io/relate-examples/04-markdown/adr-report/) · [Download example 04](https://johnymontana.github.io/relate-examples/04-markdown/markdown.zip)

Which runbook still follows a retired decision? Which two reports rely on the same source? What should an agent recall after a project changes its test command? Try these questions with real Markdown files and Cypher.

## Quick start

Install [Relate CLI 1.6.0](https://github.com/relatedb/relate/releases/tag/v1.6.0) on your PATH and [uv](https://docs.astral.sh/uv/getting-started/installation/). Use Python 3.11+ (uv can install it). Node.js 22+ runs the optional WebAssembly check. The examples include all the data they need. No database service, model account or API key is required.

```sh
git clone https://github.com/johnymontana/relate-examples.git
cd relate-examples/examples/04-markdown
relate --version
uv sync --locked
uv run demo --example fundamentals
uv run demo --all
```

The first result should say `retry → queue → outbox`. The script edits a temporary copy and runs the same query again. Look for an empty `after` array. Run `uv run demo` for a menu. Use a number or name to select one example. All paths below assume the example 04 directory.

If you only want to run the Cypher, the first example needs just the Relate CLI.

```sh
relate query -d examples/01-fundamentals/vault --read-only --mode table \
  "$(cat examples/01-fundamentals/stale.cypher)"
```

## Choose a question

| Example | `uv run demo --example` | Expected result |
| --- | --- | --- |
| [1. Fix a stale runbook](examples/01-fundamentals/) | `fundamentals` | One stale instruction becomes zero |
| [2. Give an agent project context](examples/02-coding-agent-context/) | `context` | ADR-12 and the Coverage test |
| [3. Investigate Relate’s own ADRs](examples/03-relate-adrs/) | `adrs` | 145 paths vs. 144 |
| [4. Review an agent memory](examples/04-reviewable-memory/) | `memory` | npm until approval, then pnpm |
| [5. Read existing memory layouts](examples/05-memory-adapters/) | `adapters` | Three synthetic layouts, one recovered link each |
| [6. Read an Open Knowledge Format bundle](examples/06-open-knowledge-format/) | `okf` | 9 concepts, 14 links and 8 source edges |
| [7. Follow Obsidian wikilinks](examples/07-obsidian/) | `obsidian` | One backlink to Trails |
| [8. Check source independence](examples/08-source-provenance/) | `provenance` | Alpine and Valley share Bulletin |
| [9. Promote a lesson from an event trace](examples/09-hybrid-memory/) | `hybrid` | Three events become one proposal |
| [10. Run Relate in WebAssembly](examples/10-browser-wasm/) | `browser` | Five datasets, six exercises and a read-only check |

## Working with your files

Start with a trusted copy and `--read-only`. For new projects, put each node under `Label/key.md`. Use stable keys, YAML properties and quoted lists of wikilinks for named edges. Run queries from the directory above the label folders. For existing conventions, use `uv run vault-project --help` to build a separate disposable view. It can include sensitive note bodies. Keep it private. The `vault-memory` commands edit files in a working copy, so inspect changes before accepting an instruction.

The [agent-lab experiment](experiments/agent-lab/) includes a reproducible container check and four conditions for a future coding-agent study. The published results cover deterministic queries and isolation only.

## Verify and rebuild

Run `uv run pytest -q` for the integration tests. Regenerate the five browser datasets with `uv run browser/datasets.py` and `uv run browser/exercises.py`. See [the ADR dataset](examples/03-relate-adrs/) and [browser build](examples/10-browser-wasm/) for the two other build steps. Pages serves `docs/`. [Relate documentation](https://relatedb.ai/docs/) covers installation, the CLI and storage formats.

## Credits

Original example code is [MIT licensed](LICENSE). The [Relate v1.6.0](https://github.com/relatedb/relate/tree/v1.6.0) runtime and extracted ADR metadata are covered by the [Apache license](docs/playground/RELATE-LICENSE.txt) and [third-party notices](docs/playground/THIRDPARTY-NOTICES.md). The report shortens ADRs to selected metadata and links. The [Acme Retail fixture](https://github.com/johnymontana/neo4j-okf/tree/694929d501140b0c316a8bacdbdaae3286c4582e/bundles/acme_retail) includes only Markdown from neo4j-okf under [its license](examples/06-open-knowledge-format/LICENSE). The playground includes a transformed copy.

### Check the published layout locally

With the full repository setup, run `./run.sh` here, then `node browser/check.mjs`.
This optional check uses the gallery’s Playwright installation and serves `dist/` under the
Pages path. It runs all six exercises at phone and desktop widths and checks that arrows
stay clear of the labels in the Architecture graph.
