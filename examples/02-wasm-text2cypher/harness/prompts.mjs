#!/usr/bin/env node
// @ts-check
/**
 * harness/prompts.mjs: the Text2Cypher prompts (web/prompts.js), written out, measured and checked.
 *
 *   node harness/prompts.mjs [--out DIR]   (default: out/) writes
 *     DIR/prompt-schema-only.txt   the schema-only prompt, from data/companies.schema.json
 *     DIR/prompt-grounded.txt      the grounded prompt, every layer on, from data/companies.ontology.yaml
 *     DIR/prompt-focused.txt       the focused prompt for the 10-element selection in prompts.txt
 *     DIR/prompts.txt              sizes per variant and per layer, the 8k budget, what the focused
 *                                  prompt costs, the checks below, the reply schema, and the dialect
 *                                  the instructions state, each statement run on Relate 1.3.0 WASM
 *
 * Every file is byte-stable: the documents and the engine decide everything in them. The checks,
 * each a `PIN: the prompts: <what>` line on stderr and exit 1 (after writing the files):
 * - switching a layer off removes exactly that layer's segments, for every layer;
 * - the grounded prompt with only its structure is the schema-only prompt, byte for byte, and every
 *   variant starts with the same instructions;
 * - the segments join to the text, and their token estimates add up to the prompt's;
 * - the focused prompt keeps the whole structure; with every element selected it is the grounded
 *   prompt with the focused layers, and with none selected it adds only what names no element;
 * - the reply schema meets OpenAI's strict Structured Outputs rules and accepts and refuses the
 *   sample replies it should (ajv), and replyIssues agrees;
 * - every statement the instructions make about Relate's Cypher still holds on the engine.
 *
 * Token counts are web/prompts.js estimateTokens, a conservative estimate (no tokenizer runs here);
 * chars/4 is printed beside it for comparison.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import Ajv from 'ajv';
import * as rw from '../../../lib/relate_wasm.mjs';
import { EX, RELATE, SCHEMA_DOCUMENT, openDocument } from './companies.mjs';
import {
  FOCUSED_LAYERS, INSTRUCTIONS, LAYERS, REPLY_SCHEMA, SEARCH_PARAMETER, elementRefs, estimateTokens, focusedPrompt,
  groundedPrompt, layerSizes, openaiResponseFormat, replyIssues, schemaOnlyPrompt, webllmResponseFormat,
} from '../web/prompts.js';

/** The in-browser models' context (web/llm.js CONTEXT_WINDOW), the reply's budget (its MAX_TOKENS) and room for a question. */
const CONTEXT = 8192;
const REPLY = 512;
const QUESTION = 128;
const BUDGET = CONTEXT - REPLY - QUESTION;

let failed = false;
const pin = (/** @type {string} */ what) => {
  failed = true;
  process.stderr.write(`PIN: the prompts: ${what}\n`);
};

let out = path.join(EX, 'out');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else throw new Error(`prompts.mjs: unknown argument ${process.argv[i]}\nusage: node harness/prompts.mjs [--out DIR]`);
}
fs.mkdirSync(out, { recursive: true });

const { doc } = openDocument();
const schemaDoc = JSON.parse(fs.readFileSync(SCHEMA_DOCUMENT, 'utf8'));

const schemaOnly = schemaOnlyPrompt(schemaDoc);
const grounded = groundedPrompt(doc);
const MEANING = LAYERS.filter((l) => l !== 'structure');

/** @type {string[]} */ const L = [];
const yes = (/** @type {boolean} */ b) => (b ? 'yes' : 'NO');
const pct = (/** @type {number} */ a, /** @type {number} */ b) => `${((100 * a) / b).toFixed(1)}%`;
/** @param {Array<Array<string | number>>} rows @param {boolean[]} right  which columns align right */
function table(rows, right) {
  const w = rows[0].map((_, c) => Math.max(...rows.map((r) => String(r[c]).length)));
  return rows.map((r) => r.map((x, c) => (right[c] ? String(x).padStart(w[c]) : String(x).padEnd(w[c]))).join('  ').trimEnd());
}
const fit = (/** @type {number} */ t) => (t <= BUDGET ? `fits, ${BUDGET - t} to spare` : `does not fit, ${t - BUDGET} over`);

