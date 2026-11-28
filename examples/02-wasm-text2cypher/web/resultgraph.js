// @ts-check
/**
 * resultgraph.js (NOTES D42): a side's result drawn as a graph. Pure: no DOM. The Ask view
 * (web/view-graph.js) and the Node harness (harness/ask-view.mjs) run the same functions, with the same
 * `query` (the engine's own, under its guard: every statement here is a read built from the document).
 *
 *   nodeTypes(doc)                    each node type by label: its key, unique and caption properties, its
 *                                     display colour, and whether it is a shared label (Investor, Place)
 *   identify(node, types)             a node of a result as the picture keys it: its type and key value, so
 *                                     the same entity is the same node on both sides, with its caption
 *   graphOfValues(columns, rows, types)   the nodes, relationships and paths a result returned
 *   entitiesOf(columns, rows, cypher, doc, types)
 *                                     for a result of plain columns, what names an entity: a column traced
 *                                     (web/lint.js shape) to a node type's key, unique or caption property,
 *                                     and an entity the query names by a literal; else why nothing does
 *   drawResult({run, cypher, doc, types, query})   ->  Promise<Drawn>: the picture of a result
 *   expandNode(drawn, node, {query, types, step})   ->  Promise<{added, total, shown, full}>: more neighbours
 *   neighboursStatement, degreeStatement, lookupStatement, edgesStatement   the reads, as {what, cypher, params}
 *   staticLayout(nodes, rels)         the picture's positions: parts on rings, packed in rows; nothing moves
 *   GRAPH                             the limits
 *
 * A node of the picture is {id, label, ref, colour, caption, key: {name, value}, internal, properties}:
 * `id` is `<label> <key value>`, the same for one entity on either side and across expansions;
 * `internal` is the engine's id in this build, used only inside a read (never shown). A relationship is
 * {id, type, from, to, properties} between picture ids. Every name put into a statement comes from the
 * document and must pass conformance.js NAME; every value is a parameter.
 *
 * Drawn = {mode: 'graph' | 'entities' | 'none', nodes, rels, sources, why, notes, statements, more,
 *   expanded: {node id: {shown, total}}}
 *   mode     'graph' when the result holds nodes, relationships or paths; 'entities' when its columns
 *            name entities (looked up in the store); 'none' when it names none, with `why` in words
 *   sources  what named each entity: [{kind: 'column' | 'anchor', column?, variable?, label, property, how}]
 *   notes    what the picture leaves out, in words (values that matched nothing, the size limit)
 */
import { NAME } from './conformance.js';
import { shape } from './lint.js';
import { nodeLabel } from './ontology.js';

/** @param {number} n */
const fmt = (n) => n.toLocaleString('en-US');

/** The limits: nodes a picture holds at most (it stays readable), neighbours added per expansion, values looked up per column, relationships read. */
export const GRAPH = Object.freeze({ maxNodes: 60, step: 5, perSource: 40, maxEdges: 400, captionChars: 26 });
/** A panel whose width over height is under this is laid out in two columns (staticLayout). */
export const NARROW = 0.9;
/** Up to this many nodes; more would not fit in two columns, and go on rings as on a wide panel. */
export const NARROW_MOST = 24;
/** A caption value that is not a key or unique names an entity when it matches at most this many nodes (two people may share a name). */
const CAPTION_MATCHES = 2;
/** A SEARCH the query names by a text draws at most this many of the nodes the index finds. */
const SEARCH_NODES = 3;

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});
/** @param {unknown} a @returns {any[]} */
const list = (a) => (Array.isArray(a) ? a : []);

/** A name from the document, back-ticked; anything else is refused. @param {unknown} s @param {string} what */
function q(s, what) {
  if (typeof s !== 'string' || !NAME.test(s)) throw new Error(`resultgraph: ${what} ${JSON.stringify(s)} is not a name a statement may carry`);
  return `\`${s}\``;
}

/**
 * @typedef {{ref: string, id: string, label: string, key: string, keys: string[], unique: string[], caption: string | null,
 *   colour: string | null, shared: boolean, names: Record<string, string>}} NodeType
 */

/**
 * Each node type by its label. `key` is the database name of its KEY property, `caption` the database
 * name of the property its display settings caption it by (extensions.display.custom.relate-examples.caption,
 * a property id), `shared` whether other types carry it as an optional or implied label.
 * @param {Record<string, any>} doc @returns {Map<string, NodeType>}
 */
