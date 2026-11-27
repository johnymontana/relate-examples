/**
 * ontology.js: reading an Ontology Graph Spec document as a plain object (lib/ogs.mjs parse), for
 * the page, the engine worker and the Node harness. Pure: it imports only conformance.js.
 *
 * What the linter needs:
 *   nodeLabel(node)             the identifying label (`label`, else `labels.identifier`)
 *   relationshipSignature(doc, relId)   [type, from label, to label]
 *
 * What the page's Ontology view shows (web/view-ontology.js), each a function of the document:
 *   parseRef(ref)               {kind, id, holder}: a reference in the document's own form
 *                               (node:<id>, relationship:<id>, property:<holder>.<id>, index:<node>.<id>,
 *                               guidance:<id>, cookbook:<id>)
 *   entryOf(doc, ref)           the node type or relationship type a reference belongs to (its ref), or null
 *   counts(doc, manifest)       {ref: rows} for node and relationship types, from data/tables/manifest.json
 *   picture(doc, counts)        what to draw: node types where extensions.display puts them, in its
 *                               colour; relationship types; the shared labels each member carries
 *   entry(doc, ref, counts)     everything the document says of one node or relationship type: its
 *                               description, aliases, reference, labels, ends, properties (type,
 *                               constraints, indexes, vocabulary, pattern, range) and the rules and
 *                               worked examples that name it
 */
import { bound, constraintsOf } from './conformance.js';

/** A non-empty string. @param {unknown} v @returns {v is string} */
const named = (v) => typeof v === 'string' && v !== '';

/** @param {Record<string, any>} node */
export function nodeLabel(node) {
  if (named(node.label)) return node.label;
  const labels = node.labels ?? {};
  if (named(labels.identifier)) return labels.identifier;
  throw new Error(`node has neither \`label\` nor \`labels.identifier\`: ${JSON.stringify(node)}`);
}

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

/** @param {Record<string, any>} doc @param {string} relId @returns {[string, string, string]} */
export function relationshipSignature(doc, relId) {
  const rel = doc.relationships[relId];
  const nodes = map(doc.nodes);
  /** @param {Record<string, any>} end */
  const endLabel = (end) => (named(end.label) ? end.label : nodeLabel(nodes[end.node]));
  return [rel.type, endLabel(rel.from), endLabel(rel.to)];
}

// ---- the Ontology view's reading of the document ---------------------------------------------------

const REF = /^(node|relationship|property|index|guidance|cookbook):([^.]+)(?:\.(.+))?$/;

/**
 * A reference in the document's own form, split: property:organization.name is
 * {kind: 'property', id: 'name', holder: 'organization'}; node:person is {kind: 'node', id: 'person', holder: null}.
 * @param {string} ref @returns {{kind: string, id: string, holder: string | null} | null}
 */
export function parseRef(ref) {
  const m = REF.exec(String(ref ?? ''));
  if (!m) return null;
  if (m[1] === 'property' || m[1] === 'index') return m[3] ? { kind: m[1], id: m[3], holder: m[2] } : null;
  return m[3] ? null : { kind: m[1], id: m[2], holder: null };
}

/**
 * The node type or relationship type a reference belongs to, as its reference: a property or an
 * index belongs to its holder; a rule or an example to the first element it names. null when the
 * document has no such element.
 * @param {Record<string, any>} doc @param {string} ref @returns {string | null}
 */
export function entryOf(doc, ref) {
  const r = parseRef(ref);
  if (!r) return null;
  const nodes = map(doc.nodes);
  const rels = map(doc.relationships);
  if (r.kind === 'node') return nodes[r.id] ? ref : null;
  if (r.kind === 'relationship') return rels[r.id] ? ref : null;
  if (r.kind === 'property' || r.kind === 'index') {
    const h = /** @type {string} */ (r.holder);
    if (nodes[h]) return `node:${h}`;
    if (rels[h]) return `relationship:${h}`;
    return null;
  }
  const custom = map(map(map(doc.extensions).custom)['relate-examples']);
  const list = r.kind === 'guidance' ? custom.guidance : custom.cookbook;
  const item = Array.isArray(list) ? list.find((x) => x?.id === r.id) : null;
  const named = item ? (r.kind === 'guidance' ? item.elements : item.uses) : null;
  for (const x of Array.isArray(named) ? named : []) { const e = entryOf(doc, x); if (e) return e; }
  return null;
}

/**
 * How many of each node and relationship type the tables hold, by reference: a node type counts the
 * rows of its node table, a shared label (Investor, Place) the rows of the tables that add it, and a
 * relationship type the rows of its relationship tables. Types the manifest does not name are left out.
 * @param {Record<string, any>} doc @param {any} manifest data/tables/manifest.json
 * @returns {Record<string, number>}
 */
