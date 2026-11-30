// @ts-check
/**
 * nl-check.js: what a statement written from a request in English must pass before it runs, and
 * the log of the store's statements that makes those checks possible (ADR-0027; NOTES.md D12 to
 * D14, M9 to M15).
 *
 * Relate's WASM build has no transactions (example 01's R2), so a write cannot be tried and rolled
 * back. A generated statement is therefore never run on the store first. The engine worker keeps a
 * log of every statement that wrote to the store or could have, with its raw parameters and
 * whether the engine refused it; a scratch copy is a second database in the same WASM instance,
 * rebuilt by replaying that log (M11). A refused statement is in the log too, and must be refused
 * again: it changed nothing, but it spent engine ids (M10). Everything a generated statement does,
 * it does to the copy first:
 *
 *   a read    the screen (nl.js screenRead), EXPLAIN (a syntax error, or a name outside the model:
 *             M9), a run on the copy, and no change counter moved
 *   a write   the screen (nl.js screenWrite; and no clock, no random number and no engine id: an
 *             early refusal, M15), the copy equal to the store, EXPLAIN, a run on the copy, the
 *             rules the engine does not enforce (ontology.js writeRules: allowed values, how many
 *             relationships a node has, the document's invariants, nothing undeclared, an entity's
 *             key as its folded name), the footprint (nl.js footprint: at most one new memory,
 *             message and session under the ids the page supplied and without a vector, at most
 *             one node that was there changed and nothing protected on it, at most one link or
 *             one memory removed), and a second run, which must leave the copy as the first did
 *             (ADR-0006). That is judged by the copy's state: the engine counts a SET that writes
 *             the value already there (M12).
 *
 * What is guaranteed rests on equalities, not on reading the statement's text: the copy must be
 * the store before the statement is tried (nodes, relationships, engine ids, a fingerprint of
 * every vector), and once the statement has run on the store, the store must be what the copy
 * became (`settle`). Undoing the last change is the same mechanism: the store is rebuilt from the
 * log without it, and is offered only while a replay of the whole log is the store.
 *
 * Nothing here touches the DOM. The engine worker (engine.worker.js) and harness/nl.mjs call the
 * same functions, as they call memory.js: what the page checks is what the regression run checks.
 *
 *   createGuard({rw, newDb, doc, store})   the log and the checks over it:
 *     reset()  begin(origin)  record(call)  join()      keep the log (the worker's hooks)
 *     read(cypher)                                      check a read
 *     write(db, cypher, params, {allowDelete})          check a write, up to what the preview shows
 *     settle(db, check, stats)                          after it ran on the store: is the store what the copy became?
 *     undo(db)                                          the store rebuilt without its last change
 *     state()                                           what is logged, and whether undo is possible
 *     scratch()                                         a scratch copy, for a caller that closes it
 *   snapshotOf(db, rw)              a store as the checks see it, vectors by their fingerprint
 *   view(snapshot)  diff(a, b)  unchanged(d)  canon(v)   a store by business key, and what changed
 *   replaysDifferently(cypher)      the clock or random function a statement calls, or null
 *   readsEngineIds(cypher)          the id function a statement calls, or null
 *   mayWrite(cypher)                whether a statement has a clause that can write
 *   SET_VECTOR                      the page's own statement that gives a stored memory its vector
 *   CHECKS                          each check's name, in the order they run
 */
import { DIMS } from './embed.js';
import { createMemory } from './memory.js';
import { KEY, LABELS, PROPERTIES, TYPES, footprint, screenRead, screenWrite, strip } from './nl.js';
import { audit, writeRules } from './ontology.js';

/** Each check, in the order it runs, as the preview and the reports name it. */
export const CHECKS = Object.freeze({
  screen: 'the screen: one statement, no schema clause or procedure call, only what the mode allows',
  copy: 'the scratch copy, rebuilt from the log of the store\'s statements, is the store',
  explain: 'the engine plans it, and it names nothing outside the model',
  run: 'it runs on the copy',
  effect: 'it changes something',
  rules: 'the rules the engine does not enforce still hold',
  footprint: 'it stays within what a generated change may touch',
  again: 'a second run leaves the copy as the first did',
});
const READ_CHECKS = /** @type {const} */ (['screen', 'explain', 'run']);
const WRITE_CHECKS = /** @type {const} */ (['screen', 'copy', 'explain', 'run', 'effect', 'rules', 'footprint', 'again']);