export function nodeTypes(doc) {
  const nodes = map(doc.nodes);
  const carried = new Set();
  for (const n of Object.values(nodes)) for (const l of [...list(map(n.labels).optional), ...list(map(n.labels).implied)]) carried.add(String(l));
  /** @type {Map<string, NodeType>} */ const out = new Map();
  for (const [id, n] of Object.entries(nodes)) {
    const label = nodeLabel(n);
    const props = map(n.properties);
    /** @type {Record<string, string>} */ const names = {};
    for (const [pid, p] of Object.entries(props)) names[pid] = String(map(p).name ?? pid);
    const keys = []; const unique = [];
    for (const c of Object.values(map(n.constraints))) {
      const ps = list(c?.properties).map(String);
      if (ps.length !== 1) continue;
      if (c.type === 'KEY') keys.push(names[ps[0]] ?? ps[0]);
      else if (c.type === 'UNIQUE') unique.push(names[ps[0]] ?? ps[0]);
    }
    const d = map(map(n.extensions).display);
    const cap = map(map(d.custom)['relate-examples']).caption;
    out.set(label, { ref: `node:${id}`, id, label, key: keys[0] ?? '', keys, unique, caption: typeof cap === 'string' && names[cap] ? names[cap] : null,
      colour: typeof d.colour === 'string' ? d.colour : null, shared: carried.has(label), names });
  }
  return out;
}

/** A caption's text: a value made short, a long text cut at a word. @param {any} v */
function captionText(v) {
  if (v === null || v === undefined) return '';
  const t = typeof v === 'object' && v.kind === 'text' ? String(v.head ?? '') : typeof v === 'object' ? '' : String(v);
  const one = t.replace(/\s+/g, ' ').trim();
  if (one.length <= GRAPH.captionChars) return one;
  const cut = one.slice(0, GRAPH.captionChars);
  const at = cut.lastIndexOf(' ');
  return `${(at > GRAPH.captionChars / 2 ? cut.slice(0, at) : cut).replace(/[\s,.;:]+$/, '')}…`;
}

/**
 * The type a node is drawn as: its own label, not a shared one it also carries (an Organization that is
 * also an Investor is an Organization).
 * @param {string[]} labels @param {Map<string, NodeType>} types
 */
function typeOfLabels(labels, types) {
  const known = labels.filter((l) => types.has(l));
  return types.get(known.find((l) => !types.get(l)?.shared) ?? known[0] ?? '') ?? null;
}

/**
 * A node in the engine's transfer form ({kind: 'node', id, labels, properties}) as the picture keys it,
 * or null for a node of no known type or without its key.
 * @param {any} node @param {Map<string, NodeType>} types
 */
export function identify(node, types) {
  if (!node || node.kind !== 'node') return null;
  const t = typeOfLabels(list(node.labels).map(String), types);
  const props = map(node.properties);
  if (!t || props[t.key] === undefined || props[t.key] === null) return null;
  const value = props[t.key];
  const caption = captionText(t.caption ? props[t.caption] : null) || captionText(value);
  return { id: `${t.label} ${String(value)}`, label: t.label, ref: t.ref, colour: t.colour, caption, key: { name: t.key, value }, internal: node.id, properties: props };
}

/**
 * The nodes, relationships and paths a result holds (a path is a list of nodes and relationships, P37),
 * keyed as the picture keys them. `missing` lists the engine ids of relationship ends the result does not
 * hold itself, to be read.
 * @param {string[]} columns @param {any[]} rows @param {Map<string, NodeType>} types
 */
export function graphOfValues(columns, rows, types) {
  /** @type {Map<string, any>} */ const nodes = new Map();
  /** @type {Map<number, string>} */ const byInternal = new Map();
  /** @type {any[]} */ const rawRels = [];
  /** @param {any} v */
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    if (v.kind === 'node') {
      const n = identify(v, types);
      if (n) { if (!nodes.has(n.id)) nodes.set(n.id, n); byInternal.set(v.id, n.id); }
    } else if (v.kind === 'relationship') rawRels.push(v);
  };
  for (const r of rows) for (const c of columns) walk(r?.[c]);
  /** @type {Map<string, any>} */ const rels = new Map();
  const missing = new Set();
  for (const r of rawRels) {
    const from = byInternal.get(r.start_node);
    const to = byInternal.get(r.end_node);
    if (!from) missing.add(r.start_node);
    if (!to) missing.add(r.end_node);
  }
  return { nodes, rels, rawRels, byInternal, missing: [...missing].filter((x) => typeof x === 'number') };
}

