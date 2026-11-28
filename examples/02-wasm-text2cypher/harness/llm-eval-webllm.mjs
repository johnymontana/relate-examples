#!/usr/bin/env node
// @ts-check
/**
 * harness/llm-eval-webllm.mjs: the in-browser models on the known questions, measured through the page
 * itself. Local and opt-in: it needs a WebGPU-capable Chrome (Playwright's `chrome` channel: the
 * system Chrome, which reaches the real GPU even headless; Playwright's own Chromium falls back to
 * SwiftShader without 16-bit shaders: W4). The models download once into a dedicated profile,
 * .cache/ex02/chrome/ (never the visitor's own Chrome profile), and the page is served on a fixed port
 * (EX02_EVAL_PORT, default 8712), because the browser's caches are per origin. run.sh never runs it and
 * nothing it writes is diffed: a model's output depends on the GPU.
 *
 *   node harness/llm-eval-webllm.mjs [--model <id>|all] [--questions <id>,<id>...] [--typed "<question>|<question>"]
 *                                    [--variants schema,focused] [--out out/llm] [--headed]
 *
 * For each model: open the page (dist/, served as Pages would) with ?provider=browser, load the model,
 * then ask each question through window.ex02.ask, exactly as the Ask button does: the focused prompt on
 * the grounded side (the whole ontology does not fit these models' context: D16, D17), the schema-only
 * prompt on the other. A known question is scored against its reference query by the page
 * (web/score.js); a typed one (--typed) has no reference, and its question is embedded in the tab for
 * retrieval (D30). This script only collects what the page decided:
 *   ran        the reply was a query, and Relate planned and ran it
 *   correct    the page's verdict against the reference answer (known questions only)
 * with each ask's time, the retrieval it rested on and every query. out/llm/<model>.txt holds the table
 * and the queries; stdout a summary.
 *
 * --variants names the rows written to <out>/<model>.json for llm-eval.mjs --import (default both,
 * `schema` and `focused`). An ask on the page always runs both sides, so `--variants focused` still asks
 * the schema-only prompt (its reply is in the .txt) but writes no schema row, and an import then
 * replaces the focused cell alone: the way to re-measure the grounded side after a change to retrieval
 * or the focused prompt without replacing a schema-only cell whose prompt did not change.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { start } from '../../../lib/serve.mjs';
import { MODELS } from '../web/llm.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(EX, '../..');
/** The dedicated profile: the downloaded models live in its Cache Storage, for the eval origin only. */
export const PROFILE = path.join(ROOT, '.cache', 'ex02', 'chrome');
const args = process.argv.slice(2);
const opt = (/** @type {string} */ k, /** @type {string} */ d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const which = opt('--model', MODELS[0].id);
const outDir = path.resolve(opt('--out', path.join(EX, 'out', 'llm')));
const headed = args.includes('--headed');
const models = which === 'all' ? MODELS.map((m) => m.id) : [which];
const known = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'questions.json'), 'utf8')).questions;
const only = opt('--questions', '');
const typed = opt('--typed', '').split('|').map((s) => s.trim()).filter(Boolean);
const variants = opt('--variants', 'schema,focused').split(',').map((s) => s.trim()).filter(Boolean);
if (!variants.length || variants.some((v) => v !== 'schema' && v !== 'focused')) {
  console.error('llm-eval-webllm.mjs: --variants takes schema, focused or both');
  process.exit(2);
}
/** @type {Array<{id: string | null, question: string}>} */
const questions = [
  ...(only ? known.filter((/** @type {any} */ q) => only.split(',').includes(q.id)) : typed.length ? [] : known).map((/** @type {any} */ q) => ({ id: q.id, question: q.question })),
  ...typed.map((t) => ({ id: null, question: t })),
];

if (!fs.existsSync(path.join(EX, 'dist', 'index.html'))) {
  console.error('llm-eval-webllm.mjs: no dist/: run npm run build first');
  process.exit(2);
}
if (!questions.length) {
  console.error('llm-eval-webllm.mjs: no such question');
  process.exit(2);
}

