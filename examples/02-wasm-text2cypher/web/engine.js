// @ts-check
/**
 * engine.js (NOTES D24, D25): the page's two Relate stores, and the only way a query reaches them. A pure module (no
 * DOM, no worker globals): web/engine.worker.js runs it in the tab, harness/session.mjs in Node, and
 * both speak the protocol below. web/engine-client.js is the page's side of it.
 *
 *   createEngine({loadGlue, readFile, yieldNow?, now?, prechecks?})  ->  {call(op, args, onProgress), handle(message, post), onStore}
 *     loadGlue  () => Promise<{RelateDb, memory?}>: the bundle, initialised (one WebAssembly instance)
 *     readFile  (base, name) => Promise<Uint8Array>: a file of the plan, `name` relative to build's `base`
 *     yieldNow  how the build yields between batches (default a zero timeout, so a waiting message runs)
 *   attach(port, engine)        serve the protocol on a worker's `self` or a MessagePort
 *   encodeResult(envelope, {limit})   rows in the transfer form below
 *   writeOperators(plan, modes) the operators of an EXPLAIN plan that write
 *   EngineError, ROW_LIMIT, ROW_LIMIT_MAX, STRING_CAP, VECTOR_HEAD, OPS
 *
 * The two stores, each a fresh in-memory handle per build (NOTES P32: separate stores, one WASM memory):
 *   the data store       the companies graph, loaded from the document's plan (web/load.js loadPlan,
 *                        runPlan). Structured tables first, so queries are served while the deferred
 *                        steps (chunk text and vectors) still load: the build yields between batches
 *                        and a waiting query runs at the batch boundary.
 *   the ontology store   the document as a graph (web/ontograph.js), searched by `retrieve` only. No op
 *                        runs a caller's statement on it: a generated query never sees it.
 *
 * ---- the protocol --------------------------------------------------------------------------------
 *
 * A request is {id, op, ...args}. Its answers, posted in this order:
 *   {id, progress: Progress}                         zero or more, `build` only
 *   {id, waiting: true}, {id, started: true}         `query`, `explain` and `retrieve` only: the op waits for its store, then runs
 *   {id, ok: true, result}                           the op's result
 *   {id, ok: false, error, category, trap}           the op could not be done: `error` is one line,
 *                                                    `category` one of ERROR_CATEGORIES, `trap` true when the
 *                                                    WebAssembly instance trapped (01's R14): every later
 *                                                    op fails the same way, and the worker must be replaced
 *                                                    (web/engine-client.js does that, and builds again)
 * and, unsolicited, whenever the data store's phase changes: {store: StoreStatus}.
 *
 * The ops (`args` -> `result`):
 *   init     {}  ->  {version}  loads the bundle and checks it reports RELATE
 *   build    {doc, embeddings, base}  ->  BuildReport
 *            doc: the plain document (lib/ogs.mjs parse); embeddings: data/embeddings.json parsed (the
 *            ontology elements' vectors); base: where the document lives (its directory, with a
 *            trailing slash: a URL in the tab, a path in Node), against which the plan's tables are
 *            read. Builds the ontology store, then the data store; resolves when the data store is
 *            complete. A second build replaces both stores.
 *   status   {}  ->  {version, ontology: {ready, elements}, data: StoreStatus, memoryBytes}
 *            (memoryBytes: the WebAssembly memory's size when `loadGlue` gives it as `memory`, else null)
 *   query    {cypher, params?, limit?}  ->  QueryResult   one read on the data store, under the guard;
 *            waits until the structured tables are loaded. `limit` caps the rows sent (ROW_LIMIT by
 *            default, at most ROW_LIMIT_MAX); `params` is a map of non-null values.
 *   explain  {cypher}  ->  ExplainResult   the plan of a statement, never run (NOTES P5): for the
 *            linter's syntax check
 *   retrieve {question, vector?, words?}  ->  web/ontograph.js retrieve's result, on the ontology store;
 *            waits while a build is making it (a focused ask sent as the page starts)
 *   profile  {ref}  ->  web/profile.js profileEntry's Profile: what the data store holds of one entry
 *            of the document (a node type, a relationship type, a property's holder, a vocabulary's
 *            property), every statement run as `query` runs a generated one, under the guard. It
 *            waits until the store is complete, so a figure never counts a half-loaded table (D37)
 *   checks   {ids?, whatIf?, examples?}  ->  {results: [web/conformance.js Result], store}: the document's
 *            rules checked on the data store (web/checks.js suite: conformance.js plan and coverage), the
 *            checks named by `ids`, in that order; or the what-if rules named by `whatIf` (web/checks.js
 *            WHAT_IF: the document's own rules made stricter). The page names checks by id and never
 *            sends a statement: the worker builds every statement from its own copy of the document, and
 *            runs each through `query`, under the guard. `examples` (0 to 10, default 5) is how many
 *            violations a broken rule lists. It waits until the store is complete, as `profile` does (D50)
 *
 * Progress  {store: 'ontology'|'data', step, steps, id, kind, phase, done, rows, generation}
 *           (runPlan's progress for the data store; one line for the ontology store)
 * StoreStatus  {generation, phase, ready, complete, rebuilds, error}
 *           phase: 'none' | 'schema' | 'load' | 'deferred' | 'verify' | 'complete' | 'failed';
 *           ready: queries are served (the structured tables are in: phase deferred, verify or
 *           complete); complete: every step ran and its counts held; rebuilds: how many times a
 *           query's write made the store be built again; generation counts builds.
 * BuildReport  {ontology: {elements, vectors, hasProperty, from, to, uses}, data: {nodes,
 *           relationships, steps, generation, ms}}
 * QueryResult  {outcome, columns, columnTypes, rows, total, truncated, limit, summarised, error,
 *           category, guard, rebuilt, store}
 *   outcome  'rows' (one or more), 'empty' (none), 'refused' (the guard did not run it), 'error' (the
 *            engine could not plan or run it: `error`, `category`), 'wrote' (it ran and the counters
 *            moved: the store was built again before this answer: `rebuilt` true)
 *   guard    {refusedBy: null | 'lint' | 'plan', findings: [{rule, message}], operators: [..], moved: {stat: n}}
 *   store    {generation, phase, complete} at the time the query ran: a query served while the
 *            deferred steps load says so (`complete` false), since chunks may be missing
 * ExplainResult  {plans: boolean, error, category, operators, writes, notifications}
 *
 * ---- the guard (a generated query must not change the store) ----------------------------------------
 *
 * Rebuilding costs 8 to 9 seconds in Chromium (README, "The store"), so the store is not rebuilt
 * after every query; a write is stopped before it runs (D24, D25). Rules 1 and 2 are best-effort checks
 * of a query's text and plan; rule 3, the counters, is the only complete one.
 *   1. The linter's `write-clause` rule (web/lint.js, D22): a write keyword in code, a procedure CALL
 *      not on its read-only list. A finding refuses the query (`refusedBy: 'lint'`).
 *   2. The engine's own plan: EXPLAIN (it never runs the statement: P5). A statement that cannot be
 *      planned is an `error`, not run. An operator that writes (writeOperators: Create, Merge, Set*,
 *      Remove*, Delete, DetachDelete, Drop*, Foreach, LoadCSV, a Catalog operator other than SHOW, a
 *      ProcedureCall whose procedure SHOW PROCEDURES does not call READ) refuses it (`refusedBy:
 *      'plan'`). The plan does not show a subquery's body (P34), which is why rule 1 comes first.
 *   3. The statement's own counters: every write moves one of the envelope's stats, schema commands
 *      included, and a statement that fails writes nothing (P33). When one moved, the data store is
 *      built again in a fresh handle before the answer (`outcome: 'wrote'`).
 * The harness (harness/session.mjs) checks each rule against writes of many shapes, and the third with
 * the first two switched off (`prechecks: false`, a construction option the worker never sets).
 *
 * ---- the transfer form of rows ----------------------------------------------------------------------
 *
 * Rows are the envelope's (lib/relate_wasm.mjs R4: objects keyed by column, nodes {kind, id, labels,
 * properties}), at most `limit` of them (`total` counts all, `truncated` says when some were left out),
 * with `columnTypes` the engine's own (P35: DATE, DATETIME, POINT, VECTOR, NODE, ...). Values cross as
 * the envelope gives them: a date or datetime as its ISO text, a point as {srid, crs, x, y} or
 * {longitude, latitude}, numbers and strings as they are; except
 *   - a vector ({type, dim, values}, P35), anywhere (a column, a property, a list), becomes
 *     {kind: 'vector', type, dim, head, norm}: its first VECTOR_HEAD coordinates and its length,
 *     rounded to 4 decimals. A vector is never sent whole.
 *   - a string longer than STRING_CAP becomes {kind: 'text', length, head}: its first STRING_CAP
 *     characters. (A news chunk is at most 3,096.)
 * `summarised` counts both. Everything is plain data: a result survives structured cloning unchanged.
 */
