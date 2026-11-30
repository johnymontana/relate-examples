#!/usr/bin/env node
// @ts-check
/**
 * harness/retrieval.mjs --out <dir>: the ontology as a graph, searched by meaning (web/ontograph.js).
 *
 * Builds the ontology store (a second in-memory Relate handle, apart from the data store) from the
 * document and the vectors of data/embeddings.json, and writes <dir>/retrieval.txt:
 *   - the store: its elements by kind, edges by type, vectors, and the search indexes' answer to a
 *     probe, so a change to the graph type or the indexes is seen;
 *   - for every question with a vector, what `retrieve` returns: each element with why it was
 *     chosen (vector score, alias phrase, or the hop and the element it came from), in a stable
 *     order, scores rounded to three decimals;
 *   - where a question lists the `elements` of its gold query: the recall of three ranked lists (the
 *     vector search alone, the alias match alone and the two combined) at k = 5, 10 and 20, and of
 *     the three selections `retrieve` makes (the alias match alone, the vector search alone, and
 *     both, which ships), with their sizes; that the combination keeps every element the alias
 *     match alone selects (D19);
 *   - the same for data/paraphrases.json: ten questions reworded in words the ontology does not use,
 *     each measured against the gold elements of the question it rewords, apart from the totals.
 * It also writes <dir>/retrieval.json (not diffed): the totals of the three selections, on the questions
 * and on the paraphrases, which harness/evidence.mjs puts into data/eval/evidence.json (the Evidence
 * view's figures: D47) and checks there; and, per question, the sha256 and the estimated tokens of the
 * focused prompt built on what retrieval selects (web/prompts.js focusedPrompt, as llm-eval.mjs and the
 * page build it), which evidence.mjs compares with the prompt each focused reply of data/eval/ answered.
 * Timing and memory go to stderr, never into the file. A question of data/questions.json with no vector
 * prints `PIN: retrieval: ...` on stderr and the run exits 1 (after writing the file); the file itself
 * pins the rest, through run.sh's diff.
 *
 * Questions are data/questions.json: an array, or an object with a `questions` array, of entries
 * with `question`, optionally `id`, `elements` (the references the gold query uses) and
 * `search_text`. `--questions <file>` reads another file (development); a question of it with no
 * vector in data/embeddings.json is then embedded in Chromium, as embed.mjs does.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { DEFAULTS, MODEL, NO_WORDS, SEEDS, elements, phraseMatches, retrieve, seedRows, terms, textKey, vectorsFor, writeOntology } from '../web/ontograph.js';
import { focusedPrompt } from '../web/prompts.js';
import { EX, RELATE, openDocument } from './companies.mjs';
import { embedTexts } from './embed.mjs';

const arg = (/** @type {string} */ name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const out = arg('--out');
if (!out) { console.error('usage: retrieval.mjs --out <dir> [--questions <file>]'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

const KS = [5, 10, 20];
const pct = (/** @type {number} */ x) => (100 * x).toFixed(1).padStart(5);

/** An index reference is its node type's: the store has no element for an index. @param {string} ref */
const resolve = (ref) => { const m = /^index:([^.]+)\./.exec(ref); return m ? `node:${m[1]}` : ref; };

/** @returns {Array<{id: string, question: string, elements: string[]|null, search_text: string|null}>} */
function readQuestions() {
  const file = arg('--questions') ?? path.join(EX, 'data', 'questions.json');
  if (!fs.existsSync(file)) return [];
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const arr = Array.isArray(j) ? j : j.questions ?? [];
  return arr.filter((/** @type {any} */ q) => typeof q.question === 'string').map((/** @type {any} */ q, /** @type {number} */ i) => ({
    id: String(q.id ?? `q${i + 1}`),
    question: q.question,
    elements: Array.isArray(q.elements ?? q.gold?.elements) ? (q.elements ?? q.gold.elements).map(String) : null,
    search_text: typeof q.search_text === 'string' ? q.search_text : null,
  }));
}

process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
const engine = await rw.loadNode(RELATE);
const wasm = engine.initSync();

const { doc } = openDocument();
const els = elements(doc);
const byRef = new Map(els.map((e) => [e.ref, e]));
const embeddings = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'embeddings.json'), 'utf8'));
const questions = readQuestions();
const devFile = arg('--questions') != null;
const pfile = path.join(EX, 'data', 'paraphrases.json');
/** @type {Array<{id: string, of: string, question: string}>} */
const paraphrases = devFile || !fs.existsSync(pfile) ? [] : JSON.parse(fs.readFileSync(pfile, 'utf8')).paraphrases;

