// @ts-check
/**
 * prompts.js: the Text2Cypher prompts, as pure functions of the two documents. No DOM and no
 * imports, so the page and the Node harness (harness/prompts.mjs) run the same code. The design is
 * NOTES D16 (the variants, layers and format) and D17 (the focused prompt, the reply).
 *
 *   INSTRUCTIONS                  the system instructions, identical in every variant: the task, the
 *                                 reply contract and Relate 1.7.0's Cypher as a query writer needs it
 *   schemaOnlyPrompt(schemaDoc)   from data/companies.schema.json: labels, relationship signatures,
 *                                 property names and types, keys and indexes. Nothing else.
 *   groundedPrompt(doc, {layers}) from data/companies.ontology.yaml, in LAYERS that switch on and off
 *   focusedPrompt(doc, refs, {layers})
 *                                 the whole structure, plus meaning for the selected elements only
 *   REPLY_SCHEMA                  the reply's JSON Schema; openaiResponseFormat(), webllmResponseFormat()
 *   replyIssues(reply)            what is wrong with a parsed reply ([] when nothing)
 *   estimateTokens(text)          a conservative token count, without a tokenizer
 *   layerSizes(prompt)            {layer: {segments, chars, tokens}}
 *   elementRefs(doc)              every element reference, in prompt order
 *   PromptError
 *
 * A prompt is {variant, layers, text, chars, tokens, segments}. `text` is the segments' texts
 * joined. A segment is {layer, ref, refs, text, tokens}: `ref` is the element it belongs to (null for
 * instructions, headings and the document's description), `refs` every element it names (a rule or
 * an example names several). Every segment is whole lines and ends with a line end, so the segments'
 * token estimates add up to the prompt's.
 *
 * Element references are the document's own form: node:<id>, relationship:<id>,
 * property:<node or relationship>.<property>, index:<node>.<index>. A selection for the focused
 * prompt may also name guidance:<id> and cookbook:<id>.
 *
 * The layers (`structure` is always on; INSTRUCTIONS are not a layer of the graph and always lead):
 *   structure     labels, property names and types with KEY, UNIQUE and NOT NULL, relationship
 *                 signatures, indexes: exactly what the schema-only prompt has
 *   descriptions  the document's, each element's, each property's
 *   aliases       each element's and property's aliases
 *   vocabularies  one_of with what each value means, patterns, ranges and units
 *   labels        optional and implied labels; how many relationships a node at each end has
 *   guidance      the rules for a query writer
 *   cookbook      worked questions and queries
 *
 * Why the text looks as it does:
 * - Fairness. The instructions are one constant, and the schema-only prompt and the grounded
 *   prompt's structure layer are rendered by the same code from fields both documents have, with
 *   the same order (node labels, relationship types and indexes sorted; KEY, UNIQUE and NOT NULL
 *   properties first, each group by name: an introspected document has no other order). So the
 *   grounded prompt with every
 *   meaning layer off is the schema-only prompt byte for byte, and what the grounded prompt adds is
 *   exactly what the ontology adds. The harness checks both.
 * - Engine dialect is in the instructions, for both variants; what the data means is only in the
 *   grounded document's layers. The instructions name no label, type or property of this graph.
 * - Every element is one block: its signature at the left margin, then indented lines about it, so
 *   everything about a property sits under the property, and a switched-off layer leaves no gap.
 *   Signatures are Cypher patterns, (:Organization) and (:Organization)-[:HAS_CEO]->(:Person), so
 *   the direction a query must follow is written the way the query writes it. A property line is
 *   `- name: TYPE` with KEY, UNIQUE and NOT NULL as the DDL spells them.
 * - The ontology's words are carried through unchanged: descriptions, aliases, rules, vocabulary
 *   meanings, notes and the cookbook are quoted as written. The only words added are the line
 *   labels (Aliases:, One of:, Values:, Pattern:, Range:, Ends:, Question:, Lesson:) and the spec's
 *   own meaning of an optional or implied label and of an end count.
 * - A vocabulary reads `One of:` when it covers every one_of value, one value per line as the
 *   literal a query writes ('Series A', an INTEGER code bare), so the line can be copied into a
 *   query. A vocabulary that covers only some values follows the full `One of:` list as `Values:`,
 *   with the document's note. A vocabulary shared by several properties is written once, under the
 *   first, and names the others. Patterns and ranges are one line each.
 * - Rules and examples name several elements, so they are sections of their own after the indexes:
 *   `## Rules`, one bullet per rule, and `## Examples`, each a question, its lesson and its query
 *   (at the left margin, as it would be sent).
 * - References (URLs) are left out: a link tells a model little for its tokens. Display, mappings
 *   and loading data are not for a query writer either.
 * - Descriptions are one line each, unwrapped: the page wraps them, and line breaks cost tokens.
 */

