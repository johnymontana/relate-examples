// @ts-check
/**
 * uses.js (NOTES D38): which elements of the ontology a query uses, and which of them it uses against
 * the document's rules. Pure: it reads the query through web/lint.js analyse (the same reading the
 * linter and web/compare.js make), so the Ontology view's picture, the linter and the comparison never
 * disagree about what a query names. The Node harness (harness/explore.mjs) checks it against the gold
 * queries' own element lists in data/questions.json.
 *
 *   queryUses(cypher, doc)   {elements, misused, undeclared, refs}
 *     elements    [{ref, name, kind}]: the declared node types, relationship types and properties the
 *                 query names or reads, and the indexes it searches (SEARCH … IN (FULLTEXT|VECTOR INDEX name …))
 *     misused     [{ref, name, rule, message}]: an element the query uses against a rule of the document,
 *                 one per finding: a relationship written against its direction, between the wrong ends or
 *                 with a direction it must not have, a value outside a property's vocabulary, an amount
 *                 compared without its currency, a property read on a label that does not carry it, and a
 *                 name the document does not declare, attributed to the element it was probably meant for
 *     undeclared  [{name, rule, message, ref}]: the names the document does not have, with that element (or null)
 *     refs        the references of `elements`, sorted
 *   covers(doc, ref)        the properties an index reference covers (an index counts for them)
 *   MISUSE_RULES            the lint rules that mark a use against the document's rules
 *
 * A query Relate cannot plan is read anyway: the picture shows what it reached for.
 */
import { analyse, refName } from './lint.js';
import { displayName } from './ontology.js';

/** The linter's rules that say an element was used against the document (D22). */
export const MISUSE_RULES = Object.freeze(['wrong-direction', 'wrong-endpoints', 'directed-link', 'vocabulary-value', 'currency-filter',
  'property-not-on-label', 'unknown-label', 'unknown-type', 'unknown-property']);
const UNDECLARED = new Set(['unknown-label', 'unknown-type', 'unknown-property']);

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

/** The document's indexes by their database name: {ref, properties (refs)}. @param {Record<string, any>} doc */
function indexesByName(doc) {
  /** @type {Map<string, {ref: string, properties: string[]}>} */ const out = new Map();
  for (const [nid, n] of Object.entries(map(doc.nodes))) {
    const props = map(n.properties);
    for (const [xid, x] of Object.entries(map(map(n.extensions).indexes))) {
      const covered = (Array.isArray(x.properties) ? x.properties : []).map((p) => {
        const pid = props[p] ? p : Object.keys(props).find((k) => props[k]?.name === p) ?? p;
        return `property:${nid}.${pid}`;
      });
      out.set(String(x.name ?? xid), { ref: `index:${nid}.${xid}`, properties: covered });
    }
  }
  return out;
}

/** The properties an index reference covers. @param {Record<string, any>} doc @param {string} ref @returns {string[]} */
export function covers(doc, ref) {
  for (const x of indexesByName(doc).values()) if (x.ref === ref) return x.properties;
  return [];
}

/** A reference's kind, from its form. @param {string} ref */
const kindOf = (ref) => ref.slice(0, ref.indexOf(':'));

/**
 * @param {string} cypher @param {Record<string, any>} doc
 * @returns {{elements: Array<{ref: string, name: string, kind: string}>, misused: Array<{ref: string, name: string, rule: string, message: string}>,
 *   undeclared: Array<{name: string, rule: string, message: string, ref: string | null}>, refs: string[]}}
 */
export function queryUses(cypher, doc) {
  const text = String(cypher ?? '');
  const { findings, usage } = analyse(text, doc);
  /** @type {Set<string>} */ const used = new Set();
  for (const l of usage.labels) if (l.declared && l.element) used.add(l.element);
  for (const t of usage.types) if (t.declared && t.element) used.add(t.element);
  for (const p of usage.properties) used.add(p);
  for (const p of usage.reboundReads) used.add(p);
  // the indexes a SEARCH names, read with the string literals blanked
  const code = text.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''").replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, ' ');
  const byName = indexesByName(doc);
  for (const m of code.matchAll(/\b(?:FULLTEXT|VECTOR)\s+INDEX\s+`?([A-Za-z_][A-Za-z0-9_]*)`?/gi)) {
    const x = byName.get(m[1]);
    if (x) used.add(x.ref);
  }
  const refs = [...used].sort();
  /** @type {Array<{ref: string, name: string, rule: string, message: string}>} */ const misused = [];
  /** @type {Array<{name: string, rule: string, message: string, ref: string | null}>} */ const undeclared = [];
  for (const f of findings) {
    if (!MISUSE_RULES.includes(f.rule)) continue;
    if (UNDECLARED.has(f.rule)) undeclared.push({ name: f.at.text.replace(/^`|`$/g, ''), rule: f.rule, message: f.message, ref: f.element ?? null });
    if (f.element) misused.push({ ref: f.element, name: displayName(doc, f.element), rule: f.rule, message: f.message });
  }
  return { elements: refs.map((ref) => ({ ref, name: kindOf(ref) === 'index' ? displayName(doc, ref) : refName(ref, doc), kind: kindOf(ref) })), misused, undeclared, refs };
}