/** text -> vector, from the file; in development, a question the file lacks is embedded now. */
const known = await vectorsFor(embeddings, [...els.map((e) => e.text), ...questions.map((q) => q.question), ...paraphrases.map((p) => p.question)]);
if (devFile) {
  const lacking = questions.map((q) => q.question).filter((t) => !known.has(t));
  if (lacking.length) (await embedTexts(lacking)).forEach((v, i) => known.set(lacking[i], v));
}
for (const e of els) if (!known.has(e.text)) throw new Error(`data/embeddings.json has no vector for ${e.ref}: run node harness/embed.mjs`);

// ---- the store, with its time and memory (stderr)
const rss0 = process.memoryUsage().rss;
const mem0 = wasm.memory.buffer.byteLength;
const t0 = performance.now();
const db = new engine.RelateDb();
const exec = (/** @type {string} */ s, /** @type {any} */ p) => rw.exec(db, s, p);
const written = writeOntology(exec, els, (e) => known.get(e.text) ?? null);
const ms = performance.now() - t0;
process.stderr.write(`ontology store: ${Math.round(ms)} ms, WASM memory ${(mem0 / 1048576).toFixed(1)} -> ${(wasm.memory.buffer.byteLength / 1048576).toFixed(1)} MB, process rss +${((process.memoryUsage().rss - rss0) / 1048576).toFixed(1)} MB\n`);

const L = ['# The ontology as a graph (harness/retrieval.mjs, web/ontograph.js)', ''];
L.push(`document: ${doc.id} ${JSON.stringify(doc.version)}; model ${MODEL.id}@${MODEL.revision.slice(0, 7)} (${MODEL.dtype}, ${MODEL.dims} dimensions, ${MODEL.decimals} decimals)`);
const byKind = Object.entries(Object.groupBy(els, (e) => e.kind)).map(([k, v]) => `${k} ${v?.length}`);
L.push(`elements: ${els.length} (${byKind.join(', ')}); with a vector: ${written.vectors}`);
L.push(`edges: HAS_PROPERTY ${written.hasProperty}, FROM ${written.from}, TO ${written.to}, USES ${written.uses}`);
const graph = exec('MATCH (a:Element)-[r]->(b:Element) RETURN type(r) AS t, count(r) AS n ORDER BY t').rows.map((r) => `${r.t} ${r.n}`).join(', ');
L.push(`in the store: ${graph}`);
const cosine = (/** @type {number} */ x) => (2 * x - 1).toFixed(2);
{
  // the probe (NOTES P28 to P30): each search switched off alone, and both, in the fused statement
  const zero = new Array(MODEL.dims).fill(0);
  const own = els.find((e) => e.ref === 'node:organization') ?? els[0];
  const ownVector = /** @type {number[]} */ (known.get(own.text));
  const seeds = (/** @type {number[]} */ v, /** @type {string} */ t) => exec(SEEDS, { vector: v, terms: t, k: 5, textK: 5, floor: 0 }).rows;
  const both = seeds(zero, NO_WORDS);
  const vecOnly = seeds(ownVector, NO_WORDS);
  const wordsOnly = seeds(zero, terms('organization'));
  const best = [...vecOnly].sort((a, b) => Number(a.rank) - Number(b.rank))[0];
  const ok = both.length === 0 && vecOnly.length === 5 && vecOnly.every((r) => r.by === 'vector') && best?.ref === own.ref
    && wordsOnly.length > 0 && wordsOnly.every((r) => r.by === 'words');
  if (!ok) { process.stderr.write('PIN: retrieval: the probe of the fused SEARCH statement changed (NOTES P28 to P30)\n'); process.exitCode = 1; }
  L.push(`probe: a zero vector and NO_WORDS find nothing (${both.length} rows); ${own.ref}'s own vector alone: ${vecOnly.length} vector rows, itself first (score ${Number(best?.score).toFixed(3)}); 'organization' alone: ${wordsOnly.length} full-text rows: ${ok ? 'as expected' : 'CHANGED'}`);
}
L.push(`defaults: ${DEFAULTS.k} schema elements from the ${DEFAULTS.fetch} nearest at a floor of ${DEFAULTS.floor} (cosine ${cosine(DEFAULTS.floor)}), within ${DEFAULTS.margin} of the best, notes and entries as seeds from ${DEFAULTS.noteFloor} (cosine ${cosine(DEFAULTS.noteFloor)}), at most ${DEFAULTS.notes} guidance notes and ${DEFAULTS.recipes} cookbook entries in all, ${DEFAULTS.textK} full-text hits, a phrase shared by more than ${DEFAULTS.ambiguous} elements is ambiguous; with no seed from either search, the ${DEFAULTS.nearest} nearest schema elements by meaning, within the margin`);
L.push('');