export class PromptError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'PromptError';
  }
}

/** The engine the instructions describe. */
export const RELATE_VERSION = '1.7.0';
const FULLTEXT_GUIDANCE = 'Pass nonempty content words. A bare * matches everything.';
const LEGACY_FULLTEXT_GUIDANCE = 'Pass content words only: an empty text, the modifiers -, + and ! and parentheses are refused, and * matches everything.';

// Recreate the historical system instruction for saved replies. Its full SHA-256
// still has to match. Fresh requests always use the current runtime.
/** @param {string} text @param {string} [version] */
export function promptForRecording(text, version = RELATE_VERSION) {
  const system = ['1.3.0', '1.6.0'].includes(version)
    ? text.replace(FULLTEXT_GUIDANCE, LEGACY_FULLTEXT_GUIDANCE)
    : text;
  return system.replace(`You write Cypher for Relate ${RELATE_VERSION},`, `You write Cypher for Relate ${version},`)
    .replace(`cookbook of worked Cypher queries for Relate ${RELATE_VERSION}.`, `cookbook of worked Cypher queries for Relate ${version}.`);
}
/** The one parameter a generated query may use: the embedded search_text. */
export const SEARCH_PARAMETER = 'search_vector';

export const LAYERS = Object.freeze(['structure', 'descriptions', 'aliases', 'vocabularies', 'labels', 'guidance', 'cookbook']);
/** The layers a focused prompt gives its selected elements by default. Aliases serve retrieval, so they are left out. */
export const FOCUSED_LAYERS = Object.freeze(['structure', 'descriptions', 'vocabularies', 'labels', 'guidance', 'cookbook']);

// ---- the instructions ---------------------------------------------------------------------------

/** One segment per part, so the page can draw them; joined, they are the instructions. */
const INSTRUCTION_PARTS = Object.freeze([
  `You write Cypher for Relate ${RELATE_VERSION}, an embedded openCypher graph database. Each question is about the graph described under "# The graph" below. Answer it with one read-only query. Use only the labels, relationship types, properties and indexes listed there, follow each relationship in the direction its signature shows, and follow any rules given with the graph.
`,
  `
# Reply
Reply with one JSON object and nothing else: {"cypher": "<the query>", "search_text": null}
- cypher: the query, without comments or a trailing semicolon.
- search_text: null, unless the query ranks nodes by meaning through a VECTOR index. Then it is the text to embed: a short phrase that says what to look for. The application embeds it with the model that made the index's vectors and binds the result as $${SEARCH_PARAMETER}, which the query passes to SEARCH. $${SEARCH_PARAMETER} is the only parameter: write every other value as a literal.
- When the graph cannot answer the question exactly, write the query that comes closest. Never answer in prose.
`,
  `
# How the graph is written
(:Label) is a node label and (:From)-[:TYPE]->(:To) a relationship type, recorded from the first node to the second. The lines under one, "- name: TYPE", are its properties: KEY is unique and always present, UNIQUE is unique, NOT NULL always present. A property without NOT NULL may be missing (null). Other indented lines describe the element above them.
`,
  `
# Relate's Cypher
- Read-only clauses only: MATCH, OPTIONAL MATCH, WHERE, WITH, UNWIND, RETURN, ORDER BY, SKIP, LIMIT, UNION, CALL { ... } subqueries, EXISTS { ... } and COUNT { ... }. Never CREATE, MERGE, SET, DELETE, REMOVE, LOAD CSV, schema commands or procedure calls. There is no APOC and no other plug-in library.
- Name every RETURN column with AS: RETURN o.name AS name, count(*) AS total.
- After a WITH or RETURN that aggregates, ORDER BY may use only the columns it projects, by their names: ORDER BY total DESC, name.
- Return property values, never whole nodes, relationships or paths.
- ORDER BY x DESC puts nulls first, and there is no NULLS LAST: add WHERE x IS NOT NULL to a top-N query on a property that may be missing.
- String comparison is exact and case-sensitive. toLower(), CONTAINS, STARTS WITH, ENDS WITH and =~ (a whole-string regular expression) are available.
- A DATE or a DATETIME never compares with a string: write date('2024-01-01') or datetime('2024-01-01T00:00:00Z'), or compare a component such as d.year.
`,
  `
# SEARCH
A FULLTEXT or VECTOR index is queried with SEARCH, written right after the MATCH (and its WHERE) that binds the variable it ranks:
MATCH (n:Label) SEARCH n IN (FULLTEXT INDEX index_name FOR 'some words' LIMIT 10) SCORE AS score
MATCH (n:Label) SEARCH n IN (VECTOR INDEX index_name FOR $${SEARCH_PARAMETER} LIMIT 10) SCORE AS score
- LIMIT is required. SEARCH ranks only the nodes its MATCH reaches, so restrict them in that MATCH's pattern and WHERE, before SEARCH; the LIMIT applies after the restriction. Write no WHERE inside the parentheses.
- Write the whole restricting pattern in the one MATCH that SEARCH follows. A SEARCH whose MATCH comes after another MATCH, a WITH or an UNWIND runs once for each row that clause passes on, and its LIMIT k applies to each row: k results per row, not k in all.
- LIMIT k keeps the k best nodes, and a node the pattern reaches by several paths comes back once per path: add WITH DISTINCT when the pattern can reach a node twice.
- A vector score is (1 + cosine) / 2, from 0 to 1, and LIMIT k returns k results however poor the match: when only close matches count, filter with WHERE score >= ... right after SCORE AS score if that MATCH has no WHERE before SEARCH, and otherwise with WITH ..., score WHERE score >= ... (one MATCH takes one WHERE).
- A full-text text is a query of whole words, ORed, case-insensitive, without stemming: 'motor' does not find 'Motors', so write each form ('motor motors'). ${FULLTEXT_GUIDANCE} The score is BM25, unbounded.
`,
]);

