// @ts-check
/**
 * conformance.js: what an Ontology Graph Spec 1.1 document says that a loaded store can break,
 * as checks. Pure functions, no DOM and no engine: the page and the harness import the same file.
 *
 *   checks(doc)            every check the document implies, in its order (nodes, then relationships)
 *   skipped(doc)           what the document says that no check can test, each with the reason
 *   coverage(doc)          the reverse of one_of: every value a list allows occurs in the store
 *   run(list, exec, opts)  every check against a store; each result has the violations counted, up to
 *                          `opts.examples` (default 5) of them listed, and a range's or a count's extent
 *   summary(results)       counts by kind and outcome
 *
 * `doc` is the plain document (lib/ogs.mjs `parse`), read as written: a node's `label` or
 * `labels.identifier`, a property's `name` (its database name; its id when it has none), the
 * constraints written out and the `key`/`unique`/`must_exist` shorthand alike.
 *
 * A check is {id, element, kind, says, count, list, extent?, bounds?}:
 *   id       `<element>#<kind>` (a KEY gives two: `#key-present` and `#key-unique`)
 *   element  the part of the document the rule comes from: `property:<node>.<property>`,
 *            `constraint:<node>.<constraint>`, `relationship:<id>.from`, ... (ids, not database names)
 *   kind     type | EXISTS | KEY | UNIQUE | one_of | pattern | range | count | ends
 *   says     the rule in one line
 *   count    {text, params}: one row, `violations`
 *   list     {text, params}: rows `{id, detail}` (and `name`, the node's caption, where its type has
 *            one), the first `params.limit` of them, ordered by id
 *   extent   (range and count only) {text, params}: one row, `least` and `most`, the smallest and the
 *            largest of what the rule bounds, as the store holds them
 *   bounds   (range and count only) {min, max}: the rule's own bounds, null where it sets none
 * Both statements find violations, so a rule that holds counts 0 and lists nothing. A statement
 * names its labels, types and properties in backticks, each checked against NAME first, and passes
 * every value (the allowed values, a pattern, a bound, the limit) as a parameter. The one thing
 * that is spelt into a statement is a property type, and only from TYPE_TEXT's closed grammar.
 *
 * How each rule becomes a statement (the violating rows):
 *   type      n.p IS NOT NULL AND NOT (n.p IS :: <the engine's spelling of the declared type>);
 *             detail is valueType(n.p). `IS ::` is true for null, so absent values are not judged.
 *   EXISTS    n.p IS NULL
 *   KEY       present: every property of the key IS NULL somewhere; unique: the same key
 *             (all properties non-null) held by more than one node, one violation per key
 *   UNIQUE    the unique half of KEY
 *   one_of    toString(n.p) NOT IN $values (each element, for a list property)
 *   pattern   a string that does not match, anywhere in the value, with `(?s).*(?:<pattern>).*`:
 *             `=~` must match the whole string and `.` does not cross a newline
 *   range     a value of the property's type below `min` or above `max`
 *             (extensions.custom.relate-examples.ranges): a number as it is, a DATE or a datetime
 *             through date($min) or datetime($min), a list by its size(); a value of another type is
 *             the type check's business, not this one's
 *   count     `MATCH (x:L) OPTIONAL MATCH (x)-[r:T]->() WITH x, count(r) AS n WHERE <breach>`
 *             (to end: `<-`): the relationships of that type attached to each node at that end
 *   ends      `MATCH (a)-[r:T]->(b) WHERE NOT a:From OR NOT b:To`
 *
 * NOTES.md: D14 (how a pattern, one_of and an end's count are read), D50 (ranges and extents), P18
 * (value-type predicates), P19 (`=~`), P15 (toString() refuses a list), P39 (what a range compares).
 */

/** A label, relationship type or property name that may enter a statement (it is back-ticked anyway). */
export const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** The kinds of check, in the order a report lists them. */
export const KINDS = Object.freeze(['type', 'EXISTS', 'KEY', 'UNIQUE', 'one_of', 'pattern', 'range', 'count', 'ends']);

