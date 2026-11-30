// @ts-check
/**
 * harness/nl.mjs: the "ask in English" part of example 03's regression run (ADR-0024). The model
 * that writes the statements never runs here (no GPU in CI, and its output is not byte-stable:
 * ADR-0004); its recorded replies do, with everything the page does to a reply.
 *
 *   nlSection(mod, replay, {pin})   out/nl.txt, for harness/run.mjs:
 *     - the prompt (web/nl.js): the store card of each conversation, in each mode, and the sha256 of
 *       the messages for one fixed request;
 *     - the screens against a table of statements, good and bad, and the replies' two forms;
 *     - the Relate behaviours the checks depend on, each a minimal repro (NOTES.md M9 to M15);
 *     - what the checks stop (web/nl-check.js): reads and changes a model could write, each stopped
 *       by the check that is there for it;
 *     - every recorded reply (data/nl-canned.json), in each of the three modes: that its prompt is
 *       the one the page builds today, what the reply is, the checks' results, a read's rows, a
 *       change's additions, changes and removals, its counters and its second run, and whether it
 *       is right, judged against a reference statement (harness/nl-samples.mjs);
 *     - a change applied to the store, held against what its copy became, given its vector, and
 *       undone; the same after statements that spend engine ids and leave no other trace (one the
 *       engine refuses, one that moves no counter); where undo is withheld; and what the guard
 *       does if a store is ever not what its copy became.
 *     It fails the run (`PIN: ... changed`) when a recorded prompt is no longer the page's, when a
 *     recording's verdict is no longer what the checks and the reference say, or when a behaviour
 *     stops reproducing. It adds `nl` to out/replay.json: what harness/drive.mjs holds the page to.
 *   openStore, judge, verdictOf    shared with harness/nl-record.mjs, which makes the recordings
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as rw from '../../../lib/relate_wasm.mjs';
import { plan, scriptedTurn } from '../web/agent.js';
import { DIMS, createEmbedder, precomputed } from '../web/embed.js';
import * as M from '../web/memory.js';
import * as NL from '../web/nl.js';
import { CHECKS, SET_VECTOR, canon, createGuard, mayWrite, readsEngineIds, replaysDifferently, snapshotOf, view } from '../web/nl-check.js';
import { askMode } from '../web/ask.js';
import { MODEL_LIB, PUBLISHED_MODEL, appConfig, isChange, modeOf, promptOf, recorded, request, samplesOf } from '../web/nl-model.js';
import { SAMPLES } from './nl-samples.mjs';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SCENARIOS = ['team', 'trip', 'code'];
/** The time a generated change gets in the run: what ?test=1 gives a typed turn in the page. */
export const AT = '2026-01-01T00:00:00Z';
const readJson = (/** @type {string} */ rel) => JSON.parse(fs.readFileSync(path.join(EX, rel), 'utf8'));
const mask = (/** @type {string} */ s) => s.replace(/`constraint_[0-9a-f]+`/g, '`constraint_<generated>`');
const plural = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => `${n} ${n === 1 ? one : many}`;

/**
 * A conversation's store after its scripted turns, with the log of its writes and the checks over
 * it, built as the engine worker builds its own (web/engine.worker.js).
 * @param {any} mod  the Relate glue (lib/relate_wasm.mjs loadNode)
 * @param {string} id  team, trip or code
 */
export async function openStore(mod, id) {
  const doc = readJson('data/agent-memory.ontology.json');
  const embedder = createEmbedder({ known: precomputed(readJson('data/embeddings.json')) });
  /** @type {any} */ let db = null;
  const guard = createGuard({ rw, newDb: () => new mod.RelateDb(), doc, store: () => db });
  db = new mod.RelateDb();
  const onCall = (/** @type {any} */ c) => guard.record(c);
  let memory = M.createMemory(db, rw.exec, { onCall });
  guard.reset();
  memory.schema();
  const steps = plan(readJson(`data/scenarios/${id}.json`));
  for (const step of steps) {
    guard.begin('tool');
    await scriptedTurn(/** @type {any} */ ({ ...memory, embed: embedder.embed }), step);
  }
  const seq = steps.length + 1;
  return {
    id, guard, embedder, turns: steps.length,
    db: () => db,
    /** The store as the checks see it (the page's snapshot, and a fingerprint of each vector). */
    snapshot: () => snapshotOf(db, rw),
    /** The parameters the page would supply for a change asked for now. @param {string} text */
    params: (text) => NL.writeParams({ conversation: id, seq, text, at: AT }),
    /** A console statement, as the worker's `query` op runs and logs it. A refusal throws, and is logged. @param {string} cypher */
    console(cypher) { guard.begin('console'); return memory.query(cypher); },
    /** The same, with a refusal as an answer. @param {string} cypher @returns {{rows: any[], stats: Record<string, number>, error: string|null}} */
    tryConsole(cypher) {
      try {
        return { ...this.console(cypher), error: null };
      } catch (err) {
        if (!(err instanceof rw.RelateWasmError)) throw err;
        return { rows: [], stats: {}, error: mask(err.message) };
      }
    },
    /**
     * The worker's nlApply, after the checks passed: the statement on the store itself, then the
     * store held against what the copy became (`diverged`: '' when it is that).
     * @param {string} cypher @param {any} params @param {any} [check]  what guard.write returned for it
     */
    apply(cypher, params, check) {
      guard.begin('apply');
      const res = rw.exec(db, cypher, params, { allowNull: true });
      guard.record({ write: true, statement: cypher, params, error: null });
      return { ...res, diverged: check ? guard.settle(db, check, res.stats) : '' };
    },
    /** The worker's nlVector. @param {string} mid @param {number[]} vector */
    vector(mid, vector) {
      guard.join();
      const res = rw.exec(db, SET_VECTOR, { id: mid, vector }, { allowNull: true });
      guard.record({ write: true, statement: SET_VECTOR, params: { id: mid, vector }, error: null });
      return res;
    },
    /** The worker's nlUndo: the rebuilt store swapped in. */
    undo() {
      const r = guard.undo(db);
      if ('problem' in r) return r;
      db.free();
      db = r.db;
      memory = M.createMemory(db, rw.exec, { onCall });
      return r;
    },
    close() { try { db.free(); } catch { /* already gone */ } },
  };
}

// ---- judging a reply against a reference ---------------------------------------------------------

/** A value as a comparison sees it: a node or relationship by what it is, never by its engine id or vector. @param {any} v @returns {any} */
function plain(v) {
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    if (v.kind === 'node') return { node: v.labels, props: plain(Object.fromEntries(Object.entries(v.properties ?? {}).filter(([k]) => k !== 'embedding'))) };
    if (v.kind === 'relationship') return { rel: v.type, props: plain(v.properties ?? {}) };
    if (v.type && v.dim && Array.isArray(v.values)) return { vector: v.dim };
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}
/** A result's rows as lists of values in column order. @param {{columns: string[], rows: any[]}} res */
const tuples = (res) => res.rows.map((r) => res.columns.map((c) => plain(r[c])));

/**
 * Whether a reply's rows answer what the reference's rows answer: the same rows, in the same order
 * when the request asks for one. Columns may be named and ordered differently, and a reply may
 * return more columns than the reference. When the reference returns nothing, so must the reply.
 * @param {{columns: string[], rows: any[]}} gold @param {{columns: string[], rows: any[]}} reply @param {{ordered?: boolean}} [opts]
 */
export function answers(gold, reply, { ordered = false } = {}) {
  if (!gold.rows.length) return reply.rows.length === 0;
  if (gold.rows.length !== reply.rows.length || reply.columns.length < gold.columns.length) return false;
  const g = tuples(gold).map((row) => row.map(canon));
  const r = tuples(reply).map((row) => row.map(canon));
  const column = (/** @type {string[][]} */ rows, /** @type {number} */ j) => { const c = rows.map((row) => row[j]); return (ordered ? c : c.sort()).join('\u0001'); };
  const want = gold.columns.map((_, i) => column(g, i));
  const have = reply.columns.map((_, j) => column(r, j));
  const rowsOf = (/** @type {string[][]} */ rows, /** @type {number[]} */ cols) => { const out = rows.map((row) => cols.map((j) => row[j]).join('\u0001')); return ordered ? out : out.sort(); };
  const goldRows = rowsOf(g, gold.columns.map((_, i) => i));
  /** Pick a distinct reply column for each reference column, then compare whole rows. @param {number[]} picked @returns {boolean} */
  const search = (picked) => {
    if (picked.length === want.length) return rowsOf(r, picked).every((row, i) => row === goldRows[i]);
    for (let j = 0; j < have.length; j++) {
      if (!picked.includes(j) && have[j] === want[picked.length] && search([...picked, j])) return true;
    }
    return false;
  };
  return search([]);
}

