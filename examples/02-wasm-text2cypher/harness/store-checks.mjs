#!/usr/bin/env node
// @ts-check
/**
 * harness/store-checks.mjs: the companies store against its own document, on Relate's WASM build.
 * From the example's directory:
 *
 *   node harness/store-checks.mjs [--out DIR]          writes DIR/store-checks.txt (default: out/), and
 *                                                      DIR/store-checks.json (every result; not diffed),
 *                                                      which harness/checks.mjs compares the engine's with
 *
 *   1. every rule the document states that a store can break (web/conformance.js: types, EXISTS,
 *      KEY, one_of, patterns, ranges, relationship ends and their counts), checked on the loaded store;
 *      the store must break none of them; a range's or a count's extent printed under it
 *   1b. the numbers and examples the descriptions state (harness/fixtures/description-claims.json):
 *      each quoted from the document, each a query with its value; the store must give it
 *   2. every element the meaning layer names (guidance, vocabulary, ranges, cookbook) exists
 *   3. every cookbook query, run on the store: each must run, change nothing (P7) and return a row
 *   4. the engine behaviours the store, its checks and its cookbook depend on (NOTES P11 to P20),
 *      each on a fresh in-memory handle
 * A rule broken, a query that fails or a behaviour that changed prints `PIN: ...` on stderr, and the
 * run exits 1 after writing the report. Timings go to stderr only.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { coverage, plan, run, summary } from '../web/conformance.js';
import { lint } from '../web/lint.js';
import { buildStore, EX, openDocument, RELATE } from './companies.mjs';

let out = path.join(EX, 'out');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else throw new Error(`store-checks.mjs: unknown argument ${process.argv[i]}\nusage: node harness/store-checks.mjs [--out DIR]`);
}

let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: ${what}\n`);
};
const yes = (/** @type {boolean} */ b) => (b ? 'yes' : 'NO');
/** An engine message's first line, with the engine's generated names masked. */
const firstLine = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0].replace(/`constraint_[0-9a-f]+`/g, '`constraint_<generated>`');
/** A value as one short line of JSON. */
const shown = (/** @type {any} */ v) => {
  const s = JSON.stringify(v, (_, x) => (typeof x === 'string' && x.length > 70 ? `${x.slice(0, 67)}...` : x));
  return s.length > 300 ? `${s.slice(0, 297)}...` : s;
};

const { doc, file } = openDocument();
/** Every result of sections 1, for harness/checks.mjs (the engine's `checks` op must give the same). @type {any[]} */
const resultsJson = [];
const own = doc.extensions?.custom?.['relate-examples'] ?? {};
const L = [`# The companies store against ${path.relative(EX, file)} (harness/store-checks.mjs, Relate ${RELATE} WASM)`, ''];

const t0 = performance.now();
const store = await buildStore(doc, file);
process.stderr.write(`store-checks.mjs: store built in ${Math.round(performance.now() - t0)} ms\n`);
L.push(`the store: ${store.nodes} nodes, ${store.relationships} relationships, loaded by web/load.js from the document's tables`);

// ---- 1. the document's rules -------------------------------------------------------------------------