export class ConformanceError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message);
    this.name = 'ConformanceError';
  }
}

/** @param {string} s @param {string} what @returns {string} the name in backticks */
function q(s, what) {
  if (typeof s !== 'string' || !NAME.test(s)) throw new ConformanceError(`${what} ${JSON.stringify(s)} is not a name a statement may carry (${NAME})`);
  return `\`${s}\``;
}

/** @param {any} node @returns {string} */
export const labelOf = (node) => node?.label ?? node?.labels?.identifier ?? '';
/** @param {string} pid @param {any} p @returns {string} a property's name in the database */
export const nameOf = (pid, p) => p?.name ?? pid;

// ---- the declared types ----------------------------------------------------------------------------

const SCALARS = ['STRING', 'INTEGER', 'FLOAT', 'BOOLEAN', 'DATE', 'POINT', 'DURATION', 'ZONED DATETIME', 'LOCAL DATETIME', 'ZONED TIME', 'LOCAL TIME'];

/**
 * The engine's spelling of a declared type for `IS ::`, or {skip} when no predicate says the same
 * thing: ANY (everything passes), UUID (the engine has no UUID type: it is a string), a vector of
 * anything but FLOAT32 (the engine's `IS ::` takes FLOAT32 vectors only here).
 * @param {any} p a property of the document
 * @returns {{text: string}|{skip: string}}
 */
export function TYPE_TEXT(p) {
  const t = typeof p?.type === 'string' ? p.type.trim() : '';
  if (t === '') return { skip: 'the property declares no type' };
  if (SCALARS.includes(t)) return { text: t };
  const list = /^LIST<(.+)>$/.exec(t);
  if (list) {
    if (list[1] === 'ANY') return { skip: 'LIST<ANY> allows any list' };
    return SCALARS.includes(list[1]) ? { text: `LIST<${list[1]}>` } : { skip: `${t} has no engine predicate` };
  }
  const vec = /^VECTOR<(.+)>$/.exec(t);
  if (vec) {
    if (vec[1] !== 'FLOAT32') return { skip: `${t}: the engine's type test takes VECTOR<FLOAT32> only` };
    const d = p.dimension;
    if (d === undefined || d === null) return { text: 'VECTOR<FLOAT32>' };
    if (!Number.isInteger(d) || d < 1 || d > 65536) throw new ConformanceError(`dimension ${JSON.stringify(d)} is not a vector dimension`);
    return { text: `VECTOR<FLOAT32>(${d})` };
  }
  if (t === 'ANY') return { skip: 'ANY allows any value' };
  if (t === 'UUID') return { skip: 'the engine has no UUID type' };
  return { skip: `${t} has no engine predicate` };
}

// ---- constraints and ends --------------------------------------------------------------------------

/**
 * A node's or relationship's constraints: those written out and what the shorthand stands for.
 * @param {any} holder
 * @returns {Array<{id: string, type: string, properties: string[]}>}
 */
export function constraintsOf(holder) {
  const list = Object.entries(holder?.constraints ?? {}).map(([id, c]) => ({ id, type: String(/** @type {any} */ (c).type), properties: [.../** @type {any} */ (c).properties ?? []] }));
  for (const [pid, p] of Object.entries(holder?.properties ?? {})) {
    for (const [flag, type] of /** @type {Array<[string, string]>} */ ([['must_exist', 'EXISTS'], ['unique', 'UNIQUE'], ['key', 'KEY']])) {
      if (/** @type {any} */ (p)[flag]) list.push({ id: `${pid}:${flag}`, type, properties: [pid] });
    }
  }
  return list;
}

/**
 * The test for a number of relationships at one end, null when the end sets no bound.
 * @param {any} end a relationship's `from` or `to`
 * @returns {{words: string, breach: string, params: Record<string, number>}|null}
 */
