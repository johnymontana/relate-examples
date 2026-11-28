// @ts-check
/**
 * curation.js (NOTES D56): what people added to the schema-only document, as a structured comparison and
 * not a text diff. The schema-only document (data/companies.schema.json) is what the database can tell a
 * model about itself, read from the engine's catalogue; the curated one (data/companies.ontology.yaml) is
 * what people wrote on top. This module counts each kind of addition in both documents with the same code
 * (so a zero for the schema-only document is measured, never assumed), says where it sits, and sets one
 * element's two versions side by side. The Ontology view's Document section draws it; harness/docview.mjs
 * computes the same numbers and words, and harness/drive.mjs compares the page with them.
 *
 *   KINDS                       the kinds of addition, in the order the section lists them
 *   additions(doc)              {kind id: {count, unit, elements, byType, holders, detail, example}}
 *   whereWords(byType)          "17 node types, 26 relationship types and 83 properties"
 *   curationView(doc, schemaDoc)  the kinds table: each kind's count in both documents, where, parts, an example
 *   compareElement(doc, schemaDoc, ref)   one node type or relationship type, both versions: the facts it has
 *                               in both, the facets each document holds, and a row per property
 *   twinOf(schemaDoc, doc, ref) the schema-only document's node or relationship type for a curated one
 *   holderRefs(doc)             every node type then every relationship type, as references
 *
 * Imports conformance.js and ontology.js only; no DOM.
 */
import { bound, constraintsOf } from './conformance.js';
import { displayName, elementsOf, entryOf, nodeLabel, parseRef } from './ontology.js';

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});
/** @param {unknown} v @returns {any[]} */
const list = (v) => (Array.isArray(v) ? v : []);
/** @param {unknown} v @returns {string[]} */
const strings = (v) => list(v).filter((x) => typeof x === 'string');
/** @param {unknown} v */
const text = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
/** The repository's own additions to a document. @param {Record<string, any>} doc */
const own = (doc) => map(map(map(doc.extensions).custom)['relate-examples']);

/** A kind of addition: what it is in a sentence, and the layer of the grounded prompt it feeds (null: no prompt uses it). */
export const KINDS = Object.freeze(/** @type {Array<{id: string, name: string, what: string, layer: string | null}>} */ ([
  { id: 'descriptions', name: 'Descriptions', what: 'What each part of the model means, in plain words.', layer: 'descriptions' },
  { id: 'aliases', name: 'Other names', what: 'The words people use for the same thing.', layer: 'aliases' },
  { id: 'vocabularies', name: 'Vocabularies', what: 'The values a property may take and what each one means, the pattern a value follows and the range it stays in.', layer: 'vocabularies' },
  { id: 'rules', name: 'Rules and guidance', what: 'Rules for a query writer, where the data has a trap.', layer: 'guidance' },
  { id: 'examples', name: 'Worked examples', what: 'A question with the query that answers it, and the lesson in it.', layer: 'cookbook' },
  { id: 'counts', name: 'Declared counts', what: 'How many relationships of a type a node has at each end.', layer: 'labels' },
  { id: 'labels', name: 'Shared labels', what: 'Which node types also carry another label, such as Investor or Place.', layer: 'labels' },
  { id: 'references', name: 'Reference links', what: 'A link to a public definition of the thing: schema.org, Wikipedia, ISO.', layer: null },
  { id: 'display', name: 'Display settings', what: 'Where each node type sits on the picture, its colour, its theme and the property that captions it.', layer: null },
  { id: 'loading', name: 'Tables and mappings', what: 'How the data files load into the model: the tables, the mappings and the loading settings.', layer: null },
]));

/** @typedef {'document' | 'node' | 'relationship' | 'property' | 'index'} ElementType */
const TYPE_WORDS = /** @type {Record<ElementType, [string, string]>} */ ({
  document: ['the document as a whole', 'the document as a whole'], node: ['node type', 'node types'], relationship: ['relationship type', 'relationship types'],
  property: ['property', 'properties'], index: ['index', 'indexes'],
});
const TYPES = /** @type {const} */ (['document', 'node', 'relationship', 'property', 'index']);

