# Third-party code, data and models in example 02

Each entry names what the example uses, where it comes from, the pinned version and the
licence, and whether it ships in the static site. `npm run build` copies this file into
`dist/` as `THIRD_PARTY.md`, and the page's footer links to it.

Shipped in `dist/` (what the GitHub Pages site serves for this example):

| Path in `dist/` | Component | Licence |
|---|---|---|
| `assets/relate-1.3.0/`: `relate.js`, `relate_bg.wasm`, `trap.js`, `snippets/relate-wasm-19215b5d5f97ddd6/js/opfs.js`, `LICENSE.txt` | Relate 1.3.0, WASM build (npm `@relate/relate-wasm`) | Apache-2.0 (`LICENSE.txt`: Relate's `LICENSE` at tag v1.3.0, sha256-pinned) |
| `assets/web-llm-0.2.89/`: `web-llm.js`, `LICENSE.txt` | WebLLM 0.2.89 (npm `@mlc-ai/web-llm`), minified into one module by `build.mjs`, with the runtimes it inlines (Apache TVM's WebGPU runtime, XGrammar, tokenizers-cpp) | Apache-2.0 |
| `assets/ontology-graph-spec-0.13.0/`: `ontology-graph-spec.js`, `LICENSE.txt`, `THIRD_PARTY.txt` | the Ontology Graph Spec SDK 0.13.0 (npm `@neo4j/ontology-graph-spec`), minified into one module, with the Kotlin libraries compiled into it (listed in `THIRD_PARTY.txt`) | Apache-2.0 (`LICENSE.txt`: neo4j/ontology-graph-spec's `LICENSE` at release/v0.13.0); the Kotlin libraries Apache-2.0 |
| `assets/nvl-2.0.0/`: `nvl.js`, `HierarchicalLayout.worker.js`, their `.LEGAL.txt`, the files those refer to (`base.mjs.LICENSE.txt`, `dagre.esm.js.LEGAL.txt`), `NVL-LICENSE.txt`, `THIRD_PARTY-npm.txt` and one `LICENSE-<package>-<version>.txt` per bundled npm package | NVL 2.0.0, the Neo4j Visualization Library, bundled from the same entry example 01 uses (only packages that put bytes into the bundle are shipped and listed) | proprietary, used with Neo4j's permission (confirmed by the repository owner on 2026-10-08); the dependencies MIT, ISC, Unlicense |
| `assets/js-yaml-4.3.2/`: `js-yaml.js`, `LICENSE.txt` | js-yaml 4.3.2 | MIT |
| `assets/public-sans-5.3.0/`: `public-sans-latin-wght-normal.woff2`, `LICENSE.txt`; `assets/ibm-plex-mono-5.3.0/`: `ibm-plex-mono-latin-{400,500,600}-normal.woff2`, `LICENSE.txt` | Public Sans 5.3.0 and IBM Plex Mono 5.3.0, from the npm packages `@fontsource-variable/public-sans` and `@fontsource/ibm-plex-mono` | SIL Open Font License 1.1 |
| `assets/relate-brand-1.0/`: the logo (navy and white), `favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, the mascot (plain and flair), `README.txt` | the Relate brand kit v1.0 (November 2026), copied unmodified from `data/brand/`, supplied by the repository owner | Relate's trademarks, used as the kit's `README.txt` says; not under this repository's licence |
| `assets/companies-<hash>/`: `companies.ontology.yaml`, `companies.schema.json`, `questions.json`, `embeddings.json`, `recorded/gpt-6.2-sol.json`, `SOURCE.md`, `tables/` | the companies2 slice (`data/tables/`, a dated snapshot of Neo4j's public companies2 demo database: `data/SOURCE.md`; the owner cleared the article text for publishing), its two documents, the scored questions, the committed all-MiniLM-L6-v2 vectors (the news chunks' as the source stored them, `embedding_sbert`; the ontology's, the questions' and the search texts' made by `harness/embed.mjs`, below) and gpt-6.2-sol's recorded replies to this repository's prompts | this repository's licence for what it wrote; the data as `data/SOURCE.md` describes it (a public demo database; the article text cleared for publishing by the repository owner); the vectors are output of all-MiniLM-L6-v2 (Apache-2.0) |
| `app.js`, `engine.worker.js`, `llm.worker.js`, `index.html`, `style.css` | this repository: `web/` and `lib/` bundled by esbuild | this repository's licence |

Fetched by the page at run time, never shipped:

| What | From | Licence |
|---|---|---|
| Qwen3.5 2B and Qwen3.5 4B, q4f16_1 MLC conversions (`mlc-ai/Qwen3.5-2B-q4f16_1-MLC` at `dd74e9c`, `mlc-ai/Qwen3.5-4B-q4f16_1-MLC` at `44b4246`) | the Hugging Face Hub, when the visitor loads a model; WebLLM checks the chat config and tokenizer against SRI hashes `web/llm.js` pins | Apache-2.0 (the base models `Qwen/Qwen3.5-2B` and `Qwen/Qwen3.5-4B`) |
| the WebGPU model libraries `Qwen3.5-2B-q4f16_1_cs1k-webgpu.wasm` and `Qwen3.5-4B-q4f16_1_cs1k-webgpu.wasm` | `mlc-ai/binary-mlc-llm-libs` at commit `5b7251f` (raw.githubusercontent.com), checked against SRI hashes | the repository carries no licence file, so the libraries are fetched from it and not redistributed here |

Not shipped:
- `data/ontology-spec/`: the Ontology Graph Spec 1.1.0 JSON Schema, verbatim from
  neo4j/ontology-graph-spec at `release/v0.13.0` (Apache-2.0, `data/LICENSE-ontology-graph-spec.txt`;
  `data/ontology-spec/SOURCE.md`), read by `harness/document.mjs` and `harness/introspect.mjs`;
- `data/LICENSE-*.txt` (they ship under `assets/`);
- the harnesses and the development tools.

## Development only

None of these is shipped:

- esbuild 0.28.2 (MIT): bundles the page's modules, WebLLM, the SDK and NVL;
- ajv 8.20.0 (MIT): checks the companies documents against the JSON Schema in `data/ontology-spec/`
  (`harness/document.mjs`, `harness/introspect.mjs`), and the reply schema against OpenAI's
  strict-mode rules (`harness/prompts.mjs`);
- Transformers.js 4.3.2 (`@huggingface/transformers`, Apache-2.0), with the onnxruntime-web build it
  pins (1.31.0-dev.20260914-8d85527a0, MIT), and all-MiniLM-L6-v2 (`Xenova/all-MiniLM-L6-v2` at
  `751bff3`, Apache-2.0), fetched from the Hugging Face Hub into `.cache/ex02/`: `harness/embed.mjs`
  makes `data/embeddings.json` with them in Chromium. Only the vectors are committed. When the page
  embeds typed questions itself, these move to the shipped list, with their licences and
  `site.json` `credits`;
- Playwright 1.63.0 (Apache-2.0) and its Chromium: the browser section and `harness/embed.mjs`.
  `harness/llm-eval-webllm.mjs` drives the system Chrome through it;
- OpenAI's API (a service, not code): `harness/llm-eval.mjs` asks it, by hand, with the owner's key.
  The replies it recorded (`data/recorded/`, `data/eval/`) are the model's output on this
  repository's prompts;
- the native Relate 1.3.0 `relate-db` Python binding (Apache-2.0), the repository's engine: the
  native sections;