/** @param {any} w */
const showWhy = (w) => (w.by === 'vector' ? `vector ${w.score.toFixed(3)}${w.below ? ' (the nearest, below the floor)' : ''}`
  : w.by === 'alias' ? `${w.whole ? 'alias' : 'word'} '${w.phrase}'${w.ambiguous ? ' (ambiguous, owner chosen)' : ''}`
    : `${w.role} of ${w.from}`);

const MODES = /** @type {const} */ (['alias', 'vector', 'combined']);
const schemaRef = (/** @type {string} */ ref) => { const el = byRef.get(ref); return !!el && (el.kind === 'node' || el.kind === 'relationship' || el.kind === 'property'); };

/**
 * One question measured: the three ranked lists (the vector search alone, no floor; the alias match
 * alone, whole phrases; the combination: the alias list, then the vector hits it lacks) and the three
 * selections retrieve makes (alias alone, vector alone, both), each against the gold elements.
 * @param {string} question @param {number[]} vector @param {string[]} goldRefs
 */
function measure(question, vector, goldRefs) {
  const gold = [...new Set(goldRefs.map(resolve))].filter((r) => /^(node|relationship|property):/.test(r));
  const rows = seedRows(exec, { question, vector, fetch: els.length, textK: els.length, floor: 0 });
  const v = rows.filter((r) => r.by === 'vector' && schemaRef(r.ref)).sort((a, b) => a.rank - b.rank).map((r) => r.ref);
  const a = rows.filter((r) => r.by === 'words' && schemaRef(r.ref)).sort((x, y) => x.rank - y.rank)
    .filter((r) => phraseMatches(/** @type {any} */ (byRef.get(r.ref)), question).length).map((r) => r.ref);
  const c = [...a, ...v.filter((ref) => !a.includes(ref))];
  const recall = (/** @type {string[]} */ list, /** @type {number} */ k) => gold.filter((g) => list.slice(0, k).includes(g)).length / gold.length;
  const ranked = { vector: KS.map((k) => recall(v, k)), alias: KS.map((k) => recall(a, k)), combined: KS.map((k) => recall(c, k)) };
  const selections = {
    alias: retrieve(exec, els, { question, vector: null }),
    vector: retrieve(exec, els, { question, vector, words: false }),
    combined: retrieve(exec, els, { question, vector }),
  };
  /** @type {Record<string, {size: number, got: number, missing: string[], seeds: number}>} */
  const sel = {};
  for (const m of MODES) {
    const got = new Set(selections[m].elements.map((e) => e.ref));
    sel[m] = { size: got.size, got: gold.filter((g) => got.has(g)).length, missing: gold.filter((g) => !got.has(g)), seeds: selections[m].elements.filter((e) => e.seed).length };
  }
  // the combination keeps everything the alias match alone selects (D19)
  const aliasRefs = selections.alias.elements.map((e) => e.ref);
  const combinedRefs = new Set(selections.combined.elements.map((e) => e.ref));
  const keeps = aliasRefs.every((r) => combinedRefs.has(r));
  return { gold, ranked, sel, res: selections.combined, keeps };
}

