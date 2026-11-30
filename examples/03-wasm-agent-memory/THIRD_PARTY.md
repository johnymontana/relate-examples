# Third-party code, fonts, brand assets and data in example 03

Each entry names what the example uses, where it comes from, the pinned version and the licence,
and whether it ships in the static site. `npm run build` copies this file into `dist/` as
`THIRD_PARTY.md`, and the page's footer links to it.

Shipped in `dist/` (what the GitHub Pages site serves for this example):

| Path in `dist/` | Component | Licence |
|---|---|---|
| `assets/relate-1.3.0/`: `relate.js`, `relate_bg.wasm`, `trap.js`, `snippets/relate-wasm-19215b5d5f97ddd6/js/opfs.js`, `LICENSE.txt` | Relate 1.3.0, WASM build (npm `@relate/relate-wasm`) | Apache-2.0 (`LICENSE.txt`: Relate's `LICENSE` at tag v1.3.0, sha256-pinned) |
| `assets/nvl-2.0.0/`: `nvl.js`, `HierarchicalLayout.worker.js`, their `.LEGAL.txt`, the files those refer to (`base.mjs.LICENSE.txt`, `dagre.esm.js.LEGAL.txt`), `NVL-LICENSE.txt`, `THIRD_PARTY-npm.txt` and one `LICENSE-<package>-<version>.txt` per bundled npm package | NVL 2.0.0, the Neo4j Visualization Library, bundled from the same entry examples 01 and 02 use (only packages that put bytes into the bundle are shipped and listed) | proprietary, used with Neo4j's permission (confirmed by the repository owner on 2026-10-08); the dependencies MIT, ISC, Unlicense |
| `assets/transformers-4.3.2/`: `transformers.js`, `ort-wasm-simd-threaded.mjs`, `ort-wasm-simd-threaded.wasm`, `LICENSE.txt`, `LICENSE-onnxruntime.txt`, `LICENSE-huggingface-tokenizers-0.2.0.txt`, `LICENSE-huggingface-jinja-0.5.13.txt`, `THIRD_PARTY-npm.txt` | Transformers.js 4.3.2 (npm `@huggingface/transformers`), minified into one module with the onnxruntime-web glue it imports (onnxruntime-web 1.31.0-dev.20260914-8d85527a0 and onnxruntime-common, the versions Transformers.js pins) and the tokenizer and template libraries its own build inlines; and onnxruntime-web's WebAssembly build, unmodified. Loaded only when the visitor types a text the page has no vector for | Transformers.js, `@huggingface/tokenizers` and `@huggingface/jinja`: Apache-2.0 and MIT, each package's own `LICENSE`. onnxruntime: MIT. Its npm packages ship no licence file, so `LICENSE-onnxruntime.txt` is the MIT License with the copyright line of the packages' source headers (NOTES.md T4) |
| `assets/web-llm-0.2.89/`: `web-llm.js`, `LICENSE.txt` | WebLLM 0.2.89 (npm `@mlc-ai/web-llm`), minified into one module by `build.mjs`, with the runtimes it inlines (Apache TVM's WebGPU runtime, XGrammar, tokenizers-cpp), as example 02 ships it. Loaded only when the visitor loads the model that writes Cypher from English (`?nl=live`) | Apache-2.0 |
| `assets/public-sans-5.3.0/`: `public-sans-latin-wght-normal.woff2`, `LICENSE.txt` | Public Sans (variable, latin subset), from npm `@fontsource-variable/public-sans` 5.3.0 | SIL Open Font License 1.1 |
| `assets/ibm-plex-mono-5.3.0/`: `ibm-plex-mono-latin-{400,500,600}-normal.woff2`, `LICENSE.txt` | IBM Plex Mono (latin subset), from npm `@fontsource/ibm-plex-mono` 5.3.0 | SIL Open Font License 1.1 |
| `assets/relate-brand-1.0/`: `relate-logo-navy.svg`, `relate-logo-white.svg`, `favicon.svg`, `favicon.ico`, `apple-touch-icon.png`, `archie-mascot.svg`, `archie-mascot-flair.svg`, `README.txt` | the Relate logo, favicon and mascot, from the Relate brand kit v1.0 (November 2026), supplied by the repository owner (`data/brand/`), unmodified, with the kit's own README | Relate's trademarks, used as the kit's rules say (`README.txt`). They are not under this repository's licence: do not reuse them outside the kit's rules. |
| `data/scenarios/team.json`, `trip.json`, `code.json`, `data/SOURCE.md` | the scripted conversations, written for this example; the people and projects are invented | this repository's licence |
| `data/embeddings.json` | the vectors of the scripts' texts, computed with all-MiniLM-L6-v2 (below) by `harness/embed.mjs` | this repository's licence (the texts are its own; the model is Apache-2.0) |
| `data/agent-memory.ontology.json` | the memory model as a document of the Neo4j Ontology Graph Specification 1.1.0, written for this example (`data/SOURCE.md`). It names the specification's JSON Schema by its URL and carries none of it | this repository's licence (the specification is Apache-2.0) |
| `data/nl-canned.json` | the recorded replies of the model that writes Cypher from English (below) to this example's sample requests, made by `harness/nl-record.mjs` and never edited, each with the sha256 of its prompt and a verdict | this repository's licence (the requests are its own; the model is Apache-2.0) |
| `app.js`, `engine.worker.js`, `embed.worker.js`, `llm.worker.js`, `index.html`, `style.css` | this repository: `web/` and `lib/relate_wasm.mjs`, bundled by esbuild. `web/nl.js`, bundled into `app.js` and `engine.worker.js`, is the prompt builder and the screens the model was trained with, written by the repository owner for that work and copied here unchanged | this repository's licence |

Fetched at run time, never shipped, and only when the visitor types a text the page has no vector
for (the page's `connect-src` allows `https://huggingface.co` and `https://*.hf.co` for this alone):

| What | From | Licence |
|---|---|---|
| all-MiniLM-L6-v2, as the ONNX conversion `Xenova/all-MiniLM-L6-v2`, 8-bit quantised: `config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/model_quantized.onnx` (23 MB) | the Hugging Face Hub, at revision `751bff37182d3f1213fa05d7196b954e230abad9`; each file is checked against the sha256 pinned in `web/embed.js` before it is used | Apache-2.0 (the model, by the sentence-transformers project, and the conversion) |

Fetched at run time, never shipped, and only when the visitor loads the model that writes Cypher
from English (`?nl=live`; the page's `connect-src` allows `https://raw.githubusercontent.com` for
this alone):

| What | From | Licence |
|---|---|---|
| The WebGPU model library `Qwen2-0.5B-Instruct-q4f16_1_cs1k-webgpu.wasm` (5.7 MB): WebLLM's prebuilt library for the base model's architecture and quantisation | `mlc-ai/binary-mlc-llm-libs` at commit `5b7251f3bdce957be2a7bf73a6f6c560d9874df4` (the one example 02 pins), checked by WebLLM against the SRI hash in `web/nl-model.js` `MODEL_LIB` | that repository carries no licence, so the library is fetched, never redistributed (ADR-0009) |
| The model's weights: a fine-tune of Qwen2.5-Coder-0.5B-Instruct (`Qwen/Qwen2.5-Coder-0.5B-Instruct`, by the Qwen team) for this example's graph model, as 4-bit weights in MLC format, about 290 MB | the Hugging Face Hub, `johnymontana/agent-memory-text2cypher-q4f16_1-MLC` at commit `6472de0c99c48ebb4f7007044f2695012cadf453` (`web/nl-model.js` `PUBLISHED_MODEL`), with SRI hashes for the chat config and the tokenizer; fetched when the visitor loads the model, never redistributed here | Apache-2.0 (the base model, and the fine-tune by the repository owner) |

The memory model and the shape of the recall statement follow Relate's cookbook recipes on agent
memory and hybrid recall (<https://relatedb.ai/cookbook/>, Apache-2.0). No text, data or statement
is copied from them (`data/SOURCE.md`).

The page's colours are the brand kit's (`data/brand/relate-colors.json`).

## Development only

None of these is shipped:

- esbuild 0.28.2 (MIT): bundles the page's modules and NVL;
- the Neo4j Ontology Graph Spec SDK 0.13.0 (npm `@neo4j/ontology-graph-spec`, Apache-2.0):
  `harness/run.mjs` validates `data/agent-memory.ontology.json` with it;
- Playwright 1.63.0 (Apache-2.0) and its Chromium: the browser section, and `harness/embed.mjs`;
- the system's Google Chrome, driven by Playwright: `harness/nl-record.mjs`, by hand, to record
  the model's replies on a real GPU;
- onnxruntime-node and sharp, which npm installs as dependencies of Transformers.js: nothing here
  loads them;
- the native Relate 1.3.0 `relate-db` Python binding (Apache-2.0), the repository's engine: the
  native section.
