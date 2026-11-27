#!/usr/bin/env node
// @ts-check
/**
 * harness/llm-eval-webllm.mjs: the in-browser models on the 43 known questions, measured. Local and
 * opt-in: it needs a WebGPU-capable Chrome (Playwright's `chrome` channel: the system Chrome, which
 * reaches the real GPU even headless; Playwright's own Chromium falls back to SwiftShader without
 * 16-bit shaders) and downloads the models once into a persistent profile under .cache/ex02-chrome/,
 * served on a fixed port (EX02_EVAL_PORT, default 8712) because the browser's caches are per origin.
 * run.sh never runs it and nothing it writes is diffed: model output depends on the GPU.
 *
 *   node harness/llm-eval-webllm.mjs [--model <id>|all] [--questions <id>,<id>...] [--out out/llm] [--headed]
 *
 * For each model: load the page (dist/, served as Pages would) with the in-browser provider, load the
 * model, then ask every known question through window.ex02.ask, exactly as the Ask button does: the
 * focused prompt on the grounded side (the full ontology does not fit these models' context), the
 * schema-only prompt on the other. The page lints, runs and scores each reply against the question's
 * reference query (web/score.js); this script only collects what the page decided:
 *   ran        the reply was a query, and Relate planned and ran it
 *   correct    the page's verdict against the reference answer
 * and the time each question took. out/llm/<model>.txt holds the table and every query; stdout a summary.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { start } from '../../../lib/serve.mjs';
import { MODELS } from '../web/llm.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = path.resolve(EX, '../..');
const args = process.argv.slice(2);
const opt = (/** @type {string} */ k, /** @type {string} */ d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const which = opt('--model', MODELS[0].id);
const outDir = path.resolve(opt('--out', path.join(EX, 'out', 'llm')));
const headed = args.includes('--headed');
const models = which === 'all' ? MODELS.map((m) => m.id) : [which];
const known = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'questions.json'), 'utf8')).questions;
const only = opt('--questions', '');
const questions = only ? known.filter((/** @type {any} */ q) => only.split(',').includes(q.id)) : known;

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
const ctx = await chromium.launchPersistentContext(path.join(ROOT, '.cache', 'ex02-chrome'), { channel: 'chrome', headless: !headed });
try {
  for (const id of models) {
    const page = await ctx.newPage();
    page.setDefaultTimeout(0);
    await page.addInitScript((m) => { try { localStorage.setItem('ex02.model', m); } catch { /* storage is off */ } }, id);
    await page.goto(`${server.base}?provider=browser`);
    await page.waitForFunction(() => document.body.dataset.boot === 'ready', null, { timeout: 120000 });
    await page.waitForFunction(() => { const b = /** @type {any} */ (window).ex02.store().providers?.browser; return b && !/^checking/.test(b.reason ?? ''); }, null, { timeout: 30000 });
    const status = await page.evaluate(() => /** @type {any} */ (window).ex02.store().providers.browser);
    if (!status.available) {
      console.log(`${id}: unavailable here: ${status.reason}`);
      await page.close();
      continue;
    }
    // press Load unless the cache loaded it by itself
    const t0 = Date.now();
    if (!status.ready && !status.loading) await page.click('[data-testid="load-model"]');
    let last = '';
    for (;;) {
      const s = await page.evaluate(() => /** @type {any} */ (window).ex02.store().providers.browser);
      if (s.ready) break;
      if (!s.loading && s.reason) { console.log(`${id}: FAILED to load: ${s.reason}`); break; }
      if (s.text && s.text !== last && Date.now() - t0 > 2000) { console.log(`  ${s.text}`); last = s.text; }
      await page.waitForTimeout(5000);
    }
    if (!(await page.evaluate(() => /** @type {any} */ (window).ex02.store().providers.browser.ready))) { await page.close(); continue; }
    const loadSecs = (Date.now() - t0) / 1000;
    console.log(`${id}: loaded in ${loadSecs.toFixed(0)} s`);

    const gpu = 'GPU: this machine\'s (the system Chrome)';
    const tally = { schema: { ran: 0, correct: 0, secs: 0 }, grounded: { ran: 0, correct: 0, secs: 0 } };
    const table = ['| question | schema ran/correct | grounded ran/correct | s (schema, grounded) |', '|---|---|---|---|'];
    const lines = [`# ${id} on ${questions.length} questions (harness/llm-eval-webllm.mjs; not diffed)`, gpu, `load: ${loadSecs.toFixed(0)} s`];
    for (const q of questions) {
      const t1 = Date.now();
      const a = await page.evaluate((input) => /** @type {any} */ (window).ex02.ask(input), { question: q.question, questionId: q.id });
      const secs = (Date.now() - t1) / 1000;
      const mark = (/** @type {any} */ s) => {
        const ran = s.run?.outcome === 'rows' || s.run?.outcome === 'empty';
        const correct = s.score?.verdict === 'correct';
        return { ran, correct, text: `${ran ? 'y' : 'n'}/${correct ? 'y' : 'n'}` };
      };
      const m = { schema: mark(a.sides.schema), grounded: mark(a.sides.grounded) };
      for (const v of /** @type {const} */ (['schema', 'grounded'])) { tally[v].ran += Number(m[v].ran); tally[v].correct += Number(m[v].correct); }
      tally.schema.secs += secs / 2;
      tally.grounded.secs += secs / 2;
      table.push(`| ${q.id} | ${m.schema.text} | ${m.grounded.text} | ${secs.toFixed(1)} (both) |`);
      lines.push('', `## ${q.id}: ${q.question}`, '');
      for (const v of /** @type {const} */ (['schema', 'grounded'])) {
        const s = a.sides[v];
        lines.push(`${v} (${s.prompt?.name ?? 'no prompt'}, ${s.reply?.outcome ?? 'no reply'}; run ${s.run?.outcome ?? '-'}; ${s.score?.verdict ?? 'unscored'}${s.score ? `: ${s.score.reason}` : ''}):`,
          s.reply?.cypher ?? '(no query)', `  findings: ${(s.findings ?? []).map((/** @type {any} */ f) => f.rule).join(', ') || 'none'}`);
      }
      console.log(`  ${m.schema.text} ${m.grounded.text}  ${secs.toFixed(1)}s  ${q.id}`);
    }
    const n = questions.length;
    const sum = (/** @type {{ran: number, correct: number}} */ t) => `ran ${t.ran}/${n}, correct ${t.correct}/${n}`;
    const summary = [`schema only: ${sum(tally.schema)}`, `grounded (focused): ${sum(tally.grounded)}`];
    const name = `${id}.txt`;
    fs.writeFileSync(path.join(outDir, name), [...lines.slice(0, 3), ...summary, '', ...table, ...lines.slice(3), ''].join('\n'));
    console.log(`${id}:\n  ${summary.join('\n  ')}\n  -> ${path.relative(process.cwd(), path.join(outDir, name))}`);
    await page.close();
  }
} finally {
  await ctx.close();
  await server.close();
}