/** Every node type, then every relationship type, as references. @param {Record<string, any>} doc */
export function holderRefs(doc) {
  return [...Object.keys(map(doc.nodes)).map((id) => `node:${id}`), ...Object.keys(map(doc.relationships)).map((id) => `relationship:${id}`)];
}

/**
 * Every element a document can say something about: the document, each node and relationship type, each
 * property and each index, with the holder it belongs to.
 * @param {Record<string, any>} doc
 * @returns {Array<{ref: string, type: ElementType, holder: string | null, def: Record<string, any>}>}
 */
function elementsOfDoc(doc) {
  /** @type {Array<{ref: string, type: ElementType, holder: string | null, def: Record<string, any>}>} */ const out = [{ ref: 'document', type: 'document', holder: null, def: doc }];
  for (const [kind, all] of /** @type {const} */ ([['node', map(doc.nodes)], ['relationship', map(doc.relationships)]])) {
    for (const [id, h] of Object.entries(all)) {
      const hr = `${kind}:${id}`;
      out.push({ ref: hr, type: kind, holder: hr, def: h });
      for (const [pid, p] of Object.entries(map(h.properties))) out.push({ ref: `property:${id}.${pid}`, type: 'property', holder: hr, def: map(p) });
      for (const [iid, x] of Object.entries(map(map(h.extensions).indexes))) out.push({ ref: `index:${id}.${iid}`, type: 'index', holder: hr, def: map(x) });
    }
  }
  return out;
}

/**
 * Each kind of addition a document holds. `count` is the headline in `unit`; `elements` the distinct things
 * it is attached to (references; a rule or a worked example is attached to what it names); `byType` how many
 * of those are of each type; `holders` how many items sit under each node or relationship type (in the
 * document's order, the document itself last); `detail` the parts of the count; `example` one case, quoted.
 * @param {Record<string, any>} doc
 */