L.push('# The Text2Cypher prompts (web/prompts.js)', '',
  'Tokens are estimates (web/prompts.js estimateTokens, conservative); chars/4 is the usual rule of thumb, for comparison.',
  `Sources: data/companies.schema.json (schema only), data/companies.ontology.yaml (grounded, focused).`);

// ---- 1. sizes ---------------------------------------------------------------------------------------

{
  L.push('', '## Variants', '');
  /** @type {Array<Array<string | number>>} */
  const rows = [['variant', 'layers', 'segments', 'chars', 'tokens', 'chars/4']];
  const add = (/** @type {string} */ name, /** @type {import('../web/prompts.js').Prompt} */ p) =>
    rows.push([name, p.layers.join(' '), p.segments.length, p.chars, p.tokens, Math.ceil(p.chars / 4)]);
  add('schema-only', schemaOnly);
  add('grounded', grounded);
  for (const l of MEANING) add(`grounded, only +${l}`, groundedPrompt(doc, { layers: ['structure', l] }));
  for (const l of MEANING) add(`grounded, all but ${l}`, groundedPrompt(doc, { layers: LAYERS.filter((x) => x !== l) }));
  add('grounded, focused layers', groundedPrompt(doc, { layers: FOCUSED_LAYERS }));
  L.push(...table(rows, [false, false, true, true, true, true]));

  L.push('', '## The grounded prompt by layer', '');
  const sizes = layerSizes(grounded);
  /** @type {Array<Array<string | number>>} */
  const lr = [['layer', 'segments', 'chars', 'tokens', 'share', 'chars/4']];
  for (const [l, s] of Object.entries(sizes)) lr.push([l, s.segments, s.chars, s.tokens, pct(s.tokens, grounded.tokens), Math.ceil(s.chars / 4)]);
  lr.push(['total', grounded.segments.length, grounded.chars, grounded.tokens, '100.0%', Math.ceil(grounded.chars / 4)]);
  L.push(...table(lr, [false, true, true, true, true, true]));
  L.push('', `The instructions are ${estimateTokens(INSTRUCTIONS)} tokens in every variant; the schema-only prompt's graph is ${schemaOnly.tokens - estimateTokens(INSTRUCTIONS)}.`);

  L.push('', `## An ${CONTEXT}-token context`, '',
    `A reply gets ${REPLY} tokens and a question ${QUESTION}, so a system prompt may use ${BUDGET}.`, '');
  /** @type {Array<Array<string | number>>} */
  const fr = [['variant', 'tokens', 'in 8k']];
  fr.push(['schema-only', schemaOnly.tokens, fit(schemaOnly.tokens)]);
  fr.push(['grounded', grounded.tokens, fit(grounded.tokens)]);
  const lean = groundedPrompt(doc, { layers: ['structure', 'vocabularies', 'labels', 'guidance', 'cookbook'] });
  fr.push(['grounded without descriptions and aliases', lean.tokens, fit(lean.tokens)]);
  L.push(...table(fr, [false, true, false]));
}

// ---- 2. the checks ----------------------------------------------------------------------------------

/** @param {import('../web/prompts.js').Segment} s */
const key = (s) => JSON.stringify([s.layer, s.ref, s.refs, s.text, s.tokens]);
/** @param {import('../web/prompts.js').Segment[]} a @param {import('../web/prompts.js').Segment[]} b */
const sameSegments = (a, b) => a.length === b.length && a.every((s, i) => key(s) === key(b[i]));

