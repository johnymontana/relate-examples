#!/usr/bin/env bash
# Ontology-grounded Text2Cypher in a browser tab: Relate 1.3.0 WASM, WebLLM and the Ontology Graph Spec SDK.
#   ./run.sh               offline: the Node sections, the build, then browser, then native; checked against expected/
#   ./run.sh --update      rewrite expected/ from this run
#   ./run.sh --site        build dist/ and serve it at /relate-examples/02-wasm-text2cypher/ as GitHub Pages would
#   ./run.sh --llm-eval    the in-browser models on the page's questions, in the system Chrome (needs WebGPU;
#                          downloads the models once into its own profile, .cache/ex02/chrome/); prints, never diffs
#
# Setup (README.md): here `npm ci --omit=peer` (exact pins, @relate/relate-wasm 1.3.0 among them; --omit=peer
# skips NVL's unused neo4j-driver peer) and `npx playwright install chromium`.
# The native sections run on the repository's engine: the project env's binding (uv run python: relate-db) and
# the relate CLI on PATH, 1.3.0 like the WASM bundle; another version fails the run.
# EXAMPLES_REQUIRE keys: without `wasm` (Node >= 20, the pinned Relate bundle and npm packages) the whole
# example prints SKIP and exits 0; without `browser` (Playwright's Chromium, and a build that shipped the
# database file, which needs the binding) or `native` (uv with the binding, and the CLI) only that section is
# skipped, with a note on stderr. A key named in EXAMPLES_REQUIRE fails instead (CI names all three). The
# in-browser model is never part of a run: CI has no GPU, and a model's output depends on the GPU; the answers
# are the recorded ones (README, "Testing").
set -euo pipefail
cd "$(dirname "$0")"
source ../../scripts/env.sh   # loads <repo>/.env; RELATE_TELEMETRY=off, RELATE_MAX_ROWS=0, RELATE_AGENT_MODE=0
root="$(cd ../.. && pwd)"
ver=1.3.0                     # Relate: the WASM bundle (package.json), and the release the native section checks the project engine is
py() { uv run --project "$root" --quiet python "$@"; }   # the project env: relate-db, the repository's binding

update=0 mode=run
while (( $# )); do
  case "$1" in
    --update) update=1 ;;
    --site) mode=site ;;
    --llm-eval) mode=llm-eval ;;
    -h|--help) sed -n '2,7p' run.sh | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "run.sh: unknown option $1" >&2; exit 2 ;;
  esac
  shift
done

required() { [[ ",${EXAMPLES_REQUIRE:-}," == *",$1,"* ]]; }

skip() {  # <key> <reason> <fix>: SKIP the example (exit 0), or FAIL (exit 1) when EXAMPLES_REQUIRE names the key
  if required "$1"; then
    echo "FAIL: $2 (EXAMPLES_REQUIRE=$1)" >&2
    echo "  fix: $3" >&2
    exit 1
  fi
  echo "SKIP: $2"
  echo "  fix: $3"
  exit 0
}

skip_section() {  # <key> <section> <reason> <fix>: note on stderr and return 1, or FAIL when required
  if required "$1"; then
    echo "FAIL: the $2 section: $3 (EXAMPLES_REQUIRE=$1)" >&2
    echo "  fix: $4" >&2
    exit 1
  fi
  echo "run.sh: skipping the $2 section: $3 (fix: $4)" >&2
  return 1
}

check_wasm() {  # Node >= 20, the Relate bundle checked by lib/relate_wasm.mjs, every npm package at its pin
  local fix_npm="cd examples/02-wasm-text2cypher && npm ci --omit=peer" reason major
  command -v node >/dev/null 2>&1 || skip wasm "node not found: 02 needs Node >= 20" "install Node >= 20"
  major="$(node -p 'process.versions.node.split(".")[0]')"
  (( major >= 20 )) || skip wasm "node $(node --version) is too old: 02 needs Node >= 20" "install Node >= 20"
  if ! reason="$(node --input-type=module -e '
      const { pathToFileURL } = await import("node:url");
      const { check } = await import(pathToFileURL(process.argv[1]).href);
      const info = await check(process.argv[2]);
      console.log(info.reason);
      process.exit(info.ok ? 0 : 1);
    ' "$root/lib/relate_wasm.mjs" "$ver")"; then
    skip wasm "the Relate $ver WASM bundle: $reason" "$fix_npm"
  fi
  if ! reason="$(node -e '
      const fs = require("fs");
      const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
      for (const [name, want] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
        let got = "missing";
        try { got = JSON.parse(fs.readFileSync(`node_modules/${name}/package.json`, "utf8")).version; } catch {}
        if (got !== want) { console.log(`node_modules/${name} is ${got}, package.json pins ${want}`); process.exit(1); }
      }')"; then
    skip wasm "$reason" "$fix_npm"
  fi
}