/**
 * The page's own statement that gives a stored memory its vector, after a generated write stored
 * it without one (M14). It sets a vector only where there is none, so a second run changes nothing.
 */
export const SET_VECTOR = `MATCH (m:Memory {id: $id})
WHERE m.embedding IS NULL
SET m.embedding = vector([x IN $vector | toFloat(x)], ${DIMS}, FLOAT32)
RETURN m.id AS id`;

/** Canonical JSON: object keys sorted. @param {any} v @returns {string} */
export function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/**
 * A statement as the screens below read it: comments and string literals blanked, as nl.js strip
 * does, but a name in backticks unwrapped, not blanked, since `rand`() is a call of rand.
 * @param {string} cypher
 */
function unwrapped(cypher) {
  return String(cypher)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:\\.|''|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|""|[^"\\])*"/g, "''")
    .replace(/`((?:``|[^`])*)`/g, '$1')
    .replace(/\/\/[^\n]*/g, ' ');
}

const TEMPORAL = '(datetime|localdatetime|date|time|localtime)';
/** Calls that read the clock or draw a number, each with how to name it. */
const CLOCKS = /** @type {Array<[RegExp, (m: RegExpExecArray) => string]>} */ ([
  [new RegExp(`\\b${TEMPORAL}\\s*\\.\\s*(transaction|statement|realtime)\\s*\\(`, 'i'), (m) => `${m[1]}.${m[2]}()`],
  // truncate with a unit and nothing to truncate takes the present moment
  [new RegExp(`\\b${TEMPORAL}\\s*\\.\\s*truncate\\s*\\(\\s*''\\s*\\)`, 'i'), (m) => `${m[1]}.truncate() of the present moment`],
  [new RegExp(`\\b${TEMPORAL}\\s*\\(\\s*(?:\\{\\s*timezone\\s*:\\s*''\\s*\\}\\s*)?\\)`, 'i'), (m) => `${m[1]}()`],
  [/\b(timestamp|rand|randomuuid)\s*\(/i, (m) => `${m[1]}()`],
]);
/**
 * The clock or random function a statement calls, or null: such a statement gives another result
 * when it is run again, so a log that holds one may not rebuild the store it came from (M15).
 * `datetime($message.at)` and `datetime('2026-03-09T09:00:00Z')` read no clock. This reads the
 * statement's text, so it is an early refusal and not a guarantee: the guarantee is that the copy
 * must equal the store.
 * @param {string} cypher
 * @returns {string|null}
 */
export function replaysDifferently(cypher) {
  const text = unwrapped(cypher);
  for (const [re, name] of CLOCKS) {
    const m = re.exec(text);
    if (m) return name(m);
  }
  return null;
}

/**
 * The function a statement reads an engine id with, or null. An engine id is the store's own
 * numbering; a generated change that writes one down stores something no request asked for.
 * @param {string} cypher
 * @returns {string|null}
 */
export function readsEngineIds(cypher) {
  const m = /\b(id|elementid)\s*\(/i.exec(unwrapped(cypher));
  return m ? `${m[1]}()` : null;
}

/**
 * Whether a statement has a clause that can write, by its text: such a statement is logged whatever
 * it did, because it can spend engine ids while moving no counter (a node created and deleted in
 * one statement: M12) and while being refused (M10). A CALL of a subquery is no such clause.
 * @param {string} cypher
 */
export const mayWrite = (cypher) => /\b(?:CREATE|MERGE|SET|DELETE|DETACH|REMOVE|INSERT|FOREACH|DROP|ALTER|LOAD)\b|\bCALL\b(?!\s*[{(])/i.test(strip(cypher));

/**
 * @typedef {import('./nl.js').View} View
 * @typedef {import('./nl.js').Diff} Diff
 * @typedef {{nodes: Array<{id: number, label: string, props: Record<string, any>}>,
 *            rels: Array<{id: number, type: string, source: number, target: number}>}} Snapshot  memory.js snapshot()
 * @typedef {{change: number, origin: string, statement: string, params: Record<string, any>, refused: boolean}} Entry
 *   one logged statement: `change` numbers the operation it belongs to (a remember is three
 *   statements, one change), `origin` says what made it (schema, tool, console, apply), `refused`
 *   that the engine refused it (it changed nothing and is replayed to be refused again)
 * @typedef {{id: string, ok: boolean|null, problems: string[], says?: string}} Check  ok: null when it was not reached; says: CHECKS[id]
 */

/**
 * A store by business key, engine ids left out: nodes as "Label:key", relationships as
 * "Label:key -TYPE-> Label:key". A memory's vector is not in a snapshot: `embedded` says whether
 * it has one, and `vector` is a fingerprint of it, so that a vector replaced by another shows.
 * @param {Snapshot} snapshot
 * @returns {View}
 */
export function view(snapshot) {
  const name = new Map(snapshot.nodes.map((n) => [n.id, `${n.label}:${n.props[KEY[/** @type {keyof typeof KEY} */ (n.label)]]}`]));
  return {
    nodes: new Map(snapshot.nodes.map((n) => [/** @type {string} */ (name.get(n.id)), { label: n.label, props: n.props }])),
    rels: new Set(snapshot.rels.map((r) => `${name.get(r.source)} -${r.type}-> ${name.get(r.target)}`)),
  };
}

/**
 * What changed between two views.
 * @param {View} a @param {View} b
 * @returns {Diff}
 */
export function diff(a, b) {
  const nodesChanged = [];
  for (const [key, nb] of b.nodes) {
    const na = a.nodes.get(key);
    if (!na) continue;
    /** @type {Record<string, [any, any]>} */ const changed = {};
    for (const prop of new Set([...Object.keys(na.props), ...Object.keys(nb.props)])) {
      if (canon(na.props[prop]) !== canon(nb.props[prop])) changed[prop] = [na.props[prop] ?? null, nb.props[prop] ?? null];
    }
    if (Object.keys(changed).length) nodesChanged.push({ key, changed });
  }
  return {
    nodesAdded: [...b.nodes.keys()].filter((k) => !a.nodes.has(k)),
    nodesRemoved: [...a.nodes.keys()].filter((k) => !b.nodes.has(k)),
    nodesChanged,
    relsAdded: [...b.rels].filter((r) => !a.rels.has(r)),
    relsRemoved: [...a.rels].filter((r) => !b.rels.has(r)),
  };
}

/** @param {Diff} d */
export const unchanged = (d) => !d.nodesAdded.length && !d.nodesRemoved.length && !d.nodesChanged.length && !d.relsAdded.length && !d.relsRemoved.length;

/** A node in words. @param {string} key @param {{label: string, props: Record<string, any>}|undefined} n */
function nodeLine(key, n) {
  const p = n?.props ?? {};
  const id = key.slice(key.indexOf(':') + 1);
  if (n?.label === 'Memory') {
    return `Memory ${id}: a ${p.kind} "${p.text}" (gist "${p.gist}"${p.slot ? `, slot ${p.slot}` : ''}${p.rationale ? `, because ${p.rationale}` : ''}${p.embedded ? ', with a vector' : ''})`;
  }
  if (n?.label === 'Message') return `Message ${id}: "${p.text}"`;
  if (n?.label === 'Session') return `Session ${id}: "${p.title}"`;
  if (n?.label === 'Entity') return `Entity ${id}: ${p.name} (${p.kind})`;
  return key.replace(':', ' ');
}
/** A relationship in words. @param {string} rel */
const relLine = (rel) => { const m = /^(.*) -([A-Z_]+)-> (.*)$/.exec(rel); return m ? `(${m[1].replace(':', ' ')})-[:${m[2]}]->(${m[3].replace(':', ' ')})` : rel; };
const shown = (/** @type {any} */ v) => (v === null || v === undefined ? 'nothing' : typeof v === 'string' ? `"${v}"` : String(v));

/**
 * A write's changes in words: what the preview lists, and what the reports print.
 * @param {Diff} d @param {View} before @param {View} after
 * @returns {{added: string[], changed: string[], removed: string[]}}
 */
export function changeLines(d, before, after) {
  /** One line per property, and one for the vector, which a view shows as `embedded` and a fingerprint. @param {{key: string, changed: Record<string, [any, any]>}} c */
  const changedLines = ({ key, changed }) => {
    const name = key.replace(':', ' ');
    const lines = Object.entries(changed).filter(([prop]) => prop !== 'embedded' && prop !== 'vector').map(([prop, [a, b]]) => `${name}: ${prop} ${shown(a)} becomes ${shown(b)}`);
    if ('embedded' in changed || 'vector' in changed) {
      const [had, has] = changed.embedded ?? [true, true];
      lines.push(`${name}: ${!had && has ? 'it is given a vector' : had && !has ? 'its vector is removed' : 'its vector is replaced by another'}`);
    }
    return lines;
  };
  return {
    added: [...d.nodesAdded.map((k) => nodeLine(k, after.nodes.get(k))), ...d.relsAdded.map(relLine)],
    changed: d.nodesChanged.flatMap(changedLines),
    removed: [...d.nodesRemoved.map((k) => nodeLine(k, before.nodes.get(k))), ...d.relsRemoved.map(relLine)],
  };
}

const KNOWN = {
  Label: new Set(LABELS),
  RelationshipType: new Set(TYPES),
  PropertyKey: new Set(Object.values(PROPERTIES).flat()),
};
const TRAP = 'the engine stopped on it (a WebAssembly trap)';
/** A short stable fingerprint of a text (FNV-1a). @param {string} text */
function fingerprint(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, '0');
}
const VECTORS = 'MATCH (m:Memory)\nWHERE m.embedding IS NOT NULL\nRETURN m.id AS id, m.embedding AS v';
/** A run the copy did not survive, or refused, in words. @param {string} error */
const refusal = (error) => (error === TRAP ? `${TRAP}; that was the copy, and the store is as it was` : `the engine refused it: ${error}`);

/**
 * A database handle with what every check uses. A trap is caught here: it leaves this handle
 * unusable (example 01's R14) and every other handle of the instance as it was (M15).
 * @param {any} db  a RelateDb
 * @param {any} rw  lib/relate_wasm.mjs
 */
function open(db, rw) {
  let trapped = false;
  /** @param {string} cypher @param {Record<string, any>|null} [params] */
  const exec = (cypher, params = null) => rw.exec(db, cypher, params ?? {}, { allowNull: true });
  /** Like exec, but an engine refusal is a result: {error} with the engine's first line. @param {string} cypher @param {Record<string, any>|null} [params] */
  const tryExec = (cypher, params = null) => {
    try {
      const r = exec(cypher, params);
      return { columns: r.columns, rows: r.rows, stats: /** @type {Record<string, number>} */ (Object.fromEntries(Object.entries(r.stats ?? {}).filter(([, n]) => /** @type {number} */ (n) > 0))), error: null };
    } catch (err) {
      if (rw.isTrap(err)) { trapped = true; return { columns: [], rows: [], stats: {}, error: TRAP }; }
      if (!(err instanceof rw.RelateWasmError)) throw err;
      return { columns: [], rows: [], stats: {}, error: String(err.detail ?? err.message).split('\n')[0] };
    }
  };
  /** EXPLAIN: a syntax or semantic error, and the names the engine does not know (M9). @param {string} cypher @param {Record<string, any>|null} [params] */
  const explain = (cypher, params = null) => {
    let env;
    try {
      env = JSON.parse(db.execute(`EXPLAIN ${cypher}`, JSON.stringify(params ?? {})));
    } catch (err) {
      if (!rw.isTrap(err)) throw err;
      trapped = true;
      return { error: TRAP, unknown: [] };
    }
    const unknown = (env.notifications ?? [])
      .filter((/** @type {any} */ n) => /Unknown(Label|RelationshipType|PropertyKey)Warning$/.test(n.code))
      .map((/** @type {any} */ n) => ({ kind: /** @type {string} */ (/Unknown(\w+)Warning$/.exec(n.code)?.[1]), name: /`([^`]*)`/.exec(n.description)?.[1] ?? '' }));
    return { error: env.error ? String(env.error).split('\n')[0] : null, unknown };
  };
  /** memory.js snapshot(), each memory that has a vector also carrying a fingerprint of it. @returns {Snapshot} */
  const snapshot = () => {
    const s = createMemory(db, rw.exec).snapshot();
    const vectors = new Map(exec(VECTORS).rows.map((/** @type {any} */ r) => [r.id, fingerprint(JSON.stringify(r.v))]));
    for (const n of s.nodes) if (n.label === 'Memory' && vectors.has(n.props.id)) n.props = { ...n.props, vector: vectors.get(n.props.id) };
    return s;
  };
  return {
    db, exec, tryExec, explain, snapshot,
    trapped: () => trapped,
    /** A trapped handle cannot be freed either: it is left to the instance. */
    close() { if (!trapped) { try { db.free(); } catch { /* already gone */ } } },
  };
}

