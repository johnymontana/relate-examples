#!/usr/bin/env node
// @ts-check
/**
 * harness/probes.mjs: the Relate 1.3.0 behaviours example 02's code depends on, each a minimal repro on
 * Relate's WASM build in memory (NOTES.md has one row per probe). Writes <out>/probes.txt (byte-stable):
 *
 *   node harness/probes.mjs [--out out]
 *
 * A probe that stops reproducing prints `PIN: probe <id> (<title>) changed` on stderr and the run exits 1,
 * after the file is written. The store, its checks and the session pin the rest of what the page depends on.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { EX, RELATE } from './companies.mjs';

let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: ${what} changed\n`);
};
/** An engine message's first line, with the engine's generated constraint names masked. */
const firstLine = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]
  .replace(/`constraint_[0-9a-f]+`/g, '`constraint_<generated>`');
/** Did a statement's stats counters move? @param {Record<string, number>} stats */
const wrote = (stats) => Object.values(stats ?? {}).some((v) => v > 0);
/** A SHOW CURRENT GRAPH TYPE specification split into its elements and its CONSTRAINT items. @param {string} spec */
function readbackElements(spec) {
  const items = spec.split('\n').slice(1, -1).map((l) => l.trim().replace(/,$/, ''));
  return { elements: items.filter((x) => !x.startsWith('CONSTRAINT ')), constraints: items.filter((x) => x.startsWith('CONSTRAINT ')) };
}

let out = path.join(EX, 'out');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else throw new Error(`probes.mjs: unknown argument ${process.argv[i]}\nusage: node harness/probes.mjs [--out DIR]`);
}
process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');

const R = await rw.loadNode(RELATE);
const L = [`# Relate ${RELATE} behaviours example 02 depends on (NOTES.md has one row per probe)`, ''];
/** @param {any} db @param {string} q */
const env = (db, q) => JSON.parse(db.execute(q, null));
/** @param {any} db @param {string} q */
const outcome = (db, q) => {
  const e = env(db, q);
  return e.error == null ? 'ok' : `error: ${firstLine(e.error)}`;
};
const fresh = () => new R.RelateDb();
/** @param {string} id @param {string} title @param {string[]} lines @param {boolean} holds */
const probe = (id, title, lines, holds) => {
  if (!holds) pin(`probe ${id} (${title})`);
  L.push(`## ${id} ${title}: ${holds ? 'holds' : 'DOES NOT HOLD'}`, ...lines.map((x) => `  ${x}`), '');
};