import * as rw from '../../../lib/relate_wasm.mjs';
import { lint } from './lint.js';
import { loadPlan, runPlan } from './load.js';
import { elements, retrieve, vectorsFor, writeOntology } from './ontograph.js';
import { profileEntry } from './profile.js';
import { suite, whatIfs } from './checks.js';
import { run as runChecks } from './conformance.js';

export const RELATE = '1.3.0';
/** Rows a query sends by default, and at most. */
export const ROW_LIMIT = 1000;
export const ROW_LIMIT_MAX = 10000;
/** Longest string sent as it is (characters). */
export const STRING_CAP = 8192;
/** Coordinates of a vector sent as its head. */
export const VECTOR_HEAD = 4;
export const OPS = Object.freeze(['init', 'build', 'status', 'query', 'explain', 'retrieve', 'checks', 'profile']);
/** What an op's failure is. The engine's own (lib/relate_wasm.mjs classify) and: */
export const ERROR_CATEGORIES = Object.freeze(['locked', 'readonly', 'constraint', 'syntax', 'semantic', 'type', 'other',
  'parameter', 'not-built', 'build-failed', 'trap', 'unsupported', 'bad-request', 'timeout']);

export class EngineError extends Error {
  /** @param {string} message @param {string} category @param {boolean} [trap] */
  constructor(message, category, trap = false) {
    super(String(message).split('\n')[0]);
    this.name = 'EngineError';
    this.category = category;
    this.trap = trap;
  }
}