check_browser() {  # Playwright's Chromium launches headless, and the build shipped the database file the page offers
  local reason
  if ! reason="$(node --input-type=module -e '
      const { chromium } = await import("playwright");
      try { const b = await chromium.launch(); await b.close(); }
      catch (e) { console.log(e.message.split("\n")[0]); process.exit(1); }
    ' 2>&1)"; then
    skip_section browser browser "Chromium does not launch: $reason" "npx playwright install chromium (in examples/02-wasm-text2cypher)"
    return 1
  fi
  if [[ ! -f dist/database.json ]]; then
    skip_section browser browser "the build shipped no database file, whose download the section checks (out/build.err says why)" "uv sync at the repository root (the relate-db binding)"
    return 1
  fi
}

check_native() {  # the project env's binding and the relate CLI on PATH, both $ver
  local w c
  if ! command -v uv >/dev/null 2>&1; then
    skip_section native native "no uv, so no relate-db binding" "the repository's setup (README.md): install uv, then uv sync"
    return 1
  fi
  w="$(py -c 'import relate; print(relate.__version__)' 2>&1)" || true
  if [[ "$w" != "$ver" ]]; then
    echo "FAIL: the native section needs Relate $ver: the project env's binding says '$w'" >&2
    echo "  fix: the repository's setup (README.md): uv sync (relate-db==$ver)" >&2
    exit 1
  fi
  if ! command -v relate >/dev/null 2>&1; then
    skip_section native native "no relate CLI on PATH (it runs the commands the page shows)" "the repository's setup (AGENTS.md): the relate CLI $ver"
    return 1
  fi
  c="$(relate --version 2>&1 | head -1)" || true
  if [[ "$c" != "Relate v$ver" ]]; then
    echo "FAIL: the native section needs the relate CLI $ver: relate --version says '$c'" >&2
    echo "  fix: install the relate CLI v$ver (AGENTS.md, setup)" >&2
    exit 1
  fi
}

case "$mode" in
  site)
    # dist/ (npm run build) at /relate-examples/02-wasm-text2cypher/ as GitHub Pages serves it (lib/serve.mjs):
    # no custom headers (the page's CSP <meta> is the policy), the trailing-slash redirect. The models come
    # from the Hugging Face Hub, as in production. Foreground; EX02_PORT picks the port (default 8702).
    check_wasm
    npm run --silent build >&2
    exec node "$root/lib/serve.mjs" --example 02-wasm-text2cypher --port "${EX02_PORT:-8702}" ;;
  llm-eval)
    check_wasm
    npm run --silent build >&2
    exec node harness/llm-eval-webllm.mjs --model all ;;
esac

check_wasm
native=1; check_native || native=0
rm -rf out work && mkdir -p out work
diffed=()

# Every Node section is one harness script on Relate's WASM build in memory; each prints `PIN: ...` on stderr
# and exits 1 when a check fails, after writing its report.
node_section() {  # <stderr name> <script> [args...]
  local name="$1"; shift
  if ! node "$@" > /dev/null 2> "out/$name.err"; then
    grep -h '^PIN:' "out/$name.err" >&2 || tail -n 20 "out/$name.err" >&2
    echo "FAIL: node $* (stderr in out/$name.err)" >&2
    exit 1
  fi
}

# ---- the engine behaviours the code depends on -> out/probes.txt --------------------------------------------------
# Minimal repros on Relate 1.3.0 WASM, one per NOTES row that still has a user: P1, P2, P4, P5, P7, P9.
node_section probes harness/probes.mjs --out out
diffed+=(probes.txt)

# ---- the companies document: its gates -> out/document.txt --------------------------------------------------
# The published JSON Schema, the SDK's sets (zero issues), its round trips (the Aura format's losses printed),
# the document against data/tables/ and manifest.json cell by cell, its meaning counted, the SDK behaviours
# it is written around (NOTES Y4, Y7, Y11).
node_section document harness/document.mjs --out out
diffed+=(document.txt)

