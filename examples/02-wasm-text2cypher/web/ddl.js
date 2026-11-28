// @ts-check
/**
 * ddl.js: the store's schema, compiled from the ontology document into statements Relate enforces.
 *
 *   storeSchema(doc)          {elements, constraintItems, graphType, readback, constraints, indexes}:
 *                             the graph type (ALTER statement, its elements and the SHOW CURRENT GRAPH
 *                             TYPE text expected once the KEY and UNIQUE constraints exist), then one
 *                             statement per constraint and per index, each with the stats it must move
 *   schemaLines(schema)       the statements of a storeSchema as a script's lines, under their three comments: the
 *                             graph type, the constraints, the indexes (harness/store.mjs's ddl.cypher and the
 *                             Document section's download are both made from it)
 *   readbackDiff(want, got)   the lines of two graph-type texts that differ ([] when equal)
 *   graphTypeOf(prop, where)  one ontology property type as a graph-type property type
 *   IDENT, checkName(s, where)   the strict name pattern every identifier passes before a statement
 *
 * The order matters. A successful ALTER CURRENT GRAPH TYPE SET drops every constraint the store had
 * (P2), and once a label is in the graph type, an existence constraint on it outside the graph type is
 * refused unless the graph type already says NOT NULL (P1). So the graph type goes first and carries
 * the existence rules; the statements after it re-state them (a no-op) and add the key and unique
 * constraints and the indexes.
 *
 * The document is read as written (data/companies.ontology.yaml): `labels.identifier`, each property's
 * explicit `name` (the database name, never the id), and longhand `constraints:`.
 *
 * Shared labels: an optional or implied label with a node entry of its own (Investor, Place) is a
 * node type of its own, and a relationship that ends at that entry is declared from or to the shared
 * label (a graph type allows one source and one target label per relationship type: 01's R16).
 * NOT NULL comes from the document's KEY and EXISTS constraints; no shorthand flag is read.
 *
 * Shared by the engine worker and the Node harness; imports nothing.
 */

export class DdlError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'DdlError';
  }
}

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

// ---- the graph type ------------------------------------------------------------------------------

/** Spec scalar types a Relate 1.3.0 graph type accepts as property types (P4). */
const GRAPH_TYPE_SCALARS = new Set(['STRING', 'INTEGER', 'FLOAT', 'BOOLEAN', 'DATE', 'DURATION', 'POINT',
  'LOCAL DATETIME', 'LOCAL TIME', 'ZONED DATETIME', 'ZONED TIME', 'UUID']);
/** Spec vector coordinate types a graph type accepts, as VECTOR<T>(dimension). */
const VECTOR_COORDS = new Set(['FLOAT', 'FLOAT32', 'INTEGER', 'INTEGER8', 'INTEGER16', 'INTEGER32']);

/**
 * One ontology property type as a graph-type property type, in the spelling SHOW CURRENT GRAPH TYPE
 * reads back. A list's elements are NOT NULL (the engine refuses a nullable inner type), and so are
 * a vector's coordinates; a vector needs the property's `dimension`. ANY, LIST<ANY>
 * and the sized scalars (FLOAT32, INTEGER8/16/32) have no graph-type form and are refused.
 * @param {Record<string, any>} prop @param {string} where
 */
export function graphTypeOf(prop, where) {
  const t = prop.type;
  if (typeof t !== 'string') throw new DdlError(`${where}: no type`);
  if (GRAPH_TYPE_SCALARS.has(t)) return t;
  const list = /^LIST<(.+)>$/.exec(t);
  if (list && GRAPH_TYPE_SCALARS.has(list[1])) return `LIST<${list[1]} NOT NULL>`;
  const vec = /^VECTOR<(.+)>$/.exec(t);
  if (vec && VECTOR_COORDS.has(vec[1])) {
    if (!Number.isInteger(prop.dimension) || prop.dimension < 1) throw new DdlError(`${where}: ${t} needs a dimension`);
    return `VECTOR<${vec[1]} NOT NULL>(${prop.dimension})`;
  }
  throw new DdlError(`${where}: type ${t} has no graph-type form in Relate`);
}

/** @param {string} s */
const bt = (s) => `\`${s.replaceAll('`', '``')}\``;