{
  L.push('', '## Every rule the document states, checked on the store (web/conformance.js)', '');
  const { checks, skipped } = plan(doc);
  const t1 = performance.now();
  const results = await run(checks, (text, params) => store.query(text, params), { examples: 3 });
  process.stderr.write(`store-checks.mjs: ${checks.length} checks in ${Math.round(performance.now() - t1)} ms\n`);
  const s = summary(results);
  resultsJson.push(...results);
  L.push(`${s.checks} checks: ${s.held} hold, ${s.broken} broken, ${s.errors} refused by the engine`);
  for (const [k, v] of Object.entries(s.byKind)) L.push(`  ${k.padEnd(9)} ${String(v.checks).padStart(3)} checks, ${v.held} hold, ${v.broken} broken, ${v.errors} refused`);
  L.push(`not checked (${skipped.length}): ${skipped.map((x) => `${x.element} ${x.kind} (${x.reason})`).join('; ') || 'nothing'}`);
  L.push('');
  for (const r of results) {
    const ok = r.violations === 0;
    if (!ok) pin(`the store breaks the document: ${r.id}: ${r.error ?? `${r.violations} violations`}`);
    L.push(`${ok ? 'holds ' : 'BROKEN'} ${r.id}: ${r.says}${ok ? '' : `: ${r.error ?? `${r.violations} violations`}`}`);
    if (r.extent) L.push(`    the store: ${r.extent.least === null ? 'no value' : `${r.extent.least} to ${r.extent.most}`}; the bounds it sets reached: ${[r.extent.atMin, r.extent.atMax].filter((x) => x !== null).map((x) => (x ? 'yes' : 'no')).join(', ')}`);
    for (const e of r.examples) L.push(`    ${e.id}${e.detail === null ? '' : `: ${e.detail}`}`);
  }
  // the reverse: every value a one_of lists occurs in the store
  const used = await run(coverage(doc), (text, params) => store.query(text, params), { examples: 3 });
  resultsJson.push(...used);
  const unused = used.filter((r) => r.violations !== 0);
  L.push('', `${used.length} one_of lists, each value of which must occur in the store: ${used.length - unused.length} complete, ${unused.length} not`);
  for (const r of unused) {
    pin(`the document lists values the store lacks: ${r.id}: ${r.error ?? `${r.violations} unused`}`);
    L.push(`UNUSED ${r.id}: ${r.error ?? `${r.violations} unused`}`);
    for (const e of r.examples) L.push(`    ${e.id}`);
  }
}

// ---- 1b. the numbers and named examples in the descriptions --------------------------------------------

{
  L.push('', '## The numbers and examples the descriptions state, each a query on the store (harness/fixtures/description-claims.json)', '');
  /** @type {Array<{quote: string, cypher: string, value: number}>} */
  const claims = JSON.parse(fs.readFileSync(path.join(EX, 'harness/fixtures/description-claims.json'), 'utf8'));
  const text = fs.readFileSync(file, 'utf8').replace(/\s+/g, ' ');
  let bad = 0;
  for (const c of claims) {
    /** @type {any} */ let got;
    try { got = store.query(c.cypher)[0]?.value; } catch (e) { got = `refused: ${firstLine(e)}`; }
    const quoted = text.includes(c.quote);
    const ok = quoted && got === c.value;
    if (!ok) {
      bad++;
      pin(`a description claim: ${JSON.stringify(c.quote)}: ${quoted ? `the store has ${shown(got)}, the claim ${c.value}` : 'the document no longer says it'}`);
    }
    L.push(`${ok ? 'holds ' : 'BROKEN'} ${shown(c.quote)} = ${c.value}${ok ? '' : `: the store has ${shown(got)}${quoted ? '' : '; the document no longer says it'}`}`);
  }
  L.push('', `${claims.length} claims, ${claims.length - bad} hold`);
}

// ---- 2. the elements the meaning layer names ---------------------------------------------------------

/** @param {string} ref @returns {boolean} the element exists in the document */
function resolves(ref) {
  const m = /^(node|relationship|property|index):([a-z0-9-]+)(?:\.([a-z0-9-]+))?$/.exec(ref);
  if (!m) return false;
  const [, kind, a, b] = m;
  if (kind === 'node') return !b && !!doc.nodes?.[a];
  if (kind === 'relationship') return !b && !!doc.relationships?.[a];
  if (kind === 'property') return !!b && !!(doc.nodes?.[a] ?? doc.relationships?.[a])?.properties?.[b];
  return !!b && !!doc.nodes?.[a]?.extensions?.indexes?.[b];
}