export function bound(end) {
  const int = (/** @type {any} */ v, /** @type {string} */ what) => {
    if (!Number.isInteger(v) || v < 0) throw new ConformanceError(`${what} ${JSON.stringify(v)} is not a count`);
    return /** @type {number} */ (v);
  };
  if (end?.count !== undefined && end.count !== null) return { words: `exactly ${int(end.count, 'count')}`, breach: 'n <> $count', params: { count: end.count } };
  const min = end?.min_count === undefined || end.min_count === null ? 0 : int(end.min_count, 'min_count');
  const max = end?.max_count === undefined || end.max_count === null ? null : int(end.max_count, 'max_count');
  if (min > 0 && max !== null) return { words: `${min} to ${max}`, breach: 'n < $min OR n > $max', params: { min, max } };
  if (min > 0) return { words: `at least ${min}`, breach: 'n < $min', params: { min } };
  if (max !== null) return { words: `at most ${max}`, breach: 'n > $max', params: { max } };
  return null;
}

// ---- the checks ------------------------------------------------------------------------------------

/**
 * @typedef {{text: string, params: Record<string, any>}} Statement
 * @typedef {{min: number | string | null, max: number | string | null}} Bounds
 * @typedef {{id: string, element: string, kind: string, says: string, count: Statement, list: Statement, extent?: Statement, bounds?: Bounds}} Check
 * @typedef {{element: string, kind: string, reason: string}} Skip
 */

/** The statement that identifies a node for a reader: its key's value, else the engine's own id. */
function idOf(/** @type {any} */ node, /** @type {string} */ v) {
  const key = constraintsOf(node).find((c) => (c.type === 'KEY' || c.type === 'UNIQUE') && c.properties.length === 1);
  const own = key ? `toString(${v}.${q(nameOf(key.properties[0], node.properties?.[key.properties[0]]), 'a key property')})` : null;
  return own ? `coalesce(${own}, toString(id(${v})))` : `toString(id(${v}))`;
}

/**
 * The property a node of this type is labelled by (`extensions.display.custom.relate-examples.caption`,
 * a property id), as a statement's expression, or null when the type has none: a reader knows Apple Inc.
 * by its name, not by its key.
 */
function captionOf(/** @type {any} */ node, /** @type {string} */ v) {
  const pid = node?.extensions?.display?.custom?.['relate-examples']?.caption;
  const p = typeof pid === 'string' ? node.properties?.[pid] : null;
  return p ? `toString(${v}.${q(nameOf(pid, p), 'a caption property')})` : null;
}

/**
 * What a holder is to a statement: how to match one, the variable and the identifying expression.
 * A node: `MATCH (n:L)`. A relationship: `MATCH (a)-[r:T]->(b)`, identified by its two ends.
 * @param {any} doc @param {'node'|'relationship'} kind @param {string} hid @param {any} h
 */
function holderOf(doc, kind, hid, h) {
  if (kind === 'node') {
    const label = labelOf(h);
    return { var: 'n', match: `MATCH (n:${q(label, 'a label')})`, id: idOf(h, 'n'), name: captionOf(h, 'n'), noun: label, element: `node:${hid}` };
  }
  const from = doc.nodes?.[h.from?.node];
  const to = doc.nodes?.[h.to?.node];
  if (!from || !to) throw new ConformanceError(`relationship ${hid}: an end names a node the document does not have`);
  return {
    var: 'r',
    match: `MATCH (a)-[r:${q(h.type, 'a relationship type')}]->(b)`,
    id: `${idOf(from, 'a')} + ' -> ' + ${idOf(to, 'b')}`,
    name: captionOf(from, 'a') && captionOf(to, 'b') ? `${captionOf(from, 'a')} + ' -> ' + ${captionOf(to, 'b')}` : null,
    noun: h.type,
    element: `relationship:${hid}`,
  };
}

