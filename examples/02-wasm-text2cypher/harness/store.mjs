#!/usr/bin/env node
// @ts-check
/**
 * harness/store.mjs: the store built from the companies document on Relate's WASM build, as the
 * page builds it (web/ddl.js storeSchema, web/load.js loadPlan and runPlan, web/csv.js). From the
 * example's directory:
 *
 *   node harness/store.mjs --out DIR [--doc data/companies.ontology.yaml]
 *
 * Writes into DIR (every file byte-stable: no timestamps, paths or timings):
 *   ddl.cypher      the schema statements in the order the load runs them, then each mapping's
 *                     load statement
 *   store.txt         web/csv.js on its edge cases and on every table; the graph type read back;
 *                     constraints and indexes; rows per table against manifest.json; nodes and
 *                     relationships per label and type; the content digest, and the checks that it
 *                     sees every kind of change; a load that stops, and one that repeats; the
 *                     writes the graph type refuses
 *   store-plan.json   the load plan and the digest's queries, for harness/store.py (the native twin)
 *   store-wasm.json   this run's counts and digests, which harness/store.py must reproduce
 * Load time and WASM memory go to stderr. A check that does not hold prints `PIN: <what>` on
 * stderr and the run exits 1, after writing every file.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import * as sdk from '@neo4j/ontology-graph-spec';
import { createOgs } from '../../../lib/ogs.mjs';
import * as rw from '../../../lib/relate_wasm.mjs';
import { CsvError, parseCsv } from '../web/csv.js';
import { schemaLines, storeSchema } from '../web/ddl.js';
import { LoadError, loadPlan, runPlan } from '../web/load.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELATE = '1.7.0';

let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: ${what}\n`);
};
const yes = (/** @type {boolean} */ b) => (b ? 'yes' : 'NO');
const say = (/** @type {string} */ s) => process.stderr.write(`store.mjs: ${s}\n`);

function args(argv) {
  /** @type {{out: string | null, doc: string}} */
  const o = { out: null, doc: 'data/companies.ontology.yaml' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out') o.out = path.resolve(argv[++i]);
    else if (argv[i] === '--doc') o.doc = argv[++i];
    else throw new Error(`store.mjs: unknown argument ${argv[i]}\nusage: node harness/store.mjs --out DIR [--doc data/companies.ontology.yaml]`);
  }
  if (!o.out) throw new Error('store.mjs: --out DIR is required');
  return o;
}

// ---- web/csv.js ----------------------------------------------------------------------------------