export function counts(doc, manifest) {
  /** @type {Record<string, number>} */ const byLabel = {};
  /** @type {Record<string, number>} */ const byType = {};
  for (const t of Object.values(map(manifest?.tables))) {
    const rows = Number(/** @type {any} */ (t).rows) || 0;
    const kind = /** @type {any} */ (t).kind;
    if (kind === 'nodes' || kind === 'node' || kind === 'label') byLabel[t.label] = (byLabel[t.label] ?? 0) + rows;
    else if (kind === 'relationship') byType[t.type] = (byType[t.type] ?? 0) + rows;
  }
  /** @type {Record<string, number>} */ const out = {};
  for (const [id, n] of Object.entries(map(doc.nodes))) {
    const label = nodeLabel(n);
    const total = manifest?.totals?.nodes?.[label] ?? byLabel[label];
    if (Number.isFinite(total)) out[`node:${id}`] = total;
  }
  for (const [id, r] of Object.entries(map(doc.relationships))) {
    const total = manifest?.totals?.relationships?.[r.type] ?? byType[r.type];
    if (Number.isFinite(total)) out[`relationship:${id}`] = total;
  }
  return out;
}

/**
 * What the Ontology view draws: a circle per node type at its extensions.display x and y (layout
 * units of the document's own drawing), in its display colour; a line per relationship type; and,
 * for each shared label, a thin line from each node type that carries it (optional or implied).
 * @param {Record<string, any>} doc @param {Record<string, number>} [rowCounts] counts(doc, manifest)
 */
export function picture(doc, rowCounts = {}) {
  const nodes = map(doc.nodes);
  /** @type {Record<string, string>} */ const idOfLabel = {};
  for (const [id, n] of Object.entries(nodes)) idOfLabel[nodeLabel(n)] = id;
  const out = {
    /** @type {Array<{ref: string, id: string, label: string, x: number, y: number, colour: string | null, count: number | null}>} */ nodes: [],
    /** @type {Array<{ref: string, type: string, from: string, to: string, count: number | null}>} */ rels: [],
    /** @type {Array<{key: string, from: string, to: string, how: 'optional' | 'implied'}>} */ roles: [],
  };
  for (const [id, n] of Object.entries(nodes)) {
    const d = map(map(n.extensions).display);
    out.nodes.push({ ref: `node:${id}`, id, label: nodeLabel(n), x: Number(d.x) || 0, y: Number(d.y) || 0,
      colour: typeof d.colour === 'string' ? d.colour : null, count: rowCounts[`node:${id}`] ?? null });
    for (const how of /** @type {const} */ (['optional', 'implied'])) {
      for (const l of map(n.labels)[how] ?? []) {
        if (idOfLabel[l]) out.roles.push({ key: `role:${id}.${idOfLabel[l]}`, from: `node:${id}`, to: `node:${idOfLabel[l]}`, how });
      }
    }
  }
  for (const [id, r] of Object.entries(map(doc.relationships))) {
    if (!nodes[r.from?.node] || !nodes[r.to?.node]) continue;
    out.rels.push({ ref: `relationship:${id}`, type: r.type, from: `node:${r.from.node}`, to: `node:${r.to.node}`, count: rowCounts[`relationship:${id}`] ?? null });
  }
  return out;
}

/** The repository's own additions to the document. @param {Record<string, any>} doc */
const custom = (doc) => map(map(map(doc.extensions).custom)['relate-examples']);
/** @param {unknown} v @returns {string[]} */
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

/**
 * A property as the Ontology view shows it.
 * @param {Record<string, any>} doc @param {string} holderRef node:<id> or relationship:<id> @param {Record<string, any>} holder
 * @param {string} pid @param {Record<string, any>} p
 */
function propertyEntry(doc, holderRef, holder, pid, p) {
  const holderId = /** @type {string} */ (parseRef(holderRef)?.id);
  const ref = `property:${holderId}.${pid}`;
  const cs = constraintsOf(holder).filter((c) => c.properties.length === 1 && c.properties[0] === pid);
  const has = (/** @type {string} */ t) => cs.some((c) => c.type === t);
  /** @type {string[]} */ const constraints = [];
  if (has('KEY')) constraints.push('KEY');
  if (has('UNIQUE')) constraints.push('UNIQUE');
  if (has('EXISTS') && !has('KEY')) constraints.push('NOT NULL');
  const composite = constraintsOf(holder).filter((c) => c.properties.length > 1 && c.properties.includes(pid)).map((c) => `${c.type} (${c.properties.join(', ')})`);
  const indexes = Object.entries(map(map(holder.extensions).indexes))
    .filter(([, ix]) => strings(ix.properties).includes(pid) || strings(ix.properties).includes(p.name))
    .map(([iid, ix]) => ({ ref: `index:${holderId}.${iid}`, type: String(ix.type), name: String(ix.name ?? iid), options: map(ix.options) }));
  const c = custom(doc);
  const voc = (Array.isArray(c.vocabulary) ? c.vocabulary : []).find((v) => v?.element === ref || strings(v?.elements).includes(ref)) ?? null;
  const range = (Array.isArray(c.ranges) ? c.ranges : []).find((x) => x?.element === ref) ?? null;
  return {
    ref,
    id: pid,
    name: String(p.name ?? pid),
    type: String(p.type ?? ''),
    dimension: Number.isInteger(p.dimension) ? p.dimension : null,
    description: typeof p.description === 'string' ? p.description : '',
    aliases: strings(p.aliases),
    reference: typeof p.reference === 'string' ? p.reference : null,
    constraints: [...constraints, ...composite],
    indexes,
    oneOf: Array.isArray(p.one_of) ? p.one_of.map(String) : null,
    pattern: typeof p.pattern === 'string' ? p.pattern : null,
    vocabulary: voc ? {
      values: Object.entries(map(voc.values)).map(([v, meaning]) => [v, String(meaning)]),
      note: typeof voc.note === 'string' ? voc.note : null,
      shared: strings(voc.elements).filter((x) => x !== ref),
      owner: voc.element === ref,
    } : null,
    range: range ? { min: range.min ?? null, max: range.max ?? null, unit: range.unit ?? null, note: range.note ?? null } : null,
  };
}

