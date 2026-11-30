// @ts-check
/**
 * checks.js (NOTES D50 to D53): what the Ontology view's Checks section says, as pure functions of the
 * documents and of what the engine answered, so the Node harness (harness/checks.mjs) computes the same
 * words and numbers the page shows, and the browser test (harness/drive.mjs) compares the two. No DOM.
 *
 * The store against the document:
 *   suite(doc)                 every check the section runs: web/conformance.js plan (types, EXISTS, KEY,
 *                              UNIQUE, one_of, pattern, range, count, ends) and coverage (every value a
 *                              list allows occurs), in that order, with what it cannot check (`skipped`)
 *   WHAT_IF, whatIfs(doc)      three rules the document does not make, each one of its own made stricter,
 *                              built by the same plan(): what a check that fails looks like, on this store
 *   enforcement(doc)           which checks the store itself enforces on every write (web/ddl.js storeSchema
 *                              derives its graph type and constraints from the same document), with how
 *   standingOf(check, result, enforced)   what a check can show: `enforced` (Relate refuses a write that
 *                              breaks it), `tests` (nothing enforces it, and the data could break it) or
 *                              `describes` (its figures are the slice's own: read from the data, it cannot
 *                              fail on it), each with the reason in words
 *   checksView(doc, results)   the summary (by outcome, by standing, by kind, by element) and every row
 *   holderOf(doc, element), linkOf(doc, element)   the entry a check belongs to, and the one its link opens
 *   entryChecks(doc, ref)      the checks an Explore entry has (its own, its properties', its vocabulary's)
 *   runInBatches(call, ids)    every check through the engine's `checks` op, BATCH at a time (the page's run, and the harness's)
 *   KIND_WORDS, STANDING_WORDS, OUTCOME, BATCH, extentWords, brokenWords, exampleWords, whatIfExtent, rowWords, groupWords   the words
 *
 * The document against the specification:
 *   SPEC_SETS, SET_WORDS       the SDK's validation sets the run uses (lib/ogs.mjs VALIDATION_SETS, then
 *                              IMPORT_SETS), each with what it checks in a sentence
 *   specReport({validate, rules, documents})   each set's result on each document, every issue with the
 *                              element it is about, and what the comparison found, in words
 *   issueRef(doc, path)        the entry an SDK issue's path (a JSON pointer) is about, or null
 */
import { checks as planChecks, coverage, plan } from './conformance.js';
import { fmt, plural } from './dom.js';
import { storeSchema } from './ddl.js';
import { displayName, entryOf, nodeLabel, parseRef } from './ontology.js';

/** How many checks one `checks` op runs: small enough that the progress moves and no op nears its 30 s. */
export const BATCH = 12;

/** The kinds a reader sees, in the order the section lists them (`in-use` is coverage's). */
export const KIND_ORDER = Object.freeze(['type', 'EXISTS', 'KEY', 'UNIQUE', 'one_of', 'in-use', 'pattern', 'range', 'count', 'ends']);

/** Each kind's name and what its checks assert, in a reader's words. */
export const KIND_WORDS = Object.freeze(/** @type {Record<string, {name: string, about: string}>} */ ({
  type: { name: 'Property types', about: 'a value has the type the document declares' },
  EXISTS: { name: 'Required properties', about: 'every node or relationship has the property' },
  KEY: { name: 'Keys', about: 'every node has its key, and no two share one' },
  UNIQUE: { name: 'Unique properties', about: 'no two nodes share the value' },
  one_of: { name: 'Allowed values', about: 'a value is one of those the document lists' },
  'in-use': { name: 'Listed values in use', about: 'every value the document lists occurs in the store' },
  pattern: { name: 'Patterns', about: 'a text matches the pattern the document gives' },
  range: { name: 'Ranges', about: 'a number, a date or a list\'s size lies within the range the document records' },
  count: { name: 'Counts per node', about: 'each node has as many relationships of a type as the document declares' },
  ends: { name: 'Relationship ends', about: 'a relationship runs between the node types the document names' },
}));

