// @ts-check
/**
 * explore.js (NOTES D36 to D39): what the Ontology view's Explore section says, as pure functions of
 * the document and of what the engine answered, so the Node harness (harness/explore.mjs) computes the
 * same words and numbers the page shows, and the browser test (harness/drive.mjs) compares the two.
 *
 *   SEARCH_EXAMPLES            the example searches offered as chips; their vectors are committed
 *                              (harness/embed.mjs reads this list: AGENTS.md, "Example 02's vectors")
 *   searchView(result, doc)    a search's answer (web/ontograph.js retrieve, through the engine's
 *                              `retrieve`) grouped for a reader: found by a word, found by meaning,
 *                              reached from a hit; each element with why, and what the picture lights
 *   whyWords(why, doc)         one reason in words
 *   askOverlay(ask, doc)       what the two queries of an ask used (web/uses.js), each side's elements,
 *                              the ones used against the document's rules, and for the focused prompt
 *                              what retrieval selected: what the picture marks after an ask
 *   lit(refs, doc)             the node and relationship types a list of elements lights on the picture
 *   endWords(end), rangeWords(fig), carriedWords(fig)   a profile's figures in words (web/profile.js)
 */
import { displayName, elementsOf, entryOf } from './ontology.js';
import { queryUses } from './uses.js';

/** The example searches (chips). A text changed here needs `node harness/embed.mjs` (its vector). */
export const SEARCH_EXAMPLES = Object.freeze(['funding', 'who owns a company', 'where is it based', 'patents and inventions', 'news about electric car batteries']);

/** How a hop is said, by its role (web/ontograph.js HOPS and grow). */
const HOP = /** @type {Record<string, (from: string) => string>} */ ({
  end: (f) => `an end of ${f}`, property: (f) => `a property of ${f}`, finder: (f) => `how ${f} is found`, owner: (f) => `holds ${f}`,
  'used-by': (f) => `names ${f}`, uses: (f) => `named by ${f}`, between: (f) => `links ${f} to another type found`,
});

/**
 * One reason an element was found, in words.
 * @param {any} w a web/ontograph.js Why @param {Record<string, any>} doc
 */
export function whyWords(w, doc) {
  if (w.by === 'vector') return w.below ? `nearest in meaning, though not close (${Number(w.score).toFixed(2)})` : `close in meaning (${Number(w.score).toFixed(2)})`;
  if (w.by === 'alias') return w.whole ? `called “${w.phrase}”` : `shares the word “${w.phrase}”`;
  return (HOP[w.role] ?? ((/** @type {string} */ f) => `${String(w.role).replace(/-/g, ' ')} of ${f}`))(displayName(doc, w.from));
}

/**
 * The node and relationship types some elements light on the picture: a node or relationship type
 * itself, a property's or an index's holder. A rule or a worked example lights nothing of its own (it
 * would light everything it mentions).
 * @param {string[]} refs @param {Record<string, any>} doc
 */
export function lit(refs, doc) {
  return [...new Set(refs.filter((r) => /^(node|relationship|property|index):/.test(r)).flatMap((r) => elementsOf(doc, r)))].sort();
}

/**
 * A search's answer for a reader.
 * @param {{mode: string, elements: Array<{ref: string, kind: string, label: string, seed: boolean, why: any[]}>}} result
 * @param {Record<string, any>} doc
 */
export function searchView(result, doc) {
  const row = (/** @type {any} */ e) => ({ ref: e.ref, kind: e.kind, name: displayName(doc, e.ref), known: !!entryOf(doc, e.ref), why: e.why.map((/** @type {any} */ w) => whyWords(w, doc)),
    score: e.why.find((/** @type {any} */ w) => w.by === 'vector')?.score ?? null });
  const seeds = result.elements.filter((e) => e.seed);
  const words = seeds.filter((e) => e.why.some((w) => w.by === 'alias'));
  const meaning = seeds.filter((e) => !e.why.some((w) => w.by === 'alias'));
  meaning.sort((a, b) => (Number(b.why.find((w) => w.by === 'vector')?.score ?? 0) - Number(a.why.find((w) => w.by === 'vector')?.score ?? 0)) || (a.ref < b.ref ? -1 : 1));
  const reached = result.elements.filter((e) => !e.seed);
  return {
    mode: result.mode,
    total: result.elements.length,
    below: seeds.some((e) => e.why.some((w) => w.by === 'vector' && w.below)),
    groups: [
      { id: 'words', title: 'Found by a word it is called by', items: words.map(row) },
      { id: 'meaning', title: 'Found by closeness in meaning', items: meaning.map(row) },
      { id: 'reached', title: 'Reached from a hit', items: reached.map(row) },
    ].filter((g) => g.items.length),
    lit: lit(result.elements.map((e) => e.ref), doc),
    seeds: lit(seeds.map((e) => e.ref), doc),
  };
}