/** Running sums of a set of measured questions. */
function tally() {
  return {
    n: 0, gold: 0, full: { alias: 0, vector: 0, combined: 0 },
    ranked: { vector: [0, 0, 0], alias: [0, 0, 0], combined: [0, 0, 0] },
    got: { alias: 0, vector: 0, combined: 0 }, size: { alias: 0, vector: 0, combined: 0 }, seeds: { alias: 0, vector: 0, combined: 0 },
  };
}
/** @param {ReturnType<typeof tally>} t @param {ReturnType<typeof measure>} m */
function add(t, m) {
  t.n++;
  t.gold += m.gold.length;
  for (const k of /** @type {const} */ (['vector', 'alias', 'combined'])) m.ranked[k].forEach((x, i) => { t.ranked[k][i] += x; });
  for (const k of MODES) {
    t.got[k] += m.sel[k].got; t.size[k] += m.sel[k].size; t.seeds[k] += m.sel[k].seeds;
    if (!m.sel[k].missing.length) t.full[k]++;
  }
}
/** @param {ReturnType<typeof measure>} m */
const selCells = (m) => MODES.map((k) => `${String(m.sel[k].size).padStart(3)} ${String(m.sel[k].got).padStart(2)}`).join(' | ');
/** @param {ReturnType<typeof tally>} t @param {string} what */
function summary(t, what) {
  const out = [`mean over ${t.n} ${what}: ranked recall at ${KS.join(', ')}: vector ${t.ranked.vector.map((s) => pct(s / t.n)).join(' ')} | alias ${t.ranked.alias.map((s) => pct(s / t.n)).join(' ')} | combined ${t.ranked.combined.map((s) => pct(s / t.n)).join(' ')}`];
  const names = { alias: 'the alias match alone', vector: 'the vector search alone', combined: 'the combination (shipped)' };
  for (const k of MODES) {
    out.push(`  ${names[k].padEnd(26)} ${String(t.got[k]).padStart(3)} of ${t.gold} gold elements (${pct(t.got[k] / t.gold).trim()}%), every one for ${t.full[k]} of ${t.n}, ${(t.size[k] / t.n).toFixed(1)} elements per question (${(t.seeds[k] / t.n).toFixed(1)} chosen by search)`);
  }
  return out;
}

const header = `${'question'.padEnd(30)} ${'n'.padStart(2)}  ${KS.map((k) => `v@${k}`.padStart(5)).join(' ')} | ${KS.map((k) => `a@${k}`.padStart(5)).join(' ')} | ${KS.map((k) => `c@${k}`.padStart(5)).join(' ')} || alias:size got | vector | both`;
const row = (/** @type {string} */ id, /** @type {ReturnType<typeof measure>} */ m) => `${id.padEnd(30)} ${String(m.gold.length).padStart(2)}  ${m.ranked.vector.map(pct).join(' ')} | ${m.ranked.alias.map(pct).join(' ')} | ${m.ranked.combined.map(pct).join(' ')} || ${selCells(m)}`;

const main = tally();
/** @type {string[]} */ const table = [];
let asked = 0;
let lost = 0;
/** question id -> the focused prompt built on its selection, for retrieval.json @type {Record<string, {sha256: string, tokens: number}>} */
const focusedPrompts = {};
/** @param {string} id @param {{elements: Array<{ref: string}>}} res */
const keepPrompt = (id, res) => {
  const p = focusedPrompt(doc, res.elements.map((e) => e.ref));
  focusedPrompts[id] = { sha256: createHash('sha256').update(p.text, 'utf8').digest('hex'), tokens: p.tokens };
};

const noVector = process.argv.includes('--no-vector');
for (const q of questions) {
  const vector = noVector ? null : known.get(q.question) ?? null;
  if (!vector && !noVector) {
    L.push(`## ${q.id}: ${q.question}`, '  no vector in data/embeddings.json: skipped', '');
    // the regression run reads data/questions.json, whose every question must have its vector
    if (!devFile) { process.stderr.write(`PIN: retrieval: ${q.id} has no vector in data/embeddings.json: run node harness/embed.mjs\n`); process.exitCode = 1; }
    continue;
  }
  asked++;
  if (!q.elements || !vector) {
    const res = retrieve(exec, els, { question: q.question, vector });
    keepPrompt(q.id, res);
    L.push(`## ${q.id}: ${q.question}`, `${res.mode}: ${res.elements.length} elements, ${res.elements.filter((e) => e.seed).length} chosen by search`);
    for (const e of res.elements) L.push(`  ${e.ref.padEnd(46)} ${e.seed ? 'seed' : 'hop '}  ${e.why.map(showWhy).join(' · ')}`);
    L.push('');
    continue;
  }
  const m = measure(q.question, vector, q.elements);
  const res = m.res;
  keepPrompt(q.id, res);
  L.push(`## ${q.id}: ${q.question}`);
  L.push(`${res.mode}: ${res.elements.length} elements, ${res.elements.filter((e) => e.seed).length} chosen by search`);
  for (const e of res.elements) L.push(`  ${e.ref.padEnd(46)} ${e.seed ? 'seed' : 'hop '}  ${e.why.map(showWhy).join(' · ')}`);
  L.push(`  gold (${m.gold.length}): ranked recall at ${KS.join(', ')}: vector ${m.ranked.vector.map(pct).join(' ')} | alias ${m.ranked.alias.map(pct).join(' ')} | combined ${m.ranked.combined.map(pct).join(' ')}`);
  for (const k of MODES) L.push(`  ${`${k} selection:`.padEnd(20)} ${String(m.sel[k].size).padStart(3)} elements hold ${m.sel[k].got} of ${m.gold.length} gold${m.sel[k].missing.length ? `; missing ${m.sel[k].missing.join(', ')}` : ''}`);
  if (!m.keeps) { lost++; process.stderr.write(`PIN: retrieval: ${q.id}: the combination drops an element the alias match alone selects (D19)\n`); process.exitCode = 1; }
  add(main, m);
  table.push(row(q.id, m));
  L.push('');
}