/** The system instructions, byte for byte the same in every variant. */
export const INSTRUCTIONS = INSTRUCTION_PARTS.join('');

// ---- tokens -------------------------------------------------------------------------------------

/**
 * A conservative token count for a BPE tokenizer such as Qwen's or OpenAI's, without one: a
 * lower-case or capitalised word costs one token per 7 letters, an upper-case run one per 3, each
 * digit one (Qwen splits numbers into digits), each other character one, a single space nothing,
 * each line end one and any longer run of spaces one. It is additive over whole lines, which is
 * what the layer tables need; the page may swap in the model's own count.
 * @param {string} text
 */
export function estimateTokens(text) {
  let n = 0;
  for (const m of text.matchAll(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|[0-9]|\n|[^\S\n]+|[^\sA-Za-z0-9]/g)) {
    const s = m[0];
    if (/^[A-Z]?[a-z]+$/.test(s)) n += Math.ceil(s.length / 7);
    else if (/^[A-Z]+$/.test(s)) n += Math.ceil(s.length / 3);
    else if (s === ' ') n += 0;
    else n += 1;
  }
  return n;
}

// ---- reading the documents ----------------------------------------------------------------------

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});
/** @param {unknown} a @returns {any[]} */
const list = (a) => (Array.isArray(a) ? a : []);
/** Code-unit order, which is byte order for the ASCII names here. @param {string} a @param {string} b */
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** @param {Record<string, any>} node */
const labelOf = (node) => {
  const l = node?.labels?.identifier;
  if (typeof l !== 'string' || !l) throw new PromptError('a node entry has no labels.identifier');
  return l;
};

/** @param {Record<string, any>} prop @param {string} id */
const dbName = (prop, id) => (typeof prop?.name === 'string' && prop.name ? prop.name : id);

/** @param {Record<string, any>} prop */
function typeText(prop) {
  const t = String(prop?.type ?? '');
  if (!t) throw new PromptError('a property has no type');
  return /^VECTOR</.test(t) && prop.dimension != null ? `${t}(${prop.dimension})` : t;
}

/**
 * KEY, UNIQUE and NOT NULL per property id, from the longhand constraints and the shorthand flags;
 * constraints over several properties are kept apart. PROPERTY_TYPE repeats the type and is not shown.
 * @param {Record<string, any>} holder
 */
function constraintsOf(holder) {
  /** @type {string[]} */ const key = [];
  const unique = new Set();
  const notNull = new Set();
  /** @type {Array<{type: string, properties: string[]}>} */ const multi = [];
  for (const c of Object.values(map(holder.constraints))) {
    const props = list(c?.properties).map(String);
    if (props.length > 1 && ['KEY', 'UNIQUE', 'EXISTS'].includes(c.type)) { multi.push({ type: c.type, properties: props }); continue; }
    const [p] = props;
    if (p == null) continue;
    if (c.type === 'KEY') { if (!key.includes(p)) key.push(p); } else if (c.type === 'UNIQUE') unique.add(p);
    else if (c.type === 'EXISTS') notNull.add(p);
  }
  for (const [id, prop] of Object.entries(map(holder.properties))) {
    if (prop?.key === true && !key.includes(id)) key.push(id);
    if (prop?.unique === true) unique.add(id);
    if (prop?.must_exist === true) notNull.add(id);
  }
  return { key, unique, notNull, multi };
}