export function additions(doc) {
  const els = elementsOfDoc(doc);
  const byRef = new Map(els.map((e) => [e.ref, e]));
  const order = [...holderRefs(doc), 'document'];
  const custom = own(doc);
  /** @param {string[]} refs */
  const tally = (refs) => {
    /** @type {Record<ElementType, number>} */ const byType = { document: 0, node: 0, relationship: 0, property: 0, index: 0 };
    for (const r of refs) {
      const e = byRef.get(r);
      if (e) byType[e.type]++;
      else { const k = parseRef(r)?.kind; if (k === 'node' || k === 'relationship' || k === 'property' || k === 'index') byType[k]++; }
    }
    return byType;
  };
  /** @param {Map<string, number>} m */
  const heldBy = (m) => order.filter((r) => m.has(r)).map((r) => /** @type {[string, number]} */ ([r, /** @type {number} */ (m.get(r))]));
  /** @type {Record<string, any>} */ const out = {};
  /** @param {string} id @param {number} count @param {string} unit @param {string[]} elements @param {Map<string, number>} holders @param {string[]} detail @param {string | null} example */
  const put = (id, count, unit, elements, holders, detail, example) => {
    const uniq = [...new Set(elements)];
    out[id] = { count, unit, elements: uniq, byType: tally(uniq), holders: heldBy(holders), detail, example };
  };
  /** @param {string[]} refs @param {Map<string, number>} m one item at each holder */
  const addHolders = (refs, m) => { for (const h of new Set(refs.map((r) => byRef.get(r)?.holder ?? 'document'))) m.set(h, (m.get(h) ?? 0) + 1); };
  const words = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many = `${one}s`) => `${new Intl.NumberFormat('en-US').format(n)} ${n === 1 ? one : many}`;

  // descriptions
  {
    const have = els.filter((e) => text(e.def.description));
    const m = new Map(); for (const e of have) m.set(e.holder ?? 'document', (m.get(e.holder ?? 'document') ?? 0) + 1);
    const chars = have.reduce((s, e) => s + text(e.def.description).length, 0);
    const ex = have.find((e) => e.ref === 'node:organization') ?? have.find((e) => e.type === 'node');
    put('descriptions', have.length, 'descriptions', have.map((e) => e.ref), m, [`${words(chars, 'character')} of text`],
      ex ? `${ex.ref === 'document' ? 'The document' : displayName(doc, ex.ref)}: ${text(ex.def.description).slice(0, 110).trimEnd()}…` : null);
  }
  // other names
  {
    const have = els.filter((e) => strings(e.def.aliases).length);
    const n = have.reduce((s, e) => s + strings(e.def.aliases).length, 0);
    const m = new Map(); for (const e of have) m.set(e.holder ?? 'document', (m.get(e.holder ?? 'document') ?? 0) + strings(e.def.aliases).length);
    const ex = have.find((e) => e.ref === 'node:organization') ?? have[0];
    put('aliases', n, 'aliases', have.map((e) => e.ref), m, [`on ${words(have.length, 'element')}`], ex ? `${displayName(doc, ex.ref)} is also called ${strings(ex.def.aliases).slice(0, 4).join(', ')}` : null);
  }
  // vocabularies, patterns and ranges
  {
    const props = els.filter((e) => e.type === 'property');
    const lists = props.filter((e) => Array.isArray(e.def.one_of));
    const notes = list(custom.vocabulary).filter((v) => byRef.has(String(v?.element)));
    const patterns = props.filter((e) => typeof e.def.pattern === 'string');
    const ranges = list(custom.ranges).filter((r) => byRef.has(String(r?.element)));
    const refs = [...lists.map((e) => e.ref), ...notes.flatMap((v) => [String(v.element), ...strings(v.elements)].filter((r) => byRef.has(r))), ...patterns.map((e) => e.ref), ...ranges.map((r) => String(r.element))];
    const m = new Map(); for (const r of new Set(refs)) { const h = byRef.get(r)?.holder ?? 'document'; m.set(h, (m.get(h) ?? 0) + 1); }
    const values = lists.reduce((s, e) => s + list(e.def.one_of).length, 0);
    const explained = notes.reduce((s, v) => s + Object.keys(map(v.values)).length, 0);
    const ex = notes[0];
    put('vocabularies', new Set(refs).size, 'elements', refs, m, [
      `${words(lists.length, 'list')} of allowed values (${words(values, 'value')})`, `${words(notes.length, 'note')} saying what values mean (${words(explained, 'value')} explained)`,
      words(patterns.length, 'pattern'), words(ranges.length, 'range')],
    ex ? `${displayName(doc, String(ex.element))}: ${Object.entries(map(ex.values)).slice(0, 2).map(([k, v]) => `${k} (${text(v).slice(0, 40).trimEnd()}…)`).join(', ')}` : null);
  }
  // rules and examples: what they name
  for (const [id, items, key, unit] of /** @type {const} */ ([['rules', list(custom.guidance), 'elements', 'rules'], ['examples', list(custom.cookbook), 'uses', 'worked examples']])) {
    const named = items.flatMap((g) => strings(g?.[key]));
    const m = new Map();
    for (const g of items) for (const h of new Set(strings(g?.[key]).map((r) => byRef.get(r)?.holder ?? null).filter((x) => x !== null))) m.set(h, (m.get(h) ?? 0) + 1);
    const ex = items[0];
    put(id, items.length, unit, named, m, [`naming ${words(new Set(named).size, 'element')}`],
      ex ? (id === 'rules' ? `${text(ex.rule).slice(0, 120).trimEnd()}…` : text(ex.question)) : null);
  }
  // declared counts
  {
    const rels = Object.entries(map(doc.relationships));
    /** @type {string[]} */ const ends = [];
    /** @type {string[]} */ const refs = [];
    const m = new Map();
    for (const [rid, r] of rels) for (const side of /** @type {const} */ (['from', 'to'])) {
      let b = null;
      try { b = bound(r[side]); } catch { b = null; }
      if (b) { ends.push(`${rid}.${side}`); refs.push(`relationship:${rid}`); m.set(`relationship:${rid}`, (m.get(`relationship:${rid}`) ?? 0) + 1); }
    }
    const ex = rels.find(([, r]) => { try { return bound(r.from); } catch { return false; } });
    put('counts', ends.length, 'ends', refs, m, [`on ${words(new Set(refs).size, 'relationship type')}`],
      ex ? `each :${nodeLabel(map(doc.nodes)[ex[1].from.node] ?? {})} has ${bound(ex[1].from)?.words} going out :${ex[1].type}` : null);
  }
  // shared labels
  {
    const have = Object.entries(map(doc.nodes)).filter(([, n]) => strings(map(n.labels).optional).length || strings(map(n.labels).implied).length);
    const n = have.reduce((s, [, x]) => s + strings(map(x.labels).optional).length + strings(map(x.labels).implied).length, 0);
    const m = new Map(have.map(([id, x]) => [`node:${id}`, strings(map(x.labels).optional).length + strings(map(x.labels).implied).length]));
    const ex = have[0];
    put('labels', n, 'labels', have.map(([id]) => `node:${id}`), m, [`on ${words(have.length, 'node type')}`],
      ex ? `${nodeLabel(ex[1])} is also ${[...strings(map(ex[1].labels).optional), ...strings(map(ex[1].labels).implied)].join(', ')}` : null);
  }
  // reference links
  {
    const have = els.filter((e) => typeof e.def.reference === 'string');
    const m = new Map(); for (const e of have) m.set(e.holder ?? 'document', (m.get(e.holder ?? 'document') ?? 0) + 1);
    const ex = have.find((e) => e.ref === 'node:organization') ?? have[0];
    put('references', have.length, 'links', have.map((e) => e.ref), m, [], ex ? `${displayName(doc, ex.ref)}: ${ex.def.reference}` : null);
  }
  // display settings
  {
    const have = els.filter((e) => e.type === 'node' && map(map(e.def.extensions).display).colour !== undefined);
    const withCaption = have.filter((e) => typeof map(map(map(map(e.def.extensions).display).custom)['relate-examples']).caption === 'string').length;
    const m = new Map(have.map((e) => [e.ref, 1]));
    const ex = have[0];
    put('display', have.length, 'node types', have.map((e) => e.ref), m, [`${words(withCaption, 'caption property', 'caption properties')}`],
      ex ? `${displayName(doc, ex.ref)} in ${map(map(ex.def.extensions).display).colour} at (${map(map(ex.def.extensions).display).x}, ${map(map(ex.def.extensions).display).y})` : null);
  }
  // tables and mappings
  {
    const tables = Object.values(map(map(doc.extensions).data_source_tables));
    const mappings = Object.values(map(map(doc.extensions).data_source_mappings)).flatMap(list);
    const columns = tables.reduce((s, t) => s + list(map(t).columns).length, 0);
    const settings = Object.keys(map(custom.loading)).length;
    const m = new Map(); if (tables.length || mappings.length) m.set('document', tables.length + mappings.length);
    put('loading', tables.length, 'tables', tables.length || mappings.length ? ['document'] : [], m,
      [`${words(columns, 'column')}`, words(mappings.length, 'mapping'), `${words(settings, 'loading setting')}`], tables.length ? `organization.csv, with ${words(list(map(tables[0]).columns).length, 'column')}` : null);
  }
  return out;
}

