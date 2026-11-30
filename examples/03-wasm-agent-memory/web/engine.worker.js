// @ts-check
/**
 * engine.worker.js: Relate 1.3.0 (WebAssembly) in a dedicated module worker, holding the agent's
 * memory in memory (`new RelateDb()`), rebuilt whenever a conversation starts (NOTES.md D4).
 *
 * Messages, each {id, op, ...} answered by {id, ok: true, result} or {id, ok: false, error, trap}:
 *   init            load the WASM and check the version: {version}
 *   open            a fresh store with the memory schema: {graphType, calls, snapshot}
 *   tool {tool, args}   a memory tool (memory.js: remember, recall, connect, trace, entitiesNamed):
 *                   {result, calls, snapshot}
 *   query {cypher}  any statement, from the "Under the hood" console: {columns, rows, stats,
 *                   error, calls, snapshot}; an engine error is a result, not a failure
 *   read {tool, statements}   reads for the Ontology tab, in order: `ask` (a question its document
 *                   lists) or `check` (a rule's statement). {results: [{columns, rows, error}], calls};
 *                   the store is as it was, so no snapshot comes back. Should one of them move a
 *                   change counter, the answer says so in `wrote`, and the page stops
 *
 * And, for statements written from a request in English (ask.js, nl-check.js; ADR-0024), once
 * nlSetup has been sent (it never is with ?nl=off, and the worker then keeps no log):
 *   nlSetup {doc}   before the first open: the ontology document, for the rules. From then on the
 *                   worker logs every statement that wrote to the store or by its text could have,
 *                   refused ones too, with its raw parameters
 *   nlRead {cypher}   check a read on a scratch copy rebuilt from that log: {check}
 *   nlDryRun {cypher, params, allowDelete}   check a write on a scratch copy: {check, calls, nl}
 *   nlApply {cypher, params, allowDelete}    check it again, and only if it passes run it on the
 *                   store: {applied, diverged, why, check, calls, snapshot, nl}. `applied` says
 *                   whether the store changed. `diverged` says that it changed, and not into what
 *                   its copy became: the change stays, and nothing more is tried or undone
 *   nlVector {memory, vector}   the vector of a memory an applied write stored, by the memory's id
 *                   (`id` is the message's own): {set, calls, snapshot, nl}
 *   nlUndo          the store rebuilt from the log without its last change: {undone, why, calls, snapshot, nl}
 * Every answer that carries a snapshot then also carries `nl`: {logged, writes, undo: {can, why}}.
 *
 * `calls` is every statement the op ran: {tool, write, statement, params (vectors summarised),
 * stats, rows (a count), error, ms}. `ms` is wall-clock time around the engine call, for the page only.
 * `snapshot` is the whole store after the op (memory.js snapshot), which is what the page draws.
 *
 * The bundle is served from ./assets/relate-1.3.0/ (build.mjs), so its .wasm is fetched next to it.
 * A WebAssembly trap leaves the handle unusable (example 01's NOTES.md R14): the worker reports it
 * and the page starts a new worker.
 */
import * as rw from '../../../lib/relate_wasm.mjs';
import { createMemory, displayParams, RELATE } from './memory.js';
import { SET_VECTOR, createGuard } from './nl-check.js';

const GLUE = new URL(`./assets/relate-${RELATE}/relate.js`, import.meta.url);

/** @type {any} */ let glue = null;
/** @type {any} */ let db = null;
/** @type {ReturnType<typeof createMemory> | null} */ let memory = null;
/** @type {any[]} */ let calls = [];

/** exec, timed: the page shows how long each statement took. @type {typeof rw.exec} */
const timed = (handle, query, params, opts) => {
  const t0 = performance.now();
  try {
    return rw.exec(handle, query, params, opts);
  } finally {
    lastMs = performance.now() - t0;
  }
};
let lastMs = 0;

