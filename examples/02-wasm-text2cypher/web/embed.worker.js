// @ts-check
/**
 * embed.worker.js: the embedding model in the tab (NOTES D30, T1, T2; ADR-0021). Started the first
 * time a text has no committed vector: a question of the visitor's own, asked with the focused prompt,
 * or a model's search_text. The recorded answers never need it, and under ?test=1 it is never started.
 *
 * all-MiniLM-L6-v2 (web/ontograph.js MODEL) runs through Transformers.js on onnxruntime-web's
 * WebAssembly build, one thread, one text at a time, mean-pooled and normalised, rounded to
 * MODEL.decimals: the settings harness/embed.mjs makes data/embeddings.json with, so a text embeds
 * here to its committed vector (`node harness/embed.mjs --page` checks it). Transformers.js and the
 * runtime ship with the page under assets/transformers-<version>/; only the model's four files come
 * from elsewhere.
 *
 * The model's files are fetched here, not by the library: each from the Hugging Face Hub at the
 * pinned revision, checked against its pinned sha256, and put in the Cache API under this example's
 * own name (ex02-models: ADR-0003) at the URL the library will ask for. The library then finds every
 * file in that cache and fetches nothing itself (03's T1, T3). A file that does not match is refused.
 *
 * Messages, each {id, op, ...} answered by {id, ok: true, result} or {id, ok: false, error}:
 *   load              fetch (or find cached) and start the model: {cached: boolean}
 *   embed {texts}     one vector per text, rounded as data/embeddings.json is
 * While loading it also posts {progress: {loaded, total}} (bytes of the model's files).
 */
// @ts-expect-error -- an alias build.mjs resolves to the shipped Transformers.js, not a package TypeScript can find
import { env, pipeline } from 'vendor:transformers';
import { MODEL } from './ontograph.js';

/** Where build.mjs put Transformers.js and onnxruntime-web's .mjs and .wasm (a versioned directory). */
// @ts-ignore: defined by build.mjs
const RUNTIME = new URL(typeof __EX02_TRANSFORMERS_DIR__ === 'string' ? __EX02_TRANSFORMERS_DIR__ : './', import.meta.url).href;
/** The Cache API name the model's files are kept under (ADR-0003: this example's prefix). */
const CACHE = 'ex02-models';
const fileUrl = (/** @type {string} */ name) => `https://huggingface.co/${MODEL.id}/resolve/${MODEL.revision}/${name}`;
const round = (/** @type {number} */ x) => Math.round(x * 10 ** MODEL.decimals) / 10 ** MODEL.decimals;

env.allowLocalModels = false;
// every request the library makes names the pinned revision, whatever revision it was about to ask
// for (it asks for some configuration files at "main": 03's T3), so each one is answered from the cache
env.remotePathTemplate = `{model}/resolve/${MODEL.revision}/`;
env.useBrowserCache = true;
env.cacheKey = CACHE;          // the library's own cache name would be shared with every site on this origin (03's T1)
env.useWasmCache = false;      // the runtime's files are this site's own: the HTTP cache has them
/** @type {any} */ (env.backends.onnx).wasm.wasmPaths = RUNTIME;
/** @type {any} */ (env.backends.onnx).wasm.numThreads = 1;

const hex = (/** @type {ArrayBuffer} */ b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

/** Make sure every file of the model is in the cache, verified. @returns {Promise<boolean>} whether all were already there */
async function fetchModel() {
  const cache = await caches.open(CACHE);
  const total = Object.values(MODEL.files).reduce((n, f) => n + f.bytes, 0);
  let loaded = 0;
  let cached = true;
  for (const [name, want] of Object.entries(MODEL.files)) {
    const url = fileUrl(name);
    if (await cache.match(url)) { loaded += want.bytes; continue; }
    cached = false;
    const res = await fetch(url);
    if (!res.ok || !res.body) throw new Error(`${name}: the Hub answered ${res.status}`);
    const chunks = [];
    for (const reader = res.body.getReader(); ;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      loaded += value.byteLength;
      self.postMessage({ progress: { loaded: Math.min(loaded, total), total } });
    }
    const bytes = await new Blob(chunks).arrayBuffer();
    const got = hex(await crypto.subtle.digest('SHA-256', bytes));
    if (got !== want.sha256) throw new Error(`${name} is not the pinned file (sha256 ${got.slice(0, 12)}…, expected ${want.sha256.slice(0, 12)}…)`);
    await cache.put(url, new Response(bytes, { headers: { 'content-type': res.headers.get('content-type') ?? 'application/octet-stream', 'content-length': String(bytes.byteLength) } }));
  }
  self.postMessage({ progress: { loaded: total, total } });
  return cached;
}

/** @type {any} */ let extract = null;

/** @type {Record<string, (m: any) => Promise<any>>} */
const OPS = {
  async load() {
    if (extract) return { cached: true };
    const cached = await fetchModel();
    extract = await pipeline('feature-extraction', MODEL.id, { revision: MODEL.revision, dtype: /** @type {any} */ (MODEL.dtype), device: 'wasm' });
    return { cached };
  },
  async embed(m) {
    if (!extract) await OPS.load({});
    // one text at a time, as harness/embed.mjs does: in a batch, a text's vector shifts with its neighbours (03's T5)
    const out = [];
    for (const text of m.texts) {
      const [v] = /** @type {number[][]} */ ((await extract([text], { pooling: 'mean', normalize: true })).tolist());
      out.push(v.map(round));
    }
    return out;
  },
};

self.onmessage = async (/** @type {MessageEvent} */ e) => {
  const { id, op } = e.data ?? {};
  try {
    const fn = OPS[op];
    if (!fn) throw new Error(`unknown op ${op}`);
    self.postMessage({ id, ok: true, result: await fn(e.data) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(/** @type {any} */ (err)?.message ?? err).split('\n')[0] });
  }
};