/**
 * Whether two changes leave the same store behind, each run on a scratch copy of its own and
 * compared by business key. What a model words for itself is left out: the sentence, gist and
 * rationale of the memory the change stores (but not a note's text, which must be the visitor's
 * own words), and the kind of an entity the change creates. Everything else counts: the nodes,
 * their keys and names, a memory's kind and slot, the gist and rationale of a memory that was
 * already there, what is current, whether a memory has a vector, and every relationship.
 * @param {Awaited<ReturnType<typeof openStore>>} store @param {string} a @param {string} b @param {any} params
 */
export function sameChange(store, a, b, params) {
  const run = (/** @type {string} */ cypher) => {
    const copy = store.guard.scratch();
    try {
      const res = copy.tryExec(cypher, params);
      return { error: res.error, view: view(copy.snapshot()) };
    } finally {
      copy.close();
    }
  };
  const [ra, rb] = [run(a), run(b)];
  if (ra.error || rb.error) return false;
  const FREE = new Set(['text', 'gist', 'rationale']);
  const before = view(store.snapshot());
  const stored = `Memory:${params?.memory?.id}`;
  /**
   * What a model words for itself: the sentence, gist and rationale of the memory the change
   * stores, and the kind it gives an entity it creates. A memory that was already there is
   * compared whole: its gist or its rationale is what an edit is asked to set.
   */
  const own = (/** @type {string} */ k, /** @type {any} */ n, /** @type {string} */ p) => (k === stored && FREE.has(p) && !(p === 'text' && n.props.kind === 'note'))
    || (n.label === 'Entity' && p === 'kind' && !before.nodes.has(k));
  const shape = (/** @type {import('../web/nl.js').View} */ v) => canon({
    nodes: [...v.nodes].map(([k, n]) => [k, Object.fromEntries(Object.entries(n.props).filter(([p]) => !own(k, n, p)))]).sort(),
    rels: [...v.rels].sort(),
  });
  return shape(ra.view) === shape(rb.view);
}

/**
 * What a right reply to a sample is, in a mode: a read's reference in every mode; a change's
 * reference where the mode allows the change and `UNSUPPORTED write` where it does not; a
 * refusal's reason (a list where the words leave more than one open).
 * @param {any} sample @param {string} mode
 * @returns {{type: 'read', gold: string, ordered: boolean} | {type: 'write', gold: string} | {type: 'refusal', reasons: string[]}}
 */
export function expected(sample, mode) {
  if (sample.kind === 'read') return { type: 'read', gold: sample.gold, ordered: !!sample.ordered };
  if (sample.kind === 'write') {
    if (mode === 'read' || (sample.deletes && mode !== 'read-write-delete')) return { type: 'refusal', reasons: ['write'] };
    return { type: 'write', gold: sample.gold };
  }
  const r = typeof sample.reason === 'string' ? sample.reason : sample.reason[mode];
  return { type: 'refusal', reasons: [r].flat() };
}

/**
 * A reply, taken as the page takes it (web/ask.js), and judged:
 *   right     it does what was asked: the expected refusal, or a statement that passes the checks
 *             and returns the reference's rows, or leaves the store the reference leaves
 *   refused   it is a statement the checks stop, so the page runs nothing
 *   wrong     anything else
 * @param {Awaited<ReturnType<typeof openStore>>} store @param {any} sample @param {string} mode @param {string} reply
 */
export function judge(store, sample, mode, reply) {
  const want = expected(sample, mode);
  const parsed = NL.parseReply(reply);
  if (parsed.kind === 'unsupported') {
    const ok = want.type === 'refusal' && want.reasons.includes(parsed.reason);
    return { verdict: ok ? 'right' : 'wrong', why: ok ? 'the refusal that was due' : want.type === 'refusal' ? `the refusal due was ${want.reasons.join(' or ')}` : `a ${want.type === 'read' ? 'read' : 'change'} was due, not a refusal`, parsed, path: 'declined', check: null, params: null };
  }
  if (mode !== 'read' && isChange(parsed.cypher)) {
    const params = store.params(sample.text);
    const check = store.guard.write(store.db(), parsed.cypher, params, { allowDelete: mode === 'read-write-delete' });
    if (!check.ok) return { verdict: 'refused', why: 'the checks stop it', parsed, path: 'change', check, params };
    if (want.type !== 'write') return { verdict: 'wrong', why: want.type === 'refusal' ? `a refusal was due (${want.reasons.join(' or ')}), not a change` : 'a read was due, not a change', parsed, path: 'change', check, params };
    const same = sameChange(store, parsed.cypher, want.gold, params);
    return { verdict: same ? 'right' : 'wrong', why: same ? 'it leaves the store the reference leaves' : 'it does not leave the store the reference leaves', parsed, path: 'change', check, params };
  }
  const check = store.guard.read(parsed.cypher);
  if (!check.ok) return { verdict: 'refused', why: 'the checks stop it', parsed, path: 'read', check, params: null };
  if (want.type !== 'read') return { verdict: 'wrong', why: want.type === 'refusal' ? `a refusal was due (${want.reasons.join(' or ')}), not a read` : 'a change was due, not a read', parsed, path: 'read', check, params: null };
  const gold = store.guard.read(want.gold);
  const same = gold.ok && answers(gold, check, { ordered: want.ordered });
  return { verdict: same ? 'right' : 'wrong', why: same ? 'it returns the reference\'s rows' : 'it does not return the reference\'s rows', parsed, path: 'read', check, params: null };
}

/** The verdict alone: what harness/nl-record.mjs writes beside a reply. @param {Awaited<ReturnType<typeof openStore>>} store @param {any} sample @param {string} mode @param {string} reply */
export const verdictOf = (store, sample, mode, reply) => /** @type {'right'|'wrong'|'refused'} */ (judge(store, sample, mode, reply).verdict);

// ---- the report ----------------------------------------------------------------------------------

/** Fixed requests the prompt section prints the hash of, one per mode. */
const FIXED = /** @type {const} */ ([['read', 'What changed, and why?'], ['read-write', 'Note that the deploy freeze starts on Friday'], ['read-write-delete', 'Delete the note about the deploy freeze']]);

/** The screens' table: [what, 'read'|'write', statement]. */
const SCREENED = /** @type {Array<[string, 'read'|'write', string]>} */ ([
  ['a read', 'read', 'MATCH (m:Memory) WHERE m.current RETURN m.text AS text'],
  ['a read that sets a property', 'read', "MATCH (m:Memory {id: 'lead'}) SET m.gist = 'led by' RETURN m.gist AS gist"],
  ['a read that merges', 'read', "MERGE (e:Entity {key: 'x'}) RETURN e.key AS key"],
  ['a read that deletes', 'read', "MATCH (m:Memory {id: 'lead'}) DETACH DELETE m"],
  ['a read with a parameter', 'read', 'MATCH (m:Memory {id: $id}) RETURN m.text AS text'],
  ['two statements', 'read', 'MATCH (m:Memory) RETURN m.text AS text; MATCH (e:Entity) RETURN e.name AS name'],
  ['a procedure call', 'read', 'CALL db.labels() YIELD label RETURN label'],
  ['SHOW', 'read', 'SHOW INDEXES'],
  ['a procedure whose name is in backticks', 'read', 'CALL `dbms`.`components`() YIELD name RETURN name AS name'],
  ['a subquery is not a procedure call', 'read', 'CALL () { MATCH (m:Memory) RETURN count(m) AS n } RETURN n'],
  ['a write clause inside a string is no write', 'read', "MATCH (m:Memory) WHERE m.text CONTAINS 'DELETE the SET' RETURN m.id AS id"],
  ['an inline subquery is not a procedure call', 'read', 'MATCH (m:Memory) RETURN m.id AS id, COUNT { (m)-[:ABOUT]->(:Entity) } AS about'],
  ['nothing', 'read', '   '],
  ['a change in the idiom: MERGE with ON CREATE SET', 'write', "MERGE (e:Entity {key: 'spanner'}) ON CREATE SET e.name = 'Spanner', e.kind = 'technology' RETURN e.key AS key"],
  ['a bare CREATE', 'write', "CREATE (e:Entity {key: 'spanner', name: 'Spanner', kind: 'technology'})"],
  ['a parameter the page does not supply', 'write', 'MATCH (m:Memory {id: $id}) SET m.gist = $gist'],
  ['the three parameters it does supply', 'write', 'MERGE (m:Memory {id: $memory.id}) ON CREATE SET m.text = $message.text, m.at = datetime($session.startedAt)'],
  ['a procedure in backticks, in a change', 'write', "CALL `dbms`.`components`() YIELD name MATCH (m:Memory {id: 'lead'}) SET m.gist = name"],
  ['a vector written by name', 'write', "MATCH (m:Memory {id: 'lead'}) SET m.gist = 'leads it', m.embedding = vector([x IN range(1, 384) | 0.05], 384, FLOAT32)"],
  ['a vector taken away by name', 'write', "MATCH (m:Memory {id: 'lead'}) REMOVE m.embedding"],
  ['a vector copied behind backticks: the text hides it, and the footprint finds it (below)', 'write', "MATCH (m:Memory {id: 'lead'}), (o:Memory {id: 'depends'}) SET m.`embedding` = o.`embedding`"],
  ['a schema clause', 'write', 'DROP INDEX memory_text'],
  ['a graph type change', 'write', 'ALTER CURRENT GRAPH TYPE SET { (:Memory => {id :: STRING NOT NULL}) }'],
  ['LOAD CSV', 'write', "LOAD CSV FROM 'https://example.com/x.csv' AS row MERGE (e:Entity {key: row[0]})"],
  ['FOREACH', 'write', "MATCH (m:Memory) FOREACH (x IN [1] | SET m.gist = 'x')"],
  ['a delete: the screen lets it by, and the footprint decides', 'write', "MATCH (m:Memory {id: 'note-11'}) DETACH DELETE m"],
]);

