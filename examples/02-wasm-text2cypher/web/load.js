// @ts-check
/**
 * load.js: the demo graph into a Relate store, and the store back out as the page's graph.
 *
 *   applySchema(db, exec, doc)          the ontology's schema statements (ddl.js schemaStatements), in order
 *   loadGraph(db, exec, graph, doc)     schema, then data/demo-graph.json's nodes and edges with the same
 *                                       MERGEs the source app's load_demo.py ran against Neo4j;
 *                                       returns {statements, nodes, relationships}
 *   graphPayload(db, exec, doc)         {nodes: [{id, label, group, color, props}], edges: [{from, to,
 *                                       type, props}]}: the source app's /api/graph shape, read from the
 *                                       store with Cypher, sorted by id (nodes) and (from, type, to) (edges)
 *
 * `exec` is lib/relate_wasm.mjs's exec (one statement; an error envelope throws). The store is
 * in-memory and rebuilt on every visit, so there is no completion marker: Relate's WASM build has
 * no transactions (every statement autocommits), and a half-loaded store is simply loaded again.
 *
 * Shared by the engine worker and the Node harness.
 *
 * The tables into the store (the second half of this file, for data/companies.ontology.yaml; it
 * uses nothing from the first half, so either half can be deleted on its own):
 *
 *   loadPlan(doc, {batch})            the load as plain JSON data: every step in order, each with its
 *                                     statement, file, columns and their conversions, batch size and
 *                                     the stats it must move; driven only by the document
 *   runPlan(plan, {exec, readFile, onProgress, between, now})   runs a plan; resolves a report
 *   convertCell(text, type, cells, missing)   one cell as the JSON value its statement takes
 *   LoadError, BATCH
 *
 * A plan runs the same in a browser worker, in Node and natively (harness/store.py reads the same
 * JSON): `exec(statement, params)` returns {rows, stats} (or a promise of it) and throws on an
 * engine error; `readFile(name)` resolves a file of the plan's directory as bytes.
 */
import { checkName, readbackDiff, schemaStatements, storeSchema } from './ddl.js';
import { parseCsv } from './csv.js';
import { nodeColours } from './ontology.js';

/** The default colour of a label the ontology gives none (the source app's). */
export const DEFAULT_COLOUR = '#4C8EDA';

/** Dynamic labels and types (NOTES.md): one statement for every label and every type. */
export const MERGE_NODE = 'MERGE (n:$($label) {id: $id}) SET n += $props';
/**
 * `supported` is a probability: toFloat() keeps it FLOAT even when a value is integral, since an
 * integral JS number binds as INTEGER (and the graph type declares FLOAT).
 */
export const MERGE_EDGE = 'MATCH (a {id: $f}), (b {id: $t}) MERGE (a)-[r:$($type)]->(b) '
  + 'SET r += $props SET r.supported = toFloat($props.supported)';

/**
 * @typedef {(db: any, query: string, params?: object|null, opts?: {allowNull?: boolean}) => {columns: string[], rows: any[], stats: Record<string, number>}} Exec
 * @typedef {{nodes: Array<{id: string, label: string, props: Record<string, any>}>, edges: Array<{from: string, type: string, to: string, props: Record<string, any>}>}} DemoGraph
 */

/** @param {any} db @param {Exec} exec @param {Record<string, any>} doc */
export function applySchema(db, exec, doc) {
  const statements = schemaStatements(doc);
  for (const s of statements) exec(db, s);
  return statements.length;
}

/** @param {any} db @param {Exec} exec @param {DemoGraph} graph @param {Record<string, any>} doc */
export function loadGraph(db, exec, graph, doc) {
  const statements = applySchema(db, exec, doc);
  let nodes = 0;
  let relationships = 0;
  for (const n of graph.nodes) {
    exec(db, MERGE_NODE, { label: n.label, id: n.id, props: n.props });
    nodes++;
  }
  for (const e of graph.edges) {
    if (typeof e.props?.supported !== 'number') throw new Error(`edge ${e.from}-${e.type}->${e.to} has no numeric supported`);
    const { rows } = exec(db, `${MERGE_EDGE} RETURN count(r) AS n`, { f: e.from, t: e.to, type: e.type, props: e.props });
    if (rows[0]?.n !== 1) throw new Error(`edge ${e.from}-${e.type}->${e.to}: an end node is missing`);
    relationships++;
  }
  return { statements, nodes, relationships };
}

const NODES_Q = 'MATCH (n) RETURN n.id AS id, labels(n) AS labels, properties(n) AS props ORDER BY id';
const EDGES_Q = 'MATCH (a)-[r]->(b) RETURN a.id AS from, type(r) AS type, b.id AS to, properties(r) AS props '
  + 'ORDER BY from, type, to';