/**
 * @param {string} id @param {string} element @param {string} kind @param {string} says
 * @param {string} body statements up to the one whose rows are violations
 * @param {string} idExpr @param {string} detail @param {Record<string, any>} [params]
 * @param {string | null} [nameExpr] the violating node's caption, when its type has one
 * @returns {Check}
 */
function make(id, element, kind, says, body, idExpr, detail, params = {}, nameExpr = null) {
  return {
    id, element, kind, says,
    count: { text: `${body}\nRETURN count(*) AS violations`, params },
    list: { text: `${body}\nRETURN ${idExpr} AS id, ${nameExpr ? `${nameExpr} AS name, ` : ''}${detail} AS detail\nORDER BY id\nLIMIT $limit`, params: { ...params, limit: 5 } },
  };
}

/** How a range compares a property's values, by the property's type, or {skip}. @param {any} p */
function rangeTest(p) {
  const t = String(p?.type ?? '');
  if (t === 'INTEGER' || t === 'FLOAT') return { typed: (/** @type {string} */ r) => `(${r} IS :: INTEGER OR ${r} IS :: FLOAT)`, value: (/** @type {string} */ r) => r, bound: (/** @type {string} */ b) => b, numeric: true };
  if (t === 'DATE') return { typed: (/** @type {string} */ r) => `${r} IS :: DATE`, value: (/** @type {string} */ r) => r, bound: (/** @type {string} */ b) => `date(${b})`, numeric: false };
  if (t === 'ZONED DATETIME') return { typed: (/** @type {string} */ r) => `${r} IS :: ZONED DATETIME`, value: (/** @type {string} */ r) => r, bound: (/** @type {string} */ b) => `datetime(${b})`, numeric: false };
  if (t === 'LOCAL DATETIME') return { typed: (/** @type {string} */ r) => `${r} IS :: LOCAL DATETIME`, value: (/** @type {string} */ r) => r, bound: (/** @type {string} */ b) => `localdatetime(${b})`, numeric: false };
  if (/^LIST<.+>$/.test(t)) return { typed: (/** @type {string} */ r) => `${r} IS :: LIST<ANY>`, value: (/** @type {string} */ r) => `size(${r})`, bound: (/** @type {string} */ b) => b, numeric: true };
  return { skip: `a range of ${t || 'an untyped property'} has no order to check` };
}

/** The document's ranges, by element (extensions.custom.relate-examples.ranges). @param {any} doc @returns {Map<string, any>} */
function rangesOf(doc) {
  const list = doc?.extensions?.custom?.['relate-examples']?.ranges;
  /** @type {Map<string, any>} */ const out = new Map();
  for (const r of Array.isArray(list) ? list : []) {
    if (typeof r?.element !== 'string') throw new ConformanceError(`a range names no element: ${JSON.stringify(r)}`);
    if (out.has(r.element)) throw new ConformanceError(`two ranges for ${r.element}`);
    out.set(r.element, r);
  }
  return out;
}

/**
 * Every check the document implies, and what it says that cannot be checked.
 * @param {any} doc
 * @returns {{checks: Check[], skipped: Skip[]}}
 */