fs.mkdirSync(outDir, { recursive: true });
// A fixed port: Cache Storage is per origin, so the downloaded models are reused only on the same one.
const server = await start({ example: '02-wasm-text2cypher', port: Number(process.env.EX02_EVAL_PORT ?? 8712) });
const ctx = await chromium.launchPersistentContext(PROFILE, { channel: 'chrome', headless: !headed, env: { ...process.env, OPENAI_API_KEY: '' } });
// The profile persists, and Pages' max-age=600 would let it serve yesterday's app.js (its name is not
// versioned): the page's own files are always fetched again (a route turns the HTTP cache off). The
// models live in Cache Storage, which this does not touch.
await ctx.route(`${new URL(server.base).origin}/**`, (route) => route.continue());
const providerState = (/** @type {import('playwright').Page} */ page) => page.evaluate(() => /** @type {any} */ (window).ex02.store().providers?.browser ?? null);
try {
  for (const id of models) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(0);
    /** @type {string[]} */ const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.addInitScript((m) => { try { localStorage.setItem('ex02.model', m); } catch { /* storage is off */ } }, id);
    await page.goto(`${server.base}?provider=browser`);
    await page.waitForFunction(() => document.body.dataset.boot === 'ready', null, { timeout: 120000 });
    await page.waitForFunction(() => { const b = /** @type {any} */ (window).ex02.store().providers?.browser; return b && !/^checking/.test(b.reason ?? ''); }, null, { timeout: 30000 });
    const status = await providerState(page);
    if (!status.available) {
      console.log(`${id}: unavailable here: ${status.reason}`);
      await page.close();
      continue;
    }
    const adapter = await page.evaluate(async () => { const a = await /** @type {any} */ (navigator).gpu?.requestAdapter(); const i = a?.info ?? {}; return [i.vendor, i.architecture, i.description].filter(Boolean).join(' ') || 'unknown'; });
    // press Load, as a visitor would
    const t0 = Date.now();
    if (!status.ready && !status.loading) await page.click('[data-testid="load-model"]');
    let last = '';
    for (;;) {
      const s = await providerState(page);
      if (s.ready) break;
      if (!s.loading && s.reason) { console.log(`${id}: FAILED to load: ${s.reason}`); break; }
      if (s.text && s.text !== last && Date.now() - t0 > 2000) { console.log(`  ${s.text}`); last = s.text; }
      await page.waitForTimeout(2000);
    }
    if (!(await providerState(page)).ready) { await page.close(); continue; }
    const loadSecs = (Date.now() - t0) / 1000;
    console.log(`${id}: loaded in ${loadSecs.toFixed(1)} s (GPU: ${adapter})`);

    /** @type {Array<Record<string, any>>} what each side did, for data/eval (llm-eval.mjs --import) */
    const records = [];
    const tally = { schema: { ran: 0, correct: 0 }, grounded: { ran: 0, correct: 0 } };
    let knownN = 0;
    let secsAll = 0;
    const table = ['| question | schema ran/correct | grounded ran/correct | retrieval | s (both sides) |', '|---|---|---|---|---|'];
    const lines = [`# ${id} on ${questions.length} questions (harness/llm-eval-webllm.mjs; not diffed)`, `GPU: ${adapter} (the system Chrome${headed ? ', headed' : ', headless'})`, `load: ${loadSecs.toFixed(1)} s`];
    for (const q of questions) {
      const t1 = Date.now();
      const a = await page.evaluate((input) => /** @type {any} */ (window).ex02.ask(input), { question: q.question, questionId: q.id });
      const secs = (Date.now() - t1) / 1000;
      secsAll += secs;
      const mark = (/** @type {any} */ s) => {
        const ran = s.run?.outcome === 'rows' || s.run?.outcome === 'empty';
        const correct = s.score?.verdict === 'correct';
        return { ran, correct, text: `${ran ? 'y' : 'n'}/${q.id ? (correct ? 'y' : 'n') : '-'}` };
      };
      const m = { schema: mark(a.sides.schema), grounded: mark(a.sides.grounded) };
      if (q.id) knownN++;
      for (const v of /** @type {const} */ (['schema', 'grounded'])) { tally[v].ran += Number(m[v].ran); tally[v].correct += Number(m[v].correct); }
      const r = a.retrieval;
      const retrieval = r ? `${r.mode}, ${r.elements.length} elements${r.vectorSource ? `, vector ${r.vectorSource}` : ''}` : '-';
      const label = q.id ?? `typed: ${q.question}`;
      table.push(`| ${label} | ${m.schema.text} | ${m.grounded.text} | ${retrieval} | ${secs.toFixed(1)} |`);
      lines.push('', `## ${label}${q.id ? `: ${q.question}` : ''}`, '', `retrieval: ${retrieval}${r?.vectorReason ? ` (${r.vectorReason})` : ''}; ${a.phase}${a.error ? `: ${a.error}` : ''}`);
      for (const v of /** @type {const} */ (['schema', 'grounded'])) {
        const s = a.sides[v];
        lines.push(`${v} (${s.prompt?.name ?? 'no prompt'}, ${s.prompt?.tokens ?? '?'} estimated tokens; reply ${s.reply?.outcome ?? 'none'}${s.reply?.message ? ` (${s.reply.message})` : ''}; usage ${JSON.stringify(s.reply?.usage ?? null)}; run ${s.run?.outcome ?? '-'}${s.run?.error ? ` (${s.run.error})` : ''}; ${s.score ? `${s.score.verdict}: ${s.score.reason}` : 'unscored'}):`,
          s.reply?.cypher ?? `(no query)${s.reply?.text ? `; it wrote: ${JSON.stringify(s.reply.text.slice(0, 600))}` : ""}`, `  search_text: ${s.reply?.searchText ?? 'null'}${s.vector ? ` (vector ${s.vector.outcome}, ${s.vector.source ?? 'none'})` : ''}`,
          `  findings: ${(s.findings ?? []).map((/** @type {any} */ f) => f.rule).join(', ') || 'none'}`);
      }
      if (q.id) {
        for (const [v, side] of /** @type {const} */ ([['schema', 'schema'], ['focused', 'grounded']])) {
          if (!variants.includes(v)) continue;
          const s = a.sides[side];
          const u = s.reply?.usage ?? {};
          records.push({
            model: id, variant: v, question: q.id, secs: Math.round(secs * 10) / 10,
            // the hash of the prompt as sent, as llm-eval.mjs keeps it, so a later change to a prompt is seen
            prompt: { ...(typeof s.prompt?.text === 'string' ? { sha256: createHash('sha256').update(s.prompt.text, 'utf8').digest('hex') } : {}), tokens_estimate: s.prompt?.tokens ?? 0 },
            reply: s.reply?.cypher != null ? { cypher: s.reply.cypher, search_text: s.reply.searchText ?? null } : null,
            problem: s.reply?.cypher != null ? null : (s.reply?.outcome ?? 'unavailable'),
            message: s.reply?.cypher != null ? null : (s.reply?.message ?? null),
            ran: m[side].ran, error: m[side].ran ? null : String(s.run?.error ?? s.reply?.message ?? '').split('\n')[0] || null,
            rows: m[side].ran ? (s.run?.total ?? s.run?.rows?.length ?? null) : null,
            columns: s.run?.columns ?? undefined,
            verdict: s.score?.verdict === 'correct' ? 'correct' : 'wrong',
            reason: s.score?.reason ?? `no usable reply: ${s.reply?.outcome ?? 'none'}`,
            findings: (s.findings ?? []).map((/** @type {any} */ f) => ({ rule: f.rule, element: f.element ?? null, message: f.message })),
            usage: { prompt: u.prompt ?? 0, completion: u.completion ?? 0, reasoning: 0, cached: 0, total: u.total ?? 0 },
            ...(side === 'grounded' && r ? { retrieval_elements: r.elements.length } : {}),
          });
        }
        fs.writeFileSync(path.join(outDir, `${id}.json`), `${JSON.stringify({ format: 1, model: id, adapter, load_secs: loadSecs, results: records }, null, 1)}\n`);
      }
      console.log(`  ${m.schema.text} ${m.grounded.text}  ${secs.toFixed(1)}s  ${label}`);
    }
    const sum = (/** @type {{ran: number, correct: number}} */ t) => `ran ${t.ran}/${questions.length}${knownN ? `, correct ${t.correct}/${knownN}` : ''}`;
    const summary = [`schema only: ${sum(tally.schema)}`, `grounded (focused): ${sum(tally.grounded)}`, `asks took ${(secsAll / questions.length).toFixed(1)} s on average (both sides)`,
      ...(errors.length ? [`page errors: ${errors.slice(0, 5).join(' | ')}`] : [])];
    const name = `${id}.txt`;
    fs.writeFileSync(path.join(outDir, name), [...lines.slice(0, 3), ...summary, '', ...table, ...lines.slice(3), ''].join('\n'));
    console.log(`${id}:\n  ${summary.join('\n  ')}\n  -> ${path.relative(process.cwd(), path.join(outDir, name))}`);
    await page.close();
  }
} finally {
  await ctx.close();
  await server.close();
}
