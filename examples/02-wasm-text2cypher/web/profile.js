// @ts-check
/**
 * profile.js (NOTES D37): the store beside the document. For one entry of the Ontology view, the
 * statements that measure what the store holds of it, and what their rows say, set against what the
 * document declares. Pure: the engine worker (web/engine.js `profile`) runs it on the data store,
 * every statement through the same guard as a generated query; harness/explore.mjs runs it in Node.
 *
 *   profileEntry(doc, ref, run)  ->  Promise<Profile>
 *     run(cypher, params)   a read on the data store, answering web/engine.js's QueryResult
 *                           ({outcome, rows, error, ...}): the engine's own `query`
 *   statementsOf(doc, ref)  the statements, without running them (what each figure is counted by)
 *   FAMILIES, TOP_VALUES, SHORT_TEXT, VALUE_LIST_MAX
 *
 * What is measured, by the kind of entry (a property or an index opens its holder's profile; a
 * vocabulary its property's; a rule and a worked example have none):
 *   a node type          its count; for each property how many nodes carry it, then by the property's
 *                        type (FAMILIES): the range of a number or a date, the most common values of a
 *                        short text, a boolean or a property with a vocabulary (each value marked when
 *                        `one_of` does not allow it, or the vocabulary does not explain it), the length
 *                        range of a long text, the sizes and most common items of a list
 *   a relationship type  its count; for each end, how many it has per node at that end (least, typical,
 *                        most, and how many nodes have none), set against the count the document declares
 *                        (D14: per node at that end); and its properties, as a node type's
 *
 * Every name put into a statement's text comes from the document and must be a plain identifier
 * (conformance.js NAME), back-ticked; every value (a vocabulary's list, a limit) is a parameter.
 *
 * Profile = {ref, kind: 'node'|'relationship'|'none', holder, label|type, total: Figure, properties:
 *   [PropertyFigures], ends: {from: EndFigures, to: EndFigures} | null, statements: [{key, what, cypher, params}]}
 * A figure that could not be measured carries `error` (the engine's words) instead of its numbers.
 */
import { NAME, bound, constraintsOf } from './conformance.js';
import { FIRST_CHARACTER, entryOf, nodeLabel, parseRef, vocabularyFor } from './ontology.js';

/** How many of a property's values are listed, most common first. */
export const TOP_VALUES = 8;
/** A text property whose longest value is at most this many characters is listed by its values; a longer one by its lengths. */
export const SHORT_TEXT = 80;
/** At most this many values of a property with a vocabulary are counted one by one. */
export const VALUE_LIST_MAX = 60;

/** The property types, by how the store is measured for them. */
export const FAMILIES = Object.freeze({
  INTEGER: 'number', FLOAT: 'number',
  DATE: 'date', 'ZONED DATETIME': 'date', 'LOCAL DATETIME': 'date', 'ZONED TIME': 'date', 'LOCAL TIME': 'date', DURATION: 'other',
  STRING: 'text', BOOLEAN: 'boolean', POINT: 'point', 'LIST<STRING>': 'list',
});

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

/** A name from the document, back-ticked; anything else is refused. @param {unknown} s @param {string} what */
function q(s, what) {
  if (typeof s !== 'string' || !NAME.test(s)) throw new Error(`profile: ${what} ${JSON.stringify(s)} is not a name a statement may carry`);
  return `\`${s}\``;
}

/** @param {any} p a property of the document */
const familyOf = (p) => {
  const t = String(p?.type ?? '');
  if (/^VECTOR</.test(t)) return 'vector';
  return /** @type {Record<string, string>} */ (FAMILIES)[t] ?? 'other';
};

/**
 * What an entry is measured on: the holder (node or relationship type) and its match.
 * @param {Record<string, any>} doc @param {string} ref
 */
function holderOf(doc, ref) {
  const r0 = parseRef(ref);
  const at = r0?.kind === 'vocabulary' ? entryOf(doc, `property:${r0.holder}.${r0.id}`) : entryOf(doc, ref);
  const r = at ? parseRef(at) : null;
  if (!r || (r.kind !== 'node' && r.kind !== 'relationship')) return null;
  const nodes = map(doc.nodes);
  if (r.kind === 'node') {
    const def = map(nodes[r.id]);
    const label = q(nodeLabel(def), 'a label');
    return { at, kind: 'node', id: r.id, def, name: nodeLabel(def), match: `MATCH (x:${label})`, v: 'x' };
  }
  const def = map(map(doc.relationships)[r.id]);
  const type = q(def.type, 'a relationship type');
  return { at, kind: 'relationship', id: r.id, def, name: String(def.type), match: `MATCH ()-[x:${type}]->()`, v: 'x' };
}