{
  L.push('', '## Switching a layer off', '');
  /** @type {Array<Array<string | number>>} */
  const rows = [['layer off', 'segments removed', 'tokens saved', "exactly that layer's"]];
  for (const l of MEANING) {
    const off = groundedPrompt(doc, { layers: LAYERS.filter((x) => x !== l) });
    const want = grounded.segments.filter((s) => s.layer !== l);
    const ok = sameSegments(off.segments, want) && off.text === want.map((s) => s.text).join('');
    if (!ok) pin(`switching ${l} off does not remove exactly its segments`);
    rows.push([l, grounded.segments.length - off.segments.length, grounded.tokens - off.tokens, yes(ok)]);
  }
  L.push(...table(rows, [false, true, true, false]));

  L.push('', '## Invariants', '');
  const all = elementRefs(doc);
  const focusedAll = focusedPrompt(doc, all);
  const focusedNone = focusedPrompt(doc, []);
  const groundedFocusLayers = groundedPrompt(doc, { layers: FOCUSED_LAYERS });
  const variants = [schemaOnly, grounded, focusedAll, focusedNone, groundedPrompt(doc, { layers: ['structure'] })];
  const structure = (/** @type {import('../web/prompts.js').Prompt} */ p) => p.segments.filter((s) => s.layer === 'structure');
  /** @type {Array<[string, boolean]>} */
  const checks = [
    ['every variant starts with the same instructions', variants.every((p) => p.text.startsWith(INSTRUCTIONS))],
    ['the grounded prompt with only its structure is the schema-only prompt, byte for byte', groundedPrompt(doc, { layers: ['structure'] }).text === schemaOnly.text],
    ['every variant has the schema-only prompt\'s structure segments', variants.every((p) => sameSegments(structure(p), structure(schemaOnly)))],
    ['the segments join to the text, in every variant', variants.every((p) => p.text === p.segments.map((s) => s.text).join(''))],
    ['the segments\' token estimates add up to the prompt\'s', variants.every((p) => estimateTokens(p.text) === p.tokens && p.tokens === p.segments.reduce((n, s) => n + s.tokens, 0))],
    ['every segment is whole lines', variants.every((p) => p.segments.every((s) => s.text.endsWith('\n')))],
    ['the focused prompt with every element selected is the grounded prompt with the focused layers', focusedAll.text === groundedFocusLayers.text],
    ['the focused prompt with nothing selected adds only segments that name no element', focusedNone.segments.every((s) => s.layer === 'structure' || s.layer === 'instructions' || s.ref === null)],
    ['no prompt names a cookbook or guidance id outside a segment\'s refs', variants.every((p) => !/\b(?:cookbook|guidance):/.test(p.text))],
  ];
  for (const [what, ok] of checks) {
    if (!ok) pin(what);
    L.push(`${yes(ok).padEnd(3)}  ${what}`);
  }
  L.push('', `${all.length} element references (${['node', 'relationship', 'property', 'index'].map((k) => `${all.filter((r) => r.startsWith(`${k}:`)).length} ${k}`).join(', ')}).`);
}

// ---- 3. the focused prompt ----------------------------------------------------------------------------

