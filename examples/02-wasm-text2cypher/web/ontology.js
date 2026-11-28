/**
 * ontology.js: reading an Ontology Graph Spec document as a plain object (lib/ogs.mjs parse), for
 * the page, the engine worker and the Node harness. Pure: it imports only conformance.js.
 *
 * What the linter needs:
 *   nodeLabel(node)             the identifying label (`label`, else `labels.identifier`)
 *   relationshipSignature(doc, relId)   [type, from label, to label]
 *   undirectedIds(doc)          the relationship types the document says to match without direction
 *                               (its description, or a guidance rule naming it, says "without direction")
 *
 * What the page's Ontology view shows (web/view-ontology.js), each a function of the document:
 *   parseRef(ref)               {kind, id, holder}: a reference in the document's own form
 *                               (node:<id>, relationship:<id>, property:<holder>.<id>, index:<node>.<id>,
 *                               guidance:<id>, cookbook:<id>, vocabulary:<holder>.<property>)
 *   entryOf(doc, ref)           the entry a reference opens (its ref), or null: a property or an index
 *                               opens its holder; a node type, relationship type, rule, worked example or
 *                               vocabulary opens itself
 *   counts(doc, manifest)       {ref: rows} for node and relationship types, from data/tables/manifest.json
 *   picture(doc, counts)        what to draw: node types where extensions.display puts them, in its
 *                               colour, with its theme; relationship types; the shared labels each member carries
 *   themes(doc)                 the display themes in the document's order, each with its node types' colours
 *   entry(doc, ref, counts)     everything the document says of one entry (NOTES D36): a node type's
 *                               description, aliases, reference, labels, key, properties (type, required,
 *                               unique, indexed, vocabulary, pattern, range, description), relationships,
 *                               rules and worked examples; a relationship type's ends, meaning, direction
 *                               rule, declared counts and properties; a rule's, a worked example's or a
 *                               vocabulary's text and the elements it is about
 *   elementsOf(doc, ref)        the node and relationship types an entry is drawn as on the picture
 *   displayName(doc, ref)       a reference as a reader writes it (:Organization, Organization.name, ...)
 *   index(doc)                  every entry by kind, for the view's index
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

/** The repository's own additions to the document. @param {Record<string, any>} doc */
const custom = (doc) => map(map(map(doc.extensions).custom)['relate-examples']);
/** @param {unknown} v @returns {string[]} */
const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
/** @param {unknown} v @returns {any[]} */
const listOf = (v) => (Array.isArray(v) ? v : []);

/**
 * The relationship types (by id) the document says to match without direction: its description says
 * "without direction", or a guidance rule that says so names it. The linter's `directed-link` rule
 * and the Ontology view's direction rule both read this.
 * @param {Record<string, any>} doc @returns {Set<string>}
 */
export function undirectedIds(doc) {
  /** @type {Set<string>} */ const out = new Set();
  for (const [id, rel] of Object.entries(map(doc.relationships))) if (/without direction/i.test(String(rel.description ?? ''))) out.add(id);
  for (const g of listOf(custom(doc).guidance)) {
    if (!/without direction/i.test(String(g?.rule ?? ''))) continue;
    for (const e of strings(g.elements)) if (e.startsWith('relationship:')) out.add(e.slice('relationship:'.length));
  }
  return out;
}

// ---- the Ontology view's reading of the document ---------------------------------------------------

const REF = /^(node|relationship|property|index|guidance|cookbook|vocabulary):([^.]+)(?:\.(.+))?$/;

/**
 * A reference in the document's own form, split: property:organization.name is
 * {kind: 'property', id: 'name', holder: 'organization'}; node:person is {kind: 'node', id: 'person', holder: null}.
 * A vocabulary is named by the property it belongs to (its `element`): vocabulary:investment.series.
 * @param {string} ref @returns {{kind: string, id: string, holder: string | null} | null}
 */
export function parseRef(ref) {
  const m = REF.exec(String(ref ?? ''));
  if (!m) return null;
  if (m[1] === 'property' || m[1] === 'index' || m[1] === 'vocabulary') return m[3] ? { kind: m[1], id: m[3], holder: m[2] } : null;
  return m[3] ? null : { kind: m[1], id: m[2], holder: null };
}