export function plan(doc) {
  /** @type {Check[]} */ const out = [];
  /** @type {Skip[]} */ const skips = [];
  const ranges = rangesOf(doc);
  /** @type {Set<string>} */ const ranged = new Set();
  /** @type {Array<['node'|'relationship', string, any]>} */
  const holders = [
    .../** @type {Array<['node', string, any]>} */ (Object.entries(doc.nodes ?? {}).map(([id, h]) => ['node', id, h])),
    .../** @type {Array<['relationship', string, any]>} */ (Object.entries(doc.relationships ?? {}).map(([id, h]) => ['relationship', id, h])),
  ];
  for (const [kind, hid, h] of holders) {
    const H = holderOf(doc, kind, hid, h);
    const v = H.var;
    const props = h.properties ?? {};
    const col = (/** @type {string} */ pid) => {
      if (!props[pid]) throw new ConformanceError(`${H.element}: a constraint names ${pid}, which is not a property`);
      return `${v}.${q(nameOf(pid, props[pid]), 'a property')}`;
    };
    const where = (/** @type {string} */ cond) => `${H.match}\nWHERE ${cond}`;

    // declared types, one-of values and patterns, per property
    for (const [pid, p] of Object.entries(props)) {
      const ref = col(pid);
      const element = `property:${hid}.${pid}`;
      const label = `${H.noun}.${nameOf(pid, p)}`;
      const t = TYPE_TEXT(p);
      if ('skip' in t) skips.push({ element, kind: 'type', reason: t.skip });
      else out.push(make(`${element}#type`, element, 'type', `${label} is ${t.text.replace(/^VECTOR<FLOAT32>\((\d+)\)$/, 'a VECTOR<FLOAT32>($1)')}`, where(`${ref} IS NOT NULL AND NOT (${ref} IS :: ${t.text})`), H.id, `valueType(${ref})`, {}, H.name));
      if (p.one_of !== undefined) {
        if (!Array.isArray(p.one_of) || p.one_of.some((/** @type {any} */ x) => typeof x !== 'string')) throw new ConformanceError(`${element}: one_of is not a list of strings`);
        const list = String(p.type).startsWith('LIST<');
        // toString() refuses a list (NOTES P15): a list where a scalar belongs is a violation, shown by its type
        const bad = list ? `any(x IN ${ref} WHERE NOT toString(x) IN $values)` : `CASE WHEN ${ref} IS :: LIST<ANY> THEN true ELSE NOT toString(${ref}) IN $values END`;
        const shown = list ? `[x IN ${ref} WHERE NOT toString(x) IN $values]` : `CASE WHEN ${ref} IS :: LIST<ANY> THEN valueType(${ref}) ELSE toString(${ref}) END`;
        out.push(make(`${element}#one_of`, element, 'one_of', `${label} is one of: ${p.one_of.join(', ')}`, where(`${ref} IS NOT NULL AND ${bad}`), H.id, shown, { values: p.one_of }, H.name));
      }
      if (p.pattern !== undefined) {
        if (typeof p.pattern !== 'string' || p.pattern === '') throw new ConformanceError(`${element}: pattern is not a non-empty string`);
        const regex = `(?s).*(?:${p.pattern}).*`;
        if (String(p.type).startsWith('LIST<')) {
          out.push(make(`${element}#pattern`, element, 'pattern', `every item of ${label} matches ${p.pattern}`, where(`${ref} IS NOT NULL AND any(x IN ${ref} WHERE x IS :: STRING AND NOT x =~ $regex)`), H.id, `[x IN ${ref} WHERE x IS :: STRING AND NOT x =~ $regex]`, { regex }, H.name));
        } else {
          out.push(make(`${element}#pattern`, element, 'pattern', `${label} matches ${p.pattern}`, where(`${ref} IS NOT NULL AND CASE WHEN ${ref} IS :: STRING THEN NOT ${ref} =~ $regex ELSE true END`), H.id, `CASE WHEN ${ref} IS :: STRING THEN ${ref} ELSE valueType(${ref}) END`, { regex }, H.name));
        }
      }
      const range = ranges.get(element);
      if (range) {
        ranged.add(element);
        const rt = rangeTest(p);
        if ('skip' in rt) skips.push({ element, kind: 'range', reason: /** @type {string} */ (rt.skip) });
        else {
          const has = (/** @type {any} */ x) => x !== undefined && x !== null;
          if (!has(range.min) && !has(range.max)) throw new ConformanceError(`${element}: a range sets neither min nor max`);
          for (const b of [range.min, range.max]) {
            if (has(b) && (rt.numeric ? !(typeof b === 'number' && Number.isFinite(b)) : typeof b !== 'string')) throw new ConformanceError(`${element}: a range bound ${JSON.stringify(b)} is not a ${rt.numeric ? 'number' : 'date written as text'}`);
          }
          /** @type {Record<string, any>} */ const params = {};
          const v = /** @type {(r: string) => string} */ (rt.value)(ref);
          const bnd = /** @type {(b: string) => string} */ (rt.bound);
          /** @type {string[]} */ const breach = [];
          if (has(range.min)) { params.min = range.min; breach.push(`${v} < ${bnd('$min')}`); }
          if (has(range.max)) { params.max = range.max; breach.push(`${v} > ${bnd('$max')}`); }
          const typed = `${ref} IS NOT NULL AND ${/** @type {(r: string) => string} */ (rt.typed)(ref)}`;
          const list = String(p.type).startsWith('LIST<');
          // a bound as a reader writes it: 2,870,000, but a year as 1994
          const year = /year/i.test(nameOf(pid, p)) || /year/i.test(String(range.unit ?? ''));
          const w = (/** @type {any} */ x) => (typeof x === 'number' && !year ? new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 }).format(x) : String(x));
          const span = has(range.min) && has(range.max) ? `from ${w(range.min)} to ${w(range.max)}` : has(range.min) ? `at least ${w(range.min)}` : `at most ${w(range.max)}`;
          const says = list ? `${label} holds ${span} items` : `${label} is ${span}${range.unit ? ` (${range.unit})` : ''}`;
          const c = make(`${element}#range`, element, 'range', says, where(`${typed} AND (${breach.join(' OR ')})`), H.id, list ? `toString(size(${ref})) + ' items'` : `toString(${ref})`, params, H.name);
          c.extent = { text: `${H.match}\nWHERE ${typed}\nRETURN min(${v}) AS least, max(${v}) AS most${has(range.min) ? `, min(${v}) = ${bnd('$min')} AS atMin` : ''}${has(range.max) ? `, max(${v}) = ${bnd('$max')} AS atMax` : ''}`, params };
          c.bounds = { min: has(range.min) ? range.min : null, max: has(range.max) ? range.max : null };
          out.push(c);
        }
      }
    }

    // constraints
    for (const c of constraintsOf(h)) {
      const element = `constraint:${hid}.${c.id}`;
      const names = c.properties.map((pid) => nameOf(pid, props[pid]));
      const refs = c.properties.map(col);
      const of = names.join(', ');
      if (c.type === 'EXISTS') {
        if (refs.length !== 1) throw new ConformanceError(`${element}: EXISTS covers ${refs.length} properties`);
        out.push(make(`${element}#EXISTS`, element, 'EXISTS', `every ${H.noun} has ${of}`, where(`${refs[0]} IS NULL`), H.id, 'null', {}, H.name));
      } else if (c.type === 'KEY' || c.type === 'UNIQUE') {
        if (c.type === 'KEY') {
          out.push(make(`${element}#key-present`, element, 'KEY', `every ${H.noun} has ${of}`, where(refs.map((r) => `${r} IS NULL`).join(' OR ')), H.id, 'null', {}, H.name));
        }
        const cols = refs.map((r, i) => `${r} AS k${i}`).join(', ');
        const notNull = refs.map((_, i) => `k${i} IS NOT NULL`).join(' AND ');
        const shown = refs.map((_, i) => `toString(k${i})`).join(" + ', ' + ");
        out.push(make(`${element}#${c.type === 'KEY' ? 'key-unique' : 'UNIQUE'}`, element, c.type, `no two ${H.noun} share ${of}`, `${H.match}\nWITH ${cols}, count(*) AS c\nWHERE ${notNull} AND c > 1`, shown, "toString(c) + ' share it'"));
      } else if (c.type === 'PROPERTY_TYPE') {
        skips.push({ element, kind: c.type, reason: "the property's own type check says the same" });
      } else {
        skips.push({ element, kind: c.type, reason: `${c.type} constraints are not checked` });
      }
    }

    // relationships: the ends' labels and counts
    if (kind === 'relationship') {
      const from = doc.nodes[h.from.node];
      const to = doc.nodes[h.to.node];
      const lf = q(labelOf(from), 'a label');
      const lt = q(labelOf(to), 'a label');
      out.push(make(`${H.element}#ends`, H.element, 'ends', `every ${h.type} runs from :${labelOf(from)} to :${labelOf(to)}`, `${H.match}\nWHERE NOT a:${lf} OR NOT b:${lt}`, H.id, "'(' + reduce(s = '', l IN labels(a) | s + ':' + l) + ')-[]->(' + reduce(s = '', l IN labels(b) | s + ':' + l) + ')'", {}, H.name));
      for (const end of /** @type {Array<'from'|'to'>} */ (['from', 'to'])) {
        const b = bound(h[end]);
        if (!b) continue;
        const node = end === 'from' ? from : to;
        const label = labelOf(node);
        const pattern = end === 'from' ? `(x)-[r:${q(h.type, 'a relationship type')}]->()` : `(x)<-[r:${q(h.type, 'a relationship type')}]-()`;
        const element = `${H.element}.${end}`;
        const per = `MATCH (x:${q(label, 'a label')})\nOPTIONAL MATCH ${pattern}\nWITH x, count(r) AS n`;
        const c = make(`${element}#count`, element, 'count', `every ${label} has ${b.words} ${h.type} ${end === 'from' ? 'going out' : 'coming in'}`,
          `${per}\nWHERE ${b.breach}`, idOf(node, 'x'), 'toString(n)', b.params, captionOf(node, 'x'));
        const lo = 'count' in b.params ? '$count' : 'min' in b.params ? '$min' : null;
        const hi = 'count' in b.params ? '$count' : 'max' in b.params ? '$max' : null;
        c.extent = { text: `${per}\nRETURN min(n) AS least, max(n) AS most${lo ? `, min(n) = ${lo} AS atMin` : ''}${hi ? `, max(n) = ${hi} AS atMax` : ''}`, params: b.params };
        c.bounds = { min: lo ? b.params[lo.slice(1)] : null, max: hi ? b.params[hi.slice(1)] : null };
        out.push(c);
      }
    }
  }
  // a range the loop did not reach: an index's (a search score, never stored), or an element the document lacks
  for (const [element] of ranges) {
    if (ranged.has(element)) continue;
    if (element.startsWith('index:')) skips.push({ element, kind: 'range', reason: 'an index\'s range is of search scores, not of a stored value' });
    else throw new ConformanceError(`a range names ${element}, which is not a property of the document`);
  }
  return { checks: out, skipped: skips };
}

