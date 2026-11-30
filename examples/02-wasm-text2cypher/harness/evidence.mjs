#!/usr/bin/env node
// @ts-check
/**
 * harness/evidence.mjs: the Evidence view's file (NOTES D47), derived from the evaluation.
 *
 *   node harness/evidence.mjs [--retrieval out/retrieval.json]
 *       by hand, after data/eval/results.json changes (llm-eval.mjs, --import) or retrieval does: writes
 *       data/eval/evidence.json from data/eval/results.json, data/questions.json and retrieval.mjs's
 *       totals (run `node harness/retrieval.mjs --out out` first)
 *   node harness/evidence.mjs --check --out <dir> [--retrieval <dir>/retrieval.json]
 *       the run's section: derives the file again and fails (PIN: the evidence: ...) unless the committed
 *       one is the same, byte for byte; checks its counts against results.json's own aggregates and its
 *       costs against harness/prices.mjs; then writes <dir>/evidence.txt (diffed: every number and
 *       verdict the view shows, from web/evidence.js evidenceView) and <dir>/evidence-view.json (not
 *       diffed: the same, for harness/drive.mjs to compare with the page)
 *
 * Each cell also says how many of its replies answered the prompt the page and llm-eval.mjs build today
 * (`today`): the schema-only, whole-ontology and ablation prompts are built here (web/prompts.js), the
 * focused one per question by harness/retrieval.mjs (retrieval.json `focused_prompts`), and each reply's
 * prompt is compared by its sha256, or, for a reply recorded without one (the first in-browser runs), by
 * its estimated tokens. web/evidence.js discloses a cell with replies to an earlier prompt as a limit.
 *
 * Why a derived file: results.json is about 1.2 MB, every reply with its usage, prompts' hashes and the
 * retrieval detail; the view needs the verdicts, the counts, each reply's query and why it was scored as
 * it was, and the prompts' sizes, which is a quarter of that and compresses to a tenth again. The page
 * fetches it only when the Evidence view is first shown.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { EXPLAINED, MARKS, evidenceView, gridOrder, mcnemar } from '../web/evidence.js';
import { MODELS as BROWSER_MODELS } from '../web/llm.js';
import { OPENAI_FIRST } from '../web/page-providers.js';
import { LAYERS, groundedPrompt, schemaOnlyPrompt } from '../web/prompts.js';
import { EX, openDocument } from './companies.mjs';
import { costOf } from './prices.mjs';

const args = process.argv.slice(2);
const arg = (/** @type {string} */ name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const check = args.includes('--check');
const out = arg('--out');
if (check && !out) { console.error('usage: evidence.mjs [--check --out <dir>] [--retrieval <file>]'); process.exit(2); }
const retrievalFile = arg('--retrieval') ?? path.join(out ?? path.join(EX, 'out'), 'retrieval.json');
const RESULTS = path.join(EX, 'data/eval/results.json');
const FILE = path.join(EX, 'data/eval/evidence.json');

let failed = false;
/** @param {string} what */
const pin = (what) => { failed = true; process.stderr.write(`PIN: the evidence: ${what}\n`); };
/** @param {boolean} ok @param {string} what */
const expect = (ok, what) => { if (!ok) pin(what); return ok ? 'yes' : 'NO'; };

const resultsText = fs.readFileSync(RESULTS, 'utf8');
const E = JSON.parse(resultsText);
const Q = JSON.parse(fs.readFileSync(path.join(EX, 'data/questions.json'), 'utf8'));
if (!fs.existsSync(retrievalFile)) {
  console.error(`evidence.mjs: no ${path.relative(EX, retrievalFile)}: run node harness/retrieval.mjs --out ${path.relative(EX, path.dirname(retrievalFile)) || '.'} first`);
  process.exit(2);
}
const RT = JSON.parse(fs.readFileSync(retrievalFile, 'utf8'));
if (!RT.focused_prompts) {
  console.error(`evidence.mjs: ${path.relative(EX, retrievalFile)} has no focused prompts: run node harness/retrieval.mjs --out ${path.relative(EX, path.dirname(retrievalFile)) || '.'} again`);
  process.exit(2);
}

// ---- the prompts as they are built today ------------------------------------------------------------------