/** What a check can show, in a reader's words (D51). */
export const STANDING_WORDS = Object.freeze(/** @type {Record<string, {name: string, short: string, about: string}>} */ ({
  enforced: { name: 'Relate enforces it', short: 'enforced', about: 'The store\'s graph type and constraints are made from this same document, so Relate refuses any write that breaks the rule. The check reads the data again: it could fail only if that enforcement had.' },
  tests: { name: 'Tests the data', short: 'test', about: 'Nothing in the store enforces the rule, and the data could have broken it: a value outside it would have loaded. This is where a check earns its keep.' },
  describes: { name: 'Describes this slice', short: 'describes', about: 'The rule\'s own figures are the slice\'s: its bounds are exactly the least and greatest the data holds. A figure read from the data cannot fail on that data, so the check shows the document still describes the slice, not that the data was held to it.' },
}));
/** The order standings are drawn and listed in: the quiet one first, then the two a reader weighs (D53: this order keeps every pair of neighbouring colours apart). */
export const STANDING_ORDER = Object.freeze(['enforced', 'describes', 'tests']);

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

/** A check's kind as a reader sees it: coverage's one_of checks are their own kind. @param {{id: string, kind: string}} c */
export const kindOf = (c) => (c.id.endsWith('#one_of-used') ? 'in-use' : c.kind);

// ---- the suite ---------------------------------------------------------------------------------------------

/**
 * Every check the section runs, and what the document says that no check can test.
 * @param {Record<string, any>} doc
 */
export function suite(doc) {
  const p = plan(doc);
  const list = [...p.checks, ...coverage(doc)];
  return { checks: list, skipped: p.skipped, byId: new Map(list.map((c) => [c.id, c])) };
}

/**
 * Three rules the document does not make, each one of its own made stricter: the same plan() turns the
 * edited document into checks, and the engine runs them on this store, so a visitor sees what a broken
 * rule looks like without anything being written (D52). Each names its element by the document's ids;
 * the labels and names in its statements come from the document, as every check's do.
 * `of` and `noun` name what its violations count: "238 of 398 organizations".
 * @type {ReadonlyArray<{id: string, check: string, title: string, of: string, noun: string, actual: string, edit: (d: any) => void}>}
 */
export const WHAT_IF = Object.freeze([
  {
    id: 'stock-symbol-required', check: 'constraint:organization.what-if-stock-symbol-exists#EXISTS',
    title: 'Every organization has a stock symbol', of: 'node:organization', noun: 'organizations',
    actual: 'Nothing of the kind: only a listed company has a stock symbol, and many organizations here are private firms, investors, funds or public bodies.',
    edit: (d) => { d.nodes.organization.constraints['what-if-stock-symbol-exists'] = { type: 'EXISTS', properties: ['stock-symbol'], name: 'what_if_stock_symbol_exists' }; },
  },
  {
    id: 'one-ceo', check: 'relationship:has-ceo.from#count',
    title: 'Every organization has exactly one CEO', of: 'node:organization', noun: 'organizations',
    actual: 'At most one: the source names a chief executive for some organizations only.',
    edit: (d) => { d.relationships['has-ceo'].from = { node: d.relationships['has-ceo'].from.node, count: 1 }; },
  },
  {
    id: 'employees-from-1000', check: 'property:organization.nb-employees#range',
    title: 'Every organization employs at least 1,000 people', of: 'node:organization', noun: 'organizations',
    actual: 'The range this slice holds, from its smallest organization to its largest.',
    edit: (d) => {
      const own = d.extensions.custom['relate-examples'];
      own.ranges = own.ranges.map((/** @type {any} */ r) => (r.element === 'property:organization.nb-employees' ? { element: r.element, min: 1000, unit: r.unit } : r));
    },
  },
]);

/**
 * The what-if checks, each built by plan() from an edited copy of the document.
 * @param {Record<string, any>} doc
 * @returns {Array<{id: string, title: string, of: string, noun: string, actual: string, element: string, check: import('./conformance.js').Check, rule: string | null}>}
 */
export function whatIfs(doc) {
  const own = new Map(planChecks(doc).map((c) => [c.id, c]));
  return WHAT_IF.map((w) => {
    const d = structuredClone(doc);
    w.edit(d);
    const c = planChecks(d).find((x) => x.id === w.check);
    if (!c) throw new Error(`checks: the what-if ${w.id} gives no check ${w.check}`);
    return { id: w.id, title: w.title, of: w.of, noun: w.noun, actual: w.actual, element: c.element, check: c, rule: own.get(w.check)?.says ?? null };
  });
}

