#!/usr/bin/env node
// @ts-check
/**
 * harness/document.mjs: the gates of data/companies.ontology.yaml.
 *
 *   node harness/document.mjs [--out DIR] [--document FILE]       writes DIR/document.txt (default: out/)
 *
 * Gates, each a `PIN: the document: <what>` line on stderr and exit 1 when it breaks (the report is
 * written in full first, so a diff shows what moved):
 *   1. the published JSON Schema of the Ontology Graph Spec 1.1 (data/ontology-spec/, checked with ajv)
 *   2. the SDK: decode, and no issue in core, labelled, consistentSchema, mappable, wellConstrained and
 *      structuredImport (bulkImportable is printed, not gated; the import sets want every property mapped: Y3)
 *   3. round trips: the SDK's JSON and YAML, shorthand to longhand and back, and the Aura Data Importer
 *      format (what it keeps is pinned; what it loses is printed, so a change in the SDK shows)
 *   4. tables/: every file's size and sha256, and the document against tables/manifest.json (files,
 *      columns, types, keys, nullability, labels, relationship ends, the vector file, foreign keys,
 *      mappings and their order, every cell by its column's type, every foreign key cell)
 * and a count of what the document holds, by meaning layer.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import Ajv2020 from 'ajv/dist/2020.js';
import yaml from 'js-yaml';
import * as sdk from '@neo4j/ontology-graph-spec';
import { createOgs, IMPORT_SETS, SCHEMA_URL, VALIDATION_SETS } from '../../../lib/ogs.mjs';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEMA_SHA256 = 'c8fc0021c86b944a3090e7c5e084409970274fdabea79c8b715976fc09da78eb';
/** Keys of `extensions.custom.relate-examples` (anywhere in the document) that carry each meaning layer. */
const LAYERS = { guidance: ['guidance'], vocabulary: ['vocabulary'], ranges: ['ranges'], cookbook: ['cookbook'] };
const NS = 'relate-examples';

let out = path.join(EX, 'out');
let docPath = path.join(EX, 'data/companies.ontology.yaml');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else if (process.argv[i] === '--document') docPath = path.resolve(process.argv[++i]);
  else throw new Error(`document.mjs: unknown argument ${process.argv[i]}\nusage: node harness/document.mjs [--out DIR] [--document FILE]`);
}

let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: the document: ${what}\n`);
};
const sha256 = (/** @type {Buffer|string} */ b) => crypto.createHash('sha256').update(b).digest('hex');
const eq = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b);
const yes = (/** @type {boolean} */ ok, /** @type {string} */ what) => { if (!ok) pin(what); return ok ? 'yes' : 'NO'; };
const plural = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const tally = (/** @type {string[]} */ xs) => [...new Set(xs)].sort().map((t) => `${xs.filter((x) => x === t).length} ${t}`).join(', ') || 'none';

const sdkVersion = JSON.parse(fs.readFileSync(path.join(EX, 'node_modules/@neo4j/ontology-graph-spec/package.json'), 'utf8')).version;
const ajvVersion = JSON.parse(fs.readFileSync(path.join(EX, 'node_modules/ajv/package.json'), 'utf8')).version;
const ogs = createOgs({ yaml, sdk, sdkVersion });
const { GraphSpec, GraphModel } = sdk;

const text = fs.readFileSync(docPath, 'utf8');
const doc = ogs.parse(text);
/** @type {Record<string, any>} */ const nodes = doc.nodes ?? {};
/** @type {Record<string, any>} */ const rels = doc.relationships ?? {};
const own = (/** @type {any} */ x) => x?.extensions?.custom?.[NS] ?? {};
const loading = own(doc).loading ?? {};
const labelOf = (/** @type {string} */ nid) => nodes[nid]?.labels?.identifier ?? nodes[nid]?.label;

const L = [`# Example 02: the companies ontology document (${path.relative(EX, docPath)}) and its gates`, ''];

// ---- the document -----------------------------------------------------------------------------------

L.push('## The document');
L.push(`${doc.id}, version ${doc.version}: ${JSON.stringify(doc.name)}`);
L.push(`schema ${doc.schema}`);
L.push(`schema is the published 1.1 URL: ${yes(doc.schema === SCHEMA_URL, `schema is not ${SCHEMA_URL}`)}`);
L.push(`${plural(text.split('\n').length - 1, 'line')}, ${plural(Buffer.byteLength(text), 'byte')}`);
L.push(`description: ${doc.description ?? '(none)'}`);

// ---- 1. the JSON Schema -----------------------------------------------------------------------------

L.push('', '## The published JSON Schema (data/ontology-spec/, ajv)');
{
  const file = fs.readFileSync(path.join(EX, 'data/ontology-spec/ontology-graph-spec.schema.json'));
  const schema = JSON.parse(file.toString('utf8'));
  L.push(`${schema.$id}: ${plural(file.length, 'byte')}, sha256 ${sha256(file)}`);
  L.push(`the vendored file is the pinned one (${SCHEMA_SHA256.slice(0, 12)}…): ${yes(sha256(file) === SCHEMA_SHA256, 'the vendored JSON Schema is not the pinned file')}`);
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictNumbers: true });
  const validate = ajv.compile(schema);
  const ok = validate(doc);
  const errors = (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.keyword}: ${e.message}`);
  L.push(`ajv ${ajvVersion}, draft 2020-12: ${ok ? 'valid, no errors' : `${plural(errors.length, 'error')}`}`);
  for (const e of errors.slice(0, 20)) L.push(`  ${e}`);
  if (!ok) pin(`the JSON Schema refuses it (${errors[0]})`);
  L.push(`$schema of the document names the vendored schema: ${yes(doc.schema === schema.$id, 'schema differs from the vendored schema $id')}`);
}

// ---- 2. the SDK -------------------------------------------------------------------------------------

L.push('', `## The SDK (@neo4j/ontology-graph-spec ${sdkVersion}, through lib/ogs.mjs)`);
/** @type {any} */ let model;
try {
  model = ogs.decode(doc);
  L.push('decode (js-yaml, then GraphSpec.Json): ok');
} catch (e) {
  L.push(`decode: REFUSED: ${/** @type {Error} */ (e).message}`);
  pin(`the SDK does not decode it (${/** @type {Error} */ (e).message})`);
}
if (model) {
  const gated = [...VALIDATION_SETS.filter((s) => s !== 'bulkImportable'), ...IMPORT_SETS];
  for (const set of [...VALIDATION_SETS, ...IMPORT_SETS]) {
    const r = ogs.validate(doc, [set]);
    const note = set === 'bulkImportable' ? ' (printed, not gated)' : '';
    L.push(`${set.padEnd(18)} ${plural(r.issues.length, 'issue')}${note}`);
    for (const i of r.issues.slice(0, 20)) L.push(`  ${i.code} at ${i.path}: ${i.message}`);
    if (r.issues.length > 20) L.push(`  ... ${r.issues.length - 20} more`);
    if (gated.includes(set) && r.issues.length) pin(`the SDK's ${set} validation has ${plural(r.issues.length, 'issue')} (${r.issues[0].code} at ${r.issues[0].path})`);
  }
}