/**
 * Everything the document says of one node type or relationship type, for the Ontology view. A
 * property or index reference opens its holder with `focus` on it. null when the document has no
 * such element.
 * @param {Record<string, any>} doc @param {string} ref @param {Record<string, number>} [rowCounts]
 */
export function entry(doc, ref, rowCounts = {}) {
  const at = entryOf(doc, ref);
  if (!at) return null;
  const r = /** @type {{kind: string, id: string}} */ (parseRef(at));
  const nodes = map(doc.nodes);
  const rels = map(doc.relationships);
  const def = r.kind === 'node' ? map(nodes[r.id]) : map(rels[r.id]);
  const focus = ref !== at ? ref : null;
  const labelOfId = (/** @type {string} */ id) => (nodes[id] ? nodeLabel(nodes[id]) : id);
  const c = custom(doc);
  const names = (/** @type {string[]} */ refs) => refs.some((x) => x === at || entryOf(doc, x) === at);
  const guidance = (Array.isArray(c.guidance) ? c.guidance : [])
    .filter((g) => names(strings(g?.elements)))
    .map((g) => ({ ref: `guidance:${g.id}`, id: String(g.id), rule: String(g.rule ?? '') }));
  const cookbook = (Array.isArray(c.cookbook) ? c.cookbook : [])
    .filter((x) => names(strings(x?.uses)))
    .map((x) => ({ ref: `cookbook:${x.id}`, id: String(x.id), question: String(x.question ?? ''), cypher: String(x.cypher ?? '').trim(), teaches: String(x.teaches ?? '') }));
  const properties = Object.entries(map(def.properties)).map(([pid, p]) => propertyEntry(doc, at, def, pid, map(p)));
  const base = {
    ref: at,
    kind: r.kind,
    id: r.id,
    focus,
    description: typeof def.description === 'string' ? def.description : '',
    aliases: strings(def.aliases),
    reference: typeof def.reference === 'string' ? def.reference : null,
    count: rowCounts[at] ?? null,
    properties,
    guidance,
    cookbook,
  };
  if (r.kind === 'node') {
    const label = nodeLabel(def);
    const labels = map(def.labels);
    /** @type {Array<{ref: string, label: string, how: 'optional' | 'implied'}>} */ const members = [];
    for (const [id, n] of Object.entries(nodes)) {
      for (const how of /** @type {const} */ (['optional', 'implied'])) if ((map(n.labels)[how] ?? []).includes(label)) members.push({ ref: `node:${id}`, label: nodeLabel(n), how });
    }
    const roleRef = (/** @type {string} */ l) => { const id = Object.keys(nodes).find((k) => nodeLabel(nodes[k]) === l); return id ? `node:${id}` : null; };
    const relationships = [];
    for (const [id, rel] of Object.entries(rels)) {
      if (rel.from?.node === r.id) relationships.push({ ref: `relationship:${id}`, type: String(rel.type), direction: 'out', other: labelOfId(rel.to?.node), otherRef: `node:${rel.to?.node}` });
      if (rel.to?.node === r.id && rel.from?.node !== r.id) relationships.push({ ref: `relationship:${id}`, type: String(rel.type), direction: 'in', other: labelOfId(rel.from?.node), otherRef: `node:${rel.from?.node}` });
    }
    return {
      ...base,
      title: `:${label}`,
      label,
      labels: {
        identifier: label,
        optional: strings(labels.optional).map((l) => ({ label: l, ref: roleRef(l) })),
        implied: strings(labels.implied).map((l) => ({ label: l, ref: roleRef(l) })),
      },
      members,
      relationships,
      colour: typeof map(map(def.extensions).display).colour === 'string' ? map(map(def.extensions).display).colour : null,
    };
  }
  const end = (/** @type {any} */ e) => {
    let words = null;
    try { words = bound(e)?.words ?? null; } catch { words = null; }
    return { ref: `node:${e?.node}`, label: labelOfId(e?.node), count: words };
  };
  const from = end(def.from);
  const to = end(def.to);
  return {
    ...base,
    title: `:${def.type}`,
    type: String(def.type),
    from,
    to,
    pattern: `(:${from.label})-[:${def.type}]->(:${to.label})`,
  };
}