/** The totals of a tally, for retrieval.json. @param {ReturnType<typeof tally>} t */
const totals = (t) => ({ n: t.n, gold: t.gold, ...Object.fromEntries(MODES.map((k) => [k, { got: t.got[k], full: t.full[k], size: t.size[k], seeds: t.seeds[k] }])) });
/** @type {Record<string, any>} */ const json = { format: 1, questions: null, paraphrases: null };
if (main.n) json.questions = totals(main);
if (!devFile && !noVector) json.focused_prompts = focusedPrompts;

if (main.n) {
  L.push('# Recall against the gold queries\' elements', '');
  L.push('Per question, the share of the gold elements (node types, relationship types, properties; an index counts as its node type) found in the first k of three ranked lists, each among the');
  L.push('node types, relationship types and properties alone: the vector search alone, the alias match alone (a whole alias, name or label in the question), and the combination (the alias list,');
  L.push('then the vector hits it lacks). Then the three selections retrieve makes, each as `size got`: the alias match alone (no vector), the vector search alone (no words), and both (what ships).', '');
  L.push(header, ...table, '');
  L.push(...summary(main, 'questions'));
  L.push(`the combination keeps every element the alias match alone selects: ${lost ? `NO (${lost} questions)` : 'yes'}`);
}

// ---- paraphrases: the same questions in words the ontology does not use (data/paraphrases.json)
if (paraphrases.length && !noVector) {
  L.push('', '# Paraphrases (data/paraphrases.json): questions reworded away from the ontology\'s words', '');
  L.push('Each rewords a question of data/questions.json and is measured against its gold elements, as above. Not part of the totals above.', '');
  const para = tally();
  /** @type {string[]} */ const ptable = [];
  for (const p of paraphrases) {
    const of = questions.find((q) => q.id === p.of);
    const vector = known.get(p.question) ?? null;
    if (!of?.elements || !vector) {
      L.push(`${p.id}: ${!of ? `no question ${p.of}` : 'no vector in data/embeddings.json: run node harness/embed.mjs'}`);
      process.stderr.write(`PIN: retrieval: paraphrase ${p.id}: ${!of ? `no question ${p.of}` : 'no vector'}\n`);
      process.exitCode = 1;
      continue;
    }
    const m = measure(p.question, vector, of.elements);
    L.push(`${p.id}: ${p.question}`);
    for (const k of MODES) L.push(`  ${`${k} selection:`.padEnd(20)} ${String(m.sel[k].size).padStart(3)} elements hold ${m.sel[k].got} of ${m.gold.length} gold${m.sel[k].missing.length ? `; missing ${m.sel[k].missing.join(', ')}` : ''}`);
    if (!m.keeps) { process.stderr.write(`PIN: retrieval: ${p.id}: the combination drops an element the alias match alone selects (D19)\n`); process.exitCode = 1; }
    add(para, m);
    ptable.push(row(p.id, m));
  }
  L.push('', header, ...ptable, '', ...summary(para, 'paraphrases'));
  json.paraphrases = totals(para);
}
if (!asked) {
  L.push('(no question with a vector yet: data/questions.json is missing or its texts are not in data/embeddings.json)');
}
L.push('');
fs.writeFileSync(path.join(out, 'retrieval.txt'), L.join('\n'));
fs.writeFileSync(path.join(out, 'retrieval.json'), `${JSON.stringify(json, null, 1)}\n`);
db.free();
void textKey;