/** A vocabulary's `by`: its keys explain the first character of a value (a CPC code's section letter), not the whole value. */
export const FIRST_CHARACTER = 'first-character';

/** The vocabulary entries, each with its reference. @param {Record<string, any>} doc */
function vocabularies(doc) {
  return listOf(custom(doc).vocabulary).filter((v) => /^property:[^.]+\..+$/.test(String(v?.element ?? '')))
    .map((v) => ({ ref: `vocabulary:${String(v.element).slice('property:'.length)}`, v }));
}

/** The vocabulary that describes a property, as its reference, or null. @param {Record<string, any>} doc @param {string} propertyRef */
export function vocabularyFor(doc, propertyRef) {
  return vocabularies(doc).find(({ v }) => v.element === propertyRef || strings(v.elements).includes(propertyRef))?.ref ?? null;
}

/**
 * The entry a reference opens, as its reference: a property or an index opens its holder; a node type,
 * relationship type, rule, worked example or vocabulary opens itself. null when the document has no
 * such element.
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
    const holder = nodes[h] ?? rels[h];
    if (!holder) return null;
    if (r.kind === 'property' && !map(holder.properties)[r.id]) return null;
    if (r.kind === 'index' && !map(map(holder.extensions).indexes)[r.id]) return null;
    return nodes[h] ? `node:${h}` : `relationship:${h}`;
  }
  if (r.kind === 'vocabulary') return vocabularies(doc).some((x) => x.ref === ref) ? ref : null;
  const list = r.kind === 'guidance' ? custom(doc).guidance : custom(doc).cookbook;
  return listOf(list).some((x) => x?.id === r.id) ? ref : null;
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

/** A node type's display theme (extensions.display.custom.relate-examples.theme), or null. @param {any} n */
const themeOf = (n) => {
  const t = map(map(map(map(n?.extensions).display).custom)['relate-examples']).theme;
  return typeof t === 'string' && t ? t : null;
};

/**
 * What the Ontology view draws: a circle per node type at its extensions.display x and y (layout
 * units of the document's own drawing), in its display colour, with its theme; a line per relationship
 * type; and, for each shared label, a thin line from each node type that carries it (optional or implied).
 * @param {Record<string, any>} doc @param {Record<string, number>} [rowCounts] counts(doc, manifest)
 */