# ---- web/conformance.js on a fixture -> out/conformance.txt -------------------------------------------------
# Every kind of rule a document states, kept and broken on purpose in a scratch store: each check must find
# exactly the violations the rows were written to hold.
node_section conformance harness/conformance.mjs --out out
diffed+=(conformance.txt)

# ---- the companies store in WASM -> out/ddl.cypher, out/store.txt -------------------------------------------
# web/ddl.js storeSchema and web/load.js loadPlan/runPlan on the document: the graph type read back, every
# table against the manifest, the content digest and the changes it must see, the writes the graph type
# refuses, a load that stops or repeats, what the plan refuses. Also writes out/store-plan.json and
# out/store-wasm.json for the native twin below (not diffed: ddl.cypher and native.txt show them).
node_section store harness/store.mjs --out out
diffed+=(ddl.cypher store.txt)

# ---- the store against its document -> out/store-checks.txt ---------------------------------------------------
# Every rule of the document checked on the loaded store (web/conformance.js, zero violations), every element
# the meaning layer names, every cookbook query run (a row each, nothing written), the engine behaviours they
# depend on (NOTES P11-P20).
node_section store-checks harness/store-checks.mjs --out out
diffed+=(store-checks.txt)

node_section checks harness/checks.mjs --out out      # after store-checks.mjs (its store-checks.json); before drive.mjs (checks.json)
diffed+=(checks.txt)

# ---- the Ontology view's Document section -> out/docview.txt, out/docview.json -----------------------------------
# The six forms of the document, the highlighter, the parts a reader jumps to, the five downloads (the Relate script
# run on a fresh store), and what curation added to the schema-only document, counted twice (D54 to D56). After store.mjs
# (out/ddl.cypher); out/docview.json (not diffed) is what drive.mjs compares the page and its downloads with.
node_section docview harness/docview.mjs --out out
diffed+=(docview.txt)

# ---- the introspected schema -> out/introspect.txt ------------------------------------------------------------
# data/companies.schema.json must be what the engine's catalogue says of the loaded store (regenerate with
# `node harness/introspect.mjs`); the curated document must have exactly its structure; what it adds is counted.
node_section introspect harness/introspect.mjs --check --out out
diffed+=(introspect.txt)

# Text2Cypher on the companies store: the parts the page will use, run here without a model or the network.

# ---- the committed vectors -> out/embeddings.txt ----------------------------------------------------------------
# Every text searched by meaning has its vector in data/embeddings.json (each ontology element, each question,
# each search_text of a question or a recording), and every vector a text; one model and rounding (D20).
node_section embeddings harness/embed.mjs --check --out out
diffed+=(embeddings.txt)

# ---- the prompts -> out/prompt-*.txt, out/prompts.txt ---------------------------------------------------------
# web/prompts.js: the schema-only, grounded and focused prompts written out, their sizes per layer against the
# 8k budget, the layer and segment invariants, the reply schema, and every statement the instructions make
# about Relate's Cypher run on the engine (D16, D17; NOTES P23 to P29).
node_section prompts harness/prompts.mjs --out out
diffed+=(prompt-schema-only.txt prompt-grounded.txt prompt-focused.txt prompts.txt)

# ---- the scored questions -> out/questions.txt, out/questions-rows.json -------------------------------------------
# data/questions.json's shape and tags; every element reference resolved and equal to what its gold query
# uses; every gold query on the store (news ones with their search_text's committed vector), its rows written
# for the native twin; web/score.js on edge cases, altered gold results and real wrong and right queries (D18).
node_section questions harness/questions.mjs --out out --vectors data/embeddings.json
diffed+=(questions.txt questions-rows.json)

# ---- the linter and the comparison -> out/lint.txt --------------------------------------------------------------
# web/lint.js on fixtures every rule must flag and must leave alone, Relate's EXPLAIN as a finding, every
# cookbook query unflagged, and web/compare.js compareRuns on query pairs run on the store (D22).
node_section lint harness/lint.mjs --out out
diffed+=(lint.txt)