// ---- 3. round trips ---------------------------------------------------------------------------------

L.push('', '## Round trips');
if (model) {
  const json = (/** @type {any} */ m) => GraphSpec.Json.encodeToString(m);
  const base = json(model);
  L.push(`the SDK's JSON encoding: ${plural(base.length, 'character')}; the YAML source: ${plural(text.length, 'character')}`);
  L.push(`YAML to the SDK's JSON and back gives the same model: ${yes(json(GraphSpec.Json.decodeFromString(base)) === base, 'the SDK JSON round trip changes the model')}`);
  const sdkYaml = GraphSpec.Yaml.encodeToString(model);
  let yamlBack = false;
  try { yamlBack = json(GraphSpec.Yaml.decodeFromString(sdkYaml)) === base; } catch { yamlBack = false; }
  L.push(`the SDK's own YAML (${plural(sdkYaml.length, 'character')}) decodes to the same model: ${yes(yamlBack, 'the SDK YAML round trip changes the model')}`);

  // shorthand and longhand rewrite a model in place: each works on a copy of its own
  const longModel = ogs.decode(doc);
  GraphModel.longhand(longModel);
  const longhand = json(longModel);
  const shortModel = ogs.decode(doc);
  GraphModel.shorthand(shortModel);
  const shorthand = json(shortModel);
  const again = GraphSpec.Json.decodeFromString(shorthand);
  GraphModel.longhand(again);
  L.push(`longhand ${plural(longhand.length, 'character')}, shorthand ${plural(shorthand.length, 'character')} (${longhand.length - shorthand.length} fewer)`);
  L.push(`the SDK's default encoding is the longhand one: ${yes(base === longhand, 'the default encoding is no longer longhand')}`);
  L.push(`shorthand and back to longhand gives the longhand model: ${yes(json(again) === longhand, 'shorthand to longhand changes the model')}`);
  L.push(`the shorthand model has the same validation result: ${yes(ogs.validate(JSON.parse(shorthand), ['core', 'consistentSchema']).ok, 'the shorthand model has issues')}`);

  // the Aura Data Importer data model, 3.0.0
  L.push('', '### The Aura Data Importer format (encodeToString(model, \'data_model\', \'3.0.0\'))');
  const aura = GraphSpec.Json.encodeToString(model, 'data_model', '3.0.0');
  const auraBack = GraphSpec.Json.decodeFromString(aura, 'data_model');
  L.push(`${plural(aura.length, 'character')} out; decoded back, ${plural(json(auraBack).length, 'character')} of the SDK's JSON`);
  const before = JSON.parse(base);
  const after = JSON.parse(json(auraBack));
  // what it keeps, pinned: the nodes, relationships and properties
  const shape = (/** @type {any} */ g) => ({
    nodes: Object.fromEntries(Object.entries(g.nodes ?? {}).map(([id, n]) => [id, { label: /** @type {any} */ (n).labels?.identifier, properties: Object.fromEntries(Object.entries(/** @type {any} */ (n).properties ?? {}).map(([pid, p]) => [pid, [/** @type {any} */ (p).name, /** @type {any} */ (p).type]])) }])),
    relationships: Object.fromEntries(Object.entries(g.relationships ?? {}).map(([id, r]) => [id, [/** @type {any} */ (r).type, /** @type {any} */ (r).from?.node, /** @type {any} */ (r).to?.node, Object.keys(/** @type {any} */ (r).properties ?? {})]])),
  });
  const sb = shape(before);
  const sa = shape(after);
  const kept = {
    nodes: eq(Object.keys(sb.nodes), Object.keys(sa.nodes)) && Object.entries(sb.nodes).every(([id, n]) => sa.nodes[id]?.label === n.label),
    properties: Object.entries(sb.nodes).every(([id, n]) => eq(n.properties, sa.nodes[id]?.properties)),
    relationships: eq(sb.relationships, sa.relationships),
  };
  L.push(`it keeps the ${plural(Object.keys(sb.nodes).length, 'node')} (their ids and labels): ${yes(kept.nodes, 'the Aura format changes the nodes')}`);
  L.push(`it keeps every property (id, name, type): ${yes(kept.properties, 'the Aura format changes the properties')}`);
  L.push(`it keeps the ${plural(Object.keys(sb.relationships).length, 'relationship')} (ids, types, ends, property ids): ${yes(kept.relationships, 'the Aura format changes the relationships')}`);
  L.push(`the decoded model still validates (core, consistentSchema): ${yes(ogs.validate(after, ['core', 'consistentSchema']).ok, 'the Aura round trip has issues')}`);

  // what it loses, printed: a path-by-path comparison, ids and positions folded into * and []
  const CONTAINERS = new Set(['nodes', 'relationships', 'properties', 'constraints', 'indexes', 'data_source_tables']);
  const bm = before.extensions?.data_source_mappings ?? {};
  const am = after.extensions?.data_source_mappings ?? {};
  const bn = Object.keys(bm);
  const an = Object.keys(am);
  if (bn.length === 1 && an.length === 1) {
    // compared mapping by mapping, matched by table (the format may reorder them and drops their ids)
    const byTable = new Map(am[an[0]].map((/** @type {any} */ x) => [x.table, x]));
    const aligned = bm[bn[0]].map((/** @type {any} */ x) => byTable.get(x.table) ?? {});
    L.push(`the mapping list is renamed ${bn[0]} -> ${an[0]}; ${plural(am[an[0]].length, 'mapping')} out, ${plural(bm[bn[0]].length, 'mapping')} in; the order is ${eq(am[an[0]].map((/** @type {any} */ x) => x.table), bm[bn[0]].map((/** @type {any} */ x) => x.table)) ? 'kept' : 'changed'}`);
    after.extensions.data_source_mappings = { [bn[0]]: aligned };
  }
  /** @type {Map<string, {n: number, example: string}>} */ const diffs = new Map();
  const note = (/** @type {string} */ kind, /** @type {string[]} */ at, /** @type {string} */ example) => {
    const norm = at.map((s, i) => (/^\d+$/.test(s) ? '[]' : CONTAINERS.has(at[i - 1]) ? '*' : s));
    const key = `${kind} ${norm.join('.').replace(/\.\[\]/g, '[]')}`;
    const d = diffs.get(key) ?? { n: 0, example: example };
    d.n++;
    diffs.set(key, d);
  };
  const short = (/** @type {any} */ v) => { const s = JSON.stringify(v); return s.length > 48 ? `${s.slice(0, 45)}...` : s; };
  const walk = (/** @type {any} */ a, /** @type {any} */ b, /** @type {string[]} */ at) => {
    const obj = (/** @type {any} */ x) => x !== null && typeof x === 'object';
    if (obj(a) && obj(b) && Array.isArray(a) === Array.isArray(b)) {
      const keys = Array.isArray(a) ? [...Array(Math.max(a.length, b.length)).keys()].map(String) : [...new Set([...Object.keys(a), ...Object.keys(b)])];
      for (const k of keys) {
        const inA = Array.isArray(a) ? Number(k) < a.length : Object.hasOwn(a, k);
        const inB = Array.isArray(b) ? Number(k) < b.length : Object.hasOwn(b, k);
        if (inA && !inB) note('lost', [...at, k], short(a[k]));
        else if (!inA && inB) note('gained', [...at, k], short(b[k]));
        else walk(a[k], b[k], [...at, k]);
      }
    } else if (!eq(a, b)) note('changed', at, `${short(a)} -> ${short(b)}`);
  };
  walk(before, after, []);
  const rows = [...diffs.entries()].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
  L.push(`what the round trip loses or changes (${plural(rows.length, 'kind')} of difference; x is how many places; an example for a change, a gain or a loss of a value):`);
  for (const [k, d] of rows) L.push(`  ${k}  x${d.n}  e.g. ${d.example}`);
  if (!kept.nodes || !kept.properties || !kept.relationships) pin('the Aura format no longer keeps the nodes, relationships and properties');
}

