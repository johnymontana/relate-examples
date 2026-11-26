#!/usr/bin/env node
// @ts-check
/**
 * harness/introspect.mjs: data/companies.schema.json, the companies store described by nothing but
 * the store itself (NOTES D15). From the example's directory:
 *
 *   node harness/introspect.mjs [--out DIR]           write data/companies.schema.json
 *   node harness/introspect.mjs --check [--out DIR]   compare it with the committed file instead
 * Both write DIR/introspect.txt (default: out/).
 *
 * The store is built from data/companies.ontology.yaml, as the page builds it. The schema document
 * is then made from the engine's catalogue alone (SHOW CURRENT GRAPH TYPE, SHOW CONSTRAINTS, SHOW
 * INDEXES; NOTES P21): labels, relationship types and their ends, property names and types, keys,
 * the NOT NULL the graph type enforces, and indexes with the options the engine reports. Nothing is
 * read from the curated document to make it. It is checked against the data (every label, type and
 * property that occurs is in it, with the type that occurs, and nothing else), built as plain JSON
 * with sorted ids and re-encoded through the SDK (its editor is not used: Y9), and must be valid
 * under the JSON Schema and the SDK's sets.
 *
 * Then the report pins that the curated document has exactly the same structure, and counts what
 * the curated document adds, by layer: that difference is what the example is about.
 * A check that fails prints `PIN: the schema document: <what>` on stderr; the run exits 1 after
 * writing the report.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import Ajv2020 from 'ajv/dist/2020.js';
import { IMPORT_SETS, SCHEMA_URL, VALIDATION_SETS } from '../../../lib/ogs.mjs';
import { constraintsOf, labelOf, nameOf } from '../web/conformance.js';
import { buildStore, EX, kebab, ogs, openDocument, RELATE, SCHEMA_DOCUMENT, sdk } from './companies.mjs';

let out = path.join(EX, 'out');
let check = false;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else if (process.argv[i] === '--check') check = true;
  else throw new Error(`introspect.mjs: unknown argument ${process.argv[i]}\nusage: node harness/introspect.mjs [--check] [--out DIR]`);
}

let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: the schema document: ${what}\n`);
};
const yes = (/** @type {boolean} */ ok, /** @type {string} */ what) => { if (!ok) pin(what); return ok ? 'yes' : 'NO'; };
const byBytes = (/** @type {string} */ a, /** @type {string} */ b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sorted = (/** @type {Iterable<string>} */ xs) => [...xs].sort(byBytes);

class IntrospectError extends Error {}

// ---- the catalogue ---------------------------------------------------------------------------------

/** The engine's spelling of a property type -> the specification's type and dimension. @param {string} t */
function specType(t) {
  const v = /^VECTOR<([A-Z0-9]+) NOT NULL>\((\d+)\)$/.exec(t);
  if (v) return { type: `VECTOR<${v[1]}>`, dimension: Number(v[2]) };
  const l = /^LIST<(.+) NOT NULL>$/.exec(t);
  if (l) return { type: `LIST<${l[1]}>` };
  if (/^[A-Z][A-Z ]*$/.test(t)) return { type: t };
  throw new IntrospectError(`a property type the specification has no spelling for: ${t}`);
}

/**
 * Everything the engine says about the store's schema, as plain records.
 * @param {(s: string) => Array<Record<string, any>>} query
 */
function catalogue(query) {
  const spec = /** @type {string} */ (query('SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s')[0].s);
  const constraints = query('SHOW CONSTRAINTS YIELD name, type, entityType, labelsOrTypes, properties, propertyType, enforcedLabel, classification RETURN name, type, entityType, labelsOrTypes, properties, propertyType, enforcedLabel, classification');
  const indexes = query("SHOW INDEXES YIELD name, type, entityType, labelsOrTypes, properties, options, owningConstraint WHERE type <> 'LOOKUP' RETURN name, type, entityType, labelsOrTypes, properties, options, owningConstraint");
  /** The graph type's own elements: node types, and relationship types with their ends. */
  const nodeTypes = new Set();
  /** @type {Map<string, {from: string, to: string}>} */
  const relTypes = new Map();
  for (const raw of spec.split('\n').slice(1, -1)) {
    const line = raw.trim().replace(/,$/, '');
    if (line.startsWith('CONSTRAINT ')) continue;
    const r = /^\(:`([^`]+)` =>\)-\[:`([^`]+)` =>.*\]->\(:`([^`]+)` =>\)$/.exec(line);
    const n = /^\(:`([^`]+)` =>(?: \{.*\})?\)$/.exec(line);
    if (r) relTypes.set(r[2], { from: r[1], to: r[3] });
    else if (n) nodeTypes.add(n[1]);
    else throw new IntrospectError(`a graph type element this harness does not read: ${line}`);
  }
  return { spec, constraints, indexes, nodeTypes, relTypes };
}

/**
 * The schema document, from the catalogue alone: plain JSON, ids by the document convention
 * (kebab-case of the database name), every map in byte order of its keys (the SDK keeps input
 * order: Y8).
 * @param {ReturnType<typeof catalogue>} cat
 */
function introspect(cat) {
  /** @type {Map<string, {props: Map<string, any>, notNull: Set<string>, keys: Array<{name: string, props: string[], type: 'KEY'|'UNIQUE'}>, indexes: any[]}>} */
  const nodes = new Map([...cat.nodeTypes].map((l) => [l, { props: new Map(), notNull: new Set(), keys: [], indexes: [] }]));
  /** @type {Map<string, {from?: string, to?: string, props: Map<string, any>, notNull: Set<string>}>} */
  const rels = new Map();
  const node = (/** @type {string} */ l) => {
    const n = nodes.get(l);
    if (!n) throw new IntrospectError(`a constraint on :${l}, which is no node type of the graph type`);
    return n;
  };
  const rel = (/** @type {string} */ t) => {
    if (!rels.has(t)) rels.set(t, { props: new Map(), notNull: new Set() });
    return /** @type {any} */ (rels.get(t));
  };
  for (const c of cat.constraints) {
    const [on] = c.labelsOrTypes;
    switch (c.type) {
      case 'NODE_PROPERTY_TYPE': node(on).props.set(c.properties[0], specType(c.propertyType)); break;
      case 'NODE_PROPERTY_EXISTENCE': node(on).notNull.add(c.properties[0]); break;
      case 'NODE_KEY': node(on).keys.push({ name: c.name, props: c.properties, type: 'KEY' }); break;
      case 'NODE_PROPERTY_UNIQUENESS': node(on).keys.push({ name: c.name, props: c.properties, type: 'UNIQUE' }); break;
      case 'RELATIONSHIP_SOURCE_LABEL': rel(on).from = c.enforcedLabel; break;
      case 'RELATIONSHIP_TARGET_LABEL': rel(on).to = c.enforcedLabel; break;
      case 'RELATIONSHIP_PROPERTY_TYPE': rel(on).props.set(c.properties[0], specType(c.propertyType)); break;
      case 'RELATIONSHIP_PROPERTY_EXISTENCE': rel(on).notNull.add(c.properties[0]); break;
      default: throw new IntrospectError(`a constraint type this harness has not seen on ${RELATE}: ${c.type} (${c.name})`);
    }
  }
  for (const x of cat.indexes) {
    if (x.owningConstraint) continue; // a KEY's or UNIQUE's own index (P14): the constraint says it
    if (x.entityType !== 'NODE') throw new IntrospectError(`a relationship index, which this harness has not seen on ${RELATE}: ${x.name}`);
    node(x.labelsOrTypes[0]).indexes.push(x);
  }

  const ids = new Map();
  const idOf = (/** @type {string} */ kind, /** @type {string} */ name) => {
    const id = kebab(name);
    const seen = ids.get(`${kind}:${id}`);
    if (seen && seen !== name) throw new IntrospectError(`${seen} and ${name} would share the ${kind} id ${id}`);
    ids.set(`${kind}:${id}`, name);
    return id;
  };
  /** @param {Map<string, any>} props @param {string} holder */
  const properties = (props, holder) => Object.fromEntries(sorted(props.keys()).map((n) => [idOf(`${holder} property`, n), { name: n, ...props.get(n) }]));

  /** @type {Record<string, any>} */
  const outNodes = {};
  for (const l of sorted(nodes.keys())) {
    const n = /** @type {any} */ (nodes.get(l));
    const nid = idOf('node', l);
    const pid = (/** @type {string} */ p) => {
      if (!n.props.has(p)) throw new IntrospectError(`:${l} has a constraint or index on ${p}, which its node type does not declare`);
      return kebab(p);
    };
    /** @type {Record<string, any>} */
    const constraints = {};
    for (const k of [...n.keys].sort((a, b) => byBytes(a.name, b.name))) constraints[idOf('constraint', k.name)] = { type: k.type, properties: k.props.map(pid), name: k.name };
    const keyed = new Set(n.keys.filter((/** @type {any} */ k) => k.type === 'KEY' && k.props.length === 1).map((/** @type {any} */ k) => k.props[0]));
    // NOT NULL on a property a single-property KEY covers is the KEY's own (wellConstrained: Y6)
    for (const p of sorted(n.notNull)) if (!keyed.has(p)) constraints[`${nid}-${pid(p)}-exists`] = { type: 'EXISTS', properties: [pid(p)] };
    /** @type {Record<string, any>} */
    const indexes = {};
    for (const x of [...n.indexes].sort((a, b) => byBytes(a.name, b.name))) {
      const config = x.options?.indexConfig ?? {};
      const options = Object.keys(config).length ? { type: x.type, ...Object.fromEntries(sorted(Object.keys(config)).map((k) => [k, config[k]])) } : undefined;
      indexes[idOf('index', x.name)] = { type: x.type, labels: [l], properties: x.properties.map(pid), name: x.name, ...(options ? { options } : {}) };
    }
    outNodes[nid] = {
      labels: { identifier: l },
      properties: properties(n.props, l),
      ...(Object.keys(constraints).length ? { constraints } : {}),
      ...(Object.keys(indexes).length ? { extensions: { indexes } } : {}),
    };
  }
  /** @type {Record<string, any>} */
  const outRels = {};
  for (const t of sorted(rels.keys())) {
    const r = /** @type {any} */ (rels.get(t));
    if (!r.from || !r.to) throw new IntrospectError(`[:${t}] has no ${r.from ? 'target' : 'source'} label in the catalogue`);
    const rid = idOf('relationship', t);
    /** @type {Record<string, any>} */
    const constraints = {};
    for (const p of sorted(r.notNull)) constraints[`${rid}-${kebab(p)}-exists`] = { type: 'EXISTS', properties: [kebab(p)] };
    outRels[rid] = {
      type: t,
      from: { node: kebab(r.from) },
      to: { node: kebab(r.to) },
      ...(r.props.size ? { properties: properties(r.props, t) } : {}),
      ...(Object.keys(constraints).length ? { constraints } : {}),
    };
  }
  return { schema: SCHEMA_URL, version: '1.0.0', id: 'companies-schema', name: 'Companies schema', nodes: outNodes, relationships: outRels };
}

// ---- the two documents, compared -------------------------------------------------------------------

/** A property's type as one token, the dimension included. @param {any} p */
const typeText = (p) => `${p?.type}${p?.dimension ? `(${p.dimension})` : ''}`;

/**
 * A document's structure as lines, by database names (never ids), so two documents compare as sets.
 * @param {any} doc
 */
function structure(doc) {
  /** @type {string[]} */ const lines = [];
  for (const n of Object.values(doc.nodes ?? {})) {
    const L = labelOf(n);
    const props = n.properties ?? {};
    const names = (/** @type {string[]} */ pids) => pids.map((p) => nameOf(p, props[p])).join(', ');
    lines.push(`node (:${L})`);
    for (const [pid, p] of Object.entries(props)) lines.push(`property (:${L}).${nameOf(pid, p)} :: ${typeText(p)}`);
    // a PROPERTY_TYPE constraint names no type of its own: it restates its property's, so it is no structure
    for (const c of constraintsOf(n)) if (c.type !== 'PROPERTY_TYPE') lines.push(`${c.type} (:${L}) (${names(c.properties)})${c.type === 'EXISTS' ? '' : ` ${n.constraints?.[c.id]?.name ?? ''}`}`);
    for (const x of Object.values(n.extensions?.indexes ?? {})) lines.push(`index ${x.type} (:${(x.labels ?? []).join(':')}) (${names(x.properties ?? [])}) ${x.name ?? ''}`);
  }
  for (const r of Object.values(doc.relationships ?? {})) {
    const props = r.properties ?? {};
    lines.push(`relationship (:${labelOf(doc.nodes[r.from.node])})-[:${r.type}]->(:${labelOf(doc.nodes[r.to.node])})`);
    for (const [pid, p] of Object.entries(props)) lines.push(`property [:${r.type}].${nameOf(pid, p)} :: ${typeText(p)}`);
    for (const c of constraintsOf(r)) lines.push(`${c.type} [:${r.type}] (${c.properties.map((p) => nameOf(p, props[p])).join(', ')})`);
  }
  return new Set(lines);
}

/** The ids a document gives its elements, as lines. @param {any} doc */
function idLines(doc) {
  /** @type {string[]} */ const lines = [];
  for (const [nid, n] of Object.entries(doc.nodes ?? {})) {
    lines.push(`node ${nid} (:${labelOf(n)})`);
    for (const [pid, p] of Object.entries(n.properties ?? {})) lines.push(`property ${nid}.${pid} (${nameOf(pid, p)})`);
    for (const c of constraintsOf(n)) if (c.type !== 'PROPERTY_TYPE') lines.push(`constraint ${nid}.${c.id}`);
    for (const xid of Object.keys(n.extensions?.indexes ?? {})) lines.push(`index ${nid}.${xid}`);
  }
  for (const [rid, r] of Object.entries(doc.relationships ?? {})) {
    lines.push(`relationship ${rid} [:${r.type}]`);
    for (const [pid, p] of Object.entries(r.properties ?? {})) lines.push(`property ${rid}.${pid} (${nameOf(pid, p)})`);
    for (const c of constraintsOf(r)) lines.push(`constraint ${rid}.${c.id}`);
  }
  return new Set(lines);
}

/**
 * What a document says beyond its structure, by layer: [layer, elements, items].
 * @param {any} doc
 * @returns {Array<[string, number, number]>}
 */
function layers(doc) {
  const nodes = Object.values(doc.nodes ?? {});
  const rels = Object.values(doc.relationships ?? {});
  const props = [...nodes, ...rels].flatMap((h) => Object.values(h.properties ?? {}));
  const elements = [...nodes, ...rels, ...props];
  const ends = rels.flatMap((r) => [r.from, r.to]);
  const own = doc.extensions?.custom?.['relate-examples'] ?? {};
  const tables = Object.values(doc.extensions?.data_source_tables ?? {});
  const mappings = Object.values(doc.extensions?.data_source_mappings ?? {}).flat();
  const count = (/** @type {any[]} */ xs, /** @type {(x: any) => number} */ f) => xs.reduce((a, x) => a + f(x), 0);
  const ptypes = [...nodes, ...rels].flatMap((h) => constraintsOf(h).filter((c) => c.type === 'PROPERTY_TYPE'));
  /** custom data anywhere but the document's relate-examples keys listed below */
  let elsewhere = 0;
  for (const e of [...elements, ...nodes.map((n) => n.labels), ...nodes.flatMap((n) => Object.values(n.constraints ?? {})), ...rels.flatMap((r) => Object.values(r.constraints ?? {}))]) if (e?.extensions?.custom || e?.custom) elsewhere++;
  const known = new Set(['loading', 'guidance', 'vocabulary', 'ranges', 'cookbook']);
  const otherKeys = Object.keys(own).filter((k) => !known.has(k));
  return [
    ['document description', doc.description ? 1 : 0, doc.description ? doc.description.length : 0],
    ['descriptions (nodes, relationships, properties; characters)', elements.filter((e) => e.description).length, count(elements, (e) => e.description?.length ?? 0)],
    ['aliases (elements; aliases)', elements.filter((e) => e.aliases?.length).length, count(elements, (e) => e.aliases?.length ?? 0)],
    ['references', elements.filter((e) => e.reference).length, elements.filter((e) => e.reference).length],
    ['one_of (properties; values)', props.filter((p) => p.one_of).length, count(props, (p) => p.one_of?.length ?? 0)],
    ['patterns', props.filter((p) => p.pattern).length, props.filter((p) => p.pattern).length],
    ['relationship end counts (relationships; ends)', rels.filter((r) => [r.from, r.to].some((e) => e.count !== undefined || e.min_count !== undefined || e.max_count !== undefined)).length, ends.filter((e) => e.count !== undefined || e.min_count !== undefined || e.max_count !== undefined).length],
    ['shared labels: labels.optional and labels.implied (nodes; labels)', nodes.filter((n) => n.labels?.optional?.length || n.labels?.implied?.length).length, count(nodes, (n) => (n.labels?.optional?.length ?? 0) + (n.labels?.implied?.length ?? 0))],
    ['PROPERTY_TYPE constraints, each restating its property\'s type', ptypes.length, ptypes.length],
    ['display: position and colour (nodes)', nodes.filter((n) => n.extensions?.display).length, nodes.filter((n) => n.extensions?.display).length],
    ['tables (tables; columns)', tables.length, count(tables, (t) => t.columns?.length ?? 0)],
    ['mappings', mappings.length, mappings.length],
    ['custom: loading (the CSV dialect, cell rules, the vector file, the deferred mappings)', own.loading ? 1 : 0, own.loading ? Object.keys(own.loading).length : 0],
    ['custom: guidance (rules; elements named)', own.guidance?.length ?? 0, count(own.guidance ?? [], (g) => g.elements?.length ?? 0)],
    ['custom: vocabulary (entries; values explained)', own.vocabulary?.length ?? 0, count(own.vocabulary ?? [], (v) => (Array.isArray(v.values) ? v.values.length : Object.keys(v.values ?? {}).length))],
    ['custom: ranges (bounds and units)', own.ranges?.length ?? 0, own.ranges?.length ?? 0],
    ['custom: cookbook (worked queries; elements used)', own.cookbook?.length ?? 0, count(own.cookbook ?? [], (c) => c.uses?.length ?? 0)],
    ['custom: anything else', otherKeys.length + elsewhere, otherKeys.length + elsewhere],
  ];
}

// ---- main ------------------------------------------------------------------------------------------

const { doc: curated, file } = openDocument();
const L = ['# The companies store, introspected (harness/introspect.mjs): data/companies.schema.json', ''];
L.push(`the store: built from ${path.relative(EX, file)} on Relate ${RELATE} WASM; the schema document is read from the engine's catalogue alone`);

const store = await buildStore(curated, file);
const cat = catalogue(store.query);
/** @type {Record<string, any>} */
let plain;
try {
  plain = introspect(cat);
} catch (e) {
  if (!(e instanceof IntrospectError)) throw e;
  pin(e.message);
  plain = { schema: SCHEMA_URL, version: '1.0.0', id: 'companies-schema', nodes: {}, relationships: {} };
}

// the catalogue's two views agree: the graph type's elements, and SHOW CONSTRAINTS
{
  L.push('', '## The catalogue');
  const tally = (/** @type {string[]} */ xs) => sorted(new Set(xs)).map((t) => `${t} ${xs.filter((x) => x === t).length}`).join(', ');
  L.push(`SHOW CURRENT GRAPH TYPE: ${cat.nodeTypes.size} node types, ${cat.relTypes.size} relationship types`);
  L.push(`SHOW CONSTRAINTS: ${tally(cat.constraints.map((c) => `${c.type} (${c.classification})`))}`);
  L.push(`SHOW INDEXES (not LOOKUP): ${tally(cat.indexes.map((x) => (x.owningConstraint ? `${x.type} owned by a KEY` : x.type)))}`);
  const ends = [...cat.relTypes].every(([t, e]) => plain.relationships[kebab(t)]?.from.node === kebab(e.from) && plain.relationships[kebab(t)]?.to.node === kebab(e.to));
  L.push(`the graph type's relationship ends are the source and target label constraints: ${yes(ends && cat.relTypes.size === Object.keys(plain.relationships).length, 'the graph type and SHOW CONSTRAINTS disagree on relationship ends')}`);
}

// ---- the data, against the schema document
{
  L.push('', '## The data, against the schema document');
  /** @type {Map<string, Map<string, string>>} label -> name -> type text */
  const declared = new Map(Object.values(plain.nodes).map((n) => [n.labels.identifier, new Map(Object.values(n.properties).map((p) => [p.name, typeText(p)]))]));
  const combos = store.query('MATCH (n) RETURN labels(n) AS ls, count(*) AS n').map((r) => ({ ls: sorted(r.ls), n: r.n })).sort((a, b) => byBytes(a.ls.join(':'), b.ls.join(':')));
  const seen = new Set(combos.flatMap((c) => c.ls));
  L.push(`labels on nodes: ${seen.size}; each a node type, and each node type on some node: ${yes(sorted(seen).join() === sorted(declared.keys()).join(), 'the labels in the data are not the node types')}`);
  L.push(`label combinations in the data (the catalogue has no rule between labels; the curated document states one): ${combos.map((c) => `:${c.ls.join(':')} ${c.n}`).join(', ')}`);
  const keys = store.query('MATCH (n) UNWIND keys(n) AS k RETURN labels(n) AS ls, k, count(*) AS n');
  const undeclared = keys.filter((r) => !r.ls.some((/** @type {string} */ l) => declared.get(l)?.has(r.k))).map((r) => `:${sorted(r.ls).join(':')}.${r.k}`);
  const unused = [...declared].flatMap(([l, ps]) => [...ps.keys()].filter((p) => !keys.some((r) => r.ls.includes(l) && r.k === p)).map((p) => `:${l}.${p}`));
  L.push(`node properties in the data: each declared on one of its node's labels: ${yes(!undeclared.length, `undeclared node properties: ${undeclared.join(', ')}`)}; each declared one occurs: ${yes(!unused.length, `declared node properties that never occur: ${unused.join(', ')}`)}`);
  /** @type {string[]} */ const wrong = [];
  for (const [l, ps] of declared) {
    for (const [p, t] of ps) {
      const got = store.query(`MATCH (n:\`${l}\`) WHERE n.\`${p}\` IS NOT NULL RETURN DISTINCT valueType(n.\`${p}\`) AS t`).map((r) => r.t.replace(/ NOT NULL/g, '').replace(/^(VECTOR<\w+>)\((\d+)\)$/, '$1($2)'));
      if (got.length !== 1 || got[0] !== t) wrong.push(`:${l}.${p} is ${t}, the data has ${got.join(' and ')}`);
    }
  }
  L.push(`each node property's values have its declared type, and only that: ${yes(!wrong.length, `types differ: ${wrong.join('; ')}`)}`);
  const rels = store.query('MATCH (a)-[r]->(b) RETURN type(r) AS t, labels(a) AS la, labels(b) AS lb, count(*) AS n');
  const relDecl = new Map(Object.values(plain.relationships).map((r) => [r.type, { from: plain.nodes[r.from.node].labels.identifier, to: plain.nodes[r.to.node].labels.identifier, props: new Map(Object.values(r.properties ?? {}).map((p) => [p.name, typeText(p)])) }]));
  const badEnds = rels.filter((r) => !relDecl.has(r.t) || !r.la.includes(relDecl.get(r.t)?.from) || !r.lb.includes(relDecl.get(r.t)?.to)).map((r) => `(:${r.la.join(':')})-[:${r.t}]->(:${r.lb.join(':')})`);
  const relSeen = new Set(rels.map((r) => r.t));
  L.push(`relationship types in the data: ${relSeen.size}; each declared, from and to its declared labels: ${yes(!badEnds.length, `relationships off their declared ends: ${badEnds.join(', ')}`)}; each declared one occurs: ${yes(relSeen.size === relDecl.size, 'a declared relationship type never occurs')}`);
  const rkeys = store.query('MATCH ()-[r]->() UNWIND keys(r) AS k RETURN type(r) AS t, k, count(*) AS n');
  const rUndeclared = rkeys.filter((r) => !relDecl.get(r.t)?.props.has(r.k)).map((r) => `[:${r.t}].${r.k}`);
  const rUnused = [...relDecl].flatMap(([t, d]) => [...d.props.keys()].filter((p) => !rkeys.some((r) => r.t === t && r.k === p)).map((p) => `[:${t}].${p}`));
  const rWrong = [];
  for (const [t, d] of relDecl) {
    for (const [p, ty] of d.props) {
      const got = store.query(`MATCH ()-[r:\`${t}\`]->() WHERE r.\`${p}\` IS NOT NULL RETURN DISTINCT valueType(r.\`${p}\`) AS t`).map((r) => r.t.replace(/ NOT NULL/g, ''));
      if (got.length !== 1 || got[0] !== ty) rWrong.push(`[:${t}].${p}`);
    }
  }
  L.push(`relationship properties: each declared: ${yes(!rUndeclared.length, `undeclared: ${rUndeclared.join(', ')}`)}; each occurs: ${yes(!rUnused.length, `never occur: ${rUnused.join(', ')}`)}; each of its declared type: ${yes(!rWrong.length, `types differ: ${rWrong.join(', ')}`)}`);
}
store.free();

// ---- the SDK: encoding, the JSON Schema, the sets
let text = '';
{
  L.push('', `## The document, through the SDK (@neo4j/ontology-graph-spec ${ogs.sdkVersion})`);
  const sdkJson = ogs.encode(plain, 'json');
  text = `${JSON.stringify(JSON.parse(sdkJson), null, 2)}\n`;
  const back = ogs.encode(JSON.parse(text), 'json');
  L.push(`plain JSON, decoded and re-encoded by the SDK (GraphSpec.Json): ${sdkJson.length} characters; written indented: ${text.length} bytes`);
  L.push(`the file decodes to the same model (the SDK's JSON of it is the same): ${yes(back === sdkJson, 'the written file does not decode to the model it came from')}`);
  const schema = JSON.parse(fs.readFileSync(path.join(EX, 'data/ontology-spec/ontology-graph-spec.schema.json'), 'utf8'));
  const validate = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, strictNumbers: true }).compile(schema);
  const ok = validate(JSON.parse(text));
  L.push(`the published JSON Schema (data/ontology-spec/, ajv): ${yes(!!ok, `the JSON Schema refuses it: ${(validate.errors ?? []).map((e) => `${e.instancePath} ${e.message}`).join('; ')}`)}`);
  for (const set of [...VALIDATION_SETS, ...IMPORT_SETS]) {
    const r = ogs.validate(JSON.parse(text), [set]);
    const gated = set !== 'bulkImportable';
    if (gated && r.issues.length) pin(`the SDK's ${set} set has ${r.issues.length} issues (${r.issues[0].code} at ${r.issues[0].path})`);
    L.push(`  ${set.padEnd(18)} ${r.issues.length} issues${gated ? '' : ' (printed, not gated)'}${set === 'mappable' || set === 'structuredImport' ? ' (no tables or mappings: nothing to check)' : ''}`);
    for (const i of r.issues.slice(0, 5)) L.push(`    ${i.code} at ${i.path}`);
  }
  const committed = fs.existsSync(SCHEMA_DOCUMENT) ? fs.readFileSync(SCHEMA_DOCUMENT, 'utf8') : null;
  if (check) {
    L.push(`${path.relative(EX, SCHEMA_DOCUMENT)} is what the store says now: ${yes(committed === text, `${path.relative(EX, SCHEMA_DOCUMENT)} is not what the store says (run node harness/introspect.mjs, then read the diff)`)}`);
  } else {
    fs.writeFileSync(SCHEMA_DOCUMENT, text);
    L.push(`${path.relative(EX, SCHEMA_DOCUMENT)} written (${committed === text ? 'unchanged' : 'changed'})`);
  }
}

