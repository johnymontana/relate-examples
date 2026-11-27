// @ts-check
/**
 * lint.js: the checks on a generated query, driven by the ontology document and by nothing else.
 * What a reader should see before (or beside) a result: names the document does not declare, a
 * relationship written against its direction, a vocabulary the value is not in, an amount compared
 * without its currency, a write. What it attempts, and what it leaves alone, is NOTES D22.
 *
 *   lint(query, doc)                 Finding[]: every finding of the static rules, in query order
 *   engineFinding(query, exec)       Promise<Finding|null>: Relate's own EXPLAIN says it cannot plan it
 *   lintAll(query, doc, {exec})      Promise<Finding[]>: lint, plus engineFinding when exec is given
 *   analyse(query, doc)              {findings, usage}: the same pass, with what the query uses (compare.js)
 *   shape(query)                     its patterns' variables and links, the entities it names by a literal,
 *                                    and what each column of its RETURN is (web/resultgraph.js)
 *   RULES                            {rule id: what it checks}
 *
 * A Finding is {rule, message, at: {start, end, line, column, text}, element, related}: `at` is the place
 * in the query (offsets in the text as written, line and column from 1), `element` the document's own
 * reference for the entry that explains it (`node:<id>`, `relationship:<id>`, `property:<holder>.<id>`),
 * or null when the document has none, `related` further references (the currency property of an amount).
 *
 * Which rules fire is read from the document: the declared labels, relationship types (with their ends,
 * shared role labels such as Place and Investor included) and properties; the relationships whose
 * description or guidance says to match them without direction; the properties with a vocabulary
 * (`one_of`); the amounts and the property that carries each one's currency (ranges whose unit reads
 * `units of <property>`, and the description "ISO 4217 code of <amount>"). Nothing here names a label.
 *
 * The reader is not a Cypher parser. It strips comments, masks string literals, and finds node and
 * relationship patterns (variables, labels, types, inline maps, direction, variable length) and
 * `variable.property` accesses; a variable's labels are those of every pattern that names it. Where it
 * is unsure (a label expression, a variable it cannot place, a rebound name) it says nothing.
 *
 * Shared by the page, the engine worker and the Node harness. It imports only ontology.js.
 */
import { nodeLabel, relationshipSignature, undirectedIds } from './ontology.js';

/** The rules, in the order the harness reports them. */
export const RULES = Object.freeze({
  'unknown-label': 'a label the document does not declare',
  'unknown-type': 'a relationship type the document does not declare',
  'unknown-property': 'a property the document does not declare on the label or type that carries it',
  'property-not-on-label': 'a property declared elsewhere, used on a label or type that does not carry it',
  'wrong-direction': 'a relationship written against its declared direction',
  'wrong-endpoints': 'a relationship between labels that are not its ends',
  'directed-link': 'a relationship the document says to match without direction, written with one',
  'vocabulary-value': 'a literal that is not in the property\'s vocabulary',
  'currency-filter': 'an amount compared or ordered with no filter on its currency',
  'write-clause': 'a write clause (the page is read-only)',
  syntax: 'Relate\'s EXPLAIN cannot plan the query',
});

/**
 * @typedef {{start: number, end: number, line: number, column: number, text: string}} Place
 * @typedef {{rule: string, message: string, at: Place, element: string | null, related: string[]}} Finding
 * @typedef {{kind: 'node' | 'relationship', holderId: string, holder: string, propId: string, name: string, prop: Record<string, any>, ref: string}} Decl
 */

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

// ---- the document, indexed ---------------------------------------------------------------------------

/** @param {string} s */
const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
/** @param {string} s */
const unplural = (s) => (s.length > 3 ? s.replace(/s$/, '') : s);

/** @param {string} a @param {string} b */
function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const t = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = t;
    }
  }
  return row[b.length];
}

/**
 * @typedef {{id: string, node: Record<string, any>, carries: Set<string>, carriers: Set<string>, props: Map<string, Decl>}} LabelInfo
 * @typedef {{id: string, rel: Record<string, any>, ends: Array<{from: string, to: string}>, props: Map<string, Decl>, undirected: boolean}} TypeInfo
 * @typedef {{amount: string, amountName: string, currency: string, currencyName: string}} Amount
 */

/** @type {WeakMap<object, ReturnType<typeof buildIndex>>} */
const INDEXES = new WeakMap();

/** @param {Record<string, any>} doc */
function buildIndex(doc) {
  const own = map(map(map(doc.extensions).custom)['relate-examples']);
  /** @type {Map<string, LabelInfo>} */
  const labels = new Map();
  /** @type {Map<string, TypeInfo>} */
  const types = new Map();
  /** @type {Map<string, Decl[]>} */
  const byName = new Map();
  /** @param {Decl} d */
  const addDecl = (d) => {
    if (!byName.has(d.name)) byName.set(d.name, []);
    /** @type {Decl[]} */ (byName.get(d.name)).push(d);
  };

  for (const [id, node] of Object.entries(map(doc.nodes))) {
    const label = nodeLabel(node);
    const lab = map(node.labels);
    /** @type {LabelInfo} */
    const info = { id, node, carries: new Set([...(lab.implied ?? []), ...(lab.optional ?? [])]), carriers: new Set(), props: new Map() };
    for (const [propId, prop] of Object.entries(map(node.properties))) {
      const name = prop.name ?? propId;
      /** @type {Decl} */
      const d = { kind: 'node', holderId: id, holder: label, propId, name, prop, ref: `property:${id}.${propId}` };
      info.props.set(name, d);
      addDecl(d);
    }
    labels.set(label, info);
  }
  for (const [label, info] of labels) for (const c of info.carries) labels.get(c)?.carriers.add(label);

  // the relationships whose description or a guidance rule says "without direction" (ontology.js, which the Ontology view reads too)
  const undirected = undirectedIds(doc);

  for (const [id, rel] of Object.entries(map(doc.relationships))) {
    const [type, from, to] = relationshipSignature(doc, id);
    const prior = types.get(type);
    /** @type {TypeInfo} */
    const info = prior ?? { id, rel, ends: [], props: new Map(), undirected: false };
    info.ends.push({ from, to });
    info.undirected ||= undirected.has(id);
    for (const [propId, prop] of Object.entries(map(rel.properties))) {
      const name = prop.name ?? propId;
      /** @type {Decl} */
      const d = { kind: 'relationship', holderId: id, holder: type, propId, name, prop, ref: `property:${id}.${propId}` };
      info.props.set(name, d);
      addDecl(d);
    }
    types.set(type, info);
  }

  // amounts and the property carrying their currency
  /** @type {Map<string, Amount>} */
  const amounts = new Map(); // `${holderId}.${amountName}`
  /** @param {Decl} amount @param {string} currencyName */
  const pair = (amount, currencyName) => {
    const holder = amount.kind === 'node' ? [...labels.values()].find((l) => l.id === amount.holderId) : [...types.values()].find((t) => t.id === amount.holderId);
    const cur = holder?.props.get(currencyName);
    if (!cur || cur === amount) return;
    amounts.set(`${amount.holderId}.${amount.name}`, { amount: amount.ref, amountName: amount.name, currency: cur.ref, currencyName });
  };
  /** @param {string} ref @returns {Decl | undefined} */
  const declOf = (ref) => {
    const m = /^property:([^.]+)\.(.+)$/.exec(ref);
    if (!m) return undefined;
    return (byName.get(m[2]) ?? []).find((d) => d.holderId === m[1]) ?? [...byName.values()].flat().find((d) => d.holderId === m[1] && d.propId === m[2]);
  };
  for (const r of own.ranges ?? []) {
    const m = /^units of ([\p{L}_][\p{L}\p{N}_]*)$/u.exec(String(r.unit ?? ''));
    const d = declOf(String(r.element ?? ''));
    if (m && d) pair(d, m[1]);
  }
  for (const decls of byName.values()) {
    for (const cur of decls) {
      const m = /ISO 4217 code of ([\p{L}_][\p{L}\p{N}_]*)/u.exec(String(cur.prop.description ?? ''));
      if (!m) continue;
      const amount = decls.length ? (byName.get(m[1]) ?? []).find((d) => d.holderId === cur.holderId) : undefined;
      if (amount && !amounts.has(`${amount.holderId}.${amount.name}`)) pair(amount, cur.name);
    }
  }

  // vocabularies: one_of on a property, else the keys of a vocabulary entry
  /** @type {Map<string, string[]>} */
  const vocab = new Map();
  for (const decls of byName.values()) for (const d of decls) if (Array.isArray(d.prop.one_of) && d.prop.one_of.length) vocab.set(d.ref, d.prop.one_of.map(String));
  for (const v of own.vocabulary ?? []) {
    const d = declOf(String(v.element ?? ''));
    if (d && !vocab.has(d.ref)) vocab.set(d.ref, Object.keys(map(v.values)));
  }
  return { doc, labels, types, byName, amounts, vocab };
}