/**
 * A holder's property ids in prompt order: KEY properties in constraint order, then the UNIQUE
 * ones, then the NOT NULL ones, then the rest, each group by database name. So a node's name comes
 * before its optional properties, in both documents alike.
 * @param {Record<string, any>} holder
 */
function propertyOrder(holder) {
  const props = map(holder.properties);
  const { key, unique, notNull } = constraintsOf(holder);
  const keys = key.filter((id) => id in props);
  const rank = (/** @type {string} */ id) => (unique.has(id) ? 0 : notNull.has(id) ? 1 : 2);
  const rest = Object.keys(props).filter((id) => !keys.includes(id))
    .sort((a, b) => rank(a) - rank(b) || cmp(dbName(props[a], a), dbName(props[b], b)) || cmp(a, b));
  return [...keys, ...rest];
}

/** @param {Record<string, any>} doc @param {string} id */
function nodeEntry(doc, id) {
  const n = map(doc.nodes)[id];
  if (!n) throw new PromptError(`no node entry ${id}`);
  return n;
}

/** @param {Record<string, any>} doc */
function sortedNodes(doc) {
  return Object.entries(map(doc.nodes)).sort(([a, x], [b, y]) => cmp(labelOf(x), labelOf(y)) || cmp(a, b));
}

/** @param {Record<string, any>} doc @param {Record<string, any>} rel */
function ends(doc, rel) {
  return { from: labelOf(nodeEntry(doc, rel?.from?.node)), to: labelOf(nodeEntry(doc, rel?.to?.node)) };
}

/** @param {Record<string, any>} doc */
function sortedRelationships(doc) {
  return Object.entries(map(doc.relationships)).map(([id, r]) => {
    if (typeof r?.type !== 'string' || !r.type) throw new PromptError(`relationship ${id} has no type`);
    return { id, r, ...ends(doc, r) };
  }).sort((a, b) => cmp(a.r.type, b.r.type) || cmp(a.from, b.from) || cmp(a.to, b.to) || cmp(a.id, b.id));
}

const INDEX_ORDER = ['FULLTEXT', 'VECTOR', 'POINT', 'TEXT', 'RANGE', 'LOOKUP'];

/** Every node entry's index, searchable kinds first, then by name. @param {Record<string, any>} doc */
function sortedIndexes(doc) {
  const out = [];
  for (const [nid, node] of Object.entries(map(doc.nodes))) {
    for (const [iid, idx] of Object.entries(map(node?.extensions?.indexes))) {
      const name = typeof idx?.name === 'string' && idx.name ? idx.name : iid;
      out.push({ nid, iid, node, idx, name, rank: INDEX_ORDER.indexOf(idx?.type) < 0 ? INDEX_ORDER.length : INDEX_ORDER.indexOf(idx?.type) });
    }
  }
  return out.sort((a, b) => a.rank - b.rank || cmp(a.name, b.name));
}

/** The index line: what SEARCH names, on what, and a vector's dimensions and similarity. */
function indexText(/** @type {{node: Record<string, any>, idx: Record<string, any>, name: string}} */ { node, idx, name }) {
  const props = map(node.properties);
  const label = list(idx.labels)[0] ?? labelOf(node);
  const on = list(idx.properties).map((p) => dbName(props[p], p)).join(', ');
  let extra = '';
  if (idx.type === 'VECTOR') {
    const o = map(idx.options);
    const dims = o['vector.dimensions'] ?? props[list(idx.properties)[0]]?.dimension;
    const sim = o['vector.similarity_function'];
    extra = [dims != null ? `${dims} dimensions` : '', sim ? String(sim).toLowerCase() : ''].filter(Boolean).map((s) => `, ${s}`).join('');
  }
  return `${idx.type} INDEX ${name} ON :${label}(${on})${extra}`;
}

/** The value as a query writes it: numbers and booleans bare, strings quoted. @param {string} v @param {string} type */
function literal(v, type) {
  if ((type === 'INTEGER' && /^-?[0-9]+$/.test(v)) || (type === 'FLOAT' && /^-?[0-9]+(\.[0-9]+)?$/.test(v))) return v;
  if (type === 'BOOLEAN') return v;
  const s = v.replaceAll('\\', '\\\\');
  return s.includes("'") ? `"${s.replaceAll('"', '\\"')}"` : `'${s}'`;
}

const REF = /^(node|relationship|property|index):([a-z0-9-]+)(?:\.([a-z0-9-]+))?$/;