/**
 * What in a result of plain columns names an entity. A column names one when web/lint.js shape traces it
 * to a variable's property and that property is its node type's key, a unique property or its caption
 * (a list of them, from collect(), names several); the query names one by a literal in a pattern or a
 * `v.p = '…'` on such a property. A variable's type is its label, or, without one, the end its link's
 * relationship type declares. `why` says, when nothing names an entity, what the columns hold instead.
 * @param {string[]} columns @param {any[]} rows @param {string} cypher @param {Record<string, any>} doc
 * @param {Map<string, NodeType>} [types]
 */
export function entitiesOf(columns, rows, cypher, doc, types = nodeTypes(doc)) {
  const sh = shape(cypher);
  const rels = map(doc.relationships);
  const nodes = map(doc.nodes);
  const endLabel = (/** @type {string} */ type, /** @type {'from' | 'to'} */ side) => {
    const r = Object.values(rels).find((x) => x?.type === type);
    const n = r ? nodes[r[side]?.node] : null;
    return n ? nodeLabel(n) : null;
  };
  /** The node type of a variable: its own label, else the end of a link whose type is known. @param {string} v @param {number} [depth] @returns {NodeType | null} */
  const typeOf = (v, depth = 0) => {
    const own = typeOfLabels(sh.variables[v] ?? [], types);
    if (own || depth > 2) return own;
    for (const l of sh.links) {
      if (l.types.length !== 1 || l.varLength) continue;
      const [t] = l.types;
      if (l.from !== v && l.to !== v) continue;
      // `(a)-[:T]->(v)`: v is T's end; `(a)<-[:T]-(v)`: v is T's start; undirected: either, by the other end's type
      const mine = l.direction === 'both' ? null : (l.direction === 'out') === (l.to === v) ? 'to' : 'from';
      if (mine) { const t2 = types.get(endLabel(t, mine) ?? ''); if (t2) return t2; continue; }
      const other = typeOf(l.from === v ? l.to : l.from, depth + 1);
      const f = endLabel(t, 'from'); const to = endLabel(t, 'to');
      if (f && f === to) return types.get(f) ?? null;
      if (other && other.label === f) return types.get(to ?? '') ?? null;
      if (other && other.label === to) return types.get(f ?? '') ?? null;
    }
    return null;
  };
  /** @param {NodeType} t @param {string} p */
  const how = (t, p) => (t.keys.includes(p) ? 'key' : t.unique.includes(p) ? 'unique' : t.caption === p ? 'caption' : null);
  /** @type {any[]} */ const sources = [];
  /** @type {Array<{column: string, holds: string}>} */ const others = [];
  for (const c of sh.columns) {
    if (!columns.includes(c.column)) continue;
    const t = c.variable ? typeOf(c.variable) : null;
    const h = t && c.property ? how(t, c.property) : null;
    if (t && h) sources.push({ kind: 'column', column: c.column, variable: c.variable, label: t.label, ref: t.ref, property: c.property, how: h, list: c.list });
    else others.push({ column: c.column, holds: !c.variable ? 'computed' : c.property ? 'property' : 'node' });
  }
  for (const a of sh.anchors) {
    const t = typeOf(a.variable);
    const h = t ? how(t, a.property) : null;
    if (t && h) sources.push({ kind: 'anchor', variable: a.variable, label: t.label, ref: t.ref, property: a.property, value: a.value, how: h });
  }
  // an entity found through a full-text index with a literal (`SEARCH s IN (FULLTEXT INDEX organization_name_fulltext FOR 'Goldman Sachs' ...)`)
  for (const x of sh.searches) {
    const t = typeOf(x.variable);
    const property = t ? indexProperty(doc, t, x.index) : null;
    if (t && property) sources.push({ kind: 'search', variable: x.variable, label: t.label, ref: t.ref, property, value: x.value, index: x.index, limit: x.limit, how: 'search' });
  }
  for (const c of columns) if (!sh.columns.some((x) => x.column === c)) others.push({ column: c, holds: 'computed' });
  // a variable named by several columns is found by the one that names it best: its key, then a unique property, then its caption
  const RANK = { key: 0, unique: 1, caption: 2 };
  const best = new Map();
  for (const s of sources) if (s.kind === 'column') best.set(s.variable, Math.min(best.get(s.variable) ?? 9, RANK[/** @type {'key'} */ (s.how)]));
  for (let i = sources.length - 1; i >= 0; i--) {
    const s = sources[i];
    if (s.kind === 'column' && RANK[/** @type {'key'} */ (s.how)] > best.get(s.variable)) { sources.splice(i, 1); others.push({ column: s.column, holds: 'property' }); }
  }
  const named = sources.length > 0 && rows.length > 0;
  return {
    mode: named ? 'entities' : 'none',
    sources,
    others,
    links: sh.links,
    why: named ? null : noEntityWords(others, !!rows.length),
  };
}