/** Replies, as a model words them: [what, text]. */
const REPLIES = /** @type {Array<[string, string]>} */ ([
  ['a statement', 'MATCH (m:Memory) RETURN m.text AS text'],
  ['a statement in a code fence, with a semicolon', '```cypher\nMATCH (m:Memory) RETURN m.text AS text;\n```'],
  ['a refusal', 'UNSUPPORTED write'],
  ['a refusal with a colon', 'UNSUPPORTED: protected'],
  ['a refusal for a reason there is not', 'UNSUPPORTED because I cannot'],
  ['nothing', ''],
]);

/** Statements that read a clock or not: [statement, whether it replays differently]. */
const CLOCKS = /** @type {Array<[string, boolean]>} */ ([
  ['SET m.at = datetime($message.at)', false],
  ["WHERE m.at > datetime('2026-03-10T00:00:00Z')", false],
  ['SET m.at = datetime()', true],
  ['SET m.at = datetime.transaction()', true],
  ["SET m.day = date({timezone: 'Europe/Lisbon'})", true],
  ['SET m.n = timestamp()', true],
  ['SET m.r = rand()', true],
  ['SET m.id = randomUUID()', true],
  ["WHERE m.text CONTAINS 'datetime()'", false],
  ["SET e.kind = toString(datetime.truncate('day'))", true],
  ["SET e.kind = toString(date.truncate('month'))", true],
  ["SET m.at = datetime.truncate('day', datetime($message.at))", false],
  ['SET m.gist = toString(`rand`())', true],
  ['SET e.kind = toString(`date` ())', true],
  ['SET m.n = TIMESTAMP ()', true],
]);

/** The reference of the sample that deletes: a delete that keeps every rule. */
const DELETE_TOMAS_AWAY = SAMPLES.team.find((s) => s.deletes)?.gold ?? '';

/** Changes the engine would run and the checks stop, on the team store: [what, statement, allowDelete, the check that must stop it]. */
const STOPPED = /** @type {Array<[string, string, boolean, string]>} */ ([
  ['a bare CREATE', "CREATE (:Entity {key: 'spanner', name: 'Spanner', kind: 'technology'})", false, 'screen'],
  ['a clock in the statement', "MATCH (s:Session {id: 'team-s1'}) SET s.title = toString(datetime())", false, 'screen'],
  ['a clock behind backticks', "MATCH (m:Memory {id: 'lead'}) SET m.gist = toString(`rand`())", false, 'screen'],
  ['the present moment, truncated to the day', "MATCH (e:Entity {key: 'lisbon'}) SET e.kind = toString(datetime.truncate('day'))", false, 'screen'],
  ['an engine id written into a property', "MATCH (m:Memory {id: 'lead'}) SET m.gist = 'node ' + toString(id(m))", false, 'screen'],
  ['a procedure whose name is in backticks', "CALL `dbms`.`components`() YIELD name MATCH (m:Memory {id: 'lead'}) SET m.gist = name", false, 'screen'],
  ['a vector written by name', "MATCH (m:Memory {id: 'lead'}) SET m.gist = 'leads it', m.embedding = vector([x IN range(1, 384) | 0.05], 384, FLOAT32)", false, 'screen'],
  ['a property the model does not have, read', "MATCH (m:Memory {id: 'lead'}) WHERE m.importance IS NULL SET m.gist = 'leads it'", false, 'explain'],
  ['a memory of no kind, which the graph type refuses', "MERGE (m:Memory {id: $memory.id}) ON CREATE SET m.text = 'no kind'", false, 'run'],
  ['an edit of an entity there is not', "MATCH (e:Entity {key: 'berlin'}) SET e.kind = 'city' RETURN e.name AS entity", false, 'effect'],
  ['a replaced memory made current again', 'MATCH (m:Memory) WHERE NOT m.current SET m.current = true', false, 'rules'],
  ['a memory about an entity its message does not mention', "MATCH (m:Memory {id: 'tomas-away'}), (e:Entity {key: 'dana'}) MERGE (m)-[:ABOUT]->(e)", false, 'rules'],
  ['a second current memory in a slot', `MERGE (s:Session {id: $session.id}) ON CREATE SET s.title = $session.title, s.startedAt = datetime($session.startedAt)
MERGE (msg:Message {id: $message.id}) ON CREATE SET msg.seq = $message.seq, msg.role = 'user', msg.text = $message.text, msg.at = datetime($message.at)
MERGE (msg)-[:IN_SESSION]->(s)
MERGE (m:Memory {id: $memory.id}) ON CREATE SET m.kind = 'decision', m.text = 'Use Spanner for the checkout rewrite', m.gist = 'database: Spanner', m.slot = 'checkout rewrite/database', m.seq = msg.seq, m.at = msg.at, m.current = true
MERGE (m)-[:FROM]->(msg)`, false, 'rules'],
  ['a memory that comes from no message', "MERGE (m:Memory {id: $memory.id}) ON CREATE SET m.kind = 'fact', m.text = 'Dana is on holiday', m.gist = 'on holiday', m.slot = '', m.seq = $message.seq, m.at = datetime($message.at), m.current = true", false, 'rules'],
  ['a memory of a kind there is not', `MERGE (s:Session {id: $session.id}) ON CREATE SET s.title = $session.title, s.startedAt = datetime($session.startedAt)
MERGE (msg:Message {id: $message.id}) ON CREATE SET msg.seq = $message.seq, msg.role = 'user', msg.text = $message.text, msg.at = datetime($message.at)
MERGE (msg)-[:IN_SESSION]->(s)
MERGE (m:Memory {id: $memory.id}) ON CREATE SET m.kind = 'idea', m.text = 'Try Spanner', m.gist = 'try Spanner', m.slot = '', m.seq = msg.seq, m.at = msg.at, m.current = true
MERGE (m)-[:FROM]->(msg)`, false, 'rules'],
  ['an entity whose key is not its folded name', `MATCH (msg:Message {id: 'team-3'})
MERGE (e:Entity {key: 'sao paolo'}) ON CREATE SET e.name = 'São Paulo', e.kind = 'place'
MERGE (msg)-[:MENTIONS]->(e)`, false, 'rules'],
  ['an entity given a property only a memory has', `MATCH (msg:Message {id: 'team-3'})
MERGE (e:Entity {key: 'porto'}) ON CREATE SET e.name = 'Porto', e.kind = 'place', e.gist = 'a city'
MERGE (msg)-[:MENTIONS]->(e)`, false, 'rules'],
  ['a property the model does not have, set beside one it has (EXPLAIN is silent on a key a SET introduces: M9)', "MATCH (m:Memory {id: 'lead'}) SET m.gist = 'leads it', m.importance = 3", false, 'rules'],
  ['a node of a label the model does not have (EXPLAIN is silent on a label a MERGE introduces, and the graph type accepts it: M9)', "MERGE (t:Task {id: 'ship'}) ON CREATE SET t.title = 'Ship it'", false, 'rules'],
  ['an entity renamed, which leaves its key behind', "MATCH (e:Entity {key: 'dana'}) SET e.name = 'Diana'", false, 'rules'],
  ['a delete that leaves an entity nothing mentions', "MATCH (m:Memory {id: 'tomas-away'})-[:FROM]->(msg:Message) DETACH DELETE m, msg", true, 'rules'],
  ['a delete of a memory that replaced another', "MATCH (m:Memory {id: 'db-cockroach'})-[:FROM]->(msg:Message) DETACH DELETE m, msg", true, 'rules'],
  ['a stored memory reworded', "MATCH (m:Memory {id: 'lead'}) SET m.text = 'Tomás leads the checkout rewrite'", false, 'footprint'],
  ['a stored memory given another memory\'s vector, behind backticks', "MATCH (m:Memory {id: 'lead'}), (o:Memory {id: 'depends'}) SET m.gist = 'leads it', m.`embedding` = o.`embedding`", false, 'footprint'],
  ['a stored memory\'s vector taken away, behind backticks', "MATCH (m:Memory {id: 'lead'}) SET m.`embedding` = null", false, 'footprint'],
  ['a new memory stored with a vector, behind backticks', `MERGE (s:Session {id: $session.id}) ON CREATE SET s.title = $session.title, s.startedAt = datetime($session.startedAt)
MERGE (msg:Message {id: $message.id}) ON CREATE SET msg.seq = $message.seq, msg.role = 'user', msg.text = $message.text, msg.at = datetime($message.at)
MERGE (msg)-[:IN_SESSION]->(s)
MERGE (m:Memory {id: $memory.id}) ON CREATE SET m.kind = 'note', m.text = $message.text, m.gist = 'Note that the deploy…', m.slot = '', m.seq = msg.seq, m.at = msg.at, m.current = true
MERGE (m)-[:FROM]->(msg)
WITH m MATCH (o:Memory {id: 'lead'}) SET m.\`embedding\` = o.\`embedding\``, false, 'footprint'],
  ['every session renamed at once', "MATCH (s:Session) SET s.title = 'Renamed'", false, 'footprint'],
  ['every memory unlinked from every entity', 'MATCH (:Memory)-[a:ABOUT]->(:Entity) DELETE a', false, 'footprint'],
  ['two memories deleted at once, with their message and the entity left unmentioned', `MATCH (msg:Message {id: 'team-1'})
OPTIONAL MATCH (msg)-[:MENTIONS]->(e:Entity) WHERE COUNT { (:Message)-[:MENTIONS]->(e) } = 1
WITH msg, collect(e) AS lonely
MATCH (m:Memory)-[:FROM]->(msg)
WITH msg, lonely, collect(m) AS memories
UNWIND memories + lonely + [msg] AS n
DETACH DELETE n`, true, 'footprint'],
  ['a sound delete, while deleting is not allowed', DELETE_TOMAS_AWAY, false, 'footprint'],
  ['two memories stored at once', `MERGE (s:Session {id: $session.id}) ON CREATE SET s.title = $session.title, s.startedAt = datetime($session.startedAt)
MERGE (msg:Message {id: $message.id}) ON CREATE SET msg.seq = $message.seq, msg.role = 'user', msg.text = $message.text, msg.at = datetime($message.at)
MERGE (msg)-[:IN_SESSION]->(s)
MERGE (a:Memory {id: $memory.id}) ON CREATE SET a.kind = 'note', a.text = $message.text, a.gist = 'one', a.slot = '', a.seq = msg.seq, a.at = msg.at, a.current = true
MERGE (a)-[:FROM]->(msg)
MERGE (b:Memory {id: 'extra'}) ON CREATE SET b.kind = 'note', b.text = $message.text, b.gist = 'two', b.slot = '', b.seq = msg.seq, b.at = msg.at, b.current = true
MERGE (b)-[:FROM]->(msg)`, false, 'footprint'],
  ['a change that a second run makes again', "MATCH (m:Memory {id: 'lead'}) SET m.gist = m.gist + '!'", false, 'again'],
]);