// ---- where a check belongs ---------------------------------------------------------------------------------

/**
 * The entry a check belongs to: the node or relationship type its rule is on.
 * @param {Record<string, any>} doc @param {string} element `property:<h>.<p>`, `constraint:<h>.<c>`, `relationship:<r>[.from|.to]`
 */
export function holderOf(doc, element) {
  const m = /^(property|constraint|relationship):([^.]+)/.exec(element);
  if (!m) return null;
  if (m[1] === 'relationship') return map(doc.relationships)[m[2]] ? `relationship:${m[2]}` : null;
  return map(doc.nodes)[m[2]] ? `node:${m[2]}` : map(doc.relationships)[m[2]] ? `relationship:${m[2]}` : null;
}

/**
 * The reference a check's link opens: a property opens its holder with its row marked (as the Explore
 * section does), a one-property constraint opens its property, anything else its holder.
 * @param {Record<string, any>} doc @param {string} element
 */
export function linkOf(doc, element) {
  if (element.startsWith('property:')) return entryOf(doc, element) ? element : holderOf(doc, element);
  const c = /^constraint:([^.]+)\.(.+)$/.exec(element);
  if (c) {
    const h = map(doc.nodes)[c[1]] ?? map(doc.relationships)[c[1]];
    const props = map(map(h?.constraints)[c[2]]).properties;
    if (Array.isArray(props) && props.length === 1) return `property:${c[1]}.${props[0]}`;
  }
  return holderOf(doc, element);
}

/**
 * The checks an Explore entry has: a node or relationship type's own and its properties', a property's
 * holder's, a vocabulary's property's.
 * @param {Record<string, any>} doc @param {string} ref @param {string[]} [ids] the suite's ids, in its order
 */
export function entryChecks(doc, ref, ids) {
  const all = ids ?? suite(doc).checks.map((c) => c.id);
  const r = parseRef(ref);
  if (!r) return [];
  if (r.kind === 'vocabulary') return all.filter((id) => id.startsWith(`property:${r.holder}.${r.id}#`));
  const at = entryOf(doc, ref);
  if (!at || !/^(node|relationship):/.test(at)) return [];
  return all.filter((id) => holderOf(doc, id.split('#')[0]) === at);
}

// ---- what a check can show ---------------------------------------------------------------------------------

/**
 * The checks the store enforces on every write, each with how (D51). The store is built by web/ddl.js
 * storeSchema from this document (ADR-0022): every declared property is typed in its graph type, a KEY
 * or EXISTS property is NOT NULL there, a KEY or UNIQUE rule is a constraint, and a relationship type is
 * declared between its two end labels. A check the schema does not cover is not enforced.
 * @param {Record<string, any>} doc
 * @returns {Map<string, string>} check id -> how Relate enforces it, in words
 */
