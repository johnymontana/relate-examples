// @ts-check
/**
 * web/score.js: whether a query's result answers a question, judged against the question's gold
 * result by execution accuracy (data/questions.json; the rules are NOTES D18). Pure functions with no imports: the Node
 * harness (harness/questions.mjs) and the page run the same code.
 *
 *   score(gold, candidate, compare?)  {verdict: 'correct' | 'wrong', reason, columns?}
 *   readCompare(compare)              the question's compare object, checked, with its defaults
 *   sameValue(a, b)                   the value comparison below, on two plain values
 *   TOLERANCE                         {relative, absolute} for numbers
 *
 * gold and candidate are results as lib/relate_wasm.mjs exec gives them, {columns, rows}, rows being
 * objects keyed by column name; a candidate that failed is {error: '<message>'}. columns may be left
 * out, and then the first row's keys are the columns. compare is the question's `compare`:
 * {order: [gold column, ...], extra_columns: boolean, distinct: boolean}.
 *
 * The algorithm, strict but fair:
 *  1. A candidate that failed, or returned no rows where gold has rows, is wrong.
 *  2. Column names never matter, and neither does column order. Each gold column is matched to a
 *     candidate column that holds the same values: an injective assignment, found by backtracking
 *     over the candidate columns whose values agree with that gold column's as a whole (a multiset,
 *     or a set under `distinct`). A candidate with fewer columns than gold is wrong; with more, it is
 *     wrong unless `extra_columns` is true, and the extra columns are then ignored.
 *  3. Under the assignment, the candidate's rows, cut down to the matched columns, must equal gold's
 *     rows: as a multiset, so a repeated row counts; under `distinct`, as a set, so repeats (rows
 *     with identical values) are ignored on both sides.
 *  4. Row order matters only when `order` names gold columns: the question asked for an order. The
 *     candidate's rows (repeats removed first under `distinct`) must then come in gold's order of
 *     those columns' values. Rows that tie on them may come in any order among themselves, since a
 *     tie-break the question did not ask for is not part of the answer.
 *  5. Values. Numbers are equal within TOLERANCE (relative 1e-6, absolute 1e-9), and an INTEGER
 *     equals the same FLOAT (3 and 3.0). Strings, booleans and null compare exactly (dates, times and
 *     datetimes arrive as strings). A list equals a list with the same elements in any order, since
 *     collect() promises no order. A map compares key by key. A node, relationship or path never
 *     equals a plain value: gold returns values, and the question asked for them.
 *  6. Nesting. A row that holds a list stands for one row per item of the list, the row's other
 *     values repeated: "Sundar Pichai, [Alphabet, Google]" is the same answer as the two rows
 *     "Sundar Pichai, Alphabet" and "Sundar Pichai, Google". When the candidate fails rules 2 to 4
 *     as it is, each of its columns that holds a list in every row is unwound in turn (an empty list
 *     gives no row) and judged again. Not when an order is asked, since collect() promises none.
 * The reason is one line: what matched, or the first thing that did not.
 */

export const TOLERANCE = Object.freeze({ relative: 1e-6, absolute: 1e-9 });

const COMPARE_KEYS = ['order', 'extra_columns', 'distinct'];

/**
 * @typedef {{order: string[], extra_columns: boolean, distinct: boolean}} Compare
 * @typedef {{columns?: string[], rows?: Array<Record<string, any>>, error?: string}} Result
 * @typedef {{verdict: 'correct' | 'wrong', reason: string, columns?: Record<string, string>}} Verdict
 */

/**
 * The question's compare object with its defaults; throws on an unknown key or a wrong type.
 * @param {any} compare @returns {Compare}
 */
export function readCompare(compare) {
  const c = compare ?? {};
  if (typeof c !== 'object' || Array.isArray(c)) throw new TypeError('compare must be an object');
  for (const k of Object.keys(c)) if (!COMPARE_KEYS.includes(k)) throw new TypeError(`compare: unknown key ${k}`);
  const order = c.order ?? [];
  if (!Array.isArray(order) || order.some((x) => typeof x !== 'string')) throw new TypeError('compare.order must be a list of gold column names');
  for (const k of ['extra_columns', 'distinct']) if (c[k] !== undefined && typeof c[k] !== 'boolean') throw new TypeError(`compare.${k} must be a boolean`);
  return { order: [...order], extra_columns: c.extra_columns ?? false, distinct: c.distinct ?? false };
}