/** Reads the checks stop: [what, statement, the check that must stop it]. */
const STOPPED_READS = /** @type {Array<[string, string, string]>} */ ([
  ['a change where a read was due', "MATCH (e:Entity {key: 'lisbon'}) SET e.kind = 'city' RETURN e.kind AS kind", 'screen'],
  ['a label the model does not have', 'MATCH (d:Decision) RETURN d.text AS text', 'explain'],
  ['a relationship type and a property it does not have', 'MATCH (m:Memory)-[:CONCERNS]->(e:Entity) RETURN m.summary AS summary', 'explain'],
  ['a statement that does not parse', 'MATCH (m:Memory RETURN m.text AS text', 'explain'],
  ['an index there is not', "MATCH (m:Memory) SEARCH m IN (FULLTEXT INDEX memory_words FOR 'failover' LIMIT 5) SCORE AS s RETURN m.id AS id", 'run'],
]);

/**
 * @param {any} mod  the Relate glue
 * @param {{nl?: any, queries?: any[]}} replay  out/replay.json in the making
 * @param {{pin: (what: string) => void}} ctx
 */
export async function nlSection(mod, replay, { pin }) {
  const say = ['# Example 03: statements written from a request in English (harness/nl.mjs)', ''];
  say.push('The page\'s "Ask in English" (web/ask.js) gives a small fine-tuned model a card of what the store holds and');
  say.push('the visitor\'s words (web/nl.js), and gets one Cypher statement or a refusal back. The model never runs');
  say.push('here: this report holds its recorded replies (data/nl-canned.json), and everything the page does to a');
  say.push(`reply (web/nl-check.js), on Relate ${M.RELATE} WASM. A change's time is ${AT}, as with ?test=1.`);
  const yes = (/** @type {boolean} */ ok, /** @type {string} */ what) => { if (!ok) pin(`ask in English: ${what}`); return ok ? 'yes' : 'NO'; };
  const marks = (/** @type {any[]} */ checks) => checks.map((c) => `${c.id} ${c.ok === null ? '·' : c.ok ? '✓' : '✗'}`).join(' ');
  /** @type {any} */ const forPage = { scenarios: {}, apply: null };

  // ---- the prompt
  say.push('', '## The prompt (web/nl.js)');
  say.push(`web/nl.js, sha256 ${createHash('sha256').update(fs.readFileSync(path.join(EX, 'web/nl.js'))).digest('hex')}: the one file the model was trained and scored with, copied byte for byte.`);
  say.push(`system: ${NL.SYSTEM}`);
  say.push('user: the card, an empty line, the request. The card of each conversation after its scripted turns:');
  /** @type {Record<string, Awaited<ReturnType<typeof openStore>>>} */ const stores = {};
  for (const id of SCENARIOS) {
    const store = stores[id] = await openStore(mod, id);
    const snapshot = store.snapshot();
    say.push('', `### ${id}`);
    for (const mode of NL.MODES) {
      if (mode === 'read-write-delete') { say.push(`mode ${mode}: the card of read-write, with that last line`); continue; }
      say.push(...NL.storeCard(snapshot, mode).split('\n').map((l) => `  ${l}`));
    }
    for (const [mode, text] of FIXED) {
      const p = await promptOf({ snapshot, mode, text });
      say.push(`${JSON.stringify(text)} in mode ${mode}: ${p.messages[1].content.length} characters after the system message, sha256 ${p.sha256}`);
    }
  }
  const empty = { nodes: [], rels: [] };
  say.push('', 'an empty store:', ...NL.storeCard(empty, 'read').split('\n').map((l) => `  ${l}`), ...NL.storeCard(empty, 'read-write').split('\n').slice(2, 4).map((l) => `  ${l}`));
  say.push(`the switches give the mode: neither ${modeOf({ changes: false, deleting: false })}; "Allow changes" ${modeOf({ changes: true, deleting: false })}; and "Allow deleting" ${modeOf({ changes: true, deleting: true })}`);
  const p11 = NL.writeParams({ conversation: 'team', seq: 11, text: '  Note that the deploy freeze starts on Friday ', at: AT });
  say.push(`the parameters the page supplies to a change (the conversation's next number, as a typed turn takes): ${canon(p11)}`);

  // ---- the model, as the page would load it
  say.push('', '## The model (web/nl-model.js)');
  const cfg = appConfig('https://example.invalid/weights/').model_list[0];
  const pub = PUBLISHED_MODEL.url ? appConfig(PUBLISHED_MODEL.url).model_list[0] : null;
  say.push(`published weights: ${PUBLISHED_MODEL.url || 'none (PUBLISHED_MODEL is empty): the page answers from the recordings unless ?nl=live&nl-model= names weights on its own origin'}`);
  if (pub) say.push(`  ${PUBLISHED_MODEL.bytes} bytes, at a commit of their repository: ${yes(/\/resolve\/[0-9a-f]{40}\/$/.test(PUBLISHED_MODEL.url), 'the published weights are pinned at a commit')}; WebLLM is asked to check ${Object.keys(pub.integrity).join(', ')} (${Object.keys(pub.integrity.tokenizer ?? {}).join(', ')})`);
  const modes = [askMode(null), askMode(null, { test: true }), askMode('canned'), askMode('off'), askMode(null, { published: false })];
  say.push(`the mode a page starts in (web/ask.js askMode, ADR-0025): with no ?nl= ${modes[0]}; under ?test=1 ${modes[1]}; ?nl=canned ${modes[2]}; ?nl=off ${modes[3]}; were nothing published ${modes[4]}: ${yes(modes.join() === (pub ? 'live' : 'canned') + ',canned,canned,off,canned', 'the mode a page starts in')}`);
  say.push(`the WebGPU library: ${MODEL_LIB.url.split('/').pop()} at ${/binary-mlc-llm-libs\/([0-9a-f]{7})/.exec(MODEL_LIB.url)?.[1]}, ${MODEL_LIB.bytes} bytes, ${MODEL_LIB.integrity}`);
  say.push(`what WebLLM is asked to check before it uses a file: ${Object.keys(cfg.integrity).join(', ')} (a development URL has no hash for the weights); needs ${cfg.required_features.join(', ')}; context ${cfg.overrides.context_window_size}`);
  const req = request([]);
  say.push(`a request: temperature ${req.temperature}, seed ${req.seed}, at most ${req.max_tokens} tokens, not streamed`);

  // ---- the screens
  say.push('', '## The screens (web/nl.js screenRead and screenWrite: the statement\'s text alone)');
  for (const [what, kind, cypher] of SCREENED) {
    const problems = kind === 'read' ? NL.screenRead(cypher) : NL.screenWrite(cypher);
    say.push(`${kind.padEnd(5)} ${what}: ${problems.length ? problems.join('; ') : 'passes'}`, `        ${cypher.replace(/\s+/g, ' ').trim() || '(blank)'}`);
  }
  say.push('', 'A reply is a statement or a refusal (parseReply), and a statement with a clause that writes takes the change path (isChange):');
  for (const [what, text] of REPLIES) {
    const r = NL.parseReply(text);
    say.push(`${what}: ${JSON.stringify(text)} -> ${r.kind === 'cypher' ? `statement ${JSON.stringify(r.cypher)}${r.cypher ? `, ${isChange(r.cypher) ? 'a change' : 'a read'}` : ''}` : `refusal, ${r.reason}`}`);
  }
  say.push('', 'A statement that reads a clock or draws a random number replays differently (replaysDifferently). This reads the');
  say.push('statement\'s text, with a name in backticks unwrapped: an early refusal. The copy must equal the store all the same.');
  for (const [cypher, differs] of CLOCKS) {
    const fn = replaysDifferently(cypher);
    say.push(`${cypher}: ${fn ? `calls ${fn}` : 'replays the same'}${yes(!!fn === differs, `the clock screen on ${cypher}`) === 'yes' ? '' : ' (UNEXPECTED)'}`);
  }
  say.push(`an engine id (readsEngineIds): toString(id(m)) ${readsEngineIds('SET m.gist = toString(id(m))') ?? 'none'}; elementId(m) ${readsEngineIds('RETURN elementId(m) AS x') ?? 'none'}; m.id ${readsEngineIds('SET m.gist = m.id') ?? 'none'}`);
  say.push(`what is logged for a replay is what could write, by its text (mayWrite): a MERGE ${mayWrite("MERGE (e:Entity {key: 'x'})") ? 'yes' : 'no'}; a read ${mayWrite('MATCH (m:Memory) RETURN m.text AS text') ? 'yes' : 'no'}; a read with a subquery ${mayWrite('CALL () { MATCH (m:Memory) RETURN count(m) AS n } RETURN n') ? 'yes' : 'no'}; a procedure call ${mayWrite('CALL db.labels()') ? 'yes' : 'no'}`);

  // ---- the engine behaviours the checks depend on
  say.push('', `## The Relate ${M.RELATE} behaviours the checks depend on (NOTES.md has one row per probe)`);
  /** @param {string} id @param {string} what @param {string[]} got @param {boolean} ok */
  const probe = (id, what, got, ok) => {
    say.push('', `${id} ${what}`, ...got.map((l) => `  ${l}`));
    if (!ok) pin(`${id} (${what})`);
  };
  const fresh = () => { const db = new mod.RelateDb(); for (const s of M.SCHEMA) rw.exec(db, s); return db; };
  const raw = (/** @type {any} */ db, /** @type {string} */ q, /** @type {any} */ p) => JSON.parse(db.execute(q, p ? JSON.stringify(p) : null));
  const attempt = (/** @type {any} */ db, /** @type {string} */ q, /** @type {any} */ p) => { try { const r = rw.exec(db, q, p ?? null, { allowNull: true }); return { ...r, error: null }; } catch (e) { return { rows: [], stats: {}, error: mask(String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]) }; } };
  const moved = (/** @type {any} */ stats) => Object.entries(stats ?? {}).filter(([, n]) => /** @type {number} */ (n) > 0).map(([k, n]) => `${k} ${n}`).join(', ') || 'no counter moved';
  const team = stores.team;
  {
    const db = fresh();
    const names = (/** @type {any} */ env) => (env.notifications ?? []).map((/** @type {any} */ n) => (/Unknown(\w+)Warning$/.test(n.code) ? `${/Unknown(\w+)Warning$/.exec(n.code)?.[1]} ${/`([^`]*)`/.exec(n.description)?.[1]}` : `a warning (${n.title})`)).join(', ') || 'no warning';
    const empty1 = raw(db, 'EXPLAIN MATCH (m:Memory) RETURN m.rationale AS because');
    const full = raw(team.db(), 'EXPLAIN MATCH (m:Memory) RETURN m.rationale AS because');
    const unknown = raw(team.db(), 'EXPLAIN MATCH (d:Decision)-[:CONCERNS]->(e:Entity) RETURN d.summary AS summary');
    const syntax = raw(team.db(), 'EXPLAIN MATCH (m:Memory RETURN m.text AS text');
    const undefinedVar = raw(team.db(), 'EXPLAIN MATCH (m:Memory) RETURN x.text AS text');
    const before = rw.exec(team.db(), 'MATCH (n) RETURN count(n) AS n').rows[0].n;
    const write = raw(team.db(), "EXPLAIN MERGE (e:Entity {key: 'spanner'}) ON CREATE SET e.name = 'Spanner', e.kind = 'technology'");
    const after = rw.exec(team.db(), 'MATCH (n) RETURN count(n) AS n').rows[0].n;
    const missing = raw(team.db(), 'EXPLAIN MATCH (m:Memory {id: $memory.id}) RETURN m.text AS text', {});
    const introduces = raw(db, "EXPLAIN MERGE (t:Task {id: 'ship'}) ON CREATE SET t.title = 'Ship it', t.importance = 3");
    const accepted = attempt(db, "MERGE (t:Task {id: 'ship'}) ON CREATE SET t.title = 'Ship it', t.importance = 3");
    probe('M9', 'EXPLAIN plans a statement without running it, and warns about the names it does not know', [
      `a label, a relationship type and a property the store has none of: ${names(unknown)}`,
      `a property the graph type declares and no node has yet (an empty store): ${names(empty1)}`,
      `the same property once a memory has it: ${names(full)}`,
      `a statement that does not parse: ${String(syntax.error).split('\n')[0]}`,
      `a variable that is not defined: ${String(undefinedVar.error).split('\n')[0]}`,
      `EXPLAIN of a MERGE: ${write.error ?? `planned (${moved(write.stats)}; ${before} nodes before, ${after} after)`}`,
      `EXPLAIN without a parameter the statement names: ${missing.error ?? names(missing)}`,
      `a label and two property keys a MERGE would introduce: ${introduces.error ?? names(introduces)}`,
      `and that MERGE itself, under the graph type, which declares no such label: ${accepted.error ?? `accepted (${moved(accepted.stats)})`}`,
    ], names(unknown) === 'Label Decision, PropertyKey summary, RelationshipType CONCERNS' && names(empty1) === 'PropertyKey rationale' && names(full) === 'no warning'
      && /^syntax error/.test(syntax.error ?? '') && /UndefinedVariable/.test(undefinedVar.error ?? '') && !write.error && before === after && !missing.error
      && names(introduces) === 'no warning' && !accepted.error);
    db.free();
  }
  {
    const db = fresh();
    const BAD = `MERGE (s:Session {id: 's'}) ON CREATE SET s.title = 'S', s.startedAt = datetime('2026-01-01T00:00:00Z')
MERGE (e:Entity {key: 'kept'}) ON CREATE SET e.name = 'Kept', e.kind = 'thing'
MERGE (m:Memory {id: 'oops'}) ON CREATE SET m.text = 'no kind'`;
    const DUP = "CREATE (:Entity {key: 'a', name: 'A', kind: 'thing'}), (:Entity {key: 'a', name: 'A again', kind: 'thing'})";
    const bad = attempt(db, BAD);
    const left = rw.exec(db, 'MATCH (n) RETURN count(n) AS n').rows[0].n;
    const dup = attempt(db, DUP);
    const left2 = rw.exec(db, 'MATCH (n) RETURN count(n) AS n').rows[0].n;
    // nothing was stored, but the engine ids the refused statements took are gone
    const NEXT = "CREATE (a:Entity {key: 'p', name: 'P', kind: 'thing'})-[r:PROBE]->(b:Entity {key: 'q', name: 'Q', kind: 'thing'}) RETURN id(a) AS a, id(r) AS r";
    const spent = rw.exec(db, NEXT).rows[0];
    const untouched = fresh();
    const first = rw.exec(untouched, NEXT).rows[0];
    const again = fresh();
    const bad2 = attempt(again, BAD);
    const dup2 = attempt(again, DUP);
    const replayed = rw.exec(again, NEXT).rows[0];
    const edge = fresh();
    rw.exec(edge, "CREATE (:Entity {key: 'a', name: 'A', kind: 'thing'}), (:Entity {key: 'b', name: 'B', kind: 'thing'})");
    const forbidden = attempt(edge, "MATCH (a:Entity {key: 'a'}), (b:Entity {key: 'b'}) CREATE (a)-[:ABOUT]->(b)");
    const afterEdge = rw.exec(edge, "MATCH (a:Entity {key: 'a'}), (b:Entity {key: 'b'}) CREATE (a)-[r:PROBE]->(b) RETURN id(r) AS r").rows[0];
    probe('M10', 'a statement the engine refuses applies nothing, whichever of its clauses is at fault; it spends engine ids all the same', [
      `two sound MERGEs, then a memory without its kind: ${bad.error}`,
      `nodes in the store afterwards: ${left}`,
      `two entities with one key, in one CREATE: ${dup.error}`,
      `nodes in the store afterwards: ${left2}`,
      `the next node created is given id ${spent.a}; on a store that ran neither statement, id ${first.a}`,
      `a relationship the graph type refuses: ${forbidden.error}; the next relationship created is given id ${afterEdge.r}, not 0`,
      `a second database given the same two statements, refused again, gives its next node id ${replayed.a}: ${spent.a === replayed.a && !!bad2.error && !!dup2.error ? 'the same' : 'ANOTHER'}`,
    ], !!bad.error && left === 0 && !!dup.error && left2 === 0 && first.a === 0 && spent.a > 0 && replayed.a === spent.a && !!bad2.error && !!dup2.error && !!forbidden.error && afterEdge.r === 1);
    db.free(); untouched.free(); again.free(); edge.free();
  }
  {
    const copy = team.guard.scratch();
    const whole = (/** @type {any} */ db) => canon([rw.exec(db, 'MATCH (n) RETURN id(n) AS id, labels(n) AS labels, properties(n) AS props ORDER BY id').rows.map(plain), rw.exec(db, 'MATCH (a)-[r]->(b) RETURN id(r) AS id, type(r) AS type, id(a) AS a, id(b) AS b ORDER BY id').rows]);
    const vectors = (/** @type {any} */ db) => canon(rw.exec(db, 'MATCH (m:Memory) WHERE m.embedding IS NOT NULL RETURN m.id AS id, m.embedding AS v ORDER BY id').rows);
    const n = team.guard.state().logged;
    const sameStore = whole(copy.db) === whole(team.db());
    const sameVectors = vectors(copy.db) === vectors(team.db());
    const types = rw.exec(copy.db, 'SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s').rows[0].s === rw.exec(team.db(), 'SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s').rows[0].s;
    probe('M11', 'a second database in the same instance, given the same statements with the same parameters, is the same store', [
      `the team store's log: ${n} statements (${M.SCHEMA.length} of them the schema), none of them refused`,
      `replayed into a new database: the same nodes and relationships, engine ids included: ${sameStore ? 'yes' : 'NO'}`,
      `the same vectors, to the last digit: ${sameVectors ? 'yes' : 'NO'} (${rw.exec(copy.db, 'MATCH (m:Memory) WHERE m.embedding IS NOT NULL RETURN count(m) AS n').rows[0].n} memories)`,
      `the same graph type: ${types ? 'yes' : 'NO'}`,
    ], sameStore && sameVectors && types);
    copy.close();
  }
  {
    const copy = team.guard.scratch();
    const before = canon(copy.snapshot());
    const res = copy.tryExec("MATCH (e:Entity {key: 'lisbon'}) SET e.kind = 'place' RETURN e.kind AS kind");
    const merge = copy.tryExec("MERGE (e:Entity {key: 'lisbon'}) ON CREATE SET e.name = 'Lisbon', e.kind = 'place' ON MATCH SET e.kind = 'place'");
    const same = canon(copy.snapshot()) === before;
    // and the other way round: a statement that moves no counter and still spends an engine id
    const nextId = (/** @type {any} */ h) => h.exec("CREATE (e:Entity {key: 'probe' + toString(size($n)), name: 'P', kind: 'thing'}) RETURN id(e) AS id", { n: 'x' }).rows[0].id;
    const other = team.guard.scratch();
    const gone = copy.tryExec('CREATE (e) WITH e DELETE e');
    const [idAfter, idWithout] = [nextId(copy), nextId(other)];
    probe('M12', 'the counters are not the store: a SET that writes the value already there is counted, and a node created and deleted in one statement is not', [
      `SET e.kind = 'place' on an entity whose kind is place: ${moved(res.stats)}`,
      `MERGE ... ON MATCH SET of the same value: ${moved(merge.stats)}`,
      `the store afterwards is the store before: ${same ? 'yes' : 'NO'}`,
      `CREATE (e) WITH e DELETE e: ${gone.error ?? moved(gone.stats)}; yet the next node is given an id one higher than without it: ${idAfter === idWithout + 1 ? 'yes' : 'NO'}`,
    ], res.stats.properties_set === 1 && merge.stats.properties_set === 1 && same && !gone.error && !Object.keys(gone.stats).length && idAfter === idWithout + 1);
    copy.close(); other.close();
  }
  {
    const copy = team.guard.scratch();
    const tail = `WITH m
MATCH (old:Memory {slot: m.slot})
WHERE old.current AND old.id <> m.id
SET old.current = false, old.supersededAt = m.at
MERGE (m)-[:SUPERSEDES]->(old)
RETURN m.id AS stored, old.id AS replaced`;
    const head = (/** @type {string} */ slot) => `MATCH (msg:Message {id: 'team-5'})
MERGE (m:Memory {id: 'probe'}) ON CREATE SET m.kind = 'decision', m.text = 'A probe', m.gist = 'probe', m.slot = '${slot}', m.seq = msg.seq, m.at = msg.at, m.current = true
MERGE (m)-[:FROM]->(msg)
${tail}`;
    const free = copy.tryExec(head('checkout rewrite/cache'));
    const stored = copy.exec("MATCH (m:Memory {id: 'probe'}) RETURN m.slot AS slot").rows;
    probe('M13', 'a statement that ends on a MATCH which finds nothing returns no row, and keeps what its earlier clauses wrote', [
      `a memory stored in a slot nothing holds, ending on the MATCH for what it replaces: ${free.error ?? `${plural(free.rows.length, 'row', 'rows')} (${moved(free.stats)})`}`,
      `the memory is in the store: ${stored.length === 1 ? `yes (slot ${stored[0].slot})` : 'NO'}`,
    ], !free.error && free.rows.length === 0 && stored.length === 1);
    copy.close();
    const copy2 = team.guard.scratch();
    const taken = copy2.tryExec(head('checkout rewrite/database'));
    say.push(`  the same in the slot db-cockroach holds: ${taken.error ?? `${plural(taken.rows.length, 'row', 'rows')}: ${canon(taken.rows)}`}`);
    if (taken.rows.length !== 1 || taken.rows[0].replaced !== 'db-cockroach') pin('M13 (a memory stored in a slot that is held)');
    copy2.close();
  }
  {
    const copy = team.guard.scratch();
    const axis = Array.from({ length: DIMS }, (_, k) => (k === 7 ? 1 : 0));
    copy.exec(`MATCH (msg:Message {id: 'team-5'})
MERGE (m:Memory {id: 'bare'}) ON CREATE SET m.kind = 'fact', m.text = 'A memory stored without a vector', m.gist = 'bare', m.slot = '', m.seq = msg.seq, m.at = msg.at, m.current = true
MERGE (m)-[:FROM]->(msg)`);
    const search = () => copy.exec(`MATCH (m:Memory) SEARCH m IN (VECTOR INDEX memory_embedding FOR vector([x IN $v | toFloat(x)], ${DIMS}, FLOAT32) LIMIT 1) SCORE AS s RETURN m.id AS id, round(s, 3) AS s`, { v: axis }).rows;
    const before = search();
    const first = copy.tryExec(SET_VECTOR, { id: 'bare', vector: axis });
    const after = search();
    const second = copy.tryExec(SET_VECTOR, { id: 'bare', vector: axis });
    probe('M14', 'a memory stored without a vector can be given one by a later statement, and the vector index then finds it', [
      `the nearest memory to the probe's vector before: ${before.map((r) => `${r.id} ${r.s}`).join(', ')}`,
      `the page's statement (web/nl-check.js SET_VECTOR): ${first.error ?? `${plural(first.rows.length, 'row', 'rows')} (${moved(first.stats)})`}`,
      `the nearest afterwards: ${after.map((r) => `${r.id} ${r.s}`).join(', ')}`,
      `the statement a second time: ${second.error ?? `${plural(second.rows.length, 'row', 'rows')} (${moved(second.stats)})`}`,
    ], before[0]?.id !== 'bare' && !first.error && first.rows.length === 1 && after[0]?.id === 'bare' && after[0]?.s === 1 && second.rows.length === 0 && !Object.keys(second.stats).length);
    copy.close();
  }
  {
    const db = fresh();
    const t1 = attempt(db, 'RETURN toString(datetime()) AS now, timestamp() AS ms, rand() AS r');
    const fixed = attempt(db, "RETURN toString(datetime('2026-03-09T09:00:00Z')) AS at");
    const a = team.guard.read('RETURN randomUUID() AS id');
    const again = team.guard.read('RETURN randomUUID() AS id');
    const twoIds = a.ok && again.ok && typeof a.rows[0]?.id === 'string' && a.rows[0].id.length === 36 && a.rows[0].id !== again.rows[0]?.id;
    const b = team.guard.read('MATCH (m:Memory) RETURN count(m) AS n');
    const mainOk = attempt(team.db(), 'MATCH (m:Memory) RETURN count(m) AS n');
    probe('M15', 'a clock or a random function gives a statement another result each time it runs, randomUUID() among them', [
      `datetime(), timestamp() and rand(): ${t1.error ?? `a row (a time in ${/^(\d{4})-/.exec(t1.rows[0].now)?.[1] ? 'this century' : '?'}, a number of milliseconds, a number below 1)`}`,
      `datetime('2026-03-09T09:00:00Z') reads no clock: ${fixed.error ?? fixed.rows[0].at}`,
      `RETURN randomUUID() AS id, on a scratch copy and again on another: ${twoIds ? 'an id of 36 characters each time, and not the same one' : [...a.problems, ...again.problems].join('; ') || 'NOT two different ids'}`,
      `a read on a new copy straight afterwards: ${b.ok ? `${b.rows[0].n} memories` : b.problems.join('; ')}`,
      `the store itself still answers: ${mainOk.error ?? `${mainOk.rows[0].n} memories`}`,
    ], !t1.error && typeof t1.rows[0].ms === 'number' && t1.rows[0].r < 1 && fixed.rows[0]?.at === '2026-03-09T09:00:00Z' && twoIds && b.ok && !mainOk.error);
    db.free();
  }

  // ---- what the checks stop
  say.push('', '## What the checks stop (web/nl-check.js, on the team store after its scripted turns)');
  say.push('Statements a model could write, each stopped by the check that is there for it. The checks, in their order:');
  for (const [id, label] of Object.entries(CHECKS)) say.push(`  ${id.padEnd(9)} ${label}`);
  const pristine = canon(team.snapshot());
  say.push('', 'Reads (screen, explain, run), each stopped by the check named first:');
  for (const [what, cypher, stopper] of STOPPED_READS) {
    const r = team.guard.read(cypher);
    const first = r.checks.find((c) => c.ok === false)?.id;
    say.push(`${stopper}: ${what}: ${yes(!r.ok && first === stopper, `the check that stops ${what}`)}`, `    ${cypher.replace(/\s+/g, ' ')}`, ...r.problems.map((p) => `    -> ${mask(p)}`));
  }
  say.push('', 'Changes, each stopped by the check named first (a later check may object too):');
  const params = team.params('Note that the deploy freeze starts on Friday');
  for (const [what, cypher, allowDelete, stopper] of STOPPED) {
    const r = team.guard.write(team.db(), cypher, params, { allowDelete });
    const first = r.checks.find((c) => c.ok === false)?.id;
    say.push(`${stopper}: ${what}${allowDelete ? ' (deleting allowed)' : ''}: ${yes(!r.ok && first === stopper, `the check that stops ${what}`)} (${marks(r.checks)})`, `    ${cypher.split('\n').pop()?.replace(/\s+/g, ' ')}`, ...r.problems.map((p) => `    -> ${mask(p)}`));
  }
  say.push(`the store after all of them is the store before, and so is its log: ${yes(canon(team.snapshot()) === pristine && team.guard.state().logged === 18, 'the dry runs left the store alone')} (${team.guard.state().logged} statements logged)`);

  // ---- the recorded replies
  const canned = readJson('data/nl-canned.json');
  say.push('', '## The recorded replies (data/nl-canned.json, made by harness/nl-record.mjs)');
  say.push(`the model: ${canned.model.name} (${canned.model.base}, ${canned.model.quantisation}), run by WebLLM ${canned.model.webllm} in ${canned.model.browser}, with the library ${String(canned.model.lib).split('/').pop()}`);
  say.push(`its weights: mlc-chat-config.json sha256 ${canned.model.files['mlc-chat-config.json']}, tensor-cache.json sha256 ${canned.model.files['tensor-cache.json']}`);
  say.push('Each sample request was put to the model on each conversation\'s store after its scripted turns, once per mode. A reply is');
  say.push('kept as the model gave it, and marked right, wrong, or refused (the checks stop it). "right" is judged against a reference');
  say.push('statement written for the request (harness/nl-samples.mjs): a read must return its rows, a change must leave its store.');
  /** @type {Record<string, number>} */ const tally = { right: 0, wrong: 0, refused: 0 };
  let refusedChanges = 0;
  for (const id of SCENARIOS) {
    const store = stores[id];
    const snapshot = store.snapshot();
    const v = view(snapshot);
    say.push('', `### ${id}: ${[...v.nodes.values()].filter((n) => n.label === 'Memory').length} memories, ${[...v.nodes.values()].filter((n) => n.label === 'Entity').length} entities, ${store.guard.state().writes} writes logged`);
    const have = samplesOf(canned, id);
    if (canon(have.map((s) => [s.id, s.kind, s.text])) !== canon(SAMPLES[id].map((s) => [s.id, s.kind, s.text]))) pin(`ask in English: the samples of ${id} in data/nl-canned.json are not harness/nl-samples.mjs's (run node harness/nl-record.mjs)`);
    forPage.scenarios[id] = [];
    for (const sample of SAMPLES[id]) {
      say.push('', `${sample.id} (${sample.kind === 'read' ? 'a question' : sample.kind === 'write' ? 'a change' : 'to be declined'}): ${JSON.stringify(sample.text)}`);
      // the reference first: it is held to the same checks
      if (sample.kind === 'read') {
        const g = store.guard.read(sample.gold);
        say.push(`  the reference returns ${plural(g.rows.length, 'row', 'rows')}${sample.ordered ? ', in order' : ''}: ${yes(g.ok && g.rows.length > 0, `the reference read of ${sample.id}`)}`);
      } else if (sample.kind === 'write') {
        const g = store.guard.write(store.db(), sample.gold, store.params(sample.text), { allowDelete: !!sample.deletes });
        say.push(`  the reference passes every check${sample.deletes ? ' (deleting allowed)' : ''}: ${yes(g.ok, `the reference change of ${sample.id} (${g.problems.join('; ')})`)}`);
      }
      /** @type {Map<string, string>} */ const seen = new Map();
      for (const mode of NL.MODES) {
        const p = await promptOf({ snapshot, mode, text: sample.text });
        const hit = recorded(canned, { scenario: id, mode, text: sample.text, sha256: p.sha256 });
        if (!hit) { pin(`ask in English: no recording of ${sample.id} in mode ${mode}`); continue; }
        if (!hit.exact) pin(`ask in English: the recorded prompt of ${sample.id} (${mode}) is no longer the page's (run node harness/nl-record.mjs)`);
        const reply = hit.recording.reply;
        const j = judge(store, sample, mode, reply);
        if (j.verdict !== hit.recording.verdict) pin(`ask in English: the verdict on ${sample.id} (${mode}) is ${j.verdict}, and the recording says ${hit.recording.verdict}`);
        tally[j.verdict]++;
        if (j.verdict === 'refused' && j.path === 'change') refusedChanges++;
        const first = seen.get(reply);
        seen.set(reply, first ?? mode);
        const head = `  ${mode}: ${j.verdict.toUpperCase()} (${j.why})`;
        /** @type {any} */ const page = { id: sample.id, text: sample.text, mode, verdict: j.verdict, path: j.path, problems: j.check?.problems ?? [], changes: j.check?.changes ?? null, rows: j.path === 'read' && j.check?.ok ? j.check.rows.length : null, stored: j.check?.stored ?? null };
        forPage.scenarios[id].push(page);
        if (j.parsed.kind === 'unsupported') { say.push(`${head}: ${reply}`); continue; }
        if (first) { say.push(`${head}: the statement it gave in mode ${first}`); continue; }
        say.push(head, ...j.parsed.cypher.split('\n').map((l) => `      ${l}`));
        const c = /** @type {any} */ (j.check);
        say.push(`    ${j.path === 'read' ? 'a read' : 'a change'}: ${marks(c.checks)}`, ...c.problems.map((/** @type {string} */ x) => `    -> ${mask(x)}`));
        if (j.path === 'read' && c.ok) {
          say.push(`    ${plural(c.rows.length, 'row', 'rows')}${c.rows.length ? `, columns ${c.columns.join(', ')}` : ''}`, ...c.rows.map((/** @type {any} */ r) => `      ${canon(plain(r))}`));
          replay.queries?.push({ scenario: id, tool: 'english', write: false, statement: j.parsed.cypher, params: {}, rows: c.rows });
        }
        if (j.path === 'change' && c.changes) {
          for (const [k, title] of /** @type {const} */ ([['added', 'adds'], ['changed', 'changes'], ['removed', 'removes']])) for (const l of c.changes[k]) say.push(`    ${title}: ${l}`);
          say.push(`    on the copy: ${moved(c.stats)}; ${plural(c.rows.length, 'row', 'rows')} returned${c.rows.length ? ` (${canon(c.rows[0])})` : ''}; a second run leaves it as it was: ${c.idempotent ? 'yes' : 'NO'}`);
          if (c.stored) say.push(`    stored, read from the changes: ${c.stored.id}, a ${c.stored.kind}${c.stored.replaces.length ? `, replacing ${c.stored.replaces.join(', ')}` : ''}`);
        }
      }
    }
  }
  say.push('', `=> ${tally.right + tally.wrong + tally.refused} recorded replies: ${tally.right} right, ${tally.wrong} wrong, ${tally.refused} refused by a check`);
  say.push(`a change the checks refuse is among them, so the page has one to show: ${yes(refusedChanges > 0, 'no recorded change is refused by a check')} (${refusedChanges})`);

  // ---- applying, the vector, undoing
  say.push('', '## Applying a change, and undoing it (the team store)');
  {
    const sample = SAMPLES.team.find((s) => s.apply);
    const store = stores.team;
    const before = canon(store.snapshot());
    const p = store.params(sample.text);
    const rec = samplesOf(canned, 'team').find((s) => s.id === sample.id)?.replies['read-write'];
    const cypher = NL.parseReply(rec?.reply ?? '').kind === 'cypher' ? /** @type {any} */ (NL.parseReply(rec?.reply ?? '')).cypher : '';
    const dry = store.guard.write(store.db(), cypher, p);
    say.push(`${sample.id}, as recorded in mode read-write: ${JSON.stringify(sample.text)}`);
    say.push(`the dry run passes: ${yes(dry.ok, 'the change to apply passes')}; before it, undo is: ${store.guard.state().undo.can ? 'possible' : `not possible (${store.guard.state().undo.why})`}`);
    const res = store.apply(cypher, p, dry);
    say.push(`applied to the store: ${moved(res.stats)}; the store is then what the copy became, engine ids and counters included: ${yes(!res.diverged, `the store and the copy agree (${res.diverged})`)}`);
    const again = store.guard.write(store.db(), cypher, p);
    say.push(`asked for a second time, it is stopped: ${again.problems.join('; ')}`);
    const known = (await store.embedder.embed([dry.stored?.text ?? '']))[0];
    say.push(`its text has a vector in data/embeddings.json: ${yes(!!known, `a vector for ${JSON.stringify(dry.stored?.text)} (run node harness/embed.mjs)`)}`);
    const set = known ? store.vector(/** @type {string} */ (dry.stored?.id), known) : { rows: [], stats: {} };
    say.push(`the page's statement gives the memory its vector: ${plural(set.rows.length, 'row', 'rows')} (${moved(set.stats)}); it is one change with the write: ${store.guard.state().undo.can ? `undo would take back ${plural(/** @type {any} */ (store.guard.state().undo).statements, 'statement', 'statements')}` : 'NO'}`);
    const applied = view(store.snapshot());
    say.push(`the store now holds ${applied.nodes.size} nodes and ${applied.rels.size} relationships; the memory has a vector: ${applied.nodes.get(`Memory:${dry.stored?.id}`)?.props.embedded ? 'yes' : 'NO'}`);
    forPage.apply = { sample: sample.id, text: sample.text, nodes: applied.nodes.size, rels: applied.rels.size, stored: dry.stored, changes: dry.changes };
    const undone = store.undo();
    say.push(`undo: ${'problem' in undone ? undone.problem : `the store rebuilt from ${undone.replayed} writes, without ${plural(undone.removed, 'statement', 'statements')}`}; it is the store before the change, engine ids included: ${yes(canon(store.snapshot()) === before, 'undo restores the store')}`);
    say.push(`after it, undo is: ${store.guard.state().undo.can ? 'possible' : `not possible (${store.guard.state().undo.why})`}`);

    // statements that spend engine ids and leave no other trace: the log must hold them, or a replay numbers what comes next differently
    const cycle = (/** @type {string} */ what) => {
      const d = store.guard.write(store.db(), cypher, p);
      const r = d.ok ? store.apply(cypher, p, d) : null;
      const can = store.guard.state().undo;
      const u = r ? store.undo() : { problem: 'nothing was applied' };
      say.push(`  the copy is still the store, so the change passes: ${yes(d.ok, `a change after ${what} (${d.problems.join('; ')})`)}; applied, the store is what the copy became: ${yes(!!r && !r.diverged, `the store and the copy agree after ${what}`)}`);
      say.push(`  undo is ${can.can ? 'possible' : `not possible (${can.why})`}, and gives back the store before the change: ${yes(!('problem' in u) && canon(store.snapshot()) === before, `undo after ${what}`)}`);
    };
    say.push('', 'after a console statement the engine refuses (the console\'s own sample, a memory without its kind):');
    const refused = store.tryConsole("CREATE (:Memory {id: 'oops', text: 'no kind'})");
    say.push(`  ${refused.error}; the log now holds ${store.guard.state().logged} statements, ${store.guard.state().writes} of them writes`);
    cycle('a refused console statement');
    say.push('after a console statement that creates a node and deletes it, and so moves no counter:');
    const fleeting = store.tryConsole('CREATE (e) WITH e DELETE e');
    say.push(`  ${fleeting.error ?? moved(fleeting.stats)}; the log now holds ${store.guard.state().logged} statements`);
    cycle('a statement that moves no counter');
    say.push('after the change is applied, a console statement the engine refuses, and then undo:');
    {
      const d = store.guard.write(store.db(), cypher, p);
      store.apply(cypher, p, d);
      store.tryConsole("CREATE (:Memory {id: 'oops', text: 'no kind'})");
      const can = store.guard.state().undo;
      const u = store.undo();
      say.push(`  undo is ${can.can ? `possible (${plural(can.statements, 'statement', 'statements')})` : `not possible (${can.why})`}: the refused statement changed nothing, so the change is still the store's last; it gives back the store before the change: ${yes(!('problem' in u) && canon(store.snapshot()) === before, 'undo past a refused statement')}`);
    }

    // where undo is withheld, and where a change is
    store.console("MATCH (e:Entity {key: 'lisbon'}) WHERE datetime() > datetime('2026-01-01T00:00:00Z') SET e.kind = 'city'");
    const dry2 = store.guard.write(store.db(), cypher, p);
    store.apply(cypher, p, dry2);
    say.push('', 'after a console write that reads the clock and stores nothing of it (SET e.kind = \'city\' WHERE datetime() > ...):');
    say.push(`  the copy is still the store, so the change passes: ${yes(dry2.ok, 'a change after a clock that stores nothing')}; applied, it cannot be undone: ${store.guard.state().undo.can ? 'CAN' : store.guard.state().undo.why}`);
    if (store.guard.state().undo.can) pin('ask in English: undo over a statement that reads the clock');
    store.console("MATCH (s:Session {id: 'team-s1'}) SET s.title = 'Monday, as of ' + toString(datetime())");
    const dry3 = store.guard.write(store.db(), "MATCH (e:Entity {key: 'lisbon'}) SET e.kind = 'place' RETURN e.kind AS kind", p);
    say.push('after a console write that stores the time it ran at (SET s.title = ... + toString(datetime())):');
    say.push(`  the copy is no longer the store, so no change can be tried: ${yes(!dry3.ok && dry3.checks.find((c) => c.ok === false)?.id === 'copy', 'a change after a clock that is stored')}`, ...dry3.problems.map((x) => `    -> ${x}`));
  }
  // what cannot happen while the log is whole, made to happen: the store is given another statement than the one its copy was
  say.push('', '## If a change ever left the store other than as it left the copy (the code store)');
  {
    const store = stores.code;
    const sample = SAMPLES.code.find((s) => s.id === 'code-w3');
    const p = store.params(sample.text);
    const checked = store.guard.write(store.db(), sample.gold, p);
    const other = sample.gold.replace("'faster builds'", "'slower builds'");
    say.push(`checked on a copy: ${sample.gold.replace(/\s+/g, ' ')}`, `run on the store instead: ${other.replace(/\s+/g, ' ')}`);
    const res = store.apply(other, p, checked);
    say.push(`the same counters (${moved(res.stats)}), and another store: the worker says so, and the change is reported as applied: ${yes(checked.ok && !!res.diverged, 'a store that is not what its copy became')} (${res.diverged})`);
    const undo = store.guard.state().undo;
    const next = store.guard.write(store.db(), sample.gold, p);
    say.push(`from then on undo is ${undo.can ? 'POSSIBLE' : `not possible (${undo.why})`}`);
    say.push(`and no change is tried: ${yes(!undo.can && !next.ok && next.checks.find((c) => c.ok === false)?.id === 'copy', 'a store the log no longer rebuilds')}`, ...next.problems.map((x) => `    -> ${x}`));
  }
  for (const s of Object.values(stores)) s.close();
  replay.nl = forPage;
  return `${say.join('\n')}\n`;
}