/** The element a reference names, or null. @param {Record<string, any>} doc @param {string} ref */
function resolve(doc, ref) {
  const m = REF.exec(ref);
  if (!m) return null;
  const [, kind, a, b] = m;
  if (kind === 'node') return b ? null : map(doc.nodes)[a] ?? null;
  if (kind === 'relationship') return b ? null : map(doc.relationships)[a] ?? null;
  if (kind === 'property') return b ? map((map(doc.nodes)[a] ?? map(doc.relationships)[a])?.properties)[b] ?? null : null;
  return b ? map(map(doc.nodes)[a]?.extensions?.indexes)[b] ?? null : null;
}

/** `Organization.revenueCurrency` or `IN_CITY.isHeadOffice` for a property reference. @param {Record<string, any>} doc @param {string} ref */
function shortName(doc, ref) {
  const m = REF.exec(ref);
  if (!m || m[1] !== 'property') return ref;
  const node = map(doc.nodes)[m[2]];
  const holder = node ?? map(doc.relationships)[m[2]];
  return `${node ? labelOf(node) : holder.type}.${dbName(map(holder.properties)[m[3]], m[3])}`;
}

/** extensions.custom.relate-examples, or {}. @param {Record<string, any>} doc */
const own = (doc) => map(map(map(doc.extensions).custom)['relate-examples']);

/** @param {Record<string, any>} doc @param {string} ref @param {string} what */
function mustResolve(doc, ref, what) {
  if (!resolve(doc, ref)) throw new PromptError(`${what} names ${ref}, which the document does not have`);
}

/**
 * The vocabulary lines and range line attached to each element, keyed by reference.
 * @param {Record<string, any>} doc
 */
function detailIndex(doc) {
  /** @type {Map<string, {vocab: any, refs: string[]} >} */ const vocab = new Map();
  for (const v of list(own(doc).vocabulary)) {
    const refs = [...new Set([v?.element, ...list(v?.elements)].filter((x) => typeof x === 'string'))];
    if (!refs.length) throw new PromptError('a vocabulary entry names no element');
    for (const r of refs) mustResolve(doc, r, 'a vocabulary entry');
    if (vocab.has(refs[0])) throw new PromptError(`two vocabulary entries for ${refs[0]}`);
    vocab.set(refs[0], { vocab: v, refs });
  }
  /** @type {Map<string, any>} */ const ranges = new Map();
  for (const r of list(own(doc).ranges)) {
    mustResolve(doc, r?.element, 'a range');
    if (ranges.has(r.element)) throw new PromptError(`two ranges for ${r.element}`);
    ranges.set(r.element, r);
  }
  return { vocab, ranges };
}

// ---- building -----------------------------------------------------------------------------------

/**
 * @typedef {{layer: string, ref: string | null, refs: string[], text: string, tokens: number}} Segment
 * @typedef {{variant: string, layers: string[], text: string, chars: number, tokens: number, segments: Segment[]}} Prompt
 */

/** @param {string} layer @param {string | null} ref @param {string} text @param {string[]} [refs] @returns {Segment} */
function seg(layer, ref, text, refs) {
  if (!text.endsWith('\n')) throw new PromptError(`a segment does not end a line: ${JSON.stringify(text.slice(-40))}`);
  return { layer, ref, refs: refs ?? (ref ? [ref] : []), text, tokens: estimateTokens(text) };
}

/** The instructions as segments. @returns {Segment[]} */
const instructionSegments = () => INSTRUCTION_PARTS.map((t) => seg('instructions', null, t));

/** The text of an ontology string field, with no line break inside. @param {unknown} s */
const oneLine = (s) => String(s).replace(/\s*\n\s*/g, ' ').trim();

/**
 * Every segment of a document, every layer on, in prompt order. Which of them a prompt keeps is
 * the caller's choice (assemble).
 * @param {Record<string, any>} doc
 * @returns {Segment[]}
 */