/** @param {any} db @param {Exec} exec @param {Record<string, any>} doc */
export function graphPayload(db, exec, doc) {
  const colours = nodeColours(doc);
  const nodes = exec(db, NODES_Q).rows.map((r) => {
    const group = r.labels[0];
    return { id: r.id, label: r.props.name ?? r.id, group, color: colours[group] ?? DEFAULT_COLOUR, props: r.props };
  });
  const edges = exec(db, EDGES_Q).rows.map((r) => ({ from: r.from, to: r.to, type: r.type, props: r.props }));
  return { nodes, edges };
}

// ---- the tables into the store, driven by the document (data/companies.ontology.yaml) ------------
//
// The plan is plain data, so the browser worker, the Node harness and the native twin
// (harness/store.py) run the very same steps. Every identifier in a statement passed ddl.js's
// checkName and is back-ticked; every value travels as a parameter ($rows).
//
// A plan runs on a fresh store only (its first step checks the store is empty). Relationship
// mappings in CREATE mode are therefore safe: a load that stops partway is never resumed or
// repeated on the same store, it is thrown away with its handle and run again in a fresh one
// (ADR-0013: the store is in memory and rebuilt on every visit), and the resolved report
// (`complete: true`) is the completion marker ADR-0006 asks for. Every table's primary key is
// checked unique before its first batch, so CREATE cannot write a relationship twice.
//
// NOTES.md: D8 (the document drives the load; extensions.custom.relate-examples.loading holds what
// the specification has no place for), D9 (the order and the batch), D10 (MERGE nodes, CREATE
// relationships), D11 (match_label and shared labels), P11 (typed values), P17 (stats per batch).

/** Rows per statement: time is flat from 100 to 5,000 rows, WASM memory grows with the batch. */
export const BATCH = 500;
/** The plan format harness/store.py reads. */
export const PLAN_FORMAT = 1;

export class LoadError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'LoadError';
  }
}

/** @param {unknown} m @returns {Record<string, any>} */
const obj = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});
/** @param {string} s */
const q = (s) => `\`${s}\``;

/** The value types a CSV cell can hold (a VECTOR comes from the table's vector file); POINT map keys. */
const VALUE_TYPES = new Set(['STRING', 'INTEGER', 'FLOAT', 'BOOLEAN', 'DATE', 'ZONED DATETIME', 'POINT', 'LIST<STRING>']);
const POINT_KEYS = new Set(['latitude', 'longitude', 'height', 'x', 'y', 'z']);

/**
 * The expression that stores `src` as a property of type `type` (a missing value is null, which
 * sets nothing).
 * @param {string} type @param {string} src @param {number} [dimension] @param {string} [where]
 */
function valueExpr(type, src, dimension, where = '') {
  const vec = /^VECTOR<([A-Z0-9]+)>$/.exec(type);
  if (vec) {
    if (!Number.isInteger(dimension) || /** @type {number} */ (dimension) < 1) throw new LoadError(`${where}: ${type} needs a dimension`);
    return `vector(${src}, ${dimension}, ${checkName(vec[1], where)})`;
  }
  switch (type) {
    case 'FLOAT': return `toFloat(${src})`; // an integral number binds as INTEGER (01's R5)
    case 'DATE': return `date(${src})`;
    case 'ZONED DATETIME': return `datetime(${src})`;
    case 'POINT': return `point(${src})`; // the cell is the map {latitude, longitude, crs}
    case 'STRING': case 'INTEGER': case 'BOOLEAN': case 'LIST<STRING>': return src;
    default: throw new LoadError(`${where}: no cell encoding for ${type}`);
  }
}

/**
 * One cell as the JSON value its statement takes; undefined when the cell is `missing`.
 * @param {string} text @param {string} type @param {Record<string, any>} cells the plan's cell rules
 * @param {string} missing
 */
export function convertCell(text, type, cells, missing) {
  if (text === missing) return undefined;
  const rule = obj(cells[type]);
  if (rule.pattern !== undefined && !new RegExp(rule.pattern).test(text)) throw new LoadError(`${JSON.stringify(text)} is not a valid ${type} cell (${rule.pattern})`);
  switch (type) {
    case 'STRING': case 'DATE': case 'ZONED DATETIME': return text;
    case 'INTEGER': {
      const v = Number(text);
      if (!Number.isSafeInteger(v)) throw new LoadError(`${JSON.stringify(text)} is not an INTEGER JSON carries exactly`);
      return v;
    }
    case 'FLOAT': {
      const v = Number(text);
      if (!Number.isFinite(v)) throw new LoadError(`${JSON.stringify(text)} is not a finite FLOAT`);
      // JSON drops the sign of a zero, and an integral number binds as INTEGER (01's R5): the
      // statement's toFloat() restores it exactly below 2^63, and nothing restores -0.0.
      if (Object.is(v, -0) || (Number.isInteger(v) && Math.abs(v) >= 2 ** 63)) throw new LoadError(`${JSON.stringify(text)}: a FLOAT JSON cannot carry exactly`);
      return v;
    }
    case 'BOOLEAN':
      if (text === rule.true_text) return true;
      if (text === rule.false_text) return false;
      throw new LoadError(`${JSON.stringify(text)} is neither ${rule.true_text} nor ${rule.false_text}`);
    case 'POINT': {
      const m = new RegExp(rule.pattern).exec(text);
      /** @type {Record<string, any>} */
      const p = {};
      rule.groups.forEach((/** @type {string} */ g, /** @type {number} */ i) => {
        const v = Number(/** @type {RegExpExecArray} */ (m)[i + 1]);
        if (!Number.isFinite(v)) throw new LoadError(`${JSON.stringify(text)}: ${g} is not a number`);
        p[g] = v;
      });
      p.crs = rule.crs;
      return p;
    }
    case 'LIST<STRING>': return text.split(rule.delimiter);
    default: throw new LoadError(`no cell encoding for ${type}`);
  }
}

