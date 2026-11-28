#!/usr/bin/env node
// @ts-check
/**
 * harness/conformance.mjs: the proof that web/conformance.js's checks are not vacuous.
 *
 *   node harness/conformance.mjs [--out DIR]        writes DIR/conformance.txt (default: out/)
 *
 * harness/fixtures/conformance.ontology.yaml has rules of every kind the module checks (type, EXISTS,
 * KEY, UNIQUE, one_of, pattern, range, count, ends); some the rows below keep and some they break. A scratch
 * store in Relate 1.3.0 WASM, without a graph type (the engine would refuse the rows that break the
 * types), is given the rows, and every check runs against it. Each check's violations are compared with the number the
 * rows were written to produce: a broken rule that is not caught, or a holding rule that is
 * reported, prints `PIN: the conformance checks: <id>` on stderr and the run exits 1, after writing
 * the report. The report also lists the statements of one check per kind, so a change to how a rule
 * becomes a query shows in the diff, and the refusals of a name that is not safe to put in a statement.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import * as sdk from '@neo4j/ontology-graph-spec';
import { createOgs, VALIDATION_SETS } from '../../../lib/ogs.mjs';
import * as rw from '../../../lib/relate_wasm.mjs';
import { checks, ConformanceError, KINDS, run, skipped, summary } from '../web/conformance.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELATE = '1.3.0';

let failed = false;
const pin = (/** @type {string} */ what) => {
  failed = true;
  process.stderr.write(`PIN: the conformance checks: ${what}\n`);
};

let out = path.join(EX, 'out');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else throw new Error(`conformance.mjs: unknown argument ${process.argv[i]}\nusage: node harness/conformance.mjs [--out DIR]`);
}

const sdkVersion = JSON.parse(fs.readFileSync(path.join(EX, 'node_modules/@neo4j/ontology-graph-spec/package.json'), 'utf8')).version;
const ogs = createOgs({ yaml, sdk, sdkVersion });
const doc = ogs.parse(fs.readFileSync(path.join(EX, 'harness/fixtures/conformance.ontology.yaml'), 'utf8'));

// ---- the rows ---------------------------------------------------------------------------------------

const D = (/** @type {string} */ v) => ({ cy: 'date', v });
const Z = (/** @type {string} */ v) => ({ cy: 'datetime', v });
const P = (/** @type {number} */ lat, /** @type {number} */ lon) => ({ cy: 'point', lat, lon });
const V = (/** @type {number[]} */ v) => ({ cy: 'vector', v });
const F = (/** @type {number} */ v) => ({ cy: 'float', v });

/** @param {any} db @param {string} text @param {Record<string, any>} [params] */
const exec = (db, text, params = {}) => rw.exec(db, text, Object.keys(params).length ? params : null).rows;

/** A node: every property as a parameter, or through the constructor its value needs. */
function node(/** @type {any} */ db, /** @type {string} */ label, /** @type {Record<string, any>} */ props) {
  /** @type {Record<string, any>} */ const params = {};
  const items = Object.entries(props).filter(([, v]) => v !== undefined).map(([k, v], i) => {
    const p = `p${i}`;
    if (v && typeof v === 'object' && !Array.isArray(v) && v.cy) {
      if (v.cy === 'date') { params[p] = v.v; return `${k}: date($${p})`; }
      if (v.cy === 'datetime') { params[p] = v.v; return `${k}: datetime($${p})`; }
      if (v.cy === 'point') { params[`${p}a`] = v.lat; params[`${p}b`] = v.lon; return `${k}: point({latitude: toFloat($${p}a), longitude: toFloat($${p}b)})`; }
      if (v.cy === 'vector') { params[p] = v.v; return `${k}: vector([x IN $${p} | toFloat(x)], ${v.v.length}, FLOAT32)`; }
      if (v.cy === 'float') { params[p] = v.v; return `${k}: toFloat($${p})`; }
    }
    params[p] = v;
    return `${k}: $${p}`;
  });
  exec(db, `CREATE (:${label} {${items.join(', ')}})`, params);
}
const link = (/** @type {any} */ db, /** @type {string} */ type, /** @type {string} */ from, /** @type {string} */ to, /** @type {string} */ props = '', /** @type {Record<string, any>} */ extra = {}) =>
  exec(db, `MATCH (a {seq: $from}), (b {seq: $to}) CREATE (a)-[:${type}${props}]->(b)`, { from, to, ...extra });