{
  L.push('', '## Every element the guidance, vocabulary, ranges and cookbook name', '');
  /** @type {Array<[string, string[]]>} */
  const named = [
    ['guidance', (own.guidance ?? []).flatMap((/** @type {any} */ g) => g.elements ?? [])],
    ['vocabulary', (own.vocabulary ?? []).flatMap((/** @type {any} */ v) => [v.element, ...(v.elements ?? [])].filter(Boolean))],
    ['ranges', (own.ranges ?? []).map((/** @type {any} */ r) => r.element)],
    ['cookbook', (own.cookbook ?? []).flatMap((/** @type {any} */ c) => c.uses ?? [])],
  ];
  for (const [layer, refs] of named) {
    const bad = refs.filter((r) => !resolves(r));
    if (bad.length) pin(`${layer} names elements the document lacks: ${bad.join(', ')}`);
    L.push(`${layer.padEnd(10)} ${String(refs.length).padStart(3)} references to ${new Set(refs).size} elements; all exist: ${yes(!bad.length)}${bad.length ? ` (not: ${bad.join(', ')})` : ''}`);
  }
  /** @param {any[]} xs */
  const dup = (xs) => xs.map((x) => x.id).filter((id, i, a) => a.indexOf(id) !== i);
  const d = [...dup(own.guidance ?? []), ...dup(own.cookbook ?? [])];
  if (d.length) pin(`guidance or cookbook ids repeat: ${d.join(', ')}`);
  L.push(`guidance and cookbook ids are unique: ${yes(!d.length)}`);
}

{
  // a pattern written into a guidance rule or a description must pass the linter the page runs
  const PATTERN = /\([^()]*\)\s*-\s*\[[^\]]*\]\s*(?:->|<-|-)\s*\([^()]*\)/g;
  /** @type {Array<[string, string]>} */
  const texts = [
    ...(own.guidance ?? []).map((/** @type {any} */ g) => [`guidance ${g.id}`, String(g.rule ?? '')]),
    ...Object.entries(doc.nodes ?? {}).map(([id, n]) => [`node ${id}`, String(/** @type {any} */ (n).description ?? '')]),
    ...Object.entries(doc.relationships ?? {}).map(([id, r]) => [`relationship ${id}`, String(/** @type {any} */ (r).description ?? '')]),
  ];
  let n = 0;
  let refused = 0;
  for (const [where, t] of texts) {
    for (const m of t.replace(/\s+/g, ' ').match(PATTERN) ?? []) {
      n++;
      const issues = lint(`MATCH ${m} RETURN 1`, doc).map((f) => `${f.rule}: ${f.message}`);
      if (issues.length) refused++;
      if (issues.length) pin(`${where} teaches ${m}, which the linter flags: ${issues.join('; ')}`);
    }
  }
  L.push('', `${n} relationship patterns written in guidance and descriptions all pass the linter (web/lint.js): ${yes(!refused)}`);
}

// ---- 3. the cookbook ----------------------------------------------------------------------------------

/**
 * Where each cookbook parameter's value comes from. A vector parameter is a stored chunk's own vector:
 * the run has no embedding model (README, "Testing"), and a stored vector must find its own chunk first.
 * @type {Record<string, {says: string, cypher: string, top?: string}>}
 */
const PARAMETERS = {
  search_vector: {
    says: "the stored embedding of the first chunk (by id) of an article that mentions Tesla and says 'robotaxi'",
    cypher: "MATCH (:Organization {name: 'Tesla'})<-[:MENTIONS]-(:Article)-[:HAS_CHUNK]->(c:Chunk) WHERE toLower(c.text) CONTAINS 'robotaxi' RETURN c.id AS id, c.text AS text, c.embedding AS value ORDER BY id LIMIT 1",
    top: 'passage',
  },
};