export function enforcement(doc) {
  /** @type {Map<string, string>} */ const out = new Map();
  let schema;
  try { schema = storeSchema(doc); } catch { return out; }
  const byLabel = new Map();
  for (const [nid, n] of Object.entries(map(doc.nodes))) byLabel.set(`node:${nid}`, nodeLabel(n));
  const elementOf = (/** @type {string} */ name, /** @type {'node' | 'relationship'} */ kind) => schema.elements.find((e) => (kind === 'node' ? e.startsWith(`(:\`${name}\` =>`) : e.includes(`-[:\`${name}\` =>`)));
  const cons = new Map(schema.constraints.map((c) => [c.id, c]));
  for (const c of suite(doc).checks) {
    const [, kind, h, rest] = /^(property|constraint|relationship):([^.#]+)(?:\.([^#]+))?#/.exec(c.id) ?? [];
    const isNode = !!map(doc.nodes)[h];
    const holder = isNode ? map(doc.nodes)[h] : map(doc.relationships)[h];
    if (!holder) continue;
    const hname = isNode ? nodeLabel(holder) : String(holder.type);
    if (c.kind === 'type' && kind === 'property') {
      const p = map(map(holder.properties)[rest]);
      const el = elementOf(hname, isNode ? 'node' : 'relationship');
      if (el && el.includes(`\`${p.name ?? rest}\` :: `)) out.set(c.id, `The store's graph type declares ${hname}.${p.name ?? rest} as ${p.type}, and Relate refuses a write that sets a value of another type.`);
    } else if (kind === 'constraint' && ['EXISTS', 'KEY', 'UNIQUE'].includes(c.kind)) {
      const sc = cons.get(`${isNode ? 'nodes' : 'relationships'}.${h}.constraints.${rest}`);
      if (!sc || sc.kind !== c.kind) continue;
      const props = map(map(holder.constraints)[rest]).properties ?? [];
      const names = props.map((/** @type {string} */ pid) => map(map(holder.properties)[pid]).name ?? pid).join(', ');
      out.set(c.id, c.kind === 'EXISTS' ? `The store's graph type declares ${hname}.${names} NOT NULL, and Relate refuses a write that leaves it out.`
        : c.kind === 'KEY' ? `The store has a KEY constraint on ${hname}.${names}, and Relate refuses a write that leaves the key out or repeats one.`
          : `The store has a UNIQUE constraint on ${hname}.${names}, and Relate refuses a write that repeats a value.`);
    } else if (c.kind === 'ends' && kind === 'relationship' && !rest) {
      const t = schema.relationshipTypes[String(holder.type)];
      if (t) out.set(c.id, `The store's graph type allows ${holder.type} only from :${t.from} to :${t.to}, and Relate refuses a write that links any other labels.`);
    }
  }
  return out;
}

/** A value in words: a number grouped (a year as written), a datetime as its date and time. @param {any} v @param {boolean} [year] */
const shown = (v, year = false) => (typeof v === 'number' ? (year ? String(v) : Number.isInteger(v) ? new Intl.NumberFormat('en-US').format(v) : new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 }).format(v)) : String(v ?? '').replace(/T(\d\d:\d\d)(:\d\d(\.\d+)?)?Z?$/, ' $1'));

/**
 * A range's or a count's extent in words: "37 to 2,870,000", "always 1".
 * @param {{least: any, most: any}} e @param {boolean} [year]
 */
export function extentWords(e, year = false) {
  if (e.least === null || e.least === undefined) return 'no value';
  return e.least === e.most ? `always ${shown(e.least, year)}` : `${shown(e.least, year)} to ${shown(e.most, year)}`;
}

/**
 * What a check can show (D51): enforced by the store, a test of the data, or a description of the slice.
 * A range or a count describes the slice when every bound it sets is one the data reaches exactly; a
 * count of one (exactly one, at most one, at least one) is how the model is built, and stays a test.
 * @param {import('./conformance.js').Check} c @param {any} r its result, or null before it ran
 * @param {Map<string, string>} enforced enforcement(doc)
 * @returns {{standing: 'enforced' | 'tests' | 'describes' | null, why: string}}
 */
export function standingOf(c, r, enforced) {
  const how = enforced.get(c.id);
  if (how) return { standing: 'enforced', why: how };
  const kind = kindOf(c);
  if (kind !== 'range' && kind !== 'count') {
    const why = kind === 'in-use' ? 'Nothing holds the document to its own lists: a list that named a value the data never holds would be found here.'
      : kind === 'one_of' ? 'Nothing in the store limits the values: one outside the list would have loaded, and this check would find it.'
        : kind === 'pattern' ? 'Nothing in the store matches the pattern on a write: a value that did not match would have loaded, and this check would find it.'
          : 'Nothing in the store enforces it, so the data could have broken it.';
    return { standing: 'tests', why };
  }
  if (!r || r.error || !r.extent) return { standing: null, why: 'Whether the slice reaches the rule\'s bounds is known once the check has run.' };
  const b = /** @type {{min: any, max: any}} */ (c.bounds);
  const e = r.extent;
  const set = [b.min !== null ? e.atMin : null, b.max !== null ? e.atMax : null].filter((x) => x !== null);
  const reached = set.length > 0 && set.every((x) => x === true);
  if (kind === 'count') {
    const per = e.least === null ? 'the slice has no such node' : e.least === e.most ? `in the slice each node has exactly ${shown(e.least)}` : `in the slice each node has from ${shown(e.least)} to ${shown(e.most)}`;
    const big = [b.min, b.max].some((x) => typeof x === 'number' && x > 1);
    if (reached && big) return { standing: 'describes', why: `The rule's bound is exactly the slice's own extreme (${per}): a figure read from the data, which cannot fail on it.` };
    return { standing: 'tests', why: big ? `Nothing in the store enforces it, and ${per}, inside the rule.`
      : `A count of one is how the model is built, not a figure read from the data, and nothing in the store enforces it: ${per}, and a node with another number would have loaded.` };
  }
  const year = /year/i.test(c.element);
  const runs = e.least === e.most ? `holds one value, ${shown(e.least, year)}` : `runs from ${shown(e.least, year)} to ${shown(e.most, year)}`;
  if (reached) return { standing: 'describes', why: `The slice ${runs}: the range's bounds are exactly its least and greatest values, as the document's ranges were written from this slice, so it cannot fail on it.` };
  return { standing: 'tests', why: `The slice ${runs}, inside a bound it does not reach: a real limit (a score, a scale) that a value could have crossed, and nothing in the store enforces it.` };
}