/**
 * The cell rules a plan carries, checked: what each value type in use needs.
 * @param {Record<string, any>} cells @param {Set<string>} used
 */
function cellRules(cells, used) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const t of [...used].sort()) {
    if (/^VECTOR</.test(t)) continue;
    const r = obj(cells[t]);
    const at = `extensions.custom.relate-examples.loading.cells.${t}`;
    if (t !== 'STRING' && !Object.keys(r).length) throw new LoadError(`${at}: no rule for a type the mappings use`);
    /** @type {Record<string, any>} */
    const rule = {};
    if (r.pattern !== undefined) {
      if (typeof r.pattern !== 'string') throw new LoadError(`${at}.pattern is not a string`);
      new RegExp(r.pattern); // eslint-disable-line no-new
      rule.pattern = r.pattern;
    }
    if (t === 'BOOLEAN') {
      if (typeof r.true_text !== 'string' || typeof r.false_text !== 'string' || r.true_text === r.false_text) throw new LoadError(`${at}: true_text and false_text`);
      Object.assign(rule, { true_text: r.true_text, false_text: r.false_text });
    }
    if (t === 'POINT') {
      if (!rule.pattern) throw new LoadError(`${at}: a POINT needs a pattern`);
      if (!Array.isArray(r.groups) || !r.groups.length || !r.groups.every((/** @type {any} */ g) => POINT_KEYS.has(g))) throw new LoadError(`${at}.groups: names of point() coordinates`);
      if (new RegExp(`${rule.pattern}|`).exec('')?.length !== r.groups.length + 1) throw new LoadError(`${at}: the pattern has not one group per coordinate`);
      if (typeof r.crs !== 'string') throw new LoadError(`${at}.crs is not a string`);
      Object.assign(rule, { groups: [...r.groups], crs: r.crs });
    }
    if (t === 'LIST<STRING>') {
      if (typeof r.delimiter !== 'string' || !r.delimiter) throw new LoadError(`${at}.delimiter`);
      rule.delimiter = r.delimiter;
    }
    out[t] = rule;
  }
  return out;
}

/**
 * @typedef {{column: string, at: string[], type: string, nullable: boolean}} PlanValue
 * @typedef {{kind: 'check', id: string, phase: string, statement: string, expect: number}
 *   | {kind: 'schema', id: string, phase: string, statement: string, effect: Record<string, number> | null}
 *   | {kind: 'readback', id: string, phase: string, statement: string, expect: string}
 *   | {kind: 'nodes'|'labels'|'relationships', id: string, phase: string, table: string, file: string, header: string[],
 *      primaryKey: string[], values: PlanValue[], vectors: null | {file: string, encoding: string, dimension: number, at: string[]},
 *      statement: string, stat: string, batch: number, label?: string, type?: string}
 *   | {kind: 'count', id: string, phase: string, statement: string, of: string[]}} PlanStep
 * @typedef {{format: number, document: {id: string, version: string}, directory: string, batch: number,
 *   csv: {lineEnd: string, bom: boolean, header: boolean, missing: string}, cells: Record<string, any>, steps: PlanStep[]}} Plan
 */

/**
 * The load, as data. Reads the document's data_source_tables and data_source_mappings, and
 * extensions.custom.relate-examples.loading (directory, CSV dialect, cell rules, vector files,
 * which mapping list, which mappings run last). Throws LoadError (or ddl.js's DdlError) naming the
 * place in the document that does not fit, before anything is written.
 *
 * Steps, in order: the store is empty; the graph type; the constraints; the graph type read back;
 * the indexes; then the mappings as listed, the deferred ones last (never re-sorted), each a
 * node, label (`match_label`: MATCH the member by its key and SET the entry's label; it never
 * creates a node) or relationship step; then one count per label and relationship type the
 * mappings populate, and for each implied label, that every member carries it.
 * @param {Record<string, any>} doc @param {{batch?: number}} [opts] @returns {Plan}
 */