/** @param {Record<string, any>} doc */
export function index(doc) {
  let ix = INDEXES.get(doc);
  if (!ix) {
    ix = buildIndex(doc);
    INDEXES.set(doc, ix);
  }
  return ix;
}

/**
 * The properties a node with these labels can carry. A property a written label declares itself is
 * resolved to that label only; a role's carriers and the labels it carries are consulted only for the
 * names no written label declares, so `p.uri` on a `:Person` is Person.uri, not Investor.uri as well.
 */
function propsOfLabels(/** @type {ReturnType<typeof buildIndex>} */ ix, /** @type {Iterable<string>} */ set) {
  /** @type {Map<string, Decl[]>} */
  const out = new Map();
  const labels = [...set].filter((l) => ix.labels.has(l));
  for (const l of labels) {
    for (const d of /** @type {LabelInfo} */ (ix.labels.get(l)).props.values()) {
      if (!out.has(d.name)) out.set(d.name, []);
      /** @type {Decl[]} */ (out.get(d.name)).push(d);
    }
  }
  const own = new Set(out.keys());
  for (const l of labels) {
    const info = /** @type {LabelInfo} */ (ix.labels.get(l));
    for (const c of [...info.carries, ...info.carriers]) {
      for (const d of ix.labels.get(c)?.props.values() ?? []) {
        if (own.has(d.name)) continue;
        if (!out.has(d.name)) out.set(d.name, []);
        const list = /** @type {Decl[]} */ (out.get(d.name));
        if (!list.includes(d)) list.push(d);
      }
    }
  }
  return out;
}

/** May a node written with label `l` be a node the document calls `e`? Role labels count both ways. */
function mayBe(/** @type {ReturnType<typeof buildIndex>} */ ix, /** @type {string} */ l, /** @type {string} */ e) {
  if (l === e) return true;
  const li = ix.labels.get(l);
  const ei = ix.labels.get(e);
  if (!li || !ei) return true; // a label the document does not know is not judged here
  return li.carries.has(e) || ei.carries.has(l);
}

/**
 * The nearest declared name to `name`: the same letters in another case or spelling, an alias, or a
 * small edit away.
 * @param {string} name @param {Array<{display: string, ref: string | null, names: string[], aliases: string[]}>} entries
 * @returns {{display: string, ref: string | null, via: string} | null}
 */
function suggest(name, entries) {
  const n = norm(name);
  const n2 = unplural(n);
  for (const e of entries) if (e.names.some((x) => norm(x) === n || norm(x) === n2)) return { display: e.display, ref: e.ref, via: 'spelling' };
  for (const e of entries) if (e.aliases.some((a) => norm(a) === n || norm(a) === n2 || unplural(norm(a)) === n2)) return { display: e.display, ref: e.ref, via: 'alias' };
  const limit = n.length <= 4 ? 1 : n.length <= 8 ? 2 : 3;
  /** @type {{display: string, ref: string | null, d: number} | null} */
  let best = null;
  for (const e of entries) {
    for (const x of e.names) {
      const d = distance(n, norm(x));
      if (d <= limit && (!best || d < best.d)) best = { display: e.display, ref: e.ref, d };
    }
  }
  return best ? { display: best.display, ref: best.ref, via: 'near' } : null;
}

// ---- the reader --------------------------------------------------------------------------------------

/**
 * Comments become spaces and a string literal's text becomes underscores between its quotes, offsets
 * unchanged; `lits` keeps each literal by the offset of its opening quote.
 * @param {string} q
 * @returns {{text: string, lits: Map<number, {value: string, end: number}>}}
 */
function mask(q) {
  const out = q.split('');
  /** @type {Map<number, {value: string, end: number}>} */
  const lits = new Map();
  let i = 0;
  while (i < q.length) {
    const c = q[i];
    const d = q[i + 1];
    if (c === '/' && d === '/') {
      while (i < q.length && q[i] !== '\n') out[i++] = ' ';
    } else if (c === '/' && d === '*') {
      const e = q.indexOf('*/', i + 2);
      const end = e < 0 ? q.length : e + 2;
      for (let k = i; k < end; k++) if (q[k] !== '\n') out[k] = ' ';
      i = end;
    } else if (c === "'" || c === '"') {
      let j = i + 1;
      let value = '';
      while (j < q.length && q[j] !== c) {
        if (q[j] === '\\' && j + 1 < q.length) {
          const n = q[j + 1];
          value += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          out[j] = '_';
          out[j + 1] = '_';
          j += 2;
        } else {
          value += q[j];
          if (q[j] !== '\n') out[j] = '_';
          j++;
        }
      }
      const end = Math.min(j + 1, q.length);
      lits.set(i, { value, end });
      i = end;
    } else if (c === '`') {
      const e = q.indexOf('`', i + 1);
      i = e < 0 ? q.length : e + 1;
    } else i++;
  }
  return { text: out.join(''), lits };
}

const IDENT = /[\p{L}_][\p{L}\p{N}_]*/uy;
/** @param {string} s @param {number} i @returns {{name: string, start: number, end: number} | null} */
function ident(s, i) {
  if (s[i] === '`') {
    const e = s.indexOf('`', i + 1);
    return e < 0 ? null : { name: s.slice(i + 1, e), start: i, end: e + 1 };
  }
  IDENT.lastIndex = i;
  const m = IDENT.exec(s);
  return m ? { name: m[0], start: i, end: i + m[0].length } : null;
}
/** @param {string} s @param {number} i */
const skip = (s, i) => {
  while (i < s.length && /\s/.test(s[i])) i++;
  return i;
};
/** Index of the bracket closing the one at `i`, or -1. @param {string} s @param {number} i */
function closing(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    const c = s[j];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') {
      depth--;
      if (depth === 0) return j;
      if (depth < 0) return -1;
    }
  }
  return -1;
}

/**
 * @typedef {{key: string, keyStart: number, keyEnd: number, valStart: number, valEnd: number}} Entry
 * @typedef {{start: number, end: number, variable: string | null, labels: Array<{name: string, start: number, end: number}>, unsure: boolean, entries: Entry[]}} NodeP
 * @typedef {{start: number, end: number, variable: string | null, types: Array<{name: string, start: number, end: number}>, unsure: boolean, varLength: boolean, direction: 'out' | 'in' | 'both', entries: Entry[]}} RelP
 */