/**
 * A store as the checks see it: memory.js snapshot(), each memory that has a vector also carrying
 * a fingerprint of it. Two stores are the same store when these are equal.
 * @param {any} db  a RelateDb @param {any} rw  lib/relate_wasm.mjs
 * @returns {Snapshot}
 */
export const snapshotOf = (db, rw) => open(db, rw).snapshot();

/** Problems EXPLAIN reports: an error, or a name the graph model does not have. @param {ReturnType<typeof open>} h @param {string} cypher @param {Record<string, any>|null} params */
function explainProblems(h, cypher, params) {
  const { error, unknown } = h.explain(cypher, params);
  if (error) return [`the engine rejects it: ${error}`];
  // the engine also warns about a name no data uses yet (a property no node has so far: M9), so
  // only names outside the graph model count
  return unknown.filter((u) => !KNOWN[/** @type {keyof typeof KNOWN} */ (u.kind)]?.has(u.name))
    .map((u) => `unknown ${u.kind === 'PropertyKey' ? 'property' : u.kind === 'RelationshipType' ? 'relationship type' : 'label'} ${u.name}`);
}

/** What sets a store apart from a replay of its log, in a few words. @param {Snapshot} store @param {Snapshot} replay */
function difference(store, replay) {
  const name = (/** @type {Snapshot['nodes'][number]} */ n) => `${n.label} ${n.props[KEY[/** @type {keyof typeof KEY} */ (n.label)]] ?? '?'}`;
  if (store.nodes.length !== replay.nodes.length || store.rels.length !== replay.rels.length) {
    return `the store holds ${store.nodes.length} nodes and ${store.rels.length} relationships, a replay ${replay.nodes.length} and ${replay.rels.length}`;
  }
  const ids = new Map(replay.nodes.map((n) => [name(n), n.id]));
  const moved = store.nodes.filter((n) => ids.has(name(n)) && ids.get(name(n)) !== n.id);
  if (moved.length) return `${moved.length === 1 ? 'one node has' : `${moved.length} nodes have`} another engine id in a replay, ${name(moved[0])} among them`;
  const other = store.nodes.find((n, i) => canon(n) !== canon(replay.nodes[i]));
  return other ? `${name(other)} is not the same in a replay` : 'a relationship is not the same in a replay';
}