// ---- the view -----------------------------------------------------------------------------------------------

/**
 * Every check of `ids` through the engine's `checks` op, BATCH at a time, as the page runs them (and the
 * harness, the same way): between batches the page draws what came back and can stop.
 * @param {(op: string, args: any) => Promise<any>} call the engine client's call
 * @param {string[]} ids
 * @param {{batch?: number, onResults?: (results: any[], done: number) => void, stopped?: () => boolean}} [opts]
 * @returns {Promise<{results: Record<string, any>, stopped: boolean}>}
 */
export async function runInBatches(call, ids, { batch = BATCH, onResults, stopped } = {}) {
  /** @type {Record<string, any>} */ const out = {};
  for (let i = 0; i < ids.length; i += batch) {
    if (stopped?.()) return { results: out, stopped: true };
    const r = await call('checks', { ids: ids.slice(i, i + batch) });
    for (const x of r.results) out[x.id] = x;
    onResults?.(r.results, Math.min(ids.length, i + batch));
  }
  return { results: out, stopped: false };
}

/**
 * A what-if's result in words: "238 of 398 organizations break it".
 * @param {{noun: string}} w @param {any} r its result @param {number | null} of how many there are
 */
export const brokenWords = (w, r, of) => `${new Intl.NumberFormat('en-US').format(r.violations)}${of === null ? '' : ` of ${new Intl.NumberFormat('en-US').format(of)}`} ${w.noun} break it`;

/**
 * One violation in words: the node's caption (else its key), and what broke the rule ("has 0" for a count).
 * @param {string} kind the check's kind @param {{id: string | null, name?: string | null, detail: string | null}} x
 */
export const exampleWords = (kind, x) => `${x.name ?? x.id}${x.detail === null ? '' : kind === 'count' ? ` · has ${x.detail}` : ` · ${x.detail}`}`;

/** A what-if's extent in words. @param {{check: {kind: string}}} w @param {any} r */
export const whatIfExtent = (w, r) => (w.check.kind === 'count' ? `In the store, each has ${extentWords(r.extent)}.` : `In the store, the values run ${extentWords(r.extent)}.`);

/** An outcome of one check: `held`, `broken`, `refused` (the engine could not run it) or `pending`. @param {any} r */
export const outcomeOf = (r) => (!r ? 'pending' : r.error !== null && r.error !== undefined ? 'refused' : r.violations === 0 ? 'held' : 'broken');

/** An outcome's mark and its words. */
export const OUTCOME = /** @type {Record<string, {mark: string, words: string}>} */ (Object.freeze({
  held: { mark: '✓', words: 'holds' }, broken: { mark: '✗', words: 'broken' }, refused: { mark: '!', words: 'could not run' }, pending: { mark: '·', words: 'not run yet' },
}));

/**
 * What a row shows besides its sentence: the mark, the result in words and the standing's badge text. The page draws
 * these and harness/drive.mjs reads them back.
 * @param {{outcome: string, violations: number | null, error: string | null, standing: string | null}} r
 */