/** What every row of a good company holds. */
const good = (/** @type {string} */ seq, /** @type {string} */ uri, /** @type {string} */ name, /** @type {Record<string, any>} */ over = {}) => ({
  seq, uri, name, summary: 'a summary', founded: D('2001-02-03'), updated: Z('2020-01-02T03:04:05Z'), location: P(48.85, 2.35), tags: ['a', 'b'],
  embedding: V([1, 0, 0]), status: 'active', tier: 'gold', code: 'AB12', employees: 10, score: F(1.5), active: true, note: 'n', ...over,
});

/** @param {any} db */
function fill(db) {
  node(db, 'Company', good('c1', 'c1', 'Acme\nCorp', { tier: 'it\'s "silver"' }));
  node(db, 'Company', good('c2', 'c2', 'Beta Corp', { status: 'closed' }));
  node(db, 'Company', good('c2b', 'c2', 'Dup Corp'));                                                  // the same uri as c2
  node(db, 'Company', good('c3', 'c3', 'Dup Corp', { summary: undefined, founded: '2020-01-01', embedding: V([1, 0]) })); // same name; no summary; a string for a date; two dimensions
  node(db, 'Company', good('c4', 'c4', 'Delta Corp', { summary: undefined, updated: D('2020-01-02'), status: 'pending', embedding: [1.5, 0.5, 0.5], employees: 5000 })); // no summary; a date for a datetime; an outsider; a list for a vector; out of range
  node(db, 'Company', good('c5', 'c5', 'Echo Corp', { location: 'nowhere', code: 'zz99', employees: '12' }));
  node(db, 'Company', good('c6', 'c6', 'Foxtrot Corp', { tags: [1, 2], score: 2, active: 'yes', status: ['active'], code: ['AB12'] })); // lists where a one_of and a pattern want a string
  node(db, 'Company', good('c7', 'c7', 'Golf Corp', { uri: undefined }));                              // no uri
  for (const [i, email] of ['e1', 'e2', 'e3', 'e4', 'e5'].entries()) node(db, 'Person', { seq: `p${i + 1}`, id: `p${i + 1}`, email });
  node(db, 'Office', { seq: 'o1', city: 'Paris', street: 'Rue A' });
  node(db, 'Office', { seq: 'o2', city: 'Paris', street: 'Rue B' });
  node(db, 'Office', { seq: 'o3', city: 'Paris', street: 'Rue A' });                                   // the same key as o1
  node(db, 'Office', { seq: 'o4', city: 'Rome' });                                                     // no street
  const works = (/** @type {string} */ p, /** @type {string} */ c, /** @type {string|null} */ since, /** @type {string} */ role) =>
    since ? link(db, 'WORKS_AT', p, c, ' {since: date($since), role: $role}', { since, role }) : link(db, 'WORKS_AT', p, c, ' {role: $role}', { role });
  works('p1', 'c1', '2010-01-01', 'engineer');
  works('p1', 'c2', '2011-01-01', 'manager');
  works('p2', 'c1', '2012-01-01', 'engineer');
  works('p4', 'c1', '2013-01-01', 'engineer');
  works('p5', 'c1', null, 'manager');                                                                  // no since
  link(db, 'WORKS_AT', 'c6', 'c1', ' {since: date($since), role: $role}', { since: '2014-01-01', role: 'engineer' }); // from a Company
  link(db, 'HAS_CEO', 'c1', 'p1');
  link(db, 'HAS_CEO', 'c2', 'p2');
  for (const [a, b] of [['p1', 'p2'], ['p2', 'p3'], ['p3', 'p4'], ['p4', 'p5'], ['p5', 'p1']]) link(db, 'REPORTS_TO', a, b);
  link(db, 'BASED_AT', 'c1', 'o1');
  link(db, 'BASED_AT', 'c2', 'o2');
}