{
  L.push('', '## The focused prompt', '',
    `Always the whole structure and the document's description, plus the layers ${FOCUSED_LAYERS.filter((l) => l !== 'structure').join(', ')} for the selected elements.`,
    `The structure with the instructions and the description costs ${focusedPrompt(doc, []).tokens} tokens.`);
  const all = elementRefs(doc);
  /** The elements the cookbook names, first mention first: a selection a retrieval could return. */
  const inCookbook = [...new Set((doc.extensions?.custom?.['relate-examples']?.cookbook ?? []).flatMap((/** @type {any} */ c) => c.uses ?? []))];
  /** The elements whose own detail costs most: a worst case for a selection of that size. */
  const own = (/** @type {string} */ ref) => grounded.segments.filter((s) => s.ref === ref && FOCUSED_LAYERS.includes(s.layer) && s.layer !== 'structure').reduce((n, s) => n + s.tokens, 0);
  const heaviest = [...all].sort((a, b) => own(b) - own(a) || all.indexOf(a) - all.indexOf(b));

  /** @type {Array<Array<string | number>>} */
  const rows = [['selection', 'elements', 'rules', 'examples', 'tokens', 'in 8k']];
  /** @type {Record<string, string[]>} */ const shown = {};
  for (const n of [5, 10, 20]) {
    for (const [name, refs] of /** @type {Array<[string, string[]]>} */ ([[`cookbook order, first ${n}`, inCookbook.slice(0, n)], [`heaviest ${n}`, heaviest.slice(0, n)]])) {
      const p = focusedPrompt(doc, refs);
      shown[name] = refs;
      rows.push([name, refs.length, p.segments.filter((s) => s.layer === 'guidance' && s.ref).length, p.segments.filter((s) => s.layer === 'cookbook' && s.ref).length, p.tokens, fit(p.tokens)]);
      if (name === 'cookbook order, first 10') fs.writeFileSync(path.join(out, 'prompt-focused.txt'), p.text);
    }
  }
  const everything = focusedPrompt(doc, all);
  rows.push([`every element (${all.length})`, all.length, everything.segments.filter((s) => s.layer === 'guidance' && s.ref).length, everything.segments.filter((s) => s.layer === 'cookbook' && s.ref).length, everything.tokens, fit(everything.tokens)]);
  L.push('', ...table(rows, [false, true, true, true, true, false]));
  L.push('', 'The selections (prompt-focused.txt is "cookbook order, first 10"):');
  for (const [name, refs] of Object.entries(shown)) L.push(`- ${name}: ${refs.join(' ')}`);

  L.push('', 'Each example\'s own elements as the selection (what a perfect retrieval for that question gives):', '');
  /** @type {Array<Array<string | number>>} */
  const er = [['example', 'elements', 'rules', 'examples', 'tokens', 'in 8k']];
  for (const c of doc.extensions?.custom?.['relate-examples']?.cookbook ?? []) {
    const p = focusedPrompt(doc, c.uses);
    er.push([c.id, c.uses.length, p.segments.filter((s) => s.layer === 'guidance' && s.ref).length, p.segments.filter((s) => s.layer === 'cookbook' && s.ref).length, p.tokens, fit(p.tokens)]);
  }
  L.push(...table(er, [false, true, true, true, true, false]));

  L.push('', '## What each element adds', '',
    'Tokens of the segments under each element in the grounded prompt, by layer (a rule, an example, or a vocabulary shared by several elements is counted where it is written, not here).', '');
  const cols = MEANING.filter((l) => l !== 'guidance' && l !== 'cookbook');
  /** @type {Array<Array<string | number>>} */
  const pr = [['element', ...cols, 'total']];
  for (const ref of all) {
    const by = cols.map((l) => grounded.segments.filter((s) => s.ref === ref && s.layer === l).reduce((n, s) => n + s.tokens, 0));
    pr.push([ref, ...by, by.reduce((a, b) => a + b, 0)]);
  }
  L.push(...table(pr, [false, ...cols.map(() => true), true]));
}

// ---- 4. the reply -------------------------------------------------------------------------------------

/**
 * What OpenAI's strict mode refuses in a schema: an object without additionalProperties false or
 * with a property it does not require, a keyword outside the supported subset, a root that is not an
 * object.
 * @param {any} s @param {string} at @returns {string[]}
 */
function strictIssues(s, at = '') {
  const OK = new Set(['type', 'properties', 'required', 'additionalProperties', 'description', 'anyOf', 'enum', 'const', 'items']);
  /** @type {string[]} */ const issues = [];
  if (!at && s?.type !== 'object') issues.push('the root is not an object');
  for (const k of Object.keys(s ?? {})) if (!OK.has(k)) issues.push(`${at || '/'}: ${k} is not supported`);
  if (s?.type === 'object') {
    if (s.additionalProperties !== false) issues.push(`${at || '/'}: additionalProperties is not false`);
    const props = Object.keys(s.properties ?? {});
    const req = [...(s.required ?? [])];
    if (props.length !== req.length || props.some((p) => !req.includes(p))) issues.push(`${at || '/'}: not every property is required`);
    for (const [k, v] of Object.entries(s.properties ?? {})) issues.push(...strictIssues(v, `${at}/${k}`));
  }
  for (const [i, v] of (s?.anyOf ?? []).entries()) issues.push(...strictIssues(v, `${at}/anyOf/${i}`));
  if (s?.items) issues.push(...strictIssues(s.items, `${at}/items`));
  return issues;
}

