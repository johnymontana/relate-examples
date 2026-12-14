# CI

Two workflows, both on `ubuntu-24.04`, with every action pinned by commit SHA (its version in a
comment). The examples workflow tests the pinned engines and builds the gallery. Pages deploys the
tested revision after a successful push to `main`. See ADR-0004 and ADR-0005 for the regression
policy and pins. Example 04 uses its own locked Python environment, the shared CLI and Node.js.
Its browser engine is checked in and tested directly, so no Rust build is needed for 04.

## `examples.yml`: tests and the examples

[`.github/workflows/examples.yml`](../.github/workflows/examples.yml) runs on every pull request,
on every push to `main` and on demand, with `EXAMPLES_REQUIRE=wasm,gliner,browser,native`, so a
missing dependency fails the run instead of printing `SKIP` (`native` is example 02's: the binding and
the CLI for its native section).

### What runs when (ADR-0018)

| Started by | Examples run | Takes about |
|---|---|---|
| a push to `main`, or by hand (`workflow_dispatch`, on any branch) | every example | over an hour (19 minutes before example 01's curated corpus; below) |
| a pull request that changes example 01, or anything shared | every example | over an hour |
| a pull request that changes only example 02, 03 or 04 | that example | 3 to 7 minutes (02's run is 3 to 7 minutes, 03's a few seconds) |
| a pull request that changes only docs, the site's page or `lib/tests/` | none; `pytest` only | 2 minutes |

The 19 minutes was measured, before the curated corpus; the last two are estimates from the steps
that remain, until such a pull request has run.

Example 01's curated corpus (ADR-0024, ADR-0025: 40 ontologies, 61 documents) made its run much
longer. On a laptop (6 worker threads), with every one of its 6,903 model answers taken from the
inference cache (step 5), `harness/run.mjs` takes about 51 minutes, most of it the scores and their
per-setting grids, and the browser section about 13. A cold cache asks the model for each answer on
top of that. Neither has been timed on CI yet; cutting the run back is planned work.

A pull request's first step, "Which examples to run", gives the paths it changes to
[`ci/changed-examples.sh`](changed-examples.sh), which prints the examples to run: the example a
changed file belongs to, every example for a shared input (`lib/`, `scripts/`, the pins here,
`pyproject.toml`, `uv.lock`, the workflow, `site/build.mjs`) or for a path it does not know, and
none for a path no `run.sh` reads. The script's header has the full list and
`lib/tests/test_changed_examples.py` pins it. The steps below that only one example needs are
skipped with it: the gliner-rs build and the weights (01), each example's npm packages (02, 03),
and Chromium when no example runs. Example 01's npm packages are always installed, because
`lib/tests` reads the Relate WASM bundle from them. The job summary lists every example as run or
not run.

A push to a branch other than `main` starts nothing: a branch is tested through its pull request,
once per push instead of twice. To run every example on a branch, start the workflow by hand.

The workflow also sets `RELATE_TELEMETRY=off`, `RELATE_MAX_ROWS=0` and
`RELATE_AGENT_MODE=0` (as `scripts/env.sh` does), so the CLI's output never depends on who started
the run. No `.env` and no network beyond the downloads below.

1. **The relate CLI.** `relate-linux-amd64` from the public `v1.6.0` release, checked against
   `ci/relate-1.6.0.sha256`, installed on `PATH`, and its `--version` first line checked.
2. **The Python env.** `astral-sh/setup-uv` (uv 0.11.29, the version that wrote `uv.lock`; Python
   3.12), `uv sync --locked`, then a check that `relate.__version__` matches the CLI.
3. **Node 22** with npm's cache keyed on every example's `package-lock.json`
   (`examples/*/package-lock.json`).
4. **gliner-rs to WASM** (`scripts/build-gliner-wasm.sh`). The build in `.cache/gliner-wasm` and
   the tools in `.cache/wasm-tools` are cached, keyed on the gliner-rs revision and the script's
   hash. On a miss, Rust 1.97.1 with the `wasm32-unknown-unknown` target is installed (`dtolnay/rust-toolchain`
   pinned to the head of its `1.97.1` branch, whose `action.yml` fixes `toolchain: 1.97.1`) and the script
   builds; on a hit it only re-checks the cached build.
5. **The GLiNER2.5-small-v1 weights** (`scripts/fetch-gliner.sh small`), cached in `.cache/gliner`
   keyed on `ci/gliner2.5-*.sha256`; every file is re-hashed on each run.
   Then example 01's inference cache (`.cache/ex01-infer`, D24): the harness's model answers, one
   file per call named by its request, restored from the newest earlier run (`restore-keys`) and
   saved after this one, so a run asks the model only for what changed; `harness/run.mjs` asks every
   33rd cached answer again and fails on any difference, so a stale entry cannot pass unseen.
6. **Example 01's npm packages** (`npm ci --omit=peer`, which installs `@relate/relate-wasm`
   pinned with its integrity in `package-lock.json`) and the NVL vendor bundle (`npm run vendor`).
7. **Playwright's Chromium**, the download cached, its system libraries installed on every run.
   Examples 01–03 pin the same Playwright (1.63.0), so one Chromium serves them all.