/**
 * The violations each check was written to find. Every other check must find none.
 * Broken on purpose, with the row that does it in a comment of the fixture's rows above.
 */
const BROKEN = {
  'property:company.founded#type': 1,
  'property:company.updated#type': 1,
  'property:company.location#type': 1,
  'property:company.tags#type': 1,
  'property:company.embedding#type': 2,
  'property:company.employees#type': 1,
  'property:company.score#type': 1,
  'property:company.active#type': 1,
  'property:company.tags#one_of': 1,
  'property:company.status#type': 1,
  'property:company.status#one_of': 2,
  'property:company.code#type': 1,
  'property:company.code#pattern': 2,
  'property:company.employees#range': 1,
  'property:works-at.since#range': 1,
  'constraint:company.company-uri-key#key-present': 1,
  'constraint:company.company-uri-key#key-unique': 1,
  'constraint:company.company-summary-exists#EXISTS': 2,
  'constraint:company.company-name-unique#UNIQUE': 1,
  'constraint:office.office-city-street-key#key-present': 1,
  'constraint:office.office-city-street-key#key-unique': 1,
  'constraint:works-at.works-at-since-exists#EXISTS': 1,
  'relationship:works-at#ends': 1,
  'relationship:works-at.from#count': 1,
  'relationship:works-at.to#count': 1,
  'relationship:reports-to.to#count': 5,
};

// ---- the run ----------------------------------------------------------------------------------------

const L = ['# Example 02: the conformance checks (web/conformance.js) on a fixture', ''];
L.push('harness/fixtures/conformance.ontology.yaml has rules of every kind; the rows this harness writes into a scratch store');
L.push(`(Relate ${RELATE} WASM, no graph type) keep some and break others. Each check must find the violations the rows were written to hold, no more and no fewer.`);

const bad = ogs.validate(doc, VALIDATION_SETS.filter((s) => s !== 'bulkImportable'));
L.push('', `fixture document: ${doc.id}, ${Object.keys(doc.nodes).length} nodes, ${Object.keys(doc.relationships).length} relationships; SDK issues: ${bad.issues.length}`);
if (!bad.ok) {
  for (const i of bad.issues) L.push(`  ${i.set} ${i.code} ${i.path}`);
  pin('the fixture document is not valid');
}

const list = checks(doc);
const skips = skipped(doc);
const R = await rw.loadNode(RELATE);
const db = new R.RelateDb();
fill(db);
const results = await run(list, (text, params) => exec(db, text, params), { examples: 5 });

// no value of the document is spelt into a statement: values are parameters
const props = Object.values(doc.nodes).flatMap((/** @type {any} */ n) => Object.values(n.properties ?? {}));
const oneOf = props.flatMap((/** @type {any} */ p) => p.one_of ?? []);
const patterns = props.flatMap((/** @type {any} */ p) => (p.pattern ? [p.pattern] : []));
const spelling = (/** @type {string} */ text) => oneOf.some((v) => text.includes(`'${v}'`) || text.includes(`"${v}"`)) || patterns.some((v) => text.includes(v));
const spelt = list.filter((c) => spelling(c.count.text) || spelling(c.list.text));
L.push('', '## Statements', `${list.length} checks, ${list.length * 2} statements; a statement that spells an allowed value or a pattern: ${spelt.length === 0 ? 'none' : spelt.map((c) => c.id).join(', ')}`);
if (spelt.length) pin(`a value is spelt into a statement (${spelt[0].id})`);
for (const kind of KINDS) {
  const c = list.find((x) => x.kind === kind && (kind !== 'count' || x.id.includes('.from')));
  if (!c) { L.push(`${kind}: no check of this kind`); pin(`the fixture has no ${kind} check`); continue; }
  L.push('', `### ${kind}: ${c.id}`, c.says, '  count:', ...c.count.text.split('\n').map((s) => `    ${s}`), `    params ${JSON.stringify(c.count.params)}`, '  list:', ...c.list.text.split('\n').map((s) => `    ${s}`), `    params ${JSON.stringify(c.list.params)}`);
  if (c.extent) L.push('  extent:', ...c.extent.text.split('\n').map((s) => `    ${s}`), `    params ${JSON.stringify(c.extent.params)}`, `  bounds ${JSON.stringify(c.bounds)}`);
}