/** RFC 4180 with minimal quoting: the format manifest.json says the tables are written in. @param {string[][]} records */
function writeCsv(records) {
  return records.map((r) => r.map((c) => (/[",\n\r]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(',') + '\n').join('');
}

/** [name, text, options, the records (or the error's first words)] */
const CSV_CASES = /** @type {Array<[string, string, {lineEnd?: '\n'|'\r\n'}, string[][] | string]>} */ ([
  ['one record, no line end', 'a,b,c', {}, [['a', 'b', 'c']]],
  ['a final line end adds no record', 'a,b\nc,d\n', {}, [['a', 'b'], ['c', 'd']]],
  ['empty text', '', {}, []],
  ['a lone line end is one empty cell', '\n', {}, [['']]],
  ['empty cells, an empty line between records', ',a,\n\nb,', {}, [['', 'a', ''], [''], ['b', '']]],
  ['quoted comma', '"a,b",c', {}, [['a,b', 'c']]],
  ['quoted line ends, LF and CRLF kept', '"line 1\nline 2\r\nline 3",x\ny,z', {}, [['line 1\nline 2\r\nline 3', 'x'], ['y', 'z']]],
  ['doubled quotes', '"say ""hi""","""",""""""', {}, [['say "hi"', '"', '""']]],
  ['an empty quoted cell', '"",x', {}, [['', 'x']]],
  ['spaces are data', ' a , b ', {}, [[' a ', ' b ']]],
  ['refused: a space before a quote leaves the cell unquoted', 'a, "b"', {}, 'a quote inside an unquoted cell'],
  ['unicode is data', 'Zürich,東京,"🙂"', {}, [['Zürich', '東京', '🙂']]],
  ['a byte-order mark is data (the loader refuses it)', '﻿a,b', {}, [['﻿a', 'b']]],
  ['CRLF records with lineEnd \\r\\n', 'a,b\r\n"c\nd",e\r\n', { lineEnd: '\r\n' }, [['a', 'b'], ['c\nd', 'e']]],
  ['refused: CRLF read as LF', 'a,b\r\nc,d\r\n', {}, 'a \\r outside a quoted cell'],
  ['refused: a bare LF when lineEnd is \\r\\n', 'a,b\nc', { lineEnd: '\r\n' }, 'a line end without its \\r'],
  ['refused: an unclosed quote', 'a,"b\nc', {}, 'a quoted cell is not closed'],
  ['refused: a quote inside an unquoted cell', 'a,b"c"', {}, 'a quote inside an unquoted cell'],
  ['refused: text after a closing quote', '"a"b,c', {}, 'text after a closing quote'],
  ['the error names its record and line', 'h\n"x\ny"\nz"', {}, 'a quote inside an unquoted cell (record 3, line 4)'],
]);

function csvSection() {
  const L = ['## web/csv.js: RFC 4180, strict', ''];
  for (const [name, text, opts, want] of CSV_CASES) {
    let got;
    try {
      got = parseCsv(text, opts);
    } catch (e) {
      if (!(e instanceof CsvError)) throw e;
      got = e.message;
    }
    const ok = typeof want === 'string' ? typeof got === 'string' && got.startsWith(want) : JSON.stringify(got) === JSON.stringify(want);
    if (!ok) pin(`web/csv.js: ${name}: ${JSON.stringify(got)}`);
    L.push(`${ok ? 'ok' : 'DIFFERENT'}  ${name}: ${JSON.stringify(got)}`);
  }
  return L;
}

// ---- the content digest ----------------------------------------------------------------------------
//
// Twin of harness/store.py's digest(): change both together. Each section is one query (built here
// from the document, carried to the twin in store-plan.json). Every value is compared as the
// engine's own text: toString() for everything but STRING and LIST<STRING>, which come back as they
// are (preserving list structure). Columns named in `sorted` are lists sorted here (labels(),
// keys()). A row is the JSON array of its columns; the rows are sorted by their UTF-8 bytes, joined
// with '\n' and hashed (sha256); the digest is the sha256 of every `<tag>\n<section sha256>\n`.
// Rows carry business keys, never internal ids, so two stores with equal content agree (NOTES D12;
// P15 toString(), P16 labels() order).

/** @typedef {{tag: string, cypher: string, cols: number, sorted: number[]}} Section */

const bq = (/** @type {string} */ s) => `\`${s}\``;
/** @param {string} v @param {string} name @param {string} type */
const textOf = (v, name, type) => (type === 'STRING' || type === 'LIST<STRING>' ? `${v}.${bq(name)}` : `toString(${v}.${bq(name)})`);

/** @param {Record<string, any>} doc @param {ReturnType<typeof storeSchema>} schema @returns {Section[]} */
function digestSections(doc, schema) {
  /** @type {Section[]} */
  const out = [];
  const keyText = (/** @type {string} */ v, /** @type {string} */ label) => {
    const node = doc.nodes[schema.labels[label].node];
    return schema.labels[label].key.map((k) => {
      const p = Object.values(node.properties).find((/** @type {any} */ x) => x.name === k);
      return textOf(v, k, /** @type {any} */ (p).type);
    });
  };
  for (const label of Object.keys(schema.labels).sort()) {
    const node = doc.nodes[schema.labels[label].node];
    const cols = Object.values(node.properties).map((/** @type {any} */ p) => textOf('n', p.name, p.type));
    cols.push('labels(n)', 'keys(n)');
    out.push({ tag: `N ${label}`, cypher: `MATCH (n:${bq(label)}) RETURN ${cols.map((c, i) => `${c} AS c${i}`).join(', ')}`, cols: cols.length, sorted: [cols.length - 2, cols.length - 1] });
  }
  for (const type of Object.keys(schema.relationshipTypes).sort()) {
    const sig = schema.relationshipTypes[type];
    const rel = doc.relationships[sig.relationship];
    const cols = [...keyText('a', sig.from), ...keyText('b', sig.to), ...Object.values(rel.properties ?? {}).map((/** @type {any} */ p) => textOf('r', p.name, p.type)), 'keys(r)'];
    out.push({ tag: `R ${type}`, cypher: `MATCH (a:${bq(sig.from)})-[r:${bq(type)}]->(b:${bq(sig.to)}) RETURN ${cols.map((c, i) => `${c} AS c${i}`).join(', ')}`, cols: cols.length, sorted: [cols.length - 1] });
  }
  out.push({ tag: 'NODES', cypher: 'MATCH (n) RETURN toString(count(n)) AS c0', cols: 1, sorted: [] });
  out.push({ tag: 'RELATIONSHIPS', cypher: 'MATCH ()-[r]->() RETURN toString(count(r)) AS c0', cols: 1, sorted: [] });
  out.push({ tag: 'GRAPH TYPE', cypher: 'SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS c0', cols: 1, sorted: [] });
  out.push({ tag: 'INDEXES', cypher: "SHOW INDEXES YIELD name, type, labelsOrTypes, properties WHERE type <> 'LOOKUP' RETURN name AS c0, type AS c1, labelsOrTypes AS c2, properties AS c3", cols: 4, sorted: [] });
  out.push({ tag: 'NAMED CONSTRAINTS', cypher: "SHOW CONSTRAINTS YIELD name, type, labelsOrTypes, properties WHERE NOT name STARTS WITH 'constraint_' RETURN name AS c0, type AS c1, labelsOrTypes AS c2, properties AS c3", cols: 4, sorted: [] });
  return out;
}

const byBytes = (/** @type {string} */ a, /** @type {string} */ b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
const sha = (/** @type {string} */ s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * @param {Section[]} sections @param {(cypher: string) => Array<Record<string, any>>} query
 * @returns {{sha256: string, sections: Record<string, {rows: number, sha256: string}>}}
 */
function digest(sections, query) {
  /** @type {Record<string, {rows: number, sha256: string}>} */
  const out = {};
  const all = crypto.createHash('sha256');
  for (const s of sections) {
    const lines = query(s.cypher).map((row) => JSON.stringify(Array.from({ length: s.cols }, (_, i) => {
      const v = row[`c${i}`] ?? null;
      return s.sorted.includes(i) && Array.isArray(v) ? [...v].sort(byBytes) : v;
    }))).sort(byBytes);
    const h = sha(lines.join('\n'));
    out[s.tag] = { rows: lines.length, sha256: h };
    all.update(`${s.tag}\n${h}\n`, 'utf8');
  }
  return { sha256: all.digest('hex'), sections: out };
}

/** The tags whose section hash differs. @param {ReturnType<typeof digest>} a @param {ReturnType<typeof digest>} b */
const changedSections = (a, b) => Object.keys(a.sections).filter((t) => a.sections[t].sha256 !== b.sections[t]?.sha256);

// ---- the changes the digest must see -----------------------------------------------------------------
//
// Each is a statement that changes one thing and one that undoes it exactly, both in Cypher, so the
// twin runs them too. A value of a type with an exact inverse (text, integer, boolean, date, zoned
// datetime, list) is changed on the first node by key; a FLOAT, POINT or VECTOR value is swapped
// between the first two nodes by key (a swap undoes itself). Then a relationship property, an added
// relationship, an added label and an added property (labels() and keys() are in the digest).

/** @typedef {{id: string, apply: string, undo: string, changes: string[]}} Mutation */

const INVERSE = /** @type {Record<string, [string, string]>} */ ({
  STRING: ["$ + '~'", 'substring($, 0, size($) - 1)'],
  INTEGER: ['$ + 1', '$ - 1'],
  BOOLEAN: ['NOT $', 'NOT $'],
  DATE: ["$ + duration('P1D')", "$ - duration('P1D')"],
  'ZONED DATETIME': ["$ + duration('PT1S')", "$ - duration('PT1S')"],
  'LIST<STRING>': ["$ + ['~']", '$[0..size($) - 1]'],
});
const SWAPPED = new Set(['FLOAT', 'POINT', 'VECTOR<FLOAT32>']);

/** @param {Record<string, any>} doc @param {ReturnType<typeof storeSchema>} schema @returns {Mutation[]} */
function mutations(doc, schema) {
  /** @type {Mutation[]} */
  const out = [];
  const labelOf = (/** @type {string} */ nid) => /** @type {string} */ (Object.keys(schema.labels).find((l) => schema.labels[l].node === nid));
  const keyOf = (/** @type {string} */ label) => schema.labels[label].key[0];
  for (const type of ['STRING', 'INTEGER', 'FLOAT', 'BOOLEAN', 'DATE', 'ZONED DATETIME', 'POINT', 'LIST<STRING>', 'VECTOR<FLOAT32>']) {
    let found = null;
    for (const [nid, n] of Object.entries(doc.nodes)) {
      const label = labelOf(nid);
      const p = Object.values(n.properties).find((/** @type {any} */ x) => x.type === type && !schema.labels[label].key.includes(x.name));
      if (p) { found = { label, name: /** @type {any} */ (p).name }; break; }
    }
    if (!found) continue;
    const { label, name } = found;
    const k = keyOf(label);
    const sel = `MATCH (n:${bq(label)}) WHERE n.${bq(name)} IS NOT NULL WITH n ORDER BY n.${bq(k)} LIMIT `;
    const id = `${type}: ${label}.${name}`;
    if (SWAPPED.has(type)) {
      const swap = `${sel}2 WITH collect(n) AS two WITH two[0] AS a, two[1] AS b, two[0].${bq(name)} AS x, two[1].${bq(name)} AS y SET a.${bq(name)} = y, b.${bq(name)} = x`;
      out.push({ id: `${id}, swapped between the first two`, apply: swap, undo: swap, changes: [`N ${label}`] });
    } else {
      const [f, g] = INVERSE[type];
      const v = `n.${bq(name)}`;
      out.push({ id: `${id}, changed on the first`, apply: `${sel}1 SET ${v} = ${f.replaceAll('$', v)}`, undo: `${sel}1 SET ${v} = ${g.replaceAll('$', v)}`, changes: [`N ${label}`] });
    }
  }
  const relWith = Object.entries(schema.relationshipTypes).find(([, s]) => Object.keys(doc.relationships[s.relationship].properties ?? {}).length);
  if (relWith) {
    const [type, s] = relWith;
    const p = /** @type {any} */ (Object.values(doc.relationships[s.relationship].properties)[0]);
    const m = `MATCH (a:${bq(s.from)})-[e:${bq(type)}]->(b:${bq(s.to)}) WHERE e.${bq(p.name)} IS NOT NULL WITH e ORDER BY a.${bq(keyOf(s.from))}, b.${bq(keyOf(s.to))} LIMIT 1`;
    const [f, g] = INVERSE[p.type] ?? INVERSE.BOOLEAN;
    const v = `e.${bq(p.name)}`;
    out.push({ id: `a relationship property: ${type}.${p.name}`, apply: `${m} SET ${v} = ${f.replaceAll('$', v)}`, undo: `${m} SET ${v} = ${g.replaceAll('$', v)}`, changes: [`R ${type}`] });
  }
  const bare = Object.entries(schema.relationshipTypes).find(([, s]) => !Object.keys(doc.relationships[s.relationship].constraints ?? {}).length);
  if (bare) {
    const [type, s] = bare;
    const ends = `MATCH (a:${bq(s.from)}) WITH a ORDER BY a.${bq(keyOf(s.from))} LIMIT 1 MATCH (b:${bq(s.to)}) WITH a, b ORDER BY b.${bq(keyOf(s.to))} LIMIT 1`;
    out.push({ id: `a relationship added: ${type}`, apply: `${ends} CREATE (a)-[:${bq(type)}]->(b)`, undo: `${ends} MATCH (a)-[e:${bq(type)}]->(b) WITH e LIMIT 1 DELETE e`, changes: [`R ${type}`, 'RELATIONSHIPS'] });
  }
  const first = Object.keys(schema.labels).sort()[0];
  const one = `MATCH (n:${bq(first)}) WITH n ORDER BY n.${bq(keyOf(first))} LIMIT 1`;
  out.push({ id: `a label added: ${first}`, apply: `${one} SET n:DigestCheck`, undo: 'MATCH (n:DigestCheck) REMOVE n:DigestCheck', changes: [`N ${first}`] });
  out.push({ id: `a property the document does not declare: ${first}`, apply: `${one} SET n.digestCheck = 1`, undo: `MATCH (n:${bq(first)}) WHERE n.digestCheck IS NOT NULL REMOVE n.digestCheck`, changes: [`N ${first}`] });
  return out;
}

/** The next float32 above x, as a double. @param {number} x */
function nextFloat32(x) {
  const f = new Float32Array([x]);
  const u = new Uint32Array(f.buffer);
  u[0] += x >= 0 ? 1 : -1;
  return f[0];
}

// ---- the writes the graph type refuses ------------------------------------------------------------

/** Each statement must be refused on the loaded store; none writes anything (each is atomic). */
const REFUSED = [
  ['INVESTED_IN from a Person that is not an Investor', 'MATCH (p:Person) WHERE NOT p:Investor WITH p ORDER BY p.uri LIMIT 1 MATCH (v:Investment) WITH p, v ORDER BY v.id LIMIT 1 CREATE (p)-[:INVESTED_IN]->(v)'],
  ['the shared label Place removed from a City an IN_COUNTRY starts at', 'MATCH (c:City)-[:IN_COUNTRY]->() WITH c ORDER BY c.id LIMIT 1 REMOVE c:Place'],
  ['HAS_CEO from a Person', 'MATCH (p:Person) WITH p ORDER BY p.uri LIMIT 1 MATCH (q:Person) WITH p, q ORDER BY q.uri SKIP 1 LIMIT 1 CREATE (p)-[:HAS_CEO]->(q)'],
  ['an Organization without its name (EXISTS)', 'MATCH (o:Organization) WITH o ORDER BY o.uri LIMIT 1 REMOVE o.name'],
  ['IN_CITY without isPrimary (a relationship EXISTS)', 'MATCH (o:Organization)-[e:IN_CITY]->(c:City) WITH e ORDER BY o.uri, c.id LIMIT 1 REMOVE e.isPrimary'],
  ['a Chunk embedding as a plain list', 'MATCH (c:Chunk) WITH c ORDER BY c.id LIMIT 1 SET c.embedding = [0.5, 0.25]'],
  ['a Patent applicationDate as text', "MATCH (p:Patent) WITH p ORDER BY p.uri LIMIT 1 SET p.applicationDate = '2020-01-01'"],
  ['a second Organization with the same uri (KEY)', 'MATCH (o:Organization) WHERE NOT o:Investor WITH o ORDER BY o.uri LIMIT 1 MATCH (x:Organization) WHERE NOT x:Investor AND x.uri <> o.uri WITH o, x ORDER BY x.uri LIMIT 1 SET x.uri = o.uri'],
  ['a Place id shared by a City and a Region (KEY on the shared label)', 'MATCH (c:City) WITH c ORDER BY c.id LIMIT 1 MATCH (r:Region) WITH c, r ORDER BY r.id LIMIT 1 SET r.id = c.id'],
];

// ---- what the plan and the loader refuse ---------------------------------------------------------------

/**
 * Documents and tables that do not fit: each must be refused, with the words given, before anything
 * is written (a document by loadPlan or storeSchema, a table by runPlan before its first batch).
 * @param {Record<string, any>} doc @param {ReturnType<typeof loadPlan>} plan @param {string} dir
 */
async function refusalsSection(doc, plan, dir) {
  const L = ['## What the plan and the loader refuse, before any write', ''];
  const list = (/** @type {any} */ d) => d.extensions.data_source_mappings[d.extensions.custom['relate-examples'].loading.mapping_set];
  const mapping = (/** @type {any} */ d, /** @type {string} */ id) => list(d).find((/** @type {any} */ m) => m.id === id);
  const toFront = (/** @type {any} */ d, /** @type {string} */ id) => { const l = list(d); l.unshift(...l.splice(l.findIndex((/** @type {any} */ m) => m.id === id), 1)); };
  /** @type {Array<[string, (d: any) => void, string]>} */
  const docs = [
    ['a relationship mapping before the mapping of an end', (d) => toFront(d, 'organization-has-ceo-person'), 'needs Organization nodes, and organization, which gives them, runs after it'],
    ['a label mapping before its depends_on', (d) => toFront(d, 'investor-organization'), 'depends_on organization, which does not run before it'],
    ['an end label that is not the relationship\'s', (d) => { mapping(d, 'organization-has-ceo-person').from_node.label = 'Person'; }, 'from_node.label: Person, but relationships.has-ceo runs from Organization'],
    ['a table column no mapping reads', (d) => { delete mapping(d, 'person').properties.summary; }, 'column summary is not mapped'],
    ['a property type its column does not support', (d) => { d.nodes.organization.properties['nb-employees'].type = 'STRING'; }, 'the property is STRING'],
    ['a mapping key that is not the KEY', (d) => { mapping(d, 'person').key = ['name']; }, "not nodes.person's KEY"],
    ['match_label on a node that does not carry the label', (d) => { mapping(d, 'investor-person').match_label = 'Region'; }, 'match_label: Region is not a node whose labels.optional or labels.implied names Investor'],
    ['a deferred mapping that does not exist', (d) => { d.extensions.custom['relate-examples'].loading.deferred.push('nothing'); }, 'deferred: no mapping nothing'],
    ['no cell rule for a type in use', (d) => { delete d.extensions.custom['relate-examples'].loading.cells.BOOLEAN; }, 'cells.BOOLEAN: no rule for a type the mappings use'],
    ['a shorthand key', (d) => { d.nodes.person.properties.uri.key = true; }, 'the shorthand key is not read here'],
    ['two relationship entries with one type', (d) => { d.relationships['has-ceo-2'] = { type: 'HAS_CEO', from: { node: 'person' }, to: { node: 'organization' } }; }, 'a graph type allows one source and one target label per type'],
    ['an end label with no node entry', (d) => { d.relationships['invested-in'].from = { node: 'organization', label: 'Funder' }; d.nodes.organization.labels.optional.push('Funder'); }, 'label: Funder has no node entry'],
    ['a member without a shared label\'s property', (d) => { d.nodes.investor.properties.uri.name = 'id'; }, 'has no id :: STRING'],
    ['a RANGE index on a KEY property', (d) => { d.nodes.person.extensions.indexes['person-uri-range'] = { type: 'RANGE', labels: ['Person'], properties: ['uri'], name: 'person_uri_range' }; }, 'a RANGE index equivalent to a KEY or UNIQUE constraint is refused'],
    ['a label that is not a plain name', (d) => { d.nodes.person.labels.identifier = 'Person`) DETACH DELETE (n'; }, 'is not a plain name'],
    ['an unknown index option', (d) => { d.nodes.chunk.extensions.indexes['chunk-embedding-vector'].options['vector.quantization'] = true; }, 'no VECTOR index option of that name is known here'],
  ];
  for (const [what, change, want] of docs) {
    const d = structuredClone(doc);
    change(d);
    let msg = 'ACCEPTED';
    try { loadPlan(d); } catch (e) { msg = `${/** @type {any} */ (e).name}: ${/** @type {any} */ (e).message}`; }
    const ok = msg.includes(want);
    if (!ok) pin(`the plan does not refuse ${what} (${msg})`);
    L.push(`${ok ? 'ok' : 'DIFFERENT'}  ${what}: ${msg}`);
  }
  /** One data step alone, its file changed: refused before its first batch (exec is never called). */
  const step = (/** @type {string} */ id) => /** @type {any} */ (plan.steps.find((s) => s.id === id));
  const text = (/** @type {string} */ f) => fs.readFileSync(path.join(dir, f), 'utf8');
  /** @type {Array<[string, string, (files: Map<string, Uint8Array>) => void, string]>} */
  const files = [
    ['a row repeating a primary key', 'person', (f) => { const r = parseCsv(text('person.csv')); r.splice(2, 0, [...r[1]]); f.set('person.csv', Buffer.from(writeCsv(r))); }, 'the primary key (uri) repeats an earlier row\'s'],
    ['an empty cell in a column that is not nullable', 'person', (f) => { const r = parseCsv(text('person.csv')); r[1][1] = ''; f.set('person.csv', Buffer.from(writeCsv(r))); }, 'column name: empty, and the column is not nullable'],
    ['an INTEGER cell with a fraction', 'organization', (f) => { const r = parseCsv(text('organization.csv')); r[1][r[0].indexOf('nbEmployees')] = '12.5'; f.set('organization.csv', Buffer.from(writeCsv(r))); }, '"12.5" is not a valid INTEGER cell'],
    ['a BOOLEAN cell spelled otherwise', 'organization', (f) => { const r = parseCsv(text('organization.csv')); r[1][r[0].indexOf('isPublic')] = 'TRUE'; f.set('organization.csv', Buffer.from(writeCsv(r))); }, '"TRUE" is neither true nor false'],
    ['a header that is not the table\'s', 'person', (f) => { f.set('person.csv', Buffer.from(text('person.csv').replace(/^uri,/, 'id,'))); }, 'the header is id,name,summary'],
    ['a byte-order mark', 'person', (f) => { f.set('person.csv', Buffer.from(`﻿${text('person.csv')}`)); }, 'a byte-order mark'],
    ['CRLF line ends', 'person', (f) => { f.set('person.csv', Buffer.from(text('person.csv').replaceAll('\n', '\r\n'))); }, 'a \\r outside a quoted cell'],
    ['a vector file one float short', 'chunk', (f) => { const b = fs.readFileSync(path.join(dir, 'chunk-embeddings.f32')); f.set('chunk-embeddings.f32', b.subarray(0, b.length - 4)); }, 'rows of 384 float32 need'],
    ['a cell that is not UTF-8', 'person', (f) => { f.set('person.csv', Buffer.concat([Buffer.from(text('person.csv')), Buffer.from([0xff])])); }, 'The encoded data was not valid'],
  ];
  for (const [what, id, change, want] of files) {
    /** @type {Map<string, Uint8Array>} */
    const changed = new Map();
    change(changed);
    let msg = 'ACCEPTED';
    try {
      await runPlan({ ...plan, steps: [step(id)] }, {
        exec: () => { throw new Error('exec was called'); },
        readFile: async (name) => changed.get(name) ?? fs.readFileSync(path.join(dir, name)),
      });
    } catch (e) { msg = `${/** @type {any} */ (e).name}: ${/** @type {any} */ (e).message}`; }
    const ok = msg.includes(want);
    if (!ok) pin(`the loader does not refuse ${what} (${msg})`);
    L.push(`${ok ? 'ok' : 'DIFFERENT'}  ${what}: ${msg}`);
  }
  return L;
}

/** An engine message's first line, with the engine's generated constraint names masked. */
const firstLine = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0].replace(/`constraint_[0-9a-f]+`/g, '`constraint_<generated>`');

// ---- main ------------------------------------------------------------------------------------------

async function main() {
  const opts = args(process.argv.slice(2));
  fs.mkdirSync(opts.out, { recursive: true });
  const SDK_VERSION = JSON.parse(fs.readFileSync(path.join(EX, 'node_modules/@neo4j/ontology-graph-spec/package.json'), 'utf8')).version;
  const ogs = createOgs({ yaml, sdk, sdkVersion: SDK_VERSION });
  const docPath = path.resolve(EX, opts.doc);
  const doc = ogs.parse(fs.readFileSync(docPath, 'utf8'));
  const core = ogs.validate(doc, ['core']);
  if (!core.ok) pin(`the document has SDK decode or core issues: ${core.issues.map((i) => i.code).join(', ')}`);
  const schema = storeSchema(doc);
  const plan = loadPlan(doc);
  const dir = path.join(path.dirname(docPath), plan.directory);
  const loadingExt = doc.extensions.custom['relate-examples'].loading;
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, loadingExt.manifest), 'utf8'));
  const shown = path.relative(EX, docPath);

  /** @type {Map<string, string>} file -> sha256 of the bytes the loader read */
  const read = new Map();
  /** @param {Map<string, (b: Buffer) => Buffer>} [alter] */
  const reader = (alter) => async (/** @type {string} */ name) => {
    let b = fs.readFileSync(path.join(dir, name));
    const transform = alter?.get(name);
    if (transform) b = transform(b);
    else read.set(name, crypto.createHash('sha256').update(b).digest('hex'));
    return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  };

  const R = await rw.loadNode(RELATE);
  const wasm = R.initSync();
  const open = () => {
    const db = new R.RelateDb();
    return { db, exec: (/** @type {string} */ s, /** @type {any} */ p) => rw.exec(db, s, p), query: (/** @type {string} */ s) => rw.exec(db, s).rows };
  };
  const sections = digestSections(doc, schema);
  const muts = mutations(doc, schema);

  const L = ['# The companies store on Relate 1.7.0 WASM (harness/store.mjs)', ''];
  L.push(`document: ${shown} (id ${doc.id}, version ${JSON.stringify(doc.version)}); SDK ${ogs.sdkVersion} core issues: ${core.issues.length}`);
  /** @type {Record<string, number>} */
  const byPhase = {};
  for (const s of plan.steps) byPhase[s.phase] = (byPhase[s.phase] ?? 0) + 1;
  L.push(`plan: ${plan.steps.length} steps (${Object.entries(byPhase).map(([k, v]) => `${k} ${v}`).join(', ')}); batches of ${plan.batch} rows; tables from ${path.relative(EX, dir)}/`);
  L.push('', ...csvSection());

  // ---- the main load
  const main = open();
  const memBefore = wasm.memory.buffer.byteLength;
  const t0 = performance.now();
  /** @type {Awaited<ReturnType<typeof runPlan>> | null} */
  let report = null;
  try {
    report = await runPlan(plan, { exec: main.exec, readFile: reader(), now: () => performance.now() });
  } catch (e) {
    pin(`the load: ${firstLine(e)}`);
    process.stderr.write(`${String(/** @type {any} */ (e)?.stack ?? e)}\n`);
  }
  const ms = performance.now() - t0;
  if (report) {
    const phaseMs = {};
    for (const s of report.steps) phaseMs[s.phase] = (phaseMs[s.phase] ?? 0) + (s.ms ?? 0);
    say(`load ${Math.round(ms)} ms (${Object.entries(phaseMs).map(([k, v]) => `${k} ${Math.round(v)}`).join(', ')}); WASM memory ${(memBefore / 1048576).toFixed(0)} -> ${(wasm.memory.buffer.byteLength / 1048576).toFixed(0)} MB`);
  }

  // every table read, as text, round-trips through parseCsv and a minimal-quoting writer
  {
    let same = 0;
    let n = 0;
    for (const s of plan.steps) {
      if (!('file' in s)) continue;
      n++;
      const text = fs.readFileSync(path.join(dir, s.file), 'utf8');
      if (writeCsv(parseCsv(text)) === text) same++;
      else pin(`web/csv.js: ${s.file} does not round-trip`);
    }
    L.push(`ok  every table (${n}) round-trips byte for byte through parseCsv and an RFC 4180 minimal-quoting writer: ${yes(same === n)}`);
  }

  // ---- the schema
  const spec = main.query('SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s')[0].s;
  const specSame = spec === schema.readback;
  if (!specSame) pin('the graph type the engine reads back is not the one derived from the document');
  L.push('', '## The schema (ddl.cypher)', '');
  L.push(`graph type: ${Object.keys(schema.labels).length} node types (shared labels: ${Object.keys(schema.labels).filter((l) => Object.values(doc.nodes).some((n) => [...(n.labels?.optional ?? []), ...(n.labels?.implied ?? [])].includes(l))).join(', ')}), ${Object.keys(schema.relationshipTypes).length} relationship types`);
  L.push(`read back equal to the derived one, text for text: ${yes(specSame)} (${schema.elements.length} elements, ${schema.constraintItems.length} CONSTRAINT items)`);
  /** @param {Array<{kind: string}>} xs */
  const tally = (xs) => Object.entries(xs.reduce((a, x) => ({ ...a, [x.kind]: (a[x.kind] ?? 0) + 1 }), /** @type {Record<string, number>} */ ({}))).sort().map(([k, v]) => `${k} ${v}`).join(', ');
  L.push(`constraints created: ${tally(schema.constraints.filter((c) => !c.carried))}; carried by the graph type (each statement accepted as a no-op): ${tally(schema.constraints.filter((c) => c.carried))}`);
  L.push(`indexes created: ${tally(schema.indexes)}`);
  /** @param {string} q */
  const kinds = (q) => main.query(q).map((r) => `${r.type} ${r.n}`).join(', ');
  L.push(`SHOW CONSTRAINTS: ${kinds('SHOW CONSTRAINTS YIELD type RETURN type, count(*) AS n ORDER BY type')}`);
  L.push(`SHOW INDEXES: ${kinds('SHOW INDEXES YIELD type RETURN type, count(*) AS n ORDER BY type')}`);
  const named = new Set(main.query('SHOW CONSTRAINTS YIELD name RETURN name').map((r) => r.name));
  const idxNamed = new Set(main.query('SHOW INDEXES YIELD name RETURN name').map((r) => r.name));
  const createdNamed = schema.constraints.filter((c) => !c.carried).every((c) => named.has(c.name)) && schema.indexes.every((x) => idxNamed.has(x.name));
  const carriedUnnamed = schema.constraints.filter((c) => c.carried).every((c) => !named.has(c.name));
  if (!createdNamed || !carriedUnnamed) pin('a constraint or index is not under its document name, or a carried constraint created one');
  L.push(`every created constraint and index under its document name: ${yes(createdNamed)}; no carried constraint under its name: ${yes(carriedUnnamed)}`);

  // ---- the load against the manifest
  L.push('', '## The load: rows per table (manifest.json)', '');
  let allRows = true;
  for (const s of report?.steps ?? []) {
    if (s.rows === undefined) continue;
    const step = plan.steps.find((x) => x.id === s.id);
    if (!step || !('file' in step)) throw new Error(`row report for ${s.id} has no table step`);
    const m = manifest.tables[step.file];
    const shaOk = read.get(step.file) === m?.sha256 && (!step.vectors || read.get(step.vectors.file) === manifest.tables[step.vectors.file]?.sha256);
    const ok = m?.rows === s.rows && shaOk;
    allRows &&= ok;
    L.push(`${ok ? 'ok' : 'DIFFERENT'}  ${s.phase.padEnd(8)} ${s.kind.padEnd(13)} ${s.id.padEnd(44)} ${String(s.rows).padStart(5)} rows (manifest ${m?.rows}), ${s.batches} batch${s.batches === 1 ? '' : 'es'}; sha256 as the manifest's: ${yes(shaOk)}`);
  }
  if (!allRows) pin('rows or a file sha256 differ from manifest.json');

  // ---- counts
  L.push('', '## The store: nodes and relationships per label and type', '');
  const countLines = [];
  const T = manifest.totals;
  const total = (/** @type {string} */ q) => main.query(q)[0].n;
  const nN = total('MATCH (n) RETURN count(n) AS n');
  const nR = total('MATCH ()-[r]->() RETURN count(r) AS n');
  countLines.push(`nodes ${nN} (manifest ${T.nodeCount}), relationships ${nR} (manifest ${T.relationshipCount})`);
  let countsOk = nN === T.nodeCount && nR === T.relationshipCount;
  for (const c of report?.counts ?? []) {
    const name = c.id.replace(/^count /, '');
    const label = /^\(:(.+)\)$/.exec(name)?.[1];
    const type = /^\[:(.+)\]$/.exec(name)?.[1];
    const shared = label && manifest.sharedLabels[label]
      ? Object.values(manifest.tables).filter((/** @type {any} */ t) => t.kind === 'label' && t.label === label).reduce((a, /** @type {any} */ t) => a + t.rows, 0) : undefined;
    const want = label ? (shared ?? T.nodes[label]) : T.relationships[/** @type {string} */ (type)];
    const ok = c.got === want && c.got === c.expected;
    countsOk &&= ok;
    countLines.push(`${name} ${c.got} (manifest ${want})${ok ? '' : ' DIFFERENT'}`);
  }
  if (!countsOk) pin('a label or relationship count differs from manifest.json');
  L.push(...countLines);
  for (const s of plan.steps) if (s.kind === 'check' && s.phase === 'verify') L.push(`${s.id}: ${yes(!!report)}`);

  // ---- the digest
  const D = digest(sections, main.query);
  const digestLines = [`sha256 ${D.sha256}`, ...Object.entries(D.sections).map(([t, v]) => `  ${t.padEnd(22)} ${String(v.rows).padStart(6)} rows  ${v.sha256.slice(0, 16)}`)];
  L.push('', '## The content digest (harness/store.py computes the same natively)', '', ...digestLines);

  // ---- the digest sees every change
  L.push('', '## The digest sees every kind of change, and only where it is', '');
  /** @type {Record<string, string>} */
  const mutated = {};
  for (const m of muts) {
    main.exec(m.apply, null);
    const d = digest(sections, main.query);
    main.exec(m.undo, null);
    const changed = changedSections(D, d);
    const ok = d.sha256 !== D.sha256 && changed.join('|') === m.changes.join('|');
    if (!ok) pin(`the digest does not see ${m.id} (changed: ${changed.join(', ') || 'nothing'})`);
    mutated[m.id] = d.sha256;
    L.push(`${ok ? 'ok' : 'DIFFERENT'}  ${m.id}: changes ${changed.join(', ') || 'nothing'}  ${d.sha256.slice(0, 16)}`);
  }
  {
    const vecLabel = Object.keys(schema.labels).find((l) => Object.values(doc.nodes[schema.labels[l].node].properties).some((/** @type {any} */ p) => /^VECTOR</.test(p.type)));
    if (vecLabel) {
      const vp = /** @type {any} */ (Object.values(doc.nodes[schema.labels[vecLabel].node].properties).find((/** @type {any} */ p) => /^VECTOR</.test(p.type)));
      const k = schema.labels[vecLabel].key[0];
      const sel = `MATCH (n:${bq(vecLabel)}) WITH n ORDER BY n.${bq(k)} LIMIT 1`;
      const v = main.query(`${sel} RETURN n.${bq(vp.name)} AS v`)[0].v;
      const next = [...v.values];
      next[0] = nextFloat32(next[0]);
      main.exec(`${sel} SET n.${bq(vp.name)} = vector($v, ${vp.dimension}, FLOAT32)`, { v: next });
      const d = digest(sections, main.query);
      main.exec(`${sel} SET n.${bq(vp.name)} = vector($v, ${vp.dimension}, FLOAT32)`, { v: v.values });
      const changed = changedSections(D, d);
      const ok = changed.join('|') === `N ${vecLabel}`;
      if (!ok) pin('the digest does not see one float32 step in one vector coordinate');
      L.push(`${ok ? 'ok' : 'DIFFERENT'}  one coordinate of the first ${vecLabel}'s ${vp.name}, one float32 step up: changes ${changed.join(', ') || 'nothing'}`);
    }
  }
  const back = digest(sections, main.query);
  if (back.sha256 !== D.sha256) pin('the store does not come back to its digest after every change is undone');
  L.push(`every change undone: the digest is the loaded store's again: ${yes(back.sha256 === D.sha256)}`);

  // ---- the writes the graph type refuses (on the loaded store; each statement atomic)
  L.push('', '## Writes the graph type and constraints refuse on the loaded store', '');
  for (const [what, q] of REFUSED) {
    let msg = 'ACCEPTED';
    try { main.exec(q, null); } catch (e) { msg = firstLine(e); }
    if (msg === 'ACCEPTED' || !/ConstraintValidationFailed/.test(msg)) pin(`the store accepted, or refused otherwise: ${what} (${msg})`);
    L.push(`${what}: ${msg}`);
  }
  const afterRefused = digest(sections, main.query).sha256;
  if (afterRefused !== D.sha256) pin('a refused write changed the store');
  L.push(`the store after every refusal: the same digest: ${yes(afterRefused === D.sha256)}`);

  // ---- loads that stop or repeat
  L.push('', '## A load that repeats, or stops partway', '');
  try {
    await runPlan(plan, { exec: main.exec, readFile: reader() });
    pin('the plan ran again on a loaded store');
    L.push('the plan again on the loaded store: RAN');
  } catch (e) {
    if (!(e instanceof LoadError)) throw e;
    L.push(`the plan again on the loaded store: refused before any write: ${e.message}`);
  }
  main.db.free();
  {
    // a relationship table that names an end node the store lacks: the load stops at that batch
    const step = plan.steps.find((s) => s.kind === 'relationships' && s.phase === 'load');
    if (!step || step.kind !== 'relationships') throw new Error('the plan has no relationship load step');
    const target = step.values.find((v) => v.at[0] === 't');
    if (!target) throw new Error(`relationship step ${step.id} has no target binding`);
    const records = parseCsv(fs.readFileSync(path.join(dir, step.file), 'utf8'));
    const end = target.column;
    records[1][records[0].indexOf(end)] = 'no such node';
    const part = open();
    let stopped = '';
    try {
      await runPlan(plan, { exec: part.exec, readFile: reader(new Map([[step.file, () => Buffer.from(writeCsv(records), 'utf8')]])) });
    } catch (e) {
      if (!(e instanceof LoadError)) throw e;
      stopped = e.message;
    }
    const left = part.query('MATCH (n) RETURN count(n) AS n')[0].n;
    const leftR = part.query('MATCH ()-[r]->() RETURN count(r) AS n')[0].n;
    let again = '';
    try { await runPlan(plan, { exec: part.exec, readFile: reader() }); } catch (e) { again = String(/** @type {any} */ (e)?.message); }
    part.db.free();
    const fresh = open();
    await runPlan(plan, { exec: fresh.exec, readFile: reader() });
    const d2 = digest(sections, fresh.query);
    fresh.db.free();
    if (!stopped || d2.sha256 !== D.sha256 || !again.startsWith('the store is empty')) pin('a load that stopped, rebuilt in a fresh handle, does not give the same store');
    L.push(`${step.file} row 1 naming a ${end} the store lacks: the load stops: ${stopped}`);
    L.push(`  it left ${left} nodes and ${leftR} relationships (a MATCH that finds no end is no error: the batch's other rows were written, and its stats gave it away); the plan again on that store: ${again.split(' (')[0]}`);
    L.push(`the same plan in a fresh handle: the same digest as the first load: ${yes(d2.sha256 === D.sha256)}`);
  }
  {
    // one cell changed in a table, the store loaded again: the digest moves, in that label's section only
    const step = plan.steps.find((s) => s.kind === 'nodes' && s.values.some((v) => v.type === 'FLOAT'));
    if (!step || step.kind !== 'nodes') throw new Error('the plan has no node step with a FLOAT binding');
    const value = step.values.find((v) => v.type === 'FLOAT');
    if (!value) throw new Error(`node step ${step.id} has no FLOAT binding`);
    const col = value.column;
    const records = parseCsv(fs.readFileSync(path.join(dir, step.file), 'utf8'));
    const ci = records[0].indexOf(col);
    const ri = records.findIndex((r, i) => i > 0 && /[0-9]$/.test(r[ci]));
    const before = records[ri][ci];
    records[ri][ci] = before.slice(0, -1) + String((Number(before.slice(-1)) + 1) % 10);
    const after = records[ri][ci];
    const changed = open();
    await runPlan(plan, { exec: changed.exec, readFile: reader(new Map([[step.file, () => Buffer.from(writeCsv(records), 'utf8')]])) });
    const d3 = digest(sections, changed.query);
    changed.db.free();
    const moved = changedSections(D, d3);
    const ok = moved.join('|') === `N ${step.label}`;
    if (!ok) pin(`one changed cell in ${step.file} does not move the digest in N ${step.label} alone (${moved.join(', ')})`);
    L.push(`${step.file} row ${ri} column ${col} changed from ${before} to ${after}, the store loaded again: changes ${moved.join(', ') || 'nothing'}`);
  }

  L.push('', ...(await refusalsSection(doc, plan, dir)));

  // ---- the files
  const cypher = [
    `// The companies store: the statements web/load.js loadPlan derives from ${shown}, in the order the load runs them.`,
    ...schemaLines(schema),
    `// 4. The mappings (extensions.data_source_mappings.${loadingExt.mapping_set}), each in batches of ${plan.batch} rows as $rows; deferred ones last.`,
    ...plan.steps.filter((s) => 'file' in s).map((s) => `// ${/** @type {any} */ (s).id} (${s.phase}): ${/** @type {any} */ (s).file}${/** @type {any} */ (s).vectors ? ` and ${/** @type {any} */ (s).vectors.file}` : ''}\n${s.statement};`),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(opts.out, 'ddl.cypher'), cypher);
  fs.writeFileSync(path.join(opts.out, 'store.txt'), `${L.join('\n')}\n`);
  fs.writeFileSync(path.join(opts.out, 'store-plan.json'), `${JSON.stringify({ relate: RELATE, document: shown, manifest: loadingExt.manifest, plan, digest: sections, mutations: muts }, null, 1)}\n`);
  fs.writeFileSync(path.join(opts.out, 'store-wasm.json'), `${JSON.stringify({ relate: RELATE, counts: countLines, digest: D, mutations: mutated }, null, 1)}\n`);
  say(`wrote ddl.cypher, store.txt, store-plan.json, store-wasm.json${failed ? ' (with PIN failures)' : ''}`);
  process.exitCode = failed ? 1 : 0;
}

await main();
