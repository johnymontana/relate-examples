// @ts-check
/**
 * harness/llm-eval-store.mjs: the companies store in a worker thread, for harness/llm-eval.mjs. A
 * generated query may be slow (a cross product over the whole graph), and WASM runs on the thread
 * that calls it, so the evaluation asks a worker and gives up on it after a time limit: a worker
 * that does not answer is terminated and the store is built again (ADR-0022: a handle is never
 * reused after a failure it cannot explain).
 *
 * Messages in: {id, op: 'run', cypher, params}  -> {id, ok: true, columns, rows, stats} | {id, ok: false, error, category}
 *              {id, op: 'raw', cypher}          -> {id, ok: true, text}  (db.execute's envelope text, for EXPLAIN)
 * The worker posts {ready: true, nodes, relationships} once the store is built.
 */
import { parentPort } from 'node:worker_threads';
import * as rw from '../../../lib/relate_wasm.mjs';
import { buildStore, openDocument } from './companies.mjs';

const { doc, file } = openDocument();
const store = await buildStore(doc, file);
/** @type {import('node:worker_threads').MessagePort} */ (parentPort).postMessage({ ready: true, nodes: store.nodes, relationships: store.relationships });

/** @type {import('node:worker_threads').MessagePort} */ (parentPort).on('message', (/** @type {any} */ m) => {
  const port = /** @type {import('node:worker_threads').MessagePort} */ (parentPort);
  try {
    if (m.op === 'raw') {
      port.postMessage({ id: m.id, ok: true, text: store.db.execute(m.cypher, null) });
    } else {
      const r = rw.exec(store.db, m.cypher, m.params ?? null);
      port.postMessage({ id: m.id, ok: true, columns: r.columns, rows: r.rows, stats: r.stats ?? {} });
    }
  } catch (e) {
    const err = /** @type {any} */ (e);
    port.postMessage({ id: m.id, ok: false, error: String(err?.message ?? e), category: err?.category ?? null });
  }
});