{
  L.push('', '## The cookbook: every worked query, run on the store', '');
  for (const c of own.cookbook ?? []) {
    /** @type {Record<string, any>} */
    const params = {};
    /** @type {string[]} */
    const notes = [];
    let top = null;
    for (const name of c.parameters ?? []) {
      const p = PARAMETERS[name];
      if (!p) { pin(`cookbook ${c.id}: no value for its parameter $${name} (add it to PARAMETERS)`); continue; }
      const row = store.query(p.cypher)[0];
      if (!row) { pin(`cookbook ${c.id}: the value of $${name} is not in the store`); continue; }
      params[name] = row.value?.values ?? row.value;
      notes.push(`$${name}: ${p.says} (${row.id})`);
      if (p.top) top = { column: p.top, text: row.text };
    }
    let rows = [];
    let error = null;
    let moved = [];
    try {
      const r = rw.exec(store.db, c.cypher, params);
      rows = r.rows;
      moved = Object.entries(r.stats ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0).map(([k, v]) => `${k} ${v}`);
    } catch (e) {
      error = firstLine(e);
    }
    // the linter the page runs must accept what the cookbook teaches
    const issues = lint(c.cypher, doc).map((f) => `${f.rule}: ${f.message}`);
    const ok = !error && rows.length > 0 && !moved.length && !issues.length;
    if (!ok) pin(`cookbook ${c.id}: ${error ?? (moved.length ? `it wrote (${moved.join(', ')})` : issues.length ? `the linter flags it: ${issues.join('; ')}` : 'no rows')}`);
    L.push(`${ok ? 'ok' : 'FAILED'}  ${c.id}: ${c.question}`);
    for (const n of notes) L.push(`    ${n}`);
    if (issues.length) L.push(`    the linter flags it: ${issues.join('; ')}`);
    if (error) { L.push(`    refused: ${error}`); continue; }
    L.push(`    ${rows.length} row${rows.length === 1 ? '' : 's'}; columns ${Object.keys(rows[0] ?? {}).join(', ') || '(none)'}; the store unchanged: ${yes(!moved.length)}`);
    for (const r of rows.slice(0, 3)) L.push(`    ${shown(r)}`);
    if (top) {
      const first = rows[0]?.[top.column] === top.text;
      if (!first) pin(`cookbook ${c.id}: the stored vector does not find its own chunk first`);
      L.push(`    the first row is the chunk the vector came from: ${yes(first)}`);
    }
  }
}
store.free();

// ---- 4. the engine behaviours (NOTES.md rows) ---------------------------------------------------------

/** @typedef {{row: string, what: string, run: (q: (s: string, p?: any) => string) => string, want: string}} Probe */

const fresh = async () => {
  const R = await rw.loadNode(RELATE);
  const db = new R.RelateDb();
  /** One statement: its rows as JSON and the stats it moved, or the engine's error. */
  const q = (/** @type {string} */ s, /** @type {any} */ p) => {
    try {
      const r = rw.exec(db, s, p);
      const moved = Object.entries(r.stats ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0).map(([k, v]) => `${k} ${v}`);
      return `${JSON.stringify(r.rows)}${moved.length ? ` (${moved.join(', ')})` : ''}`;
    } catch (e) {
      return `refused: ${firstLine(e)}`;
    }
  };
  return { db, q };
};