function documentSegments(doc) {
  const { vocab, ranges } = detailIndex(doc);
  /** @type {Segment[]} */ const out = [];
  const push = (/** @type {Segment} */ s) => out.push(s);
  const meaning = own(doc);

  /** Aliases, then vocabularies and a range, under an element or property; `pad` is its indent. */
  const details = (/** @type {string} */ ref, /** @type {Record<string, any>} */ el, /** @type {string} */ pad, /** @type {string} */ type) => {
    if (typeof el.description === 'string' && el.description.trim()) push(seg('descriptions', ref, `${pad}${oneLine(el.description)}\n`));
    const aliases = list(el.aliases).map(String);
    if (aliases.length) push(seg('aliases', ref, `${pad}Aliases: ${aliases.join(', ')}\n`));
    const oneOf = list(el.one_of).map(String);
    const v = vocab.get(ref);
    const values = v ? Object.entries(map(v.vocab.values)).map(([k, m]) => [String(k), oneLine(m)]) : [];
    const covers = v && oneOf.length > 0 && oneOf.every((x) => values.some(([k]) => k === x)) && values.every(([k]) => oneOf.includes(k));
    if (oneOf.length && !covers) push(seg('vocabularies', ref, `${pad}One of: ${oneOf.map((x) => literal(x, type)).join(', ')}\n`));
    if (v) {
      const others = v.refs.filter((r) => r !== ref).map((r) => shortName(doc, r));
      const head = `${pad}${covers ? 'One of' : 'Values'}${others.length ? ` (also for ${others.join(', ')})` : ''}:${v.vocab.note ? ` ${oneLine(v.vocab.note)}` : ''}\n`;
      push(seg('vocabularies', ref, head + values.map(([k, m]) => `${pad}  ${literal(k, type)}: ${m}\n`).join(''), v.refs));
    }
    if (typeof el.pattern === 'string') push(seg('vocabularies', ref, `${pad}Pattern: ${el.pattern}\n`));
    const r = ranges.get(ref);
    if (r) {
      const note = r.note ? ` ${oneLine(r.note)}` : '';
      push(seg('vocabularies', ref, `${pad}Range: ${r.min} to ${r.max}${r.unit ? ` (${r.unit})` : ''}.${note}\n`));
    }
  };

  /** A holder's property lines with what is under each. */
  const properties = (/** @type {string} */ hid, /** @type {Record<string, any>} */ holder) => {
    const props = map(holder.properties);
    const c = constraintsOf(holder);
    for (const pid of propertyOrder(holder)) {
      const p = props[pid];
      const flags = c.key.includes(pid) ? ' KEY' : `${c.notNull.has(pid) ? ' NOT NULL' : ''}${c.unique.has(pid) ? ' UNIQUE' : ''}`;
      const ref = `property:${hid}.${pid}`;
      push(seg('structure', ref, `  - ${dbName(p, pid)}: ${typeText(p)}${flags}\n`));
      details(ref, p, '    ', String(p.type));
    }
    for (const m of c.multi) {
      push(seg('structure', null, `  - ${m.type === 'EXISTS' ? 'NOT NULL' : m.type} (${m.properties.map((id) => dbName(props[id], id)).join(', ')})\n`, m.properties.map((id) => `property:${hid}.${id}`)));
    }
  };

  push(seg('structure', null, '\n# The graph\n'));
  if (typeof doc.description === 'string' && doc.description.trim()) push(seg('descriptions', null, `${oneLine(doc.description)}\n`));

  push(seg('structure', null, '\n## Nodes\n'));
  for (const [nid, node] of sortedNodes(doc)) {
    const ref = `node:${nid}`;
    const label = labelOf(node);
    push(seg('structure', ref, `\n(:${label})\n`));
    details(ref, node, '  ', '');
    for (const l of list(node.labels?.optional)) push(seg('labels', ref, `  Optional label: ${l} (some ${label} nodes also carry it)\n`));
    for (const l of list(node.labels?.implied)) push(seg('labels', ref, `  Implied label: ${l} (every ${label} node also carries it)\n`));
    properties(nid, node);
  }

  push(seg('structure', null, '\n## Relationships\n'));
  for (const { id, r, from, to } of sortedRelationships(doc)) {
    const ref = `relationship:${id}`;
    push(seg('structure', ref, `\n(:${from})-[:${r.type}]->(:${to})\n`));
    details(ref, r, '  ', '');
    const end = (/** @type {Record<string, any>} */ e, /** @type {string} */ label, /** @type {string} */ way) => {
      const { count, min_count: min, max_count: max } = map(e);
      const n = count != null ? `exactly ${count}` : min != null && min > 0 && max != null ? `${min} to ${max}` : max != null ? `at most ${max}` : min != null && min > 0 ? `at least ${min}` : '';
      return n ? `each ${label} has ${n} ${way} ${r.type}` : '';
    };
    const counts = [end(r.from, from, 'outgoing'), end(r.to, to, 'incoming')].filter(Boolean);
    if (counts.length) push(seg('labels', ref, `  Ends: ${counts.join('; ')}.\n`));
    properties(id, r);
  }

  const indexes = sortedIndexes(doc);
  if (indexes.length) {
    push(seg('structure', null, '\n## Indexes\n'));
    for (const i of indexes) {
      const ref = `index:${i.nid}.${i.iid}`;
      push(seg('structure', ref, `${indexText(i)}\n`));
      details(ref, i.idx, '  ', '');
    }
  }

  const rules = list(meaning.guidance);
  if (rules.length) {
    push(seg('guidance', null, '\n## Rules\n'));
    for (const g of rules) {
      const refs = list(g?.elements).map(String);
      for (const r of refs) mustResolve(doc, r, `guidance ${g?.id}`);
      push(seg('guidance', `guidance:${g.id}`, `- ${oneLine(g.rule)}\n`, [`guidance:${g.id}`, ...refs]));
    }
  }

  const examples = list(meaning.cookbook);
  if (examples.length) {
    push(seg('cookbook', null, '\n## Examples\n'));
    for (const c of examples) {
      const refs = list(c?.uses).map(String);
      for (const r of refs) mustResolve(doc, r, `cookbook ${c?.id}`);
      const params = list(c.parameters).map((p) => `$${p}${p === SEARCH_PARAMETER ? ' (from search_text)' : ''}`);
      const text = [
        '',
        `Question: ${oneLine(c.question)}`,
        ...(c.teaches ? [`Lesson: ${oneLine(c.teaches)}`] : []),
        ...(params.length ? [`Parameters: ${params.join(', ')}`] : []),
        String(c.cypher).trimEnd(),
      ].join('\n');
      push(seg('cookbook', `cookbook:${c.id}`, `${text}\n`, [`cookbook:${c.id}`, ...refs]));
    }
  }
  return out;
}