// ---- the store's schema -------------------------------------------------------------------------

/**
 * The strict pattern for every label, relationship type, property, constraint and index name that
 * enters a statement (each is also back-ticked): a letter, then letters, digits and underscores.
 */
export const IDENT = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;

/** @param {unknown} s @param {string} where @returns {string} */
export function checkName(s, where) {
  if (typeof s !== 'string' || !IDENT.test(s)) throw new DdlError(`${where}: ${JSON.stringify(s)} is not a plain name (${IDENT.source})`);
  return s;
}

/** Code-point order (every name here is ASCII, so this is also UTF-8 byte order). @param {string} a @param {string} b */
const cmpCode = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The shorthand flags this half refuses: a document states its constraints once, longhand. */
const SHORTHAND = ['key', 'unique', 'must_exist'];

/**
 * A node entry's identifying label. @param {Record<string, any>} node @param {string} where
 * @returns {string}
 */
function identifierOf(node, where) {
  return checkName(map(node.labels).identifier ?? node.label, `${where}.labels.identifier`);
}

/**
 * The properties of a node or relationship entry: {id: {name, type, gt}} in document order, `gt`
 * the graph-type property type.
 * @param {Record<string, any>} holder @param {string} where
 */
function propertiesOf(holder, where) {
  /** @type {Record<string, {name: string, type: string, gt: string, dimension?: number}>} */
  const out = {};
  for (const [pid, p] of Object.entries(map(holder.properties))) {
    const at = `${where}.properties.${pid}`;
    for (const f of SHORTHAND) if (Object.hasOwn(map(p), f)) throw new DdlError(`${at}: the shorthand ${f} is not read here; write the constraint longhand under constraints`);
    const name = checkName(p?.name, `${at}.name`);
    out[pid] = { name, type: p.type, gt: graphTypeOf(p, at), ...(p.dimension !== undefined ? { dimension: p.dimension } : {}) };
  }
  return out;
}

/**
 * The longhand constraints of an entry, resolved: {id, name, type, props: [property ids]}.
 * @param {Record<string, any>} holder @param {Record<string, any>} props @param {string} where
 */
function constraintsOf(holder, props, where) {
  return Object.entries(map(holder.constraints)).map(([cid, c]) => {
    const at = `${where}.constraints.${cid}`;
    if (!['KEY', 'UNIQUE', 'EXISTS', 'PROPERTY_TYPE'].includes(c?.type)) throw new DdlError(`${at}: type ${c?.type} has no DDL here`);
    const list = Array.isArray(c.properties) ? c.properties : [];
    if (!list.length) throw new DdlError(`${at}: no properties`);
    for (const p of list) if (!props[p]) throw new DdlError(`${at}: no property ${p}`);
    if ((c.type === 'EXISTS' || c.type === 'PROPERTY_TYPE') && list.length !== 1) throw new DdlError(`${at}: ${c.type} takes one property`);
    return { id: cid, name: checkName(c.name, `${at}.name`), type: /** @type {string} */ (c.type), props: /** @type {string[]} */ ([...list]) };
  });
}

/** The ` {…}` of an element, items sorted by their printed text, as the engine prints them (P9). */
function storePropsSpec(/** @type {Record<string, any>} */ props, /** @type {Set<string>} */ notNull) {
  const items = Object.entries(props).map(([pid, p]) => `${bt(p.name)} :: ${p.gt}${notNull.has(pid) ? ' NOT NULL' : ''}`).sort(cmpCode);
  return items.length ? ` {${items.join(', ')}}` : '';
}

/**
 * A FULLTEXT, VECTOR or POINT index's OPTIONS clause from the document's flat options. Only the
 * keys below are known; each value is checked and written as a literal of its kind.
 * @param {Record<string, any>} options @param {string} type @param {string} where
 */