L.push('', '## Kinds and what the module leaves out');
const s = summary(results);
L.push(`${s.checks} checks: ${s.held} hold, ${s.broken} broken, ${s.errors} refused by the engine`);
for (const [k, v] of Object.entries(s.byKind)) L.push(`  ${k.padEnd(9)} ${String(v.checks).padStart(2)} checks, ${v.held} hold, ${v.broken} broken, ${v.errors} refused`);
L.push(`not checked (${skips.length}): ${skips.length ? skips.map((x) => `${x.element} ${x.kind} (${x.reason})`).join('; ') : 'nothing'}`);

L.push('', '## Broken rules: caught, with their violations');
for (const r of results.filter((x) => x.id in BROKEN)) {
  const want = /** @type {Record<string, number>} */ (BROKEN)[r.id];
  L.push(`${r.violations === want ? 'caught' : 'WRONG '} ${r.id}: ${r.says}: ${r.violations} violations (written to give ${want})${r.extent ? `; extent ${JSON.stringify(r.extent)}` : ''}`);
  for (const e of r.examples) L.push(`    ${e.id}${e.detail === null ? '' : `: ${e.detail}`}`);
  if (r.violations !== want) pin(`${r.id} found ${r.violations ?? r.error}, written to find ${want}`);
}
L.push('', '## Holding rules: passed');
for (const r of results.filter((x) => !(x.id in BROKEN))) {
  L.push(`${r.violations === 0 ? 'holds ' : 'WRONG '} ${r.id}: ${r.says}${r.violations === 0 ? '' : `: ${r.violations ?? r.error}`}${r.extent ? `; extent ${JSON.stringify(r.extent)}` : ''}`);
  if (r.violations !== 0) pin(`${r.id} reported ${r.violations ?? r.error} on a rule the rows keep`);
}
for (const id of Object.keys(BROKEN)) if (!results.some((r) => r.id === id)) pin(`${id} is no check of the fixture`);

// a statement is not the same thing as a check that ran: a rule that holds must also be one the store could break
L.push('', '## Refused names');
/** @type {Array<[string, (d: any) => void]>} */
const hostile = [
  ['a label', (d) => { d.nodes.company.labels.identifier = 'Company) DETACH DELETE (n'; }],
  ['a property name', (d) => { d.nodes.company.properties.uri.name = 'uri` IS NULL OR true //'; }],
  ['a relationship type', (d) => { d.relationships['has-ceo'].type = 'HAS_CEO]-() DETACH DELETE (a'; }],
  ['a vector dimension', (d) => { d.nodes.company.properties.embedding.dimension = '3) OR true //'; }],
  ['a count', (d) => { d.relationships['has-ceo'].from.max_count = '1 OR true'; }],
  ['a range bound', (d) => { d.extensions.custom['relate-examples'].ranges[0].min = '0 OR true'; }],
  ['a range on no property', (d) => { d.extensions.custom['relate-examples'].ranges[0].element = 'property:company.nothing'; }],
  ['a constraint naming no property', (d) => { d.nodes.company.constraints['company-name-exists'].properties = ['nothing']; }],
];
for (const [what, mutate] of hostile) {
  const d = structuredClone(doc);
  mutate(d);
  let said = 'accepted';
  try { checks(d); } catch (e) { said = e instanceof ConformanceError ? `refused: ${e.message}` : `WRONG error: ${/** @type {Error} */ (e).message}`; }
  L.push(`${what}: ${said}`);
  if (!said.startsWith('refused')) pin(`${what} was not refused`);
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'conformance.txt'), `${L.join('\n')}\n`);
process.exitCode = failed ? 1 : 0;