/** @param {string} variant @param {string[]} layers @param {Segment[]} segments @returns {Prompt} */
function assemble(variant, layers, segments) {
  const all = [...instructionSegments(), ...segments];
  const text = all.map((s) => s.text).join('');
  return { variant, layers: [...layers], text, chars: text.length, tokens: all.reduce((n, s) => n + s.tokens, 0), segments: all };
}

/** @param {readonly string[] | undefined} layers */
function checkLayers(layers) {
  const ls = [...(layers ?? LAYERS)];
  for (const l of ls) if (!LAYERS.includes(l)) throw new PromptError(`unknown layer ${l} (the layers are ${LAYERS.join(', ')})`);
  if (!ls.includes('structure')) throw new PromptError('the structure layer cannot be switched off');
  return LAYERS.filter((l) => ls.includes(l));
}

/** A section heading goes when nothing of its section is left. @param {Segment[]} segs */
function dropEmptyHeadings(segs) {
  return segs.filter((s, i) => !(s.ref === null && (s.layer === 'guidance' || s.layer === 'cookbook') && segs[i + 1]?.layer !== s.layer));
}

/**
 * The schema-only prompt: what an honest introspection gives a model. Reads only structure, so a
 * schema document's descriptions or extensions, if it had any, would not reach the model.
 * @param {Record<string, any>} schemaDoc  data/companies.schema.json, parsed
 * @returns {Prompt}
 */
export function schemaOnlyPrompt(schemaDoc) {
  return assemble('schema-only', ['structure'], documentSegments(schemaDoc).filter((s) => s.layer === 'structure'));
}

/**
 * The grounded prompt, with the given layers (default all). Switching a layer off removes exactly
 * that layer's segments.
 * @param {Record<string, any>} doc  data/companies.ontology.yaml, parsed
 * @param {{layers?: readonly string[]}} [opts]
 * @returns {Prompt}
 */
export function groundedPrompt(doc, { layers } = {}) {
  const ls = checkLayers(layers);
  return assemble('grounded', ls, documentSegments(doc).filter((s) => ls.includes(s.layer)));
}

/**
 * The focused prompt for a small context: the whole structure, always, plus the meaning of the
 * selected elements only, so a missed element costs detail, never existence. A segment about an
 * element is kept when the selection names it (a shared vocabulary when it names any of its
 * elements); a rule when it names the rule or any element the rule names; an example when it names
 * the example or every element it uses (half was too loose: a name property most examples use pulled
 * in most of the cookbook). The document's description stays.
 * @param {Record<string, any>} doc
 * @param {Iterable<string>} refs  element references, guidance:<id>, cookbook:<id>
 * @param {{layers?: readonly string[]}} [opts]  default FOCUSED_LAYERS
 * @returns {Prompt}
 */
export function focusedPrompt(doc, refs, { layers = FOCUSED_LAYERS } = {}) {
  const ls = checkLayers(layers);
  const all = documentSegments(doc);
  const known = new Set(all.flatMap((s) => s.refs));
  const chosen = new Set();
  for (const r of refs) {
    if (!known.has(r) && !resolve(doc, r)) throw new PromptError(`the selection names ${r}, which the document does not have`);
    chosen.add(r);
  }
  const keep = (/** @type {Segment} */ s) => {
    if (s.layer === 'structure') return true;
    if (!ls.includes(s.layer)) return false;
    if (s.ref === null) return true;
    if (s.layer === 'cookbook') {
      const uses = s.refs.slice(1);
      return chosen.has(s.ref) || (uses.length > 0 && uses.every((r) => chosen.has(r)));
    }
    return s.refs.some((r) => chosen.has(r));
  };
  return assemble('focused', ls, dropEmptyHeadings(all.filter(keep)));
}