/**
 * The property a node type's full-text index covers, by the index's name in the document (the only index names a read may carry).
 * @param {Record<string, any>} doc @param {NodeType} t @param {string} index
 */
function indexProperty(doc, t, index) {
  for (const def of Object.values(map(doc.nodes))) {
    if (nodeLabel(def) !== t.label) continue;
    for (const ix of Object.values(map(map(map(def).extensions).indexes))) {
      if (ix?.type !== 'FULLTEXT' || ix.name !== index) continue;
      const pid = list(ix.properties)[0];
      const p = map(map(def).properties)[pid];
      return typeof p?.name === 'string' ? p.name : typeof pid === 'string' ? pid : null;
    }
  }
  return null;
}

/** Why a result names no entity, in words. @param {Array<{column: string, holds: string}>} others @param {boolean} hasRows */
function noEntityWords(others, hasRows) {
  if (!hasRows) return 'The query returned no rows, so there is nothing to draw.';
  const computed = others.filter((o) => o.holds === 'computed').map((o) => o.column);
  const props = others.filter((o) => o.holds === 'property').map((o) => o.column);
  const parts = [];
  if (computed.length) parts.push(`${computed.length === 1 ? 'its column' : 'its columns'} ${computed.join(', ')} ${computed.length === 1 ? 'is' : 'are'} worked out (a count, a sum, an expression)`);
  if (props.length) parts.push(`${props.join(', ')} ${props.length === 1 ? 'is a value' : 'are values'} that no node is found by`);
  return `This result names no entity: ${parts.join(', and ') || 'no column is a key or a name of a node type'}. A table says it better than a graph.`;
}

// ---- the reads ---------------------------------------------------------------------------------------

/**
 * The nodes of one type whose property is one of these values.
 * @param {NodeType} t @param {string} property @param {any[]} values
 */
export function lookupStatement(t, property, values) {
  return { what: `the ${t.label} nodes whose ${property} is one of ${values.length} ${values.length === 1 ? 'value' : 'values'} the rows name`,
    cypher: `MATCH (n:${q(t.label, 'a label')}) WHERE n.${q(property, 'a property')} IN $values RETURN n AS node ORDER BY id(n) LIMIT $limit`,
    params: { values, limit: GRAPH.maxNodes } };
}

/**
 * The nodes a full-text index finds for a text the query names, as the query's own SEARCH finds them (its limit, at most a few).
 * The index name is the document's (checked), the text a parameter.
 * @param {NodeType} t @param {string} index @param {string} text @param {number} limit
 */
export function searchStatement(t, index, text, limit) {
  return { what: `the ${t.label} nodes the full-text index ${index} finds for '${text}'`,
    cypher: `MATCH (n:${q(t.label, 'a label')}) SEARCH n IN (FULLTEXT INDEX ${q(index, 'an index name')} FOR $text LIMIT $limit) SCORE AS score RETURN n AS node ORDER BY score DESC, id(n)`,
    params: { text, limit } };
}

/**
 * How many nodes of one type have each of these values (the rows' own order is not kept: read by value). A caption
 * names an entity only when it picks out a node or two, so this is read before any node is.
 * @param {NodeType} t @param {string} property @param {any[]} values
 */
export function matchCountStatement(t, property, values) {
  return { what: `how many ${t.label} nodes have each of ${values.length} ${values.length === 1 ? 'value' : 'values'} of ${property} the rows name`,
    cypher: `UNWIND $values AS v\nMATCH (n:${q(t.label, 'a label')}) WHERE n.${q(property, 'a property')} = v\nRETURN v AS value, count(n) AS matches`,
    params: { values } };
}

/** Every relationship between the nodes drawn (by their engine ids in this build). @param {number[]} ids */
export function edgesStatement(ids) {
  return { what: 'the relationships between the nodes drawn',
    cypher: 'MATCH (a)-[r]->(b) WHERE id(a) IN $ids AND id(b) IN $ids RETURN id(a) AS from, type(r) AS type, id(b) AS to, properties(r) AS properties ORDER BY from, type, to LIMIT $limit',
    params: { ids, limit: GRAPH.maxEdges } };
}