/** A build that a newer one replaced. */
class Superseded extends Error {}

/** @template T @returns {{promise: Promise<T>, resolve: (v: T) => void, reject: (e: any) => void}} */
function deferred() {
  /** @type {(v: T) => void} */ let resolve = () => {}; /** @type {(e: any) => void} */ let reject = () => {};
  const promise = /** @type {Promise<T>} */ (new Promise((res, rej) => { resolve = res; reject = rej; }));
  promise.catch(() => {}); // a store nobody waits on may fail quietly
  return { promise, resolve, reject };
}

const round4 = (/** @type {number} */ x) => Math.round(x * 1e4) / 1e4;
const first = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];

// ---- the transfer form -----------------------------------------------------------------------------

/** @param {any} v */
const isVector = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && typeof v.type === 'string'
  && Number.isInteger(v.dim) && Array.isArray(v.values) && Object.keys(v).length === 3;

/**
 * An envelope's rows in the transfer form (header: "the transfer form of rows").
 * @param {{columns?: string[], columnTypes?: string[], rows?: any[]}} env @param {{limit?: number}} [opts]
 */
export function encodeResult(env, { limit = ROW_LIMIT } = {}) {
  const summarised = { vectors: 0, texts: 0 };
  /** @param {any} v @returns {any} */
  const cell = (v) => {
    if (typeof v === 'string') {
      if (v.length <= STRING_CAP) return v;
      summarised.texts++;
      return { kind: 'text', length: v.length, head: v.slice(0, STRING_CAP) };
    }
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(cell);
    if (isVector(v)) {
      summarised.vectors++;
      const norm = Math.sqrt(v.values.reduce((s, x) => s + x * x, 0));
      return { kind: 'vector', type: v.type, dim: v.dim, head: v.values.slice(0, VECTOR_HEAD).map(round4), norm: round4(norm) };
    }
    /** @type {Record<string, any>} */ const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = cell(x);
    return out;
  };
  const all = env.rows ?? [];
  const rows = all.slice(0, limit).map(cell);
  return { columns: env.columns ?? [], columnTypes: env.columnTypes ?? [], rows, total: all.length, truncated: all.length > limit, limit, summarised };
}