/**
 * The statements an entry's profile runs, each with what it counts: {key, what, cypher, params,
 * when?}. A statement with `when` runs only when that test of an earlier statement's first row holds
 * (a text's values are listed only when its values are short).
 * @param {Record<string, any>} doc @param {string} ref
 */
export function statementsOf(doc, ref) {
  const h = holderOf(doc, ref);
  if (!h) return { holder: null, statements: [] };
  /** @type {Array<{key: string, what: string, cypher: string, params: Record<string, any>, when?: {key: string, test: (row: any) => boolean}}>} */
  const out = [];
  const noun = h.kind === 'node' ? `:${h.name} nodes` : `:${h.name} relationships`;
  out.push({ key: 'total', what: `how many ${noun} the store holds`, cypher: `${h.match}\nRETURN count(x) AS total`, params: {} });
  for (const [pid, p] of Object.entries(map(h.def.properties))) {
    const name = q(String(p?.name ?? pid), 'a property name');
    const fam = familyOf(p);
    const has = `${h.match}\nWHERE x.${name} IS NOT NULL`;
    const pref = `property:${h.id}.${pid}`;
    const vocabRef = vocabularyFor(doc, pref);
    const oneOf = Array.isArray(p?.one_of) ? p.one_of.map(String) : null;
    const listed = oneOf ?? (vocabRef ? Object.keys(map(listOfVocab(doc, vocabRef)?.values)) : null);
    // a vocabulary that explains the first character (a CPC code's section) is counted by it, not by the whole value
    const shown = !oneOf && vocabRef && listOfVocab(doc, vocabRef)?.by === FIRST_CHARACTER ? `left(toString(x.${name}), 1)` : `toString(x.${name})`;
    const k = (/** @type {string} */ s) => `${pid}:${s}`;
    if (fam === 'number' || fam === 'date') {
      out.push({ key: k('stats'), what: `how many ${noun} carry ${p.name ?? pid}, and its range`, cypher: `${has}\nRETURN count(x) AS carried, count(DISTINCT x.${name}) AS distinct, min(x.${name}) AS least, max(x.${name}) AS most`, params: {} });
    } else if (fam === 'text') {
      out.push({ key: k('stats'), what: `how many ${noun} carry ${p.name ?? pid}, and how long its values are`, cypher: `${has}\nRETURN count(x) AS carried, count(DISTINCT x.${name}) AS distinct, min(size(x.${name})) AS shortest, max(size(x.${name})) AS longest`, params: {} });
    } else if (fam === 'list') {
      out.push({ key: k('stats'), what: `how many ${noun} carry ${p.name ?? pid}, and how many items each list holds`, cypher: `${has}\nRETURN count(x) AS carried, min(size(x.${name})) AS fewest, max(size(x.${name})) AS most`, params: {} });
      out.push({ key: k('values'), what: `the most common items of ${p.name ?? pid}`, cypher: `${has}\nUNWIND x.${name} AS item\nWITH item, count(*) AS n\nRETURN item AS value, n\nORDER BY n DESC, value\nLIMIT $top`, params: { top: TOP_VALUES } });
      out.push({ key: k('items'), what: `how many different items ${p.name ?? pid} holds`, cypher: `${has}\nUNWIND x.${name} AS item\nRETURN count(DISTINCT item) AS distinct`, params: {} });
    } else if (fam === 'boolean') {
      out.push({ key: k('stats'), what: `how many ${noun} carry ${p.name ?? pid}, and how many different values`, cypher: `${has}\nRETURN count(x) AS carried, count(DISTINCT x.${name}) AS distinct`, params: {} });
    } else {
      out.push({ key: k('stats'), what: `how many ${noun} carry ${p.name ?? pid}`, cypher: `${has}\nRETURN count(x) AS carried`, params: {} });
    }
    const valued = listed || fam === 'boolean';
    if (valued || fam === 'text') {
      const top = valued && listed ? VALUE_LIST_MAX : TOP_VALUES;
      const values = { key: k('values'), what: `the most common values of ${p.name ?? pid}, with how many ${noun} have each`, cypher: `${has}\nWITH ${shown} AS value, count(*) AS n\nRETURN value, n\nORDER BY n DESC, value\nLIMIT $top`, params: { top } };
      // a long text is described by its lengths, not its values
      out.push(valued ? values : { ...values, when: { key: k('stats'), test: (row) => Number(row?.longest) <= SHORT_TEXT && Number(row?.distinct) < Number(row?.carried) } });
    }
    if (listed) {
      out.push({ key: k('unlisted'), what: `the ${noun} whose ${p.name ?? pid} is not among the document's ${listed.length} values`, cypher: `${has} AND NOT ${shown} IN $listed\nRETURN count(x) AS nodes, count(DISTINCT ${shown}) AS distinct`, params: { listed } });
    }
  }
  if (h.kind === 'relationship') {
    const nodes = map(doc.nodes);
    const type = q(h.def.type, 'a relationship type');
    for (const side of /** @type {const} */ (['from', 'to'])) {
      const end = map(h.def[side]);
      const label = q(nodeLabel(map(nodes[end.node])), 'a label');
      const pattern = side === 'from' ? `(n)-[r:${type}]->()` : `()-[r:${type}]->(n)`;
      out.push({ key: `end:${side}`, what: `how many :${h.name} each :${nodeLabel(map(nodes[end.node]))} has ${side === 'from' ? 'going out' : 'coming in'}: how many nodes have each number`,
        cypher: `MATCH (n:${label})\nOPTIONAL MATCH ${pattern}\nWITH n, count(r) AS k\nRETURN k, count(n) AS nodes\nORDER BY k`, params: {} });
    }
  }
  return { holder: h, statements: out };
}