/** Nodes by their engine ids (the ends of a returned relationship the result does not hold). @param {number[]} ids */
export function nodesStatement(ids) {
  return { what: 'the ends of the relationships returned', cypher: 'MATCH (n) WHERE id(n) IN $ids RETURN n AS node ORDER BY id(n) LIMIT $limit', params: { ids, limit: GRAPH.maxNodes } };
}

/** How many relationships a node has. @param {Map<string, NodeType>} types @param {any} node a picture node */
export function degreeStatement(types, node) {
  const t = /** @type {NodeType} */ (types.get(node.label));
  return { what: `how many relationships ${node.caption} has`,
    cypher: `MATCH (n:${q(t.label, 'a label')} {${q(node.key.name, 'a key')}: $key})-[r]-() RETURN count(r) AS total`, params: { key: node.key.value } };
}

/**
 * A node's neighbours, `limit` at a time, most telling first (NOTES D42, P43): one of each kind of
 * relationship before a second of any, the kinds the node has fewest of first (a company's chief executive
 * and head office before the hundredth article that mentions it), and within a kind the best-connected
 * neighbour first; ties by type and the neighbour's engine id, so the pages do not shift. Each with the
 * direction of its relationship.
 * @param {Map<string, NodeType>} types @param {any} node @param {{skip: number, limit: number}} page
 */
export function neighboursStatement(types, node, { skip, limit }) {
  const t = /** @type {NodeType} */ (types.get(node.label));
  return { what: `${node.caption}'s neighbours ${skip + 1} to ${skip + limit}`,
    cypher: `MATCH (n:${q(t.label, 'a label')} {${q(node.key.name, 'a key')}: $key})-[r]-(m) WITH n, r, m, startNode(r) = n AS out, COUNT { (m)--() } AS degree ORDER BY degree DESC, id(m) `
      + 'WITH type(r) AS type, collect({r: r, m: m, out: out}) AS items UNWIND range(0, size(items) - 1) AS i WITH type, items[i] AS it, i, size(items) AS per ORDER BY i, per, type '
      + 'RETURN type, it.out AS out, it.m AS node, properties(it.r) AS properties SKIP $skip LIMIT $limit',
    params: { key: node.key.value, skip, limit } };
}

// ---- drawing a result -------------------------------------------------------------------------------

/**
 * @typedef {(cypher: string, params: Record<string, any>) => Promise<any>} Query  web/engine.js query: {outcome, rows, error}
 */

/** A read's rows, or an error. @param {Query} query @param {{cypher: string, params: any}} st */
async function read(query, st) {
  const r = await query(st.cypher, st.params);
  if (r?.outcome !== 'rows' && r?.outcome !== 'empty') throw new Error(r?.error ?? `the read ended ${r?.outcome}`);
  return /** @type {any[]} */ (r.rows ?? []);
}

/** A picture, empty. */
function emptyDrawn() {
  return { mode: /** @type {'graph' | 'entities' | 'none'} */ ('none'), nodes: /** @type {Map<string, any>} */ (new Map()), rels: /** @type {Map<string, any>} */ (new Map()),
    sources: /** @type {any[]} */ ([]), why: /** @type {string | null} */ (null), notes: /** @type {string[]} */ ([]), statements: /** @type {any[]} */ ([]),
    more: 0, expanded: /** @type {Record<string, {shown: number, total: number}>} */ ({}), internal: /** @type {Map<number, string>} */ (new Map()) };
}

/** A relationship of the picture, keyed so a relationship read twice is one. @param {string} type @param {string} from @param {string} to @param {any} properties */
const relOf = (type, from, to, properties) => ({ id: `${from} -${type}-> ${to}`, type, from, to, properties: map(properties) });

/**
 * Add a node, unless the picture is full. @param {ReturnType<typeof emptyDrawn>} d @param {any} n
 * @returns {boolean} whether it is in the picture now
 */
function addNode(d, n) {
  if (d.nodes.has(n.id)) { d.internal.set(n.internal, n.id); return true; }
  if (d.nodes.size >= GRAPH.maxNodes) { d.more++; return false; }
  d.nodes.set(n.id, n);
  d.internal.set(n.internal, n.id);
  return true;
}

/** Read the relationships between every node drawn. @param {ReturnType<typeof emptyDrawn>} d @param {Query} query */
async function addEdges(d, query) {
  const ids = [...d.nodes.values()].map((n) => n.internal).filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!ids.length) return;
  const st = edgesStatement(ids);
  d.statements.push(st);
  for (const r of await read(query, st)) {
    const from = d.internal.get(r.from);
    const to = d.internal.get(r.to);
    if (from && to) { const rel = relOf(String(r.type), from, to, r.properties); d.rels.set(rel.id, rel); }
  }
}