/** The log of the store's writes and the checks that replay it (nl-check.js): null until nlSetup. @type {ReturnType<typeof createGuard> | null} */
let guard = null;
/** The counters that moved. @param {Record<string, number>|undefined} stats */
const moved = (stats) => Object.fromEntries(Object.entries(stats ?? {}).filter(([, n]) => n > 0));
/** Every statement the store runs: shown under the hood, and logged for the guard when it wrote. @param {import('./memory.js').Call} c */
const onCall = (c) => {
  calls.push({ tool: c.tool, write: c.write, statement: c.statement, params: displayParams(c.params), stats: moved(c.stats), rows: c.rows.length, error: c.error, ms: lastMs });
  guard?.record(c);
};

/** A fresh store under the memory schema. */
function open() {
  if (db) { try { db.free(); } catch { /* a trapped handle */ } }
  db = new glue.RelateDb();
  calls = [];
  guard?.reset();
  memory = createMemory(db, timed, { onCall });
  memory.schema();
  const graphType = rw.exec(db, 'SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s').rows[0]?.s ?? '';
  return { graphType };
}

/** The statements since the last take. */
const take = () => calls.splice(0);
const mem = () => {
  if (!memory) throw new Error('no store is open');
  return memory;
};
/** What an op that may have changed the store answers with. */
const after = () => ({ calls: take(), snapshot: mem().snapshot(), ...(guard ? { nl: guard.state() } : {}) });
const nl = () => {
  if (!guard || !db) throw new Error('nlSetup and open come first');
  return guard;
};
/** The guard's own statement on the store, shown under the hood like any other. @param {string} tool @param {string} statement @param {Record<string, any>} params */
function own(tool, statement, params) {
  try {
    const res = timed(db, statement, params, { allowNull: true });
    onCall({ tool, write: true, statement, params, stats: res.stats, rows: res.rows, error: null });
    return { res, error: null };
  } catch (err) {
    if (!(err instanceof rw.RelateWasmError)) throw err;
    onCall({ tool, write: true, statement, params, stats: {}, rows: [], error: err.message });
    return { res: null, error: err.message };
  }
}
/** The store without its last change, swapped in for the one that had it. @returns {{removed: number, replayed: number} | {problem: string}} */
function rebuildWithoutLast() {
  const t0 = performance.now();
  const r = nl().undo(db);
  if ('problem' in r) return r;
  try { db.free(); } catch { /* a trapped handle */ }
  db = r.db;
  memory = createMemory(db, timed, { onCall });
  calls.push({ tool: 'undo', write: true, statement: `// the store rebuilt by replaying its log of ${r.replayed} writes, without the ${r.removed === 1 ? 'statement' : `${r.removed} statements`} of the last change`, params: {}, stats: {}, rows: 0, error: null, ms: performance.now() - t0 });
  return { removed: r.removed, replayed: r.replayed };
}