/**
 * The log of a store's statements, and the checks that replay it.
 * @param {{rw: any, newDb: () => any, doc: any, store?: (() => any) | null}} deps  rw:
 *   lib/relate_wasm.mjs; newDb: another database in the same WASM instance; doc: the ontology
 *   document, for the rules; store: the store as it is now, for state() to hold a replay against
 */
export function createGuard({ rw, newDb, doc, store = null }) {
  /** @type {Entry[]} */ let log = [];
  let change = 0;
  let origin = 'schema';
  /** Why the log can no longer be trusted to rebuild this store: set once, kept until a new store. */
  let distrust = '';
  const rules = writeRules(doc);

  /**
   * A second database with the log's statements replayed into it: each must do again what it did,
   * a refused one be refused again (it spent ids: M10).
   * @param {Entry[]} entries
   */
  const rebuild = (entries) => {
    const db = newDb();
    try {
      for (const w of entries) {
        let refused = false;
        try {
          rw.exec(db, w.statement, w.params, { allowNull: true });
        } catch (err) {
          if (rw.isTrap(err) || !(err instanceof rw.RelateWasmError)) throw err;
          if (!w.refused) throw new Error(`a statement the store ran is refused in a replay (${String(err.message).split('\n')[0]})`);
          refused = true;
        }
        if (w.refused && !refused) throw new Error('a statement the store refused is accepted in a replay');
      }
    } catch (err) {
      try { db.free(); } catch { /* a trapped handle */ }
      throw err;
    }
    return open(db, rw);
  };
  /**
   * Why a replay of the whole log is not the store, or '' when it is: nodes, relationships, engine
   * ids and the fingerprint of every vector.
   * @param {any} db  the store
   * @param {ReturnType<typeof open>} [replayed]  a replay already made, which the caller closes
   */
  const unfaithful = (db, replayed) => {
    if (distrust) return distrust;
    let copy = replayed;
    try {
      copy = copy ?? rebuild(log);
      const [mine, theirs] = [open(db, rw).snapshot(), copy.snapshot()];
      if (canon(mine) === canon(theirs)) return '';
      const clock = log.map((w) => replaysDifferently(w.statement)).find(Boolean);
      return `a replay of the store's log of ${log.length} statements is not the store: ${difference(mine, theirs)}${clock ? ` (the log holds a statement that calls ${clock})` : ''}`;
    } catch (err) {
      return `the store's log does not replay: ${String(/** @type {any} */ (err)?.message ?? err).split('\n')[0]}`;
    } finally {
      if (copy && copy !== replayed) copy.close();
    }
  };
  /** Checks in their order, the ones not reached marked so. @param {readonly string[]} ids @param {Check[]} done */
  const fill = (ids, done) => ids.map((id) => ({ ...(done.find((c) => c.id === id) ?? { id, ok: null, problems: [] }), says: CHECKS[/** @type {keyof typeof CHECKS} */ (id)] }));
  /** The last statement that changed the store: refused ones after it changed nothing. */
  const lastChange = () => { for (let i = log.length - 1; i >= 0; i--) if (!log[i].refused) return i; return -1; };
  /**
   * Whether the last change can be undone, and why not: it must be one applied from a request in
   * English, nothing before it may read a clock, and a replay of the whole log must be the store.
   * @param {any} db  the store, or null where there is none to hold a replay against
   * @returns {{can: boolean, why: string, statements: number}}
   */
  const undoPlan = (db) => {
    const at = lastChange();
    const last = log[at];
    if (!last || last.origin !== 'apply') return { can: false, why: 'the last change to the store was not a change asked for in English', statements: 0 };
    const earlier = log.slice(0, at + 1).filter((w) => w.change !== last.change);
    for (const w of earlier) {
      const fn = replaysDifferently(w.statement);
      if (fn) return { can: false, why: `the log holds a statement that calls ${fn}, which gives another value when replayed, so the store cannot be rebuilt from it`, statements: 0 };
    }
    const why = db ? unfaithful(db) : distrust;
    if (why) return { can: false, why: `${why}, so the store cannot be rebuilt from it`, statements: 0 };
    return { can: true, why: '', statements: log.filter((w) => w.change === last.change).length };
  };

  return {
    /** A new store: an empty log. */
    reset() { log = []; change = 0; origin = 'schema'; distrust = ''; },
    /** The next operation begins: its statements are one change. @param {string} from  schema, tool, console or apply */
    begin(from) { change++; origin = from; },
    /** The next statements belong to the change before (the vector of a memory an applied write stored). */
    join() { const last = log[log.length - 1]; if (last) { change = last.change; origin = last.origin; } },
    /**
     * memory.js onCall, or the worker's own statements. A statement is logged when it wrote, and
     * when by its text it could have: refused or not, counters moved or not, it may have spent
     * engine ids, and a replay must spend the same (M10, M12).
     * @param {{write: boolean, statement: string, params: Record<string, any>, error: string|null}} call
     */
    record(call) {
      if (call.error ? !mayWrite(call.statement) : !(call.write || mayWrite(call.statement))) return;
      log.push({ change, origin, statement: call.statement, params: call.params ?? {}, refused: !!call.error });
    },
    /**
     * What is logged (`logged`: every statement; `writes`: the ones the engine ran), and whether
     * the last change can be undone. With a store to hold it against, that includes a replay.
     */
    state() { return { logged: log.length, writes: log.filter((w) => !w.refused).length, undo: undoPlan(store?.() ?? null) }; },
    /** A scratch copy of the store, for a caller that tries something on it and closes it (harness/nl.mjs). */
    scratch: () => rebuild(log),

    /**
     * Check a read: the screen, EXPLAIN and a run, all on a scratch copy, so neither a write the
     * screen missed nor a trap reaches the store. `rows` are the copy's.
     * @param {string} cypher
     * @returns {{ok: boolean, problems: string[], checks: Check[], columns: string[], rows: any[]}}
     */
    read(cypher) {
      /** @type {Check[]} */ const checks = [];
      const out = (/** @type {string[]} */ columns = [], /** @type {any[]} */ rows = []) => {
        const all = fill(READ_CHECKS, checks);
        return { ok: all.every((c) => c.ok === true), problems: all.flatMap((c) => c.problems), checks: all, columns, rows };
      };
      const screen = screenRead(cypher);
      checks.push({ id: 'screen', ok: !screen.length, problems: screen });
      if (screen.length) return out();
      let copy;
      try {
        copy = rebuild(log);
      } catch (err) {
        checks.push({ id: 'explain', ok: false, problems: [`there is no copy to try it on: the store's log does not replay (${String(/** @type {any} */ (err)?.message ?? err).split('\n')[0]})`] });
        return out();
      }
      try {
        const named = explainProblems(copy, cypher, null);
        checks.push({ id: 'explain', ok: !named.length, problems: named });
        if (named.length) return out();
        const res = copy.tryExec(cypher);
        const moved = Object.entries(res.stats).map(([k, n]) => `${k} ${n}`);
        const problems = res.error ? [refusal(res.error)] : moved.length ? [`it changed the store (${moved.join(', ')})`] : [];
        checks.push({ id: 'run', ok: !problems.length, problems });
        return out(res.columns, res.rows);
      } finally {
        copy.close();
      }
    },

    /**
     * Check a write by running it on a scratch copy. What it stored is read from the copy's
     * changes, never from the returned rows: a memory stored in a slot nothing held ends on a
     * MATCH that finds nothing, and returns no row (M13). `after` is the copy once the statement
     * has run, for `settle`.
     * @param {any} db  the store
     * @param {string} cypher
     * @param {any} params  the parameters the page supplies (nl.js writeParams)
     * @param {{allowDelete?: boolean}} [opts]
     * @returns {{ok: boolean, problems: string[], checks: Check[], diff: Diff|null,
     *            changes: {added: string[], changed: string[], removed: string[]}|null,
     *            stats: Record<string, number>, rows: any[], idempotent: boolean|null,
     *            stored: {id: string, kind: string, text: string, replaces: string[]}|null,
     *            logged: number, after: string|null}}
     */
    write(db, cypher, params, { allowDelete = false } = {}) {
      /** @type {Check[]} */ const checks = [];
      /** @type {any} */ let rest = { diff: null, changes: null, stats: {}, rows: [], idempotent: null, stored: null, after: null };
      const out = () => {
        const all = fill(WRITE_CHECKS, checks);
        return { ok: all.every((c) => c.ok === true), problems: all.flatMap((c) => c.problems), checks: all, ...rest, logged: log.length };
      };
      const stop = (/** @type {string} */ id, /** @type {string[]} */ problems) => { checks.push({ id, ok: !problems.length, problems }); return problems.length > 0; };

      // by the statement's text: an early refusal. What is guaranteed is checked on the copy below.
      const screen = screenWrite(cypher);
      const clock = replaysDifferently(cypher);
      if (clock) screen.push(`calls ${clock}: a generated change takes its time from the parameters, so that it does the same when replayed`);
      const ids = readsEngineIds(cypher);
      if (ids) screen.push(`reads an engine id with ${ids}: a generated change names things by their id and key properties`);
      if (stop('screen', screen)) return out();

      let copy;
      try {
        copy = rebuild(log);
      } catch (err) {
        stop('copy', [`the store's log does not replay, so a change cannot be tried on a copy first: ${String(/** @type {any} */ (err)?.message ?? err).split('\n')[0]}`]);
        return out();
      }
      try {
        const why = unfaithful(db, copy);
        if (stop('copy', why ? [`${why}, so a change cannot be tried on a copy first`] : [])) return out();
        if (stop('explain', explainProblems(copy, cypher, params))) return out();

        const before = view(copy.snapshot());
        const first = copy.tryExec(cypher, params);
        if (stop('run', first.error ? [refusal(first.error)] : [])) return out();
        const became = copy.snapshot();
        const after = view(became);
        const d = diff(before, after);
        const key = d.nodesAdded.find((k) => k.startsWith('Memory:'));
        const m = key ? after.nodes.get(key)?.props : null;
        rest = {
          diff: d, changes: changeLines(d, before, after), stats: first.stats, rows: first.rows, idempotent: null,
          stored: m ? { id: m.id, kind: m.kind, text: m.text, replaces: d.nodesChanged.filter((c) => c.key.startsWith('Memory:') && c.changed.current?.[1] === false).map((c) => c.key.slice(7)) } : null,
          after: canon(became),
        };
        stop('effect', unchanged(d) ? ['it changed nothing'] : []);
        const broken = audit(doc, (text, p) => copy.exec(text, p).rows, rules).filter((r) => r.violations.length);
        stop('rules', broken.map((r) => `breaks ${r.id}: ${r.says} (${r.violations.join('; ')})`));
        stop('footprint', footprint({ diff: d, before, after, params, allowDelete }));
        // by state, not by counters: the engine counts a SET that writes the value already there (M12)
        const second = copy.tryExec(cypher, params);
        rest.idempotent = !second.error && unchanged(diff(after, view(copy.snapshot())));
        stop('again', rest.idempotent ? [] : [second.error ? `a second run fails: ${second.error}` : 'a second run changes the store again: the write is not idempotent']);
        return out();
      } finally {
        copy.close();
      }
    },

    /**
     * After a checked change has run on the store: is the store what the copy became, engine ids
     * and vectors included, and did it count what the copy counted? '' when it is. When it is not,
     * the change is on the store all the same and the log can no longer be trusted to rebuild it:
     * from then on no change is tried and nothing is undone, until a new store.
     * @param {any} db  the store, after the statement ran on it
     * @param {{after: string|null, stats: Record<string, number>}} check  what write() returned for it
     * @param {Record<string, number>} stats  the store's counters for it
     */
    settle(db, check, stats) {
      const mine = Object.fromEntries(Object.entries(stats ?? {}).filter(([, n]) => n > 0));
      const same = canon(open(db, rw).snapshot()) === check.after && canon(mine) === canon(check.stats);
      if (!same) distrust = 'a change did not leave the store as it left the copy it was tried on';
      return same ? '' : distrust;
    },

    /**
     * The store without its last change: a new database rebuilt from the log without that
     * change's statements, and without the refused statements that came after it. Offered only for
     * a change applied from a request in English, and only while a replay of the whole log is the
     * store.
     * @param {any} db  the store as it is
     * @returns {{db: any, removed: number, replayed: number} | {problem: string}}  db: the rebuilt
     *   store, which the caller swaps in (and frees the old one)
     */
    undo(db) {
      const plan = undoPlan(db);
      if (!plan.can) return { problem: plan.why };
      const at = lastChange();
      const keep = log.slice(0, at + 1).filter((w) => w.change !== log[at].change);
      let fresh;
      try {
        fresh = rebuild(keep);
      } catch (err) {
        return { problem: `the store's log does not replay (${String(/** @type {any} */ (err)?.message ?? err).split('\n')[0]})` };
      }
      log = keep;
      return { db: fresh.db, removed: plan.statements, replayed: keep.filter((w) => !w.refused).length };
    },
  };
}