/**
 * The picture of a side's result. A result that holds nodes, relationships or paths is drawn as it is
 * (a relationship's ends it lacks are read, and, when it returned no relationship, the ones between its
 * nodes); one of plain columns has its entities looked up by the
 * values the rows hold (entitiesOf); then the relationships between everything drawn are read, so every
 * line is one the store holds. At most GRAPH.maxNodes nodes; `notes` says what was left out.
 * @param {{run: any, cypher: string, doc: Record<string, any>, types?: Map<string, NodeType>, query: Query}} o
 */
export async function drawResult({ run, cypher, doc, types = nodeTypes(doc), query }) {
  const d = emptyDrawn();
  const columns = list(run?.columns).map(String);
  const rows = list(run?.rows);
  const values = graphOfValues(columns, rows, types);
  if (values.nodes.size || values.rawRels.length) {
    d.mode = 'graph';
    for (const n of values.nodes.values()) addNode(d, n);
    if (values.missing.length) {
      const st = nodesStatement(values.missing.slice(0, GRAPH.maxNodes));
      d.statements.push(st);
      for (const r of await read(query, st)) { const n = identify(r.node, types); if (n) addNode(d, n); }
    }
    for (const r of values.rawRels) {
      const from = d.internal.get(r.start_node); const to = d.internal.get(r.end_node);
      if (from && to) { const rel = relOf(String(r.type), from, to, r.properties); d.rels.set(rel.id, rel); }
    }
    // nodes returned without a relationship: the lines between them are read, as for entities
    if (!values.rawRels.length && d.nodes.size > 1) await addEdges(d, query);
    if (d.more) d.notes.push(`${d.more} more ${d.more === 1 ? 'node' : 'nodes'} in the result are not drawn: the picture holds at most ${GRAPH.maxNodes}.`);
    return d;
  }
  const plan = entitiesOf(columns, rows, cypher, doc, types);
  d.sources = plan.sources;
  if (plan.mode === 'none') { d.why = plan.why; return d; }
  d.mode = 'entities';
  // the values each source names, in row order, grouped by (type, property) into one read each
  /** @type {Map<string, {t: NodeType, property: string, how: string, values: any[], seen: Set<string>, cut: number}>} */ const groups = new Map();
  for (const s of plan.sources) {
    if (s.kind === 'search') continue;
    const t = /** @type {NodeType} */ (types.get(s.label));
    const k = `${s.label}\u0000${s.property}`;
    if (!groups.has(k)) groups.set(k, { t, property: s.property, how: s.how, values: [], seen: new Set(), cut: 0 });
    const g = /** @type {any} */ (groups.get(k));
    const vs = s.kind === 'anchor' ? [s.value] : rows.flatMap((r) => (s.list && Array.isArray(r?.[s.column]) ? r[s.column] : [r?.[s.column]]));
    for (const v of vs) {
      if (v === null || v === undefined || typeof v === 'object') continue;
      const key = `${typeof v}:${v}`;
      if (g.seen.has(key)) continue;
      g.seen.add(key);
      if (g.values.length >= GRAPH.perSource) { g.cut++; continue; }
      g.values.push(v);
    }
  }
  let unmatched = 0;
  for (const g of groups.values()) {
    if (!g.values.length) continue;
    // how many nodes each value picks out, then the nodes of the values that name an entity only: a common value
    // (a round's series) would fill the read's limit and cut a rarer one short
    const cst = matchCountStatement(g.t, g.property, g.values);
    d.statements.push(cst);
    /** @type {Map<string, number>} */ const matches = new Map();
    for (const r of await read(query, cst)) matches.set(`${typeof r.value}:${r.value}`, Number(r.matches));
    const named = g.values.filter((v) => (matches.get(`${typeof v}:${v}`) ?? 0) > 0 && (g.how !== 'caption' || (matches.get(`${typeof v}:${v}`) ?? 0) <= CAPTION_MATCHES));
    /** @type {Map<string, any[]>} */ const byValue = new Map();
    if (named.length) {
      const st = lookupStatement(g.t, g.property, named);
      d.statements.push(st);
      for (const r of await read(query, st)) {
        const n = identify(r.node, types);
        if (!n) continue;
        const k = `${typeof n.properties[g.property]}:${n.properties[g.property]}`;
        byValue.set(k, [...(byValue.get(k) ?? []), n]);
      }
    }
    // a caption that is not unique names an entity only when it picks out one or two nodes: a year or a round's series picks out many
    const vague = [];
    for (const v of g.values) {
      const n = matches.get(`${typeof v}:${v}`) ?? 0;
      if (!n) unmatched++;
      else if (g.how === 'caption' && n > CAPTION_MATCHES) vague.push({ v, n });
      else for (const m of byValue.get(`${typeof v}:${v}`) ?? []) addNode(d, m);
    }
    if (vague.length) d.notes.push(`${g.t.label}.${g.property} does not pick out one node: ${vague.slice(0, 2).map((x) => `'${x.v}' matches ${fmt(x.n)}`).join(', ')}${vague.length > 2 ? ` and ${vague.length - 2} more` : ''}, so ${vague.length === 1 ? 'it is' : 'they are'} not drawn.`);
    if (g.cut) d.notes.push(`${g.cut} more ${g.t.label} ${g.cut === 1 ? 'value' : 'values'} in the rows are not drawn: at most ${GRAPH.perSource} are looked up for each column.`);
  }
  // the entities the query found through an index: the same index, the same text, as many as its own limit (at most a few)
  for (const s of plan.sources.filter((/** @type {any} */ x) => x.kind === 'search')) {
    const st = searchStatement(/** @type {NodeType} */ (types.get(s.label)), s.index, s.value, Math.min(s.limit ?? SEARCH_NODES, SEARCH_NODES));
    d.statements.push(st);
    const found = (await read(query, st)).map((r) => identify(r.node, types)).filter(Boolean);
    if (!found.length) unmatched++;
    for (const n of found) addNode(d, n);
  }
  if (unmatched) d.notes.push(`${unmatched} ${unmatched === 1 ? 'value' : 'values'} the rows name ${unmatched === 1 ? 'matches' : 'match'} no node of its type.`);
  if (d.more) d.notes.push(`${d.more} more ${d.more === 1 ? 'node' : 'nodes'} are not drawn: the picture holds at most ${GRAPH.maxNodes}.`);
  if (d.nodes.size) await addEdges(d, query);
  return d;
}

