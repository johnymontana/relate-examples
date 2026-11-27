// @ts-check
/**
 * compare.js: the A/B takeaways, in words, for one question answered twice: once through the
 * ontology-grounded briefing and once through the bare one. A byte for byte port of the source
 * app's main._compare (data/reference/compare.json pins it).
 *
 *   compare(withO, withoutO)   string[]: why the two differ, or that they did not this time
 *   compareRuns({schema, grounded}, doc)   Difference[]: what the ontology changed, most telling first
 *
 * A report is {cypher, issues, rows, ...}: what the engine worker returns for each variant.
 * Shared by the page and the Node harness. The old exports import nothing; compareRuns reads the document
 * through lint.js.
 */

/**
 * @param {{cypher: string, issues: string[], rows: unknown[]}} withO
 * @param {{cypher: string, issues: string[], rows: unknown[]}} withoutO
 * @returns {string[]}
 */
export function compare(withO, withoutO) {
  const notes = [];
  const wc = withO.cypher;
  const bc = withoutO.cypher;
  if (withoutO.issues.length) notes.push('bare query blocked by ontology validation: ' + withoutO.issues.join('; '));
  if (wc.includes('assertion') && !bc.includes('assertion')) {
    notes.push('bare query omits the assertion filter — rumors, denials and '
      + 'speculation come back indistinguishable from facts');
  }
  if (wc.includes('supported') && !bc.includes('supported')) notes.push('bare query omits the support-probability threshold');
  if (wc.includes('aliases') && !bc.includes('aliases')) {
    notes.push('bare query matches only the canonical name — alias mentions '
      + '(tickers, short forms) silently miss');
  }
  if (!withoutO.issues.length) {
    const dw = withO.rows.length;
    const db = withoutO.rows.length;
    if (dw !== db) notes.push(`row counts differ: ontology ${dw} vs bare ${db}`);
  }
  if (!notes.length) {
    notes.push('same shape this time — the ontology earns its keep on the '
      + 'questions where meaning, not structure, is the answer');
  }
  return notes;
}

// ---- the comparison of two generated queries, each with its findings and its result ---------------------

import { analyse, refName } from './lint.js';
import { score } from './score.js';

/**
 * @typedef {{cypher: string, findings: Array<{rule: string, message: string, element: string | null}>,
 *   result: {error?: string | null, ran?: boolean, columns?: string[], rows: any[]} | null}} Side
 * @typedef {{kind: 'outcome' | 'rows' | 'columns' | 'direction' | 'currency' | 'vocabulary' | 'names', message: string, element: string | null, elements: string[]}} Difference
 */

/** The order the differences are shown in, most telling first. */
export const DIFFERENCE_KINDS = Object.freeze(['outcome', 'rows', 'columns', 'direction', 'currency', 'vocabulary', 'names']);

/** @param {Side} side */
const ran = (side) => !!side.result && side.result.ran !== false && !side.result.error;

/** A row as one text, its values in the order the engine returned them. @param {any} row */
const signature = (row) => JSON.stringify(Array.isArray(row) ? row : Object.values(row ?? {}));
/** @param {any} row */
const brief = (row) => {
  const t = (Array.isArray(row) ? row : Object.values(row ?? {})).map((v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v))).join(' | ');
  return t.length > 60 ? `${t.slice(0, 57)}...` : t;
};
/** @param {string[]} items */
const list = (items) => items.join(', ');
/** @param {string[]} a @param {string[]} b */
const minus = (a, b) => a.filter((x) => !b.includes(x));
/** @param {Array<string | null>} refs @returns {string[]} */
const refsOf = (refs) => [...new Set(refs.filter((r) => typeof r === 'string'))].sort();

/**
 * What a visitor should see when one question was answered twice: once by a model that saw only the
 * schema, once by one grounded in the ontology. Each difference carries the reference of the ontology
 * entry behind it (`element`, and every reference involved in `elements`), so the page can open it.
 * Most telling first: one ran and the other failed; the rows; a relationship matched with and without
 * direction; a currency filter; a vocabulary value; the labels, types and properties used.
 * @param {{schema: Side, grounded: Side}} sides  the two answers; `findings` are lint.js's
 * @param {Record<string, any>} doc  the ontology document
 * @returns {Difference[]}
 */