{
  L.push('', '## The reply', '', 'REPLY_SCHEMA:', JSON.stringify(REPLY_SCHEMA, null, 2), '');
  const strict = strictIssues(REPLY_SCHEMA);
  if (strict.length) pin(`the reply schema breaks strict mode: ${strict.join('; ')}`);
  L.push(`OpenAI strict Structured Outputs rules: ${strict.length ? strict.join('; ') : 'all met'}`);
  const oa = openaiResponseFormat();
  L.push(`openaiResponseFormat(): type ${oa.type}, name ${oa.json_schema.name}, strict ${oa.json_schema.strict}, schema equal: ${yes(JSON.stringify(oa.json_schema.schema) === JSON.stringify(REPLY_SCHEMA))}`);
  const wl = webllmResponseFormat();
  L.push(`webllmResponseFormat(): type ${wl.type}, schema as a string, equal: ${yes(wl.schema === JSON.stringify(REPLY_SCHEMA))}`);

  const validate = new Ajv({ strict: true, allErrors: true }).compile(structuredClone(REPLY_SCHEMA));
  const q = 'MATCH (o:Organization) RETURN o.name AS name';
  const v = `MATCH (c:Chunk) SEARCH c IN (VECTOR INDEX chunk_embedding_vector FOR $${SEARCH_PARAMETER} LIMIT 5) SCORE AS score RETURN c.text AS text, score`;
  /** @type {Array<[string, unknown, boolean, number]>} name, reply, schema-valid, replyIssues count */
  const samples = [
    ['a query, no search', { cypher: q, search_text: null }, true, 0],
    ['a search by meaning', { cypher: v, search_text: 'robotaxi plans' }, true, 0],
    ['a $ inside a string literal is no parameter', { cypher: "MATCH (o:Organization) WHERE o.name = 'A$B' RETURN o.name AS name", search_text: null }, true, 0],
    ['search_text without $search_vector', { cypher: q, search_text: 'robotaxi plans' }, true, 1],
    ['$search_vector without search_text', { cypher: v, search_text: null }, true, 1],
    ['another parameter', { cypher: 'MATCH (o:Organization {name: $name}) RETURN o.uri AS uri', search_text: null }, true, 1],
    ['an empty search_text', { cypher: v, search_text: '' }, true, 1],
    ['no search_text field', { cypher: q }, false, 1],
    ['an extra field', { cypher: q, search_text: null, explanation: 'x' }, false, 1],
    ['cypher not a string', { cypher: 1, search_text: null }, false, 1],
    ['not an object', [q], false, 1],
  ];
  L.push('', 'Sample replies (schema: ajv against REPLY_SCHEMA; issues: replyIssues):');
  for (const [name, reply, valid, n] of samples) {
    const got = validate(reply);
    const issues = replyIssues(reply);
    const ok = got === valid && issues.length === n;
    if (!ok) pin(`the sample reply "${name}": schema ${got ? 'accepts' : 'refuses'} it, replyIssues gives ${issues.length}`);
    L.push(`- ${name}: schema ${got ? 'accepts' : 'refuses'}; ${issues.length ? issues.join('; ') : 'no issues'}${ok ? '' : '  (UNEXPECTED)'}`);
  }
}

// ---- 5. the dialect, on the engine --------------------------------------------------------------------

