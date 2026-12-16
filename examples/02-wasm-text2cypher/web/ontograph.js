// @ts-check
/**
 * ontograph.js: the ontology document held as a graph of its own, searched by meaning and by name,
 * so a small model can be given the part of the ontology a question needs and no more.
 *
 * Pure functions, no DOM: harness/retrieval.mjs imports them in Node, the page's engine worker
 * will import them in the tab. The ontology store is a second Relate handle, apart from the data
 * store, in memory under a graph type of its own.
 *
 *   (:Element)-[:HAS_PROPERTY {finder}]->(:Element)  a node type or a relationship type to its properties
 *                                                  (`finder` is true for a property a node is found by:
 *                                                  its KEY, a UNIQUE property, one a FULLTEXT or VECTOR index covers)
 *   (:Element)-[:FROM]->(:Element)                 a relationship type to the node type it starts at
 *   (:Element)-[:TO]->(:Element)                   ... and to the one it ends at
 *   (:Element)-[:USES]->(:Element)                 a guidance note or a cookbook entry to the elements it names
 *
 * Every Element has a `ref` (the document's own form: node:<id>, relationship:<id>,
 * property:<holder>.<property>, guidance:<id>, cookbook:<id>), a `kind`, a display `label`, its
 * `words` (what a person may call it: label or type, name, aliases; the text the FULLTEXT index
 * holds), the `text` that was embedded, and the vector (VECTOR<FLOAT32>(384), cosine).
 *
 * elements(doc)         the entries, in the document's order, each with its references resolved
 * SCHEMA                the statements that give an ontology store its graph type and indexes
 * writeOntology         puts the entries into a store through exec(statement, params)
 * retrieve              the slice for a question: every alias hit of a full-text SEARCH on its words,
 *                       to which the vector SEARCH only adds, then the hops each seed needs, each
 *                       element with why it was chosen
 * vectorsFor            the vectors of data/embeddings.json for some texts, checked against MODEL
 *
 * Retrieval rests on NOTES.md P28 (the vector search returns k rows however poor the match: filter
 * on the score), P29 (a full-text search ORs whole words with no stemming, and its text is a
 * query: content words only, `NO_WORDS` when there are none) and P30 (the two searches in one
 * statement); R16 (a graph type allows one source and one target label per relationship type, which
 * is why every entry carries the one label Element and its `kind` is a property). The recipe and its
 * numbers are D19.
 */

/**
 * The embedding model, as example 03 pins it (its D3, T5): what harness/embed.mjs runs in headless
 * Chromium and what data/embeddings.json must name. Mean pooling, normalised, one text at a time.
 */