function storeIndexOptions(options, type, where) {
  const o = map(options);
  if (o.type !== undefined && o.type !== type) throw new DdlError(`${where}.options.type is ${o.type}, the index is ${type}`);
  const cfg = [];
  for (const [k, v] of Object.entries(o)) {
    if (k === 'type') continue;
    const at = `${where}.options.${k}`;
    if (type === 'VECTOR' && k === 'vector.dimensions') {
      if (!Number.isInteger(v) || v < 1) throw new DdlError(`${at}: ${v} is not a dimension`);
      cfg.push(`${bt(k)}: ${v}`);
    } else if (type === 'VECTOR' && k === 'vector.similarity_function') {
      if (!['cosine', 'euclidean'].includes(v)) throw new DdlError(`${at}: ${v} is not cosine or euclidean`);
      cfg.push(`${bt(k)}: '${v}'`);
    } else if (type === 'FULLTEXT' && k === 'fulltext.analyzer') {
      if (typeof v !== 'string' || !/^[a-z][a-z0-9-]*$/.test(v)) throw new DdlError(`${at}: ${v} is not an analyzer name`);
      cfg.push(`${bt(k)}: '${v}'`);
    } else if (type === 'FULLTEXT' && k === 'fulltext.eventually_consistent') {
      if (typeof v !== 'boolean') throw new DdlError(`${at}: ${v} is not a boolean`);
      cfg.push(`${bt(k)}: ${v}`);
    } else if (type === 'POINT' && /^spatial\.(wgs-84|wgs-84-3d|cartesian|cartesian-3d)\.(min|max)$/.test(k)) {
      if (!Array.isArray(v) || !v.length || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new DdlError(`${at}: not a list of numbers`);
      cfg.push(`${bt(k)}: [${v.map((x) => (Number.isInteger(x) ? x.toFixed(1) : String(x))).join(', ')}]`);
    } else {
      throw new DdlError(`${at}: no ${type} index option of that name is known here`);
    }
  }
  return cfg.length ? ` OPTIONS {indexConfig: {${cfg.join(', ')}}}` : '';
}

/**
 * @typedef {{id: string, name: string, kind: 'KEY'|'UNIQUE'|'EXISTS'|'PROPERTY_TYPE', element: 'node'|'relationship', on: string, statement: string, effect: {constraints_added: number}, carried: boolean}} StoreConstraint
 * @typedef {{id: string, name: string, kind: string, on: string, statement: string, effect: {indexes_added: number}}} StoreIndex
 * @typedef {{elements: string[], constraintItems: string[], graphType: string, readback: string, constraints: StoreConstraint[], indexes: StoreIndex[], labels: Record<string, {node: string, key: string[]}>, relationshipTypes: Record<string, {relationship: string, from: string, to: string}>}} StoreSchema
 */

/**
 * The store's schema, derived from a longhand document. Throws DdlError, naming the place in the
 * document, on anything it cannot state for Relate 1.3.0.
 *
 * - Node types: one per node entry, its identifying label with every property typed, NOT NULL where
 *   a KEY or EXISTS constraint covers it. A label another entry names in `labels.optional` or
 *   `labels.implied` and that has an entry of its own is a shared label: each of its properties
 *   must be on every member with the same name and type (else no member could carry the label).
 * - Relationship types: one per relationship entry, from and to the identifying labels of the end
 *   entries (an end's `label`, when given, must be a label with an entry of its own). One entry per
 *   type (R16).
 * - Then the statements: KEY and UNIQUE constraints (each creates one), EXISTS and PROPERTY_TYPE
 *   ones (each a no-op the engine accepts only because the graph type carries it: P1), and the
 *   indexes (FULLTEXT, VECTOR, POINT, RANGE; LOOKUP is built in, 01's R9). Nothing has IF NOT
 *   EXISTS except the carried constraints: the store is fresh, so an equivalent index or constraint
 *   is refused aloud instead of skipped (IF NOT EXISTS skips an index equivalent to one that exists,
 *   a KEY's own included, without a word).
 * NOTES.md: D13 (strict DDL), P10 (shared labels), P12 (carried constraints), P13 and P9 (the readback's
 * order), P14 (equivalent indexes).
 * @param {Record<string, any>} doc @returns {StoreSchema}
 */
export function storeSchema(doc) {
  const nodes = map(doc.nodes);
  /** @type {Record<string, {label: string, props: Record<string, any>, cons: ReturnType<typeof constraintsOf>, notNull: Set<string>, extra: string[]}>} */
  const N = {};
  /** @type {Record<string, string>} label -> node id */
  const byLabel = {};
  for (const [nid, n] of Object.entries(nodes)) {
    const where = `nodes.${nid}`;
    const label = identifierOf(n, where);
    if (byLabel[label]) throw new DdlError(`${where}: label ${label} is also nodes.${byLabel[label]}'s`);
    byLabel[label] = nid;
    const props = propertiesOf(n, where);
    if (!Object.keys(props).length) throw new DdlError(`${where}: a node type needs at least one property`);
    const cons = constraintsOf(n, props, where);
    const notNull = new Set(cons.filter((c) => c.type === 'KEY' || c.type === 'EXISTS').flatMap((c) => c.props));
    const lab = map(n.labels);
    const extra = [...(lab.implied ?? []), ...(lab.optional ?? [])].map((l, i) => checkName(l, `${where}.labels[${i}]`));
    N[nid] = { label, props, cons, notNull, extra };
  }
  // shared labels: each property of the shared entry is on every member, with the same name and type
  for (const [nid, n] of Object.entries(N)) {
    for (const l of n.extra) {
      const sid = byLabel[l];
      if (!sid) continue;
      for (const [pid, p] of Object.entries(N[sid].props)) {
        const m = Object.values(n.props).find((q) => q.name === p.name);
        if (!m || m.gt !== p.gt) throw new DdlError(`nodes.${nid}: carries ${l} (nodes.${sid}), but has no ${p.name} :: ${p.gt} (nodes.${sid}.properties.${pid})`);
      }
    }
  }
  const nodeEls = Object.values(N).map((n) => [n.label, `(:${bt(n.label)} =>${storePropsSpec(n.props, n.notNull)})`]);

  /** @type {Record<string, {relationship: string, from: string, to: string}>} */
  const relTypes = {};
  /** @type {Array<[string, string]>} */
  const relEls = [];
  /** @type {Array<{rid: string, type: string, props: Record<string, any>, cons: ReturnType<typeof constraintsOf>}>} */
  const R = [];
  for (const [rid, r] of Object.entries(map(doc.relationships))) {
    const where = `relationships.${rid}`;
    const type = checkName(r.type, `${where}.type`);
    if (relTypes[type]) throw new DdlError(`${where}: ${type} is also relationships.${relTypes[type].relationship}'s; a graph type allows one source and one target label per type`);
    /** @param {'from'|'to'} e */
    const end = (e) => {
      const at = `${where}.${e}`;
      const target = map(r[e]);
      const nid = target.node;
      if (!N[nid]) throw new DdlError(`${at}.node: no node ${nid}`);
      if (target.label === undefined) return N[nid].label;
      const l = checkName(target.label, `${at}.label`);
      if (l !== N[nid].label && !N[nid].extra.includes(l)) throw new DdlError(`${at}.label: ${l} is not a label of nodes.${nid}`);
      if (!byLabel[l]) throw new DdlError(`${at}.label: ${l} has no node entry, so the graph type has no node type to end at`);
      return l;
    };
    const from = end('from');
    const to = end('to');
    const props = propertiesOf(r, where);
    const cons = constraintsOf(r, props, where);
    for (const c of cons) if (c.type === 'KEY' || c.type === 'UNIQUE') throw new DdlError(`${where}.constraints.${c.id}: relationship ${c.type} constraints are not used here (their readback form is unverified)`);
    const notNull = new Set(cons.filter((c) => c.type === 'EXISTS').flatMap((c) => c.props));
    relTypes[type] = { relationship: rid, from, to };
    relEls.push([type, `(:${bt(from)} =>)-[:${bt(type)} =>${storePropsSpec(props, notNull)}]->(:${bt(to)} =>)`]);
    R.push({ rid, type, props, cons });
  }
  nodeEls.sort((a, b) => cmpCode(a[0], b[0]));
  relEls.sort((a, b) => cmpCode(a[0], b[0]));
  const elements = [...nodeEls.map((x) => x[1]), ...relEls.map((x) => x[1])];

  /** @type {StoreConstraint[]} */
  const constraints = [];
  /** @type {Array<[string, string[]]>} label, its CONSTRAINT items */
  const items = [];
  for (const [nid, n] of Object.entries(N)) {
    /** @type {Array<[string, string]>} */
    const own = [];
    const v = `n:${bt(n.label)}`;
    for (const c of n.cons) {
      const ps = c.props.map((p) => n.props[p].name);
      const on = `(${v})`;
      const one = `n.${bt(ps[0])}`;
      const many = `(${ps.map((p) => `n.${bt(p)}`).join(', ')})`;
      if (c.type === 'KEY' || c.type === 'UNIQUE') {
        constraints.push({ id: `nodes.${nid}.constraints.${c.id}`, name: c.name, kind: /** @type {any} */ (c.type), element: 'node', on: n.label, carried: false,
          statement: `CREATE CONSTRAINT ${bt(c.name)} FOR ${on} REQUIRE ${ps.length === 1 ? one : many} IS ${c.type === 'KEY' ? 'NODE KEY' : 'UNIQUE'}`,
          effect: { constraints_added: 1 } });
        const required = ps.map((p) => `\`n\`.${bt(p)}`).join(', ');
        own.push([required, `CONSTRAINT ${bt(c.name)} FOR (\`n\`:${bt(n.label)} =>) REQUIRE (${required}) IS ${c.type}`]);
      } else {
        const p = n.props[c.props[0]];
        constraints.push({ id: `nodes.${nid}.constraints.${c.id}`, name: c.name, kind: /** @type {any} */ (c.type), element: 'node', on: n.label, carried: true,
          statement: `CREATE CONSTRAINT ${bt(c.name)} IF NOT EXISTS FOR ${on} REQUIRE ${one} ${c.type === 'EXISTS' ? 'IS NOT NULL' : `IS :: ${p.gt}`}`,
          effect: { constraints_added: 0 } });
      }
    }
    // the readback lists a label's KEY and UNIQUE items by their properties' printed text, not in creation order (P13)
    own.sort((x, y) => cmpCode(x[0], y[0]));
    items.push([n.label, own.map((x) => x[1])]);
  }
  for (const r of R) {
    for (const c of r.cons) {
      const p = r.props[c.props[0]];
      constraints.push({ id: `relationships.${r.rid}.constraints.${c.id}`, name: c.name, kind: /** @type {any} */ (c.type), element: 'relationship', on: r.type, carried: true,
        statement: `CREATE CONSTRAINT ${bt(c.name)} IF NOT EXISTS FOR ()-[r:${bt(r.type)}]-() REQUIRE r.${bt(p.name)} ${c.type === 'EXISTS' ? 'IS NOT NULL' : `IS :: ${p.gt}`}`,
        effect: { constraints_added: 0 } });
    }
  }
  items.sort((a, b) => cmpCode(a[0], b[0]));
  const constraintItems = items.flatMap((x) => x[1]);

  /** @type {StoreIndex[]} */
  const indexes = [];
  const allLabels = new Set(Object.values(N).flatMap((n) => [n.label, ...n.extra]));
  for (const [nid, n] of Object.entries(map(doc.nodes))) {
    const node = N[nid];
    const unique = new Set(node.cons.filter((c) => c.type === 'KEY' || c.type === 'UNIQUE').map((c) => c.props.join('\0')));
    for (const [iid, idx] of Object.entries(map(map(n.extensions).indexes))) {
      const at = `nodes.${nid}.extensions.indexes.${iid}`;
      const type = idx?.type;
      if (type === 'LOOKUP') continue; // built in (01's R9)
      if (!['FULLTEXT', 'VECTOR', 'POINT', 'RANGE'].includes(type)) throw new DdlError(`${at}: ${type} indexes are not created here`);
      const name = checkName(idx.name, `${at}.name`);
      const labels = (Array.isArray(idx.labels) && idx.labels.length ? idx.labels : [node.label]).map((l, i) => checkName(l, `${at}.labels[${i}]`));
      for (const l of labels) if (!allLabels.has(l)) throw new DdlError(`${at}: label ${l} is no node's`);
      const pids = Array.isArray(idx.properties) ? idx.properties : [];
      if (!pids.length) throw new DdlError(`${at}: no properties`);
      for (const p of pids) if (!node.props[p]) throw new DdlError(`${at}: no property ${p}`);
      if (type === 'RANGE' && unique.has(pids.join('\0'))) throw new DdlError(`${at}: a RANGE index equivalent to a KEY or UNIQUE constraint is refused (01's R9)`);
      const ps = pids.map((p) => node.props[p].name);
      if (type === 'VECTOR' && (pids.length !== 1 || !/^VECTOR</.test(node.props[pids[0]].type))) throw new DdlError(`${at}: a VECTOR index is on one vector property`);
      if (type === 'VECTOR' && map(idx.options)['vector.dimensions'] !== node.props[pids[0]].dimension) throw new DdlError(`${at}: options.vector.dimensions is not the property's dimension`);
      if (type === 'POINT' && (pids.length !== 1 || node.props[pids[0]].type !== 'POINT')) throw new DdlError(`${at}: a POINT index is on one POINT property`);
      if (type === 'RANGE' && idx.options !== undefined && Object.keys(map(idx.options)).some((k) => k !== 'type')) throw new DdlError(`${at}: a RANGE index takes no options`);
      const opts = type === 'RANGE' ? '' : storeIndexOptions(idx.options, type, at);
      const on = `(n:${labels.map(bt).join('|')})`;
      const statement = type === 'FULLTEXT' ? `CREATE FULLTEXT INDEX ${bt(name)} FOR ${on} ON EACH [${ps.map((p) => `n.${bt(p)}`).join(', ')}]${opts}`
        : type === 'VECTOR' ? `CREATE VECTOR INDEX ${bt(name)} FOR ${on} ON n.${bt(ps[0])}${opts}`
          : `CREATE ${type} INDEX ${bt(name)} FOR ${on} ON (${ps.map((p) => `n.${bt(p)}`).join(', ')})${opts}`;
      indexes.push({ id: at, name, kind: type, on: labels.join('|'), statement, effect: { indexes_added: 1 } });
    }
  }
  for (const [rid, r] of Object.entries(map(doc.relationships))) {
    if (Object.keys(map(map(r.extensions).indexes)).length) throw new DdlError(`relationships.${rid}.extensions.indexes: relationship indexes are not created here`);
  }
  const names = new Map();
  for (const x of [...constraints, ...indexes]) {
    if (names.has(x.name)) throw new DdlError(`${x.id}: the name ${x.name} is also ${names.get(x.name)}'s`);
    names.set(x.name, x.id);
  }

  /** @type {Record<string, {node: string, key: string[]}>} */
  const labels = {};
  for (const [nid, n] of Object.entries(N)) {
    const key = n.cons.find((c) => c.type === 'KEY');
    labels[n.label] = { node: nid, key: key ? key.props.map((p) => n.props[p].name) : [] };
  }
  const graphType = `ALTER CURRENT GRAPH TYPE SET {\n  ${elements.join(',\n  ')}\n}`;
  const readback = `{\n  ${[...elements, ...constraintItems].join(',\n  ')}\n}`;
  return { elements, constraintItems, graphType, readback, constraints, indexes, labels, relationshipTypes: relTypes };
}

/**
 * A schema's statements as the lines of a script, in the order the load runs them, each group under a comment:
 * the graph type, then the constraints (a KEY creates one; an EXISTS or PROPERTY_TYPE one is a no-op, because
 * the graph type carries it), then the indexes. Every statement ends with a semicolon.
 * @param {{graphType: string, constraints: Array<{statement: string}>, indexes: Array<{statement: string}>}} schema
 * @returns {string[]}
 */
export function schemaLines(schema) {
  return [
    '// 1. The graph type (web/ddl.js storeSchema).',
    `${schema.graphType};`,
    '// 2. Constraints: KEY ones create a constraint; EXISTS and PROPERTY_TYPE ones are accepted as no-ops, because the graph type carries them.',
    ...schema.constraints.map((c) => `${c.statement};`),
    '// 3. Indexes, before the data (LOOKUP ones are built in).',
    ...schema.indexes.map((x) => `${x.statement};`),
  ];
}

/**
 * The lines of two graph-type texts that differ, each as `- want` / `+ got` (position by position).
 * @param {string} want @param {string} got @returns {string[]}
 */
export function readbackDiff(want, got) {
  const a = want.split('\n');
  const b = got.split('\n');
  const out = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) {
      if (a[i] !== undefined) out.push(`- ${a[i]}`);
      if (b[i] !== undefined) out.push(`+ ${b[i]}`);
    }
  }
  return out;
}
