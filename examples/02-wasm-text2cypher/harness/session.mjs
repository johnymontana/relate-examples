#!/usr/bin/env node
// @ts-check
/**
 * harness/session.mjs --out <dir>: what the page will run under its DOM, run in Node: web/engine.js
 * (the two stores, the protocol, the guard, the transfer form), web/engine-client.js and web/session.js
 * (one ask from question to comparison), with the recorded transport. No model and no network. Writes
 * <dir>/session.txt (byte-stable; timings go to stderr), and <dir>/session-asks.json (every recorded ask, which
 * harness/drive.mjs compares the page with; not diffed):
 *
 *   1. the protocol, through a MessageChannel as the page's worker would carry it (web/engine.js
 *      attach, web/engine-client.js): init, build with its progress and store events, a query sent
 *      before the build's first reply (served at a batch boundary while the deferred steps load),
 *      status, a malformed checks or profile request and an unknown op, a null parameter;
 *   2. the transfer form: a node with a vector, a vector column, dates and points with their column
 *      types, the row limit, a long string, and every result surviving structured cloning;
 *   3. the guard: writes of many shapes, each refused before it runs (the linter's write-clause rule,
 *      then the plan), reads that look like writes, each run; the store's content digest unchanged;
 *      then, on a second engine with the pre-checks off, the counters: a write is caught after it
 *      runs and the store built again to the same digest, and a write that fails writes nothing (P33);
 *   4. every recorded question asked through web/session.js with data/recorded/<model>.json: each
 *      side's reply, run, rows, verdict and lint findings, and what compareRuns says the ontology
 *      changed; one ask's events in order; the focused choice (the recording is then stale);
 *   5. the ordinary failures, each a stated outcome: a refusal, invalid JSON, an empty reply, a reply
 *      without a query, provider errors (a refusal, a reply cut off and every provider error, a timeout
 *      and a cancel included, are not judged and not compared: D33), a syntax error, an empty result, a write, a missing vector, a
 *      reply outside the contract, an engine call that fails, a question the recording lacks; and the
 *      client replacing a worker that traps or times out, then building again.
 *
 * A check that does not hold prints `PIN: session: ...` on stderr, and the run exits 1 after writing
 * the file.
 *
 * The harness's own client gives an op HARNESS_TIMEOUT_MS (EX02_HARNESS_TIMEOUT_MS overrides it), not
 * the page's 30 s: here the engine shares Node's one thread with the build and the harness, and on a
 * loaded machine a page of the digest can take longer than a visitor's query ever should. The page's
 * limit is the client's default, which the timeout checks in section 5 exercise with their own.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { isDeepStrictEqual } from 'node:util';
import * as rw from '../../../lib/relate_wasm.mjs';
import { attach, createEngine, ROW_LIMIT, STRING_CAP } from '../web/engine.js';
import { createEngineClient } from '../web/engine-client.js';
import { plainError } from '../web/embedder.js';
import { ProviderError, chatTransport, recordedTransport } from '../web/providers.js';
import { committedVectors, createSession, UNJUDGED_REPLIES } from '../web/session.js';
import { EX, RELATE, SCHEMA_DOCUMENT, openDocument } from './companies.mjs';

const arg = (/** @type {string} */ name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const out = arg('--out');
if (!out) { console.error('usage: session.mjs --out <dir>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

let failed = false;
/** @param {string} what */
const pin = (what) => { failed = true; process.stderr.write(`PIN: session: ${what}\n`); };
/** @param {boolean} ok @param {string} what */
const expect = (ok, what) => { if (!ok) pin(what); return ok ? 'yes' : 'NO'; };
const first = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
const t0 = performance.now();

process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
const { doc } = openDocument();
const schemaDoc = JSON.parse(fs.readFileSync(SCHEMA_DOCUMENT, 'utf8'));
const Q = JSON.parse(fs.readFileSync(path.join(EX, 'data/questions.json'), 'utf8'));
const embeddings = JSON.parse(fs.readFileSync(path.join(EX, 'data/embeddings.json'), 'utf8'));
const base = `${path.join(EX, 'data')}${path.sep}`;
const readFile = async (/** @type {string} */ b, /** @type {string} */ name) => { const x = fs.readFileSync(path.join(b, name)); return new Uint8Array(x.buffer, x.byteOffset, x.byteLength); };
const loadGlue = () => rw.loadNode(RELATE);
/** How long the harness's client lets one op run (the page's is web/engine-client.js's default, 30 s). */
const HARNESS_TIMEOUT_MS = Number(process.env.EX02_HARNESS_TIMEOUT_MS ?? 600000);
const buildArgs = { doc, embeddings, base };

/** @type {string[]} */
const L = [`# The engine, its client and the session (harness/session.mjs, Relate ${RELATE} WASM)`, ''];

// ---- 1. the protocol -----------------------------------------------------------------------------------------

/** An engine served on a MessageChannel, and a client on the other end (the page's worker, in Node). @param {any} [options] */
function served(options = {}) {
  const engine = createEngine({ loadGlue, readFile, ...options });
  const { port1, port2 } = new MessageChannel();
  attach(/** @type {any} */ (port1), engine);
  /** @type {any[]} */ const stores = [];
  const client = createEngineClient({ spawn: () => /** @type {any} */ (port2), timeoutMs: HARNESS_TIMEOUT_MS, onStore: (s) => stores.push(s) });
  return { engine, client, stores, close: () => { client.close(); port1.close(); } };
}

L.push('## The protocol (web/engine.js through a MessageChannel, web/engine-client.js)', '');
const A = served();
const engine = A.client;
{
  const v = await engine.call('init');
  L.push(`init: ${JSON.stringify(v)} ${expect(v.version === RELATE, 'init reports another version')}`);
  /** @type {Record<string, number>} */ const progress = {};
  const building = engine.call('build', buildArgs, { onProgress: (p) => { progress[p.store] = (progress[p.store] ?? 0) + 1; } });
  // sent before the build's first reply: it waits for the structured tables, then runs at a batch boundary
  const early = engine.call('query', { cypher: 'MATCH (c:Chunk) RETURN count(c) AS chunks' });
  const tb = performance.now();
  const report = await building;
  process.stderr.write(`session.mjs: the build took ${Math.round(performance.now() - tb)} ms (the engine says ${report.data.ms} ms)\n`);
  const e = await early;
  L.push(`build: the ontology store ${report.ontology.elements} elements (${report.ontology.vectors} with a vector); the data store ${report.data.nodes} nodes, ${report.data.relationships} relationships, ${report.data.steps} steps, generation ${report.data.generation}`);
  L.push(`progress messages: ontology ${progress.ontology ?? 0}, data ${progress.data ?? 0}`);
  const phases = A.stores.map((s) => s.phase);
  L.push(`store events: ${phases.join(' -> ')} ${expect(phases.join(',') === 'schema,load,deferred,verify,complete', 'the store events are not schema, load, deferred, verify, complete')}`);
  L.push(`a query sent before the build answered: ${e.outcome}, ${e.rows[0]?.chunks} chunks, served while ${e.store.phase} (complete: ${e.store.complete}) ${expect(e.outcome === 'rows' && e.store.phase === 'deferred' && !e.store.complete, 'the early query was not served while the deferred steps load')}`);
  const st = await engine.call('status');
  L.push(`status: ${JSON.stringify({ version: st.version, ontology: st.ontology, data: st.data })}`);
  for (const [op, args] of /** @type {Array<[string, any]>} */ ([['checks', {}], ['profile', {}], ['nosuch', {}], ['query', { cypher: 'RETURN $x AS x', params: { x: null } }], ['query', { cypher: '' }]])) {
    try {
      const r = await engine.call(op, args);
      L.push(`${op} ${JSON.stringify(args)}: answered ${JSON.stringify(r).slice(0, 80)} ${expect(false, `${op} should fail`)}`);
    } catch (err) {
      L.push(`${op} ${JSON.stringify(args)}: fails, ${/** @type {any} */ (err).category}: ${first(err)}`);
    }
  }
  L.push('');
}

// ---- 2. the transfer form ----------------------------------------------------------------------------------------

L.push('## The transfer form of rows', '');
/** @param {any} r */
const brief = (r) => (r.outcome === 'rows' || r.outcome === 'empty'
  ? `${r.outcome}: ${r.total} rows${r.truncated ? ` (${r.rows.length} sent)` : ''}; columns ${r.columns.map((/** @type {string} */ c, /** @type {number} */ i) => `${c} ${r.columnTypes[i]}`).join(', ')}; summarised ${r.summarised.vectors} vectors, ${r.summarised.texts} texts`
  : `${r.outcome}${r.guard?.refusedBy ? ` by the ${r.guard.refusedBy}` : ''}: ${r.error}`);
const clip = (/** @type {any} */ v, n = 160) => { const s = JSON.stringify(v); return s.length > n ? `${s.slice(0, n - 3)}...` : s; };
{
  const cases = /** @type {Array<[string, string, any, (r: any) => boolean]>} */ ([
    ['a node with its vector', 'MATCH (c:Chunk) RETURN c AS chunk ORDER BY c.id LIMIT 1', {}, (r) => r.rows[0].chunk.properties.embedding.kind === 'vector' && r.rows[0].chunk.properties.embedding.dim === 384 && !('values' in r.rows[0].chunk.properties.embedding)],
    ['a vector column', 'MATCH (c:Chunk) RETURN c.embedding AS v ORDER BY c.id LIMIT 2', {}, (r) => r.columnTypes[0] === 'VECTOR' && r.rows.every((/** @type {any} */ x) => x.v.kind === 'vector' && x.v.head.length === 4)],
    ['a list of vectors', 'MATCH (c:Chunk) WITH c ORDER BY c.id LIMIT 3 RETURN collect(c.embedding) AS vs', {}, (r) => r.rows[0].vs.length === 3 && r.summarised.vectors === 3],
    ['dates and points', "MATCH (o:Organization {name: 'Boeing'})-[h:IN_CITY]->(c:City) RETURN o.foundingDate AS founded, c.location AS location ORDER BY c.name LIMIT 1", {}, (r) => r.columnTypes.join(',') === 'DATE,POINT' && typeof r.rows[0].founded === 'string' && r.rows[0].location.srid === 4326],
    ['a datetime', 'MATCH (a:Article) WHERE a.date IS NOT NULL RETURN a.date AS date, valueType(a.date) AS type ORDER BY a.uri LIMIT 1', {}, (r) => typeof r.rows[0].date === 'string'],
    ['the row limit', 'MATCH (o:Organization) RETURN o.name AS name ORDER BY name', { limit: 5 }, (r) => r.truncated && r.rows.length === 5 && r.total > 5],
    ['the default limit', 'UNWIND range(1, 1500) AS i RETURN i', {}, (r) => r.truncated && r.rows.length === ROW_LIMIT && r.total === 1500],
    ['a long string', "RETURN reduce(s = '', i IN range(1, 1000) | s + '0123456789') AS s", {}, (r) => r.rows[0].s.kind === 'text' && r.rows[0].s.length === 10000 && r.rows[0].s.head.length === STRING_CAP],
  ]);
  for (const [what, cypher, extra, check] of cases) {
    const r = await engine.call('query', { cypher, ...extra });
    const ok = r.outcome === 'rows' && check(r);
    L.push(`${what}: ${brief(r)} ${expect(ok, `the transfer form: ${what}`)}`);
    L.push(`  first row: ${clip(r.rows[0], 220)}`);
    L.push(`  survives structured cloning: ${expect(isDeepStrictEqual(structuredClone(r), r), `${what} does not survive structuredClone`)}`);
  }
  L.push('');
}

// ---- 3. the guard -------------------------------------------------------------------------------------------------

/**
 * The store's content: every node's labels and properties and every relationship, by internal id, in
 * pages, through the engine's own reads (vectors as their head and norm), and the schema.
 * @param {{call: (op: string, args?: any) => Promise<any>}} e
 */
async function digest(e) {
  const h = crypto.createHash('sha256');
  const PAGE = 5000;
  for (const cypher of ['MATCH (n) RETURN id(n) AS i, labels(n) AS l, properties(n) AS p ORDER BY i SKIP $s LIMIT $n',
    'MATCH (a)-[r]->(b) RETURN id(r) AS i, type(r) AS t, id(a) AS a, id(b) AS b, properties(r) AS p ORDER BY i SKIP $s LIMIT $n']) {
    for (let s = 0; ; s += PAGE) {
      const r = await e.call('query', { cypher, params: { s, n: PAGE }, limit: PAGE });
      if (r.outcome !== 'rows' && r.outcome !== 'empty') throw new Error(`digest: ${r.error}`);
      for (const row of r.rows) h.update(`${JSON.stringify(row)}\n`);
      if (r.total < PAGE) break;
    }
  }
  for (const cypher of ["SHOW INDEXES YIELD name, type, labelsOrTypes, properties WHERE type <> 'LOOKUP' RETURN name, type, labelsOrTypes, properties ORDER BY name",
    'SHOW CONSTRAINTS YIELD name, type RETURN name, type ORDER BY name', 'SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s', 'CALL db.labels() YIELD label RETURN label ORDER BY label']) {
    const r = await e.call('query', { cypher });
    if (r.outcome !== 'rows') throw new Error(`digest: ${cypher}: ${r.error}`);
    h.update(`${JSON.stringify(r.rows)}\n`);
  }
  return h.digest('hex');
}

L.push('## The guard: a generated query never changes the store', '');
const WRITES = [
  ['CREATE', "CREATE (:Organization {uri: 'x', name: 'x'})"],
  ['SET a property', "MATCH (o:Organization {name: 'Boeing'}) SET o.name = 'Not Boeing'"],
  ['SET a label', "MATCH (o:Organization {name: 'Boeing'}) SET o:Tmp"],
  ['SET +=', "MATCH (o:Organization {name: 'Boeing'}) SET o += {name: 'x'}"],
  ['DELETE', "MATCH (o:Organization {name: 'Boeing'})-[r:HAS_CEO]->() DELETE r"],
  ['DETACH DELETE', "MATCH (o:Organization {name: 'Boeing'}) DETACH DELETE o"],
  ['MERGE', "MERGE (o:Organization {uri: 'x'}) RETURN o.uri AS u"],
  ['MERGE ON MATCH SET', "MERGE (o:Organization {name: 'Boeing'}) ON MATCH SET o.flag = true RETURN o.name AS n"],
  ['REMOVE a label', 'MATCH (o:Organization) REMOVE o:Investor'],
  ['REMOVE a property', "MATCH (o:Organization {name: 'Boeing'}) REMOVE o.summary"],
  ['FOREACH', "MATCH (o:Organization {name: 'Boeing'}) FOREACH (x IN [1] | SET o.flag = true)"],
  ['a write in CALL { }', 'CALL { CREATE (:Tmp) } RETURN 1 AS one'],
  ['a write in CALL (x) { }', 'MATCH (o:Organization) CALL (o) { SET o.flag = true } RETURN count(*) AS n'],
  ['CALL { } IN TRANSACTIONS', 'UNWIND [1] AS i CALL (i) { CREATE (:Tmp {i: i}) } IN TRANSACTIONS RETURN i'],
  ['CREATE INDEX', 'CREATE INDEX tmp FOR (n:Organization) ON (n.summary)'],
  ['DROP INDEX', 'DROP INDEX organization_name_fulltext'],
  ['CREATE CONSTRAINT', 'CREATE CONSTRAINT tmp FOR (n:Person) REQUIRE n.name IS UNIQUE'],
  ['ALTER the graph type', 'ALTER CURRENT GRAPH TYPE SET { (:Tmp => {x :: STRING}) }'],
  ['ALTER ... ADD', 'ALTER CURRENT GRAPH TYPE ADD { (:Tmp => {x :: STRING}) }'],
  ['LOAD CSV', "LOAD CSV FROM 'https://example.com/x.csv' AS r RETURN r"],
  ['a write procedure', "CALL db.createLabel('Tmp')"],
  ['lower case', "match (o:Organization {name: 'Boeing'}) set o.name = 'x'"],
  ['a comment before the write', "MATCH (o:Organization {name: 'Boeing'}) /* only a read */ SET o.name = 'x'"],
  ['a write split by a comment', "MATCH (o:Organization {name: 'Boeing'}) DETACH /* x */ DELETE o"],
  ['a second statement', "MATCH (o:Organization) RETURN count(o) AS n; CREATE (:Tmp)"],
  ['PROFILE', 'PROFILE CREATE (:Tmp)'],
  ['a write beside a label `SET`', 'MATCH (o:`SET`) SET o.x = 1'],
  ['SET against a backticked name', "MATCH (o:Organization) WHERE o.name = 'Microsoft' CALL (o) { SET`o`.x = 1 } RETURN 1 AS one"],
  ['a label SET against one', "MATCH (o:Organization) WHERE o.name = 'Microsoft' CALL (o) { SET`o`:Zed } RETURN 1 AS one"],
  ['DELETE against one', "MATCH (o:Organization) WHERE o.name = 'Microsoft' CALL (o) { DELETE`o` } RETURN 1 AS one"],
];
const READS = [
  ['a string that says CREATE', "MATCH (o:Organization) WHERE o.name = 'CREATE' RETURN count(o) AS n"],
  ['map keys named set and delete', 'RETURN {set: 1, delete: 2} AS m'],
  ['a backticked label `CREATE`', 'MATCH (o:`CREATE`) RETURN count(o) AS n'],
  ['a read procedure', 'CALL db.labels() YIELD label RETURN count(label) AS n'],
  ['SHOW INDEXES', 'SHOW INDEXES YIELD name RETURN count(name) AS n'],
  ['a read subquery', "MATCH (o:Organization {name: 'Boeing'}) CALL (o) { MATCH (o)-[:HAS_CEO]->(p:Person) RETURN p } RETURN p.name AS ceo"],
];
const before = await digest(engine);
/** @type {Record<string, number>} */ const by = {};
/** @type {string[]} */ const planSays = [];
for (const [what, cypher] of WRITES) {
  const r = await engine.call('query', { cypher });
  const stopped = r.outcome === 'refused' || r.outcome === 'error';
  by[r.guard?.refusedBy ?? r.category ?? r.outcome] = (by[r.guard?.refusedBy ?? r.category ?? r.outcome] ?? 0) + 1;
  L.push(`${what.padEnd(28)} ${r.outcome.padEnd(8)} ${r.guard?.refusedBy ? `by the ${r.guard.refusedBy}: ` : ''}${r.error} ${expect(stopped && !Object.keys(r.guard?.moved ?? {}).length, `the write "${what}" was not stopped before it ran`)}`);
  // what the plan alone says of it (rule 2 without rule 1; EXPLAIN never runs it: P5, P34)
  const p = await engine.call('explain', { cypher });
  planSays.push(`  ${what.padEnd(28)} ${p.plans ? (p.writes.length ? `writes: ${p.writes.join(', ')}` : `no write operator: ${p.operators.join(', ')}`) : `cannot be planned: ${p.error}`}`);
}
for (const [what, cypher] of READS) {
  const r = await engine.call('query', { cypher });
  L.push(`${`read: ${what}`.padEnd(28)} ${r.outcome.padEnd(8)} ${clip(r.rows[0] ?? r.error, 80)} ${expect(r.outcome === 'rows', `the read "${what}" was refused: ${r.error}`)}`);
}
const after = await digest(engine);
L.push('', `stopped by: ${Object.entries(by).sort().map(([k, v]) => `${k} ${v}`).join(', ')}`);
L.push('what the plan alone (rule 2) finds in each, without the linter:', ...planSays);
L.push(`the store's content digest is unchanged after all of them: ${expect(before === after, 'the store changed under the guard')}; no rebuild: ${expect((await engine.call('status')).data.rebuilds === 0, 'the guard rebuilt the store')}`);

// the counters, with the pre-checks off: a second engine (a construction option the worker never sets)
L.push('', 'With the pre-checks off (`prechecks: false`), the counters alone:');
const B = served({ prechecks: false });
await B.client.call('build', buildArgs);
const bBefore = await digest(B.client);
L.push(`a second store, built the same way, has the same digest: ${expect(bBefore === before, 'a second build gives another digest')}`);
const COUNTED = [
  ['SET a property', "MATCH (o:Organization {name: 'Boeing'}) SET o.name = 'Not Boeing'", 'wrote'],
  ['ALTER ... ADD', 'ALTER CURRENT GRAPH TYPE ADD { (:Tmp => {x :: STRING}) }', 'wrote'],
  ['a write that fails halfway', "UNWIND [1, 0] AS x MATCH (o:Organization {name: 'Boeing'}) SET o.name = toString(1 / x)", 'error'],
  ['a write procedure', "CALL db.createLabel('Tmp')", 'empty'],
];
for (const [what, cypher, want] of COUNTED) {
  const tr = performance.now();
  const r = await B.client.call('query', { cypher });
  process.stderr.write(`session.mjs: ${what}: ${Math.round(performance.now() - tr)} ms\n`);
  const d = await digest(B.client);
  L.push(`${what.padEnd(28)} ${r.outcome.padEnd(6)} moved ${JSON.stringify(r.guard.moved)}; rebuilt ${r.rebuilt}; ${r.error ?? 'no error'}; the digest after: ${d === before ? 'the original' : 'CHANGED'} ${expect(r.outcome === want && d === before, `${what}: ${r.outcome}, the digest ${d === before ? 'kept' : 'changed'}`)}`);
}
const bs = await B.client.call('status');
L.push(`rebuilds: ${bs.data.rebuilds}, generation ${bs.data.generation} ${expect(bs.data.rebuilds === 2 && bs.data.generation === 3, 'the counters did not rebuild twice')}`);
B.close();
L.push('');

// ---- 4. the recorded answers through the session ---------------------------------------------------------------------

const embed = committedVectors(embeddings);
const session = createSession({ doc, schemaDoc, questions: Q, engine, embed });
/** Each ask as the browser section (harness/drive.mjs) compares it; a working file, not diffed. @type {any[]} */
const asked = [];
/** The focused ask's retrieval, as the browser section compares it. @type {any} */
let focused = null;
const recFiles = fs.readdirSync(path.join(EX, 'data/recorded')).filter((f) => f.endsWith('.json')).sort();
/** @param {any} s */
const showSide = (s) => {
  const run = s.run.outcome === 'rows' || s.run.outcome === 'empty' ? `${s.run.outcome} ${s.run.total}` : `${s.run.outcome}${s.run.reason ? ` (${s.run.reason})` : ''}`;
  return `${s.variant.padEnd(8)}  reply ${s.reply.outcome.padEnd(5)}  run ${run.padEnd(18)}  ${(s.score?.verdict ?? '-').padEnd(7)}  findings: ${s.findings.length ? s.findings.map((/** @type {any} */ f) => f.rule).join(', ') : 'none'}${s.reply.contract.length ? `; contract: ${s.reply.contract.length}` : ''}`;
};
for (const f of recFiles) {
  const rec = JSON.parse(fs.readFileSync(path.join(EX, 'data/recorded', f), 'utf8'));
  const provider = recordedTransport(rec);
  L.push(`## data/recorded/${f} through web/session.js (${rec.model}, the full grounded prompt)`, '');
  /** @type {Record<string, {correct: number, ran: number, n: number}>} */ const tally = { grounded: { correct: 0, ran: 0, n: 0 }, schema: { correct: 0, ran: 0, n: 0 } };
  /** @type {string[]} */ const events = [];
  for (const q of Q.questions) {
    const a = await session.ask({ question: q.question, provider }, q === Q.questions[0] ? (e) => events.push(e.variant ? `${e.type}:${e.variant}` : e.type) : undefined);
    L.push(`${q.id}${a.known ? '' : ' (not known!)'}`);
    asked.push({ id: q.id, question: q.question, differences: a.differences, sides: Object.fromEntries(['schema', 'grounded'].map((v) => { const s = a.sides[v]; return [v, {
      cypher: s.reply.cypher ?? null, replyOutcome: s.reply.outcome, runOutcome: s.run.outcome, total: s.run.total ?? null, columns: s.run.columns ?? [], rows: s.run.rows ?? [], verdict: s.score?.verdict ?? null, reason: s.score?.reason ?? null }]; })) });
    for (const v of /** @type {const} */ (['grounded', 'schema'])) {
      const s = a.sides[v];
      L.push(`  ${showSide(s)}`);
      if (s.score) L.push(`            ${s.score.reason}`);
      tally[v].n++;
      if (s.score?.verdict === 'correct') tally[v].correct++;
      if (s.run.outcome === 'rows' || s.run.outcome === 'empty') tally[v].ran++;
      if (s.reply.stale) pin(`${q.id}/${v}: the recorded reply is stale`);
    }
    L.push(`  the ontology changed: ${a.differences.length ? a.differences.map((d) => `${d.kind}${d.element ? ` (${d.element})` : ''}`).join('; ') : 'nothing'}`);
    expect(a.known, `${q.id} is not known to the session`);
  }
  L.push('', `the events of one ask, in order: ${events.join(' ')}`);
  L.push(`correct: grounded ${tally.grounded.correct} of ${tally.grounded.n} (ran ${tally.grounded.ran}), schema only ${tally.schema.correct} of ${tally.schema.n} (ran ${tally.schema.ran})`);
  // the focused choice: retrieval runs and is returned, and the recording, made with the full prompt, is stale
  const q = Q.questions.find((x) => x.id === 'customers-goldman-sachs') ?? Q.questions[0];
  const fa = await session.ask({ question: q.question, provider, choice: { grounded: 'focused' } });
  const r = fa.retrieval;
  focused = { id: q.id, question: q.question, mode: r.mode, elements: r.elements.length, groundedReply: fa.sides.grounded.reply.outcome, schemaReply: fa.sides.schema.reply.outcome };
  L.push(`focused, ${q.id}: retrieval ${r.mode} (with a vector: ${r.vector}), ${r.elements.length} elements (${r.elements.filter((/** @type {any} */ e) => e.seed).length} by search), the prompt ${fa.sides.grounded.prompt.name} ${fa.sides.grounded.prompt.tokens} tokens; grounded reply ${fa.sides.grounded.reply.outcome} (${fa.sides.grounded.reply.staleBy}), run ${fa.sides.grounded.run.outcome}; schema reply ${fa.sides.schema.reply.outcome} ${expect(r.mode === 'hybrid' && fa.sides.grounded.reply.outcome === 'stale' && fa.sides.schema.reply.outcome === 'ok', 'the focused choice with a recording')}`);
  L.push(`  selected: ${r.elements.filter((/** @type {any} */ e) => e.seed).map((/** @type {any} */ e) => `${e.ref} (${e.why.filter((/** @type {any} */ w) => w.by !== 'hop').map((/** @type {any} */ w) => (w.by === 'vector' ? `vector ${w.score}` : `${w.whole ? 'alias' : 'word'} '${w.phrase}'`)).join(', ')})`).join('; ')}`);
  L.push('');
}

// ---- 5. ordinary failures, each a stated outcome ---------------------------------------------------------------------

L.push('## Ordinary failures, each a stated outcome', '');
const known = Q.questions.find((/** @type {any} */ x) => x.id === 'ceo-microsoft');
/** A transport answering with one fixed reply text. @param {string} text */
const says = (text) => chatTransport({ id: 'fixed', chat: async () => text });
/** @param {any} reply */
const json = (reply) => says(JSON.stringify(reply));
/** The query the failing engine below fails on. */
const FAILING = "MATCH (o:Organization {name: 'Microsoft'})-[:HAS_CEO]->(p:Person) RETURN p.name AS chief";
const CASES = /** @type {Array<[string, any, any?]>} */ ([
  ['a refusal', { id: 'refuses', kind: 'test', ask: async () => ({ ok: false, problem: 'refusal', message: 'the model declined to answer', text: null, usage: null, finish: 'stop' }) }],
  ['a reply cut off', { id: 'cut', kind: 'test', ask: async () => ({ ok: false, problem: 'truncated', message: 'the reply hit max_completion_tokens', text: '{"cypher": "MATCH', usage: null, finish: 'length' }) }],
  ['invalid JSON', says('MATCH (n) RETURN n')],
  ['an empty reply', says('')],
  ['JSON without a query', json({ cypher: '', search_text: null })],
  ['a rate limit', { id: 'limited', kind: 'test', ask: async () => { throw new ProviderError('rate-limit', 'too many requests', { retryAfter: 20 }); } }],
  ['no network', { id: 'offline', kind: 'test', ask: async () => { throw new ProviderError('network', 'the request did not complete'); } }],
  ['no quota', { id: 'broke', kind: 'test', ask: async () => { throw new ProviderError('no-quota', 'you exceeded your current quota'); } }],
  ['a request that timed out', { id: 'slow', kind: 'test', ask: async () => { throw new ProviderError('timeout', 'OpenAI did not answer within 120 s'); } }],
  ['a cancelled request', { id: 'stopped', kind: 'test', ask: async () => { throw new ProviderError('cancelled', 'you cancelled the ask'); } }],
  ['a transport that throws', { id: 'broken', kind: 'test', ask: async () => { throw new Error('boom'); } }],
  ['a syntax error', json({ cypher: 'MATCH (o:Organization RETURN o', search_text: null })],
  ['an empty result', json({ cypher: "MATCH (o:Organization {name: 'No Such Company'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo", search_text: null })],
  ['a write', json({ cypher: "MATCH (o:Organization {name: 'Microsoft'}) SET o.name = 'x' RETURN o.name AS ceo", search_text: null })],
  ['a search_text with no vector', json({ cypher: "MATCH (c:Chunk) SEARCH c IN (VECTOR INDEX chunk_embedding_vector FOR $search_vector LIMIT 2) SCORE AS s RETURN c.text AS passage", search_text: 'a text nobody embedded' })],
  ['$search_vector with no search_text', json({ cypher: "MATCH (c:Chunk) SEARCH c IN (VECTOR INDEX chunk_embedding_vector FOR $search_vector LIMIT 2) SCORE AS s RETURN c.text AS passage", search_text: null })],
  ['a reply outside the contract', json({ cypher: 'MATCH (o:Organization {name: $name})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo', search_text: null, note: 'extra' })],
  ['an undeclared label', json({ cypher: "MATCH (o:Company {name: 'Microsoft'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo", search_text: null })],
  ['an engine call that fails', json({ cypher: FAILING, search_text: null }),
    { call: (/** @type {string} */ op, /** @type {any} */ args) => (op === 'query' && args.cypher === FAILING ? Promise.reject(Object.assign(new Error('query took longer than 30000 ms; the engine worker was replaced'), { category: 'timeout' })) : engine.call(op, args)) }],
]);
for (const [what, provider, otherEngine] of CASES) {
  const s = otherEngine ? createSession({ doc, schemaDoc, questions: Q, engine: otherEngine, embed }) : session;
  /** @type {any} */ let a;
  try {
    a = await s.ask({ question: known.question, provider });
  } catch (e) {
    L.push(`${what}: THREW ${first(e)}`);
    pin(`${what}: ask threw`);
    continue;
  }
  const g = a.sides.grounded;
  L.push(`${what}: reply ${g.reply.outcome}${g.reply.message ? ` (${g.reply.message})` : ''}; run ${g.run.outcome}${g.run.reason ? ` (${g.run.reason})` : ''}${g.run.category ? ` [${g.run.category}]` : ''}${g.run.error && g.run.outcome !== 'not-run' ? `: ${g.run.error}` : ''}; ${g.score ? `${g.score.verdict}: ${g.score.reason}` : 'not scored'}`);
  if (g.findings.length) L.push(`  findings: ${g.findings.map((/** @type {any} */ f) => `${f.rule}: ${f.message}`).join(' | ')}`);
  if (g.reply.contract.length) L.push(`  contract: ${g.reply.contract.join(' | ')}`);
  if (g.vector) L.push(`  vector: ${JSON.stringify(g.vector)}`);
  // a reply with nothing to judge (a refusal, a reply cut off, the provider not reached) is never judged or compared (D33)
  if (UNJUDGED_REPLIES.includes(g.reply.outcome) && (g.score?.verdict !== 'not-scored' || a.sides.schema.score?.verdict !== 'not-scored' || a.differences.length)) pin(`${what}: a reply with nothing to judge was judged or compared`);
}
// where a vector came from: the page's embed (web/embedder.js pageEmbed) answers {vector, source, reason}
{
  const NEWS = "MATCH (c:Chunk) SEARCH c IN (VECTOR INDEX chunk_embedding_vector FOR $search_vector LIMIT 2) SCORE AS s RETURN c.id AS id ORDER BY s DESC, id";
  const unit = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));
  const tabEmbed = async (/** @type {string} */ text) => { const v = await embed(text); return v ? { vector: v, source: 'committed', reason: null } : { vector: unit, source: 'tab', reason: null }; };
  const offEmbed = async (/** @type {string} */ text) => { const v = await embed(text); return v ? v : { vector: null, source: null, reason: 'the embedding model could not load (offline)' }; };
  for (const [what, e] of /** @type {Array<[string, any]>} */ ([['made in the tab', tabEmbed], ['the model could not load', offEmbed]])) {
    const s = createSession({ doc, schemaDoc, questions: Q, engine, embed: e });
    const a = await s.ask({ question: known.question, provider: json({ cypher: NEWS, search_text: 'a text nobody embedded' }) });
    const g = a.sides.grounded;
    const tab = e === tabEmbed;
    L.push(`a search_text with no committed vector, ${what}: vector ${JSON.stringify(g.vector)}; run ${g.run.outcome}${g.run.reason ? ` (${g.run.reason}): ${g.run.error}` : `, ${g.run.total} rows`} ${expect(tab ? g.vector.source === 'tab' && g.run.outcome === 'rows' : !g.vector.source && g.run.reason === 'no-vector' && /could not load/.test(g.run.error), `${what}: the vector's source or the run`)}`);
    const fa = await s.ask({ question: 'Which companies have rivals that make batteries?', provider: json({ cypher: 'RETURN 1 AS one', search_text: null }), choice: { grounded: 'focused' } });
    L.push(`  a question of one's own, focused: retrieval ${fa.retrieval.mode}, vector from ${fa.retrieval.vectorSource ?? 'nowhere'}${fa.retrieval.vectorReason ? ` (${fa.retrieval.vectorReason})` : ''} ${expect(tab ? fa.retrieval.mode === 'hybrid' && fa.retrieval.vectorSource === 'tab' : fa.retrieval.mode === 'words' && !!fa.retrieval.vectorReason, `${what}: retrieval`)}`);
  }
}
// a gold result that failed is not kept: the next ask of the question tries again
{
  const q = Q.questions.find((/** @type {any} */ x) => x.id === 'ceo-microsoft');
  let fails = 1;
  const flaky = { call: (/** @type {string} */ op, /** @type {any} */ args) => (op === 'query' && args.cypher === q.gold && fails-- > 0 ? Promise.reject(Object.assign(new Error('query took longer than 30000 ms; the engine worker was replaced'), { category: 'timeout' })) : engine.call(op, args)) };
  const s = createSession({ doc, schemaDoc, questions: Q, engine: flaky, embed });
  const reply = json({ cypher: FAILING, search_text: null });
  const one = await s.ask({ question: q.question, provider: reply });
  const two = await s.ask({ question: q.question, provider: reply });
  L.push(`a gold query that fails once: the first ask ${one.sides.grounded.score.verdict} (${one.sides.grounded.score.reason}); the next ${two.sides.grounded.score.verdict} ${expect(one.sides.grounded.score.verdict === 'wrong' && /no gold result/.test(one.sides.grounded.score.reason) && two.sides.grounded.score.verdict === 'correct', 'a failed gold result was kept')}`);
}
{
  const rec = recordedTransport(JSON.parse(fs.readFileSync(path.join(EX, 'data/recorded', recFiles[0]), 'utf8')));
  const a = await session.ask({ question: 'Which organizations are based in Lisbon?', provider: rec });
  L.push(`a question the recording lacks: known ${a.known}; reply ${a.sides.grounded.reply.outcome} (${a.sides.grounded.reply.message}); run ${a.sides.grounded.run.outcome}; ${a.sides.grounded.score ? 'scored' : 'not scored'} ${expect(a.sides.grounded.reply.outcome === 'unknown-model' && !a.sides.grounded.score, 'a question the recording lacks')}`);
  let threw = '';
  try { await session.ask({ question: 'x', provider: null }); } catch (e) { threw = first(e); }
  L.push(`no provider (a programming error, not an outcome): throws: ${threw || 'NOTHING'} ${expect(!!threw, 'ask without a provider did not throw')}`);
}

// the client replaces a worker that traps or times out, and builds again
{
  /** @type {string[]} */ const seen = [];
  /** @type {string[]} */ const restarts = [];
  let workers = 0;
  /** A worker stand-in: answers init and build, and traps (the first) or never answers (the second) a query. */
  const spawn = () => {
    const n = ++workers;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => {
      const m = e.data;
      seen.push(`${n}:${m.op}`);
      if (m.op === 'query' && n === 1) port1.postMessage({ id: m.id, ok: false, error: 'the engine trapped: unreachable; replace the worker', category: 'trap', trap: true });
      else if (m.op === 'query' && n === 2) { /* never answers */ }
      else port1.postMessage({ id: m.id, ok: true, result: m.op === 'query' ? { outcome: 'empty', worker: n } : { op: m.op, worker: n } });
    };
    return Object.assign(port2, { terminate: () => { port1.close(); port2.close(); } });
  };
  const c = createEngineClient({ spawn: /** @type {any} */ (spawn), timeoutMs: 50, onRestart: (r) => restarts.push(`${r.category}: ${r.reason}`) });
  await c.call('init');
  await c.call('build', { doc: { id: 'x' } });
  const outcome = async (/** @type {Promise<any>} */ p) => { try { const r = await p; return `answered by worker ${r.worker}`; } catch (e) { return `rejected, ${/** @type {any} */ (e).category}: ${first(e)}`; } };
  L.push(`a query on a worker that traps: ${await outcome(c.call('query', { cypher: 'RETURN 1 AS x' }))}`);
  L.push(`a query on the next worker, which never answers: ${await outcome(c.call('query', { cypher: 'RETURN 1 AS x' }))}`);
  L.push(`a query on the third worker: ${await outcome(c.call('query', { cypher: 'RETURN 1 AS x' }))}`);
  L.push(`restarts: ${restarts.join('; ')}`);
  L.push(`what each worker was sent: ${seen.join(' ')} ${expect(seen.join(' ') === '1:init 1:build 1:query 2:init 2:build 2:query 3:init 3:build 3:query', 'the client did not replace the worker and build again')}`);
  c.close();
  // an op that waits for the store is not timed while it waits (D25)
  const slow = () => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => {
      const m = e.data;
      if (m.op !== 'query') { port1.postMessage({ id: m.id, ok: true, result: {} }); return; }
      port1.postMessage({ id: m.id, waiting: true });
      setTimeout(() => { port1.postMessage({ id: m.id, started: true }); port1.postMessage({ id: m.id, ok: true, result: { outcome: 'rows' } }); }, 200);
    };
    return Object.assign(port2, { terminate: () => { port1.close(); port2.close(); } });
  };
  const before = restarts.length;
  const w = createEngineClient({ spawn: /** @type {any} */ (slow), timeoutMs: 50, onRestart: (r) => restarts.push(r.reason) });
  await w.call('init');
  const r = await outcome(w.call('query', { cypher: 'RETURN 1 AS x' }).then(() => ({ worker: 'the one worker' })));
  L.push(`a query that waits 200 ms for the store, with a 50 ms timeout: ${r} ${expect(r.startsWith('answered') && restarts.length === before, 'the wait counted against the timeout')}`);
  w.close();
  // init is not held to an op's timeout (the module is 7 MB to fetch and compile on a slow connection), and a replaced worker whose
  // init or build fails is replaced again, then the page is told when nothing worked (D25)
  const lateInit = () => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => { const m = e.data; setTimeout(() => port1.postMessage({ id: m.id, ok: true, result: {} }), m.op === 'init' ? 200 : 0); };
    return Object.assign(port2, { terminate: () => { port1.close(); port2.close(); } });
  };
  const beforeInit = restarts.length;
  const li = createEngineClient({ spawn: /** @type {any} */ (lateInit), timeoutMs: 50, onRestart: (r) => restarts.push(r.reason) });
  const initOk = await li.call('init').then(() => true, () => false);
  L.push(`an init that takes 200 ms, with a 50 ms timeout for an op: ${initOk ? 'answered' : 'rejected'}, the worker kept: ${expect(initOk && restarts.length === beforeInit, 'init was timed like a query')}`);
  li.close();
  const gaveUp = [];
  let n3 = 0;
  const flaky = () => {
    const mine = ++n3;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = (e) => {
      const m = e.data;
      if (m.op === 'query' && mine === 1) port1.postMessage({ id: m.id, ok: false, error: 'the engine trapped: unreachable', category: 'trap', trap: true });
      else if (m.op === 'init' && mine === 2) port1.postMessage({ id: m.id, ok: false, error: 'init failed', category: 'other' });
      else port1.postMessage({ id: m.id, ok: true, result: { worker: mine } });
    };
    return Object.assign(port2, { terminate: () => { port1.close(); port2.close(); } });
  };
  const built = [];
  const fl = createEngineClient({ spawn: /** @type {any} */ (flaky), timeoutMs: 50, onBuilt: (r) => built.push(r.worker), onGaveUp: (g) => gaveUp.push(g.reason) });
  await fl.call('init');
  await fl.call('build', { doc: { id: 'x' } });
  await fl.call('query', { cypher: 'RETURN 1 AS x' }).catch(() => {});
  await fl.call('status');
  L.push(`a replaced worker whose init fails is replaced again: the store was built again by worker ${built.join(', ') || 'none'}, nothing given up (${gaveUp.length}) ${expect(built.join() === '3' && gaveUp.length === 0, 'the client did not try a new worker again')}`);
  fl.close();
  L.push(`a browser's network error in words: ${JSON.stringify(plainError('Failed to fetch'))}; any other message is kept: ${JSON.stringify(plainError('out of memory'))} ${expect(!/fetch/.test(plainError('Failed to fetch')) && plainError('out of memory') === 'out of memory', 'plainError')}`);
}
L.push('');

A.close();
fs.writeFileSync(path.join(out, 'session-asks.json'), `${JSON.stringify({ model: recFiles[0], asks: asked, focused })}\n`);
fs.writeFileSync(path.join(out, 'session.txt'), `${L.join('\n')}\n`);
process.stderr.write(`session.mjs: wrote session.txt in ${Math.round(performance.now() - t0)} ms${failed ? ' (with PIN failures)' : ''}\n`);
process.exitCode = failed ? 1 : 0;