/**
 * Where a kind sits, in words: "17 node types, 26 relationship types and 83 properties".
 * @param {Record<ElementType, number>} byType
 */
export function whereWords(byType) {
  const parts = TYPES.filter((t) => byType[t] > 0).map((t) => (t === 'document' ? TYPE_WORDS.document[0] : `${new Intl.NumberFormat('en-US').format(byType[t])} ${TYPE_WORDS[t][byType[t] === 1 ? 0 : 1]}`));
  return parts.length === 0 ? 'nowhere' : parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * The kinds table as the section draws it: each kind with its count in the schema-only document (measured
 * the same way) and in the curated one, where it sits, its parts, one example from the curated document, and
 * the node and relationship types it sits under.
 * @param {Record<string, any>} doc @param {Record<string, any>} schemaDoc
 */
export function curationView(doc, schemaDoc) {
  const a = additions(doc);
  const b = additions(schemaDoc);
  return KINDS.map((k) => ({
    ...k, schema: /** @type {number} */ (b[k.id].count), curated: /** @type {number} */ (a[k.id].count), unit: /** @type {string} */ (a[k.id].unit),
    elements: /** @type {string[]} */ (a[k.id].elements).length, where: whereWords(a[k.id].byType), byType: /** @type {Record<ElementType, number>} */ (a[k.id].byType),
    detail: /** @type {string[]} */ (a[k.id].detail), example: /** @type {string | null} */ (a[k.id].example), holders: /** @type {Array<[string, number]>} */ (a[k.id].holders),
  }));
}

// ---- one element, both versions ----------------------------------------------------------------------

/**
 * The schema-only document's version of a curated node type or relationship type: a node type by its label, a
 * relationship type by its type and its ends' labels. null when there is none.
 * @param {Record<string, any>} schemaDoc @param {Record<string, any>} doc @param {string} ref @returns {{ref: string, def: Record<string, any>} | null}
 */
export function twinOf(schemaDoc, doc, ref) {
  const r = parseRef(ref);
  if (!r || (r.kind !== 'node' && r.kind !== 'relationship')) return null;
  if (r.kind === 'node') {
    const label = nodeLabel(map(doc.nodes)[r.id]);
    const hit = Object.entries(map(schemaDoc.nodes)).find(([, n]) => nodeLabel(n) === label);
    return hit ? { ref: `node:${hit[0]}`, def: hit[1] } : null;
  }
  const rel = map(doc.relationships)[r.id];
  const ends = (/** @type {Record<string, any>} */ d, /** @type {any} */ x) => `${nodeLabel(map(d.nodes)[x.from?.node] ?? {})}>${nodeLabel(map(d.nodes)[x.to?.node] ?? {})}`;
  const want = ends(doc, rel);
  const hit = Object.entries(map(schemaDoc.relationships)).find(([, x]) => x.type === rel.type && ends(schemaDoc, x) === want);
  return hit ? { ref: `relationship:${hit[0]}`, def: hit[1] } : null;
}

/** A property's structure as the words both documents share: its type, whether it is required, unique or a key. @param {Record<string, any>} holder @param {string} pid */
function structureOf(holder, pid) {
  const p = map(map(holder.properties)[pid]);
  const cs = constraintsOf(holder).filter((c) => c.properties.length === 1 && c.properties[0] === pid);
  const has = (/** @type {string} */ t) => cs.some((c) => c.type === t);
  const indexed = Object.values(map(map(holder.extensions).indexes)).some((x) => strings(x.properties).includes(pid) || strings(x.properties).includes(String(p.name ?? pid)));
  return { type: String(p.type ?? ''), key: has('KEY'), required: has('KEY') || has('EXISTS'), unique: has('KEY') || has('UNIQUE'), indexed };
}
/** @param {ReturnType<typeof structureOf>} s */
const flagWords = (s) => [s.key ? 'key' : null, s.required && !s.key ? 'required' : null, s.unique && !s.key ? 'unique' : null, s.indexed ? 'indexed' : null].filter((x) => x !== null).join(', ');

/**
 * One node type or relationship type in both documents. `shared` is what both say (the structure); `rows`
 * are the facets a document may add, each with the schema-only document's version (null: nothing) and the
 * curated one; `properties` is a row per curated property, with what each document says of it.
 * @param {Record<string, any>} doc @param {Record<string, any>} schemaDoc @param {string} ref
 */
export function compareElement(doc, schemaDoc, ref) {
  const at = entryOf(doc, ref);
  const r = at ? parseRef(at) : null;
  if (!at || !r || (r.kind !== 'node' && r.kind !== 'relationship')) return null;
  const nodes = map(doc.nodes);
  const def = map((r.kind === 'node' ? nodes : map(doc.relationships))[r.id]);
  const twin = twinOf(schemaDoc, doc, at);
  const sdef = twin ? twin.def : {};
  const guidance = list(own(doc).guidance);
  const cookbook = list(own(doc).cookbook);
  const holderRef = at;
  const rulesFor = (/** @type {(e: string) => boolean} */ pick) => guidance.filter((g) => strings(g.elements).some(pick)).map((g) => `guidance:${g.id}`);
  const examplesFor = (/** @type {(e: string) => boolean} */ pick) => cookbook.filter((c) => strings(c.uses).some(pick)).map((c) => `cookbook:${c.id}`);
  /** an element reference belongs to this holder: the holder itself, or one of its properties or indexes */
  const mine = (/** @type {string} */ e) => elementsOf(doc, e).includes(holderRef) && (e === holderRef || parseRef(e)?.holder === r.id);

  const count = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => `${n} ${n === 1 ? one : many}`;
  const label = r.kind === 'node' ? nodeLabel(def) : String(def.type);
  const endLabel = (/** @type {Record<string, any>} */ e) => nodeLabel(nodes[e?.node] ?? {});
  const shared = r.kind === 'node'
    ? [`label :${label}`, count(Object.keys(map(def.properties)).length, 'property', 'properties'), count(Object.keys(map(map(def.extensions).indexes)).length, 'index', 'indexes'),
      `key ${constraintsOf(def).filter((c) => c.type === 'KEY').map((c) => c.properties.map((p) => map(map(def.properties)[p]).name ?? p).join('+')).join(', ') || 'none'}`]
    : [`(:${endLabel(def.from)})-[:${label}]->(:${endLabel(def.to)})`, count(Object.keys(map(def.properties)).length, 'property', 'properties')];
  /** @param {Record<string, any>} d @returns {string | null} */
  const aliasesOf = (d) => (strings(d.aliases).length ? strings(d.aliases).join(', ') : null);
  /** @param {Record<string, any>} d */
  const labelsOf = (d) => { const l = map(d.labels); const x = [...strings(l.optional).map((v) => `${v} (some)`), ...strings(l.implied).map((v) => `${v} (every one)`)]; return x.length ? `also ${x.join(', ')}` : null; };
  /** @param {Record<string, any>} d */
  const countsOf = (d) => {
    const side = (/** @type {'from' | 'to'} */ s) => { let b = null; try { b = bound(d[s]); } catch { b = null; } return b ? `${s === 'from' ? 'going out' : 'coming in'}: each :${endLabel(d[s === 'from' ? 'from' : 'to'] ?? {})} has ${b.words}` : null; };
    const x = [side('from'), side('to')].filter((v) => v !== null);
    return x.length ? x.join('; ') : null;
  };
  /** @param {Record<string, any>} d */
  const displayOf = (d) => {
    const x = map(map(d.extensions).display);
    if (x.colour === undefined) return null;
    const c = map(map(x.custom)['relate-examples']);
    return [`colour ${x.colour}`, `at (${x.x}, ${x.y})`, c.theme ? `theme ${c.theme}` : null, c.caption ? `caption: ${c.caption}` : null].filter((v) => v !== null).join(' · ');
  };
  const rows = [
    { facet: 'description', name: 'What it means', schema: text(sdef.description) || null, curated: text(def.description) || null },
    { facet: 'aliases', name: 'Other names', schema: aliasesOf(sdef), curated: aliasesOf(def) },
    { facet: 'reference', name: 'Reference link', schema: typeof sdef.reference === 'string' ? sdef.reference : null, curated: typeof def.reference === 'string' ? def.reference : null },
    ...(r.kind === 'node'
      ? [{ facet: 'labels', name: 'Shared labels', schema: labelsOf(sdef), curated: labelsOf(def) },
        { facet: 'display', name: 'Display', schema: displayOf(sdef), curated: displayOf(def) }]
      : [{ facet: 'counts', name: 'Declared counts', schema: countsOf(sdef), curated: countsOf(def) }]),
    { facet: 'rules', name: 'Rules that name it', schema: null, curated: null, refs: rulesFor(mine) },
    { facet: 'examples', name: 'Worked examples that use it', schema: null, curated: null, refs: examplesFor(mine) },
  ];

  const sprops = map(sdef.properties);
  const properties = Object.entries(map(def.properties)).map(([pid, p]) => {
    const pr = map(p);
    const name = String(pr.name ?? pid);
    const sid = Object.keys(sprops).find((k) => String(map(sprops[k]).name ?? k) === name) ?? null;
    const sp = sid ? map(sprops[sid]) : {};
    const cs = structureOf(def, pid);
    const ss = sid ? structureOf(sdef, sid) : null;
    const pref = `property:${r.id}.${pid}`;
    /** @type {Array<{facet: string, name: string, text: string, refs?: string[]}>} */ const adds = [];
    const note = (/** @type {string} */ facet, /** @type {string} */ n, /** @type {string | null | undefined} */ t, /** @type {string[]} */ refs) => { if (t || refs?.length) adds.push({ facet, name: n, text: t ?? '', ...(refs?.length ? { refs } : {}) }); };
    if (text(pr.description)) adds.push({ facet: 'description', name: 'What it means', text: text(pr.description) });
    if (strings(pr.aliases).length) adds.push({ facet: 'aliases', name: 'Other names', text: strings(pr.aliases).join(', ') });
    if (Array.isArray(pr.one_of)) adds.push({ facet: 'one_of', name: 'Allowed values', text: `${list(pr.one_of).length}: ${list(pr.one_of).map(String).join(', ')}` });
    const voc = list(own(doc).vocabulary).find((v) => v?.element === pref);
    if (voc) adds.push({ facet: 'vocabulary', name: 'What the values mean', text: `${Object.keys(map(voc.values)).length} explained${text(voc.note) ? `. ${text(voc.note)}` : ''}` });
    if (typeof pr.pattern === 'string') adds.push({ facet: 'pattern', name: 'Pattern', text: pr.pattern });
    const range = list(own(doc).ranges).find((x) => x?.element === pref);
    if (range) adds.push({ facet: 'range', name: 'Range', text: `${range.min} to ${range.max}${range.unit ? ` ${range.unit}` : ''}${text(range.note) ? `. ${text(range.note)}` : ''}` });
    if (typeof pr.reference === 'string') adds.push({ facet: 'reference', name: 'Reference link', text: pr.reference });
    note('rules', 'Rules that name it', null, rulesFor((e) => e === pref));
    note('examples', 'Worked examples that use it', null, examplesFor((e) => e === pref));
    return {
      id: pid, ref: pref, name, type: cs.type,
      curated: { ...cs, flags: flagWords(cs) },
      schema: ss ? { ...ss, flags: flagWords(ss) } : null,
      same: !!ss && ss.type === cs.type && ss.key === cs.key && ss.required === cs.required && ss.unique === cs.unique && ss.indexed === cs.indexed,
      schemaAdds: ['description', 'aliases', 'one_of', 'pattern', 'reference'].filter((k) => sp[k] !== undefined),
      adds,
    };
  });
  return {
    ref: at, kind: r.kind, label, title: `:${label}`, twin: twin?.ref ?? null,
    shared, rows, properties,
    sameStructure: properties.every((p) => p.same),
  };
}