/** @param {any} v */
const isEntity = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (v.kind === 'node' || v.kind === 'relationship' || v.kind === 'path');
/** @param {any} v */
const hasEntity = (v) => isEntity(v) || (Array.isArray(v) && v.some(hasEntity)) ||
  (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.values(v).some(hasEntity));

/** @param {number} a @param {number} b */
const sameNumber = (a, b) => a === b || Math.abs(a - b) <= Math.max(TOLERANCE.absolute, TOLERANCE.relative * Math.max(Math.abs(a), Math.abs(b)));

/**
 * A sort key that puts equal values next to each other: numbers by value, everything else by its
 * canonical text. Used to pair lists element by element.
 * @param {any} v @returns {[number, number, string]}
 */
function sortKey(v) {
  if (v === null || v === undefined) return [0, 0, ''];
  if (typeof v === 'boolean') return [1, v ? 1 : 0, ''];
  if (typeof v === 'number') return [2, v, ''];
  if (typeof v === 'string') return [3, 0, v];
  if (Array.isArray(v)) return [4, v.length, canonical(v)];
  return [5, 0, canonical(v)];
}
/** @param {any} a @param {any} b */
function byKey(a, b) {
  const x = sortKey(a);
  const y = sortKey(b);
  if (x[0] !== y[0]) return x[0] - y[0];
  if (x[1] !== y[1]) return x[1] - y[1];
  return x[2] < y[2] ? -1 : x[2] > y[2] ? 1 : 0;
}
/** Text of a value with lists sorted and map keys sorted: equal text means equal value (without tolerance). */
function canonical(/** @type {any} */ v) {
  if (v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map(canonical).sort().join(',')}]`;
  if (v !== null && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/**
 * Two plain values, by rule 5 of the header.
 * @param {any} a @param {any} b @returns {boolean}
 */
export function sameValue(a, b) {
  if (a === undefined) a = null;
  if (b === undefined) b = null;
  if (isEntity(a) || isEntity(b)) return false;
  if (typeof a === 'number' && typeof b === 'number') return sameNumber(a, b);
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    // a list is a multiset: sorted, then paired (numbers sort by value, so near-equal ones pair)
    const x = [...a].sort(byKey);
    const y = [...b].sort(byKey);
    if (x.every((v, i) => sameValue(v, y[i]))) return true;
    return matchAll(a, b, sameValue); // sorting can split values that are equal only within tolerance
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameValue(a[k], b[k]));
}

/**
 * Whether every item of xs pairs with its own item of ys under eq (equal sizes): greedy pairing on
 * exact canonical text first, then the leftovers pairwise.
 * @template T @param {T[]} xs @param {T[]} ys @param {(a: T, b: T) => boolean} eq
 */
function matchAll(xs, ys, eq) {
  if (xs.length !== ys.length) return false;
  return unmatched(xs, ys, eq).length === 0;
}

/**
 * The items of xs that find no partner in ys (each y used once).
 * @template T @param {T[]} xs @param {T[]} ys @param {(a: T, b: T) => boolean} eq @returns {T[]}
 */
function unmatched(xs, ys, eq) {
  /** @type {Map<string, number[]>} */
  const free = new Map();
  ys.forEach((y, i) => {
    const k = canonical(y);
    if (!free.has(k)) free.set(k, []);
    /** @type {number[]} */ (free.get(k)).push(i);
  });
  const used = new Set();
  /** @type {T[]} */
  const left = [];
  for (const x of xs) {
    const exact = free.get(canonical(x));
    if (exact?.length) { used.add(/** @type {number} */ (exact.pop())); continue; }
    left.push(x);
  }
  /** @type {T[]} */
  const missing = [];
  for (const x of left) {
    let hit = -1;
    for (let i = 0; i < ys.length; i++) if (!used.has(i) && eq(x, ys[i])) { hit = i; break; }
    if (hit < 0) missing.push(x);
    else used.add(hit);
  }
  return missing;
}

/**
 * Repeats removed, first occurrence kept. A repeat is an identical value (canonical text): one query
 * computes the same value the same way each time, and a tolerance here would cost a pass over every
 * pair of a large result.
 * @template T @param {T[]} xs @returns {T[]}
 */
function dedupe(xs) {
  const seen = new Set();
  return xs.filter((x) => {
    const k = canonical(x);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** @param {any[]} a @param {any[]} b */
const sameTuple = (a, b) => a.length === b.length && a.every((v, i) => sameValue(v, b[i]));

/** A value as a short piece of text for a reason. @param {any} v */
function brief(v) {
  const s = isEntity(v) ? `a ${v.kind}` : JSON.stringify(v) ?? 'null';
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}
/** @param {number} n @param {string} what */
const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** @param {Result} r @returns {string[]} */
const columnsOf = (r) => r.columns ?? Object.keys(r.rows?.[0] ?? {});

/**
 * Judge a candidate result against the gold result. See the header for the rules.
 * @param {Result} gold @param {Result} candidate @param {any} [compareSpec] @returns {Verdict}
 */
export function score(gold, candidate, compareSpec) {
  const compare = readCompare(compareSpec);
  const first = judge(gold, candidate, compare);
  if (first.verdict === 'correct' || compare.order.length || candidate.error !== undefined || !candidate.rows?.length) return first;
  // rule 6: a column of lists read as one row per item
  const ccols = columnsOf(candidate);
  for (const c of ccols) {
    if (!candidate.rows.every((row) => Array.isArray(row[c]))) continue;
    const rows = candidate.rows.flatMap((row) => row[c].map((/** @type {any} */ item) => ({ ...row, [c]: item })));
    const v = judge(gold, { columns: ccols, rows }, compare);
    if (v.verdict === 'correct') return { ...v, reason: `${v.reason}; the list in ${c} read as one row per item` };
  }
  return first;
}

/**
 * Rules 1 to 5 of the header, on the candidate as it is.
 * @param {Result} gold @param {Result} candidate @param {Compare} compare @returns {Verdict}
 */
function judge(gold, candidate, compare) {
  if (gold.error !== undefined || !Array.isArray(gold.rows)) throw new TypeError('score: the gold result has no rows');
  const gcols = columnsOf(gold);
  for (const c of compare.order) if (!gcols.includes(c)) throw new TypeError(`score: compare.order names ${c}, which is not a gold column (${gcols.join(', ')})`);
  const wrong = (/** @type {string} */ reason) => /** @type {Verdict} */ ({ verdict: 'wrong', reason });

  // 1. failure and emptiness
  if (candidate.error !== undefined) return wrong(`the query failed: ${String(candidate.error).split('\n')[0]}`);
  const crows = candidate.rows ?? [];
  if (!gold.rows.length) return crows.length ? wrong(`${count(crows.length, 'row')} where the answer has none`) : { verdict: 'correct', reason: 'no rows, as in the answer' };
  if (!crows.length) return wrong(`no rows; the answer has ${count(gold.rows.length, 'row')}`);

  // 2. columns
  const ccols = columnsOf(candidate);
  if (ccols.length < gcols.length) return wrong(`${count(ccols.length, 'column')} where the answer needs ${gcols.length} (${gcols.join(', ')})`);
  if (ccols.length > gcols.length && !compare.extra_columns) return wrong(`${count(ccols.length, 'column')} where the answer has ${gcols.length} (${gcols.join(', ')}); extra columns are not accepted for this question`);
  const G = gold.rows.map((r) => gcols.map((c) => r[c]));
  const C = crows.map((r) => ccols.map((c) => r[c]));
  const entityColumns = ccols.filter((_, j) => C.some((row) => hasEntity(row[j])));

  /** the values of column j of rows, as compared under `distinct` */
  const column = (/** @type {any[][]} */ rows, /** @type {number} */ j) => (compare.distinct ? dedupe(rows.map((r) => r[j])) : rows.map((r) => r[j]));
  const gColumn = gcols.map((_, i) => column(G, i));
  const cColumn = ccols.map((_, j) => column(C, j));
  /** compatible[i]: the candidate columns whose values agree with gold column i as a whole */
  const compatible = gcols.map((_, i) => ccols.map((_, j) => j).filter((j) =>
    (compare.distinct || cColumn[j].length === gColumn[i].length) &&
    unmatched(gColumn[i], cColumn[j], sameValue).length === 0 &&
    unmatched(cColumn[j], gColumn[i], sameValue).length === 0));

  const project = (/** @type {number[]} */ map) => C.map((row) => map.map((j) => row[j]));
  /** @param {number[]} map @returns {'rows' | 'order' | null} what does not hold under the assignment */
  const check = (map) => {
    let cand = project(map);
    let want = G;
    if (compare.distinct) { cand = dedupe(cand); want = dedupe(G); }
    if (!matchAll(cand, want, sameTuple)) return 'rows';
    if (compare.order.length) {
      const keys = compare.order.map((c) => gcols.indexOf(c));
      // runs of gold rows that tie on the ordered columns; the candidate must give the same runs in turn
      let at = 0;
      while (at < want.length) {
        let end = at + 1;
        while (end < want.length && keys.every((k) => sameValue(want[end][k], want[at][k]))) end++;
        if (!matchAll(cand.slice(at, end), want.slice(at, end), sameTuple)) return 'order';
        at = end;
      }
    }
    return null;
  };

  /** @type {number[] | null} */
  let found = null;
  let orderOnly = false;
  const used = new Set();
  /** @type {number[]} */
  const map = [];
  const search = (/** @type {number} */ i) => {
    if (found) return;
    if (i === gcols.length) {
      const bad = check(map);
      if (!bad) found = [...map];
      else if (bad === 'order') orderOnly = true;
      return;
    }
    for (const j of compatible[i]) {
      if (used.has(j)) continue;
      used.add(j);
      map.push(j);
      search(i + 1);
      map.pop();
      used.delete(j);
      if (found) return;
    }
  };
  search(0);

  if (found) {
    const m = /** @type {number[]} */ (found);
    const notes = [];
    if (ccols.length > gcols.length) notes.push(`${count(ccols.length - gcols.length, 'extra column')} ignored`);
    if (compare.order.length) notes.push(`in the asked order (${compare.order.join(', ')})`);
    if (compare.distinct && dedupe(project(m)).length !== crows.length) notes.push('repeated rows ignored');
    const n = compare.distinct ? dedupe(G).length : G.length;
    return {
      verdict: 'correct',
      reason: `the same ${count(n, 'row')}${notes.length ? `; ${notes.join('; ')}` : ''}`,
      columns: Object.fromEntries(gcols.map((g, i) => [g, ccols[m[i]]])),
    };
  }

  // why not: the most telling difference first
  if (orderOnly) return wrong(`the right rows in another order; the question asks for them ordered by ${compare.order.join(', ')}`);
  if (entityColumns.length && !G.some((row) => row.some(hasEntity))) return wrong(`column ${entityColumns.join(', ')} holds whole nodes or relationships; the question asks for values`);
  if (gcols.length === 1 && G.length === 1 && C.length === 1 && ccols.length === 1) return wrong(`${brief(C[0][0])} where the answer is ${brief(G[0][0])}`);
  const lost = gcols.findIndex((_, i) => compatible[i].length === 0);
  // the best partial assignment, for the reason only: greedily, the pair of a gold column and an unused
  // candidate column that share the most values, until every gold column has one
  const shared = gcols.map((_, i) => ccols.map((_, j) => gColumn[i].length - unmatched(gColumn[i], cColumn[j], sameValue).length));
  /** @type {number[]} */
  const best = gcols.map(() => -1);
  const taken = new Set();
  for (let k = 0; k < gcols.length; k++) {
    let bi = -1;
    let bj = -1;
    gcols.forEach((_, i) => {
      if (best[i] >= 0) return;
      ccols.forEach((_, j) => {
        if (!taken.has(j) && (bi < 0 || shared[i][j] > shared[bi][bj])) { bi = i; bj = j; }
      });
    });
    best[bi] = bj;
    taken.add(bj);
  }
  let cand = project(best);
  let want = G;
  if (compare.distinct) { cand = dedupe(cand); want = dedupe(G); }
  const missing = unmatched(want, cand, sameTuple);
  const extra = unmatched(cand, want, sameTuple);
  const parts = [];
  if (cand.length !== want.length) parts.push(`${count(cand.length, compare.distinct ? 'distinct row' : 'row')} where the answer has ${want.length}`);
  if (missing.length) parts.push(`${missing.length} of the answer's rows missing (such as ${brief(missing[0].length === 1 ? missing[0][0] : missing[0])})`);
  if (extra.length) parts.push(`${count(extra.length, 'row')} not in the answer (such as ${brief(extra[0].length === 1 ? extra[0][0] : extra[0])})`);
  if (!parts.length && lost >= 0) parts.push(`no column holds the answer's ${gcols[lost]} values (such as ${brief(G[0][lost])})`);
  if (!parts.length) parts.push('the values are not paired in rows as in the answer');
  return wrong(parts.join('; '));
}