8. **Example 02's npm packages** (`npm ci --omit=peer`: `@relate/relate-wasm`, `@mlc-ai/web-llm`,
   `@neo4j/ontology-graph-spec`, NVL, Transformers.js, js-yaml, the Public Sans and IBM Plex Mono font packages, esbuild and Playwright, each pinned
   with its integrity in its own `package-lock.json`). Its build bundles them itself. Its models never
   run in CI: no GPU, its browser section drives the page with the recorded answers (`?test=1`), and the vectors of its
   texts are committed (`data/embeddings.json`). The step sets `ONNXRUNTIME_NODE_INSTALL=skip`, for
   the reason given under step 9. Its run also builds the page with its database file (the binding,
   step 2), then opens that file read-only with the binding and runs the commands the page shows with
   the CLI (step 1).
9. **Example 03's npm packages** (`npm ci --omit=peer`: `@relate/relate-wasm`, NVL, Transformers.js,
   WebLLM, the Public Sans and IBM Plex Mono font packages, `@neo4j/ontology-graph-spec` (its run validates
   its ontology with it), esbuild and Playwright, each pinned with its
   integrity in its own `package-lock.json`). Its build bundles them itself. Its embedding model
   never runs in CI: the vectors of its scripted texts are committed (`data/embeddings.json`), and
   its browser section keeps the model in the tab off. The step sets `ONNXRUNTIME_NODE_INSTALL=skip`:
   Transformers.js depends on `onnxruntime-node`, which nothing here loads, and whose install
   script would otherwise fetch CUDA libraries on linux.
10. `uv run pytest -q`, `node examples/01-wasm-extract/harness/convert.mjs --check`, then the
   `run.sh` of each example this run needs ("What runs when"), with a per-example result table in
   the job summary; the job fails if any example fails.
11. **The site as `pages.yml` builds it**, when every example ran: `SITE_PREBUILT=1 node site/build.mjs`
   on the `dist/` each `run.sh` built, and a check that example 02's `database.json` is in it. A site
   that would fail `site/build.mjs`'s checks then fails here, before it reaches `main`'s deploy.

The job has a 240-minute timeout (60 before example 01's curated corpus). A cold cache adds the
gliner-rs build, 304 MB of weights, Chromium and every model answer before example 01's own run
finishes. Example 02 adds 3 to 7 minutes (its browser section drives the page on the recorded
answers, then against a local stand-in for api.openai.com with a fake key; that part needs
`openssl`, which the runner image has, for a self-signed certificate) and example 03 a few seconds.
Before the curated corpus, the first two runs took 27 and 24 minutes. The linux CLI runs on
ubuntu-24.04's glibc.

## `pages.yml`: the site

[`.github/workflows/pages.yml`](../.github/workflows/pages.yml) deploys only what CI passed: it is
triggered by `workflow_run` when `examples.yml` completes, and its build job runs only for a run whose
conclusion is `success`, whose event is `push` and whose branch is `main`; it checks out that run's
commit (`workflow_run.head_sha`), never a newer one. `workflow_dispatch` runs it by hand on the commit
it is started on. It builds gliner-rs (the same cache keys as `examples.yml`, so either workflow's build
serves the other), sets up uv as `examples.yml` does (`astral-sh/setup-uv`, uv 0.11.29, Python 3.12),
runs `uv sync --locked` and checks the binding is 1.6.0, runs example 01's `npm ci --omit=peer` and
`npm run vendor`, example 02's `npm ci --omit=peer` and example 03's `npm ci --omit=peer`, then
`node site/build.mjs` with `EXAMPLES_REQUIRE=native`: example 02's build makes its database file with
the binding (about half a minute) and fails rather than ship the page without it. It sets
`RELATE_TELEMETRY=off`. It uploads `site/dist` with `actions/upload-pages-artifact`
(`include-hidden-files`, so `.nojekyll` survives) for `actions/deploy-pages`. It needs no weights:
every example fetches its model from the Hugging Face Hub in the visitor's browser (example 03's embedding model only when the visitor types, and its model that writes Cypher only when the visitor loads it). Repository setting: Settings > Pages > Source:
GitHub Actions. See [site/README.md](../site/README.md).

## The pins in this directory

| File | What it pins |
|---|---|
| `relate-1.6.0.sha256` | The v1.6.0 release's own SHA256SUMS, copied verbatim: every platform's CLI (CI uses `relate-linux-amd64`) and the release's `assets.json`, after a `# relate-release-version` comment line. |
| `changed-examples.sh` | Not a pin: which examples a pull request's changes need run (above). |
| `gliner2.5-small-v1.sha256`, `gliner2.5-base-v1.sha256` | Every file of the GLiNER2.5 weights at the pinned Hugging Face revisions, read by `scripts/fetch-gliner.sh` and embedded into example 01's page by its build. |

Some pins live elsewhere:
- the Relate WASM bundle: its integrity is in each browser example's `package-lock.json`;
- the `relate-db` binding: `uv.lock`;
- the gliner-rs `.wasm`: its bytes differ by build host, so example 01's `expected/model.txt` pins
  its behaviour instead.

A Relate upgrade bumps `ci/relate-<ver>.sha256`, `RELATE_VERSION` in `examples.yml`, `relate-db` in
`pyproject.toml` and `uv.lock`, and `@relate/relate-wasm` in every browser example, all together
(ADR-0005; the full list is in AGENTS.md, "Engine pins move together").