// ---- the guard ---------------------------------------------------------------------------------------

/** Operator names of a 1.3.0 plan that write (P34), by prefix. */
const WRITING = /^(Create|Merge|Set|Remove|Delete|DetachDelete|Drop|Foreach|LoadCSV)/;

/**
 * The operators of an EXPLAIN plan, and those of them that write (P34). `modes` maps a procedure name
 * to its SHOW PROCEDURES mode; a ProcedureCall of a procedure whose mode is not READ writes.
 * @param {any} plan the envelope's `plan` @param {Map<string, string>} modes
 * @returns {{operators: string[], writes: string[]}}
 */
export function writeOperators(plan, modes) {
  /** @type {string[]} */ const operators = [];
  /** @type {string[]} */ const writes = [];
  /** @param {any} n */
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    const op = String(n.operator ?? '');
    const details = String(n.details ?? '');
    if (op) {
      const shown = details ? `${op}(${details})` : op;
      operators.push(shown);
      const proc = /^([\p{L}_][\p{L}\p{N}_.]*)\(/u.exec(details)?.[1];
      if (WRITING.test(op) || (op === 'Catalog' && !/^SHOW\b/i.test(details)) || (op === 'ProcedureCall' && modes.get(proc ?? '') !== 'READ')) writes.push(shown);
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(plan?.root);
  return { operators, writes };
}

/** The counters of a result's stats that moved (P33). @param {Record<string, any> | undefined} stats */
const movedStats = (stats) => Object.fromEntries(Object.entries(stats ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0));

// ---- the engine ----------------------------------------------------------------------------------------

/**
 * @typedef {{loadGlue: () => Promise<any>, readFile: (base: string, name: string) => Promise<Uint8Array>,
 *   yieldNow?: () => Promise<void>, now?: () => number, prechecks?: boolean}} EngineOptions
 */

/** @param {EngineOptions} options */
export function createEngine({ loadGlue, readFile, yieldNow = () => new Promise((r) => setTimeout(r, 0)), now = () => performance.now(), prechecks = true }) {
  /** @type {any} */ let glue = null;
  let dead = false;
  /** @type {Record<string, any> | null} */ let doc = null;
  /** @type {string} */ let base = '';
  /** @type {any} */ let embeddingsFile = null;
  /** @type {{db: any, els: any[], report: any} | null} */ let onto = null;
  /** @type {Map<string, string>} */ let modes = new Map();
  /** @type {Set<(p: any) => void>} */ const sinks = new Set();
  /** The document's checks and what-ifs, made once per build's document (web/checks.js). @type {{checks: Map<string, any>, whatIf: Map<string, any>} | null} */
  let checkCache = null;
  const engine = {
    /** Called with each StoreStatus; attach() posts it. @type {(s: any) => void} */
    onStore: (/** @type {any} */ _s) => {},
  };

  /**
   * The data store, one generation per build.
   * @typedef {{gen: number, db: any, phase: string, ready: ReturnType<typeof deferred>, complete: ReturnType<typeof deferred>, report: any, error: string | null}} Gen
   */
  /** @type {Gen | null} */ let data = null;
  let generation = 0;
  let rebuilds = 0;
  /** A build that has not reached its data store yet: queries sent meanwhile wait for it. @type {Promise<any> | null} */
  let starting = null;

  const status = () => ({
    generation: data?.gen ?? 0, phase: data?.phase ?? 'none', ready: ['deferred', 'verify', 'complete'].includes(data?.phase ?? ''),
    complete: data?.phase === 'complete', rebuilds, error: data?.error ?? null,
  });
  /** @param {Gen} g @param {string} phase */
  const setPhase = (g, phase) => {
    if (g !== data || g.phase === phase) return;
    g.phase = phase;
    if (['deferred', 'verify', 'complete'].includes(phase)) g.ready.resolve(undefined);
    engine.onStore(status());
  };

  /** A call into the bundle; a trap kills the engine (01's R14). @template T @param {() => T} f @returns {T} */
  const guarded = (f) => {
    try {
      return f();
    } catch (e) {
      if (rw.isTrap(e)) { dead = true; throw new EngineError(`the engine trapped: ${first(e)}; replace the worker`, 'trap', true); }
      throw e;
    }
  };
  /** @param {any} db @param {string} text @param {Record<string, any> | null} [params] */
  const raw = (db, text, params = null) => guarded(() => JSON.parse(db.execute(text, params ? JSON.stringify(params) : null)));

  async function init() {
    if (!glue) glue = await loadGlue();
    const probe = new glue.RelateDb();
    try {
      const v = guarded(() => rw.version(probe));
      if (v !== RELATE) throw new EngineError(`the Relate bundle reports ${v}, this page was built for ${RELATE}`, 'other');
      return { version: v };
    } finally {
      try { probe.free(); } catch { /* trapped */ }
    }
  }

  /** Start building the data store in a fresh handle; the previous one is freed. */
  function startData() {
    // the plan first: a document it refuses leaves no half-made generation behind
    const plan = loadPlan(/** @type {Record<string, any>} */ (doc));
    const old = data;
    if (old?.db && !dead) { try { old.db.free(); } catch { /* trapped */ } }
    if (old) { old.ready.resolve(undefined); old.complete.resolve(undefined); }
    /** @type {Gen} */
    const g = { gen: ++generation, db: new glue.RelateDb(), phase: 'schema', ready: deferred(), complete: deferred(), report: null, error: null };
    data = g;
    engine.onStore(status());
    const steps = plan.steps;
    const lastLoad = steps.map((s) => s.phase).lastIndexOf('load');
    const live = () => { if (g !== data) throw new Superseded(); };
    const t0 = now();
    (async () => {
      try {
        const report = await runPlan(plan, {
          exec: (s, p) => { live(); return guarded(() => rw.exec(g.db, s, p)); },
          readFile: async (name) => { const b = await readFile(base, `${plan.directory}/${name}`); live(); return b; },
          onProgress: (p) => {
            const at = p.step - 1;
            const phase = at > lastLoad || (at === lastLoad && p.done === p.rows) ? (steps[at].phase === 'verify' ? 'verify' : 'deferred') : steps[at].phase;
            setPhase(g, phase === 'deferred' && at === lastLoad ? 'deferred' : phase);
            for (const sink of sinks) sink({ store: 'data', ...p, generation: g.gen });
          },
          between: async () => { await yieldNow(); live(); },
          now,
        });
        live();
        g.report = { nodes: report.nodes, relationships: report.relationships, steps: report.steps.length, generation: g.gen, ms: Math.round(now() - t0) };
        setPhase(g, 'complete');
        g.complete.resolve(undefined);
      } catch (e) {
        if (e instanceof Superseded || g !== data) return;
        g.error = first(e);
        if (!dead) { try { g.db.free(); } catch { /* */ } }
        g.db = null;
        g.phase = 'failed';
        engine.onStore(status());
        const err = e instanceof EngineError ? e : new EngineError(`the store failed to build: ${first(e)}`, 'build-failed');
        g.ready.reject(err);
        g.complete.reject(err);
      }
    })();
    return g;
  }

  /** Wait for the current generation to reach ready (or complete), following rebuilds. @param {'ready'|'complete'} what */
  async function current(what) {
    for (;;) {
      if (dead) throw new EngineError('the engine trapped earlier; replace the worker', 'trap', true);
      if (starting) { try { await starting; } catch { /* reported by build */ } }
      const g = data;
      if (!g) throw new EngineError('no store: send build first', 'not-built');
      await g[what].promise;
      if (g === data) return g;
    }
  }

  /** @param {any} args */
  function build(args) {
    if (!args?.doc || typeof args.doc !== 'object') throw new EngineError('build needs {doc, embeddings, base}', 'bad-request');
    const p = startBuild(args);
    starting = p.then(() => undefined, () => undefined);
    return p.then(async () => ({ ontology: onto?.report, data: (await current('complete')).report }));
  }

  /** The ontology store, then the data store started. @param {any} args */
  async function startBuild(args) {
    if (!glue) await init();
    doc = args.doc;
    checkCache = null;
    base = String(args.base ?? '');
    embeddingsFile = args.embeddings ?? null;
    // the ontology store
    if (onto?.db) { try { onto.db.free(); } catch { /* */ } }
    onto = null;
    const els = elements(/** @type {Record<string, any>} */ (doc));
    const vectors = embeddingsFile ? await vectorsFor(embeddingsFile, els.map((e) => e.text)) : new Map();
    const odb = new glue.RelateDb();
    const written = guarded(() => writeOntology((s, p) => rw.exec(odb, s, p), els, (e) => vectors.get(e.text) ?? null));
    onto = { db: odb, els, report: written };
    for (const sink of sinks) sink({ store: 'ontology', step: 1, steps: 1, id: 'the ontology store', kind: 'ontology', phase: 'complete', done: written.elements, rows: written.elements, generation: 0 });
    // the data store; the procedures' modes for the guard come from its handle
    const g = startData();
    modes = new Map(raw(g.db, 'SHOW PROCEDURES YIELD name, mode RETURN name, mode').rows.map((/** @type {any} */ r) => [String(r.name), String(r.mode)]));
    starting = null;
  }

  /** @param {string} cypher */
  function explainOn(/** @type {any} */ db, cypher) {
    const env = raw(db, `EXPLAIN ${cypher}`);
    if (env.error != null) return { plans: false, error: first(env.error), category: rw.classify(env.error), operators: [], writes: [], notifications: [] };
    const { operators, writes } = writeOperators(env.plan, modes);
    const notifications = (env.notifications ?? []).map((/** @type {any} */ n) => ({ code: String(n.code ?? ''), title: String(n.title ?? ''), description: String(n.description ?? '') }));
    return { plans: true, error: null, category: null, operators, writes, notifications };
  }

  /** @param {any} args */
  async function query(args) {
    const cypher = String(args?.cypher ?? '');
    if (!cypher.trim()) throw new EngineError('query needs {cypher}', 'bad-request');
    const limit = Math.min(ROW_LIMIT_MAX, Math.max(1, Number.isInteger(args?.limit) ? args.limit : ROW_LIMIT));
    const params = args?.params ?? null;
    if (params !== null && (typeof params !== 'object' || Array.isArray(params))) throw new EngineError('params must be a map', 'bad-request');
    for (const [k, v] of Object.entries(params ?? {})) {
      // lib/relate_wasm.mjs R3: a null or missing value is never what a caller meant
      if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) throw new EngineError(`the parameter $${k} is ${String(v)}`, 'parameter');
    }
    const g = await current('ready');
    const store = { generation: g.gen, phase: g.phase, complete: g.phase === 'complete' };
    /** @type {any} */
    const result = { outcome: 'error', columns: [], columnTypes: [], rows: [], total: 0, truncated: false, limit, summarised: { vectors: 0, texts: 0 },
      error: null, category: null, guard: { refusedBy: null, findings: [], operators: [], moved: {} }, rebuilt: false, store };
    if (prechecks) {
      /** @type {any[]} */ let findings;
      try {
        findings = lint(cypher, /** @type {Record<string, any>} */ (doc)).filter((f) => f.rule === 'write-clause');
      } catch (e) {
        // a query the linter cannot read is not run unread
        findings = [{ rule: 'write-clause', message: `the linter could not read the query: ${first(e)}` }];
      }
      result.guard.findings = findings.map((f) => ({ rule: f.rule, message: f.message }));
      if (findings.length) {
        Object.assign(result, { outcome: 'refused', error: findings[0].message, category: 'readonly' });
        result.guard.refusedBy = 'lint';
        return result;
      }
      const plan = explainOn(g.db, cypher);
      result.guard.operators = plan.operators;
      if (!plan.plans) return Object.assign(result, { outcome: 'error', error: plan.error, category: plan.category });
      if (plan.writes.length) {
        Object.assign(result, { outcome: 'refused', error: `the plan writes: ${plan.writes.join(', ')}`, category: 'readonly' });
        result.guard.refusedBy = 'plan';
        return result;
      }
    }
    const env = raw(g.db, cypher, params);
    if (env.error != null) return Object.assign(result, { outcome: 'error', error: first(env.error), category: rw.classify(env.error) });
    Object.assign(result, encodeResult(env, { limit }));
    result.outcome = result.total ? 'rows' : 'empty';
    const moved = movedStats(env.stats);
    result.guard.moved = moved;
    if (Object.keys(moved).length) {
      // P33: the counters are the store's own account of the write. The handle is thrown away.
      rebuilds++;
      startData();
      await current('complete');
      Object.assign(result, { outcome: 'wrote', rebuilt: true, error: `the query wrote to the store (${Object.entries(moved).map(([k, v]) => `${k} ${v}`).join(', ')}); it was built again` });
    }
    return result;
  }

  /** @param {any} args */
  async function explain(args) {
    const cypher = String(args?.cypher ?? '');
    if (!cypher.trim()) throw new EngineError('explain needs {cypher}', 'bad-request');
    const g = await current('ready');
    return explainOn(g.db, cypher);
  }

  /** @param {any} args */
  async function retrieveOp(args) {
    // a build under way makes the ontology store first: wait for it rather than answer "no store"
    if (starting) { try { await starting; } catch { /* reported by build */ } }
    if (dead) throw new EngineError('the engine trapped earlier; replace the worker', 'trap', true);
    if (!onto) throw new EngineError('no ontology store: send build first', 'not-built');
    const question = String(args?.question ?? '');
    const vector = Array.isArray(args?.vector) ? args.vector : null;
    const db = onto.db;
    return guarded(() => retrieve((s, p) => rw.exec(db, s, p), onto?.els ?? [], { question, vector, words: args?.words !== false }));
  }

  /**
   * One entry's profile (web/profile.js): its statements built from the document, each run through
   * `query`, so the guard reads them as it reads a generated query. Waits for the complete store.
   * @param {any} args
   */
  async function profileOp(args) {
    const ref = String(args?.ref ?? '');
    if (!ref) throw new EngineError('profile needs {ref}', 'bad-request');
    if (!doc) throw new EngineError('no store: send build first', 'not-built');
    await current('complete');
    const d = /** @type {Record<string, any>} */ (doc);
    return profileEntry(d, ref, (cypher, params) => query({ cypher, params }));
  }

  /**
   * Checks of the document's rules on the data store (D50): named by id, built here from the document,
   * each statement run through `query` (under the guard). Waits for the complete store.
   * @param {any} args
   */
  async function checksOp(args) {
    if (!doc) throw new EngineError('no store: send build first', 'not-built');
    const ids = args?.ids ?? null;
    const what = args?.whatIf ?? null;
    if ((ids === null) === (what === null)) throw new EngineError('checks needs {ids} or {whatIf}', 'bad-request');
    const named = /** @type {unknown} */ (ids ?? what);
    if (!Array.isArray(named) || !named.length || named.some((x) => typeof x !== 'string')) throw new EngineError('checks: ids and whatIf are lists of names', 'bad-request');
    const examples = args?.examples ?? 5;
    if (!Number.isInteger(examples) || examples < 0 || examples > 10) throw new EngineError('checks: examples is 0 to 10', 'bad-request');
    const d = /** @type {Record<string, any>} */ (doc);
    checkCache ??= { checks: suite(d).byId, whatIf: new Map(whatIfs(d).map((w) => [w.id, w.check])) };
    const from = ids ? checkCache.checks : checkCache.whatIf;
    const list = named.map((id) => {
      const c = from.get(id);
      if (!c) throw new EngineError(`checks: no ${ids ? 'check' : 'what-if'} ${id}`, 'bad-request');
      return c;
    });
    const g = await current('complete');
    const exec = async (/** @type {string} */ cypher, /** @type {Record<string, any>} */ params) => {
      const r = await query({ cypher, params });
      if (r.outcome === 'rows' || r.outcome === 'empty') return r.rows;
      throw new Error(r.error ?? r.outcome);
    };
    const results = await runChecks(list, exec, { examples });
    return { results, store: { generation: g.gen, complete: g.phase === 'complete' } };
  }

  /** @type {Record<string, (args: any) => any>} */
  const OPS_IMPL = {
    init,
    build,
    status: () => ({ version: glue ? RELATE : null, ontology: { ready: !!onto, elements: onto?.els.length ?? 0 }, data: status(), memoryBytes: glue?.memory?.buffer?.byteLength ?? null }),
    query,
    explain,
    retrieve: retrieveOp,
    checks: checksOp,
    profile: profileOp,
  };

  /**
   * One op. Resolves its result; rejects with an EngineError.
   * @param {string} op @param {any} [args] @param {(p: any) => void} [onProgress]
   */
  async function call(op, args = {}, onProgress) {
    const fn = OPS_IMPL[op];
    if (!fn) throw new EngineError(`unknown op ${op}`, 'bad-request');
    if (dead) throw new EngineError('the engine trapped earlier; replace the worker', 'trap', true);
    if (onProgress) sinks.add(onProgress);
    try {
      return await fn(args);
    } catch (e) {
      if (e instanceof EngineError) throw e;
      if (rw.isTrap(e)) { dead = true; throw new EngineError(`the engine trapped: ${first(e)}; replace the worker`, 'trap', true); }
      throw new EngineError(first(e), e instanceof rw.RelateWasmError ? e.category : 'other');
    } finally {
      if (onProgress) sinks.delete(onProgress);
    }
  }

  /**
   * The protocol: one request message, its answers through `post`.
   * @param {any} message @param {(m: any) => void} post
   */
  async function handle(message, post) {
    const { id, op, ...args } = message ?? {};
    try {
      if (op === 'query' || op === 'explain') {
        // These wait for the structured tables. Say so, so the client's timeout counts only the time the op runs (D25).
        post({ id, waiting: true });
        try { await current('ready'); } catch { /* the op reports it */ }
        post({ id, started: true });
      } else if (op === 'profile' || op === 'checks') {
        // a profile or a check counts the whole store: it waits for the last table, which is not time it runs (D25)
        post({ id, waiting: true });
        try { await current('complete'); } catch { /* the op reports it */ }
        post({ id, started: true });
      } else if (op === 'retrieve' && starting) {
        // this one waits for the ontology store, while a build makes it
        post({ id, waiting: true });
        try { await starting; } catch { /* the op reports it */ }
        post({ id, started: true });
      }
      const result = await call(op, args, op === 'build' ? (p) => post({ id, progress: p }) : undefined);
      post({ id, ok: true, result });
    } catch (e) {
      const err = /** @type {EngineError} */ (e);
      post({ id, ok: false, error: err.message, category: err.category ?? 'other', trap: !!err.trap });
    }
  }

  return Object.assign(engine, { call, handle });
}

/**
 * Serve an engine on a port: a dedicated worker's `self`, or a MessagePort.
 * @param {{postMessage: (m: any) => void, onmessage: any}} port @param {ReturnType<typeof createEngine>} engine
 */
export function attach(port, engine) {
  const post = (/** @type {any} */ m) => port.postMessage(m);
  engine.onStore = (s) => post({ store: s });
  port.onmessage = (/** @type {MessageEvent} */ e) => {
    const m = e.data;
    engine.handle(m, post);
  };
}
