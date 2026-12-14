# Example 04 · Ten Markdown recipes

[Edit a vault in your browser](https://johnymontana.github.io/relate-examples/04-markdown/playground/) · [Explore 749 architecture decisions](https://johnymontana.github.io/relate-examples/04-markdown/adr-report/) · [Download example 04](https://johnymontana.github.io/relate-examples/04-markdown/markdown.zip)

Which runbook still follows a retired decision? Which two metrics rely on the same source? What should an agent recall after a project changes its test command? Try these questions with real Markdown files and Cypher.

## Quick start

Install the [Relate 1.6.0 CLI](https://github.com/relatedb/relate/releases/tag/v1.6.0) on your PATH. The first query uses only the CLI and the sample files.

### Get the files

[Download the ZIP](https://johnymontana.github.io/relate-examples/04-markdown/markdown.zip) and unpack it, then skip to the `cd` command below. Or clone the repository. The optional checkout selects the code tested for the article. The article links to the following revision, which updates only this README to record the tested commit.

```sh
git clone https://github.com/johnymontana/relate-examples.git
git -C relate-examples checkout f7a3eb9a0771e637df2e2570d35916de5b55453a
```

### Find the stale runbook

Start in the directory containing `relate-examples`. Run the rest of the commands here and in the article from `relate-examples/examples/04-markdown` unless otherwise noted.

```sh
cd relate-examples/examples/04-markdown
relate --version
relate query -d examples/01-fundamentals/vault \
  --snapshot-format markdown --read-only --mode table \
  "$(cat examples/01-fundamentals/stale.cypher)"
```

Look for `retry | queue | outbox`. The retry runbook uses the queue decision, which the outbox decision supersedes. Both links point to `queue`. The last column gives the replacement instructions.

`--snapshot-format markdown` selects the storage format. `--markdown` prints query results as a Markdown table.

### Run the recipes

Install [uv](https://docs.astral.sh/uv/getting-started/installation/) for the Python scripts in recipes 1–9. It can install Python 3.11 or later. Recipe 10 checks WebAssembly with Node.js 22+. If Node is missing or older, `uv run demo --all` prints a link to the browser playground for that recipe.

```sh
uv sync --locked
uv run demo --example fundamentals
uv run demo --all
```

The recipes run in temporary directories. In `fundamentals`, the script fixes the link and repeats the query. Look for an empty `after` array.

For the article’s [persistent memory example](examples/04-reviewable-memory/#create-a-working-copy), run `uv run vault-memory init` once before `uv run vault-memory recall --project shop`. The demo commands leave no working vault behind.

Run `uv run demo` for a menu, or choose a recipe by name or number below. With Node.js 22+ installed, `./run.sh` also runs the tests and checks WebAssembly results against the expected output.

## Choose a question

| Recipe | `uv run demo --example` | Expected result |
| --- | --- | --- |
| [1. Fix a stale runbook](examples/01-fundamentals/) | `fundamentals` | One stale instruction becomes zero |
| [2. Give an agent project context](examples/02-coding-agent-context/) | `context` | ADR-12 and the Coverage test |
| [3. Investigate Relate’s own ADRs](examples/03-relate-adrs/) | `adrs` | 145 paths vs. 144, then a one-word edit reveals the extra path |
| [4. Review an agent memory](examples/04-reviewable-memory/) | `memory` | npm, then pnpm, then a blocked conflict |
| [5. Read existing memory layouts](examples/05-memory-adapters/) | `adapters` | Three synthetic layouts, one recovered link each |
| [6. Read an Open Knowledge Format bundle](examples/06-open-knowledge-format/) | `okf` | 9 concepts, 14 links and 8 source edges |
| [7. Follow Obsidian wikilinks](examples/07-obsidian/) | `obsidian` | Only the winter trip needs review |
| [8. Check source independence](examples/08-source-provenance/) | `provenance` | Three reports cite two sources |
| [9. Promote a lesson from an event trace](examples/09-hybrid-memory/) | `hybrid` | A rule turns three events into one proposal |
| [10. Run Relate in WebAssembly](examples/10-browser-wasm/) | `browser` | Five datasets, eight exercises and a read-only check |

## Try the browser exercises

Start with [Stale runbooks](https://johnymontana.github.io/relate-examples/04-markdown/playground/#runbook). Run the query, expand **Trace matching links** and click **SUPERSEDES** to select its wikilink. Choose **Use outbox** and run again. The row disappears. Each shortcut edits the Markdown. On a phone, **Hide Cypher** makes room for the results and **Back to editor** returns to the selected file. You can also type directly. **Reset** restores the current example or OKF view.

| Experiment | Change to try | What to check |
| --- | --- | --- |
| [Link syntax](https://johnymontana.github.io/relate-examples/04-markdown/playground/#links) | Make RELATED a list | Two edges to the same guide |
| [Architecture](https://johnymontana.github.io/relate-examples/04-markdown/playground/#context) | Remove VERIFIES | Offline loses its test |
| [OKF](https://johnymontana.github.io/relate-examples/04-markdown/playground/#okf) | Compare Original and Projected | Nine nodes in each, zero vs. 22 links |
| [Memory](https://johnymontana.github.io/relate-examples/04-markdown/playground/#memory) | Accept pnpm, then Bun | Two accepted replacements compete for one job |
| [Audit](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=mixed) | Remove the typo | Only retry and settlement still fail |
| [Status check](https://johnymontana.github.io/relate-examples/04-markdown/playground/#runbook) | Reset, then mark queue accepted | Check every target passes while Stale runbooks still finds retry |
| [Rename](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=rename) | Fix retry first, then outbox | The stub survives the first edit |
| [Citation](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=search) | Inspect Replacement dates, then cite ADR-0176 | The two citation queries now agree |
| [December 1](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=history) | Correct ADR-0144 | One status change reveals the path through ADR-0155 |
| [Chain](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=chain) | Reject ADR-12 | Only the endpoint query still returns ADR-19 |
| [Partial replacement](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=aspect) | Move ADR-20 to storage | No decision covers delivery |
| [Obsidian](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=obsidian) | Reopen the route | The winter trip clears review and both backlinks remain |
| [Conflicts](https://johnymontana.github.io/relate-examples/04-markdown/playground/?exercise=conflict) | Compare Recall with Omit inner scope, then accept Bun | A different project can hide pnpm. Two local replacements block CLI recall. |

## Working with your files

Start with a trusted copy and `--read-only`. For new projects, put each node under `Label/key.md`. Use stable keys, YAML properties and quoted lists of wikilinks for named edges. Run queries from the directory above the label folders. For existing conventions, use `uv run vault-project --help` to build a separate disposable view. It can include sensitive note bodies. Keep it private. The `vault-memory` commands edit files in a working copy, so inspect changes before accepting an instruction.

The [agent-lab experiment](experiments/agent-lab/) includes a reproducible container check and four conditions for a future coding-agent study. The published results cover deterministic queries and isolation only.

## Verify and rebuild

Run `uv run pytest -q` for the integration tests. Regenerate the five browser datasets with `uv run browser/datasets.py` and `uv run browser/exercises.py`. See [the ADR dataset](examples/03-relate-adrs/) and [browser build](examples/10-browser-wasm/) for the two other build steps. The gallery build turns `docs/` into `dist/` and adds the ZIP. You can also [serve the unbuilt playground locally](examples/10-browser-wasm/). [Relate documentation](https://relatedb.ai/docs/) covers installation, the CLI and storage formats.

## Credits

Original example code is [MIT licensed](LICENSE). The [Relate v1.6.0](https://github.com/relatedb/relate/tree/v1.6.0) runtime and extracted ADR metadata are covered by the [Apache license](docs/playground/RELATE-LICENSE.txt) and [third-party notices](docs/playground/THIRDPARTY-NOTICES.md). The report shortens ADRs to selected metadata and links. The [Acme Retail fixture](https://github.com/johnymontana/neo4j-okf/tree/694929d501140b0c316a8bacdbdaae3286c4582e/bundles/acme_retail) includes only Markdown from neo4j-okf under [its license](examples/06-open-knowledge-format/LICENSE). The playground includes the original Markdown and a transformed copy.

### Check the published layout locally

With the full repository setup, run `./run.sh` here, then `node browser/check.mjs`.
This optional check uses the gallery’s Playwright installation and serves `dist/` under the
Pages path. It runs all five tabs, both OKF views and all eight exercises at phone and desktop widths and checks that arrows
stay clear of the labels in the Architecture graph.