# ---- retrieval over the ontology -> out/retrieval.txt -------------------------------------------------------------
# web/ontograph.js: the document as a graph in a second store, and for every question what retrieve selects
# and why, and its recall against the elements the gold query uses (D19).
node_section retrieval harness/retrieval.mjs --out out
diffed+=(retrieval.txt)

# ---- the recorded answers -> out/recorded.txt -------------------------------------------------------------------------
# data/recorded/<model>.json replayed through web/providers.js with the prompts as they are now: a reply made
# with another prompt fails the run (it says how to re-record). Every reply linted, run and scored against
# gold, with what compareRuns reports; data/eval/results.json checked only for consistency (D21).
node_section recorded harness/recorded.mjs --out out
diffed+=(recorded.txt)

# ---- the Evidence view's file -> out/evidence.txt -------------------------------------------------------------------
# data/eval/evidence.json must be what data/eval/results.json, data/questions.json and retrieval's totals (out/retrieval.json,
# from the retrieval section above) give, byte for byte (regenerate: node harness/retrieval.mjs --out out && node
# harness/evidence.mjs); its counts must equal results.json's own aggregates; every number and verdict the Evidence view
# shows, from web/evidence.js (D47 to D49). Also writes out/evidence-view.json (not diffed) for drive.mjs.
node_section evidence harness/evidence.mjs --check --out out
diffed+=(evidence.txt)

# ---- the engine, its client and the session -> out/session.txt ----------------------------------------------------
# web/engine.js (the two stores, the protocol, the guard, the transfer form of rows) served on a MessageChannel to
# web/engine-client.js, as the page's worker will be; web/session.js asking every recorded question with the recorded
# transport; writes of many shapes refused with the store's digest unchanged, and the counters on their own (NOTES
# P33 to P35); every ordinary failure a stated outcome; a worker that traps or times out replaced and built again.
node_section session harness/session.mjs --out out
diffed+=(session.txt)

# ---- the Ontology view's Explore section -> out/explore.txt ----------------------------------------------------------
# web/ontology.js's entries (every element each names opens one), web/profile.js through the engine's `profile` op on
# every node type, relationship type and vocabulary (each figure against the manifest, the constraints, the one_of lists,
# the declared ranges and end counts), web/uses.js against every gold query's element list and on the recording, and the
# example searches through the engine's `retrieve` (D36 to D39). Also writes out/explore.json (not diffed) for drive.mjs.
node_section explore harness/explore.mjs --out out
diffed+=(explore.txt)

# ---- the Ask view: inside the two prompts, a result as a graph -> out/ask-view.txt --------------------------------
# web/anatomy.js on the three prompts (each division joined again is the prompt the session sends; a layer switched off
# removes exactly its segments; what a focused prompt kept; the ablations of data/eval/summary.txt against results.json),
# and web/resultgraph.js on fixtures and on every recorded answer, every read through the engine's guarded query (D41,
# D42). Also writes out/ask-view.json (not diffed) for drive.mjs.
node_section ask-view harness/ask-view.mjs --out out
diffed+=(ask-view.txt)

# ---- the page: npm run build -> dist/ (not diffed; out/build.err) -----------------------------------------------
# build.mjs writes dist/ as the Pages site ships it, the database download included (NOTES D58): the plan and the WASM
# store again (harness/store.mjs), the native file from them (harness/store.py), its manifest dist/database.json. With
# the native section's binding here the build must ship it (EXAMPLES_REQUIRE gains `native` for it); without, it
# ships none and says so, and the browser section, which checks the download, is skipped.
build_require="${EXAMPLES_REQUIRE:-}"
if (( native )); then build_require="${build_require:+$build_require,}native"; fi
if ! EXAMPLES_REQUIRE="$build_require" npm run --silent build > out/build.err 2>&1; then
  tail -n 20 out/build.err >&2
  echo "FAIL: npm run build (output in out/build.err)" >&2
  exit 1
fi