/** The `key: value` entries of the map between `a` (after `{`) and `b` (the `}`). @returns {Entry[]} */
function mapEntries(/** @type {string} */ s, /** @type {number} */ a, /** @type {number} */ b) {
  /** @type {Entry[]} */
  const out = [];
  let depth = 0;
  let from = a;
  for (let j = a; j <= b; j++) {
    const c = s[j];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    if ((c === ',' && depth === 0) || j === b) {
      const k0 = skip(s, from);
      const id = ident(s, k0);
      if (id) {
        const colon = skip(s, id.end);
        if (s[colon] === ':') {
          const v0 = skip(s, colon + 1);
          let v1 = j;
          while (v1 > v0 && /\s/.test(s[v1 - 1])) v1--;
          out.push({ key: id.name, keyStart: id.start, keyEnd: id.end, valStart: v0, valEnd: v1 });
        }
      }
      from = j + 1;
    }
  }
  return out;
}

/** @returns {NodeP | null} */
function readNode(/** @type {string} */ s, /** @type {number} */ i) {
  if (s[i] !== '(') return null;
  let j = skip(s, i + 1);
  /** @type {NodeP} */
  const n = { start: i, end: 0, variable: null, labels: [], unsure: false, entries: [] };
  const v = ident(s, j);
  if (v) {
    n.variable = v.name;
    j = skip(s, v.end);
  }
  while (s[j] === ':') {
    const l = ident(s, skip(s, j + 1));
    if (!l) return null;
    n.labels.push({ name: l.name, start: l.start, end: l.end });
    j = skip(s, l.end);
  }
  if (/[|&!%]/.test(s[j] ?? '')) n.unsure = true;
  if (s[j] === '{') {
    const e = closing(s, j);
    if (e < 0) return null;
    n.entries = mapEntries(s, j + 1, e);
    j = skip(s, e + 1);
  }
  if (s[j] !== ')') return null;
  n.end = j + 1;
  return n;
}

/** The relationship pattern starting at the first non-blank after `from`, then the node that must follow. */
function readLink(/** @type {string} */ s, /** @type {number} */ from) {
  let k = skip(s, from);
  const start = k;
  const left = s[k] === '<';
  if (left) k++;
  if (s[k] !== '-') return null;
  k++;
  /** @type {RelP} */
  const r = { start, end: 0, variable: null, types: [], unsure: false, varLength: false, direction: 'both', entries: [] };
  if (s[k] === '[') {
    const e = closing(s, k);
    if (e < 0) return null;
    readRelInner(s, k + 1, e, r);
    k = e + 1;
  }
  if (s[k] !== '-') return null;
  k++;
  const right = s[k] === '>';
  if (right) k++;
  r.direction = left && !right ? 'in' : right && !left ? 'out' : 'both';
  r.end = k;
  const next = readNode(s, skip(s, k));
  return next ? { rel: r, node: next } : null;
}

function readRelInner(/** @type {string} */ s, /** @type {number} */ a, /** @type {number} */ b, /** @type {RelP} */ r) {
  let j = skip(s, a);
  const v = ident(s, j);
  if (v) {
    r.variable = v.name;
    j = skip(s, v.end);
  }
  if (s[j] === ':') {
    j++;
    for (;;) {
      j = skip(s, j);
      if (s[j] === ':') j = skip(s, j + 1);
      const t = ident(s, j);
      if (!t) {
        r.unsure = true;
        return;
      }
      r.types.push({ name: t.name, start: t.start, end: t.end });
      j = skip(s, t.end);
      if (s[j] === '|') j++;
      else break;
    }
  }
  if (s[j] === '*') {
    r.varLength = true;
    j++;
    while (j < b && /[\d.\s]/.test(s[j])) j++;
    j = skip(s, j);
  }
  if (s[j] === '{') {
    const e = closing(s, j);
    if (e < 0 || e > b) {
      r.unsure = true;
      return;
    }
    r.entries = mapEntries(s, j + 1, e);
    j = skip(s, e + 1);
  }
  if (j < b) r.unsure = true; // a label expression, WHERE, anything else: not read
}

/**
 * @param {string} s the masked text
 * @returns {Array<{nodes: NodeP[], rels: RelP[]}>}
 */