/** @type {Record<string, (m: any) => Promise<any> | any>} */
const OPS = {
  async init() {
    if (!glue) {
      glue = await import(GLUE.href);
      await glue.default();
    }
    const probe = new glue.RelateDb();
    try {
      const v = rw.version(probe);
      if (v !== RELATE) throw new Error(`the Relate bundle reports ${v}, this page was built for ${RELATE}`);
      return { version: v };
    } finally {
      probe.free();
    }
  },
  open() {
    const { graphType } = open();
    return { graphType, ...after() };
  },
  tool(m) {
    const fn = /** @type {any} */ (mem())[m.tool];
    if (typeof fn !== 'function' || ['schema', 'snapshot', 'query'].includes(m.tool)) throw new Error(`unknown tool ${m.tool}`);
    guard?.begin('tool');
    const result = fn(m.args);
    return { result, ...after() };
  },
  query(m) {
    let out;
    guard?.begin('console');
    try {
      const res = mem().query(String(m.cypher ?? ''));
      out = { columns: res.columns, rows: res.rows, stats: res.stats, error: null };
    } catch (err) {
      if (!(err instanceof rw.RelateWasmError)) throw err;
      out = { columns: [], rows: [], stats: {}, error: err.detail };
    }
    return { ...out, ...after() };
  },
  read(m) {
    if (m.tool !== 'ask' && m.tool !== 'check') throw new Error(`unknown read ${m.tool}`);
    const results = [];
    guard?.begin('read');
    /** A read is not checked and its answer carries no snapshot, so one that wrote must not pass unseen. */
    let wrote = '';
    for (const s of m.statements ?? []) {
      try {
        const res = mem().read(m.tool, String(s.text ?? ''), s.params ?? {});
        const counted = Object.entries(moved(res.stats)).map(([k, n]) => `${k} ${n}`).join(', ');
        if (counted && !wrote) wrote = `a statement run as a read changed the store (${counted}): ${String(s.text ?? '').replace(/\s+/g, ' ').slice(0, 120)}`;
        results.push({ columns: res.columns, rows: res.rows, error: null });
      } catch (err) {
        if (!(err instanceof rw.RelateWasmError)) throw err;
        results.push({ columns: [], rows: [], error: err.detail });
      }
    }
    return { results, calls: take(), ...(wrote ? { wrote } : {}) };
  },

  // ---- statements written from a request in English (ask.js; nl-check.js has the checks) ----
  nlSetup(m) {
    if (db) throw new Error('nlSetup comes before the first open: the log must hold every write');
    guard = createGuard({ rw, newDb: () => new glue.RelateDb(), doc: m.doc, store: () => db });
    return {};
  },
  nlRead(m) {
    const { ok, problems, checks } = nl().read(String(m.cypher ?? ''));
    return { check: { ok, problems, checks } };
  },
  nlDryRun(m) {
    const t0 = performance.now();
    // `after`, the copy as the statement left it, is for nlApply to hold the store against: it stays here
    const { after: _copy, ...check } = nl().write(db, String(m.cypher ?? ''), m.params ?? {}, { allowDelete: !!m.allowDelete });
    // one line under the hood for the whole dry run: it ran on a copy, so nothing here is a write
    calls.push({ tool: 'dry run', write: false, statement: String(m.cypher ?? ''), params: displayParams(m.params ?? {}), stats: {}, rows: check.rows.length,
      error: check.ok ? null : `the checks refuse it: ${check.problems.join('; ')}`, ms: performance.now() - t0 });
    return { check, calls: take(), nl: nl().state() };
  },
  nlApply(m) {
    const g = nl();
    const cypher = String(m.cypher ?? '');
    const params = m.params ?? {};
    // checked again here, on the store as it is now: this op runs nothing that has not just passed
    const { after: became, ...check } = g.write(db, cypher, params, { allowDelete: !!m.allowDelete });
    if (!check.ok) return { applied: false, diverged: false, why: 'the checks do not pass on the store as it is now', check, ...after() };
    g.begin('apply');
    const { res, error } = own('apply', cypher, params);
    // refused, so nothing changed (M10); the refusal is in the log, since it spent ids
    if (!res) return { applied: false, diverged: false, why: `the store refused what its copy accepted: ${error}`, check, ...after() };
    // the copy said what the store would become. It is the store's copy to the last engine id, so
    // this cannot differ; if it ever does, the change is on the store and is reported as it is
    const why = g.settle(db, { after: became, stats: check.stats }, res.stats);
    return { applied: true, diverged: !!why, why, check, ...after() };
  },
  nlVector(m) {
    const g = nl();
    if (!Array.isArray(m.vector) || typeof m.memory !== 'string') throw new Error('nlVector takes a memory id and a vector');
    g.join();   // the vector belongs to the change that stored the memory: undo removes both
    const { res } = own('vector', SET_VECTOR, { id: m.memory, vector: m.vector });
    return { set: (res?.rows.length ?? 0) === 1, ...after() };
  },
  nlUndo() {
    const r = rebuildWithoutLast();
    return 'problem' in r ? { undone: false, why: r.problem, ...after() } : { undone: true, why: '', ...r, ...after() };
  },
};

self.onmessage = async (/** @type {MessageEvent} */ e) => {
  const { id, op } = e.data ?? {};
  try {
    const fn = OPS[op];
    if (!fn) throw new Error(`unknown op ${op}`);
    self.postMessage({ id, ok: true, result: await fn(e.data) });
  } catch (err) {
    const trap = rw.isTrap(err);
    self.postMessage({ id, ok: false, trap, error: String(/** @type {any} */ (err)?.message ?? err).split('\n')[0] });
  }
};