// ---- 4. tables/ and the manifest --------------------------------------------------------------------

L.push('', '## tables/ and manifest.json');
const T = path.join(path.dirname(docPath), loading.directory ?? 'tables');
/** @type {Record<string, string[]>} */ const problems = {};
const bad = (/** @type {string} */ group, /** @type {string} */ msg) => (problems[group] ??= []).push(msg);
const expect = (/** @type {string} */ group, /** @type {any} */ cond, /** @type {string} */ msg) => { if (!cond) bad(group, msg); };
/** @param {string} group @param {() => void} fn what the group checked, a line each */
const group = (/** @type {string} */ name, /** @type {() => string} */ fn) => {
  const before = (problems[name] ?? []).length;
  let said = '';
  try { said = fn(); } catch (e) { bad(name, `threw: ${/** @type {Error} */ (e).message}`); }
  const mine = (problems[name] ?? []).length - before;
  L.push(`${name}: ${mine === 0 ? said : `${plural(mine, 'problem')}`}`);
  for (const p of (problems[name] ?? []).slice(0, 10)) L.push(`  ${p}`);
  if ((problems[name] ?? []).length > 10) L.push(`  ... ${(problems[name] ?? []).length - 10} more`);
  if (mine) pin(`${name}: ${(problems[name] ?? [])[0]}`);
};