function readChains(s) {
  /** @type {Array<{nodes: NodeP[], rels: RelP[]}>} */
  const chains = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '(') {
      i++;
      continue;
    }
    const first = readNode(s, i);
    // a bare `(x)` right after a word is a call: count(x), size(x)
    if (!first || (/[\p{L}\p{N}_`]/u.test(s[i - 1] ?? '') && !first.labels.length && !first.entries.length)) {
      i++;
      continue;
    }
    const chain = { nodes: [first], rels: /** @type {RelP[]} */ ([]) };
    let end = first.end;
    for (;;) {
      const link = readLink(s, end);
      if (!link) break;
      chain.rels.push(link.rel);
      chain.nodes.push(link.node);
      end = link.node.end;
    }
    chains.push(chain);
    i = end;
  }
  return chains;
}

// ---- the query's shape: its patterns and what its columns are --------------------------------------------

const CLAUSE_WORD = /\b(RETURN|WITH|ORDER\s+BY|SKIP|LIMIT|WHERE|MATCH|OPTIONAL\s+MATCH|UNWIND|CALL|UNION|SEARCH)\b/giu;

/**
 * The top-level clauses of a masked query (outside every bracket), as {word, start, end}: `end` is where
 * the next top-level clause starts.
 * @param {string} s
 */
function topClauses(s) {
  /** @type {number[]} */ const depth = [];
  let d = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(' || c === '[' || c === '{') d++;
    depth.push(d);
    if (c === ')' || c === ']' || c === '}') d = Math.max(0, d - 1);
  }
  /** @type {Array<{word: string, start: number, body: number, end: number}>} */ const out = [];
  for (const m of s.matchAll(CLAUSE_WORD)) {
    const at = m.index ?? 0;
    if (depth[at] !== 0) continue;
    out.push({ word: m[1].toUpperCase().replace(/\s+/g, ' '), start: at, body: at + m[0].length, end: s.length });
  }
  for (let i = 0; i + 1 < out.length; i++) out[i].end = out[i + 1].start;
  return out;
}

/** The comma-separated items of a projection's text, at bracket depth 0, each with its offset in `t`. @param {string} t */
function projectionItems(t) {
  /** @type {Array<{text: string, at: number}>} */ const out = [];
  let d = 0;
  let from = 0;
  for (let i = 0; i <= t.length; i++) {
    const c = t[i];
    if (c === '(' || c === '[' || c === '{') d++;
    else if (c === ')' || c === ']' || c === '}') d--;
    if (i === t.length || (c === ',' && d === 0)) {
      const raw = t.slice(from, i);
      const text = raw.trim();
      if (text) out.push({ text, at: from + raw.indexOf(text) });
      from = i + 1;
    }
  }
  return out;
}

const ITEM_AS = new RegExp(`^([\\s\\S]*?)\\s+AS\\s+(\`[^\`]+\`|${'[\\p{L}_][\\p{L}\\p{N}_]*'})\\s*$`, 'iu');
const ITEM_VAR = /^(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)$/u;
const ITEM_PROP = /^(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)\s*\.\s*(`[^`]+`|[\p{L}_][\p{L}\p{N}_]*)$/u;
const ITEM_COLLECT = /^collect\s*\(\s*(?:DISTINCT\s+)?([\s\S]+?)\s*\)$/iu;

/**
 * What a query matches and what its columns are, as far as a reader of its text can tell: the
 * variables its node patterns name with their labels, the links between named variables (adjacent in a
 * pattern), and each column of its final RETURN traced to a variable or a variable's property, through
 * the WITHs before it (`WITH o.name AS name RETURN name` is o's name). `collect(v.p)` is a list of them.
 * Not a parser: a column it cannot trace has neither `variable` nor `property`, and a query with UNION
 * gives no columns (each branch may differ). `anchors` are the entities the query names by a literal: a
 * node pattern's inline map (`(:Organization {name: 'Microsoft'})`, its variable `@<offset>` when it has
 * none) or a `v.p = '…'` comparison; `searches` are those it finds through a full-text index with a literal. The result graph (web/resultgraph.js) reads it.
 * @param {string} query
 * @returns {{variables: Record<string, string[]>, links: Array<{from: string, to: string, types: string[], direction: 'out' | 'in' | 'both', varLength: boolean}>,
 *   anchors: Array<{variable: string, property: string, value: string}>,
 *   searches: Array<{variable: string, index: string, value: string, limit: number | null}>,
 *   columns: Array<{column: string, variable: string | null, property: string | null, list: boolean}>, union: boolean}}
 */
export function shape(query) {
  const q = String(query ?? '');
  const { text: s, lits } = mask(q);
  const chains = readChains(s);
  /** @type {Record<string, string[]>} */ const variables = {};
  /** @type {Array<{from: string, to: string, types: string[], direction: 'out' | 'in' | 'both', varLength: boolean}>} */ const links = [];
  /** @type {Array<{variable: string, property: string, value: string}>} */ const anchors = [];
  // a node pattern with no variable is named by where it starts (`@41`), which no Cypher name can be
  const varOf = (/** @type {NodeP} */ n) => n.variable ?? `@${n.start}`;
  /** The string literal starting at `at` in the query, or null. @param {number} at */
  const literalAt = (at) => ((q[at] === "'" || q[at] === '"') ? lits.get(at)?.value ?? null : null);
  for (const c of chains) {
    for (const n of c.nodes) {
      if (n.unsure) continue;
      const v = varOf(n);
      const set = new Set(variables[v] ?? []);
      for (const l of n.labels) set.add(l.name);
      variables[v] = [...set].sort();
      for (const e of n.entries) {
        const value = literalAt(e.valStart);
        if (value !== null && e.valEnd === lits.get(e.valStart)?.end) anchors.push({ variable: v, property: e.key, value });
      }
    }
    c.rels.forEach((r, i) => {
      if (r.unsure || c.nodes[i].unsure || c.nodes[i + 1].unsure) return;
      links.push({ from: varOf(c.nodes[i]), to: varOf(c.nodes[i + 1]), types: r.types.map((t) => t.name), direction: r.direction, varLength: r.varLength });
    });
  }
  // `v.p = 'literal'` in a WHERE: the query names that entity too
  for (const m of s.matchAll(new RegExp(`(?<![\\p{L}\\p{N}_.\`$])(${NAME})\\.(\`[^\`]+\`|${NAME})\\s*=\\s*(?=['"_])`, 'gu'))) {
    const at = (m.index ?? 0) + m[0].length;
    const value = literalAt(at);
    if (value !== null && variables[m[1]]) anchors.push({ variable: m[1], property: m[2].replace(/^`|`$/g, ''), value });
  }
  // `SEARCH v IN (FULLTEXT INDEX name FOR 'literal' LIMIT n)`: the query finds that entity through an index
  /** @type {Array<{variable: string, index: string, value: string, limit: number | null}>} */ const searches = [];
  for (const m of s.matchAll(new RegExp(`\\bSEARCH\\s+(${NAME})\\s+IN\\s*\\(\\s*FULLTEXT\\s+INDEX\\s+(${NAME})\\s+FOR\\s*(?=['"])`, 'giu'))) {
    const at = (m.index ?? 0) + m[0].length;
    const value = literalAt(at);
    const end = lits.get(at)?.end;
    const limit = end === undefined ? null : /^\s*LIMIT\s+(\d+)\b/i.exec(s.slice(end))?.[1];
    if (value !== null) searches.push({ variable: m[1], index: m[2], value, limit: limit ? Number(limit) : null });
  }
  const clauses = topClauses(s);
  const union = clauses.some((c) => c.word === 'UNION');
  /** @type {Map<string, {variable: string | null, property: string | null, list: boolean}>} */
  let env = new Map();
  const name = (/** @type {string} */ t) => t.replace(/^`|`$/g, '');
  /** @param {string} expr @returns {{variable: string | null, property: string | null, list: boolean}} */
  const trace = (expr) => {
    const e = expr.trim();
    const col = ITEM_COLLECT.exec(e);
    if (col) { const inner = trace(col[1]); return inner.variable && !inner.list ? { ...inner, list: true } : { variable: null, property: null, list: false }; }
    const p = ITEM_PROP.exec(e);
    if (p) {
      const base = env.get(name(p[1]));
      // a property of a name a WITH bound to a variable is that variable's property; of anything else, untraced
      if (base && base.variable && !base.property && !base.list) return { variable: base.variable, property: name(p[2]), list: false };
      if (!base && variables[name(p[1])]) return { variable: name(p[1]), property: name(p[2]), list: false };
      return { variable: null, property: null, list: false };
    }
    const v = ITEM_VAR.exec(e);
    if (v) return env.get(name(v[1])) ?? (variables[name(v[1])] ? { variable: name(v[1]), property: null, list: false } : { variable: null, property: null, list: false });
    return { variable: null, property: null, list: false };
  };
  /** @type {Array<{column: string, variable: string | null, property: string | null, list: boolean}>} */ let columns = [];
  for (const c of clauses) {
    if (c.word !== 'WITH' && c.word !== 'RETURN') continue;
    const distinct = /^\s*DISTINCT\b/i.exec(s.slice(c.body, c.end));
    const from = c.body + (distinct ? distinct[0].length : 0);
    const items = projectionItems(s.slice(from, c.end));
    /** @type {Map<string, {variable: string | null, property: string | null, list: boolean}>} */ const next = new Map();
    /** @type {typeof columns} */ const cols = [];
    for (const { text: item, at } of items) {
      if (item === '*') { for (const [k, v] of env) next.set(k, v); continue; }
      const m = ITEM_AS.exec(item);
      const expr = m ? m[1] : item;
      // a column's name is its alias, or the expression as written (read from the query: strings are masked in `s`)
      const column = m ? name(m[2]) : String(query).slice(from + at, from + at + item.length);
      const t = trace(expr);
      next.set(column, t);
      cols.push({ column, ...t });
    }
    env = next;
    if (c.word === 'RETURN') columns = cols;
  }
  const seen = new Set();
  const uniqueAnchors = anchors.filter((a) => { const k = `${a.variable}\u0000${a.property}\u0000${a.value}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { variables, links, anchors: uniqueAnchors, searches, columns: union ? [] : columns, union };
}

// ---- the rules ---------------------------------------------------------------------------------------

/**
 * A write keyword in a query's code: not as a property or map key (`x.set`, `{remove: 1}`), and not inside a
 * backticked name (blanked first by `writeText`). A `CALL` of a procedure is a write unless it is one of
 * READ_PROCEDURES; `CALL { ... }` is a subquery and is left alone.
 */
export const WRITE_CLAUSE = /(?<![\p{L}\p{N}_.$])(CREATE|MERGE|DELETE|DETACH|DROP|SET|REMOVE|LOAD\s+CSV)(?![\p{L}\p{N}_])(?!\s*:(?!:))/giu;
/** The procedures whose SHOW PROCEDURES mode is READ on Relate 1.3.0 (web/engine.js reads the modes itself for the guard). */
export const READ_PROCEDURES = Object.freeze(['db.awaitIndex', 'db.awaitIndexes', 'db.index.fulltext.awaitEventuallyConsistentIndexRefresh', 'db.index.fulltext.listAvailableAnalyzers',
  'db.index.fulltext.queryNodes', 'db.index.fulltext.queryRelationships', 'db.index.vector.queryNodes', 'db.index.vector.queryRelationships', 'db.info', 'db.labels', 'db.ping',
  'db.prepareForReplanning', 'db.propertyKeys', 'db.relationshipTypes', 'db.schema.nodeTypeProperties', 'db.schema.relTypeProperties', 'db.schema.visualization', 'db.stats.retrieve']);
const CALL_PROCEDURE = /(?<![\p{L}\p{N}_.$])CALL\s+([\p{L}_][\p{L}\p{N}_.]*)\s*\(/giu;
/** @param {string} s the masked query: its backticked names become U+0001, which is neither an identifier character nor a space, so `SET`o`` is still a SET */
const writeText = (s) => s.replace(/`[^`]*`/g, (m) => '\u0001'.repeat(m.length));
const NAME = '[\\p{L}_][\\p{L}\\p{N}_]*';
const ACCESS = new RegExp(`(?<![\\p{L}\\p{N}_.\`$])(${NAME})\\.(\`[^\`]+\`|${NAME})`, 'gu');
const ALIAS = new RegExp(`(${NAME})\\.(${NAME})\\s+AS\\s+(${NAME})`, 'giu');
const BOUND = new RegExp(`\\bAS\\s+(${NAME})`, 'giu');
const CLAUSE_END = /(?:LIMIT|SKIP|RETURN|WITH|UNION|MATCH|OPTIONAL|WHERE|UNWIND|CALL|SEARCH)\b/iy;

/** @param {string} v */
const unquote = (v) => v.replace(/^`|`$/g, '');

/**
 * One pass over a query: the findings of every static rule, and what the query uses.
 * @param {string} query @param {Record<string, any>} doc
 */
export function analyse(query, doc) {
  const ix = index(doc);
  const { text: s, lits } = mask(query);
  /** @type {Finding[]} */
  const findings = [];
  /** @param {number} start */
  const lineCol = (start) => {
    const before = query.slice(0, start);
    const line = before.split('\n').length;
    return { line, column: start - (before.lastIndexOf('\n') + 1) + 1 };
  };
  /** @param {string} rule @param {string} message @param {number} start @param {number} end @param {string | null} [element] @param {string[]} [related] */
  const add = (rule, message, start, end, element = null, related = []) => {
    findings.push({ rule, message, at: { start, end, ...lineCol(start), text: query.slice(start, end) }, element, related });
  };

  const chains = readChains(s);
  /** @type {Set<string>} */
  const rebound = new Set();
  for (const m of s.matchAll(BOUND)) rebound.add(m[1]);

  // what each variable is: the labels of every node pattern that names it, the types of every relationship
  /** @type {Map<string, Set<string>>} */
  const nodeVars = new Map();
  /** @type {Map<string, Set<string>>} */
  const relVars = new Map();
  /** @type {Map<string, NodeP[]>} */
  const nodesOf = new Map();
  /** @type {Set<string>} */
  const unsureVars = new Set();
  for (const c of chains) {
    for (const n of c.nodes) {
      if (!n.variable) continue;
      if (!nodeVars.has(n.variable)) nodeVars.set(n.variable, new Set());
      if (!nodesOf.has(n.variable)) nodesOf.set(n.variable, []);
      /** @type {NodeP[]} */ (nodesOf.get(n.variable)).push(n);
      for (const l of n.labels) /** @type {Set<string>} */ (nodeVars.get(n.variable)).add(l.name);
      if (n.unsure) unsureVars.add(n.variable);
    }
    for (const r of c.rels) {
      if (!r.variable) continue;
      if (!relVars.has(r.variable)) relVars.set(r.variable, new Set());
      for (const t of r.types) /** @type {Set<string>} */ (relVars.get(r.variable)).add(t.name);
      if (r.unsure) unsureVars.add(r.variable);
    }
  }
  for (const v of rebound) {
    nodeVars.delete(v);
    relVars.delete(v);
  }
  for (const v of unsureVars) {
    nodeVars.delete(v);
    relVars.delete(v);
  }

  /** The labels a node pattern stands for, or null when it has none to judge by. @param {NodeP} n */
  const labelsOf = (n) => {
    const set = new Set(n.labels.map((l) => l.name));
    if (n.variable) for (const l of nodeVars.get(n.variable) ?? []) set.add(l);
    return n.unsure ? new Set() : set;
  };

  const labelEntries = [...ix.labels].map(([label, info]) => ({ display: `:${label}`, ref: `node:${info.id}`, names: [label], aliases: (info.node.aliases ?? []).map(String) }));
  const typeEntries = [...ix.types].map(([type, info]) => ({ display: `:${type}`, ref: `relationship:${info.id}`, names: [type], aliases: (info.rel.aliases ?? []).map(String) }));

  // ---- write clauses
  const code = writeText(s);
  for (const m of code.matchAll(WRITE_CLAUSE)) {
    const at = m.index ?? 0;
    add('write-clause', `${m[1].toUpperCase().replace(/\s+/g, ' ')} writes: this page is read-only`, at, at + m[0].length);
  }
  for (const m of code.matchAll(CALL_PROCEDURE)) {
    const at = m.index ?? 0;
    if (READ_PROCEDURES.some((p) => p.toLowerCase() === m[1].toLowerCase())) continue;
    add('write-clause', `CALL ${m[1]} runs a procedure, which may write: this page is read-only`, at, at + m[0].length - 1);
  }

  // ---- labels and types
  /** @type {Set<string>} */
  const usedLabels = new Set();
  /** @type {Set<string>} */
  const usedTypes = new Set();
  /** @param {{name: string, start: number, end: number}} l */
  const checkLabel = (l) => {
    usedLabels.add(l.name);
    if (ix.labels.has(l.name)) return;
    const sug = suggest(l.name, labelEntries);
    add('unknown-label', `label :${l.name} is not in the ontology${sug ? `; did you mean ${sug.display}?` : ''}`, l.start, l.end, sug?.ref ?? null);
  };
  for (const c of chains) {
    for (const n of c.nodes) if (!n.unsure) for (const l of n.labels) checkLabel(l);
    for (const r of c.rels) {
      if (r.unsure) continue;
      for (const t of r.types) {
        usedTypes.add(t.name);
        if (ix.types.has(t.name)) continue;
        const sug = suggest(t.name, typeEntries);
        add('unknown-type', `relationship type :${t.name} is not in the ontology${sug ? `; did you mean ${sug.display}?` : ''}`, t.start, t.end, sug?.ref ?? null);
      }
    }
  }
  // a label tested in an expression: `x:Person` after WHERE, AND, WHEN, ...
  for (const [v] of nodeVars) {
    const re = new RegExp(`\\b(?:WHERE|AND|OR|NOT|XOR|WHEN|THEN|ELSE|CASE)\\s+(${v.replace(/[$]/g, '\\$')})((?:\\s*:\\s*${NAME})+)(?![\\p{L}\\p{N}_])`, 'giu');
    for (const m of s.matchAll(re)) {
      const base = (m.index ?? 0) + m[0].length - m[2].length;
      for (const lm of m[2].matchAll(new RegExp(`:\\s*(${NAME})`, 'gu'))) {
        const start = base + (lm.index ?? 0) + lm[0].indexOf(lm[1]);
        checkLabel({ name: lm[1], start, end: start + lm[1].length });
      }
    }
  }

  // ---- ends and direction
  /** @type {Map<string, Set<string>>} */
  const directions = new Map();
  for (const c of chains) {
    c.rels.forEach((r, i) => {
      if (r.unsure) return;
      const left = c.nodes[i];
      const right = c.nodes[i + 1];
      const place = [left.start, right.end];
      for (const t of r.types) {
        const info = ix.types.get(t.name);
        if (!info) continue;
        if (!directions.has(t.name)) directions.set(t.name, new Set());
        /** @type {Set<string>} */ (directions.get(t.name)).add(r.direction === 'both' ? 'undirected' : 'directed');
        if (info.undirected && r.direction !== 'both') {
          add('directed-link', `:${t.name} is recorded from one side only: match it without direction, (a)-[:${t.name}]-(b)`, place[0], place[1], `relationship:${info.id}`);
        }
        const ls = labelsOf(left);
        const rs = labelsOf(right);
        /** @param {Set<string>} set @param {string} e */
        const fits = (set, e) => set.size === 0 || [...set].some((l) => mayBe(ix, l, e));
        const forward = info.ends.some((e) => fits(ls, e.from) && fits(rs, e.to));
        const backward = info.ends.some((e) => fits(rs, e.from) && fits(ls, e.to));
        const declared = info.ends.map((e) => `(:${e.from})-[:${t.name}]->(:${e.to})`).join(' or ');
        const show = (/** @type {Set<string>} */ set) => (set.size ? `:${[...set].join(':')}` : '');
        const written = `(${show(ls)})${r.direction === 'in' ? '<-' : '-'}[:${t.name}]${r.direction === 'in' ? '-' : r.direction === 'out' ? '->' : '-'}(${show(rs)})`;
        if (r.varLength) {
          // between the ends of a variable-length path only a relationship that joins a label to itself is judged
          const same = info.ends.every((e) => e.from === e.to);
          if (same && !(fits(ls, info.ends[0].from) && fits(rs, info.ends[0].to))) add('wrong-endpoints', `:${t.name} joins ${declared}; written ${written}`, place[0], place[1], `relationship:${info.id}`);
          continue;
        }
        if (r.direction === 'both') {
          if (!forward && !backward) add('wrong-endpoints', `:${t.name} joins ${declared}; written ${written}`, place[0], place[1], `relationship:${info.id}`);
        } else {
          // the edge runs from `a` to `b` as written
          const [a, b] = r.direction === 'out' ? [ls, rs] : [rs, ls];
          const ok = info.ends.some((e) => fits(a, e.from) && fits(b, e.to));
          if (ok) continue;
          const reversed = info.ends.some((e) => fits(b, e.from) && fits(a, e.to));
          if (reversed) add('wrong-direction', `:${t.name} runs ${declared}, not the other way; written ${written}`, place[0], place[1], `relationship:${info.id}`);
          else add('wrong-endpoints', `:${t.name} joins ${declared}; written ${written}`, place[0], place[1], `relationship:${info.id}`);
        }
      }
    });
  }

  // ---- properties
  /** The declarations a variable's properties come from, or null when the variable is not placed. @param {string} v */
  const declsOf = (v) => {
    if (nodeVars.has(v) && !relVars.has(v)) {
      const set = /** @type {Set<string>} */ (nodeVars.get(v));
      if (!set.size || [...set].some((l) => !ix.labels.has(l))) return null;
      return { holder: [...set].join(':'), allowed: propsOfLabels(ix, set), labels: set, types: null };
    }
    if (relVars.has(v) && !nodeVars.has(v)) {
      const set = /** @type {Set<string>} */ (relVars.get(v));
      if (!set.size || [...set].some((l) => !ix.types.has(l))) return null;
      /** @type {Map<string, Decl[]>} */
      const allowed = new Map();
      for (const t of set) {
        for (const d of /** @type {TypeInfo} */ (ix.types.get(t)).props.values()) {
          if (!allowed.has(d.name)) allowed.set(d.name, []);
          /** @type {Decl[]} */ (allowed.get(d.name)).push(d);
        }
      }
      return { holder: [...set].join('|'), allowed, labels: null, types: set };
    }
    return null;
  };
  /** @param {string} v @param {string} prop @param {number} start @param {number} end @param {string} shown */
  const checkProperty = (v, prop, start, end, shown) => {
    const where = declsOf(v);
    if (!where) return null;
    const hit = where.allowed.get(prop);
    if (hit) return hit;
    const elsewhere = ix.byName.get(prop);
    if (elsewhere?.length) {
      const holders = [...new Set(elsewhere.map((d) => d.holder))];
      add('property-not-on-label', `${shown}: ${where.holder} has no property ${prop}; it is declared on ${holders.slice(0, 3).join(', ')}${holders.length > 3 ? ', ...' : ''}`, start, end, elsewhere[0].ref);
      return null;
    }
    const entries = [...where.allowed.values()].map((ds) => ({ display: ds[0].name, ref: ds[0].ref, names: [ds[0].name, ds[0].propId], aliases: (ds[0].prop.aliases ?? []).map(String) }));
    const sug = suggest(prop, entries);
    add('unknown-property', `${shown}: ${where.holder} has no property ${prop}${sug ? `; did you mean ${sug.display}?` : ''}`, start, end, sug?.ref ?? null);
    return null;
  };

  /** @type {Array<{variable: string, prop: string, start: number, end: number, propStart: number, propEnd: number, decls: Decl[]}>} */
  const accesses = [];
  for (const m of s.matchAll(ACCESS)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (/^\s*\(/.test(s.slice(end, end + 4))) continue; // a function in a namespace
    const prop = unquote(m[2]);
    const propStart = start + m[1].length + 1;
    const decls = checkProperty(m[1], prop, propStart, end, `${m[1]}.${prop}`);
    accesses.push({ variable: m[1], prop, start, end, propStart, propEnd: end, decls: decls ?? [] });
  }
  /** @type {Array<{variable: string | null, prop: string, entry: Entry, decls: Decl[]}>} */
  const mapUses = [];
  for (const c of chains) {
    const parts = /** @type {Array<NodeP | RelP>} */ ([...c.nodes, ...c.rels]);
    for (const p of parts) {
      if (!p.entries.length || p.unsure) continue;
      const isNode = 'labels' in p;
      /** @type {Map<string, Decl[]>} */
      let allowed;
      let holder;
      if (isNode) {
        const set = labelsOf(/** @type {NodeP} */ (p));
        if (!set.size || [...set].some((l) => !ix.labels.has(l))) continue;
        allowed = propsOfLabels(ix, set);
        holder = [...set].join(':');
      } else {
        const ts = /** @type {RelP} */ (p).types.map((t) => t.name);
        if (!ts.length || ts.some((t) => !ix.types.has(t))) continue;
        allowed = new Map();
        for (const t of ts) for (const d of /** @type {TypeInfo} */ (ix.types.get(t)).props.values()) allowed.set(d.name, [...(allowed.get(d.name) ?? []), d]);
        holder = ts.join('|');
      }
      for (const e of p.entries) {
        const hit = allowed.get(e.key);
        if (hit) {
          mapUses.push({ variable: p.variable, prop: e.key, entry: e, decls: hit });
          continue;
        }
        const elsewhere = ix.byName.get(e.key);
        if (elsewhere?.length) {
          const holders = [...new Set(elsewhere.map((d) => d.holder))];
          add('property-not-on-label', `{${e.key}: ...}: ${holder} has no property ${e.key}; it is declared on ${holders.slice(0, 3).join(', ')}`, e.keyStart, e.keyEnd, elsewhere[0].ref);
        } else {
          const entries = [...allowed.values()].map((ds) => ({ display: ds[0].name, ref: ds[0].ref, names: [ds[0].name, ds[0].propId], aliases: (ds[0].prop.aliases ?? []).map(String) }));
          const sug = suggest(e.key, entries);
          add('unknown-property', `{${e.key}: ...}: ${holder} has no property ${e.key}${sug ? `; did you mean ${sug.display}?` : ''}`, e.keyStart, e.keyEnd, sug?.ref ?? null);
        }
      }
    }
  }

  // ---- vocabularies
  /** @type {Array<{element: string, value: string, valid: boolean}>} */
  const vocabulary = [];
  /** A literal's text, from the offset of its first character to its end. @param {number} a @param {number} b */
  const literalAt = (a, b) => {
    const lit = lits.get(a);
    if (lit && lit.end === b) return lit.value;
    const t = s.slice(a, b);
    return /^-?\d+(\.\d+)?$/.test(t) ? t : null;
  };
  /** @param {Decl[]} decls @param {string} value @param {number} a @param {number} b @param {string} shown */
  const checkValue = (decls, value, a, b, shown) => {
    const withVocab = decls.filter((d) => ix.vocab.has(d.ref));
    if (!withVocab.length || withVocab.length !== decls.length) return;
    const d = withVocab[0];
    const values = /** @type {string[]} */ (ix.vocab.get(d.ref));
    if (withVocab.some((x) => /** @type {string[]} */ (ix.vocab.get(x.ref)).includes(value))) {
      vocabulary.push({ element: d.ref, value, valid: true });
      return;
    }
    vocabulary.push({ element: d.ref, value, valid: false });
    const nv = norm(value);
    const exact = values.find((x) => norm(x) === nv);
    const near = values.map((x) => ({ x, d: distance(nv, norm(x)) })).filter((o) => o.d <= Math.max(1, Math.floor(nv.length / 4))).sort((p, q) => p.d - q.d)[0]?.x;
    const inside = values.filter((x) => nv.length >= 3 && norm(x).includes(nv)).sort((p, q) => p.length - q.length)[0];
    const sug = exact ?? near ?? inside;
    add('vocabulary-value', `${shown}: '${value}' is not one of the values of ${d.holder}.${d.name}${sug ? `; nearest is '${sug}'` : ` (${values.slice(0, 4).join(', ')}${values.length > 4 ? ', ...' : ''})`}`, a, b, d.ref);
  };
  for (const u of accesses) {
    if (!u.decls.length) continue;
    const after = s.slice(u.end);
    let m = /^\s*(=|<>|!=)\s*/.exec(after);
    if (m) {
      const a = u.end + m[0].length;
      const lit = lits.get(a) ?? null;
      const b = lit ? lit.end : (/^-?\d+(\.\d+)?/.exec(s.slice(a))?.[0].length ?? 0) + a;
      const v = b > a ? literalAt(a, b) : null;
      if (v !== null) checkValue(u.decls, v, a, b, `${u.variable}.${u.prop}`);
      continue;
    }
    m = /^\s+IN\s*\[/i.exec(after);
    if (m) {
      const open = u.end + m[0].length - 1;
      const close = closing(s, open);
      if (close < 0) continue;
      let from = open + 1;
      let depth = 0;
      for (let j = open + 1; j <= close; j++) {
        const c = s[j];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        if ((c === ',' && depth === 0) || j === close) {
          const a = skip(s, from);
          let b = j;
          while (b > a && /\s/.test(s[b - 1])) b--;
          const v = b > a ? literalAt(a, b) : null;
          if (v !== null) checkValue(u.decls, v, a, b, `${u.variable}.${u.prop}`);
          from = j + 1;
        }
      }
      continue;
    }
    // 'lit' = x.p
    const before = s.slice(0, u.start);
    const r = /(=|<>|!=)\s*$/.exec(before);
    if (r) {
      const litEnd = before.slice(0, r.index).trimEnd().length;
      for (const [a, lit] of lits) {
        if (lit.end === litEnd) {
          checkValue(u.decls, lit.value, a, lit.end, `${u.variable}.${u.prop}`);
          break;
        }
      }
    }
  }
  for (const u of mapUses) {
    const v = literalAt(u.entry.valStart, u.entry.valEnd);
    if (v !== null) checkValue(u.decls, v, u.entry.valStart, u.entry.valEnd, `{${u.prop}: ...}`);
  }

  // ---- money
  /** `${var}.${prop}` -> what the amount is paired with, for the variables placed on a label that declares an amount */
  /** @param {string} v @param {string} prop */
  const amountOf = (v, prop) => {
    const where = declsOf(v);
    if (!where) return null;
    for (const d of where.allowed.get(prop) ?? []) {
      const a = ix.amounts.get(`${d.holderId}.${d.name}`);
      if (a) return a;
    }
    return null;
  };
  /** Is the currency of variable `v` filtered anywhere in the query? @param {string} v @param {string} currencyName */
  const filtered = (v, currencyName) => {
    for (const a of accesses) {
      if (a.variable !== v || a.prop !== currencyName) continue;
      if (/^\s*(=|<>|!=|<=|>=|<|>|=~|IN\b|STARTS\b|ENDS\b|CONTAINS\b)/i.test(s.slice(a.end, a.end + 12))) return true;
      if (/(=|<>|!=)\s*$/.test(s.slice(Math.max(0, a.start - 6), a.start))) return true;
    }
    for (const n of nodesOf.get(v) ?? []) if (n.entries.some((e) => e.key === currencyName)) return true;
    return false;
  };
  /** @type {Array<{variable: string, amount: Amount, start: number, end: number, how: 'comparison' | 'ordering'}>} */
  const uses = [];
  /** @type {Map<string, {variable: string, prop: string}>} */
  const aliasOf = new Map();
  for (const m of s.matchAll(ALIAS)) aliasOf.set(m[3], { variable: m[1], prop: m[2] });
  for (const a of accesses) {
    const amount = amountOf(a.variable, a.prop);
    if (!amount) continue;
    const before = s.slice(Math.max(0, a.start - 4), a.start);
    const after = s.slice(a.end, a.end + 4);
    if (/(?<![<-])[<>]=?\s*$/.test(before) || /^\s*[<>]=?(?![-\[])/.test(after)) uses.push({ variable: a.variable, amount, start: a.start, end: a.end, how: 'comparison' });
  }
  for (const m of s.matchAll(/\bORDER\s+BY\b/giu)) {
    const from = (m.index ?? 0) + m[0].length;
    let depth = 0;
    let end = s.length;
    for (let j = from; j < s.length; j++) {
      const c = s[j];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        depth--;
        if (depth < 0) {
          end = j;
          break;
        }
      } else if (depth === 0 && (c === ';' || (/\s/.test(s[j - 1] ?? ' ') && (CLAUSE_END.lastIndex = j, CLAUSE_END.test(s))))) {
        end = j;
        break;
      }
    }
    let itemFrom = from;
    depth = 0;
    for (let j = from; j <= end; j++) {
      const c = s[j];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      if ((c === ',' && depth === 0) || j === end) {
        const a = skip(s, itemFrom);
        const item = s.slice(a, j).replace(/\s+(ASC|ASCENDING|DESC|DESCENDING)\s*$/i, '').trimEnd();
        const itemEnd = a + item.length;
        /** @type {Array<{variable: string, prop: string}>} */
        const refs = [];
        for (const am of item.matchAll(ACCESS)) refs.push({ variable: am[1], prop: unquote(am[2]) });
        if (new RegExp(`^${NAME}$`, 'u').test(item) && aliasOf.has(item)) refs.push(/** @type {{variable: string, prop: string}} */ (aliasOf.get(item)));
        for (const r of refs) {
          const amount = amountOf(r.variable, r.prop);
          if (amount) uses.push({ variable: r.variable, amount, start: a, end: itemEnd, how: 'ordering' });
        }
        itemFrom = j + 1;
      }
    }
  }
  /** @type {Map<string, {unfiltered: boolean, amount: Amount}>} */
  const money = new Map();
  /** @type {Set<string>} */
  const reported = new Set();
  uses.sort((p, q) => p.start - q.start);
  for (const u of uses) {
    const key = `${u.variable}.${u.amount.amountName}`;
    const ok = filtered(u.variable, u.amount.currencyName);
    money.set(key, { unfiltered: !ok, amount: u.amount });
    if (ok || reported.has(key)) continue;
    reported.add(key);
    add('currency-filter', `${u.variable}.${u.amount.amountName} is ${u.how === 'ordering' ? 'ordered' : 'compared'} with no filter on ${u.variable}.${u.amount.currencyName}: amounts in different currencies are not comparable`, u.start, u.end, u.amount.amount, [u.amount.currency]);
  }
  /** @type {Array<{amount: string, currency: string, filtered: boolean}>} */
  const currency = [...money.values()].map((m) => ({ amount: m.amount.amount, currency: m.amount.currency, filtered: !m.unfiltered }));
  // a currency filter on a variable whose amount is not compared is still a filter present
  for (const a of accesses) {
    for (const am of ix.amounts.values()) {
      if (a.prop === am.currencyName && declsOf(a.variable)?.allowed.get(am.currencyName)?.some((d) => d.ref === am.currency) && filtered(a.variable, am.currencyName) && !currency.some((c) => c.currency === am.currency)) {
        currency.push({ amount: am.amount, currency: am.currency, filtered: true });
      }
    }
  }

  findings.sort((p, q) => p.at.start - q.at.start || (p.rule < q.rule ? -1 : p.rule > q.rule ? 1 : 0) || (p.message < q.message ? -1 : 1));
  const unique = findings.filter((f, i) => i === 0 || f.rule !== findings[i - 1].rule || f.at.start !== findings[i - 1].at.start || f.message !== findings[i - 1].message);

  // what a rebound name read before it was rebound: `RETURN ceo.name AS ceo` reads Person.name. The rules
  // above leave a rebound name alone (D22); only `usage.reboundReads` reports these, for web/uses.js
  /** @type {Set<string>} */
  const reboundReads = new Set();
  /** @type {Map<string, number>} */
  const firstAs = new Map();
  // a name is rebound once the projection that names it ends: every item of one RETURN or WITH reads the names before it
  for (const m of s.matchAll(BOUND)) {
    if (firstAs.has(m[1])) continue;
    const after = (m.index ?? 0) + m[0].length;
    const next = /\b(?:WITH|RETURN|MATCH|OPTIONAL|UNWIND|CALL|ORDER|WHERE|SKIP|LIMIT|UNION)\b/i.exec(s.slice(after));
    firstAs.set(m[1], next ? after + next.index : s.length);
  }
  for (const v of rebound) {
    if (unsureVars.has(v)) continue;
    const cut = /** @type {number} */ (firstAs.get(v));
    /** @type {Set<string>} */ const ls = new Set();
    /** @type {Set<string>} */ const ts = new Set();
    for (const c of chains) {
      for (const n of c.nodes) if (n.variable === v && n.start < cut) for (const l of n.labels) ls.add(l.name);
      for (const r of c.rels) if (r.variable === v && r.start < cut) for (const t of r.types) ts.add(t.name);
    }
    /** @type {Map<string, Decl[]> | null} */ let allowed = null;
    if (ls.size && !ts.size && [...ls].every((l) => ix.labels.has(l))) allowed = propsOfLabels(ix, ls);
    else if (ts.size && !ls.size && [...ts].every((t) => ix.types.has(t))) {
      allowed = new Map();
      for (const t of ts) for (const d of /** @type {TypeInfo} */ (ix.types.get(t)).props.values()) allowed.set(d.name, [...(allowed.get(d.name) ?? []), d]);
    }
    if (!allowed) continue;
    for (const m of s.matchAll(ACCESS)) {
      const start = m.index ?? 0;
      if (m[1] !== v || start >= cut || /^\s*\(/.test(s.slice(start + m[0].length, start + m[0].length + 4))) continue;
      for (const d of allowed.get(unquote(m[2])) ?? []) reboundReads.add(d.ref);
    }
  }

  /** @type {Set<string>} */
  const props = new Set();
  for (const a of accesses) for (const d of a.decls) props.add(d.ref);
  for (const u of mapUses) for (const d of u.decls) props.add(d.ref);
  const refOfLabel = (/** @type {string} */ l) => (ix.labels.has(l) ? `node:${/** @type {LabelInfo} */ (ix.labels.get(l)).id}` : null);
  const refOfType = (/** @type {string} */ t) => (ix.types.has(t) ? `relationship:${/** @type {TypeInfo} */ (ix.types.get(t)).id}` : null);
  const sorted = (/** @type {Iterable<string>} */ it) => [...it].sort();
  return {
    findings: unique,
    usage: {
      // an undeclared name carries the entry it was probably meant for, when there is one
      labels: sorted(usedLabels).map((l) => ({ name: l, declared: ix.labels.has(l), element: refOfLabel(l) ?? suggest(l, labelEntries)?.ref ?? null })),
      types: sorted(usedTypes).map((t) => ({ name: t, declared: ix.types.has(t), element: refOfType(t) ?? suggest(t, typeEntries)?.ref ?? null })),
      properties: sorted(props),
      reboundReads: sorted([...reboundReads].filter((r) => !props.has(r))),
      directions: sorted(directions.keys()).map((t) => ({ type: t, element: refOfType(t), directed: /** @type {Set<string>} */ (directions.get(t)).has('directed'), undirected: /** @type {Set<string>} */ (directions.get(t)).has('undirected') })),
      currency,
      vocabulary,
    },
  };
}

/** @param {string} query @param {Record<string, any>} doc @returns {Finding[]} */
export function lint(query, doc) {
  return analyse(query, doc).findings;
}

/**
 * Relate's own EXPLAIN as one more finding: the statement cannot be planned (a syntax error). `exec`
 * runs a statement and returns the wire envelope (text or object), or throws.
 * @param {string} query @param {(statement: string) => any} exec
 * @returns {Promise<Finding | null>}
 */
export async function engineFinding(query, exec) {
  /** @type {unknown} */
  let error = null;
  try {
    const r = await exec(`EXPLAIN ${query}`);
    const env = typeof r === 'string' ? JSON.parse(r) : r;
    if (env && env.error) error = env.error;
  } catch (e) {
    error = /** @type {any} */ (e)?.message ?? e;
  }
  if (error === null) return null;
  const first = String(error).split('\n').map((x) => x.trim()).find(Boolean) ?? 'cannot be planned';
  return { rule: 'syntax', message: `Relate cannot plan it: ${first}`, at: { start: 0, end: query.length, line: 1, column: 1, text: query }, element: null, related: [] };
}

/**
 * @param {string} query @param {Record<string, any>} doc @param {{exec?: (statement: string) => any}} [opts]
 * @returns {Promise<Finding[]>}
 */
export async function lintAll(query, doc, { exec } = {}) {
  const found = lint(query, doc);
  if (!exec) return found;
  const e = await engineFinding(query, exec);
  return e ? [...found, e] : found;
}

/**
 * A reference as a reader writes it: `node:organization` is `:Organization`, `relationship:has-ceo`
 * `:HAS_CEO`, `property:organization.nb-employees` `Organization.nbEmployees`. Anything else comes back as is.
 * @param {string} ref @param {Record<string, any>} doc
 */
export function refName(ref, doc) {
  const ix = index(doc);
  const m = /^(node|relationship|property):(.+)$/.exec(ref);
  if (!m) return ref;
  if (m[1] === 'node') return [...ix.labels].find(([, i]) => i.id === m[2])?.[0] ? `:${[...ix.labels].find(([, i]) => i.id === m[2])?.[0]}` : ref;
  if (m[1] === 'relationship') return [...ix.types].find(([, i]) => i.id === m[2])?.[0] ? `:${[...ix.types].find(([, i]) => i.id === m[2])?.[0]}` : ref;
  for (const decls of ix.byName.values()) for (const d of decls) if (d.ref === ref) return `${d.holder}.${d.name}`;
  return ref;
}
