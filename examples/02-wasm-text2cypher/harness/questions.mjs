#!/usr/bin/env node
// @ts-check
/**
 * harness/questions.mjs: the scored questions (data/questions.json) and how an answer is judged
 * (web/score.js), on Relate's WASM build. From the example's directory:
 *
 *   node harness/questions.mjs [--out DIR] [--vectors FILE]
 *       writes DIR/questions.txt (byte-stable, for the diff) and DIR/questions-rows.json (every gold
 *       result, for a native twin and the page's tests); DIR defaults to out/
 *
 *   1. the file: its shape, the tags and how the questions spread across them, the suggested ones,
 *      and the cookbook kept apart (no question or gold query is a cookbook entry's)
 *   2. the elements: every reference resolves in the document, and each gold query uses exactly the
 *      elements it lists (labels, relationship types, the properties its variables read, indexes)
 *   3. every gold query on the store built from the document: the ontology check (web/validate.js)
 *      accepts it, it runs, writes nothing, aliases every column, returns plain values and a
 *      non-empty, non-trivial answer, gives the same rows twice, has an ORDER BY wherever it returns
 *      more than one row or has a LIMIT, and a final LIMIT does not cut through a tie on its first
 *      sort key; per question its row count, a digest of its rows and its first row
 *   4. web/score.js: edge cases on small results, every gold result against itself changed in ways
 *      that must and must not matter, and real queries on the store, each with its expected verdict
 *
 * $search_vector. A news question's gold query searches by the vector of its search_text, made with
 * all-MiniLM-L6-v2 in a browser tab, with the SEARCH in the MATCH of the pattern that restricts it,
 * so it ranks only the chunks that pattern reaches (NOTES P20). The run has no model (README, "Testing the model"), so by
 * default each news question uses a stand-in: the stored embedding of one chunk (STAND_INS below),
 * the chunk that the real vector of its search_text ranks first. The run checks that this chunk comes
 * first, and records the stand-in in questions-rows.json, so a twin can rebuild the parameter from
 * the store. --vectors FILE runs the real vectors instead, and then checks the same chunk still comes
 * first: FILE is data/embeddings.json's form ({model, vectors: {<sha256 of the text>: [384 numbers]}})
 * or a plain {"<search_text>": [384 numbers]}, the texts embedded in Chromium with the tab's
 * settings. questions.txt says which was used.
 *
 * The digest is the first 16 hex digits of the SHA-256 of JSON.stringify([columns, ...rows]), each
 * row an array of its values in column order (rows in gold's order; numbers as JavaScript prints
 * them). A broken check prints `PIN: ...` on stderr, and the run exits 1 after writing its files.
 * Timings go to stderr only.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { readCompare, score } from '../web/score.js';
import { validateCypher } from '../web/validate.js';
import { buildStore, EX, openDocument, RELATE } from './companies.mjs';

const QUESTIONS = path.join(EX, 'data/questions.json');

let out = path.join(EX, 'out');
/** @type {string | null} */
let vectorsFile = null;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else if (process.argv[i] === '--vectors') vectorsFile = path.resolve(process.argv[++i]);
  else throw new Error(`questions.mjs: unknown argument ${process.argv[i]}\nusage: node harness/questions.mjs [--out DIR] [--vectors FILE]`);
}

/**
 * The stand-in for $search_vector, per news question: a chunk whose stored embedding is used. Each is
 * the chunk that its search_text's real vector (all-MiniLM-L6-v2, the tab's q8 settings) ranks first
 * in the gold query; `column` is the gold column holding the passage.
 * @type {Record<string, {chunk: string, column: string}>}
 */
const STAND_INS = {
  'news-boeing-labour': { chunk: 'http://diffbot.com/entity/ART175385787:chunk:0', column: 'passage' },
  'news-toyota-rivals-batteries': { chunk: 'http://diffbot.com/entity/ART99611277:chunk:0', column: 'passage' },
};

let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: ${what}\n`);
};
const yes = (/** @type {boolean} */ b) => (b ? 'yes' : 'NO');
const firstLine = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
/** A value as one short line of JSON. */
const shown = (/** @type {any} */ v) => {
  const s = JSON.stringify(v, (_, x) => (typeof x === 'string' && x.length > 60 ? `${x.slice(0, 57)}...` : x));
  return s.length > 220 ? `${s.slice(0, 217)}...` : s;
};
/** @param {string} s */
const squash = (s) => s.replace(/\s+/g, ' ').trim();

const { doc, file } = openDocument();
const own = doc.extensions?.custom?.['relate-examples'] ?? {};
/** @type {{description: string, tags: Record<string, string>, questions: Array<Record<string, any>>}} */
const Q = JSON.parse(fs.readFileSync(QUESTIONS, 'utf8'));
const L = [`# The scored questions, ${path.relative(EX, QUESTIONS)} (harness/questions.mjs, Relate ${RELATE} WASM)`, ''];

// ---- 1. the file ----------------------------------------------------------------------------------------

const FIELDS = ['id', 'question', 'gold', 'search_text', 'elements', 'tags', 'needs', 'compare', 'suggested'];
const REQUIRED = FIELDS.filter((f) => f !== 'search_text');
const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const REF = /^(node|relationship|property|index):([a-z0-9-]+)(?:\.([a-z0-9-]+))?$/;