/**
 * Show more of a node's neighbours: the next GRAPH.step of them (in neighboursStatement's order), with
 * the relationships to them. Returns how many it added, how many it has in all, and whether the picture
 * is full.
 * @param {ReturnType<typeof emptyDrawn>} d @param {any} node a picture node
 * @param {{query: Query, types: Map<string, NodeType>, step?: number}} o
 */
export async function expandNode(d, node, { query, types, step = GRAPH.step }) {
  const at = d.expanded[node.id] ?? { shown: 0, total: -1 };
  if (at.total < 0) {
    const st = degreeStatement(types, node);
    d.statements.push(st);
    at.total = Number((await read(query, st))[0]?.total ?? 0);
  }
  let added = 0;
  if (at.shown < at.total && d.nodes.size < GRAPH.maxNodes) {
    const st = neighboursStatement(types, node, { skip: at.shown, limit: step });
    d.statements.push(st);
    const rows = await read(query, st);
    for (const r of rows) {
      const m = identify(r.node, types);
      at.shown++;
      if (!m) continue;
      const had = d.nodes.has(m.id);
      if (!addNode(d, m)) { at.shown--; break; }
      if (!had) added++;
      const rel = r.out ? relOf(String(r.type), node.id, m.id, r.properties) : relOf(String(r.type), m.id, node.id, r.properties);
      d.rels.set(rel.id, rel);
    }
  }
  d.expanded[node.id] = at;
  return { added, total: at.total, shown: at.shown, full: d.nodes.size >= GRAPH.maxNodes };
}

/**
 * Positions for the picture, in layout units: each connected part laid out on rings around its
 * best-connected node (a ring's radius grows with how many it holds, so captions keep apart), the parts
 * packed in rows, largest first, and the lone nodes in a grid after them. Deterministic: the same picture
 * on every visit and both sides alike, and nothing moves (reduced motion needs no other path).
 * The rings are ellipses as much wider than tall as `aspect` (the panel's width over its height), so captions, which are
 * wider than they are tall, keep apart. A panel taller than wide (`aspect` under NARROW: a phone) has no room for a ring's
 * captions side by side: there each part's centre is on top and the rest under it in two columns, ring by ring, and parts
 * and lone nodes follow one another down, so every caption has half the panel's width, up to NARROW_MOST nodes (NOTES D46).
 * @param {Array<{id: string}>} nodes @param {Array<{from: string, to: string}>} rels @param {{aspect?: number}} [shape]
 * @returns {Map<string, {x: number, y: number}>}
 */