// ---- the curated document against it
{
  const intro = JSON.parse(text);
  L.push('', `## ${path.relative(EX, file)} against it: the same structure`);
  const a = structure(curated);
  const b = structure(intro);
  const onlyCurated = sorted([...a].filter((x) => !b.has(x)));
  const onlyIntro = sorted([...b].filter((x) => !a.has(x)));
  const kinds = ['node', 'property (', 'property [', 'relationship', 'KEY', 'UNIQUE', 'EXISTS (', 'EXISTS [', 'index'];
  const words = ['node types', 'node properties', 'relationship properties', 'relationship types (with their ends)', 'KEY constraints', 'UNIQUE constraints', 'EXISTS on nodes', 'EXISTS on relationships', 'indexes'];
  for (const [i, k] of kinds.entries()) {
    const n = (/** @type {Set<string>} */ s) => [...s].filter((x) => x.startsWith(k)).length;
    L.push(`  ${words[i].padEnd(38)} curated ${String(n(a)).padStart(3)}, introspected ${String(n(b)).padStart(3)}`);
  }
  L.push(`the same labels, relationship types and ends, properties and types, keys, NOT NULL and indexes: ${yes(!onlyCurated.length && !onlyIntro.length, 'the curated document and the store differ in structure')}`);
  for (const x of onlyCurated) L.push(`  only in the curated document: ${x}`);
  for (const x of onlyIntro) L.push(`  only in the store: ${x}`);
  const ia = idLines(curated);
  const ib = idLines(intro);
  const idsDiffer = sorted([...ia].filter((x) => !ib.has(x))).concat(sorted([...ib].filter((x) => !ia.has(x))));
  L.push(`the same ids for every element (the curated document's convention, kebab-case of the database name): ${yes(!idsDiffer.length, `ids differ: ${idsDiffer.slice(0, 5).join('; ')}`)}`);
  // index options: what the curated document states must be what the engine reports (SHOW INDEXES);
  // the rest is the engine's defaults, and the SDK's encoding drops those equal to its own (Y10)
  /** @type {Map<string, Record<string, any>>} */
  const engine = new Map(cat.indexes.filter((x) => !x.owningConstraint).map((x) => [x.name, x.options?.indexConfig ?? {}]));
  /** @type {string[]} */ const optWrong = [];
  /** @type {string[]} */ const defaults = [];
  /** @type {string[]} */ const dropped = [];
  for (const [nid, n] of Object.entries(curated.nodes)) {
    for (const [xid, x] of Object.entries(/** @type {any} */ (n).extensions?.indexes ?? {})) {
      const got = engine.get(/** @type {any} */ (x).name) ?? {};
      const want = /** @type {any} */ (x).options ?? {};
      for (const [k, v] of Object.entries(want)) {
        if (k === 'type') continue;
        const same = typeof v === 'string' ? String(got[k]).toLowerCase() === v.toLowerCase() : JSON.stringify(got[k]) === JSON.stringify(v);
        if (!same) optWrong.push(`${xid} ${k}: ${JSON.stringify(v)}, the engine ${JSON.stringify(got[k])}`);
      }
      const unstated = sorted(Object.keys(got).filter((k) => !(k in want)));
      if (unstated.length) defaults.push(`${xid} (${unstated.join(', ')})`);
      const written = intro.nodes[nid]?.extensions?.indexes?.[xid]?.options ?? {};
      const gone = sorted(Object.keys(got).filter((k) => !(k in written)));
      if (gone.length) dropped.push(`${xid} (${gone.join(', ')})`);
    }
  }
  L.push(`every index option the curated document states is the engine's (SHOW INDEXES; strings compared ignoring case): ${yes(!optWrong.length, `index options differ: ${optWrong.join('; ')}`)}`);
  L.push(`options the engine reports that the curated document leaves to the engine: ${defaults.join('; ') || 'none'}`);
  L.push(`options the SDK's encoding leaves out of the schema document, each equal to the SDK's default (Y10): ${dropped.join('; ') || 'none'}`);

  L.push('', '## What the curated document adds: the meaning (curated | introspected)');
  // the gate reads the file as it is on disk (the committed one in --check; the one just written otherwise),
  // so a meaning field added to data/companies.schema.json by hand fails here with its own message
  const la = layers(curated);
  const lb = layers(JSON.parse(fs.readFileSync(SCHEMA_DOCUMENT, 'utf8')));
  for (const [i, [name, e, n]] of la.entries()) {
    const [, e2, n2] = lb[i];
    if (e2 || n2) pin(`the schema document has ${name}, which no store says`);
    L.push(`  ${name.padEnd(86)} ${String(e).padStart(4)} ${String(n).padStart(6)} | ${e2} ${n2}`);
  }
  const yamlText = fs.readFileSync(file, 'utf8');
  L.push(`size: the curated document ${Buffer.byteLength(yamlText)} bytes of YAML, ${ogs.encode(curated, 'json').length} characters of the SDK's JSON; the introspected one ${text.length} bytes, ${ogs.encode(intro, 'json').length} characters of the SDK's JSON`);
}