/**
 * The reverse of `one_of`: a value the document lists that no node or relationship holds. A list
 * is a promise about the data ("one of the 59 listed here"), so a stale or invented entry is a
 * violation, one per unused value. Kept apart from `plan` (and from KINDS): it asks that the store
 * has every listed value, not that it holds nothing else.
 * @param {any} doc
 * @returns {Check[]}
 */
export function coverage(doc) {
  /** @type {Check[]} */ const out = [];
  for (const [kind, hid, h] of /** @type {Array<['node'|'relationship', string, any]>} */ ([
    ...Object.entries(doc.nodes ?? {}).map(([id, x]) => ['node', id, x]),
    ...Object.entries(doc.relationships ?? {}).map(([id, x]) => ['relationship', id, x]),
  ])) {
    const H = holderOf(doc, kind, hid, h);
    for (const [pid, p] of Object.entries(h.properties ?? {})) {
      const values = /** @type {any} */ (p).one_of;
      if (values === undefined) continue;
      if (!Array.isArray(values) || values.some((/** @type {any} */ x) => typeof x !== 'string')) throw new ConformanceError(`property:${hid}.${pid}: one_of is not a list of strings`);
      const ref = `${H.var}.${q(nameOf(pid, p), 'a property')}`;
      const element = `property:${hid}.${pid}`;
      const body = `${H.match}\nWHERE ${ref} IS NOT NULL\nUNWIND CASE WHEN ${ref} IS :: LIST<ANY> THEN ${ref} ELSE [${ref}] END AS x\nWITH collect(DISTINCT toString(x)) AS seen\nUNWIND $values AS v\nWITH v, seen\nWHERE NOT v IN seen`;
      out.push(make(`${element}#one_of-used`, element, 'one_of', `every value ${H.noun}.${nameOf(pid, p)} lists occurs in the store`, body, 'v', "'listed, never stored'", { values }));
    }
  }
  return out;
}