export const MODEL = Object.freeze({
  id: 'Xenova/all-MiniLM-L6-v2',
  revision: '751bff37182d3f1213fa05d7196b954e230abad9',
  dtype: 'q8',
  dims: 384,
  /** Decimals kept per component in data/embeddings.json: what the model gives is rounded to this, in the file and in the tab alike. */
  decimals: 5,
  files: Object.freeze({
    'config.json': { bytes: 650, sha256: '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7' },
    'tokenizer.json': { bytes: 711661, sha256: 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0' },
    'tokenizer_config.json': { bytes: 366, sha256: '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3' },
    'onnx/model_quantized.onnx': { bytes: 22972370, sha256: 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1' },
  }),
});
export const DIMS = MODEL.dims;

/** A full-text query that holds no word and so finds nothing; an empty query is refused (P29). */
export const NO_WORDS = '%';

// ---------------------------------------------------------------------------------------------
// words
// ---------------------------------------------------------------------------------------------

/** Words that carry no content in a question. */
const STOP = new Set(`a about again all also am an and any are as at be been but by can could did do does
doing for from had has have having he her here hers him his how i if in into is it its just me might my
of on once one or our ours out over she should so some such than that the their theirs them then there
these they this those to too up us was we were what when where which while who whom whose why will with
would you your yours yes no not now please tell know get got let lets many much list show give find
also each every per via`.split(/\s+/));

/**
 * Lower-cased words of letters and digits, accents folded.
 * @param {string} text
 * @returns {string[]}
 */
export function words(text) {
  return String(text).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[a-z0-9]+/g) ?? [];
}

/**
 * A word with a plural folded away, so 'suppliers' meets 'supplier' and 'companies' meets 'company'
 * (a plural in -ies is a -y word: before D19's revision 'companies' folded to 'companie' and met
 * nothing). Both sides of a comparison are folded, so a word that only looks plural ('series' to
 * 'sery') still meets itself.
 * @param {string} w
 */
export const fold = (w) => (w.length > 4 && w.endsWith('ies') ? `${w.slice(0, -3)}y`
  : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

/** The plural the full-text index may hold for a singular word: 'company' -> 'companies', 'supplier' -> 'suppliers'. @param {string} w */
const pluralOf = (w) => (w.length > 3 && /[^aeiou]y$/.test(w) ? `${w.slice(0, -1)}ies` : `${w}s`);

/**
 * A text's content words, in order, each once.
 * @param {string} text
 * @returns {string[]}
 */
export function contentWords(text) {
  return [...new Set(words(text).filter((w) => !STOP.has(w) && w.length > 1))];
}

/**
 * The full-text query for a question: its content words, each with its singular or plural form too
 * (the engine does no stemming: P29), space-separated; '' when there is none.
 * @param {string} text
 */
export function terms(text) {
  const out = new Set();
  for (const w of contentWords(text)) {
    out.add(w);
    if (w.endsWith('s')) { if (fold(w) !== w) out.add(fold(w)); } else out.add(pluralOf(w));
  }
  return [...out].join(' ');
}

/** A camelCase or snake_case name as words: nbEmployees -> 'nb employees', HAS_CEO -> 'has ceo'. @param {string} name */
const nameWords = (name) => words(String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').replaceAll('_', ' ')).join(' ');

/** A phrase as the space-padded string the whole-phrase check looks for. @param {string} text */
const padded = (text) => ` ${words(text).map(fold).join(' ')} `;

// ---------------------------------------------------------------------------------------------
// the elements
// ---------------------------------------------------------------------------------------------

/**
 * @typedef {'node'|'relationship'|'property'|'guidance'|'cookbook'} Kind
 * @typedef {object} Element
 * @property {string} ref        node:organization, relationship:has-ceo, property:organization.name, guidance:head-office, cookbook:parent-company
 * @property {Kind} kind
 * @property {string} label      Organization, HAS_CEO, name, head-office
 * @property {string} [holder]   a property's owner: the ref of its node type or relationship type
 * @property {boolean} [finder]  a property its node type is found by: one a KEY or UNIQUE constraint names, or one a
 *                              FULLTEXT or VECTOR index of the node type covers (Organization.name, Chunk.embedding)
 * @property {string} [from]     a relationship type's start (a node ref)
 * @property {string} [to]       ... and end
 * @property {string[]} uses     a guidance note's or cookbook entry's elements, as refs of elements (an index is its node type)
 * @property {string[]} phrases  what a person may call it, each as normalised words: label or type, name, aliases
 * @property {string} words      the phrases joined: what the FULLTEXT index holds
 * @property {string} text       what is embedded
 */

/** Longest the description's lead may be in an embedded text (characters). */
export const LEAD_CHARS = 160;

/**
 * The first sentences of a text that fit in `max` characters, or its first words when the first
 * sentence alone is longer.
 * @param {string} text @param {number} [max]
 */
export function lead(text, max = LEAD_CHARS) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const sentences = flat.split(/(?<=[.!?])\s+(?=[A-Z])/);
  let out = '';
  for (const s of sentences) {
    if (out && (out + ' ' + s).length > max) break;
    out = out ? `${out} ${s}` : s;
  }
  if (out.length <= max) return out;
  const cut = out.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 0 ? cut.lastIndexOf(' ') : max)}…`;
}

/** @param {string} id kebab-case id as words */
const idWords = (id) => String(id).replaceAll('-', ' ');

/** @param {any} v */
const list = (v) => (Array.isArray(v) ? v.map(String) : []);

/**
 * One entry per node type, relationship type, property (of a node type or a relationship type),
 * guidance note and cookbook entry of the document, in the document's order: node types and their
 * properties, then relationship types and theirs, then guidance, then the cookbook.
 *
 * Throws when a guidance note or a cookbook entry names an element the document does not have.
 * @param {Record<string, any>} doc the plain document (lib/ogs.mjs parse)
 * @param {{leadChars?: number, withGuidance?: boolean}} [options]
 * @returns {Element[]}
 */
export function elements(doc, { leadChars = LEAD_CHARS, withGuidance = true } = {}) {
  const custom = doc.extensions?.custom?.['relate-examples'] ?? {};
  /** @type {Element[]} */ const out = [];
  /** @type {Map<string, Element>} */ const byRef = new Map();
  /** @param {Element} el */
  const add = (el) => { out.push(el); byRef.set(el.ref, el); };

  // what guidance points at each element, for its embedded text
  /** @type {Map<string, string[]>} */ const guidedBy = new Map();
  /** An element reference of a note or an entry, resolved: an index is its node type. @param {string} ref */
  const resolve = (ref) => {
    const m = /^index:([^.]+)\./.exec(ref);
    return m ? `node:${m[1]}` : ref;
  };
  for (const g of custom.guidance ?? []) {
    for (const r of new Set(list(g.elements).map(resolve))) guidedBy.set(r, [...(guidedBy.get(r) ?? []), g.id]);
  }
  /** @param {string} ref */
  const guided = (ref) => {
    if (!withGuidance) return '';
    const ids = guidedBy.get(ref) ?? [];
    return ids.length ? ` Guidance: ${ids.map(idWords).join('; ')}.` : '';
  };
  /** @param {string} s */
  const alsoCalled = (s) => (s ? ` Also called: ${s}.` : '');

  /** @param {string} holderRef @param {string} holderLabel @param {Record<string, any>} props @param {Set<string>} finders */
  const addProperties = (holderRef, holderLabel, props, finders) => {
    for (const [pid, p] of Object.entries(props ?? {})) {
      const ref = `property:${holderRef.slice(holderRef.indexOf(':') + 1)}.${pid}`;
      const name = String(p.name ?? pid);
      const aliases = list(p.aliases);
      const type = p.dimension ? `${p.type}(${p.dimension})` : String(p.type ?? '');
      const phrases = [...new Set([nameWords(name), ...aliases.map((a) => words(a).join(' '))].filter(Boolean))];
      add({
        ref, kind: 'property', label: name, holder: holderRef, finder: finders.has(pid), uses: [], phrases, words: phrases.join(' '),
        text: `Property ${holderLabel}.${name} (${type}).${alsoCalled(aliases.join(', '))} ${lead(p.description, leadChars)}${guided(ref)}`.trim(),
      });
    }
  };

  for (const [id, n] of Object.entries(doc.nodes ?? {})) {
    const ref = `node:${id}`;
    const label = String(n.labels?.identifier ?? id);
    const aliases = list(n.aliases);
    const phrases = [...new Set([words(label).join(' '), ...aliases.map((a) => words(a).join(' '))].filter(Boolean))];
    add({
      ref, kind: 'node', label, uses: [], phrases, words: phrases.join(' '),
      text: `Node type ${label}.${alsoCalled(aliases.join(', '))} ${lead(n.description, leadChars)}${guided(ref)}`.trim(),
    });
    // what a query finds a node of this type by: a question names an organization, not its uri
    const finders = new Set([
      ...Object.values(n.constraints ?? {}).filter((c) => c?.type === 'KEY' || c?.type === 'UNIQUE').flatMap((c) => list(c.properties)),
      ...Object.values(n.extensions?.indexes ?? {}).filter((i) => i?.type === 'FULLTEXT' || i?.type === 'VECTOR').flatMap((i) => list(i.properties)),
    ]);
    addProperties(ref, label, n.properties, finders);
  }
  for (const [id, r] of Object.entries(doc.relationships ?? {})) {
    const ref = `relationship:${id}`;
    const type = String(r.type ?? id);
    const from = `node:${r.from?.node}`;
    const to = `node:${r.to?.node}`;
    if (!byRef.has(from) || !byRef.has(to)) throw new Error(`${ref}: its start or end ${from} -> ${to} is not a node type of the document`);
    const aliases = list(r.aliases);
    const phrases = [...new Set([nameWords(type), ...aliases.map((a) => words(a).join(' '))].filter(Boolean))];
    add({
      ref, kind: 'relationship', label: type, from, to, uses: [], phrases, words: phrases.join(' '),
      text: `Relationship type ${type} from ${byRef.get(from)?.label} to ${byRef.get(to)?.label}.${alsoCalled(aliases.join(', '))} ${lead(r.description, leadChars)}${guided(ref)}`.trim(),
    });
    addProperties(ref, type, r.properties, new Set());
  }
  /** @param {string} from @param {string[]} refs */
  const resolveAll = (from, refs) => [...new Set(refs.map((r) => {
    const ref = resolve(r);
    if (!byRef.has(ref)) throw new Error(`${from}: ${r} is not an element of the document`);
    return ref;
  }))];
  for (const g of custom.guidance ?? []) {
    const ref = `guidance:${g.id}`;
    const phrases = [idWords(g.id)];
    add({ ref, kind: 'guidance', label: String(g.id), uses: resolveAll(ref, list(g.elements)), phrases, words: phrases.join(' '), text: `Guidance ${idWords(g.id)}: ${String(g.rule).replace(/\s+/g, ' ').trim()}` });
  }
  for (const c of custom.cookbook ?? []) {
    const ref = `cookbook:${c.id}`;
    const phrases = [idWords(c.id)];
    add({ ref, kind: 'cookbook', label: String(c.id), uses: resolveAll(ref, list(c.uses)), phrases, words: phrases.join(' '), text: `${String(c.question).trim()} ${String(c.teaches ?? '').replace(/\s+/g, ' ').trim()}`.trim() });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// the store
// ---------------------------------------------------------------------------------------------

/** The graph type first (an ALTER drops every other constraint: R16), then the key and the two search indexes. */
export const SCHEMA = Object.freeze([
  `ALTER CURRENT GRAPH TYPE SET {
  (:Element => {ref :: STRING NOT NULL, kind :: STRING NOT NULL, label :: STRING NOT NULL,
                words :: STRING NOT NULL, text :: STRING NOT NULL, embedding :: VECTOR<FLOAT32>(${DIMS})}),
  (:Element)-[:HAS_PROPERTY => {finder :: BOOLEAN NOT NULL}]->(:Element),
  (:Element)-[:FROM]->(:Element),
  (:Element)-[:TO]->(:Element),
  (:Element)-[:USES]->(:Element)
}`,
  'CREATE CONSTRAINT element_ref FOR (e:Element) REQUIRE e.ref IS UNIQUE',
  `CREATE VECTOR INDEX element_embedding FOR (e:Element) ON (e.embedding)
  OPTIONS {indexConfig: {\`vector.dimensions\`: ${DIMS}, \`vector.similarity_function\`: 'cosine'}}`,
  'CREATE FULLTEXT INDEX element_words FOR (e:Element) ON EACH [e.words]',
]);

const WRITE_ELEMENTS = `UNWIND $rows AS r
MERGE (e:Element {ref: r.ref})
  ON CREATE SET e.kind = r.kind, e.label = r.label, e.words = r.words, e.text = r.text,
                e.embedding = CASE WHEN r.embedding IS NULL THEN null
                                   ELSE vector([x IN r.embedding | toFloat(x)], ${DIMS}, FLOAT32) END
RETURN count(e) AS n`;
const WRITE_HAS_PROPERTY = `UNWIND $rows AS r
MATCH (a:Element {ref: r.a}), (b:Element {ref: r.b})
MERGE (a)-[x:HAS_PROPERTY]->(b) ON CREATE SET x.finder = r.finder
RETURN count(x) AS n`;
const writeEdges = (/** @type {string} */ type) => `UNWIND $rows AS r
MATCH (a:Element {ref: r.a}), (b:Element {ref: r.b})
MERGE (a)-[x:${type}]->(b)
RETURN count(x) AS n`;

/**
 * Write the schema and the elements into a fresh store. Idempotent MERGEs (this loader uses the
 * default autocommit mode: R2). An element whose vector is null is stored without one and found by its
 * words only.
 * @param {(statement: string, params?: Record<string, any>) => {rows: Array<Record<string, any>>}} exec
 * @param {Element[]} els
 * @param {(el: Element) => number[]|null} vectorOf
 * @returns {{elements: number, vectors: number, hasProperty: number, from: number, to: number, uses: number}}
 */
export function writeOntology(exec, els, vectorOf) {
  for (const s of SCHEMA) exec(s);
  const rows = els.map((el) => ({ ref: el.ref, kind: el.kind, label: el.label, words: el.words, text: el.text, embedding: vectorOf(el) }));
  exec(WRITE_ELEMENTS, { rows });
  const edges = {
    hasProperty: els.filter((e) => e.kind === 'property').map((e) => ({ a: e.holder, b: e.ref, finder: !!e.finder })),
    from: els.filter((e) => e.kind === 'relationship').map((e) => ({ a: e.ref, b: e.from })),
    to: els.filter((e) => e.kind === 'relationship').map((e) => ({ a: e.ref, b: e.to })),
    uses: els.flatMap((e) => e.uses.map((u) => ({ a: e.ref, b: u }))),
  };
  if (edges.hasProperty.length) exec(WRITE_HAS_PROPERTY, { rows: edges.hasProperty });
  if (edges.from.length) exec(writeEdges('FROM'), { rows: edges.from });
  if (edges.to.length) exec(writeEdges('TO'), { rows: edges.to });
  if (edges.uses.length) exec(writeEdges('USES'), { rows: edges.uses });
  return {
    elements: rows.length, vectors: rows.filter((r) => r.embedding).length,
    hasProperty: edges.hasProperty.length, from: edges.from.length, to: edges.to.length, uses: edges.uses.length,
  };
}

// ---------------------------------------------------------------------------------------------
// vectors
// ---------------------------------------------------------------------------------------------

/**
 * A text's key in data/embeddings.json: the sha256 of its UTF-8 bytes, in hex.
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function textKey(text) {
  const bytes = new TextEncoder().encode(text);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The vectors of data/embeddings.json for some texts; throws when the file was made with another
 * model. A text with no vector is absent from the result.
 * @param {any} file data/embeddings.json, parsed
 * @param {string[]} texts
 * @returns {Promise<Map<string, number[]>>} text -> vector
 */
export async function vectorsFor(file, texts) {
  const m = file?.model ?? {};
  if (m.id !== MODEL.id || m.revision !== MODEL.revision || m.dtype !== MODEL.dtype || m.dims !== MODEL.dims) {
    throw new Error(`data/embeddings.json was made with ${m.id}@${String(m.revision).slice(0, 7)} (${m.dtype}, ${m.dims}); this build expects ${MODEL.id}@${MODEL.revision.slice(0, 7)} (${MODEL.dtype}, ${MODEL.dims}): run node harness/embed.mjs`);
  }
  /** @type {Map<string, number[]>} */ const out = new Map();
  for (const t of new Set(texts)) {
    const v = file.vectors?.[await textKey(t)];
    if (!v) continue;
    if (!Array.isArray(v) || v.length !== DIMS) throw new Error(`data/embeddings.json: the vector of ${JSON.stringify(t.slice(0, 60))} has ${v?.length} numbers, not ${DIMS}`);
    out.set(t, v);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// retrieval
// ---------------------------------------------------------------------------------------------

/**
 * The defaults of retrieve.
 *   fetch      how many vector hits the search returns (the store holds fewer than 200 elements)
 *   k          how many of them, the nearest, become seeds among the node types, relationship types
 *              and properties; `floor` is the lowest score a seed may have, on the engine's scale,
 *              (1 + cosine) / 2 (P28)
 *   margin     a schema seed must also be within this much of the best schema hit: when one element
 *              stands out (a ticker symbol: 0.76 against 0.65) the others are noise
 *   textK      how many full-text hits the search returns (every content word of the question
 *              shares them, each with its plural or singular form: 12 let a common word such as
 *              'company' push a rarer one's hit out)
 *   notes, recipes  at most this many guidance notes and cookbook entries in the slice. They are
 *              question-like text, which the model puts close to many questions, so one is a
 *              vector seed only at `noteFloor` or above; the rest come in through the elements
 *              they use
 *   ambiguous  how many elements may share a phrase before the phrase alone no longer counts
 *              ('name' is the name of a dozen properties)
 *   nearest    when neither search finds a seed (no word of the question names an element, and
 *              nothing is as close as `floor`), the nearest this many node types, relationship
 *              types and properties by meaning are the seeds anyway, within `margin` of the best,
 *              marked `below` the floor: a question worded far from the ontology then still gets
 *              the parts nearest it, not nothing
 */
export const DEFAULTS = Object.freeze({ fetch: 60, k: 8, textK: 16, floor: 0.6, noteFloor: 0.7, margin: 0.15, notes: 3, recipes: 2, ambiguous: 4, nearest: 3 });

/**
 * The seeds: one statement, two searches, each list ranked on its own. The vector index finds the
 * elements whose meaning is nearest the question's (kept at $floor and above: P28), the full-text
 * index finds those that share a word with it (P29). `retrieve` keeps every alias hit and lets the
 * vector hits only add to them; chaining the two searches would let the second see only the first's
 * hits. With no usable vector, only the full-text branch runs (P28). NO_WORDS disables
 * full-text matching when there are no terms (P29).
 */
const VECTOR_SEEDS = `MATCH (e:Element)
  SEARCH e IN (VECTOR INDEX element_embedding FOR vector([x IN $vector | toFloat(x)], ${DIMS}, FLOAT32) LIMIT $k) SCORE AS s
  WHERE s >= $floor
  WITH e, s ORDER BY s DESC, e.ref
  WITH collect({e: e, s: s}) AS found
  UNWIND range(0, size(found) - 1) AS i
  RETURN found[i].e AS seed, 'vector' AS by, i + 1 AS rank, found[i].s AS score`;

const WORD_SEEDS = `MATCH (e:Element)
  SEARCH e IN (FULLTEXT INDEX element_words FOR $terms LIMIT $textK) SCORE AS bm25
  WITH e, bm25 ORDER BY bm25 DESC, e.ref
  WITH collect(e) AS found
  UNWIND range(0, size(found) - 1) AS i
  RETURN found[i] AS seed, 'words' AS by, i + 1 AS rank, null AS score`;

/** @param {string} seeds */
const searchFrom = (seeds) => `CALL () {
  ${seeds}
}
RETURN seed.ref AS ref, by, rank, score
ORDER BY ref, by`;

export const SEEDS = searchFrom(`${VECTOR_SEEDS}\n  UNION ALL\n  ${WORD_SEEDS}`);
const WORDS_ONLY = searchFrom(WORD_SEEDS);

/** What each seed needs: the ends of a relationship type, its properties, a property's owner, the properties a node type is found by, the notes and entries that use it, what a note or entry uses. */
export const HOPS = `MATCH (s:Element) WHERE s.ref IN $refs
CALL (s) {
  MATCH (s)-[:FROM|TO]->(n:Element) RETURN n.ref AS ref, 'end' AS role
  UNION ALL
  MATCH (s)-[:HAS_PROPERTY {finder: false}]->(n:Element) RETURN n.ref AS ref, 'property' AS role
  UNION ALL
  MATCH (s)-[:HAS_PROPERTY {finder: true}]->(n:Element) RETURN n.ref AS ref, 'finder' AS role
  UNION ALL
  MATCH (n:Element)-[:HAS_PROPERTY]->(s) RETURN n.ref AS ref, 'owner' AS role
  UNION ALL
  MATCH (n:Element)-[:USES]->(s) RETURN n.ref AS ref, 'used-by' AS role
  UNION ALL
  MATCH (s)-[:USES]->(n:Element) RETURN n.ref AS ref, 'uses' AS role
}
RETURN s.ref AS seed, role, ref
ORDER BY seed, role, ref`;

/** @type {WeakMap<Element[], {byRef: Map<string, Element>, shared: Map<string, number>}>} */
const indexes = new WeakMap();
/** @param {Element[]} els */
function indexOf(els) {
  let ix = indexes.get(els);
  if (!ix) {
    /** @type {Map<string, number>} */ const shared = new Map();
    for (const el of els) if (el.kind === 'node' || el.kind === 'relationship' || el.kind === 'property') for (const p of el.phrases) shared.set(p, (shared.get(p) ?? 0) + 1);
    ix = { byRef: new Map(els.map((e) => [e.ref, e])), shared };
    indexes.set(els, ix);
  }
  return ix;
}

const KIND_ORDER = { node: 0, relationship: 1, property: 2, guidance: 3, cookbook: 4 };
const round = (/** @type {number} */ x, /** @type {number} */ d = 3) => Math.round(x * 10 ** d) / 10 ** d;

/**
 * The whole phrases of an element that the question holds, longest first; a phrase counts only as
 * whole words in order, with plurals folded.
 * @param {Element} el @param {string} question
 */
export function phraseMatches(el, question) {
  const q = padded(question);
  return el.phrases.filter((p) => p && q.includes(padded(p))).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
}

/**
 * The two searches' raw seeds for a question, one row per element and search, before any
 * selection: {ref, by: 'vector'|'words', rank, score}. `score` is the engine's (1 + cosine) / 2 for
 * the vector search and null for the words.
 * @param {(statement: string, params?: Record<string, any>) => {rows: Array<Record<string, any>>}} exec
 * `words: false` switches the full-text search off (NO_WORDS), a null vector the vector search.
 * @param {{question: string, vector?: number[]|null, words?: boolean, fetch?: number, textK?: number, floor?: number}} input
 * @returns {Array<{ref: string, by: 'vector'|'words', rank: number, score: number|null}>}
 */
export function seedRows(exec, { question, vector = null, words: useWords = true, fetch = DEFAULTS.fetch, textK = DEFAULTS.textK, floor = DEFAULTS.floor }) {
  const t = useWords ? terms(question) : '';
  const hasVector = vector?.some((value) => value !== 0);
  if (!hasVector && !t) return [];
  const params = { terms: t || NO_WORDS, textK };
  const { rows } = hasVector
    ? exec(SEEDS, { ...params, vector, k: fetch, floor })
    : exec(WORDS_ONLY, params);
  return rows.map((r) => ({ ref: r.ref, by: r.by, rank: Number(r.rank), score: r.score == null ? null : Number(r.score) }));
}

/**
 * @typedef {{by: 'vector', score: number, below?: boolean} | {by: 'alias', phrase: string, whole: boolean, ambiguous?: boolean} | {by: 'hop', role: string, from: string}} Why
 * @typedef {{rrf: number, why: Why[], seed: boolean}} Chosen
 */

/** @param {Chosen} entry @param {Why} w */
const addWhy = (entry, w) => {
  const k = JSON.stringify(w);
  if (!entry.why.some((x) => JSON.stringify(x) === k)) entry.why.push(w);
};

/**
 * The alias seeds: every full-text hit whose whole phrase (label or type, name, an alias) the question
 * holds, or, failing that, that shares a content word with it (`whole: false`, half the weight). A
 * phrase that many elements share ('name') counts only for an element whose owner is a seed of `owners`
 * or an alias seed itself.
 * @param {Array<{ref: string, by: string, rank: number}>} rows @param {string} question
 * @param {{byRef: Map<string, Element>, shared: Map<string, number>}} ix @param {number} ambiguous
 * @param {Set<string>} owners
 * @returns {Map<string, {rrf: number, why: Why[]}>}
 */
function aliasSeeds(rows, question, { byRef, shared }, ambiguous, owners) {
  /** @type {Map<string, {rrf: number, why: Why[]}>} */ const out = new Map();
  const qWords = new Set(words(question).map(fold));
  /** @type {Array<{ref: string, rank: number, phrase: string, whole: boolean, ambiguous: boolean}>} */ const hits = [];
  for (const r of rows.filter((x) => x.by === 'words').sort((a, b) => a.rank - b.rank)) {
    const el = byRef.get(r.ref);
    if (!el) continue;
    const whole = phraseMatches(el, question);
    if (whole.length) hits.push({ ref: r.ref, rank: r.rank, phrase: whole[0], whole: true, ambiguous: (shared.get(whole[0]) ?? 0) > ambiguous });
    else {
      const word = el.phrases.flatMap((p) => words(p).map(fold)).find((w) => qWords.has(w) && !STOP.has(w));
      // the visitor's own word is shown (news), not the folded one that matched (new)
      if (word) hits.push({ ref: r.ref, rank: r.rank, phrase: words(question).find((w) => fold(w) === word) ?? word, whole: false, ambiguous: false });
    }
  }
  for (const h of hits) {
    if (h.ambiguous) continue;
    out.set(h.ref, { rrf: (1 / (60 + h.rank)) * (h.whole ? 1 : 0.5), why: [{ by: 'alias', phrase: h.phrase, whole: h.whole }] });
  }
  for (const h of hits) {
    if (!h.ambiguous) continue;
    const owner = byRef.get(h.ref)?.holder;
    if (owner && (out.has(owner) || owners.has(owner))) out.set(h.ref, { rrf: (1 / (60 + h.rank)) * 0.5, why: [{ by: 'alias', phrase: h.phrase, whole: true, ambiguous: true }] });
  }
  return out;
}

/**
 * The vector seeds, nearest first: the `k` nearest node types, relationship types and properties at
 * or above `floor` and within `margin` of the best of them, and the guidance notes and cookbook
 * entries at `noteFloor` or above while `taken` of their kind (already chosen) stays under the cap.
 * @param {Array<{ref: string, by: string, rank: number, score: number|null}>} rows
 * @param {Map<string, Element>} byRef @param {typeof DEFAULTS} o @param {(kind: 'guidance'|'cookbook') => number} taken
 * @returns {Map<string, {rrf: number, why: Why[]}>}
 */
function vectorSeeds(rows, byRef, o, taken) {
  /** @type {Map<string, {rrf: number, why: Why[]}>} */ const out = new Map();
  const group = (/** @type {Element} */ el) => (el.kind === 'guidance' ? 'guidance' : el.kind === 'cookbook' ? 'cookbook' : 'schema');
  const cap = { guidance: o.notes, cookbook: o.recipes };
  const vectorRows = rows.filter((r) => r.by === 'vector').sort((a, b) => a.rank - b.rank);
  const best = vectorRows.find((r) => { const e = byRef.get(r.ref); return e && group(e) === 'schema'; })?.score ?? 0;
  let schema = 0;
  /** @type {Record<string, number>} */ const notes = { guidance: 0, cookbook: 0 };
  for (const r of vectorRows) {
    const el = byRef.get(r.ref);
    if (!el) continue;
    const g = group(el);
    const score = /** @type {number} */ (r.score);
    if (g === 'schema') {
      if (schema >= o.k || score < best - o.margin) continue;
      schema++;
    } else {
      if (score < o.noteFloor || taken(/** @type {'guidance'|'cookbook'} */ (g)) + notes[g] >= cap[g]) continue;
      notes[g]++;
    }
    out.set(r.ref, { rrf: 1 / (60 + r.rank), why: [{ by: 'vector', score: round(score) }] });
  }
  return out;
}

/**
 * The fallback when neither search found a seed: the `nearest` node types, relationship types and
 * properties by meaning, whatever their score, within `margin` of the best of them, each marked
 * `below` the floor. One more SEEDS statement, with the floor at 0 and the words off.
 * @param {(statement: string, params?: Record<string, any>) => {rows: Array<Record<string, any>>}} exec
 * @param {{question: string, vector?: number[]|null}} input @param {Map<string, Element>} byRef @param {typeof DEFAULTS} o
 * @returns {Map<string, {rrf: number, why: Why[]}>}
 */
function nearestSeeds(exec, input, byRef, o) {
  /** @type {Map<string, {rrf: number, why: Why[]}>} */ const out = new Map();
  if (!input.vector || !(o.nearest > 0)) return out;
  const rows = seedRows(exec, { question: input.question, vector: input.vector, words: false, fetch: o.fetch, floor: 0 })
    .filter((r) => { const k = byRef.get(r.ref)?.kind; return k === 'node' || k === 'relationship' || k === 'property'; })
    .sort((a, b) => a.rank - b.rank);
  const best = rows[0]?.score ?? 0;
  for (const r of rows.slice(0, o.nearest)) {
    if (/** @type {number} */ (r.score) < best - o.margin) break;
    out.set(r.ref, { rrf: 1 / (60 + r.rank), why: [{ by: 'vector', score: round(/** @type {number} */ (r.score)), below: true }] });
  }
  return out;
}

/**
 * A selection grown from its seeds through the ontology store (one HOPS statement): a relationship
 * type's two ends and its own properties, a property's owner, what a note or an entry uses, and the
 * notes and entries that use a seed (the ones that use most seeds first, up to the caps counted with
 * what `base` already holds); then every node type's finders, and every relationship type between two
 * different node types of the selection. `base`, a selection made earlier, is kept whole.
 * @param {(statement: string, params?: Record<string, any>) => {rows: Array<Record<string, any>>}} exec
 * @param {Element[]} els @param {Map<string, Element>} byRef @param {Map<string, {rrf: number, why: Why[]}>} seeds
 * @param {typeof DEFAULTS} o @param {Map<string, Chosen>} base
 * @returns {Map<string, Chosen>}
 */
function grow(exec, els, byRef, seeds, o, base) {
  /** @type {Map<string, Chosen>} */
  const all = new Map([...base].map(([ref, v]) => [ref, { rrf: v.rrf, why: [...v.why], seed: v.seed }]));
  for (const [ref, c] of seeds) {
    const entry = all.get(ref) ?? { rrf: 0, why: [], seed: true };
    all.set(ref, entry);
    entry.seed = true;
    entry.rrf = Math.max(entry.rrf, c.rrf);
    for (const w of c.why) addWhy(entry, w);
  }
  if (!seeds.size) return all;
  const cap = { guidance: o.notes, cookbook: o.recipes };
  const count = (/** @type {'guidance'|'cookbook'} */ g) => [...all.keys()].filter((r) => byRef.get(r)?.kind === g).length;
  const refs = [...seeds.keys()];
  const hops = exec(HOPS, { refs }).rows.map((r) => ({ seed: String(r.seed), role: String(r.role), ref: String(r.ref) }));
  // the notes and entries that use seeds: the ones that use the most seeds first, within what the caps leave
  /** @type {Map<string, Set<string>>} */ const usedBy = new Map();
  for (const h of hops) if (h.role === 'used-by') usedBy.set(h.ref, (usedBy.get(h.ref) ?? new Set()).add(h.seed));
  /** @param {'guidance'|'cookbook'} kind */
  const pick = (kind) => [...usedBy].filter(([ref]) => byRef.get(ref)?.kind === kind && !all.has(ref))
    .sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1)).slice(0, Math.max(0, cap[kind] - count(kind))).map(([ref]) => ref);
  const allowed = new Set([...pick('guidance'), ...pick('cookbook')]);
  for (const h of hops) {
    if (h.role === 'used-by' && !allowed.has(h.ref) && !all.get(h.ref)?.why.some((w) => w.by === 'hop' && w.role === 'used-by')) continue;
    // a node type brings what it is found by, not all its properties: they are the prompt's to choose from
    if (h.role === 'property' && byRef.get(h.seed)?.kind !== 'relationship') continue;
    if (!byRef.has(h.ref)) continue;
    const entry = all.get(h.ref) ?? { rrf: 0, why: [], seed: false };
    all.set(h.ref, entry);
    if (!(entry.seed && h.role === 'used-by')) addWhy(entry, { by: 'hop', role: h.role, from: h.seed });
  }
  // every node type of the selection, a seed or not, brings what it is found by
  const nodes = new Set([...all.keys()].filter((ref) => byRef.get(ref)?.kind === 'node'));
  for (const el of els) {
    if (el.kind !== 'property' || !el.finder || !nodes.has(/** @type {string} */ (el.holder))) continue;
    const entry = all.get(el.ref) ?? { rrf: 0, why: [], seed: false };
    all.set(el.ref, entry);
    if (!entry.why.some((w) => w.by === 'hop' && w.role === 'finder')) entry.why.push({ by: 'hop', role: 'finder', from: /** @type {string} */ (el.holder) });
  }
  // the relationship types that join two different node types of the selection
  for (const el of els) {
    if (el.kind !== 'relationship' || all.has(el.ref) || el.from === el.to) continue;
    if (!all.has(/** @type {string} */ (el.from)) || !all.has(/** @type {string} */ (el.to))) continue;
    all.set(el.ref, { rrf: 0, why: [{ by: 'hop', role: 'between', from: /** @type {string} */ (el.from) }], seed: false });
  }
  return all;
}

/**
 * The elements to put in a focused prompt for a question, each with why it was chosen (D19).
 *
 * Two searches find the seeds, in one statement (SEEDS). The alias match comes first and is always
 * kept: every full-text hit whose whole phrase (label or type, name, an alias) the question holds,
 * and every hit that shares a content word with it (`whole: false`); a phrase that many elements share
 * ('name') counts only for an element whose owner is a seed too. That selection is grown through the
 * store (`grow`: a relationship type's ends and properties, a property's owner, what a note or an
 * entry uses and the notes and entries that use a seed, within `notes` and `recipes`, every node
 * type's finders, every relationship type between two node types of the selection).
 *
 * The vector search then only adds: the `k` nearest node types, relationship types and properties at
 * or above the floor and within `margin` of the best, and the notes and entries at `noteFloor` or
 * above while the caps allow, are seeds of a second growth that keeps the first selection whole. So
 * the combination holds everything the alias match alone holds, and an element the vector search
 * reaches is extra. (An earlier recipe fused the two ranked lists by reciprocal rank and kept a
 * single-word hit only without a vector; on the 43 questions it held fewer of the gold elements than
 * the alias match alone: D19.)
 *
 * `vector: null` is the alias match alone ('words'), `words: false` the vector search alone
 * ('vector'), both given the combination ('hybrid').
 *
 * Elements come back by kind (node types, relationship types, properties, notes, entries), then
 * by reference: the order is a function of the question and the store, not of the engine.
 *
 * @param {(statement: string, params?: Record<string, any>) => {rows: Array<Record<string, any>>}} exec the ontology store's
 * @param {Element[]} els the entries the store was written from
 * @param {{question: string, vector?: number[]|null, words?: boolean} & Partial<typeof DEFAULTS>} input
 * @returns {{mode: 'hybrid'|'words'|'vector', elements: Array<{ref: string, kind: Kind, label: string, seed: boolean, rrf: number, why: Why[]}>}}
 */
export function retrieve(exec, els, input) {
  const o = { ...DEFAULTS, ...input };
  const ix = indexOf(els);
  const { byRef } = ix;
  const hasVector = !!input.vector;
  const useWords = input.words !== false;
  const rows = seedRows(exec, { question: input.question, vector: input.vector, words: useWords, fetch: o.fetch, textK: o.textK, floor: o.floor });
  // the alias match, grown on its own: kept whole whatever the vector search adds
  const alias = aliasSeeds(rows, input.question, ix, o.ambiguous, new Set());
  let all = grow(exec, els, byRef, alias, o, new Map());
  if (hasVector) {
    const kinds = (/** @type {'guidance'|'cookbook'} */ g) => [...all.keys()].filter((r) => byRef.get(r)?.kind === g).length;
    const vec = vectorSeeds(rows, byRef, o, kinds);
    // an ambiguous phrase whose owner only the vector search found counts now
    const more = aliasSeeds(rows, input.question, ix, o.ambiguous, new Set(vec.keys()));
    /** @type {Map<string, {rrf: number, why: Why[]}>} */
    const seeds = new Map([...alias].map(([ref, c]) => [ref, { rrf: c.rrf, why: [...c.why] }]));
    for (const [ref, c] of more) if (!seeds.has(ref)) seeds.set(ref, { rrf: c.rrf, why: [...c.why] });
    for (const [ref, c] of vec) {
      const s = seeds.get(ref) ?? { rrf: 0, why: [] };
      seeds.set(ref, { rrf: s.rrf + c.rrf, why: [...c.why, ...s.why] });
    }
    // nothing found by either search: the nearest schema elements by meaning, below the floor, rather than nothing
    if (!seeds.size) for (const [ref, c] of nearestSeeds(exec, input, byRef, o)) seeds.set(ref, c);
    all = grow(exec, els, byRef, seeds, o, all);
  }
  const rank = (/** @type {any} */ w) => (w.by === 'vector' ? 0 : w.by === 'alias' ? 1 : 2);
  const out = [...all].map(([ref, v]) => {
    const el = /** @type {Element} */ (byRef.get(ref));
    const why = [...v.why].sort((a, b) => rank(a) - rank(b) || (/** @type {any} */ (a).role ?? '').localeCompare(/** @type {any} */ (b).role ?? '') || (/** @type {any} */ (a).from ?? '').localeCompare(/** @type {any} */ (b).from ?? ''));
    return { ref, kind: el.kind, label: el.label, seed: v.seed, rrf: round(v.rrf, 5), why };
  });
  out.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0));
  return { mode: hasVector ? (useWords ? 'hybrid' : 'vector') : 'words', elements: out };
}