export const rowWords = (r) => ({
  mark: OUTCOME[r.outcome].mark,
  result: r.outcome === 'broken' ? `broken by ${fmt(/** @type {number} */ (r.violations))}` : r.outcome === 'refused' ? `could not run: ${r.error}` : OUTCOME[r.outcome].words,
  badge: r.standing ? STANDING_WORDS[r.standing].name : 'known once run',
});

/**
 * What an element's group says beside its name: its count of checks and, once any has run, the outcome so far (a mark, then
 * its words; `ran` is false before the first result).
 * @param {{checks: number, held: number, broken: number, refused: number, pending: number}} x
 */
export const groupWords = (x) => {
  const ran = x.pending < x.checks;
  const bad = x.broken + x.refused > 0;
  return {
    count: plural(x.checks, 'check'), ran, state: bad ? 'bad' : x.pending ? '' : 'ok',
    mark: !ran ? '' : bad ? '✗ ' : x.pending ? '' : '✓ ',
    words: !ran ? 'not run yet' : bad ? `${fmt(x.broken + x.refused)} broken or not run` : x.pending ? `${fmt(x.held)} of ${fmt(x.checks)} so far hold` : 'all hold',
  };
};

/**
 * The section's summary and rows, from the results so far (results: check id -> conformance.js Result).
 * @param {Record<string, any>} doc @param {Record<string, any>} results
 */
export function checksView(doc, results) {
  const s = suite(doc);
  const enforced = enforcement(doc);
  const rows = s.checks.map((c) => {
    const r = results[c.id] ?? null;
    const st = standingOf(c, r, enforced);
    const holder = holderOf(doc, c.element);
    return {
      id: c.id, kind: kindOf(c), says: c.says, element: c.element, holder, holderName: holder ? displayName(doc, holder) : c.element,
      link: linkOf(doc, c.element), linkName: displayName(doc, /** @type {string} */ (linkOf(doc, c.element) ?? c.element)),
      outcome: outcomeOf(r), violations: r?.violations ?? null, error: r?.error ?? null, examples: r?.examples ?? [], extent: r?.extent ?? null,
      standing: st.standing, why: st.why,
    };
  });
  /** @param {typeof rows} rs */
  const tally = (rs) => ({
    checks: rs.length, held: rs.filter((x) => x.outcome === 'held').length, broken: rs.filter((x) => x.outcome === 'broken').length,
    refused: rs.filter((x) => x.outcome === 'refused').length, pending: rs.filter((x) => x.outcome === 'pending').length,
    enforced: rs.filter((x) => x.standing === 'enforced').length, tests: rs.filter((x) => x.standing === 'tests').length, describes: rs.filter((x) => x.standing === 'describes').length,
  });
  const byKind = KIND_ORDER.map((k) => ({ kind: k, ...KIND_WORDS[k], ...tally(rows.filter((x) => x.kind === k)) })).filter((x) => x.checks);
  /** @type {string[]} */ const holders = [];
  for (const r of rows) if (r.holder && !holders.includes(r.holder)) holders.push(r.holder);
  const byHolder = holders.map((ref) => ({ ref, name: displayName(doc, ref), kind: ref.startsWith('node:') ? 'node' : 'relationship', ...tally(rows.filter((x) => x.holder === ref)) }));
  const total = tally(rows);
  return { total, byKind, byHolder, rows, skipped: s.skipped.map((x) => ({ ...x, name: displayName(doc, x.element.replace(/^constraint:([^.]+)\..*$/, 'node:$1')) })), summary: summaryWords(total) };
}

/** The summary in a sentence or two. @param {any} t */
function summaryWords(t) {
  const n = new Intl.NumberFormat('en-US');
  if (t.pending === t.checks) return [`${n.format(t.checks)} checks of the document's rules, ready to run on the store in this tab.`];
  const done = t.checks - t.pending;
  const head = t.pending ? `${n.format(done)} of ${n.format(t.checks)} checks run so far: ` : `All ${n.format(t.checks)} checks ran: `;
  const parts = [`${n.format(t.held)} hold`, `${n.format(t.broken)} ${t.broken === 1 ? 'is' : 'are'} broken`];
  if (t.refused) parts.push(`${n.format(t.refused)} could not run`);
  const out = [`${head}${parts.join(', ')}.`];
  if (!t.pending) {
    out.push(`Read them with care: Relate itself enforces ${n.format(t.enforced)} of them on every write, so those confirm the engine; ${n.format(t.describes)} only describe this slice, their figures read from it; the other ${n.format(t.tests)} test what nothing else holds the data to.`);
  }
  return out;
}