// ---- the SDK behaviours this harness is written around (NOTES Y6, Y8, Y9)
{
  L.push('', '## The SDK behaviours this harness is written around (NOTES.md)');
  const intro = JSON.parse(text);
  const nid = Object.keys(intro.nodes)[0];
  const keyProp = /** @type {any} */ (Object.values(intro.nodes[nid].constraints).find((c) => /** @type {any} */ (c).type === 'KEY')).properties[0];
  const withExists = structuredClone(intro);
  withExists.nodes[nid].constraints[`${nid}-${keyProp}-exists`] = { type: 'EXISTS', properties: [keyProp] };
  const y6 = ogs.validate(withExists, ['wellConstrained']).issues.map((i) => i.code);
  const y6ok = y6.length === 1 && y6[0] === 'redundant_node_constraint_key_overlap';
  if (!y6ok) pin(`Y6 changed: an EXISTS on a KEY property gives ${y6.join(', ') || 'no issue'}`);
  L.push(`${y6ok ? 'ok' : 'CHANGED'}  Y6  an EXISTS on the property of a single-property KEY: wellConstrained reports ${y6.join(', ') || 'nothing'}`);
  const reversed = { ...intro, nodes: Object.fromEntries(Object.entries(intro.nodes).reverse()) };
  const e1 = ogs.encode(intro, 'json');
  const e2 = ogs.encode(reversed, 'json');
  const y8ok = e1 !== e2 && e1.length === e2.length;
  if (!y8ok) pin('Y8 changed: the SDK no longer encodes nodes in the input order');
  L.push(`${y8ok ? 'ok' : 'CHANGED'}  Y8  the same document with its nodes in reverse order: ${e1.length === e2.length ? 'the same length' : 'another length'}, ${e1 === e2 ? 'the same bytes' : 'other bytes'} (the SDK keeps the input's key order)`);
  let y9 = 'no error';
  try {
    const { GraphSpec, GraphModelEditor } = sdk;
    const p = GraphModelEditor.plain(GraphSpec.Json.decodeFromString(JSON.stringify({ schema: SCHEMA_URL, version: '1.0.0', id: 'editor-probe' })));
    GraphModelEditor.addNode(p, 'Organization');
  } catch (e) {
    y9 = String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
  }
  const y9ok = y9.includes("Node with id 'node0' not found");
  if (!y9ok) pin(`Y9 changed: GraphModelEditor.addNode(model, label) gives ${y9}`);
  L.push(`${y9ok ? 'ok' : 'CHANGED'}  Y9  GraphModelEditor.addNode(plain, 'Organization') on an empty model: ${y9}`);
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'introspect.txt'), `${L.join('\n')}\n`);
process.stderr.write(`introspect.mjs: wrote introspect.txt${check ? '' : ` and ${path.relative(EX, SCHEMA_DOCUMENT)}`}${failed ? ' (with PIN failures)' : ''}\n`);
process.exitCode = failed ? 1 : 0;