/** @param {any} doc @returns {Check[]} */
export const checks = (doc) => plan(doc).checks;
/** @param {any} doc @returns {Skip[]} */
export const skipped = (doc) => plan(doc).skipped;

// ---- running them ----------------------------------------------------------------------------------

/**
 * @typedef {{least: any, most: any, atMin: boolean | null, atMax: boolean | null}} Extent
 * @typedef {{id: string, element: string, kind: string, says: string, violations: number|null,
 *            examples: Array<{id: string|null, name?: string|null, detail: string|null}>, error: string|null, extent?: Extent}} Result
 */

/** A detail as one short line. @param {any} v @returns {string|null} */
function line(v) {
  if (v === null || v === undefined) return null;
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > 80 ? `${s.slice(0, 77)}...` : s;
}

/**
 * Every check against a store. `exec(text, params)` runs one statement and gives its rows (an
 * array of objects by column name), now or as a promise. A statement the engine refuses gives a
 * result with `error` and `violations: null`; the others go on.
 * @param {Check[]} list
 * @param {(text: string, params: Record<string, any>) => any[] | Promise<any[]>} exec
 * @param {{examples?: number, onResult?: (r: Result) => void}} [opts]
 * @returns {Promise<Result[]>}
 */
export async function run(list, exec, opts = {}) {
  const limit = opts.examples ?? 5;
  /** @type {Result[]} */ const out = [];
  for (const c of list) {
    /** @type {Result} */
    const r = { id: c.id, element: c.element, kind: c.kind, says: c.says, violations: null, examples: [], error: null };
    try {
      const rows = await exec(c.count.text, c.count.params);
      r.violations = Number(rows[0]?.violations ?? 0);
      if (r.violations > 0 && limit > 0) {
        const listed = await exec(c.list.text, { ...c.list.params, limit });
        r.examples = listed.map((x) => ({ id: line(x.id), ...('name' in x ? { name: line(x.name) } : {}), detail: line(x.detail) }));
      }
      if (c.extent) {
        const e = (await exec(c.extent.text, c.extent.params))[0] ?? {};
        r.extent = { least: e.least ?? null, most: e.most ?? null, atMin: e.atMin ?? null, atMax: e.atMax ?? null };
      }
    } catch (e) {
      r.violations = null;
      r.error = String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
    }
    out.push(r);
    opts.onResult?.(r);
  }
  return out;
}

/**
 * Counts of a run: checks, those that hold, those broken, those the engine refused; per kind too.
 * @param {Result[]} results
 */
export function summary(results) {
  const of = (/** @type {Result[]} */ rs) => ({
    checks: rs.length,
    held: rs.filter((r) => r.violations === 0).length,
    broken: rs.filter((r) => (r.violations ?? 0) > 0).length,
    errors: rs.filter((r) => r.error !== null).length,
  });
  /** @type {Record<string, ReturnType<typeof of>>} */ const byKind = {};
  for (const k of KINDS) {
    const rs = results.filter((r) => r.kind === k);
    if (rs.length) byKind[k] = of(rs);
  }
  return { ...of(results), byKind };
}