/**
 * What an ask's two queries used, for the picture and its list (D39).
 * @param {any} ask the store's ask (web/ask-events.js), or session.js's Ask @param {Record<string, any>} doc
 */
export function askOverlay(ask, doc) {
  /** @type {Record<string, any>} */ const sides = {};
  for (const v of /** @type {const} */ (['schema', 'grounded'])) {
    const cypher = ask?.sides?.[v]?.reply?.cypher;
    sides[v] = typeof cypher === 'string' && cypher.trim() ? queryUses(cypher, doc) : null;
  }
  const retrieval = ask?.retrieval && ask.retrieval.mode !== 'failed' ? ask.retrieval.elements.map((/** @type {any} */ e) => ({
    ref: e.ref, name: displayName(doc, e.ref), seed: !!e.seed, score: e.why.find((/** @type {any} */ w) => w.by === 'vector')?.score ?? null, why: e.why.map((/** @type {any} */ w) => whyWords(w, doc)),
  })) : null;
  /** @type {Record<string, {schema: boolean, grounded: boolean, misused: string[], retrieved: boolean}>} */ const marks = {};
  const mark = (/** @type {string} */ r) => (marks[r] ??= { schema: false, grounded: false, misused: [], retrieved: false });
  for (const v of /** @type {const} */ (['schema', 'grounded'])) {
    const u = sides[v];
    if (!u) continue;
    for (const r of lit(u.refs, doc)) mark(r)[v] = true;
    for (const m of u.misused) for (const r of lit([m.ref], doc)) if (!mark(r).misused.includes(v)) mark(r).misused.push(v);
  }
  if (retrieval) for (const r of lit(retrieval.map((/** @type {any} */ e) => e.ref), doc)) mark(r).retrieved = true;
  return { question: String(ask?.question ?? ''), focused: ask?.choice?.grounded === 'focused', sides, retrieval, marks };
}

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
/** @param {number} n */
const fmt = (n) => NUM.format(n);

/** How many carry a property, in words: "214 of 398 (54%)". @param {any} fig a web/profile.js property figure */
export function carriedWords(fig) {
  if (fig.of === null || fig.of === undefined) return fmt(fig.carried);
  if (fig.carried === fig.of) return `all ${fmt(fig.of)}`;
  // a part never reads as all, nor as none: 455 of 456 is 99%, 1 of 5,000 is under 1%
  const pct = Math.round((100 * fig.carried) / Math.max(1, fig.of));
  return `${fmt(fig.carried)} of ${fmt(fig.of)} (${fig.carried > 0 && pct < 1 ? 'under 1' : Math.min(99, pct)}%)`;
}

/** A value of a range in words: a number as the page formats it (a year as it is written: 1994, not 1,994), a date or datetime as its ISO date. @param {any} v @param {boolean} [year] */
const shownValue = (v, year = false) => (typeof v === 'number' ? (year ? String(v) : fmt(Math.round(v * 1000) / 1000)) : typeof v === 'string' ? v.replace(/T(\d\d:\d\d)(:\d\d(\.\d+)?)?Z?$/, ' $1') : String(v));

/** A property's measured range or lengths in words, or null. @param {any} fig */
export function rangeWords(fig) {
  if (fig.range) {
    const year = fig.type === 'INTEGER' && (/year/i.test(String(fig.name ?? '')) || fig.declared?.unit === 'year');
    return fig.range.least === fig.range.most ? `always ${shownValue(fig.range.least, year)}` : `${shownValue(fig.range.least, year)} to ${shownValue(fig.range.most, year)}`;
  }
  if (fig.length) return fig.length.shortest === fig.length.longest ? `always ${fmt(fig.length.longest)} characters` : `${fmt(fig.length.shortest)} to ${fmt(fig.length.longest)} characters`;
  if (fig.sizes) return `${fmt(fig.sizes.fewest)} to ${fmt(fig.sizes.most)} items a list`;
  return null;
}

/** An end of a relationship type, measured, in words: "least 0, typical 1, most 3". @param {any} end */
export function endWords(end) {
  if (end.error || end.least === null) return null;
  return `least ${fmt(end.least)}, typical ${fmt(/** @type {number} */ (end.typical))}, most ${fmt(end.most)}`;
}