export function picture(doc, rowCounts = {}) {
  const nodes = map(doc.nodes);
  /** @type {Record<string, string>} */ const idOfLabel = {};
  for (const [id, n] of Object.entries(nodes)) idOfLabel[nodeLabel(n)] = id;
  const out = {
    /** @type {Array<{ref: string, id: string, label: string, x: number, y: number, tall: {x: number, y: number} | null, colour: string | null, theme: string | null, count: number | null}>} */ nodes: [],
    /** @type {Array<{ref: string, type: string, from: string, to: string, count: number | null}>} */ rels: [],
    /** @type {Array<{key: string, from: string, to: string, how: 'optional' | 'implied'}>} */ roles: [],
  };
  for (const [id, n] of Object.entries(nodes)) {
    const d = map(map(n.extensions).display);
    // where the node type sits on a picture taller than wide (a phone), when the document says (this repository's addition)
    const t = map(map(map(d.custom)['relate-examples']).tall);
    out.nodes.push({ ref: `node:${id}`, id, label: nodeLabel(n), x: Number(d.x) || 0, y: Number(d.y) || 0, tall: Number.isFinite(t.x) && Number.isFinite(t.y) ? { x: t.x, y: t.y } : null,
      colour: typeof d.colour === 'string' ? d.colour : null, theme: themeOf(n), count: rowCounts[`node:${id}`] ?? null });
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

/**
 * The display themes, in the order the document first uses them, each with its node types and their
 * colours: what the picture's legend says a colour stands for.
 * @param {Record<string, any>} doc @returns {Array<{theme: string, nodes: Array<{ref: string, label: string, colour: string | null}>}>}
 */
export function themes(doc) {
  /** @type {Map<string, Array<{ref: string, label: string, colour: string | null}>>} */ const out = new Map();
  for (const [id, n] of Object.entries(map(doc.nodes))) {
    const t = themeOf(n) ?? 'other';
    const colour = map(map(n.extensions).display).colour;
    out.set(t, [...(out.get(t) ?? []), { ref: `node:${id}`, label: nodeLabel(n), colour: typeof colour === 'string' ? colour : null }]);
  }
  return [...out].map(([theme, nodes]) => ({ theme, nodes }));
}

/** Words for a kebab-case id: head-office-meta -> 'head office meta'. @param {string} id */
const idWords = (id) => String(id).replaceAll('-', ' ');

/**
 * A reference as a reader writes it: `:Organization`, `:HAS_CEO`, `Organization.nbEmployees`, an
 * index's database name, a rule's id in words, a worked example's question, `values of Investment.series`.
 * Anything the document lacks comes back as it is.
 * @param {Record<string, any>} doc @param {string} ref
 */
export function displayName(doc, ref) {
  const r = parseRef(ref);
  if (!r) return ref;
  const nodes = map(doc.nodes);
  const rels = map(doc.relationships);
  const holderName = (/** @type {string} */ h) => (nodes[h] ? nodeLabel(nodes[h]) : rels[h] ? String(rels[h].type) : h);
  if (r.kind === 'node') return nodes[r.id] ? `:${nodeLabel(nodes[r.id])}` : ref;
  if (r.kind === 'relationship') return rels[r.id] ? `:${rels[r.id].type}` : ref;
  if (r.kind === 'property' || r.kind === 'vocabulary') {
    const h = /** @type {string} */ (r.holder);
    const p = map(map((nodes[h] ?? rels[h])?.properties)[r.id]);
    const name = `${holderName(h)}.${String(p.name ?? r.id)}`;
    return r.kind === 'vocabulary' ? `values of ${name}` : name;
  }
  if (r.kind === 'index') return String(map(map(map(nodes[/** @type {string} */ (r.holder)]?.extensions).indexes)[r.id]).name ?? r.id);
  if (r.kind === 'guidance') return idWords(r.id);
  const c = listOf(custom(doc).cookbook).find((x) => x?.id === r.id);
  return c ? String(c.question ?? r.id) : idWords(r.id);
}

/**
 * The node and relationship types an entry is drawn as on the picture: itself; a property's or an
 * index's holder; for a rule, a worked example or a vocabulary, the holders of the elements it names.
 * @param {Record<string, any>} doc @param {string} ref @returns {string[]}
 */
export function elementsOf(doc, ref) {
  const r = parseRef(ref);
  if (!r) return [];
  const nodes = map(doc.nodes);
  if (r.kind === 'node' || r.kind === 'relationship') return entryOf(doc, ref) ? [ref] : [];
  if (r.kind === 'property' || r.kind === 'index' || r.kind === 'vocabulary') {
    const h = /** @type {string} */ (r.holder);
    const refs = [nodes[h] ? `node:${h}` : `relationship:${h}`];
    if (r.kind === 'vocabulary') {
      const v = vocabularies(doc).find((x) => x.ref === ref)?.v;
      for (const e of strings(v?.elements)) refs.push(...elementsOf(doc, e));
    }
    return [...new Set(refs)].filter((x) => entryOf(doc, x));
  }
  const list = r.kind === 'guidance' ? custom(doc).guidance : custom(doc).cookbook;
  const item = listOf(list).find((x) => x?.id === r.id);
  const refs = strings(r.kind === 'guidance' ? item?.elements : item?.uses).flatMap((x) => elementsOf(doc, x));
  return [...new Set(refs)];
}

/** Every entry by kind, in the document's order: what the view's index lists. @param {Record<string, any>} doc */
export function index(doc) {
  const c = custom(doc);
  return {
    nodes: Object.keys(map(doc.nodes)).map((id) => `node:${id}`),
    relationships: Object.keys(map(doc.relationships)).map((id) => `relationship:${id}`),
    vocabularies: vocabularies(doc).map((x) => x.ref),
    guidance: listOf(c.guidance).map((g) => `guidance:${g.id}`),
    cookbook: listOf(c.cookbook).map((x) => `cookbook:${x.id}`),
  };
}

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
  const vocabularyRef = vocabularyFor(doc, ref);
  const voc = vocabularyRef ? vocabularies(doc).find((x) => x.ref === vocabularyRef)?.v : null;
  const range = listOf(c.ranges).find((x) => x?.element === ref) ?? null;
  const oneOf = Array.isArray(p.one_of) ? p.one_of.map(String) : null;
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
    /** Every node or relationship has it: a KEY or an EXISTS constraint. */
    required: has('KEY') || has('EXISTS'),
    /** No two share a value: a KEY or a UNIQUE constraint. */
    unique: has('KEY') || has('UNIQUE'),
    key: has('KEY'),
    indexes,
    oneOf,
    pattern: typeof p.pattern === 'string' ? p.pattern : null,
    vocabulary: voc ? {
      ref: /** @type {string} */ (vocabularyRef),
      values: Object.entries(map(voc.values)).map(([v, meaning]) => [v, String(meaning)]),
      note: typeof voc.note === 'string' ? voc.note : null,
      by: voc.by === FIRST_CHARACTER ? FIRST_CHARACTER : null,
      shared: [String(voc.element), ...strings(voc.elements)].filter((x, i, a) => x !== ref && a.indexOf(x) === i),
      owner: voc.element === ref,
    } : null,
    range: range ? { min: range.min ?? null, max: range.max ?? null, unit: range.unit ?? null, note: range.note ?? null } : null,
  };
}