# ---- browser: headless Chromium against dist/ at the Pages sub-path, production CSP -> out/browser.txt ------
# harness/drive.mjs serves dist/ with lib/serve.mjs and drives the page with ?test=1 and the
# recorded answers: the boot with no console error or CSP violation, the store's counts equal the manifest's, every
# one of the 43 known questions asked and compared with out/session-asks.json (query, rows, verdict, differences),
# the chips, the Ask box, the prompt and retrieval dialogs, the Ontology view and an entry opened from a difference,
# the Explore section against out/explore.json (the figures beside each entry, the searches, what each query used),
# inside the two prompts and results drawn as graphs against out/ask-view.json, the Evidence view against
# out/evidence-view.json, the database download (offered with the manifest's figures, saved byte for byte, and
# not offered when the manifest is missing or wrong), the in-browser provider offered or unavailable with no model
# loaded, and every storage name `ex02`.
if check_browser; then
  if ! node harness/drive.mjs --out out/browser.txt > out/browser.err 2>&1; then
    grep -h '^drive.mjs: FAIL' out/browser.err >&2 || tail -n 20 out/browser.err >&2
    echo "FAIL: harness/drive.mjs (stderr in out/browser.err)" >&2
    exit 1
  fi
  diffed+=(browser.txt)

  # ---- the OpenAI provider, offline -> out/openai.txt -------------------------------------------------------------
  # harness/openai.mjs drives the same dist/ with a fake key; Chromium reaches api.openai.com at a local HTTPS mock
  # (a host-resolver rule; openssl makes its certificate in work/), every other host resolves to nothing. The key
  # check, the model list, one full ask and its requests, every failure (never judged), Cancel, Forget key, a
  # timeout and a reload, with the key in no storage, URL, console message, HTML, field or page state after each
  # (ADR-0020, D33). The live check (--live, the real API) is by hand only.
  if ! node harness/openai.mjs --out out/openai.txt > out/openai.err 2>&1; then
    grep -h '^openai.mjs: FAIL' out/openai.err >&2 || tail -n 20 out/openai.err >&2
    echo "FAIL: harness/openai.mjs (stderr in out/openai.err)" >&2
    exit 1
  fi
  diffed+=(openai.txt)
fi

# ---- native 1.3.0: the store built natively, the file the site offers, every gold query compared with WASM ---------
if (( native )); then
  # the store built natively from the WASM run's plan (harness/store.py), its counts and content
  # digest equal to WASM's, the same changes moving it to the same digests; work/companies.rl
  if ! py -I harness/store.py --plan out/store-plan.json --wasm out/store-wasm.json --work work --out out 2> out/native.err; then
    grep -h '^PIN:' out/native.err >&2 || tail -n 20 out/native.err >&2
    echo "FAIL: harness/store.py (stderr in out/native.err)" >&2
    exit 1
  fi
  diffed+=(native.txt)

  # the database file the build shipped (dist/database.json names it), as a visitor gets it (harness/download.py):
  # where it sits, its mode and size, opened read-only with the binding (the WASM store's content digest, a write
  # refused, the bytes unchanged), and the commands the page shows (out/docview.json) run with the relate CLI in its
  # directory, the query giving the reference rows
  if ! py -I harness/download.py --dist dist --plan out/store-plan.json --wasm out/store-wasm.json --rows out/questions-rows.json \
      --docview out/docview.json --out out 2> out/download.err; then
    grep -h '^PIN:' out/download.err >&2 || tail -n 20 out/download.err >&2
    echo "FAIL: harness/download.py (stderr in out/download.err)" >&2
    exit 1
  fi
  diffed+=(download.txt)

  # every gold query on that shipped file, opened read-only (harness/questions.py): the same rows, in the same order,
  # as on WASM (out/questions-rows.json), with the same committed vectors for the news questions
  shipped="dist/$(node -p 'JSON.parse(require("fs").readFileSync("dist/database.json", "utf8")).file')"
  if ! py -I harness/questions.py --rows out/questions-rows.json --store "$shipped" --out out 2> out/questions-native.err; then
    grep -h '^PIN:' out/questions-native.err >&2 || tail -n 20 out/questions-native.err >&2
    echo "FAIL: harness/questions.py (stderr in out/questions-native.err)" >&2
    exit 1
  fi
  diffed+=(questions-native.txt)
fi

if (( update )); then
  mkdir -p expected
  for f in "${diffed[@]}"; do cp "out/$f" "expected/$f"; done
  echo "expected/ updated (${diffed[*]})"
else
  rc=0
  for f in "${diffed[@]}"; do diff -u "expected/$f" "out/$f" || rc=1; done
  (( rc == 0 )) || { echo "FAIL: out/ differs from expected/ (above)" >&2; exit 1; }
  echo "matches expected/ ✓ (${diffed[*]})"
fi