export function staticLayout(nodes, rels, { aspect = 1 } = {}) {
  const STEP = 150; const PER = 150; const CELL = { w: 220, h: 96 }; const GAP = 60;
  const narrow = aspect < NARROW && nodes.length <= NARROW_MOST;
  const COLUMN = { w: 240, h: 110 };
  /** @type {Map<string, Set<string>>} */ const adj = new Map(nodes.map((n) => [n.id, new Set()]));
  for (const r of rels) { if (r.from === r.to) continue; adj.get(r.from)?.add(r.to); adj.get(r.to)?.add(r.from); }
  const deg = (/** @type {string} */ id) => /** @type {Set<string>} */ (adj.get(id)).size;
  const left = new Set(nodes.map((n) => n.id));
  /** @type {Array<{pos: Map<string, {x: number, y: number}>, w: number, h: number}>} */ const parts = [];
  /** @type {string[]} */ const lone = [];
  for (const n of nodes) {
    if (!left.has(n.id)) continue;
    if (!deg(n.id)) { left.delete(n.id); lone.push(n.id); continue; }
    // the part this node is in, then its best-connected node at the centre
    const part = [n.id]; left.delete(n.id);
    for (let i = 0; i < part.length; i++) for (const m of adj.get(part[i]) ?? []) if (left.has(m)) { left.delete(m); part.push(m); }
    const centre = [...part].sort((a, b) => deg(b) - deg(a))[0];
    const placed = new Set([centre]);
    /** @type {string[][]} */ const rings = [[centre]];
    for (;;) {
      const next = [];
      for (const id of rings[rings.length - 1]) for (const m of [...(adj.get(id) ?? [])]) if (!placed.has(m)) { placed.add(m); next.push(m); }
      if (!next.length) break;
      rings.push(next);
    }
    /** @type {Map<string, {x: number, y: number}>} */ const pos = new Map();
    if (narrow) {
      const rest = rings.slice(1).flat();
      const h = COLUMN.h * (1 + Math.ceil(rest.length / 2));
      pos.set(centre, { x: 0, y: Math.round(-(h - COLUMN.h) / 2) });
      rest.forEach((id, j) => pos.set(id, { x: (j % 2 ? 1 : -1) * COLUMN.w / 2, y: Math.round(COLUMN.h * (1 + Math.floor(j / 2)) - (h - COLUMN.h) / 2) }));
      parts.push({ pos, w: 2 * COLUMN.w, h });
      continue;
    }
    let radius = 0;
    rings.forEach((ring, i) => {
      if (i) radius = Math.max(radius + STEP, (ring.length * PER) / (2 * Math.PI));
      ring.forEach((id, j) => {
        const a = (2 * Math.PI * j) / ring.length - Math.PI / 2 + i * 0.5;
        pos.set(id, { x: Math.round(radius * aspect * Math.cos(a)), y: Math.round(radius * Math.sin(a)) });
      });
    });
    parts.push({ pos, w: 2 * radius * aspect + CELL.w, h: 2 * radius + CELL.h });
  }
  // the lone nodes as one more part: a grid about as wide as it is tall, times the panel's shape
  if (lone.length) {
    const cols = narrow ? Math.min(2, lone.length) : Math.max(1, Math.ceil(Math.sqrt(lone.length * 1.6 * (CELL.h / CELL.w))));
    const rows = Math.ceil(lone.length / cols);
    /** @type {Map<string, {x: number, y: number}>} */ const pos = new Map();
    lone.forEach((id, i) => pos.set(id, { x: Math.round(((i % cols) - (cols - 1) / 2) * CELL.w), y: Math.round((Math.floor(i / cols) - (rows - 1) / 2) * CELL.h) }));
    parts.push({ pos, w: cols * CELL.w, h: rows * CELL.h });
  }
  // rows of parts, each row no wider than the widest part or about 1.6 times the parts' height
  const total = parts.reduce((n, p) => n + p.w * p.h, 0);
  const width = narrow ? Math.max(...parts.map((p) => p.w)) : Math.max(...parts.map((p) => p.w), Math.sqrt(total * 1.6));
  /** @type {Map<string, {x: number, y: number}>} */ const out = new Map();
  let x = 0; let y = 0; let rowH = 0;
  for (const p of parts) {
    if (x > 0 && x + p.w > width) { x = 0; y += rowH + GAP; rowH = 0; }
    for (const [id, q] of p.pos) out.set(id, { x: x + p.w / 2 + q.x, y: y + p.h / 2 + q.y });
    x += p.w + GAP; rowH = Math.max(rowH, p.h);
  }
  return out;
}