/** The rules and worked examples that name an element, or an element of an entry. @param {Record<string, any>} doc @param {string} at */
function namedBy(doc, at) {
  const c = custom(doc);
  const names = (/** @type {string[]} */ refs) => refs.some((x) => x === at || entryOf(doc, x) === at);
  return {
    guidance: listOf(c.guidance).filter((g) => names(strings(g?.elements)))
      .map((g) => ({ ref: `guidance:${g.id}`, id: String(g.id), title: idWords(g.id), rule: String(g.rule ?? '').replace(/\s+/g, ' ').trim() })),
    cookbook: listOf(c.cookbook).filter((x) => names(strings(x?.uses)))
      .map((x) => ({ ref: `cookbook:${x.id}`, id: String(x.id), question: String(x.question ?? ''), cypher: String(x.cypher ?? '').trim(), teaches: String(x.teaches ?? '').replace(/\s+/g, ' ').trim() })),
  };
}

/** @param {Record<string, any>} doc @param {string[]} refs */
const linksOf = (doc, refs) => [...new Set(refs)].map((x) => ({ ref: x, name: displayName(doc, x), known: !!entryOf(doc, x) }));

/**
 * Everything the document says of one entry, for the Ontology view. A property or an index reference
 * opens its holder with `focus` on it. null when the document has no such element.
 * @param {Record<string, any>} doc @param {string} ref @param {Record<string, number>} [rowCounts]
 */