// ---- the document against the specification ------------------------------------------------------------------

/** The SDK's validation sets the run uses, in the order harness/document.mjs prints them (lib/ogs.mjs). */
export const SPEC_SETS = Object.freeze(['core', 'labelled', 'consistentSchema', 'mappable', 'bulkImportable', 'wellConstrained', 'structuredImport']);

/** What each set checks, in a sentence (read from the names of the rules each holds: specReport lists them). */
export const SET_WORDS = Object.freeze(/** @type {Record<string, {name: string, about: string, imports?: boolean}>} */ ({
  core: { name: 'Core', about: 'What every document must get right: its schema URL; constraints, indexes and relationship ends that name what exists; end counts that make sense; patterns and lists of values given properly; no label, alias or index given twice.' },
  labelled: { name: 'Labelled', about: 'Every node type has a label and every relationship type a type, and both ends of every relationship type are node types.' },
  consistentSchema: { name: 'Consistent schema', about: 'Every property has a name of its own; indexes and constraints name real properties; no two constraints cover the same properties; no index shares a constraint\'s name.' },
  mappable: { name: 'Mappable', about: 'The data mappings can run: every node mapping has a key, a mapping depends only on mappings that exist, and every table column has a name of its own and a type.', imports: true },
  bulkImportable: { name: 'Bulk importable', about: 'Labels and relationship types are names a bulk importer accepts, and keys and composite constraints have types it can load.' },
  wellConstrained: { name: 'Well constrained', about: 'Every node type has properties, constraints cover them, and no constraint repeats what a key already says.' },
  structuredImport: { name: 'Structured import', about: 'Complete for an import from tables: every node type, relationship type and property is mapped from a column, relationship ends are mapped with matching types, and a vector index has its dimension.', imports: true },
}));

/** A rule's class name in words: NodePropertyPatternOneOf -> node property pattern one of. @param {string} name */
export const ruleWords = (name) => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2').toLowerCase();

/**
 * The entry an SDK issue is about, from its path (a JSON pointer: /nodes/<id>/properties/<id>/...), or
 * null for the document as a whole.
 * @param {Record<string, any>} doc @param {string} path
 */
export function issueRef(doc, path) {
  const p = String(path ?? '').split('/').filter(Boolean).map((x) => x.replace(/~1/g, '/').replace(/~0/g, '~'));
  const nodes = map(doc.nodes);
  const rels = map(doc.relationships);
  if ((p[0] === 'nodes' && nodes[p[1]]) || (p[0] === 'relationships' && rels[p[1]])) {
    const kind = p[0] === 'nodes' ? 'node' : 'relationship';
    const h = kind === 'node' ? nodes[p[1]] : rels[p[1]];
    if (p[2] === 'properties' && map(h.properties)[p[3]]) return `property:${p[1]}.${p[3]}`;
    if (kind === 'node' && p[2] === 'extensions' && p[3] === 'indexes' && map(map(h.extensions).indexes)[p[4]]) return `index:${p[1]}.${p[4]}`;
    return `${kind}:${p[1]}`;
  }
  return null;
}

/** What a document says beyond its structure, counted: what separates the two documents. @param {Record<string, any>} doc */
export function meaningOf(doc) {
  const holders = [...Object.values(map(doc.nodes)), ...Object.values(map(doc.relationships))];
  const props = holders.flatMap((h) => Object.values(map(map(h).properties)));
  const own = map(map(map(doc.extensions).custom)['relate-examples']);
  const n = (/** @type {any} */ x) => (Array.isArray(x) ? x.length : 0);
  return {
    descriptions: [...holders, ...props].filter((x) => typeof map(x).description === 'string' && map(x).description.trim()).length,
    aliases: [...holders, ...props].reduce((s, x) => s + n(map(x).aliases), 0),
    lists: props.filter((x) => Array.isArray(map(x).one_of)).length,
    patterns: props.filter((x) => typeof map(x).pattern === 'string').length,
    rules: n(own.guidance), examples: n(own.cookbook),
    tables: Object.keys(map(map(doc.extensions).data_source_tables)).length,
    mappings: Object.values(map(map(doc.extensions).data_source_mappings)).reduce((s, x) => s + n(x), 0),
  };
}