{
  const db = fresh();
  const a = outcome(db, 'ALTER CURRENT GRAPH TYPE SET { (:A => {name :: STRING}) }');
  const b = outcome(db, 'CREATE CONSTRAINT a_name_exists IF NOT EXISTS FOR (n:A) REQUIRE n.name IS NOT NULL');
  const db2 = fresh();
  const c = outcome(db2, 'ALTER CURRENT GRAPH TYPE SET { (:A => {name :: STRING NOT NULL}) }');
  const d = outcome(db2, 'CREATE CONSTRAINT a_name_exists IF NOT EXISTS FOR (n:A) REQUIRE n.name IS NOT NULL');
  probe('P1', 'an existence constraint on a graph-typed label must come from the graph type',
    [`graph type {name :: STRING}, then CREATE CONSTRAINT … IS NOT NULL: ${b}`,
      `graph type {name :: STRING NOT NULL}, then the same CREATE CONSTRAINT IF NOT EXISTS: ${d}`],
    a === 'ok' && b.includes('IncompatibleGraphTypeDependence') && c === 'ok' && d === 'ok');
  db.free(); db2.free();
}
{
  const db = fresh();
  outcome(db, 'CREATE CONSTRAINT b_id IF NOT EXISTS FOR (n:B) REQUIRE n.id IS UNIQUE');
  const before = env(db, 'SHOW CONSTRAINTS YIELD name RETURN count(*) AS n').rows[0].n;
  outcome(db, 'ALTER CURRENT GRAPH TYPE SET { (:A => {name :: STRING}) }');
  const after = env(db, "SHOW CONSTRAINTS YIELD name WHERE name = 'b_id' RETURN count(*) AS n").rows[0].n;
  probe('P2', 'ALTER CURRENT GRAPH TYPE SET drops the constraints the store had',
    [`a UNIQUE constraint before: ${before}; b_id after the ALTER: ${after}`], before === 1 && after === 0);
  db.free();
}
{
  const accepted = [];
  const refused = [];
  for (const t of ['STRING', 'INTEGER', 'FLOAT', 'BOOLEAN', 'DATE', 'DURATION', 'POINT', 'LOCAL DATETIME', 'LOCAL TIME',
    'ZONED DATETIME', 'ZONED TIME', 'UUID', 'LIST<STRING NOT NULL>', 'VECTOR<FLOAT32>(3)', 'VECTOR<INTEGER8>(3)',
    'ANY', 'LIST<ANY>', 'LIST<STRING>', 'FLOAT32', 'INTEGER8', 'INTEGER16', 'INTEGER32']) {
    const db = fresh();
    (outcome(db, `ALTER CURRENT GRAPH TYPE SET { (:A => {p :: ${t}}) }`) === 'ok' ? accepted : refused).push(t);
    db.free();
  }
  probe('P4', 'the property types a graph type accepts',
    [`accepted: ${accepted.join(', ')}`, `refused: ${refused.join(', ')}`],
    refused.join(',') === 'ANY,LIST<ANY>,LIST<STRING>,FLOAT32,INTEGER8,INTEGER16,INTEGER32');
}
{
  const db = fresh();
  outcome(db, "CREATE (:Company {name: 'x'})-[:ACQUIRES]->(:Company {name: 'y'})");
  const e = env(db, 'EXPLAIN MATCH (a:Corporation)-[:BUYS]->(b:Company) RETURN b.nme');
  const codes = e.notifications.map((/** @type {any} */ x) => x.code).sort();
  const w = env(db, 'EXPLAIN MATCH (n:Company) DETACH DELETE n');
  const p = env(db, 'EXPLAIN MATCH (n:Company {name: $who}) RETURN n');
  probe('P5', 'EXPLAIN names unknown labels, types and property keys, but returns no plan rows and flags no writes',
    [`notification codes: ${codes.join(', ')}`, `EXPLAIN rows: ${e.rows.length}, columns: ${e.columns.length}`,
      `EXPLAIN of a DETACH DELETE: error ${w.error ?? 'none'}, ${w.notifications.length} notifications, ${w.rows.length} rows`,
      `EXPLAIN with a parameter not supplied: error ${p.error ?? 'none'}`,
      `the store after both EXPLAINs: ${env(db, 'MATCH (n) RETURN count(n) AS n').rows[0].n} nodes`],
    codes.join(',') === ['Neo.ClientNotification.Statement.UnknownLabelWarning', 'Neo.ClientNotification.Statement.UnknownPropertyKeyWarning',
      'Neo.ClientNotification.Statement.UnknownRelationshipTypeWarning'].join(',')
      && e.rows.length === 0 && w.error == null && w.notifications.length === 0 && w.rows.length === 0 && p.error == null
      && env(db, 'MATCH (n) RETURN count(n) AS n').rows[0].n === 2);
  db.free();
}
{
  const db = fresh();
  outcome(db, "CREATE (:Company {name: 'x'})");
  const noop = env(db, 'MATCH (n:Nothing) DETACH DELETE n').stats;
  const tmp = env(db, 'CREATE (n:Tmp) DELETE n').stats;
  const set = env(db, "MATCH (n:Company) SET n.name = 'z'").stats;
  const read = env(db, 'MATCH (n) RETURN count(n) AS n').stats;
  const moved = (/** @type {Record<string, number>} */ s) => Object.entries(s).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  probe('P7', 'stats counters show a write; a read and a write that matches nothing move none',
    [`read: ${moved(read)}`, `DETACH DELETE matching nothing: ${moved(noop)}`, `CREATE (n:Tmp) DELETE n: ${moved(tmp)}`,
      `SET on a match: ${moved(set)}`],
    !wrote(read) && !wrote(noop) && wrote(tmp) && wrote(set));
  db.free();
}
{
  const db = fresh();
  outcome(db, 'ALTER CURRENT GRAPH TYPE SET { (:A => {id :: STRING NOT NULL, e :: VECTOR<FLOAT32 NOT NULL>(3)}), (:A =>)-[:T =>]->(:A =>) }');
  outcome(db, 'CREATE CONSTRAINT a_id_key IF NOT EXISTS FOR (n:A) REQUIRE n.id IS NODE KEY');
  const spec = env(db, 'SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s').rows[0].s;
  const back = readbackElements(spec);
  const named = env(db, "SHOW CONSTRAINTS YIELD name, type WHERE name = 'a_id_key' RETURN type").rows.map((/** @type {any} */ r) => r.type);
  probe('P9', 'SHOW CURRENT GRAPH TYPE prints properties sorted, vector coordinates NOT NULL, no {} for none, and folds later key/unique constraints in as CONSTRAINT items',
    spec.split('\n'), back.elements.join('|') === '(:`A` => {`e` :: VECTOR<FLOAT32 NOT NULL>(3), `id` :: STRING NOT NULL})|(:`A` =>)-[:`T` =>]->(:`A` =>)'
      && back.constraints.length === 1 && named.length === 1);
  db.free();
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'probes.txt'), L.join('\n'));
process.stderr.write('probes.mjs: wrote probes.txt\n');
process.exitCode = failed ? 1 : 0;