{
  L.push('', `## The dialect the instructions state, run on Relate ${RELATE} WASM`, '');
  process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
  const engine = await rw.loadNode(RELATE);
  engine.initSync();
  const db = new engine.RelateDb();
  try {
    rw.exec(db, "CREATE (:A {name: 'Alpha motor', x: 1, v: vector([1.0, 0.0], 2, FLOAT32)})-[:R]->(:B {name: 'b'}), "
      + "(:A {name: 'Beta Motors', x: 5, v: vector([0.0, 1.0], 2, FLOAT32)}), (:A {name: 'gamma', v: vector([-1.0, 0.0], 2, FLOAT32)})");
    rw.exec(db, 'CREATE FULLTEXT INDEX ft FOR (n:A) ON EACH [n.name]');
    rw.exec(db, "CREATE VECTOR INDEX vi FOR (n:A) ON (n.v) OPTIONS {indexConfig: {`vector.dimensions`: 2, `vector.similarity_function`: 'cosine'}}");
    const sv = { [SEARCH_PARAMETER]: [1, 0] };
    /** @typedef {{rows: any[], columns: string[]} | {error: string}} Got */
    /** @type {Array<[string, string, Record<string, any> | null, (g: any) => boolean]>} */
    const claims = [
      ['a RETURN column without AS is named by its text', 'MATCH (n:A) WHERE n.x = 1 RETURN n.x', null, (g) => g.columns?.join() === 'n.x'],
      ['after an aggregating RETURN, ORDER BY refuses what it does not project', 'MATCH (n:A) RETURN n.name AS name, count(*) AS total ORDER BY n.x', null, (g) => !!g.error],
      ['... and orders by the projected names', 'MATCH (n:A) RETURN n.name AS name, count(*) AS total ORDER BY total DESC, name', null, (g) => g.rows?.map((r) => r.name).join() === 'Alpha motor,Beta Motors,gamma'],
      ['ORDER BY x DESC puts nulls first', 'MATCH (n:A) RETURN n.name AS name ORDER BY n.x DESC', null, (g) => g.rows?.[0]?.name === 'gamma'],
      ['there is no NULLS LAST', 'MATCH (n:A) RETURN n.name AS name ORDER BY n.x DESC NULLS LAST', null, (g) => !!g.error],
      ['string comparison is case-sensitive', "RETURN 'alpha motor' = 'Alpha motor' AS same", null, (g) => g.rows?.[0]?.same === false],
      ['=~ matches the whole string', "RETURN 'Alpha motor' =~ 'motor' AS part, 'Alpha motor' =~ '.*motor' AS whole", null, (g) => g.rows?.[0]?.part === false && g.rows?.[0]?.whole === true],
      ['a DATE does not compare with a string', "RETURN date('2020-05-01') > '2020-01-01' AS later, date('2020-05-01') > date('2020-01-01') AS dated", null, (g) => g.rows?.[0]?.later === null && g.rows?.[0]?.dated === true],
      ['there is no APOC', "RETURN apoc.text.join(['a'], ',') AS joined", null, (g) => !!g.error],
      ['CALL { ... }, EXISTS { ... }, COUNT { ... } and UNION run', 'MATCH (n:A) WHERE EXISTS { (n)-[:R]->() } CALL (n) { MATCH (n)-[:R]->(m) RETURN m } RETURN n.name AS name, COUNT { (n)-[:R]->() } AS out UNION MATCH (n:B) RETURN n.name AS name, 0 AS out', null, (g) => g.rows?.length === 2],
      ['SEARCH needs its LIMIT', `MATCH (n:A) SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER}) SCORE AS score RETURN n.name AS name`, sv, (g) => !!g.error],
      [`a vector score is (1 + cosine) / 2, and LIMIT k gives k rows however poor ($${SEARCH_PARAMETER} a plain list)`, `MATCH (n:A) SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 3) SCORE AS score RETURN n.name AS name, score`, sv, (g) => g.rows?.map((r) => r.score).join() === '1,0.5,0'],
      ['SEARCH ranks only what its MATCH and WHERE leave, before its LIMIT', `MATCH (n:A) WHERE n.x > 2 SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 1) SCORE AS score RETURN n.name AS name`, sv, (g) => g.rows?.map((r) => r.name).join() === 'Beta Motors'],
      ['WHERE score >= ... after SCORE AS score filters', `MATCH (n:A) SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 3) SCORE AS score WHERE score >= 0.9 RETURN n.name AS name`, sv, (g) => g.rows?.map((r) => r.name).join() === 'Alpha motor'],
      ['... but not in a MATCH that has a WHERE before SEARCH (P25)', `MATCH (n:A) WHERE n.x > 0 SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 3) SCORE AS score WHERE score >= 0.9 RETURN n.name AS name`, sv, (g) => !!g.error],
      ['... where WITH ..., score WHERE score >= ... filters', `MATCH (n:A) WHERE n.x > 0 SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 3) SCORE AS score WITH n, score WHERE score >= 0.9 RETURN n.name AS name`, sv, (g) => g.rows?.map((r) => r.name).join() === 'Alpha motor'],
      ['a SEARCH whose MATCH follows another clause runs once per row, LIMIT k per row (P23)', `MATCH (m:A) WHERE m.x IS NOT NULL WITH m MATCH (n:A) SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 1) SCORE AS score RETURN m.name AS m, n.name AS name ORDER BY m`, sv, (g) => g.rows?.map((r) => `${r.m}:${r.name}`).join() === 'Alpha motor:Alpha motor,Beta Motors:Alpha motor'],
      ['LIMIT k keeps k nodes, each once per path that reaches it (P24)', `MATCH (m:A), (n:A) WHERE m.x IS NOT NULL SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 2) SCORE AS score RETURN n.name AS name ORDER BY name`, sv, (g) => g.rows?.map((r) => r.name).join() === 'Alpha motor,Alpha motor,Beta Motors,Beta Motors'],
      ['... and WITH DISTINCT keeps each once', `MATCH (m:A), (n:A) WHERE m.x IS NOT NULL SEARCH n IN (VECTOR INDEX vi FOR $${SEARCH_PARAMETER} LIMIT 2) SCORE AS score WITH DISTINCT n, score RETURN n.name AS name ORDER BY name`, sv, (g) => g.rows?.map((r) => r.name).join() === 'Alpha motor,Beta Motors'],
      ['full-text words match whole words, case-insensitively, without stemming', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR 'MOTOR' LIMIT 10) SCORE AS score RETURN n.name AS name", null, (g) => g.rows?.map((r) => r.name).join() === 'Alpha motor'],
      ['full-text words are ORed', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR 'motor motors' LIMIT 10) SCORE AS score RETURN n.name AS name ORDER BY name", null, (g) => g.rows?.map((r) => r.name).join() === 'Alpha motor,Beta Motors'],
      ['an empty full-text text is refused', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR '' LIMIT 10) SCORE AS score RETURN n.name AS name", null, (g) => !!g.error],
      ['the - modifier is refused', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR '-motor' LIMIT 10) SCORE AS score RETURN n.name AS name", null, (g) => !!g.error],
      ['the + modifier is refused', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR '+motor' LIMIT 10) SCORE AS score RETURN n.name AS name", null, (g) => !!g.error],
      ['the ! modifier is refused', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR '!motor' LIMIT 10) SCORE AS score RETURN n.name AS name", null, (g) => !!g.error],
      ['parentheses are refused', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR '(motor)' LIMIT 10) SCORE AS score RETURN n.name AS name", null, (g) => !!g.error],
      ['* matches everything', "MATCH (n:A) SEARCH n IN (FULLTEXT INDEX ft FOR '*' LIMIT 10) SCORE AS score RETURN n.name AS name", null, (g) => g.rows?.length === 3],
    ];
    for (const [claim, statement, params, holds] of claims) {
      /** @type {any} */ let got;
      try {
        const r = rw.exec(db, statement, params);
        got = { rows: r.rows, columns: r.columns };
      } catch (e) {
        got = { error: /** @type {any} */ (e).category ?? 'error' };
      }
      const ok = holds(got);
      if (!ok) pin(`the instructions' claim no longer holds: ${claim}`);
      const shown = got.error ? `refused (${got.error})` : `${got.rows.length} rows: ${JSON.stringify(got.rows)}`;
      L.push(`${ok ? 'holds ' : 'BROKEN'}  ${claim}`, `        ${statement}`, `        -> ${shown}`);
    }
  } finally {
    db.free();
  }
}

// ---- write --------------------------------------------------------------------------------------------

fs.writeFileSync(path.join(out, 'prompt-schema-only.txt'), schemaOnly.text);
fs.writeFileSync(path.join(out, 'prompt-grounded.txt'), grounded.text);
fs.writeFileSync(path.join(out, 'prompts.txt'), `${L.join('\n')}\n`);
if (failed) process.exit(1);