export function compareRuns({ schema, grounded }, doc) {
  /** @type {Difference[]} */
  const structural = [];
  /** @type {Difference[]} */
  const out = [];
  /** @param {Difference['kind']} kind @param {string} message @param {string[]} elements @param {string | null} [element] */
  const push = (kind, message, elements, element) => {
    const els = refsOf(elements);
    (kind === 'outcome' || kind === 'rows' || kind === 'columns' ? out : structural).push({ kind, message, element: element === undefined ? (els[0] ?? null) : element, elements: els });
  };
  const empty = { labels: [], types: [], properties: [], directions: [], currency: [], vocabulary: [] };
  // a query Relate cannot plan is not read for what it uses
  const unreadable = [schema, grounded].some((s) => s.findings.some((f) => f.rule === 'syntax'));
  const sa = unreadable ? empty : analyse(schema.cypher, doc).usage;
  const ga = unreadable ? empty : analyse(grounded.cypher, doc).usage;
  const names = { schema: 'the schema-only query', grounded: 'the grounded query' };

  // the structural differences first, so a rows difference can point at what explains it
  // direction
  for (const d of sa.directions) {
    const g = ga.directions.find((x) => x.type === d.type);
    if (!g) continue;
    const sU = d.undirected && !d.directed;
    const gU = g.undirected && !g.directed;
    if (sU === gU) continue;
    push('direction', `:${d.type} is matched ${gU ? 'without' : 'with'} direction by ${names.grounded} and ${sU ? 'without' : 'with'} direction by ${names.schema}`, [d.element ?? ''], d.element);
  }
  // currency
  /** @type {Map<string, {amount: string, s: boolean | null, g: boolean | null}>} */
  const cur = new Map();
  for (const c of sa.currency) cur.set(c.currency, { amount: c.amount, s: c.filtered, g: null });
  for (const c of ga.currency) cur.set(c.currency, { amount: c.amount, s: cur.get(c.currency)?.s ?? null, g: c.filtered });
  for (const [currency, c] of [...cur].sort(([x], [y]) => (x < y ? -1 : 1))) {
    if (!!c.s === !!c.g) continue;
    const who = c.g ? 'grounded' : 'schema';
    const other = c.g ? 'schema' : 'grounded';
    const otherState = (c.g ? c.s : c.g) === false ? 'compares the amount without it' : 'does not filter on it';
    push('currency', `${names[who]} filters on ${refName(currency, doc)}; ${names[other]} ${otherState}`, [c.amount, currency], c.amount);
  }
  // vocabulary
  /** @type {Map<string, {s: string[], g: string[]}>} */
  const voc = new Map();
  for (const v of sa.vocabulary) if (v.valid) voc.set(v.element, { s: [...(voc.get(v.element)?.s ?? []), v.value], g: voc.get(v.element)?.g ?? [] });
  for (const v of ga.vocabulary) if (v.valid) voc.set(v.element, { s: voc.get(v.element)?.s ?? [], g: [...(voc.get(v.element)?.g ?? []), v.value] });
  const currencyRefs = new Set(structural.flatMap((d) => d.elements));
  for (const [element, v] of [...voc].sort(([x], [y]) => (x < y ? -1 : 1))) {
    if (currencyRefs.has(element)) continue; // the currency difference says it
    const onlyG = minus([...new Set(v.g)], v.s).sort();
    const onlyS = minus([...new Set(v.s)], v.g).sort();
    if (!onlyG.length && !onlyS.length) continue;
    const parts = [];
    if (onlyG.length) parts.push(`${names.grounded} uses ${list(onlyG.map((x) => `'${x}'`))}`);
    if (onlyS.length) parts.push(`${names.schema} uses ${list(onlyS.map((x) => `'${x}'`))}`);
    push('vocabulary', `${refName(element, doc)}: ${parts.join('; ')}`, [element], element);
  }
  // names: what each side calls things (a currency property already reported above is left out)
  const reported = new Set(structural.flatMap((d) => d.elements));
  /** @param {string[]} s @param {string[]} g @param {string[]} refs */
  const nameDiff = (s, g, refs) => {
    const onlyS = minus(s, g);
    const onlyG = minus(g, s);
    return { onlyS, onlyG, refs };
  };
  /** @param {Array<{name: string, element: string | null}>} a @param {Array<{name: string, element: string | null}>} b */
  const sideOnly = (a, b) => a.filter((x) => !b.some((y) => y.name === x.name));
  // a property is not compared where a side uses a name the document does not declare: it cannot be placed
  const placed = ![...sa.labels, ...sa.types, ...ga.labels, ...ga.types].some((x) => !x.declared);
  const kinds = [
    ['labels', sa.labels.map((x) => `:${x.name}`), ga.labels.map((x) => `:${x.name}`), [...sideOnly(sa.labels, ga.labels), ...sideOnly(ga.labels, sa.labels)].map((x) => x.element ?? '')],
    ['relationship types', sa.types.map((x) => `:${x.name}`), ga.types.map((x) => `:${x.name}`), [...sideOnly(sa.types, ga.types), ...sideOnly(ga.types, sa.types)].map((x) => x.element ?? '')],
    ['properties', placed ? sa.properties.filter((r) => !reported.has(r)).map((r) => refName(r, doc)) : [], placed ? ga.properties.filter((r) => !reported.has(r)).map((r) => refName(r, doc)) : [],
      placed ? [...minus(sa.properties, ga.properties), ...minus(ga.properties, sa.properties)].filter((r) => !reported.has(r)) : []],
  ];
  /** @type {string[]} */
  const nameParts = [];
  /** @type {string[]} */
  const nameRefs = [];
  for (const [what, s, g, refs] of /** @type {Array<[string, string[], string[], string[]]>} */ (kinds)) {
    const { onlyS, onlyG } = nameDiff(s, g, refs);
    if (!onlyS.length && !onlyG.length) continue;
    const parts = [];
    if (onlyG.length) parts.push(`${names.grounded} uses ${list(onlyG)}`);
    if (onlyS.length) parts.push(`${names.schema} uses ${list(onlyS)}`);
    nameParts.push(`${what}: ${parts.join('; ')}`);
    nameRefs.push(...refs);
  }
  if (nameParts.length) push('names', nameParts.join('. '), nameRefs);

  // outcome and rows
  const rs = ran(schema);
  const rg = ran(grounded);
  const causes = structural.filter((d) => d.kind !== 'names').flatMap((d) => d.elements);
  const explains = refsOf(causes.length ? causes : structural.flatMap((d) => d.elements));
  if (rs !== rg) {
    const failed = rs ? grounded : schema;
    const why = failed.result?.error ? String(failed.result.error).split('\n')[0] : (failed.findings[0]?.message ?? 'it did not run');
    const el = failed.findings.find((f) => f.element)?.element ?? null;
    push('outcome', `${rs ? names.schema : names.grounded} ran; ${rs ? names.grounded : names.schema} did not: ${why}`, [el ?? '', ...explains], el);
  } else if (!rs) {
    push('outcome', 'neither query ran', explains, null);
  } else {
    const rowsS = /** @type {any[]} */ (schema.result?.rows ?? []);
    const rowsG = /** @type {any[]} */ (grounded.result?.rows ?? []);
    // the same answer as score.js reads it: columns matched by their values, in any order, one side
    // allowed extra columns; only a different answer is a rows difference
    const as = (/** @type {Side} */ side) => ({ columns: side.result?.columns, rows: /** @type {any[]} */ (side.result?.rows ?? []) });
    const open = { extra_columns: true };
    const grounderHasMore = score(as(schema), as(grounded), open).verdict === 'correct';
    const schemaHasMore = score(as(grounded), as(schema), open).verdict === 'correct';
    if (grounderHasMore || schemaHasMore) {
      const cs = as(schema).columns ?? Object.keys(rowsS[0] ?? {});
      const cg = as(grounded).columns ?? Object.keys(rowsG[0] ?? {});
      if (cs.length !== cg.length) {
        push('columns', `the same rows; ${cg.length > cs.length ? 'the grounded' : 'the schema-only'} query returns ${Math.abs(cg.length - cs.length)} more ${Math.abs(cg.length - cs.length) === 1 ? 'column' : 'columns'}`, [], null);
      }
    } else {
      /** @type {Map<string, number>} */
      const count = new Map();
      for (const r of rowsS) count.set(signature(r), (count.get(signature(r)) ?? 0) + 1);
      /** @type {any[]} */
      const extraG = [];
      for (const r of rowsG) {
        const k = signature(r);
        const c = count.get(k) ?? 0;
        if (c > 0) count.set(k, c - 1);
        else extraG.push(r);
      }
      const extraS = /** @type {any[]} */ ([]);
      /** @type {Map<string, number>} */
      const left = new Map();
      for (const r of rowsG) left.set(signature(r), (left.get(signature(r)) ?? 0) + 1);
      for (const r of rowsS) {
        const k = signature(r);
        const c = left.get(k) ?? 0;
        if (c > 0) left.set(k, c - 1);
        else extraS.push(r);
      }
      extraG.sort((x, y) => (signature(x) < signature(y) ? -1 : 1));
      extraS.sort((x, y) => (signature(x) < signature(y) ? -1 : 1));
      if (extraG.length || extraS.length) {
        const parts = [`the schema-only query returned ${rowsS.length} ${rowsS.length === 1 ? 'row' : 'rows'}, the grounded query ${rowsG.length}`];
        if (extraG.length) parts.push(`${extraG.length} only in the grounded result (first: ${brief(extraG[0])})`);
        if (extraS.length) parts.push(`${extraS.length} only in the schema-only result (first: ${brief(extraS[0])})`);
        push('rows', parts.join('; '), explains);
      }
    }
  }
  const all = [...out, ...structural];
  return all.sort((a, b) => DIFFERENCE_KINDS.indexOf(a.kind) - DIFFERENCE_KINDS.indexOf(b.kind));
}