{
  L.push('## The file', '');
  const top = Object.keys(Q).filter((k) => !['description', 'tags', 'questions'].includes(k));
  if (top.length) pin(`questions.json: unknown top-level keys ${top.join(', ')}`);
  if (typeof Q.description !== 'string' || !Q.description) pin('questions.json: no description');
  if (!Q.tags || typeof Q.tags !== 'object' || Object.values(Q.tags).some((v) => typeof v !== 'string' || !v)) pin('questions.json: tags must map each tag to its meaning');
  if (!Array.isArray(Q.questions) || !Q.questions.length) throw new Error('questions.json: no questions');

  /** @type {string[]} */
  const bad = [];
  const ids = new Set();
  for (const q of Q.questions) {
    const id = String(q.id ?? '?');
    const say = (/** @type {string} */ m) => bad.push(`${id}: ${m}`);
    for (const k of Object.keys(q)) if (!FIELDS.includes(k)) say(`unknown field ${k}`);
    for (const k of REQUIRED) if (!(k in q)) say(`no ${k}`);
    if (!ID.test(id)) say('the id is not kebab-case');
    if (ids.has(id)) say('the id repeats');
    ids.add(id);
    if (typeof q.question !== 'string' || !/^\S.*[?.]$/.test(q.question) || q.question.includes('\n')) say('the question must be one line ending in ? or .');
    if (typeof q.gold !== 'string' || !q.gold.trim()) say('no gold query');
    const params = [...new Set([...String(q.gold).replace(/'[^']*'/g, "''").matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]))];
    const searches = params.includes('search_vector');
    if (params.some((p) => p !== 'search_vector')) say(`gold takes parameters other than $search_vector: ${params.join(', ')}`);
    if (searches !== ('search_text' in q)) say(searches ? 'gold uses $search_vector but has no search_text' : 'search_text without $search_vector in gold');
    if ('search_text' in q && (typeof q.search_text !== 'string' || !q.search_text.trim())) say('search_text must be text');
    if (searches && !STAND_INS[id]) say('no stand-in chunk for $search_vector (add it to STAND_INS)');
    if (!Array.isArray(q.elements) || !q.elements.length || q.elements.some((/** @type {any} */ e) => typeof e !== 'string')) say('elements must be a non-empty list of references');
    else if (new Set(q.elements).size !== q.elements.length) say('elements repeat');
    if (!Array.isArray(q.tags) || !q.tags.length) say('no tags');
    else {
      for (const t of q.tags) if (!Object.hasOwn(Q.tags ?? {}, t)) say(`tag ${t} is not in the glossary`);
      if (new Set(q.tags).size !== q.tags.length) say('tags repeat');
      if (q.tags.includes('control') && q.tags.some((/** @type {string} */ t) => t !== 'control' && t !== 'dialect')) say('a control has no other tag but dialect');
      if (q.tags.includes('dialect') && !q.tags.includes('control')) say('a dialect question is a control');
      if (q.tags.includes('control') !== (q.needs === 'nothing')) say("needs is 'nothing' exactly for a control");
    }
    if (typeof q.needs !== 'string' || !q.needs.trim() || q.needs.includes('\n')) say('needs must be one line');
    try { readCompare(q.compare); } catch (e) { say(firstLine(e)); }
    for (const k of ['order', 'extra_columns', 'distinct']) if (!(k in (q.compare ?? {}))) say(`compare.${k} is not stated`);
    if (typeof q.suggested !== 'boolean') say('suggested must be true or false');
  }
  for (const b of bad) pin(`questions.json: ${b}`);
  L.push(`${Q.questions.length} questions, each with every field it needs and nothing else: ${yes(!bad.length)}`);

  // the tags, and how the questions spread across them
  const used = Object.keys(Q.tags ?? {});
  L.push('', 'tag                questions  suggested  meaning');
  for (const t of used) {
    const n = Q.questions.filter((q) => q.tags?.includes(t)).length;
    const s = Q.questions.filter((q) => q.tags?.includes(t) && q.suggested).length;
    if (!n) pin(`questions.json: tag ${t} tests nothing`);
    else if (t !== 'control' && n < 2) pin(`questions.json: tag ${t} has one question; each trap needs two`);
    L.push(`${t.padEnd(18)} ${String(n).padStart(9)}  ${String(s).padStart(9)}  ${Q.tags[t]}`);
  }
  const controls = Q.questions.filter((q) => q.tags?.includes('control')).length;
  const dialect = Q.questions.filter((q) => q.tags?.includes('dialect')).length;
  L.push('', `controls: ${controls} of ${Q.questions.length}, ${dialect} of them resting on a rule of Relate's Cypher the shared instructions state; traps, questions that test something the schema and the instructions cannot say: ${Q.questions.length - controls}`);
  const suggested = Q.questions.filter((q) => q.suggested);
  if (suggested.length < 8 || suggested.length > 12) pin(`questions.json: ${suggested.length} suggested questions, where the page offers about ten`);
  L.push(`suggested (${suggested.length}): ${suggested.map((q) => `${q.id} [${q.tags.join(', ')}]`).join('; ')}`);

  // the cookbook is given to the model as examples, so no scored question may be one of its entries
  const cookbook = own.cookbook ?? [];
  const cq = new Set(cookbook.map((/** @type {any} */ c) => squash(String(c.question)).toLowerCase()));
  const cc = new Set(cookbook.map((/** @type {any} */ c) => squash(String(c.cypher))));
  const copied = Q.questions.filter((q) => cq.has(squash(String(q.question)).toLowerCase()) || cc.has(squash(String(q.gold))));
  for (const q of copied) pin(`questions.json: ${q.id} is a cookbook entry's question or query`);
  L.push(`no question or gold query is one of the cookbook's ${cookbook.length} entries: ${yes(!copied.length)}`);
}

// ---- 2. the elements --------------------------------------------------------------------------------

/** @param {Record<string, any>} entries @param {(e: any) => string} key */
const byDbName = (entries, key) => new Map(Object.entries(entries ?? {}).map(([id, e]) => [key(e), id]));
const nodeOfLabel = byDbName(doc.nodes, (n) => n.labels?.identifier);
const relOfType = byDbName(doc.relationships, (r) => r.type);
/** @type {Map<string, {node: string, id: string, properties: string[]}>} */
const indexOfName = new Map();
for (const [nid, n] of Object.entries(doc.nodes ?? {})) {
  for (const [xid, x] of Object.entries(/** @type {any} */ (n).extensions?.indexes ?? {})) indexOfName.set(x.name, { node: nid, id: xid, properties: x.properties ?? [] });
}
/** @param {string} holder @param {string} dbName @returns {string | undefined} the property id */
const propertyOf = (holder, dbName) => {
  const h = doc.nodes?.[holder] ?? doc.relationships?.[holder];
  return Object.entries(h?.properties ?? {}).find(([, p]) => /** @type {any} */ (p).name === dbName)?.[0];
};

/** @param {string} ref @returns {boolean} */
function resolves(ref) {
  const m = REF.exec(ref);
  if (!m) return false;
  const [, kind, a, b] = m;
  if (kind === 'node') return !b && !!doc.nodes?.[a];
  if (kind === 'relationship') return !b && !!doc.relationships?.[a];
  if (kind === 'property') return !!b && !!(doc.nodes?.[a] ?? doc.relationships?.[a])?.properties?.[b];
  return !!b && !!doc.nodes?.[a]?.extensions?.indexes?.[b];
}

/**
 * The elements a gold query uses, read from its text: the labels and relationship types it names, the
 * properties its bound variables read (and the keys of its pattern maps), and the indexes it searches.
 * String literals are blanked first. A property read on a variable with no label (an alias from WITH or
 * UNWIND) is not attributed.
 * @param {string} text
 * @returns {{refs: Set<string>, implied: Set<string>, unknown: string[]}} implied: the properties an index covers
 */
function usedElements(text) {
  const t = text.replace(/'(?:[^'\\]|\\.)*'/g, "''");
  const refs = new Set();
  const implied = new Set();
  /** @type {string[]} */
  const unknown = [];
  /** @type {Map<string, string[]>} variable -> holders (node or relationship ids) */
  const holders = new Map();
  const bind = (/** @type {string} */ v, /** @type {string} */ h) => { if (v) holders.set(v, [...new Set([...(holders.get(v) ?? []), h])]); };
  // relationship patterns: [var:TYPE|TYPE*1..4 {map}]
  for (const m of t.matchAll(/\[\s*([a-z_][A-Za-z0-9_]*)?\s*:\s*([A-Z_][A-Z0-9_|]*)[^\]]*\]/g)) {
    for (const type of m[2].split('|')) {
      const rid = relOfType.get(type);
      if (!rid) { unknown.push(`relationship type ${type}`); continue; }
      refs.add(`relationship:${rid}`);
      if (m[1]) bind(m[1], rid);
    }
  }
  const outside = t.replace(/\[[^\]]*\]/g, '[]');
  // node patterns and label tests: (var:A:B {k: ...}) and var:Label
  for (const m of outside.matchAll(/(?:\(\s*|\b)([a-z_][A-Za-z0-9_]*)?\s*((?::\s*[A-Z][A-Za-z0-9_]*)+)(\s*\{[^}]*\})?/g)) {
    const labels = m[2].split(':').map((s) => s.trim()).filter(Boolean);
    const nids = [];
    for (const l of labels) {
      const nid = nodeOfLabel.get(l);
      if (!nid) { unknown.push(`label ${l}`); continue; }
      refs.add(`node:${nid}`);
      nids.push(nid);
      if (m[1]) bind(m[1], nid);
    }
    for (const k of (m[3] ?? '').matchAll(/([A-Za-z_][A-Za-z0-9_]*)\s*:/g)) {
      const owner = nids.find((nid) => propertyOf(nid, k[1]));
      if (owner) refs.add(`property:${owner}.${propertyOf(owner, k[1])}`);
      else unknown.push(`property ${k[1]} of ${labels.join(':')}`);
    }
  }
  // property reads: var.prop (not a function namespace such as point.distance)
  for (const m of t.matchAll(/\b([a-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)\b(?!\s*\()/g)) {
    const hs = holders.get(m[1]);
    if (!hs) continue;
    const owner = hs.find((h) => propertyOf(h, m[2]));
    if (owner) refs.add(`property:${owner}.${propertyOf(owner, m[2])}`);
    else unknown.push(`property ${m[1]}.${m[2]}`);
  }
  // indexes: SEARCH v IN (FULLTEXT INDEX name ... | VECTOR INDEX name ...)
  for (const m of t.matchAll(/\b(?:FULLTEXT|VECTOR)\s+INDEX\s+([A-Za-z_][A-Za-z0-9_]*)/g)) {
    const x = indexOfName.get(m[1]);
    if (!x) { unknown.push(`index ${m[1]}`); continue; }
    refs.add(`index:${x.node}.${x.id}`);
    for (const p of x.properties) implied.add(`property:${x.node}.${p}`);
  }
  return { refs, implied, unknown };
}

{
  L.push('', '## The elements each gold query uses, against the document', '');
  let refsTotal = 0;
  let unresolved = 0;
  let mismatched = 0;
  const distinct = new Set();
  for (const q of Q.questions) {
    const bad = (q.elements ?? []).filter((/** @type {string} */ r) => !resolves(r));
    refsTotal += (q.elements ?? []).length;
    for (const r of q.elements ?? []) distinct.add(r);
    if (bad.length) { unresolved++; pin(`${q.id}: elements the document lacks: ${bad.join(', ')}`); }
    const { refs, implied, unknown } = usedElements(String(q.gold));
    const listed = new Set(q.elements ?? []);
    const unlisted = [...refs].filter((r) => !listed.has(r));
    const unused = [...listed].filter((r) => !refs.has(r) && !implied.has(r));
    if (unknown.length || unlisted.length || unused.length) {
      mismatched++;
      const why = [
        unknown.length ? `names what the document lacks: ${unknown.join(', ')}` : '',
        unlisted.length ? `uses but does not list ${unlisted.join(', ')}` : '',
        unused.length ? `lists but does not use ${unused.join(', ')}` : '',
      ].filter(Boolean).join('; ');
      pin(`${q.id}: the gold query and its elements differ: ${why}`);
      L.push(`DIFFERS ${q.id}: ${why}`);
    }
  }
  const kinds = ['node', 'relationship', 'property', 'index'].map((k) => `${[...distinct].filter((r) => r.startsWith(`${k}:`)).length} ${k}`);
  L.push(`${refsTotal} element references to ${distinct.size} elements (${kinds.join(', ')}); all resolve: ${yes(!unresolved)}`);
  L.push(`each gold query uses exactly the elements it lists (an index counts for the properties it covers): ${yes(!mismatched)}`);
}

// ---- 3. the gold queries on the store --------------------------------------------------------------

/** @type {Record<string, number[]> | null} search_text -> vector */
let vectors = null;
if (vectorsFile) {
  const v = JSON.parse(fs.readFileSync(vectorsFile, 'utf8'));
  // data/embeddings.json's form keys each vector by the SHA-256 of its text's UTF-8 bytes; a plain map keys it by the text
  const keyed = v && typeof v.vectors === 'object' && v.model ? v.vectors : null;
  const sha = (/** @type {string} */ t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
  vectors = Object.fromEntries(Q.questions.filter((x) => 'search_text' in x).map((x) => [x.search_text, keyed ? keyed[sha(x.search_text)] : v[x.search_text]]));
  for (const q of Q.questions.filter((x) => 'search_text' in x)) {
    const v = vectors?.[q.search_text];
    if (!Array.isArray(v) || v.length !== 384 || v.some((x) => typeof x !== 'number')) pin(`${q.id}: --vectors has no 384-number vector for ${JSON.stringify(q.search_text)}`);
  }
}

const t0 = performance.now();
const store = await buildStore(doc, file);
process.stderr.write(`questions.mjs: store built in ${Math.round(performance.now() - t0)} ms\n`);

/** @param {any} v */
const isEntity = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && ['node', 'relationship', 'path'].includes(v.kind);
/** @param {any} v @returns {boolean} */
const hasEntity = (v) => isEntity(v) || (Array.isArray(v) ? v.some(hasEntity) : v !== null && typeof v === 'object' && Object.values(v).some(hasEntity));
/** @param {{columns: string[], rows: Array<Record<string, any>>}} r */
const digest = (r) => crypto.createHash('sha256').update(JSON.stringify([r.columns, ...r.rows.map((row) => r.columns.map((c) => row[c]))])).digest('hex').slice(0, 16);

/** @type {Map<string, {columns: string[], rows: Array<Record<string, any>>, parameters: Record<string, any>, params: Record<string, any>}>} */
const golds = new Map();

{
  L.push('', '## Every gold query on the store', '');
  L.push(`the store: ${store.nodes} nodes, ${store.relationships} relationships, built from the document by web/load.js`);
  L.push(`$search_vector: ${vectorsFile ? `the search_text vectors in ${path.basename(vectorsFile)}` : 'a stand-in, the stored embedding of the chunk the real vector ranks first'}`, '');
  const t1 = performance.now();
  let limitsChecked = 0;
  for (const q of Q.questions) {
    /** @type {Record<string, any>} */
    const params = {};
    /** @type {Record<string, any>} */
    const parameters = {};
    const stand = STAND_INS[q.id];
    let standText = null;
    if ('search_text' in q && stand) {
      const row = store.query('MATCH (c:Chunk {id: $id}) RETURN c.embedding AS v, c.text AS text', { id: stand.chunk })[0];
      if (!row) { pin(`${q.id}: the stand-in chunk ${stand.chunk} is not in the store`); continue; }
      standText = row.text;
      if (vectors && !Array.isArray(vectors[q.search_text])) {
        L.push(`SKIPPED ${q.id}: no vector for its search_text in ${path.basename(/** @type {string} */ (vectorsFile))}`);
        continue;
      }
      if (vectors) {
        params.search_vector = vectors[q.search_text];
        parameters.search_vector = { search_text: q.search_text };
      } else {
        params.search_vector = row.v?.values ?? row.v;
        parameters.search_vector = { stand_in_chunk: stand.chunk };
      }
    }
    /** @type {string[]} */
    const problems = [];
    const issues = validateCypher(q.gold, doc);
    if (issues.length) problems.push(`the ontology check refuses it: ${issues.join('; ')}`);
    /** @type {any} */
    let r;
    try {
      r = rw.exec(store.db, q.gold, params);
    } catch (e) {
      pin(`${q.id}: the gold query fails: ${firstLine(e)}`);
      L.push(`FAILED  ${q.id}: ${firstLine(e)}`);
      continue;
    }
    const columns = /** @type {string[]} */ (r.columns ?? Object.keys(r.rows[0] ?? {}));
    const rows = /** @type {Array<Record<string, any>>} */ (r.rows);
    const moved = Object.entries(r.stats ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0);
    if (moved.length) problems.push(`it wrote (${moved.map(([k, v]) => `${k} ${v}`).join(', ')})`);
    const unaliased = columns.filter((c) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(c));
    if (unaliased.length) problems.push(`unaliased columns: ${unaliased.join(', ')}`);
    if (rows.some((row) => columns.some((c) => hasEntity(row[c])))) problems.push('it returns nodes or relationships, not values');
    if (!rows.length) problems.push('no rows');
    else if (rows.every((row) => columns.every((c) => row[c] === null || row[c] === 0 || (Array.isArray(row[c]) && !row[c].length)))) problems.push('a trivial answer (only nulls, zeros or empty lists)');
    const again = rw.exec(store.db, q.gold, params);
    if (digest({ columns, rows: again.rows }) !== digest({ columns, rows })) problems.push('two runs give different rows');
    const text = String(q.gold);
    if ((rows.length > 1 || /\bLIMIT\b(?![^(]*\))/.test(text)) && !/\bORDER\s+BY\b/.test(text)) problems.push('no ORDER BY, where it returns several rows or has a LIMIT');
    // a final LIMIT must not cut through a tie on the first sort key
    const lim = /\bORDER\s+BY\s+([A-Za-z_][A-Za-z0-9_]*)[^\n]*\n\s*LIMIT\s+(\d+)\s*$/.exec(text);
    if (/\n\s*LIMIT\s+\d+\s*$/.test(text) && !(lim && columns.includes(lim[1]))) problems.push('a final LIMIT whose first sort key is not a column, so its cut cannot be checked for a tie');
    if (lim && columns.includes(lim[1])) {
      limitsChecked++;
      const all = rw.exec(store.db, text.replace(/LIMIT\s+\d+\s*$/, `LIMIT ${Number(lim[2]) + 1}`), params).rows;
      if (all.length > rows.length && all[rows.length][lim[1]] === rows[rows.length - 1][lim[1]]) problems.push(`its LIMIT cuts through a tie on ${lim[1]}`);
    }
    for (const c of readCompare(q.compare).order) if (!columns.includes(c)) problems.push(`compare.order names ${c}, which it does not return`);
    if (stand && standText !== null && rows[0]?.[stand.column] !== standText) problems.push(`the first ${stand.column} is not the chunk ${stand.chunk}`);
    for (const p of problems) pin(`${q.id}: ${p}`);
    golds.set(q.id, { columns, rows, parameters, params });
    L.push(`${problems.length ? 'BROKEN' : 'ok'}  ${q.id}  ${String(rows.length).padStart(3)} row${rows.length === 1 ? ' ' : 's'}  ${digest({ columns, rows })}  ${columns.join(', ')}`);
    L.push(`    ${q.question}`);
    if (rows[0]) L.push(`    first: ${shown(columns.map((c) => rows[0][c]))}`);
    if (stand) L.push(`    $search_vector: ${vectors ? `the vector of ${JSON.stringify(q.search_text)}` : `the stored embedding of ${stand.chunk}`}; the first ${stand.column} is that chunk: ${yes(rows[0]?.[stand.column] === standText)}`);
    for (const p of problems) L.push(`    ${p}`);
  }
  L.push('', `final LIMITs checked for a tie at the cut on their first sort key: ${limitsChecked}`);
  process.stderr.write(`questions.mjs: ${Q.questions.length} gold queries in ${Math.round(performance.now() - t1)} ms\n`);
}

// ---- 4. web/score.js ----------------------------------------------------------------------------------

/** A result from a list of columns and rows given as arrays. @param {string[]} columns @param {any[][]} rows */
const R = (columns, ...rows) => ({ columns, rows: rows.map((row) => Object.fromEntries(columns.map((c, i) => [c, row[i]]))) });
const NODE = { kind: 'node', id: 1, labels: ['Organization'], properties: { name: 'Tesla' } };
const ANY = { order: [], extra_columns: false, distinct: false };

/** @type {Array<{what: string, gold: any, candidate: any, compare: any, want: 'correct' | 'wrong'}>} */
const CASES = [
  { what: 'other column names, other column order', gold: R(['company', 'revenue'], ['Walmart', 680985000000], ['Amazon', 637959000000]), candidate: R(['v', 'n'], [680985000000, 'Walmart'], [637959000000, 'Amazon']), compare: ANY, want: 'correct' },
  { what: 'an extra column, not accepted', gold: R(['city'], ['Menlo Park']), candidate: R(['city', 'address'], ['Menlo Park', '1 Hacker Way']), compare: ANY, want: 'wrong' },
  { what: 'an extra column, accepted', gold: R(['article', 'passage'], ['t1', 'p1'], ['t2', 'p2']), candidate: R(['score', 'passage', 'article'], [0.9, 'p1', 't1'], [0.8, 'p2', 't2']), compare: { ...ANY, extra_columns: true }, want: 'correct' },
  { what: 'a column missing', gold: R(['revenue', 'currency'], [143015000000, 'USD']), candidate: R(['revenue'], [143015000000]), compare: ANY, want: 'wrong' },
  { what: 'rows in another order, no order asked', gold: R(['n'], ['a'], ['b'], ['c']), candidate: R(['n'], ['c'], ['a'], ['b']), compare: ANY, want: 'correct' },
  { what: 'rows in another order, order asked', gold: R(['n', 'k'], ['a', 3], ['b', 2], ['c', 1]), candidate: R(['n', 'k'], ['c', 1], ['b', 2], ['a', 3]), compare: { ...ANY, order: ['k'] }, want: 'wrong' },
  { what: 'rows that tie on the asked order, swapped', gold: R(['n', 'k'], ['a', 3], ['b', 2], ['c', 2], ['d', 1]), candidate: R(['n', 'k'], ['a', 3], ['c', 2], ['b', 2], ['d', 1]), compare: { ...ANY, order: ['k'] }, want: 'correct' },
  { what: 'a repeated row, repeats count', gold: R(['n'], ['Ford'], ['GM']), candidate: R(['n'], ['Ford'], ['GM'], ['Ford']), compare: ANY, want: 'wrong' },
  { what: 'a repeated row, repeats ignored', gold: R(['n'], ['Ford'], ['GM']), candidate: R(['n'], ['Ford'], ['GM'], ['Ford']), compare: { ...ANY, distinct: true }, want: 'correct' },
  { what: 'repeats ignored, but a row missing', gold: R(['n'], ['Ford'], ['GM']), candidate: R(['n'], ['Ford'], ['Ford']), compare: { ...ANY, distinct: true }, want: 'wrong' },
  { what: 'an extra column that repeats rows, repeats count', gold: R(['company'], ['Intel'], ['Nokia']), candidate: R(['company', 'date'], ['Intel', '2025-09-15'], ['Nokia', '2025-10-28'], ['Nokia', '2024-01-01']), compare: { ...ANY, extra_columns: true }, want: 'wrong' },
  { what: 'an extra column that repeats rows, repeats ignored', gold: R(['company'], ['Intel'], ['Nokia']), candidate: R(['company', 'date'], ['Intel', '2025-09-15'], ['Nokia', '2025-10-28'], ['Nokia', '2024-01-01']), compare: { ...ANY, extra_columns: true, distinct: true }, want: 'correct' },
  { what: 'a number within the tolerance', gold: R(['avg'], [0.123456789]), candidate: R(['x'], [0.1234568]), compare: ANY, want: 'correct' },
  { what: 'a number outside the tolerance', gold: R(['avg'], [0.123456789]), candidate: R(['x'], [0.1235]), compare: ANY, want: 'wrong' },
  { what: 'an INTEGER against the same FLOAT', gold: R(['n'], [3]), candidate: R(['n'], [3.0]), compare: ANY, want: 'correct' },
  { what: 'a count that differs', gold: R(['competitors'], [34]), candidate: R(['count(c)'], [48]), compare: ANY, want: 'wrong' },
  { what: 'a string differing in case', gold: R(['n'], ['Tesla']), candidate: R(['n'], ['tesla']), compare: ANY, want: 'wrong' },
  { what: 'null against a missing key', gold: R(['n', 'm'], ['a', null]), candidate: { columns: ['n', 'm'], rows: [{ n: 'a' }] }, compare: ANY, want: 'correct' },
  { what: 'a list in another order', gold: R(['investors'], [['PIMCO', 'Blue Owl']]), candidate: R(['i'], [['Blue Owl', 'PIMCO']]), compare: ANY, want: 'correct' },
  { what: 'a list with another element', gold: R(['investors'], [['PIMCO', 'Blue Owl']]), candidate: R(['i'], [['Blue Owl', 'PayPal']]), compare: ANY, want: 'wrong' },
  { what: 'two gold columns with the same values', gold: R(['applicant', 'owner', 'n'], ['VW', 'VW', 1], ['AUDI', 'AUDI', 2]), candidate: R(['x', 'y', 'z'], [1, 'VW', 'VW'], [2, 'AUDI', 'AUDI']), compare: ANY, want: 'correct' },
  { what: 'columns right one by one, rows paired wrongly', gold: R(['name', 'ticker'], ['Boeing', 'BA'], ['BAE Systems', 'BA.L']), candidate: R(['name', 'ticker'], ['Boeing', 'BA.L'], ['BAE Systems', 'BA']), compare: ANY, want: 'wrong' },
  { what: 'more rows than the answer', gold: R(['n'], ['a'], ['b']), candidate: R(['n'], ['a'], ['b'], ['c']), compare: { ...ANY, distinct: true }, want: 'wrong' },
  { what: 'a whole node where a value is asked', gold: R(['n'], ['Tesla']), candidate: R(['o'], [NODE]), compare: ANY, want: 'wrong' },
  { what: 'a failed query', gold: R(['n'], ['Tesla']), candidate: { error: 'syntax error: parse error: Invalid input' }, compare: ANY, want: 'wrong' },
  { what: 'no rows where the answer has rows', gold: R(['n'], ['Tesla']), candidate: R(['n']), compare: ANY, want: 'wrong' },
  { what: 'no rows where the answer has none', gold: R(['n']), candidate: R(['m']), compare: ANY, want: 'correct' },
  { what: 'order asked and repeats ignored, repeats in order', gold: R(['n', 'k'], ['a', 2], ['b', 1]), candidate: R(['n', 'k'], ['a', 2], ['a', 2], ['b', 1]), compare: { order: ['k'], extra_columns: false, distinct: true }, want: 'correct' },
  { what: 'a list for the rows of one column', gold: R(['ceo', 'org'], ['Sundar Pichai', 'Alphabet'], ['Sundar Pichai', 'Google']), candidate: R(['p', 'orgs'], ['Sundar Pichai', ['Google', 'Alphabet']]), compare: ANY, want: 'correct' },
  { what: 'a list for the rows, one item wrong', gold: R(['ceo', 'org'], ['Sundar Pichai', 'Alphabet'], ['Sundar Pichai', 'Google']), candidate: R(['p', 'orgs'], ['Sundar Pichai', ['Google', 'YouTube']]), compare: ANY, want: 'wrong' },
  { what: 'a list for the rows, an item more', gold: R(['n'], ['Intel'], ['Nokia']), candidate: R(['ns'], [['Intel', 'Nokia', 'Yandex HQ']]), compare: { ...ANY, distinct: true }, want: 'wrong' },
  { what: 'a list for the rows where an order is asked', gold: R(['n', 'k'], ['a', 2], ['b', 1]), candidate: R(['ns', 'k'], [['a'], 2], [['b'], 1]), compare: { ...ANY, order: ['k'] }, want: 'wrong' },
];

/**
 * Real queries on the store, the kind a writer with only the schema produces, and fair alternatives
 * to the gold query: each with the verdict score() must give against the question's gold result.
 * @type {Array<{id: string, says: string, cypher: string, want: 'correct' | 'wrong'}>}
 */
const REAL = [
  { id: 'chain-above-youtube', says: 'HAS_SUBSIDIARY followed out of YouTube', want: 'wrong',
    cypher: "MATCH (:Organization {name: 'YouTube'})-[:HAS_SUBSIDIARY*1..6]->(o:Organization) RETURN DISTINCT o.name AS owner" },
  { id: 'chain-above-youtube', says: 'HAS_SUBSIDIARY followed in both directions', want: 'wrong',
    cypher: "MATCH (:Organization {name: 'YouTube'})-[:HAS_SUBSIDIARY*1..6]-(o:Organization) RETURN DISTINCT o.name AS owner" },
  { id: 'chain-above-youtube', says: 'the same chain written from the other end', want: 'correct',
    cypher: "MATCH (o:Organization)-[:HAS_SUBSIDIARY*]->(:Organization {name: 'YouTube'}) RETURN DISTINCT o.name AS who" },
  { id: 'competitors-count-microsoft', says: 'HAS_COMPETITOR out of Microsoft only', want: 'wrong',
    cypher: "MATCH (:Organization {name: 'Microsoft'})-[:HAS_COMPETITOR]->(c:Organization) RETURN count(c) AS competitors" },
  { id: 'competitors-count-microsoft', says: 'undirected, without DISTINCT', want: 'wrong',
    cypher: "MATCH (:Organization {name: 'Microsoft'})-[:HAS_COMPETITOR]-(c:Organization) RETURN count(c) AS competitors" },
  { id: 'partners-nike', says: 'undirected without DISTINCT (repeats ignored for this question)', want: 'correct',
    cypher: "MATCH (:Organization {name: 'Nike'})-[:HAS_PARTNER]-(p:Organization) RETURN p.name AS partner" },
  { id: 'headcount-top-three', says: 'no IS NOT NULL before the descending sort', want: 'wrong',
    cypher: 'MATCH (o:Organization) RETURN o.name AS name, o.nbEmployees AS employees ORDER BY employees DESC LIMIT 3' },
  { id: 'revenue-over-300-billion', says: 'no currency filter', want: 'wrong',
    cypher: 'MATCH (o:Organization) WHERE o.revenueValue > 300000000000 RETURN o.name AS company' },
  { id: 'annual-report-filers', says: "formType '10-K' only", want: 'wrong',
    cypher: "MATCH (o:Organization)-[:FILED]->(f:SECFiling) WHERE f.formType = '10-K' RETURN count(DISTINCT o) AS n" },
  { id: 'granted-patents-siemens', says: 'grantedDate IS NOT NULL instead of the status', want: 'correct',
    cypher: "MATCH (:Organization {name: 'Siemens'})-[:APPLIED_FOR|ASSIGNED]->(p:Patent) WHERE p.grantedDate IS NOT NULL RETURN count(DISTINCT p) AS n" },
  { id: 'ticker-ba-nyse', says: "CONTAINS '(NYSE)' on the exchange", want: 'correct',
    cypher: "MATCH (o:Organization) WHERE o.stockSymbol = 'BA' AND o.stockExchange CONTAINS '(NYSE)' RETURN o.name AS name" },
  { id: 'naics-retail-count', says: 'the one code 440000', want: 'wrong',
    cypher: "MATCH (o:Organization)-[:CLASSIFIED_AS]->(n:NAICSCode {code: '440000'}) RETURN count(DISTINCT o) AS n" },
  { id: 'revenue-2020-microsoft', says: 'the headline revenueValue', want: 'wrong',
    cypher: "MATCH (o:Organization {name: 'Microsoft'}) RETURN o.revenueValue AS revenue, o.revenueCurrency AS currency" },
  { id: 'revenue-peak-year-intel', says: 'the columns the other way round', want: 'correct',
    cypher: "MATCH (:Organization {name: 'Intel'})-[:REPORTED]->(r:AnnualRevenue) WHERE r.currency = 'USD' RETURN r.value AS v, r.year AS y ORDER BY v DESC LIMIT 1" },
  { id: 'patents-count-microsoft', says: 'both relationships without DISTINCT', want: 'wrong',
    cypher: "MATCH (:Organization {name: 'Microsoft'})-[:APPLIED_FOR|ASSIGNED]->(p:Patent) RETURN count(p) AS patents" },
  { id: 'word-bank-count', says: "CONTAINS 'Bank'", want: 'wrong',
    cypher: "MATCH (o:Organization) WHERE o.name CONTAINS 'Bank' RETURN count(o) AS n" },
  { id: 'word-bank-count', says: 'a whole-word regular expression', want: 'correct',
    cypher: "MATCH (o:Organization) WHERE o.name =~ '.*\\\\bBank\\\\b.*' RETURN count(o) AS n" },
  { id: 'ceo-costco', says: "an exact name 'Costco'", want: 'wrong',
    cypher: "MATCH (:Organization {name: 'Costco'})-[:HAS_CEO]->(p:Person) RETURN p.name AS ceo" },
  { id: 'ceo-costco', says: "CONTAINS 'Costco' on the name", want: 'correct',
    cypher: "MATCH (o:Organization)-[:HAS_CEO]->(p:Person) WHERE o.name CONTAINS 'Costco' RETURN p.name AS ceo" },
  { id: 'news-boeing-labour', says: 'the gold search with the score and date as extra columns', want: 'correct',
    cypher: "MATCH (:Organization {name: 'Boeing'})<-[:MENTIONS]-(a:Article)-[:HAS_CHUNK]->(c:Chunk) SEARCH c IN (VECTOR INDEX chunk_embedding_vector FOR $search_vector LIMIT 2) SCORE AS s RETURN s AS score, a.date AS published, a.title AS title, c.text AS text ORDER BY score DESC" },
  { id: 'head-office-meta', says: 'isPrimary for the headquarters', want: 'wrong',
    cypher: "MATCH (:Organization {name: 'Meta Platforms'})-[e:IN_CITY]->(c:City) WHERE e.isPrimary RETURN c.name AS city" },
];

{
  L.push('', '## web/score.js', '', 'Edge cases (want / got: reason):');
  for (const c of CASES) {
    const v = score(c.gold, c.candidate, c.compare);
    if (v.verdict !== c.want) pin(`score.js: ${c.what}: ${v.verdict} (${v.reason}), where ${c.want} is right`);
    L.push(`${v.verdict === c.want ? 'ok' : 'WRONG'}  ${c.what}: ${c.want} / ${v.verdict}: ${v.reason}`);
  }

  // every gold result against changed copies of itself
  let n = 0;
  /** @type {string[]} */
  const bad = [];
  for (const q of Q.questions) {
    const g = golds.get(q.id);
    if (!g) continue;
    n++;
    const cmp = readCompare(q.compare);
    const renamed = [...g.columns].reverse().map((c, i) => `c${i}_${c}`);
    const re = { columns: renamed, rows: g.rows.map((row) => Object.fromEntries([...g.columns].reverse().map((c, i) => [renamed[i], row[c]]))) };
    const reversed = { columns: g.columns, rows: [...g.rows].reverse() };
    const expect = [
      ['itself', g, 'correct'],
      ['renamed and reordered columns', re, 'correct'],
      ['rows reversed', reversed, cmp.order.length && g.rows.length > 1 ? 'wrong' : 'correct'],
      ['no rows', { columns: g.columns, rows: [] }, 'wrong'],
      ['one row short', { columns: g.columns, rows: g.rows.slice(1) }, g.rows.length > 1 && !(cmp.distinct && g.rows.slice(1).some((r) => JSON.stringify(r) === JSON.stringify(g.rows[0]))) ? 'wrong' : null],
      ['an extra column', { columns: [...g.columns, 'extra'], rows: g.rows.map((row) => ({ ...row, extra: 1 })) }, cmp.extra_columns ? 'correct' : 'wrong'],
    ];
    for (const [what, cand, want] of expect) {
      if (want === null) continue;
      const v = score(g, /** @type {any} */ (cand), q.compare);
      if (v.verdict !== want) bad.push(`${q.id}, ${what}: ${v.verdict} (${v.reason}), where ${want} is right`);
    }
  }
  for (const b of bad) pin(`score.js on a gold result: ${b}`);
  L.push('', `Every gold result (${n}) against itself, with its columns renamed and reordered, its rows reversed (wrong only when an order is asked), with no rows, one row short, and with an extra column (wrong unless extra columns are accepted): as expected: ${yes(!bad.length)}`);

  L.push('', 'Real queries on the store against the gold result (want / got: reason):');
  for (const c of REAL) {
    const g = golds.get(c.id);
    if (!g) {
      // a gold query that did not run has its own PIN already; one that is not in the file needs one
      if (!Q.questions.some((q) => q.id === c.id)) pin(`score.js: a real query names ${c.id}, which is not a question`);
      L.push(`SKIPPED ${c.id}, ${c.says}: its gold result is missing`);
      continue;
    }
    /** @type {any} */
    let cand;
    try {
      const r = rw.exec(store.db, c.cypher, c.cypher.includes('$search_vector') ? { search_vector: g.params.search_vector } : {});
      cand = { columns: r.columns, rows: r.rows };
    } catch (e) {
      cand = { error: firstLine(e) };
    }
    const v = score(g, cand, Q.questions.find((q) => q.id === c.id)?.compare);
    if (v.verdict !== c.want) pin(`score.js: ${c.id}, ${c.says}: ${v.verdict} (${v.reason}), where ${c.want} is right`);
    L.push(`${v.verdict === c.want ? 'ok' : 'WRONG'}  ${c.id}, ${c.says}: ${c.want} / ${v.verdict}: ${v.reason}`);
  }
}
store.free();

// ---- the files ------------------------------------------------------------------------------------------

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'questions.txt'), `${L.join('\n')}\n`);
{
  // one question per block, one row per line, so a diff points at the row that moved
  const J = ['{', `"about": ${JSON.stringify(`Every gold result of ${path.relative(EX, QUESTIONS)} on Relate ${RELATE} WASM, written by harness/questions.mjs: columns, rows as arrays in column order, the digest, and the parameters`)},`,
    `"relate": ${JSON.stringify(RELATE)},`,
    `"search_vector": ${JSON.stringify(vectorsFile ? 'search_text vectors' : 'stand-in')},`, '"questions": ['];
  const ids = Q.questions.map((q) => q.id).filter((id) => golds.has(id));
  ids.forEach((id, k) => {
    const g = /** @type {any} */ (golds.get(id));
    J.push(' {', `  "id": ${JSON.stringify(id)},`, `  "columns": ${JSON.stringify(g.columns)},`, `  "digest": ${JSON.stringify(digest(g))},`,
      `  "parameters": ${JSON.stringify(g.parameters)},`, '  "rows": [');
    g.rows.forEach((/** @type {any} */ row, /** @type {number} */ i) => J.push(`   ${JSON.stringify(g.columns.map((/** @type {string} */ c) => row[c]))}${i < g.rows.length - 1 ? ',' : ''}`));
    J.push('  ]', ` }${k < ids.length - 1 ? ',' : ''}`);
  });
  J.push(']', '}');
  fs.writeFileSync(path.join(out, 'questions-rows.json'), `${J.join('\n')}\n`);
}
process.stderr.write(`questions.mjs: wrote questions.txt and questions-rows.json${failed ? ' (with PIN failures)' : ''}\n`);
process.exitCode = failed ? 1 : 0;