export function loadPlan(doc, { batch = BATCH } = {}) {
  if (!Number.isInteger(batch) || batch < 1) throw new LoadError(`batch ${batch} is not a positive integer`);
  const schema = storeSchema(doc);
  const ext = obj(doc.extensions);
  const loading = obj(obj(obj(ext.custom)['relate-examples']).loading);
  const L = 'extensions.custom.relate-examples.loading';
  if (typeof loading.directory !== 'string' || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(loading.directory) || loading.directory.split('/').includes('..')) {
    throw new LoadError(`${L}.directory: a relative path inside the document's directory`);
  }
  const csv = obj(loading.csv);
  if (csv.encoding !== 'utf-8' || csv.header !== true || typeof csv.missing !== 'string' || !['\n', '\r\n'].includes(csv.line_end) || typeof csv.bom !== 'boolean') {
    throw new LoadError(`${L}.csv: utf-8, a header, a missing marker, line_end \\n or \\r\\n, and bom`);
  }
  const tables = obj(ext.data_source_tables);
  const list = obj(ext.data_source_mappings)[loading.mapping_set];
  if (!Array.isArray(list) || !list.length) throw new LoadError(`extensions.data_source_mappings.${loading.mapping_set}: no mappings (${L}.mapping_set)`);
  const deferred = Array.isArray(loading.deferred) ? loading.deferred : [];
  for (const d of deferred) if (!list.some((m) => m?.id === d)) throw new LoadError(`${L}.deferred: no mapping ${d}`);
  const order = [...list.filter((m) => !deferred.includes(m.id)), ...list.filter((m) => deferred.includes(m.id))];
  const vectors = obj(loading.vectors);
  const nodes = obj(doc.nodes);
  const rels = obj(doc.relationships);
  const fileName = (/** @type {unknown} */ f, /** @type {string} */ at) => {
    if (typeof f !== 'string' || !/^[A-Za-z0-9._-]+$/.test(f) || f.startsWith('.')) throw new LoadError(`${at}: a plain file name`);
    return f;
  };
  /** property id -> {name, type, dimension} of a node or relationship entry */
  const propOf = (/** @type {Record<string, any>} */ holder, /** @type {string} */ pid, /** @type {string} */ at) => {
    const p = obj(holder.properties)[pid];
    if (!p) throw new LoadError(`${at}: no property ${pid}`);
    return { name: checkName(p.name, `${at}.${pid}.name`), type: String(p.type), dimension: p.dimension };
  };
  const used = new Set();
  /** @type {PlanStep[]} */
  const loadSteps = [];
  /** label or type -> ids of the steps that populate it */
  /** @type {Map<string, string[]>} */
  const populates = new Map();
  const seen = new Set();
  const add = (/** @type {string} */ k, /** @type {string} */ id) => populates.set(k, [...(populates.get(k) ?? []), id]);
  /** label -> the ids of every NODE mapping that gives nodes that label (a match_label one gives its entry's) */
  /** @type {Map<string, string[]>} */
  const givers = new Map();
  for (const m of order) {
    const label = m?.type === 'NODE' ? Object.keys(schema.labels).find((l) => schema.labels[l].node === m.node) : undefined;
    if (label) givers.set(label, [...(givers.get(label) ?? []), m.id]);
  }
  /** Every mapping that gives `label` runs before mapping `at`. */
  const before = (/** @type {string} */ label, /** @type {string} */ at) => {
    const ids = givers.get(label) ?? [];
    if (!ids.length) throw new LoadError(`${at}: no mapping gives nodes the label ${label}`);
    for (const g of ids) if (!seen.has(g)) throw new LoadError(`${at}: needs ${label} nodes, and ${g}, which gives them, runs after it`);
  };

  for (const m of order) {
    const at = `extensions.data_source_mappings.${loading.mapping_set}[${list.indexOf(m)}] (${m?.id})`;
    const id = m?.id;
    if (typeof id !== 'string' || !id) throw new LoadError(`${at}: no id`);
    if (seen.has(id)) throw new LoadError(`${at}: a second mapping ${id}`);
    for (const d of [m.depends_on ?? []].flat()) if (!seen.has(d)) throw new LoadError(`${at}: depends_on ${d}, which does not run before it`);
    const t = tables[m.table];
    if (!t) throw new LoadError(`${at}: no table ${m.table}`);
    const tat = `extensions.data_source_tables.${m.table}`;
    const file = fileName(t.source, `${tat}.source`);
    const cols = Array.isArray(t.columns) ? t.columns : [];
    const colOf = new Map(cols.map((c) => [c?.name, c]));
    const vec = vectors[m.table] ? obj(vectors[m.table]) : null;
    if (vec && !colOf.has(vec.column)) throw new LoadError(`${L}.vectors.${m.table}.column: no column ${vec.column} in ${tat}`);
    const header = cols.map((c) => String(c.name)).filter((c) => c !== vec?.column);
    const primaryKey = Array.isArray(t.primary_keys) ? t.primary_keys.map(String) : [];
    if (!primaryKey.length) throw new LoadError(`${tat}.primary_keys: none`);
    for (const k of primaryKey) if (!header.includes(k)) throw new LoadError(`${tat}.primary_keys: ${k} is not a column of the file`);
    const usedCols = new Set();
    /** @type {PlanValue[]} */
    const values = [];
    /** @type {null | {file: string, encoding: string, dimension: number, at: string[]}} */
    let vectorsOf = null;
    /** One mapped column: checked against the table, and the value's place in a row. */
    const value = (/** @type {string} */ column, /** @type {{type: string, dimension?: number}} */ prop, /** @type {string[]} */ path, /** @type {string} */ vat) => {
      const c = colOf.get(column);
      if (!c) throw new LoadError(`${vat}: no column ${column} in ${tat}`);
      if (usedCols.has(column)) throw new LoadError(`${vat}: column ${column} is mapped twice`);
      usedCols.add(column);
      const supported = Array.isArray(c.supported) ? c.supported : [c.suggested];
      if (!supported.includes(prop.type)) throw new LoadError(`${vat}: the property is ${prop.type}, ${tat} column ${column} supports ${supported.join(', ')}`);
      const nullable = c.nullable !== false;
      if (vec && column === vec.column) {
        if (vec.encoding !== 'float32-le' || !/^VECTOR<FLOAT32>$/.test(prop.type)) throw new LoadError(`${L}.vectors.${m.table}: float32-le files fill VECTOR<FLOAT32> properties`);
        if (vec.dimension !== prop.dimension || (c.dimension !== undefined && c.dimension !== prop.dimension)) throw new LoadError(`${L}.vectors.${m.table}.dimension: not the property's ${prop.dimension}`);
        vectorsOf = { file: fileName(vec.source, `${L}.vectors.${m.table}.source`), encoding: vec.encoding, dimension: vec.dimension, at: path };
        if (nullable) throw new LoadError(`${tat} column ${column}: a vector file has a vector for every row (nullable: false)`);
        return;
      }
      if (/^VECTOR</.test(prop.type)) throw new LoadError(`${vat}: a vector property needs a vector file (${L}.vectors.${m.table})`);
      if (!VALUE_TYPES.has(prop.type)) throw new LoadError(`${vat}: no cell encoding for ${prop.type}`);
      used.add(prop.type);
      values.push({ column, at: path, type: prop.type, nullable });
    };

    let statement;
    /** @type {'nodes'|'labels'|'relationships'} */
    let kind;
    let stat;
    /** @type {{label?: string, type?: string}} */
    let target;
    if (m.type === 'NODE') {
      const node = nodes[m.node];
      if (!node) throw new LoadError(`${at}: no node ${m.node}`);
      const label = Object.keys(schema.labels).find((l) => schema.labels[l].node === m.node);
      if (!label) throw new LoadError(`${at}: node ${m.node} has no identifying label`);
      const key = Array.isArray(m.key) ? m.key : [];
      const keyNames = key.map((/** @type {string} */ k) => propOf(node, k, `${at}.key`).name);
      if (!keyNames.length || keyNames.join('\0') !== schema.labels[label].key.join('\0')) throw new LoadError(`${at}.key: not nodes.${m.node}'s KEY (${schema.labels[label].key.join(', ')})`);
      const props = Object.entries(obj(m.properties));
      for (const k of key) if (!props.some(([pid]) => pid === k)) throw new LoadError(`${at}: the key ${k} is not mapped`);
      const typed = props.map(([pid, src]) => {
        const p = propOf(node, pid, `${at}.properties`);
        value(String(obj(src).column), p, ['p', p.name], `${at}.properties.${pid}`);
        return { pid, ...p };
      });
      const keyMap = `{${typed.filter((p) => key.includes(p.pid)).map((p) => `${q(p.name)}: ${valueExpr(p.type, `r.p.${q(p.name)}`, p.dimension, at)}`).join(', ')}}`;
      if (m.match_label !== undefined) {
        const member = checkName(m.match_label, `${at}.match_label`);
        const mnode = schema.labels[member] ? nodes[schema.labels[member].node] : null;
        const carried = [...(obj(mnode?.labels).optional ?? []), ...(obj(mnode?.labels).implied ?? [])];
        if (!mnode || !carried.includes(label)) throw new LoadError(`${at}.match_label: ${member} is not a node whose labels.optional or labels.implied names ${label}`);
        if ((m.mode ?? 'MERGE') !== 'MERGE') throw new LoadError(`${at}.mode: a match_label mapping adds a label to existing nodes; its mode is MERGE`);
        if (typed.length !== key.length) throw new LoadError(`${at}.properties: a match_label mapping maps the key only`);
        before(member, at);
        statement = `UNWIND $rows AS r MATCH (n:${q(member)} ${keyMap}) SET n:${q(label)}`;
        kind = 'labels';
        stat = 'labels_added';
      } else {
        const mode = m.mode ?? 'MERGE';
        if (mode !== 'MERGE' && mode !== 'CREATE') throw new LoadError(`${at}.mode: MERGE or CREATE`);
        const sets = typed.filter((p) => !key.includes(p.pid)).map((p) => `n.${q(p.name)} = ${valueExpr(p.type, `r.p.${q(p.name)}`, p.dimension, at)}`);
        statement = `UNWIND $rows AS r ${mode} (n:${q(label)} ${keyMap})${sets.length ? ` SET ${sets.join(', ')}` : ''}`;
        kind = 'nodes';
        stat = 'nodes_created';
      }
      target = { label };
    } else if (m.type === 'RELATIONSHIP') {
      const rel = rels[m.relationship];
      if (!rel) throw new LoadError(`${at}: no relationship ${m.relationship}`);
      const type = checkName(rel.type, `relationships.${m.relationship}.type`);
      const sig = schema.relationshipTypes[type];
      const mode = m.mode ?? 'MERGE';
      if (mode !== 'MERGE' && mode !== 'CREATE') throw new LoadError(`${at}.mode: MERGE or CREATE`);
      if (m.key !== undefined) throw new LoadError(`${at}.key: relationship keys are not used here`);
      const ends = /** @type {const} */ (['from', 'to']).map((e) => {
        const tm = obj(m[`${e}_node`]);
        const eat = `${at}.${e}_node`;
        const label = checkName(tm.label, `${eat}.label`);
        if (label !== sig[e]) throw new LoadError(`${eat}.label: ${label}, but relationships.${m.relationship} runs ${e} ${sig[e]}`);
        const entries = Object.entries(obj(tm.properties));
        if (entries.length !== 1) throw new LoadError(`${eat}.properties: one property, the end's KEY`);
        const [pid, src] = entries[0];
        const p = propOf(nodes[schema.labels[label].node], pid, `${eat}.properties`);
        if (schema.labels[label].key.join('\0') !== p.name) throw new LoadError(`${eat}.properties: ${pid} is not ${label}'s KEY`);
        before(label, at);
        value(String(obj(src).column), p, [e === 'from' ? 'f' : 't'], `${eat}.properties.${pid}`);
        return { label, name: p.name, expr: valueExpr(p.type, `r.${e === 'from' ? 'f' : 't'}`, p.dimension, at) };
      });
      const sets = Object.entries(obj(m.properties)).map(([pid, src]) => {
        const p = propOf(rel, pid, `${at}.properties`);
        value(String(obj(src).column), p, ['p', p.name], `${at}.properties.${pid}`);
        return `e.${q(p.name)} = ${valueExpr(p.type, `r.p.${q(p.name)}`, p.dimension, at)}`;
      });
      statement = `UNWIND $rows AS r MATCH (a:${q(ends[0].label)} {${q(ends[0].name)}: ${ends[0].expr}}) MATCH (b:${q(ends[1].label)} {${q(ends[1].name)}: ${ends[1].expr}}) `
        + `${mode} (a)-[e:${q(type)}]->(b)${sets.length ? ` SET ${sets.join(', ')}` : ''}`;
      kind = 'relationships';
      stat = 'relationships_created';
      target = { type };
    } else {
      throw new LoadError(`${at}.type: NODE or RELATIONSHIP`);
    }
    for (const c of header) if (!usedCols.has(c)) throw new LoadError(`${at}: ${tat} column ${c} is not mapped`);
    for (const k of primaryKey) if (colOf.get(k)?.nullable !== false) throw new LoadError(`${tat}: primary key column ${k} is nullable`);
    seen.add(id);
    add(/** @type {string} */ (target.label ?? target.type), id);
    loadSteps.push({ kind, id, phase: deferred.includes(id) ? 'deferred' : 'load', table: m.table, file, header, primaryKey, values,
      vectors: vectorsOf, statement, stat, batch, ...target });
  }

  /** @type {PlanStep[]} */
  const steps = [
    { kind: 'check', id: 'the store is empty', phase: 'schema', statement: 'MATCH (n) RETURN count(n) AS n', expect: 0 },
    { kind: 'schema', id: 'graph type', phase: 'schema', statement: schema.graphType, effect: null },
    ...schema.constraints.map((c) => /** @type {PlanStep} */ ({ kind: 'schema', id: `constraint ${c.name}`, phase: 'schema', statement: c.statement, effect: c.effect })),
    { kind: 'readback', id: 'graph type read back', phase: 'schema', statement: 'SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s', expect: schema.readback },
    ...schema.indexes.map((x) => /** @type {PlanStep} */ ({ kind: 'schema', id: `index ${x.name}`, phase: 'schema', statement: x.statement, effect: x.effect })),
    ...loadSteps,
  ];
  for (const [k, of] of populates) {
    const isType = Object.hasOwn(schema.relationshipTypes, k);
    steps.push({ kind: 'count', id: `count ${isType ? `[:${k}]` : `(:${k})`}`, phase: 'verify', of,
      statement: isType ? `MATCH ()-[r:${q(k)}]->() RETURN count(r) AS n` : `MATCH (n:${q(k)}) RETURN count(n) AS n` });
  }
  for (const [nid, n] of Object.entries(nodes)) {
    const member = Object.keys(schema.labels).find((l) => schema.labels[l].node === nid);
    for (const l of obj(n.labels).implied ?? []) {
      steps.push({ kind: 'check', id: `every ${member} is a ${l} (implied)`, phase: 'verify', expect: 0,
        statement: `MATCH (n:${q(/** @type {string} */ (member))}) WHERE NOT n:${q(checkName(l, `nodes.${nid}.labels.implied`))} RETURN count(n) AS n` });
    }
  }
  return {
    format: PLAN_FORMAT,
    document: { id: String(doc.id), version: String(doc.version) },
    directory: loading.directory,
    batch,
    csv: { lineEnd: csv.line_end, bom: csv.bom, header: true, missing: csv.missing },
    cells: cellRules(obj(loading.cells), used),
    steps,
  };
}

