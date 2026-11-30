/**
 * engine.worker.js: Relate 1.3.0 (WebAssembly) in a dedicated module worker. It serves web/engine.js's
 * protocol (the companies data store and the ontology store; every message and reply is documented
 * there, and web/engine-client.js is the page's side of it).
 *
 * The bundle is served from ./assets/relate-1.3.0/ (build.mjs), so its .wasm is fetched next to it.
 * `build`'s `base` is the URL of the document's directory (the page's `data/`), and the plan's tables
 * are fetched relative to it: `<base><loading.directory>/<file>`. A WebAssembly trap leaves a handle
 * unusable (01's R14): the engine reports it, and the page starts a new worker.
 */
import { attach, createEngine, RELATE } from './engine.js';

const GLUE = new URL(`./assets/relate-${RELATE}/relate.js`, import.meta.url);

/** @type {Promise<any> | null} */ let gluePromise = null;
/** The bundle, loaded once per worker: one WebAssembly instance, every handle in it (NOTES P32). */
const loadGlue = () => (gluePromise ??= (async () => {
  const glue = await import(GLUE.href);
  const wasm = await glue.default();
  return { RelateDb: glue.RelateDb, memory: wasm?.memory ?? null };
})());

const engine = createEngine({
  loadGlue,
  readFile: async (base, name) => {
    const res = await fetch(new URL(name, base));
    if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
    return new Uint8Array(await res.arrayBuffer());
  },
});

attach(/** @type {any} */ (self), engine);