/** @param {Record<string, any>} doc @param {string} vref */
function listOfVocab(doc, vref) {
  const list = map(map(map(doc.extensions).custom)['relate-examples']).vocabulary;
  return (Array.isArray(list) ? list : []).find((v) => `vocabulary:${String(v?.element ?? '').slice('property:'.length)}` === vref) ?? null;
}

/** The middle value of a distribution [{k, nodes}], counting every node. @param {Array<{k: number, nodes: number}>} dist */
function median(dist) {
  const all = dist.reduce((s, d) => s + d.nodes, 0);
  if (!all) return null;
  let seen = 0;
  for (const d of dist) { seen += d.nodes; if (seen * 2 >= all) return d.k; }
  return dist[dist.length - 1].k;
}

const first = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];

/**
 * An entry's profile: every statement run through `run`, and what the rows say.
 * @param {Record<string, any>} doc @param {string} ref
 * @param {(cypher: string, params: Record<string, any>) => Promise<any>} run
 */
export async function profileEntry(doc, ref, run) {
  const { holder: h, statements } = statementsOf(doc, ref);
  if (!h) return { ref, kind: 'none', holder: null, total: null, properties: [], ends: null, statements: [] };
  /** @type {Record<string, {rows: any[] | null, error: string | null}>} */ const got = {};
  /** @type {Array<{key: string, what: string, cypher: string, params: Record<string, any>}>} */ const ran = [];
  for (const s of statements) {
    if (s.when) {
      const prior = got[s.when.key];
      if (!prior?.rows || !s.when.test(prior.rows[0])) continue;
    }
    ran.push({ key: s.key, what: s.what, cypher: s.cypher, params: s.params });
    try {
      const r = await run(s.cypher, s.params);
      got[s.key] = r.outcome === 'rows' || r.outcome === 'empty' ? { rows: r.rows, error: null } : { rows: null, error: r.error ?? r.outcome };
    } catch (e) {
      got[s.key] = { rows: null, error: first(e) };
    }
  }
  const row = (/** @type {string} */ key) => got[key]?.rows?.[0] ?? null;
  const err = (/** @type {string} */ key) => (got[key] ? got[key].error : null);
  const total = err('total') ? { error: err('total') } : { value: Number(row('total')?.total ?? 0), query: 'total' };
  const custom = map(map(map(doc.extensions).custom)['relate-examples']);
  const ranges = Array.isArray(custom.ranges) ? custom.ranges : [];
  const properties = Object.entries(map(h.def.properties)).map(([pid, p]) => {
    const pref = `property:${h.id}.${pid}`;
    const fam = familyOf(p);
    const k = (/** @type {string} */ s) => `${pid}:${s}`;
    const stats = row(k('stats'));
    /** @type {Record<string, any>} */
    const out = { ref: pref, name: String(p?.name ?? pid), type: String(p?.type ?? ''), family: fam, queries: ran.filter((s) => s.key.startsWith(`${pid}:`)).map((s) => s.key) };
    if (err(k('stats'))) return { ...out, error: err(k('stats')) };
    out.carried = Number(stats?.carried ?? 0);
    out.of = 'value' in total ? total.value : null;
    if ('distinct' in (stats ?? {})) out.distinct = Number(stats.distinct);
    if (fam === 'number' || fam === 'date') {
      out.range = out.carried ? { least: stats.least, most: stats.most } : null;
      const declared = ranges.find((x) => x?.element === pref);
      if (declared && out.range) {
        const below = declared.min !== undefined && declared.min !== null && compare(out.range.least, declared.min) < 0;
        const above = declared.max !== undefined && declared.max !== null && compare(out.range.most, declared.max) > 0;
        out.declared = { min: declared.min ?? null, max: declared.max ?? null, unit: declared.unit ?? null, within: !below && !above };
      }
    }
    if (fam === 'text' && stats) out.length = out.carried ? { shortest: Number(stats.shortest), longest: Number(stats.longest) } : null;
    if (fam === 'list' && stats) {
      out.sizes = out.carried ? { fewest: Number(stats.fewest), most: Number(stats.most) } : null;
      if (row(k('items'))) out.distinct = Number(row(k('items')).distinct);
      const declared = ranges.find((x) => x?.element === pref);
      if (declared && out.sizes) out.declared = { min: declared.min ?? null, max: declared.max ?? null, unit: declared.unit ?? null, within: (declared.min == null || out.sizes.fewest >= declared.min) && (declared.max == null || out.sizes.most <= declared.max) };
    }
    const oneOf = Array.isArray(p?.one_of) ? p.one_of.map(String) : null;
    const vref = vocabularyFor(doc, pref);
    const vocab = vref ? Object.keys(map(listOfVocab(doc, vref)?.values)) : null;
    const listed = oneOf ?? vocab;
    const valueRows = got[k('values')]?.rows;
    if (valueRows) {
      out.values = valueRows.map((x) => ({ value: x.value === null || x.value === undefined ? null : String(x.value), n: Number(x.n),
        ...(listed ? { listed: listed.includes(String(x.value)) } : {}) }));
      out.valuesShown = out.values.length;
    } else if (err(k('values'))) out.valuesError = err(k('values'));
    if (listed) {
      out.rule = oneOf ? 'one_of' : 'vocabulary';
      if (!oneOf && vref && listOfVocab(doc, vref)?.by === FIRST_CHARACTER) out.by = FIRST_CHARACTER;
      out.listedCount = listed.length;
      const u = row(k('unlisted'));
      out.unlisted = err(k('unlisted')) ? { error: err(k('unlisted')) } : { nodes: Number(u?.nodes ?? 0), distinct: Number(u?.distinct ?? 0) };
    }
    return out;
  });
  /** @type {any} */ let ends = null;
  if (h.kind === 'relationship') {
    ends = {};
    for (const side of /** @type {const} */ (['from', 'to'])) {
      const key = `end:${side}`;
      const end = map(h.def[side]);
      /** @type {{words: string, min: number, max: number | null} | null} */ let declared = null;
      try {
        const b = bound(end);
        if (b) declared = { words: b.words, min: Number(b.params.count ?? b.params.min ?? 0), max: b.params.count !== undefined ? Number(b.params.count) : b.params.max !== undefined ? Number(b.params.max) : null };
      } catch { declared = null; }
      const label = nodeLabel(map(map(doc.nodes)[end.node]));
      if (err(key)) { ends[side] = { label, ref: `node:${end.node}`, declared, error: err(key), query: key }; continue; }
      const dist = (got[key]?.rows ?? []).map((x) => ({ k: Number(x.k), nodes: Number(x.nodes) })).sort((a, b) => a.k - b.k);
      const nodes = dist.reduce((s, d) => s + d.nodes, 0);
      const least = dist.length ? dist[0].k : null;
      const most = dist.length ? dist[dist.length - 1].k : null;
      const holds = declared ? least !== null && least >= declared.min && (declared.max === null || /** @type {number} */ (most) <= declared.max) : null;
      ends[side] = { label, ref: `node:${end.node}`, declared, nodes, least, typical: median(dist), most, none: dist.find((d) => d.k === 0)?.nodes ?? 0, holds, distribution: dist, query: key };
    }
  }
  return {
    ref, kind: h.kind, holder: h.at, [h.kind === 'node' ? 'label' : 'type']: h.name, total,
    required: constraintsOf(h.def).filter((c) => c.type === 'KEY' || c.type === 'EXISTS').flatMap((c) => c.properties).map((pid) => `property:${h.id}.${pid}`),
    properties, ends, statements: ran,
  };
}

/** Order two figures of a range: numbers as numbers, dates (ISO text) as text. @param {any} a @param {any} b */
function compare(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}
