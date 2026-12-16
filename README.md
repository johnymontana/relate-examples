# Relate examples

[Open the gallery](https://johnymontana.github.io/relate-examples/) · [Download the ten Markdown recipes](https://johnymontana.github.io/relate-examples/04-markdown/markdown.zip) · [Relate](https://github.com/relatedb/relate)

Run Cypher in your browser with **Relate 1.7.0**. Each example starts without an API key.
For a quick first query, open [04 · Runbook](https://johnymontana.github.io/relate-examples/04-markdown/playground/#runbook) and run **Stale runbooks** before editing.

| Demo | Try it | Code and setup |
| --- | --- | --- |
| 01 · [Extract a knowledge graph](https://johnymontana.github.io/relate-examples/01-wasm-extract/) | Pick an ontology and review entities and links extracted locally by GLiNER. Download the graph and open it with the CLI. | [Extraction](examples/01-wasm-extract/) |
| 02 · [Ask about companies](https://johnymontana.github.io/relate-examples/02-wasm-text2cypher/) | Compare queries written with a schema alone and with a full ontology. Check each answer against a reference query. | [Text2Cypher](examples/02-wasm-text2cypher/) |
| 03 · [Trace an agent’s memory](https://johnymontana.github.io/relate-examples/03-wasm-agent-memory/) | Watch a conversation populate a graph. Follow the paths that explain what the agent recalls in a later session. | [Agent memory](examples/03-wasm-agent-memory/) |
| 04 · [Query a Markdown vault](https://johnymontana.github.io/relate-examples/04-markdown/) | Edit Markdown, follow links between architecture decisions, or inspect the Open Knowledge Format and agent memory projections. | [Markdown mode](examples/04-markdown/) |

The exercises use WebAssembly. Example 01 also fetches model weights. Example 02 can replay saved
model replies and 03 includes precomputed vectors. Their optional live models have separate requirements.
The evaluation in 02 records the original 1.3.0 prompts. The replay executes the saved Cypher on 1.7.0.

## Run the ten recipes in example 04

Install [uv](https://docs.astral.sh/uv/) and the [Relate 1.7.0 CLI](https://github.com/relatedb/relate/releases/tag/v1.7.0).
The first nine recipes use Python and the CLI. Recipe 10 and `./run.sh` need Node.js 22+. With an older or missing Node, `demo --all` gives you a browser link for recipe 10.
Start in this repository or in the `relate-examples` directory from the ZIP.

```bash
cd examples/04-markdown
uv sync --locked
uv run demo --all
./run.sh                         # includes the browser engine checks using Node.js
```

The [Markdown guide](examples/04-markdown/) includes the original fixtures, expected answers,
and the steps to reproduce each experiment. This is the new home of
[relate-markdown-examples](https://github.com/johnymontana/relate-markdown-examples).

## Set up all four examples

macOS or Linux, with `curl`, [uv](https://docs.astral.sh/uv/), Node 22 or later and
[rustup](https://rustup.rs/).

```bash
curl -sSfL https://relatedb.ai/install.sh | bash   # the relate CLI; `relate --version`'s first line must be "Relate v1.7.0"
uv sync --locked                                    # the project env: relate-db 1.7.0 and pytest (uv.lock)
(cd examples/04-markdown && uv sync --locked)
rustup toolchain install 1.97.1 --profile minimal --target wasm32-unknown-unknown
scripts/build-gliner-wasm.sh                        # example 01: gliner-rs v0.3.1 built to WASM into .cache/gliner-wasm/
scripts/fetch-gliner.sh small                       # example 01: GLiNER2.5-small-v1 weights into .cache/gliner/ (304 MB)
(cd examples/01-wasm-extract && npm ci --omit=peer && npm run vendor && npx playwright install chromium)
(cd examples/02-wasm-text2cypher && ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer)  # example 02: Relate WASM, WebLLM, the Ontology Graph Spec SDK, NVL, the brand's two typefaces, Transformers.js (for its vectors)
(cd examples/03-wasm-agent-memory && ONNXRUNTIME_NODE_INSTALL=skip npm ci --omit=peer) # example 03: Relate WASM, NVL, Transformers.js, WebLLM, the brand's two typefaces, the Ontology Graph Spec SDK
```

An optional `.env` at the root is loaded by examples 01–03 (shell variables win over it); offline
runs need nothing from it.

## Running

```bash
uv run pytest -q                                    # lib/tests (run from the root)
examples/01-wasm-extract/run.sh                     # one example, offline, diffed against its expected/
examples/01-wasm-extract/run.sh --update            # accept an intended output change
examples/02-wasm-text2cypher/run.sh --llm-eval      # 02's in-browser models on your GPU (local only; never part of a run)
for r in examples/*/run.sh; do "$r"; done           # every example, as CI runs them on main
node site/build.mjs                                 # the Pages site into site/dist/
```

An example whose optional dependency is missing prints `SKIP: <reason>` with the fix and exits 0,
unless the comma list `EXAMPLES_REQUIRE` names that dependency's key (`wasm`, `gliner`,
`browser`, `native`), in which case it fails. Each example's README lists its keys and modes.

## CI and Pages

- [`.github/workflows/examples.yml`](.github/workflows/examples.yml), on every pull request and
  every push to `main`: installs the pinned CLI and binding, builds or restores each example's
  dependencies, runs `uv run pytest -q` and `examples/*/run.sh` with
  `EXAMPLES_REQUIRE=wasm,gliner,browser,native`. On `main` that is every example; on a pull request, the
  examples whose inputs it changed ([ci/README.md](ci/README.md), ADR-0018).
- [`.github/workflows/pages.yml`](.github/workflows/pages.yml), once `examples.yml` has passed on a push to `main` (or on demand):
  builds `site/dist` and deploys it to GitHub Pages.

[ci/README.md](ci/README.md) explains each step and pin, and [site/README.md](site/README.md) is the
contract a browser example signs up to.

## Decisions and contributor guidance

[Migration notes for Relate 1.6.0](docs/relate-1.6.md) cover search filters, numeric formatting,
browser snapshots, transactions and unresolved Markdown links.

- [`docs/adr/`](docs/adr/README.md): the architecture decision records. They cover:
  - static Pages hosting with no backend;
  - prefixed per-origin storage names;
  - byte-stable offline runs;
  - one Relate version everywhere;
  - idempotent writes;
  - the Ontology Graph Spec SDK;
  - the shared `lib/`;
  - what third-party code ships;
  - each example's own architecture.
- [`AGENTS.md`](AGENTS.md): the rules and commands for anyone changing the repository, human or
  agent. `CLAUDE.md` imports it for Claude Code.
- Each example's `NOTES.md` lists the engine and library behaviours it depends on, each with a
  minimal repro.

## Layout

| Path | What |
|---|---|
| `examples/NN-name/` | One example: `run.sh`, its code, `expected/`, a README, and `NOTES.md` for the Relate behaviours it depends on. |
| `lib/` | Shared helpers: `relate_wasm.mjs` (load and check the WASM bundle, run statements), `ogs.mjs` (the Ontology Graph Spec 1.1 through its official SDK, and the importer for example 01's earlier draft format), `serve.mjs` (serves an example's `dist/` as GitHub Pages does), `replay.mjs` and `replay.py` (engine-independent dump, load and digest), `opfsfmt.py` (the strict guard for a store exported from the browser), and `tests/`. |
| `scripts/` | `env.sh` (sourced by examples 01–03), `build-gliner-wasm.sh`, `fetch-gliner.sh`. |
| `site/` | The Pages site's build and index page. |
| `docs/adr/` | Architecture decision records, with an index in its `README.md`. |
| `AGENTS.md`, `CLAUDE.md` | Guidance for coding agents. `CLAUDE.md` imports `AGENTS.md`. |
| `ci/` | Pinned sha256 files for the CLI and the GLiNER weights. |
| `.cache/` | Downloads and builds (gitignored). |