/**
 * Each set's result on each document, and what the comparison found.
 * @param {{validate: (doc: any, sets: string[]) => {issues: Array<{set: string, code: string, path: string, message: string}>},
 *   rules: Record<string, string[]>, documents: Array<{id: string, name: string, doc: Record<string, any>}>}} o
 *   validate: lib/ogs.mjs createOgs(...).validate; rules: each set's rule names, read from the SDK
 */
export function specReport({ validate, rules, documents }) {
  const docs = documents.map((d) => {
    const m = meaningOf(d.doc);
    const empty = !m.tables && !m.mappings;
    const sets = SPEC_SETS.map((set) => {
      const issues = validate(d.doc, [set]).issues.map((i) => ({ code: i.code, path: i.path, message: i.message, ref: issueRef(d.doc, i.path) }));
      return { set, issues, vacuous: !!SET_WORDS[set].imports && empty && !issues.length };
    });
    return { id: d.id, name: d.name, meaning: m, sets, issues: sets.reduce((s, x) => s + x.issues.length, 0) };
  });
  const sets = SPEC_SETS.map((set) => ({ set, ...SET_WORDS[set], rules: rules[set] ?? [], results: docs.map((d) => ({ id: d.id, ...(/** @type {any} */ (d.sets.find((x) => x.set === set))) })) }));
  return { sets, documents: docs, findings: specFindings(docs) };
}

/** @param {any[]} docs */
function specFindings(docs) {
  const n = new Intl.NumberFormat('en-US');
  const [a, b] = docs;
  if (!a || !b) return [];
  const out = [];
  if (!a.issues && !b.issues) out.push(`Both documents pass every set, with no issue: the specification's checks find nothing wrong with either.`);
  else for (const d of docs) out.push(d.issues ? `${d.name} has ${n.format(d.issues)} ${d.issues === 1 ? 'issue' : 'issues'}, listed under the sets that found them.` : `${d.name} passes every set.`);
  const vac = b.sets.filter((/** @type {any} */ x) => x.vacuous).map((/** @type {any} */ x) => SET_WORDS[x.set].name.toLowerCase());
  if (vac.length) out.push(`${b.name} passes the ${vac.join(' and ')} sets only because it has no tables or mappings for them to check (${a.name.toLowerCase()} has ${n.format(a.meaning.tables)} tables and ${n.format(a.meaning.mappings)} mappings, every one checked).`);
  out.push(`None of the sets asks what an element means. ${b.name} has ${n.format(b.meaning.descriptions)} descriptions, ${n.format(b.meaning.aliases)} aliases, ${n.format(b.meaning.lists)} lists of allowed values, ${n.format(b.meaning.rules)} rules and ${n.format(b.meaning.examples)} worked examples; ${a.name.toLowerCase()} has ${n.format(a.meaning.descriptions)}, ${n.format(a.meaning.aliases)}, ${n.format(a.meaning.lists)}, ${n.format(a.meaning.rules)} and ${n.format(a.meaning.examples)}. The specification's checks cannot tell the two apart: what separates them is meaning, and the Evidence view measures what it is worth.`);
  return out;
}

/**
 * The rule names of each set, read from the SDK module (its Validations and ImportValidations). A rule
 * is a Kotlin object; its name is Kotlin's own class metadata (`$metadata$.simpleName`), which survives
 * the page's minified bundle where the JavaScript class name does not (NOTES Y12).
 * @param {any} sdk
 */
export function rulesOf(sdk) {
  /** @type {Record<string, string[]>} */ const out = {};
  for (const set of SPEC_SETS) {
    const list = sdk.Validations?.[set] ?? sdk.ImportValidations?.[set];
    out[set] = list ? [...list.asJsReadonlyArrayView()].map((v) => String(v?.constructor?.$metadata$?.simpleName ?? v?.constructor?.name ?? 'rule')) : [];
  }
  return out;
}