/**
 * @typedef {(statement: string, params: Record<string, any> | null) => ({rows: any[], stats: Record<string, number>} | Promise<{rows: any[], stats: Record<string, number>}>)} PlanExec
 * @typedef {{step: number, steps: number, id: string, kind: string, phase: string, done: number, rows: number}} Progress
 * @typedef {{id: string, kind: string, phase: string, table?: string, rows?: number, batches?: number, ms?: number}} StepReport
 * @typedef {{id: string, expected: number, got: number}} CountReport
 */

/**
 * The rows of one data step: the file read, decoded, parsed, checked (header, field counts, the
 * primary key unique, every cell against its rule) and converted.
 * @param {Extract<PlanStep, {kind: 'nodes'|'labels'|'relationships'}>} step @param {Plan} plan
 * @param {(name: string) => Promise<Uint8Array>} readFile
 */
async function stepRows(step, plan, readFile) {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await readFile(step.file));
  if (!plan.csv.bom && text.charCodeAt(0) === 0xfeff) throw new LoadError(`${step.file}: a byte-order mark, and the document says bom: false`);
  const records = parseCsv(text, { lineEnd: /** @type {'\n'|'\r\n'} */ (plan.csv.lineEnd) });
  const header = records[0] ?? [];
  if (header.join('\0') !== step.header.join('\0')) throw new LoadError(`${step.file}: the header is ${header.join(',')}, the table declares ${step.header.join(',')}`);
  const data = records.slice(1);
  const index = new Map(header.map((h, i) => [h, i]));
  const keyAt = step.primaryKey.map((k) => /** @type {number} */ (index.get(k)));
  const keys = new Set();
  const rows = data.map((cells, r) => {
    if (cells.length !== header.length) throw new LoadError(`${step.file} row ${r + 1}: ${cells.length} cells, the header has ${header.length}`);
    const key = keyAt.map((i) => cells[i]).join('\0');
    if (keys.has(key)) throw new LoadError(`${step.file} row ${r + 1}: the primary key (${step.primaryKey.join(', ')}) repeats an earlier row's`);
    keys.add(key);
    /** @type {Record<string, any>} */
    const row = {};
    for (const v of step.values) {
      let value;
      try {
        value = convertCell(cells[/** @type {number} */ (index.get(v.column))], v.type, plan.cells, plan.csv.missing);
      } catch (e) {
        throw new LoadError(`${step.file} row ${r + 1} column ${v.column}: ${/** @type {Error} */ (e).message}`);
      }
      if (value === undefined) {
        if (!v.nullable) throw new LoadError(`${step.file} row ${r + 1} column ${v.column}: empty, and the column is not nullable`);
        continue;
      }
      if (v.at.length === 1) row[v.at[0]] = value;
      else (row[v.at[0]] ??= {})[v.at[1]] = value;
    }
    return row;
  });
  if (step.vectors) {
    const bytes = await readFile(step.vectors.file);
    const dim = step.vectors.dimension;
    if (bytes.byteLength !== rows.length * dim * 4) throw new LoadError(`${step.vectors.file}: ${bytes.byteLength} bytes, ${rows.length} rows of ${dim} float32 need ${rows.length * dim * 4}`);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const [a, b] = step.vectors.at;
    rows.forEach((row, r) => {
      const v = new Array(dim);
      for (let k = 0; k < dim; k++) {
        v[k] = view.getFloat32((r * dim + k) * 4, true);
        if (!Number.isFinite(v[k])) throw new LoadError(`${step.vectors?.file} row ${r + 1}: coordinate ${k} is not finite`);
      }
      if (b === undefined) row[a] = v;
      else (row[a] ??= {})[b] = v;
    });
  }
  return rows;
}