const sha = (/** @type {string} */ t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
const { doc } = openDocument();
const schemaDoc = JSON.parse(fs.readFileSync(path.join(EX, 'data/companies.schema.json'), 'utf8'));
/** variant -> {sha256, tokens}, for the prompts that do not depend on the question */
const STATIC = new Map([['schema', schemaOnlyPrompt(schemaDoc)], ['grounded', groundedPrompt(doc)],
  ...LAYERS.filter((l) => l !== 'structure').map((l) => /** @type {[string, any]} */ ([`grounded-minus-${l}`, groundedPrompt(doc, { layers: LAYERS.filter((x) => x !== l) })]))]
  .map(([v, p]) => [v, { sha256: sha(p.text), tokens: p.tokens }]));
/** Today's prompt for a reply's variant and question, or null for a variant this file does not know. @param {any} r */
const todayOf = (r) => (r.variant === 'focused' ? RT.focused_prompts[r.question] ?? null : STATIC.get(r.variant) ?? null);
/**
 * How many of a cell's replies answered today's prompt: by its hash, by its estimated tokens (a reply
 * recorded without a hash), and how many answered an earlier one. @param {any[]} rs
 */
function standing(rs) {
  let hash = 0, size = 0, earlier = 0;
  for (const r of rs) {
    const t = todayOf(r);
    if (t && r.prompt?.sha256) { if (r.prompt.sha256 === t.sha256) hash++; else earlier++; }
    else if (t && r.prompt?.tokens_estimate === t.tokens) size++;
    else earlier++;
  }
  return { hash, size, earlier };
}

// ---- derive ----------------------------------------------------------------------------------------------

const ids = Q.questions.map((/** @type {any} */ q) => q.id);
const qById = new Map(Q.questions.map((/** @type {any} */ q) => [q.id, q]));
/** @type {Map<string, any[]>} */ const pairs = new Map();
for (const r of E.results) pairs.set(`${r.model}|${r.variant}`, [...(pairs.get(`${r.model}|${r.variant}`) ?? []), r]);

/** The models in the order the page lists them: the hosted ones as the OpenAI panel orders them, then the browser's, larger first. */
const hostedIds = OPENAI_FIRST.filter((m) => [...pairs.keys()].some((p) => p.startsWith(`${m}|`)));
const otherHosted = [...new Set(E.results.map((/** @type {any} */ r) => r.model))].filter((m) => !hostedIds.includes(m) && !BROWSER_MODELS.some((b) => b.id === m)).sort();
const browserIds = BROWSER_MODELS.map((b) => b.id).filter((m) => [...pairs.keys()].some((p) => p.startsWith(`${m}|`))).sort((a, b) => (sizeOf(b) - sizeOf(a)));
/** @param {string} id */
function sizeOf(id) { return Number(/(\d+(?:\.\d+)?)B/.exec(id)?.[1] ?? 0); }
/** A browser model's name as the page writes it: "Qwen3.5 4B", from its label. @param {string} id */
const browserName = (id) => String(BROWSER_MODELS.find((b) => b.id === id)?.label ?? id).replace(/\s*\(.*$/, '');
const models = [...hostedIds, ...otherHosted].map((id) => ({ id, name: id, kind: 'hosted' })).concat(browserIds.map((id) => ({ id, name: browserName(id), kind: 'browser' })));

const VARIANT_ORDER = ['schema', 'grounded', 'focused'];
const variantKey = (/** @type {string} */ v) => (VARIANT_ORDER.includes(v) ? VARIANT_ORDER.indexOf(v) : 10) + (v.startsWith('grounded-minus-') ? v : '');
const round = (/** @type {number} */ x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;

/** One reply, as the view reads it. @param {any} r */
function answer(r) {
  const mark = r.verdict === 'correct' ? 'right' : !r.reply ? 'none' : r.ran ? 'wrong' : 'failed';
  return {
    mark,
    cypher: r.reply?.cypher ?? null,
    search_text: r.reply?.search_text ?? null,
    reason: String(r.reason ?? ''),
    error: r.error && !String(r.reason ?? '').includes(String(r.error)) ? String(r.error) : null,
    findings: (r.findings ?? []).map((/** @type {any} */ f) => ({ rule: f.rule, element: f.element ?? null, message: f.message })),
    prompt_tokens: Number(r.usage?.prompt ?? 0),
  };
}

const cells = [];
/** @type {Record<string, any[]>} */ const answers = {};
const cellKeys = [...pairs.keys()].sort((a, b) => {
  const [ma, va] = a.split('|');
  const [mb, vb] = b.split('|');
  const ia = models.findIndex((m) => m.id === ma);
  const ib = models.findIndex((m) => m.id === mb);
  return ia - ib || (variantKey(va) < variantKey(vb) ? -1 : variantKey(va) > variantKey(vb) ? 1 : 0);
});
for (const key of cellKeys) {
  const [model, variant] = key.split('|');
  const rs = /** @type {any[]} */ (pairs.get(key));
  const byQ = new Map(rs.map((r) => [r.question, r]));
  const ordered = ids.map((/** @type {string} */ id) => byQ.get(id));
  const tally = (/** @type {(q: any) => boolean} */ f) => { const s = ordered.filter((r) => r && f(qById.get(r.question))); return [s.filter((r) => r.verdict === 'correct').length, s.length]; };
  const tags = Object.fromEntries(Object.keys(Q.tags).map((t) => [t, tally((q) => q.tags.includes(t))]).filter(([, v]) => /** @type {number[]} */ (v)[1]));
  const promptTokens = ordered.map((r) => Number(r?.usage?.prompt ?? 0));
  const prompt = promptTokens.reduce((a, b) => a + b, 0);
  const cached = ordered.reduce((s, r) => s + Number(r?.usage?.cached ?? 0), 0);
  const isHosted = models.find((m) => m.id === model)?.kind === 'hosted';
  const usage = { prompt, cached, completion: ordered.reduce((s, r) => s + Number(r?.usage?.completion ?? 0), 0) };
  const cost = costOf(model, usage);
  cells.push({
    model, variant, n: ordered.length,
    correct: ordered.filter((r) => r?.verdict === 'correct').length,
    controls: tally((q) => q.tags.includes('control')),
    traps: tally((q) => !q.tags.includes('control')),
    ran: ordered.filter((r) => r?.ran).length,
    no_reply: ordered.filter((r) => r && !r.reply).length,
    tags,
    prompt_tokens: { mean: round(prompt / ordered.length, 1), least: Math.min(...promptTokens), most: Math.max(...promptTokens), by: isHosted ? 'the API' : 'the model\'s tokenizer' },
    cached_share: isHosted && prompt ? round(cached / prompt) : null,
    cost_usd: cost === null ? null : round(cost),
    mean_secs: rs.some((r) => typeof r.secs === 'number') ? round(rs.reduce((t, r) => t + (r.secs ?? 0), 0) / rs.length, 1) : null,
    today: standing(ordered.filter(Boolean)),
  });
  answers[key] = ordered.map((r) => (r ? answer(r) : { mark: 'none', cypher: null, search_text: null, reason: 'not asked', error: null, findings: [], prompt_tokens: 0 }));
}

const ra = E.aggregates?.retrieval ?? null;
const evidence = {
  format: 1,
  about: 'The Evidence view\'s file, derived from data/eval/results.json by harness/evidence.mjs (NOTES D47). Do not edit it: run node harness/evidence.mjs.',
  results: { file: 'data/eval/results.json', sha256: crypto.createHash('sha256').update(resultsText).digest('hex') },
  questions: ids,
  models,
  cells,
  answers,
  retrieval: {
    evaluated: ra ? { questions: ra.questions, gold: ra.gold_elements, found: ra.found, full: ra.questions_with_full_recall } : null,
    now: { from: 'harness/retrieval.mjs', questions: RT.questions, paraphrases: RT.paraphrases },
  },
};
/**
 * The file's text: a line per top-level field and per reply, so a diff of it reads reply by reply, and
 * nothing indented beyond that (the answers are most of the file).
 * @param {Record<string, any>} e
 */
function serialize(e) {
  const top = Object.entries(e).map(([k, v]) => {
    if (k === 'answers') return ` "answers": {\n${Object.entries(v).map(([cell, as]) => `  ${JSON.stringify(cell)}: [\n${/** @type {any[]} */ (as).map((a) => `   ${JSON.stringify(a)}`).join(',\n')}\n  ]`).join(',\n')}\n }`;
    if (k === 'cells' || k === 'models') return ` ${JSON.stringify(k)}: [\n${/** @type {any[]} */ (v).map((c) => `  ${JSON.stringify(c)}`).join(',\n')}\n ]`;
    return ` ${JSON.stringify(k)}: ${JSON.stringify(v)}`;
  });
  return `{\n${top.join(',\n')}\n}\n`;
}
const text = serialize(evidence);
if (JSON.stringify(JSON.parse(text)) !== JSON.stringify(evidence)) throw new Error('evidence.mjs: the file does not read back as written');

if (!check) {
  fs.writeFileSync(FILE, text);
  console.log(`evidence.mjs: wrote data/eval/evidence.json (${Math.round(text.length / 1000)} kB, ${cells.length} cells, ${E.results.length} replies)`);
  process.exit(0);
}

// ---- check ------------------------------------------------------------------------------------------------

/** @type {string[]} */ const L = ['# The Evidence view (harness/evidence.mjs, web/evidence.js): data/eval/evidence.json, derived from data/eval/results.json', ''];
const committed = fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : '';
L.push(`data/eval/evidence.json is what results.json, questions.json and retrieval.mjs give, byte for byte: ${expect(committed === text, 'data/eval/evidence.json is not what data/eval/results.json gives: run node harness/retrieval.mjs --out out && node harness/evidence.mjs, then read its diff')}`);
L.push(`  ${cells.length} cells, ${E.results.length} replies; ${Math.round(text.length / 1000)} kB against results.json's ${Math.round(resultsText.length / 1000)} kB`);
const agg = E.aggregates?.by_model_variant ?? {};
const aggOk = cells.every((c) => {
  const a = agg[`${c.model}|${c.variant}`];
  return a && a.n === c.n && a.correct === c.correct && a.ran === c.ran && a.no_reply === c.no_reply && a.controls.correct === c.controls[0] && a.controls.n === c.controls[1] && a.traps.correct === c.traps[0] && a.traps.n === c.traps[1]
    && a.tokens.mean_prompt === c.prompt_tokens.mean && (a.cost_usd === null ? c.cost_usd === null : Math.abs(a.cost_usd - /** @type {number} */ (c.cost_usd)) < 1e-4);
}) && Object.keys(agg).length === cells.length;
L.push(`every cell's counts, prompt tokens and cost equal results.json's own aggregates: ${expect(aggOk, 'a cell differs from results.json aggregates')}`);
const tagOk = cells.every((c) => Object.entries(E.aggregates?.by_tag?.[`${c.model}|${c.variant}`] ?? {}).every(([t, v]) => `${c.tags[t]?.[0]}/${c.tags[t]?.[1]}` === v));
L.push(`every cell's counts by tag equal results.json's: ${expect(tagOk, 'a count by tag differs from results.json')}`);
L.push(`every cell answers all ${ids.length} questions once: ${expect(cells.every((c) => c.n === ids.length) && [...pairs.values()].every((rs) => rs.length === ids.length), 'a cell does not answer every question once')}`);
// one tokenizer per kind: every hosted cell of a prompt counts each question's prompt alike, and so does every browser cell
const sameCount = (/** @type {string} */ kind, /** @type {string} */ v) => {
  const cs = models.filter((m) => m.kind === kind).map((m) => answers[`${m.id}|${v}`]).filter(Boolean);
  return cs.every((a) => a.every((x, i) => x.prompt_tokens === cs[0][i].prompt_tokens));
};
L.push(`each prompt's tokens per question are the same in every hosted cell, and in every browser cell (one count per kind of model): ${expect(['schema', 'grounded', 'focused'].every((v) => sameCount('hosted', v) && sameCount('browser', v)), 'two cells count one question\'s prompt differently')}`);
L.push('replies to the prompt built today, per cell (by its hash; by its size, for a reply recorded without a hash; to an earlier prompt):');
for (const c of cells) L.push(`  ${`${c.model} ${c.variant}`.padEnd(44)} ${c.today.hash} by hash, ${c.today.size} by size, ${c.today.earlier} earlier`);
L.push(`every question has today's focused prompt from retrieval.mjs: ${expect(ids.every((q) => RT.focused_prompts[q]?.sha256), 'a question has no focused prompt in retrieval.json')}`);
L.push(`the notes read from the replies name questions that exist: ${expect(Object.keys(EXPLAINED).every((q) => ids.includes(q)), 'a note of web/evidence.js EXPLAINED names no question')}`);
L.push('');

const view = evidenceView(evidence, Q);
const pad = (/** @type {string} */ s, n = 20) => s.padEnd(n);
L.push(`## the view: ${view.cells} cells, ${view.replies} replies, ${view.of} questions (${view.controls} controls, ${view.traps} traps)`, '');

L.push('### 1. Does grounding help, and how much?');
for (const s of view.accuracy.summary) L.push(s);
for (const x of view.accuracy.pairs) L.push(`  paired: ${x.text}`);
for (const g of view.accuracy.groups) {
  L.push(`${g.title}: ${g.note}`);
  for (const r of g.rows) L.push(`  ${pad(r.name, 16)} ${r.bars.map((b) => `${b.prompt}: ${b.text}`).join(' | ')}`);
}
L.push('');
L.push('### 2. Where does it help?');
L.push(view.split.summary);
for (const r of view.split.rows) L.push(`  ${pad(`${r.name}, ${r.prompt.toLowerCase()}`, 34)} controls ${pad(r.controls.text, 9)} traps ${r.traps.text}`);
L.push(`by tag, in the order the page shows them (traps by the hosted models' lift, then the controls): ${view.tags.order.join(', ')}`);
for (const o of view.tags.options) {
  L.push(`  ${o.label}${o.note ? `: ${o.note}` : ''}`);
  for (const r of o.rows) L.push(`    ${pad(r.name, 22)} ${pad(`${r.questions} q`, 5)} ${r.bars.map((b) => `${b.prompt.toLowerCase()} ${b.text}`).join(' | ')}`);
}
L.push('');
L.push('### 3. Which questions, exactly?');
L.push(`columns: ${view.grid.columns.map((c) => `${c.name} ${c.short}`).join(', ')}`);
L.push(`marks: ${view.grid.legend.map((m) => `${m.symbol} ${m.words} ${m.n}`).join(', ')}; ${view.grid.never}`);
for (const r of view.grid.rows) L.push(`  ${r.marks.map((m) => m.symbol).join('')}  ${r.id}${r.control ? ' (control)' : ''}`);
for (const g of view.grid.groups) {
  L.push(`${g.title} (${g.items.length}):`);
  for (const i of g.items) L.push(`  ${i.id}: ${i.note}`);
}
for (const o of view.grid.orders) L.push(`order "${o.label}": ${gridOrder(view.grid, o.id).slice(0, 8).join(', ')}, ...`);
L.push('');
L.push('### 4. Which part of the ontology does the work?');
for (const s of view.ablations.summary) L.push(s);
for (const r of view.ablations.rows) {
  L.push(`  without ${r.name.toLowerCase()}: ${r.bars.map((b) => `${b.name} ${b.text}${b.lost.length ? `, lost ${b.lost.map((x) => x.id).join(' ')}` : ''}${b.gained.length ? `, gained ${b.gained.map((x) => x.id).join(' ')}` : ''}`).join(' | ')}`);
}
L.push('');
L.push('### 5. What does it cost?');
for (const r of view.cost.tokens) L.push(`  ${r.group}, ${r.prompt.toLowerCase()} (counted by ${r.by}): ${r.text}`);
for (const s of view.cost.saving) L.push(`  ${s.name}, focused against ${s.fromPrompt.toLowerCase()}: ${s.text}`);
for (const b of view.cost.billing) L.push(`  billed: ${b.text}`);
for (const [k, set] of Object.entries({ questions: view.cost.retrieval.questions, paraphrases: view.cost.retrieval.paraphrases })) {
  L.push(`  retrieval now, on the ${set.n} ${k}:`);
  for (const r of set.rows) L.push(`    ${pad(r.name, 40)} ${r.text}; ${r.detail}`);
}
L.push(`  ${view.cost.retrieval.evaluated}`);
L.push('');
L.push('### 6. What are the limits? (each is also shown beside the section it qualifies)');
for (const l of view.limits) L.push(`  [${l.for}] ${l.title}: ${l.text}`);
L.push('');

// the view's sums, recounted from the answers, so a slip in web/evidence.js is seen
const marks = Object.keys(MARKS);
const recount = view.grid.rows.every((r) => r.marks.every((m) => answers[m.cell][ids.indexOf(r.id)].mark === m.mark));
L.push(`every mark of the grid is its reply's verdict in results.json: ${expect(recount && view.grid.rows.length === ids.length, 'a mark of the grid differs from its reply')}`);
const legendOk = view.grid.legend.reduce((s, m) => s + m.n, 0) === view.grid.rows.length * view.grid.columns.length && marks.every((k) => view.grid.legend.some((m) => m.mark === k));
L.push(`the legend's counts add up to every mark: ${expect(legendOk, 'the legend does not add up')}`);
const accOk = view.accuracy.groups.every((g) => g.rows.every((r) => r.bars.every((b) => !b.measured || cells.find((c) => c.model === r.model && c.variant === b.variant)?.correct === b.correct)));
L.push(`every bar of the first chart is its cell's count: ${expect(accOk, 'a bar of the accuracy chart differs from its cell')}`);

// the paired counts, recounted from results.json's own replies, and the exact test against a direct sum of binomial terms
const rowsOf = (/** @type {string} */ m, /** @type {string} */ v) => E.results.filter((/** @type {any} */ r) => r.model === m && r.variant === v);
const verdictOf = (/** @type {any} */ r) => r.verdict === 'correct';
const pairsOk = view.accuracy.pairs.every((x) => {
  const from = new Map(rowsOf(x.model, x.from).map((/** @type {any} */ r) => [r.question, verdictOf(r)]));
  const to = new Map(rowsOf(x.model, x.to).map((/** @type {any} */ r) => [r.question, verdictOf(r)]));
  const g = ids.filter((q) => !from.get(q) && to.get(q)).length;
  const l = ids.filter((q) => from.get(q) && !to.get(q)).length;
  return g === x.gained && l === x.lost && g - l === cells.find((c) => c.model === x.model && c.variant === x.to).correct - cells.find((c) => c.model === x.model && c.variant === x.from).correct;
});
L.push(`every paired count is recounted from results.json's replies, and its net change is the two cells' difference: ${expect(pairsOk, 'a paired count differs from results.json')}`);
const choose = (/** @type {number} */ n, /** @type {number} */ k) => { let r = 1n; for (let i = 0n; i < BigInt(k); i++) r = (r * (BigInt(n) - i)) / (i + 1n); return r; };
const exact = (/** @type {number} */ b, /** @type {number} */ c) => { const n = b + c; let s = 0n; for (let i = 0; i <= Math.min(b, c); i++) s += choose(n, i); const p = Number(2n * s * 1000000n / (1n << BigInt(n))) / 1e6; return Math.min(1, p); };
L.push(`the exact test equals a sum of binomial terms (9 and 2 give 0.065, 5 and 5 give 1, 0 and 3 give 0.25): ${expect(Math.abs(mcnemar(9, 2) - exact(9, 2)) < 1e-6 && Math.abs(mcnemar(9, 2) - 0.0654) < 1e-3 && mcnemar(5, 5) === 1 && mcnemar(0, 3) === 0.25 && mcnemar(0, 0) === 1 && view.accuracy.pairs.every((x) => Math.abs(x.p - exact(x.gained, x.lost)) < 1e-6), 'the McNemar test is wrong')}`);

fs.mkdirSync(/** @type {string} */ (out), { recursive: true });
fs.writeFileSync(path.join(/** @type {string} */ (out), 'evidence.txt'), `${L.join('\n')}\n`);
fs.writeFileSync(path.join(/** @type {string} */ (out), 'evidence-view.json'), `${JSON.stringify({ view, orders: Object.fromEntries(view.grid.orders.map((o) => [o.id, gridOrder(view.grid, o.id)])) })}\n`);
process.stderr.write(`evidence.mjs: wrote evidence.txt${failed ? ' (with PIN failures)' : ''}\n`);
process.exitCode = failed ? 1 : 0;