/**
 * Every element reference of a document, in prompt order: nodes and their properties,
 * relationships and theirs, indexes.
 * @param {Record<string, any>} doc
 */
export function elementRefs(doc) {
  return [...new Set(documentSegments(doc).filter((s) => s.layer === 'structure' && s.ref).map((s) => /** @type {string} */ (s.ref)))];
}

/**
 * Size per layer, instructions included, in LAYERS order.
 * @param {Prompt} prompt
 */
export function layerSizes(prompt) {
  /** @type {Record<string, {segments: number, chars: number, tokens: number}>} */ const out = {};
  for (const l of ['instructions', ...LAYERS]) out[l] = { segments: 0, chars: 0, tokens: 0 };
  for (const s of prompt.segments) {
    out[s.layer].segments++;
    out[s.layer].chars += s.text.length;
    out[s.layer].tokens += s.tokens;
  }
  return out;
}

// ---- the reply ----------------------------------------------------------------------------------

/** @template T @param {T} o @returns {T} */
function deepFreeze(o) {
  if (o && typeof o === 'object') {
    for (const v of Object.values(o)) deepFreeze(v);
    Object.freeze(o);
  }
  return o;
}

/**
 * The reply's JSON Schema. Valid for OpenAI's strict Structured Outputs (every property required,
 * additionalProperties false, the optional value a string-or-null union) and for WebLLM's JSON mode.
 */
export const REPLY_SCHEMA = deepFreeze({
  type: 'object',
  properties: {
    cypher: {
      type: 'string',
      description: `One read-only Cypher query for Relate ${RELATE_VERSION} that answers the question.`,
    },
    search_text: {
      anyOf: [{ type: 'string' }, { type: 'null' }],
      description: `The text to embed and bind as $${SEARCH_PARAMETER} when the query searches a VECTOR index by meaning; otherwise null.`,
    },
  },
  required: ['cypher', 'search_text'],
  additionalProperties: false,
});

/** The schema's name in an OpenAI request. */
export const REPLY_SCHEMA_NAME = 'cypher_reply';

/** OpenAI chat.completions `response_format`. */
export function openaiResponseFormat() {
  return { type: 'json_schema', json_schema: { name: REPLY_SCHEMA_NAME, strict: true, schema: structuredClone(REPLY_SCHEMA) } };
}

/** WebLLM 0.2.89 `response_format`: the schema as a string (NOTES W2). */
export function webllmResponseFormat() {
  return { type: 'json_object', schema: JSON.stringify(REPLY_SCHEMA) };
}

/** The query's text with its string literals blanked, so a `$` inside one is not a parameter. @param {string} q */
const outsideStrings = (q) => q.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''");

/**
 * What is wrong with a parsed reply, as sentences ([] when nothing): the contract the instructions
 * give, checked by shape and by the query's parameters.
 * @param {unknown} reply
 * @returns {string[]}
 */
export function replyIssues(reply) {
  if (!reply || typeof reply !== 'object' || Array.isArray(reply)) return ['the reply is not a JSON object'];
  const r = /** @type {Record<string, unknown>} */ (reply);
  /** @type {string[]} */ const issues = [];
  for (const k of Object.keys(r)) if (k !== 'cypher' && k !== 'search_text') issues.push(`the reply has a field the contract lacks: ${k}`);
  if (!('cypher' in r)) issues.push('the reply has no cypher');
  if (!('search_text' in r)) issues.push('the reply has no search_text (null when the query does not search by meaning)');
  if ('cypher' in r && (typeof r.cypher !== 'string' || !r.cypher.trim())) issues.push('cypher is not a non-empty string');
  const st = r.search_text;
  if ('search_text' in r && st !== null && (typeof st !== 'string' || !st.trim())) issues.push('search_text is neither null nor a non-empty string');
  if (typeof r.cypher === 'string') {
    const params = [...new Set([...outsideStrings(r.cypher).matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]))];
    for (const p of params) if (p !== SEARCH_PARAMETER) issues.push(`the query uses $${p}; $${SEARCH_PARAMETER} is the only parameter`);
    const uses = params.includes(SEARCH_PARAMETER);
    if (typeof st === 'string' && st.trim() && !uses) issues.push(`search_text is given but the query does not use $${SEARCH_PARAMETER}`);
    if (st === null && uses) issues.push(`the query uses $${SEARCH_PARAMETER} but search_text is null`);
  }
  return issues;
}