/**
 * Runs a plan on a fresh store. Every step's effect is checked: the store starts empty, each
 * schema statement moves exactly the stats it names, the graph type reads back as derived, each
 * batch creates (or labels) exactly its rows, and the counts at the end equal the rows loaded.
 * Throws LoadError on the first that does not hold (an engine error throws from `exec`); the
 * store is then half-built, and is thrown away (see above).
 * @param {Plan} plan
 * @param {{exec: PlanExec, readFile: (name: string) => Promise<Uint8Array>, onProgress?: (p: Progress) => void,
 *   between?: () => Promise<void> | void, now?: () => number}} io
 * @returns {Promise<{complete: true, steps: StepReport[], counts: CountReport[], nodes: number, relationships: number}>}
 */
export async function runPlan(plan, { exec, readFile, onProgress, between, now }) {
  if (plan?.format !== PLAN_FORMAT) throw new LoadError(`plan format ${plan?.format}, this runner reads ${PLAN_FORMAT}`);
  /** @type {StepReport[]} */
  const steps = [];
  /** @type {CountReport[]} */
  const counts = [];
  /** @type {Map<string, number>} */
  const loaded = new Map();
  const total = plan.steps.length;
  const progress = (/** @type {number} */ i, /** @type {PlanStep} */ s, /** @type {number} */ done, /** @type {number} */ rows) => onProgress?.({ step: i + 1, steps: total, id: s.id, kind: s.kind, phase: s.phase, done, rows });
  const one = async (/** @type {string} */ statement) => {
    const { rows } = await exec(statement, null);
    return rows[0]?.n;
  };
  for (const [i, s] of plan.steps.entries()) {
    const t0 = now?.();
    /** @type {StepReport} */
    const rep = { id: s.id, kind: s.kind, phase: s.phase };
    if (s.kind === 'check') {
      const n = await one(s.statement);
      if (n !== s.expect) throw new LoadError(`${s.id}: ${n}, not ${s.expect}${s.id === 'the store is empty' ? ' (a plan runs on a fresh store only: rebuild in a fresh handle)' : ''}`);
    } else if (s.kind === 'schema') {
      const { stats } = await exec(s.statement, null);
      for (const [k, v] of Object.entries(s.effect ?? {})) {
        if ((stats?.[k] ?? 0) !== v) throw new LoadError(`${s.id}: ${k} ${stats?.[k] ?? 0}, not ${v}: ${s.statement}`);
      }
    } else if (s.kind === 'readback') {
      const { rows } = await exec(s.statement, null);
      if (rows[0]?.s !== s.expect) throw new LoadError(`${s.id}: the engine's graph type is not the derived one:\n${readbackDiff(s.expect, String(rows[0]?.s)).join('\n')}`);
    } else if (s.kind === 'count') {
      const expected = s.of.reduce((a, id) => a + (loaded.get(id) ?? 0), 0);
      const got = await one(s.statement);
      counts.push({ id: s.id, expected, got });
      if (got !== expected) throw new LoadError(`${s.id}: ${got} in the store, ${expected} rows loaded`);
    } else {
      const rows = await stepRows(s, plan, readFile);
      let batches = 0;
      for (let at = 0; at < rows.length; at += s.batch) {
        const part = rows.slice(at, at + s.batch);
        const { stats } = await exec(s.statement, { rows: part });
        if ((stats?.[s.stat] ?? 0) !== part.length) {
          throw new LoadError(`${s.id}: rows ${at + 1}-${at + part.length}: ${s.stat} ${stats?.[s.stat] ?? 0}, not ${part.length}${s.kind === 'nodes' ? '' : ' (an end or member node is missing)'}`);
        }
        batches++;
        progress(i, s, at + part.length, rows.length);
        if (between) await between();
      }
      loaded.set(s.id, rows.length);
      Object.assign(rep, { table: s.table, rows: rows.length, batches });
    }
    if (now) rep.ms = /** @type {number} */ (now()) - /** @type {number} */ (t0);
    steps.push(rep);
    if (!['nodes', 'labels', 'relationships'].includes(s.kind)) progress(i, s, 1, 1);
  }
  const nodes = await one('MATCH (n) RETURN count(n) AS n');
  const relationships = await one('MATCH ()-[r]->() RETURN count(r) AS n');
  return { complete: true, steps, counts, nodes, relationships };
}