/** RFC 4180 with LF line ends: rows of cells. */
function parseCsv(/** @type {string} */ s) {
  /** @type {string[][]} */ const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** @type {any} */ let m = null;
try { m = JSON.parse(fs.readFileSync(path.join(T, loading.manifest ?? 'manifest.json'), 'utf8')); } catch (e) { pin(`manifest unreadable: ${/** @type {Error} */ (e).message}`); }
if (m) {
  /** @type {Record<string, any>} */ const tablesDoc = doc.extensions?.data_source_tables ?? {};
  const mappings = doc.extensions?.data_source_mappings?.[loading.mapping_set] ?? [];
  const mTables = /** @type {Array<[string, any]>} */ (Object.entries(m.tables));
  const mNodeTables = mTables.filter(([, t]) => t.kind === 'node');
  const mRelTables = mTables.filter(([, t]) => t.kind === 'relationship');
  const nodeByLabel = Object.fromEntries(Object.entries(nodes).map(([nid, n]) => [n.labels?.identifier ?? n.label, nid]));
  /** @type {Record<string, {header: string[], data: string[][]}>} */ const csv = {};

  group('files', () => {
    const onDisk = fs.readdirSync(T).filter((f) => !f.startsWith('.')).sort();
    const listed = [...Object.keys(m.tables), 'manifest.json'].sort();
    expect('files', eq(onDisk, listed), `the directory holds ${onDisk.filter((f) => !listed.includes(f))} that the manifest does not list, and lacks ${listed.filter((f) => !onDisk.includes(f))}`);
    let bytes = 0;
    for (const [f, t] of mTables) {
      const b = fs.readFileSync(path.join(T, f));
      bytes += b.length;
      expect('files', b.length === t.bytes, `${f}: ${b.length} bytes, manifest ${t.bytes}`);
      expect('files', sha256(b) === t.sha256, `${f}: sha256 differs from the manifest`);
      if (t.kind !== 'vectors') {
        const rows = parseCsv(b.toString('utf8'));
        csv[f] = { header: rows[0], data: rows.slice(1) };
        expect('files', eq(rows[0], t.columns.map((/** @type {any} */ c) => c.name)), `${f}: the header differs from the manifest's columns`);
        expect('files', rows.length - 1 === t.rows, `${f}: ${rows.length - 1} rows, manifest ${t.rows}`);
        expect('files', !b.toString('utf8').startsWith('﻿') && !b.toString('utf8').includes('\r'), `${f}: a BOM or a carriage return`);
      }
    }
    return `${plural(mTables.length, 'file')} (${bytes} bytes): size and sha256 equal the manifest's; every header and row count too`;
  });

  const full = (/** @type {string} */ file, /** @type {string} */ col) => { const i = csv[file].header.indexOf(col); return csv[file].data.every((r) => r[i] !== ''); };
  const keyOf = (/** @type {string} */ nid) => {
    const keys = Object.values(nodes[nid].constraints ?? {}).filter((/** @type {any} */ c) => c.type === 'KEY');
    return keys.length === 1 && /** @type {any} */ (keys[0]).properties.length === 1 ? nodes[nid].properties[/** @type {any} */ (keys[0]).properties[0]] : null;
  };

  group('labels and node entries', () => {
    const wantLabels = [...mNodeTables.map(([, t]) => t.label), ...Object.keys(m.sharedLabels)].sort();
    expect('labels and node entries', eq(Object.keys(nodeByLabel).sort(), wantLabels), `labels ${Object.keys(nodeByLabel)} differ from the manifest's ${wantLabels}`);
    expect('labels and node entries', Object.keys(nodeByLabel).length === Object.keys(nodes).length, 'two node entries share an identifier');
    for (const [file, t] of mNodeTables) {
      const nid = nodeByLabel[t.label];
      const n = nodes[nid];
      if (!n) continue;
      const want = t.columns.map((/** @type {any} */ c) => [c.property, c.type]);
      if (t.vectors) want.push([m.tables[t.vectors].property, m.tables[t.vectors].type.replace(/\(\d+\)$/, '')]);
      const got = Object.values(n.properties).map((/** @type {any} */ p) => [p.name, p.type]);
      expect('labels and node entries', eq(got, want), `${nid}: properties ${JSON.stringify(got)} differ from the manifest's ${JSON.stringify(want)}`);
      expect('labels and node entries', keyOf(nid)?.name === t.key[0], `${nid}: KEY ${keyOf(nid)?.name} is not the manifest's ${t.key}`);
      if (t.vectors) {
        const v = m.tables[t.vectors];
        const p = Object.values(n.properties).find((/** @type {any} */ x) => x.name === v.property);
        expect('labels and node entries', /** @type {any} */ (p)?.dimension === v.dimension, `${nid}: vector dimension ${/** @type {any} */ (p)?.dimension}`);
      }
      const exists = Object.values(n.constraints ?? {}).filter((/** @type {any} */ c) => c.type === 'EXISTS').map((/** @type {any} */ c) => n.properties[c.properties[0]].name).sort();
      const wantExists = t.columns.filter((/** @type {any} */ c) => !t.key.includes(c.name) && full(file, c.name)).map((/** @type {any} */ c) => c.property);
      if (t.vectors) wantExists.push(m.tables[t.vectors].property);
      expect('labels and node entries', eq(exists, wantExists.sort()), `${nid}: EXISTS on ${exists}, the columns every row has are ${wantExists}`);
      for (const [shared, s] of Object.entries(m.sharedLabels)) {
        const has = [...(n.labels.optional ?? []), ...(n.labels.implied ?? [])].includes(shared);
        expect('labels and node entries', has === /** @type {any} */ (s).members.includes(t.label), `${nid}: membership of ${shared}`);
      }
    }
    for (const [shared, s] of /** @type {Array<[string, any]>} */ (Object.entries(m.sharedLabels))) {
      const nid = nodeByLabel[shared];
      const n = nodes[nid];
      if (!n) continue;
      expect('labels and node entries', eq(Object.values(n.properties).map((/** @type {any} */ p) => [p.name, p.type]), [[s.key, 'STRING']]), `${nid}: a shared-label entry holds ${s.key} only`);
      expect('labels and node entries', keyOf(nid)?.name === s.key, `${nid}: KEY is not ${s.key}`);
      expect('labels and node entries', !n.labels.optional && !n.labels.implied, `${nid}: a shared-label entry has labels of its own`);
      const kinds = new Set(s.members.map((/** @type {string} */ l) => ((nodes[nodeByLabel[l]]?.labels?.optional ?? []).includes(shared) ? 'optional' : 'implied')));
      expect('labels and node entries', kinds.size === 1, `${shared}: members declare it differently (optional or implied)`);
      for (const l of s.members) {
        const mt = mNodeTables.find(([, t]) => t.label === l)?.[1];
        const k = mt?.columns.find((/** @type {any} */ c) => c.property === s.key);
        expect('labels and node entries', k && k.type === 'STRING', `${shared}: member ${l} has no STRING ${s.key}`);
      }
    }
    return `${plural(mNodeTables.length, 'node table')} and ${plural(Object.keys(m.sharedLabels).length, 'shared label')} are node entries with the manifest's properties, types, keys and vector; EXISTS exactly on the columns every row has; memberships agree`;
  });

  group('relationships', () => {
    const endLabel = (/** @type {any} */ e) => e.sharedLabel ?? e.label;
    const wantSigs = [...new Set(mRelTables.map(([, t]) => `${t.type}|${endLabel(t.from)}|${endLabel(t.to)}`))].sort();
    const gotSigs = Object.values(rels).map((r) => `${r.type}|${labelOf(r.from.node)}|${labelOf(r.to.node)}`).sort();
    expect('relationships', eq(gotSigs, wantSigs), `type and ends differ: document ${gotSigs.filter((s) => !wantSigs.includes(s))}, manifest ${wantSigs.filter((s) => !gotSigs.includes(s))}`);
    expect('relationships', new Set(Object.values(rels).map((r) => r.type)).size === Object.keys(rels).length, 'a relationship type has two entries');
    for (const [rid, r] of Object.entries(rels)) {
      expect('relationships', rid === r.type.toLowerCase().replaceAll('_', '-'), `relationship id ${rid} for ${r.type}`);
      const ts = mRelTables.filter(([, t]) => t.type === r.type);
      if (!ts.length) continue;
      const want = ts[0][1].columns.filter((/** @type {any} */ c) => !c.end).map((/** @type {any} */ c) => [c.property, c.type]);
      for (const [f, t] of ts) expect('relationships', eq(t.columns.filter((/** @type {any} */ c) => !c.end).map((/** @type {any} */ c) => [c.property, c.type]), want), `${rid}: ${f} and the other tables of the type disagree on properties`);
      expect('relationships', eq(Object.values(r.properties ?? {}).map((/** @type {any} */ p) => [p.name, p.type]), want), `${rid}: properties differ from the manifest's`);
      const exists = Object.values(r.constraints ?? {}).filter((/** @type {any} */ c) => c.type === 'EXISTS').map((/** @type {any} */ c) => r.properties[c.properties[0]].name).sort();
      const wantExists = want.map(([p]) => p).filter((/** @type {string} */ p) => ts.every(([f, t]) => full(f, t.columns.find((/** @type {any} */ c) => c.property === p && !c.end).name))).sort();
      expect('relationships', eq(exists, wantExists), `${rid}: EXISTS on ${exists}, the properties every row has are ${wantExists}`);
    }
    return `${plural(Object.keys(rels).length, 'relationship type')}: the manifest's (type, from, to) pairs, shared labels at their ends, properties, and EXISTS exactly on the properties every row of every table has`;
  });

  group('tables', () => {
    const csvFiles = mTables.filter(([, t]) => t.kind !== 'vectors').map(([f]) => f).sort();
    const docFiles = Object.values(tablesDoc).map((/** @type {any} */ t) => t.source).sort();
    expect('tables', eq(docFiles, csvFiles), 'the tables are not exactly the manifest\'s CSV files');
    const tableIdOfFile = Object.fromEntries(Object.entries(tablesDoc).map(([tid, t]) => [t.source, tid]));
    const nodeTableOf = (/** @type {string} */ label) => tableIdOfFile[mNodeTables.find(([, t]) => t.label === label)?.[0] ?? ''];
    const vectors = loading.vectors ?? {};
    for (const [tid, td] of Object.entries(tablesDoc)) {
      const file = td.source;
      const t = m.tables[file];
      if (!t) continue;
      expect('tables', tid === file.replace(/\.csv$/, ''), `table id ${tid} for ${file}`);
      const vcols = vectors[tid] ? [vectors[tid]] : [];
      const want = [...t.columns.map((/** @type {any} */ c) => ({ name: c.name, suggested: c.type, supported: [c.type], nullable: !full(file, c.name) })),
        ...vcols.map((/** @type {any} */ v) => ({ name: v.column, suggested: 'VECTOR<FLOAT32>', supported: ['VECTOR<FLOAT32>'], nullable: false, dimension: v.dimension }))];
      expect('tables', eq(td.columns, want), `${tid}: columns differ from the manifest and the cells (type, nullable)`);
      expect('tables', eq(td.primary_keys, t.key), `${tid}: primary_keys`);
      const fk = td.foreign_keys ?? {};
      if (t.kind === 'node') expect('tables', !td.foreign_keys, `${tid}: a node table with foreign keys`);
      if (t.kind === 'label') expect('tables', eq(fk, { member: { columns: [t.key[0]], references: { table: nodeTableOf(t.member), columns: [t.key[0]] } } }), `${tid}: foreign key to the member table`);
      if (t.kind === 'relationship') {
        for (const e of ['from', 'to']) {
          const col = t.columns.find((/** @type {any} */ c) => c.end === e);
          expect('tables', eq(fk[e], { columns: [col.name], references: { table: nodeTableOf(t[e].label), columns: [t[e].key] } }), `${tid}: foreign key ${e}`);
        }
        expect('tables', Object.keys(fk).length === 2, `${tid}: foreign keys other than from and to`);
      }
    }
    return `${plural(Object.keys(tablesDoc).length, 'table')} are the manifest's CSV files, in columns (CSV order), types, nullability (empty cells exactly where nullable), primary keys and foreign keys`;
  });

  group('vector file', () => {
    const mv = mTables.filter(([, t]) => t.kind === 'vectors');
    const vectors = loading.vectors ?? {};
    expect('vector file', eq(Object.keys(vectors), mv.map(([, t]) => t.rowsOf.replace(/\.csv$/, ''))), 'the vector entries are not the manifest\'s');
    for (const [file, t] of mv) {
      const v = vectors[t.rowsOf.replace(/\.csv$/, '')] ?? {};
      expect('vector file', v.source === file && v.column === t.property && v.dimension === t.dimension && v.encoding === t.encoding, `${file}: ${JSON.stringify(v)} differs from the manifest`);
      expect('vector file', m.tables[t.rowsOf]?.vectors === file, `${file}: the manifest's rowsOf`);
      const bytes = fs.statSync(path.join(T, file)).size;
      expect('vector file', bytes === t.rows * t.dimension * 4 && t.rows === m.tables[t.rowsOf]?.rows, `${file}: ${bytes} bytes for ${t.rows} rows of ${t.dimension}`);
      const b = fs.readFileSync(path.join(T, file));
      const f = new Float32Array(b.buffer, b.byteOffset, b.length / 4);
      expect('vector file', f.every(Number.isFinite), `${file}: a value that is not finite`);
    }
    return `${plural(mv.length, 'file')}: ${mv.map(([f, t]) => `${f} is ${t.rows} rows of ${t.dimension} ${t.encoding} values for the ${t.rowsOf} rows, in the order of the table`).join('; ')}`;
  });

  group('mappings', () => {
    expect('mappings', Array.isArray(mappings), `data_source_mappings.${loading.mapping_set} is not a list`);
    expect('mappings', Object.keys(doc.extensions?.data_source_mappings ?? {}).length === 1, 'more than one mapping list');
    expect('mappings', eq(mappings.map((/** @type {any} */ x) => x.id), Object.keys(tablesDoc)), 'the mapping ids are not the table ids, in table order');
    const pos = Object.fromEntries(mappings.map((/** @type {any} */ x, /** @type {number} */ i) => [x.id, i]));
    const nodeMappingOf = (/** @type {string} */ label) => mappings.find((/** @type {any} */ x) => x.type === 'NODE' && !x.match_label && labelOf(x.node) === label);
    const kebab = (/** @type {string} */ s) => s.replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2').toLowerCase();
    const endLabel = (/** @type {any} */ e) => e.sharedLabel ?? e.label;
    for (const mp of mappings) {
      const td = tablesDoc[mp.table];
      const t = m.tables[td?.source];
      expect('mappings', mp.table === mp.id && t, `${mp.id}: table ${mp.table}`);
      if (!t) continue;
      if (mp.depends_on) expect('mappings', pos[mp.depends_on] < pos[mp.id], `${mp.id}: depends_on ${mp.depends_on} comes later in the list`);
      const colsAll = td.columns.map((/** @type {any} */ c) => c.name);
      if (t.kind === 'node' || t.kind === 'label') {
        expect('mappings', mp.type === 'NODE' && labelOf(mp.node) === t.label && mp.mode === 'MERGE', `${mp.id}: a NODE mapping of ${t.label} in mode MERGE (${mp.type} ${mp.node} ${mp.mode})`);
        const n = nodes[mp.node];
        if (!n) continue;
        expect('mappings', eq(mp.key, [kebab(t.key[0])]) && n.properties[mp.key?.[0]]?.name === t.key[0], `${mp.id}: key ${mp.key}`);
        const want = Object.fromEntries(Object.entries(n.properties).map(([pid, p]) => [pid, { column: /** @type {any} */ (p).name }]));
        expect('mappings', eq(mp.properties, want), `${mp.id}: properties ${JSON.stringify(mp.properties)}`);
        for (const { column } of Object.values(mp.properties ?? {})) expect('mappings', colsAll.includes(column), `${mp.id}: column ${column} is not in the table`);
        if (t.kind === 'label') {
          expect('mappings', mp.match_label === t.member, `${mp.id}: match_label ${mp.match_label}, the member is ${t.member}`);
          expect('mappings', mp.depends_on === nodeMappingOf(t.member)?.id, `${mp.id}: depends_on ${mp.depends_on}`);
        } else expect('mappings', !mp.match_label && !mp.depends_on, `${mp.id}: a plain node mapping with match_label or depends_on`);
      } else {
        const r = rels[mp.relationship];
        expect('mappings', mp.type === 'RELATIONSHIP' && r?.type === t.type && mp.mode === 'CREATE', `${mp.id}: a RELATIONSHIP mapping of ${t.type} in mode CREATE`);
        if (!r) continue;
        for (const e of ['from', 'to']) {
          const col = t.columns.find((/** @type {any} */ c) => c.end === e);
          const want = { label: endLabel(t[e]), properties: { [kebab(col.property)]: { column: col.name } } };
          expect('mappings', eq(mp[`${e}_node`], want), `${mp.id}: ${e}_node ${JSON.stringify(mp[`${e}_node`])}, expected ${JSON.stringify(want)}`);
          expect('mappings', labelOf(r[e].node) === endLabel(t[e]) && keyOf(r[e].node)?.name === col.property, `${mp.id}: the ${e} end's node entry and key`);
          const nm = nodeMappingOf(t[e].label);
          expect('mappings', nm && pos[nm.id] < pos[mp.id], `${mp.id}: the node mapping of its ${e} end comes later`);
          if (t[e].sharedLabel) {
            const mem = mappings.find((/** @type {any} */ x) => x.match_label === t[e].label && labelOf(x.node) === t[e].sharedLabel);
            expect('mappings', mem && pos[mem.id] < pos[mp.id] && mp.depends_on === mem.id, `${mp.id}: the membership mapping ${mem?.id} comes before it and is its depends_on`);
          }
        }
        if (!t.from.sharedLabel && !t.to.sharedLabel) expect('mappings', !mp.depends_on, `${mp.id}: depends_on without a shared-label end`);
        const want = Object.fromEntries(t.columns.filter((/** @type {any} */ c) => !c.end).map((/** @type {any} */ c) => [kebab(c.property), { column: c.name }]));
        expect('mappings', eq(mp.properties ?? {}, want), `${mp.id}: properties`);
        expect('mappings', !mp.key && !mp.match_label, `${mp.id}: key or match_label on a relationship mapping`);
      }
    }
    // each (from, to) pair of a relationship table is unique: CREATE does not duplicate (the load is rebuilt on every visit)
    for (const [file, t] of mRelTables) {
      const [a, b] = ['from', 'to'].map((e) => csv[file].header.indexOf(t.columns.find((/** @type {any} */ c) => c.end === e).name));
      const seen = new Set(csv[file].data.map((r) => `${r[a]}\u0000${r[b]}`));
      expect('mappings', seen.size === csv[file].data.length && !mappings.find((/** @type {any} */ x) => x.table === file.replace(/\.csv$/, ''))?.properties?.[''], `${file}: a (from, to) pair appears twice, so mode CREATE would duplicate it`);
    }
    // the deferred (second phase) mappings are the last ones, and are chunk data
    const d = loading.deferred ?? [];
    expect('mappings', eq(mappings.slice(mappings.length - d.length).map((/** @type {any} */ x) => x.id), d), `the deferred mappings ${d} are not the last of the list`);
    for (const id of d) {
      const t = m.tables[tablesDoc[id]?.source];
      const endIsVectors = t?.kind === 'relationship' && m.tables[mNodeTables.find(([, x]) => x.label === t.to.label)?.[0] ?? '']?.vectors;
      expect('mappings', t && (t.vectors || endIsVectors), `deferred ${id} is not data of the vector-carrying label`);
    }
    return `${plural(mappings.length, 'mapping')}, one per table, in table order, which is a valid load order (nodes, then memberships, then relationships, then the deferred ${d.join(', ')}); depends_on only where an end is a shared label; every relationship table's (from, to) pairs are unique`;
  });

  group('cells', () => {
    const cells = loading.cells ?? {};
    let n = 0;
    /** @type {Record<string, number>} */ const perType = {};
    for (const [tid, td] of Object.entries(tablesDoc)) {
      const data = csv[td.source];
      if (!data) continue;
      for (const col of td.columns) {
        const i = data.header.indexOf(col.name);
        if (i < 0) { expect('cells', loading.vectors?.[tid]?.column === col.name, `${tid}.${col.name} is in no file`); continue; }
        const rule = cells[col.suggested];
        if (!rule) { bad('cells', `no cell rule for ${col.suggested}`); continue; }
        const re = rule.pattern ? new RegExp(rule.pattern) : null;
        for (const r of data.data) {
          const c = r[i];
          if (c === (loading.csv?.missing ?? '')) continue;
          n++;
          perType[col.suggested] = (perType[col.suggested] ?? 0) + 1;
          let ok = true;
          if (col.suggested === 'BOOLEAN') ok = c === rule.true_text || c === rule.false_text;
          else if (col.suggested === 'LIST<STRING>') ok = !c.split(rule.delimiter).some((/** @type {string} */ x) => x === '');
          else if (re && !re.test(c)) ok = false;
          else if (col.suggested === 'POINT') { const g = /** @type {RegExpExecArray} */ (re).exec(c); ok = !!g && Math.abs(Number(g[1])) <= 90 && Math.abs(Number(g[2])) <= 180; }
          else if (col.suggested === 'FLOAT') ok = Number.isFinite(Number(c));
          else if (col.suggested === 'INTEGER') ok = Number.isSafeInteger(Number(c));
          else if (col.suggested === 'DATE') ok = !Number.isNaN(Date.parse(`${c}T00:00:00Z`)) && new Date(`${c}T00:00:00Z`).toISOString().startsWith(c);
          else if (col.suggested === 'ZONED DATETIME') ok = !Number.isNaN(Date.parse(c));
          if (!ok) bad('cells', `${tid}.${col.name}: ${JSON.stringify(c).slice(0, 80)} is not a ${col.suggested}`);
        }
      }
    }
    return `${n} cells parse by their column's type under the document's own cell rules (${Object.entries(perType).sort().map(([t, k]) => `${k} ${t}`).join(', ')})`;
  });

  group('foreign key cells', () => {
    let n = 0;
    for (const [file, t] of mRelTables) {
      for (const e of ['from', 'to']) {
        const nt = mNodeTables.find(([, x]) => x.label === t[e].label)?.[0];
        if (!nt || !csv[nt]) continue;
        const keys = new Set(csv[nt].data.map((r) => r[csv[nt].header.indexOf(t[e].key)]));
        const ci = csv[file].header.indexOf(t.columns.find((/** @type {any} */ c) => c.end === e).name);
        for (const r of csv[file].data) { n++; if (!keys.has(r[ci])) bad('foreign key cells', `${file}: ${e} ${r[ci]} is not in ${nt}`); }
        if (t[e].sharedLabel) {
          const mf = mTables.find(([, x]) => x.kind === 'label' && x.label === t[e].sharedLabel && x.member === t[e].label)?.[0];
          const mk = new Set((mf ? csv[mf].data : []).map((r) => r[0]));
          for (const r of csv[file].data) if (!mk.has(r[ci])) bad('foreign key cells', `${file}: ${e} ${r[ci]} has no ${t[e].sharedLabel} row in ${mf}`);
        }
      }
    }
    for (const [file, t] of mTables.filter(([, x]) => x.kind === 'label')) {
      const nt = mNodeTables.find(([, x]) => x.label === t.member)?.[0];
      if (!nt) continue;
      const keys = new Set(csv[nt].data.map((r) => r[csv[nt].header.indexOf(t.key[0])]));
      for (const r of csv[file].data) { n++; if (!keys.has(r[0])) bad('foreign key cells', `${file}: ${r[0]} is not in ${nt}`); }
    }
    return `${n} cells of relationship and label tables name a row that exists (and, at a shared-label end, one in the label's member table)`;
  });
}

// ---- what the document holds ------------------------------------------------------------------------

L.push('', '## What the document holds');
{
  const nodeList = Object.entries(nodes);
  const relList = Object.entries(rels);
  /** @type {Array<{kind: string, id: string, el: any}>} */
  const props = [];
  for (const [id, n] of nodeList) for (const [pid, p] of Object.entries(n.properties ?? {})) props.push({ kind: 'node property', id: `${id}.${pid}`, el: p });
  for (const [id, r] of relList) for (const [pid, p] of Object.entries(r.properties ?? {})) props.push({ kind: 'relationship property', id: `${id}.${pid}`, el: p });
  const constraints = [...nodeList, ...relList].flatMap(([, h]) => Object.values(h.constraints ?? {}).map((/** @type {any} */ c) => c.type));
  const nodeIndexes = nodeList.flatMap(([, n]) => Object.values(n.extensions?.indexes ?? {}).map((/** @type {any} */ i) => i.type));
  const relIndexes = relList.flatMap(([, r]) => Object.values(r.extensions?.indexes ?? {}).map((/** @type {any} */ i) => i.type));
  const tables = Object.keys(doc.extensions?.data_source_tables ?? {});
  const mappings = doc.extensions?.data_source_mappings?.[loading.mapping_set] ?? [];
  L.push(`${plural(nodeList.length, 'node')}, ${plural(relList.length, 'relationship')}, ${plural(props.length, 'property', 'properties')} (${props.filter((p) => p.kind === 'node property').length} on nodes, ${props.filter((p) => p.kind === 'relationship property').length} on relationships)`);
  L.push(`property types: ${tally(props.map((p) => String(p.el.type)))}`);
  L.push(`constraints: ${plural(constraints.length, 'constraint')}: ${tally(constraints)}`);
  L.push(`indexes: ${plural(nodeIndexes.length + relIndexes.length, 'index', 'indexes')}: ${tally([...nodeIndexes, ...relIndexes])}${relIndexes.length ? ` (${relIndexes.length} on relationships)` : ''}`);
  L.push(`labels: ${nodeList.filter(([, n]) => n.labels?.optional?.length).map(([id, n]) => `${id} optional ${n.labels.optional}`).concat(nodeList.filter(([, n]) => n.labels?.implied?.length).map(([id, n]) => `${id} implied ${n.labels.implied}`)).join('; ') || 'no shared labels'}`);
  L.push(`tables ${tables.length}, mappings ${mappings.length}${mappings.length ? ` (${tally(mappings.map((/** @type {any} */ x) => `${x.type} ${x.match_label ? 'membership' : x.mode}`))})` : ''}, deferred ${(loading.deferred ?? []).length}`);
  L.push('', 'meaning (what the specification has fields for):');
  const nonEmpty = (/** @type {any} */ s) => typeof s === 'string' && s.trim() !== '';
  const layer = (/** @type {string} */ name, /** @type {Array<{kind: string, el: any}>} */ els, /** @type {(el: any) => boolean} */ has, /** @type {((el: any) => number)|null} */ amount = null) => {
    const kinds = ['node', 'relationship', 'node property', 'relationship property'];
    const parts = kinds.map((k) => { const of = els.filter((e) => e.kind === k); return `${of.filter((e) => has(e.el)).length}/${of.length} ${k === 'node' ? 'nodes' : k === 'relationship' ? 'relationships' : k === 'node property' ? 'node properties' : 'relationship properties'}`; });
    const total = amount ? els.filter((e) => has(e.el)).reduce((s, e) => s + amount(e.el), 0) : 0;
    L.push(`  ${name.padEnd(14)} ${parts.join(', ')}${amount ? ` (${total} in all)` : ''}`);
  };
  const els = [...nodeList.map(([id, el]) => ({ kind: 'node', id, el })), ...relList.map(([id, el]) => ({ kind: 'relationship', id, el })), ...props];
  const lengths = els.filter((e) => nonEmpty(e.el.description)).map((e) => e.el.description.length);
  layer('descriptions', els, (el) => nonEmpty(el.description));
  L.push(`                 longest ${lengths.length ? Math.max(...lengths) : 0} characters (1024 allowed)`);
  layer('aliases', els, (el) => Array.isArray(el.aliases) && el.aliases.length > 0, (el) => el.aliases.length);
  layer('references', els, (el) => nonEmpty(el.reference));
  layer('one_of', els, (el) => Array.isArray(el.one_of), (el) => el.one_of.length);
  layer('patterns', els, (el) => nonEmpty(el.pattern));
  const ends = relList.flatMap(([id, r]) => ['from', 'to'].map((e) => ({ id: `${id}.${e}`, end: r[e] })));
  const counted = ends.filter((e) => e.end?.count !== undefined && e.end.count !== null).length;
  const bounded = ends.filter((e) => e.end?.min_count !== undefined || e.end?.max_count !== undefined).length;
  L.push(`  ${'end counts'.padEnd(14)} ${plural(counted, 'end')} with count, ${bounded} with min_count or max_count, of ${ends.length} ends`);
  // the repository's own layers: extensions.custom.relate-examples at any level
  /** @type {Map<string, {where: number, entries: number}>} */ const customKeys = new Map();
  const visit = (/** @type {string} */ level, /** @type {any} */ el) => {
    for (const [k, v] of Object.entries(own(el))) {
      if (level === 'document' && k === 'loading') continue;
      const key = `${level}.${k}`;
      const d = customKeys.get(key) ?? { where: 0, entries: 0 };
      d.where++;
      d.entries += Array.isArray(v) ? v.length : v && typeof v === 'object' ? Object.keys(v).length : 1;
      customKeys.set(key, d);
    }
  };
  visit('document', doc);
  for (const [, n] of nodeList) { visit('node', n); for (const p of Object.values(n.properties ?? {})) visit('property', p); }
  for (const [, r] of relList) { visit('relationship', r); for (const p of Object.values(r.properties ?? {})) visit('property', p); }
  const entriesOf = (/** @type {string[]} */ names) => [...customKeys.entries()].filter(([k]) => names.includes(k.slice(k.indexOf('.') + 1))).reduce((s, [, d]) => s + d.entries, 0);
  for (const [name, keys] of Object.entries(LAYERS)) L.push(`  ${name.padEnd(14)} ${plural(entriesOf(keys), 'entry', 'entries')} (extensions.custom.${NS}.${keys.join(' | ')})`);
  L.push(`  extensions.custom.${NS}, other than loading: ${customKeys.size ? [...customKeys.entries()].sort().map(([k, d]) => `${k} on ${d.where} (${plural(d.entries, 'entry', 'entries')})`).join('; ') : 'nothing'}`);
}

// ---- the SDK behaviours the document is written around (NOTES Y4, Y7, Y11) -------------------------------

L.push('', '## The SDK behaviours the document is written around (NOTES.md)');
{
  /** @param {string} row @param {boolean} ok @param {string} what */
  const probe = (row, ok, what) => {
    if (!ok) pin(`${row} changed: ${what}`);
    L.push(`${ok ? 'ok' : 'CHANGED'}  ${row}  ${what}`);
  };
  // Y4 runs on a small fixture of its own, so a problem in the document itself cannot pass for an SDK change.
  const fixture = (/** @type {string} */ matchLabel, /** @type {string} */ column) => ({
    schema: SCHEMA_URL, version: '1.0.0', id: 'probe', name: 'probe',
    nodes: { a: { labels: { identifier: 'A' }, properties: { id: { type: 'STRING', name: 'id', key: true }, x: { type: 'STRING', name: 'x' } } } },
    relationships: {},
    extensions: {
      data_source_tables: { t: { source: 't.csv', columns: [{ name: 'id', suggested: 'STRING', supported: ['STRING'], nullable: false }, { name: 'x', suggested: 'STRING', supported: ['STRING'], nullable: true }], primary_keys: ['id'] } },
      data_source_mappings: { load: [
        { id: 'a', type: 'NODE', node: 'a', table: 't', mode: 'MERGE', key: ['id'], properties: { id: { column: 'id' }, x: { column: column } } },
        { id: 'a-member', type: 'NODE', node: 'a', table: 't', mode: 'MERGE', key: ['id'], depends_on: 'a', properties: { id: { column: 'id' } }, ...(matchLabel ? { match_label: matchLabel } : {}) },
      ] },
    },
  });
  {
    const issuesOf = (/** @type {any} */ f) => ogs.validate(f, ['mappable', ...IMPORT_SETS]).issues.map((/** @type {any} */ i) => i.code);
    const control = issuesOf(fixture('A', 'x'));
    const probed = issuesOf(fixture('NoSuchLabel', 'no-such-column'));
    if (control.length) pin(`Y4's own fixture (a valid mapping set) reports ${control.join(', ')}; the probe cannot say anything`);
    probe('Y4', control.length === 0 && probed.length === 0, `on a fixture of its own (clean as written: ${control.length ? control.join(', ') : 'nothing reported'}), a membership mapping's match_label set to a label no node has, and a mapping column its table lacks: mappable and structuredImport report ${probed.length ? probed.join(', ') : 'nothing'}`);
  }
  const tiny = (/** @type {Record<string, any>} */ extra) => ({ schema: SCHEMA_URL, version: '1.0.0', id: 'probe', nodes: { a: { labels: { identifier: 'A' }, ...extra } } });
  let y7 = 'decoded';
  try {
    GraphSpec.Yaml.decodeFromString(GraphSpec.Yaml.encodeToString(ogs.decode(tiny({ properties: { x: { type: 'POINT', name: 'x', description: 'longitude: -122.3' } } }))));
  } catch (e) {
    y7 = `refused: ${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}`;
  }
  probe('Y7', y7.startsWith('refused'), `a property description holding ': -' (the SDK writes a property as a one-line flow map), through the SDK's YAML and back: ${y7}`);
  let y11 = 'decoded';
  try {
    ogs.decode(tiny({ extensions: { custom: { 'relate-examples': { missing: null } } } }));
  } catch (e) {
    y11 = String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
  }
  probe('Y11', y11.includes('Custom values cannot be null'), `a null in extensions.custom: ${y11}`);
  /** @type {string[]} */ const colon = [];
  const walk = (/** @type {any} */ v, /** @type {string} */ at) => {
    if (typeof v === 'string') { if (v.includes(': -')) colon.push(at); } else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
  };
  walk(doc, '');
  probe('Y7', colon.length === 0, `no string of the document holds ': -'${colon.length ? ` (${colon.join(', ')} do)` : ''}`);
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'document.txt'), `${L.join('\n')}\n`);
process.exitCode = failed ? 1 : 0;