/** @type {Probe[]} */
const PROBES = [
  {
    row: 'P11', what: 'typed values from JSON parameters: date(), datetime(), point() of a map with integral numbers, vector(), toFloat(), a list of strings; null converts to null',
    run: (q) => [
      q('RETURN valueType(date($d)) AS d, valueType(datetime($t)) AS t, valueType(point($p)) AS p, point($p).srid AS srid, valueType(vector($v, 3, FLOAT32)) AS v, valueType(toFloat($f)) AS f, valueType($l) AS l',
        { d: '2020-02-29', t: '2020-01-01T10:00:00Z', p: { latitude: 45, longitude: 8, crs: 'wgs-84' }, v: [1, 0.5, 0.25], f: 2, l: ['a', 'b'] }),
      q('RETURN date(null) AS d, datetime(null) AS t, point(null) AS p, vector(null, 2, FLOAT32) AS v'),
    ].join(' | '),
    want: '[{"d":"DATE NOT NULL","t":"ZONED DATETIME NOT NULL","p":"POINT NOT NULL","srid":4326,"v":"VECTOR<FLOAT32 NOT NULL>(3) NOT NULL","f":"FLOAT NOT NULL","l":"LIST<STRING NOT NULL> NOT NULL"}] | [{"d":null,"t":null,"p":null,"v":null}]',
  },
  {
    row: 'P12', what: 'a constraint the graph type already carries: the same type is refused, IF NOT EXISTS makes it a no-op that creates nothing, another type conflicts; for a relationship, IF NOT EXISTS on a NOT NULL property is a no-op, on another property it is refused, and the graph type requires the NOT NULL one',
    run: (q) => [
      q('ALTER CURRENT GRAPH TYPE SET { (:A => {d :: DATE NOT NULL, s :: STRING}), (:A =>)-[:T => {w :: FLOAT NOT NULL, v :: STRING}]->(:A =>) }'),
      q('CREATE CONSTRAINT c FOR (n:A) REQUIRE n.d IS :: DATE'),
      q('CREATE CONSTRAINT c IF NOT EXISTS FOR (n:A) REQUIRE n.d IS :: DATE'),
      q("SHOW CONSTRAINTS YIELD name WHERE name = 'c' RETURN count(*) AS named"),
      q('CREATE CONSTRAINT c FOR (n:A) REQUIRE n.d IS :: STRING'),
      q('CREATE CONSTRAINT x IF NOT EXISTS FOR ()-[r:T]-() REQUIRE r.w IS NOT NULL'),
      q('CREATE CONSTRAINT y FOR ()-[r:T]-() REQUIRE r.v IS NOT NULL'),
      q("CREATE (a:A {d: date('2020-01-01')}), (b:A {d: date('2020-01-02')}) CREATE (a)-[:T {v: 'q'}]->(b)"),
    ].join(' | '),
    want: '[] (constraints_added 8) | refused: semantic error: EquivalentConstraintAlreadyExists | [] | [{"named":0}] | refused: semantic error: ConstraintConflict | [] | refused: IncompatibleGraphTypeDependence: dependent constraints are managed by the graph type | refused: semantic error: ConstraintValidationFailed: `constraint_<generated>` requires properties',
  },
  {
    row: 'P13', what: 'SHOW CURRENT GRAPH TYPE: node types by bare label, properties by their back-ticked text (so foundingDatePrecision before foundingDate), then KEY and UNIQUE items by label, each label\'s ordered by their properties (here the UNIQUE is created first and listed second)',
    run: (q) => {
      q('ALTER CURRENT GRAPH TYPE SET { (:`AB` => {x :: STRING}), (:`A` => {foundingDate :: DATE, foundingDatePrecision :: INTEGER, k :: STRING, u :: STRING}), (:`A_` => {x :: STRING}) }');
      q('CREATE CONSTRAINT zz_key FOR (n:A_) REQUIRE n.x IS KEY');
      q('CREATE CONSTRAINT aa_uniq FOR (n:A) REQUIRE n.u IS UNIQUE');
      q('CREATE CONSTRAINT mm_key FOR (n:A) REQUIRE n.k IS KEY');
      return q('SHOW CURRENT GRAPH TYPE YIELD specification RETURN specification AS s').replaceAll('\\n', ' ');
    },
    want: '[{"s":"{   (:`A` => {`foundingDatePrecision` :: INTEGER, `foundingDate` :: DATE, `k` :: STRING, `u` :: STRING}),   (:`AB` => {`x` :: STRING}),   (:`A_` => {`x` :: STRING}),   CONSTRAINT `mm_key` FOR (`n`:`A` =>) REQUIRE (`n`.`k`) IS KEY,   CONSTRAINT `aa_uniq` FOR (`n`:`A` =>) REQUIRE (`n`.`u`) IS UNIQUE,   CONSTRAINT `zz_key` FOR (`n`:`A_` =>) REQUIRE (`n`.`x`) IS KEY }"}]',
  },
  {
    row: 'P14', what: 'a KEY owns a RANGE index of its own name; a RANGE index on the same property is skipped without a word under IF NOT EXISTS and refused without it',
    run: (q) => [
      q('CREATE CONSTRAINT a_k_key FOR (n:A) REQUIRE n.k IS KEY'),
      q("SHOW INDEXES YIELD name, type, owningConstraint WHERE type = 'RANGE' RETURN name, owningConstraint"),
      q('CREATE RANGE INDEX a_k_range IF NOT EXISTS FOR (n:A) ON (n.k)'),
      q("SHOW INDEXES YIELD name WHERE name = 'a_k_range' RETURN count(*) AS named"),
      q('CREATE RANGE INDEX a_k_range FOR (n:A) ON (n.k)'),
    ].join(' | '),
    want: '[] (constraints_added 1) | [{"name":"a_k_key","owningConstraint":"a_k_key"}] | [] | [{"named":0}] | refused: semantic error: EquivalentSchemaRuleAlreadyExists',
  },
  {
    row: 'P15', what: 'toString(): a list is refused; a vector, a float, a datetime and a point print as the engine writes them',
    run: (q) => [
      q("RETURN toString(['a', 'b']) AS x"),
      q('RETURN toString([1, 2]) AS x'),
      q("RETURN toString(vector([0.1, 0.2], 2, FLOAT32)) AS v, toString(0.1 + 1e-15) AS f, toString(datetime('2020-01-01T00:00:00.500Z')) AS t, toString(point({latitude: 45, longitude: 8.5})) AS p, toString(null) AS n"),
    ].join(' | '),
    want: 'refused: syntax error: InvalidArgumentValue: toString() | refused: syntax error: InvalidArgumentValue: toString() | [{"v":"vector([0.10000000149011612, 0.20000000298023224], 2, FLOAT32)","f":"0.100000000000001","t":"2020-01-01T00:00:00.5Z","p":"point({x: 8.5, y: 45.0, crs: \'wgs-84\'})","n":null}]',
  },
  {
    row: 'P16', what: 'labels(n) lists labels in the order they were added, not sorted',
    run: (q) => q('CREATE (n:B:A:Zed) SET n:Aa RETURN labels(n) AS l'),
    want: '[{"l":["B","A","Zed","Aa"]}] (nodes_created 1, labels_added 4)',
  },
  {
    row: 'P17', what: 'an UNWIND batch in which one row\'s MATCH finds no node is no error: the other rows are written, and only the stats tell',
    run: (q) => {
      q("CREATE (:N {k: '1'}), (:N {k: '2'})");
      return q('UNWIND $rows AS r MATCH (a:N {k: r.f}), (b:N {k: r.t}) CREATE (a)-[:R]->(b)', { rows: [{ f: '1', t: '2' }, { f: '1', t: 'none' }] });
    },
    want: '[] (relationships_created 1)',
  },
  {
    row: 'P18', what: 'value-type predicates: IS :: is true for null; FLOAT is strict; LIST<STRING>, LIST<ANY> and VECTOR<FLOAT32>(n) test the value and the dimension; FLOAT32 alone does not parse; UUID is never true of a string, and DATETIME means ZONED DATETIME',
    run: (q) => [
      q("RETURN null IS :: DATE AS nul, 2 IS :: FLOAT AS int_float, valueType(2) AS t, [1, 2] IS :: LIST<STRING> AS ints, ['a'] IS :: LIST<STRING> AS strs, [1] IS :: LIST<ANY> AS any, vector([1, 2], 2, FLOAT32) IS :: VECTOR<FLOAT32>(2) AS v2, vector([1, 2], 2, FLOAT32) IS :: VECTOR<FLOAT32>(3) AS v3, [1.0, 2.0] IS :: VECTOR<FLOAT32>(2) AS plain, valueType(vector([1, 2], 2, FLOAT32)) AS vt, 'x' IS :: UUID AS uuid, datetime('2020-01-01T00:00:00Z') IS :: DATETIME AS dt"),
      q('RETURN 1 IS :: FLOAT32 AS x').split(',')[0],
    ].join(' | '),
    want: '[{"nul":true,"int_float":false,"t":"INTEGER NOT NULL","ints":false,"strs":true,"any":true,"v2":true,"v3":false,"plain":false,"vt":"VECTOR<FLOAT32 NOT NULL>(2) NOT NULL","uuid":false,"dt":true}] | refused: syntax error: parse error: Invalid input \'FLOAT32\'',
  },
  {
    row: 'P19', what: '=~ matches the whole string and . does not cross a line end, so a search is (?s).*(?:p).*; a non-string operand and an invalid pattern are refused',
    run: (q) => [
      q("RETURN 'xy' =~ 'x' AS whole, 'a\\nb' =~ '.*b' AS dot, 'a\\nb' =~ '(?s).*(?:b).*' AS search, 'xa' =~ '(?s).*(?:^a).*' AS anchored"),
      q("WITH [1] AS l UNWIND l AS x RETURN x =~ 'a' AS r"),
      q("RETURN 'x' =~ '[' AS r"),
    ].join(' | '),
    want: '[{"whole":false,"dot":false,"search":true,"anchored":false}] | refused: type error: InvalidArgumentType: the regex operator requires string operands | refused: semantic error: invalid regular expression',
  },
  {
    row: 'P39', what: 'what a range compares: a FLOAT with an INTEGER parameter by value, a DATE and a ZONED DATETIME with date() and datetime() of their text, a string with a number is null (no violation), null IS :: INTEGER is true; min() of DATEs compared with date($x), and min() of nothing is null',
    run: (q) => [
      q("RETURN 2000000.0 < $i AS f_lt_i, 2000000.0 = $i AS f_eq_i, date('1477-01-01') = date($d) AS d_eq, datetime('2000-02-25T05:20:00Z') = datetime($t) AS t_eq, 'x' < $i AS s_lt_n, null IS :: INTEGER AS null_int",
        { i: 2000000, d: '1477-01-01', t: '2000-02-25T05:20:00Z' }),
      q("UNWIND [date('2020-01-02'), date('2019-05-01')] AS d WITH min(d) AS m RETURN m AS least, m = date($x) AS reached", { x: '2019-05-01' }),
      q('UNWIND [] AS d WITH min(d) AS m RETURN m AS least, m = $x AS reached', { x: 1 }),
    ].join(' | '),
    want: '[{"f_lt_i":false,"f_eq_i":true,"d_eq":true,"t_eq":true,"s_lt_n":null,"null_int":true}] | [{"least":"2019-05-01","reached":true}] | [{"least":null,"reached":null}]',
  },
  {
    row: 'P20', what: 'a vector SEARCH in a MATCH with a pattern ranks only the nodes the pattern reaches, not the whole index',
    run: (q) => {
      q("CREATE VECTOR INDEX v FOR (n:C) ON (n.e) OPTIONS {indexConfig: {`vector.dimensions`: 2, `vector.similarity_function`: 'cosine'}}");
      q('UNWIND range(0, 49) AS i CREATE (:C {i: i, e: vector([1.0, toFloat(i) / 1000.0], 2, FLOAT32)})');
      q('UNWIND range(50, 52) AS i CREATE (:H)-[:HAS]->(:C {i: i, e: vector([0.0, 1.0], 2, FLOAT32)})');
      return [
        q('MATCH (c:C) SEARCH c IN (VECTOR INDEX v FOR $q LIMIT 2) SCORE AS s RETURN c.i AS i, s ORDER BY i', { q: [1, 0] }),
        q('MATCH (:H)-[:HAS]->(c:C) SEARCH c IN (VECTOR INDEX v FOR $q LIMIT 2) SCORE AS s RETURN c.i AS i, s ORDER BY i', { q: [1, 0] }),
      ].join(' | ');
    },
    want: '[{"i":0,"s":1},{"i":1,"s":0.9999997615814209}] | [{"i":50,"s":0.5},{"i":51,"s":0.5}]',
  },
];

{
  L.push('', '## The engine behaviours the store, its checks and its cookbook depend on (NOTES.md)', '');
  for (const p of PROBES) {
    const { db, q } = await fresh();
    let got;
    try { got = p.run(q); } finally { db.free(); }
    const ok = got === p.want;
    if (!ok) pin(`${p.row} changed: ${got}`);
    L.push(`${ok ? 'ok' : 'CHANGED'}  ${p.row}  ${p.what}`, `      ${got}`);
  }
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'store-checks.txt'), `${L.join('\n')}\n`);
fs.writeFileSync(path.join(out, 'store-checks.json'), `${JSON.stringify({ results: resultsJson })}\n`);
process.stderr.write(`store-checks.mjs: wrote store-checks.txt${failed ? ' (with PIN failures)' : ''}\n`);
process.exitCode = failed ? 1 : 0;