export function entry(doc, ref, rowCounts = {}) {
  const at = entryOf(doc, ref);
  if (!at) return null;
  const r = /** @type {{kind: string, id: string, holder: string | null}} */ (parseRef(at));
  const nodes = map(doc.nodes);
  const rels = map(doc.relationships);
  const c = custom(doc);

  if (r.kind === 'guidance') {
    const g = listOf(c.guidance).find((x) => x?.id === r.id);
    return { ref: at, kind: 'guidance', id: r.id, focus: null, title: idWords(r.id), description: String(g.rule ?? '').replace(/\s+/g, ' ').trim(),
      elements: linksOf(doc, strings(g.elements)), drawn: elementsOf(doc, at) };
  }
  if (r.kind === 'cookbook') {
    const x = listOf(c.cookbook).find((y) => y?.id === r.id);
    return { ref: at, kind: 'cookbook', id: r.id, focus: null, title: String(x.question ?? r.id), description: String(x.teaches ?? '').replace(/\s+/g, ' ').trim(),
      question: String(x.question ?? ''), cypher: String(x.cypher ?? '').trim(), elements: linksOf(doc, strings(x.uses)), drawn: elementsOf(doc, at) };
  }
  if (r.kind === 'vocabulary') {
    const v = /** @type {any} */ (vocabularies(doc).find((x) => x.ref === at)?.v);
    const owner = String(v.element);
    const holder = /** @type {string} */ (r.holder);
    const p = map(map((nodes[holder] ?? rels[holder])?.properties)[r.id]);
    return { ref: at, kind: 'vocabulary', id: r.id, focus: null, title: displayName(doc, at), description: typeof v.note === 'string' ? v.note : '',
      by: v.by === FIRST_CHARACTER ? FIRST_CHARACTER : null,
      property: { ref: owner, name: displayName(doc, owner) }, oneOf: Array.isArray(p.one_of) ? p.one_of.map(String) : null,
      values: Object.entries(map(v.values)).map(([val, meaning]) => [val, String(meaning).replace(/\s+/g, ' ').trim()]),
      elements: linksOf(doc, [owner, ...strings(v.elements)]), drawn: elementsOf(doc, at), ...namedBy(doc, owner) };
  }

  const def = r.kind === 'node' ? map(nodes[r.id]) : map(rels[r.id]);
  const focus = ref !== at ? ref : null;
  const labelOfId = (/** @type {string} */ id) => (nodes[id] ? nodeLabel(nodes[id]) : id);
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
    drawn: [at],
    ...namedBy(doc, at),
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
    const key = constraintsOf(def).filter((k) => k.type === 'KEY').flatMap((k) => k.properties)
      .map((pid) => ({ ref: `property:${r.id}.${pid}`, name: String(map(map(def.properties)[pid]).name ?? pid) }));
    return {
      ...base,
      title: `:${label}`,
      label,
      labels: {
        identifier: label,
        optional: strings(labels.optional).map((l) => ({ label: l, ref: roleRef(l) })),
        implied: strings(labels.implied).map((l) => ({ label: l, ref: roleRef(l) })),
      },
      key,
      members,
      relationships,
      colour: typeof map(map(def.extensions).display).colour === 'string' ? map(map(def.extensions).display).colour : null,
      theme: themeOf(def),
    };
  }
  /** @param {any} e @param {'from' | 'to'} side */
  const end = (e, side) => {
    /** @type {{words: string, min: number, max: number | null} | null} */ let declared = null;
    try {
      const b = bound(e);
      if (b) {
        const min = Number(b.params.count ?? b.params.min ?? 0);
        const max = b.params.count !== undefined ? Number(b.params.count) : b.params.max !== undefined ? Number(b.params.max) : null;
        declared = { words: b.words, min, max };
      }
    } catch { declared = null; }
    const label = labelOfId(e?.node);
    return { ref: `node:${e?.node}`, label, count: declared?.words ?? null, declared,
      says: declared ? `each :${label} has ${declared.words} ${side === 'from' ? 'going out' : 'coming in'}` : null };
  };
  const from = end(def.from, 'from');
  const to = end(def.to, 'to');
  const undirected = undirectedIds(doc).has(r.id);
  const type = String(def.type);
  return {
    ...base,
    title: `:${type}`,
    type,
    from,
    to,
    pattern: `(:${from.label})-[:${type}]->(:${to.label})`,
    direction: undirected
      ? { undirected: true, pattern: `(a)-[:${type}]-(b)`, words: `Match it without direction, (a)-[:${type}]-(b): the document says it is recorded from one side only, so a direction would miss the links stored the other way.` }
      : { undirected: false, pattern: `(:${from.label})-[:${type}]->(:${to.label})`, words: from.label === to.label
        ? `Write it in its direction: both ends are :${from.label}, so which one the arrow leaves is what the link means. Written the other way, it finds the other side's links.`
        : `Write it from :${from.label} to :${to.label}. Written the other way, it finds nothing: no :${type} runs from :${to.label}.` },
  };
}
