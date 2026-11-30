#!/usr/bin/env node
// @ts-check
/**
 * harness/nl-record.mjs: the model's replies to the sample requests, recorded from the real model
 * in the page and written to data/nl-canned.json. Local and by hand: run.sh never runs it, since
 * the model needs a GPU and its output is not byte-stable across machines (ADR-0004, ADR-0027).
 *
 *   node harness/nl-record.mjs --published              record every sample, rewrite data/nl-canned.json
 *   node harness/nl-record.mjs --published --check      record, compare with the file, write nothing (exit 1 on a difference)
 *   node harness/nl-record.mjs --published --smoke      record nothing: load the model, then use the block as a visitor
 *                                                       would, with a question no sample has and a change applied and undone
 *   node harness/nl-record.mjs --model <dir> ...        the same, with weights from a directory in place of the published ones
 *   node harness/nl-record.mjs --model <dir> --serve    serve the page and those weights, to try ?nl=live by hand
 *   options: --headed (show the browser); EX03_NL_MODEL instead of --model; EX03_NL_PORT for --serve (default 8713)
 *
 * --published loads the weights the page pins (web/nl-model.js PUBLISHED_MODEL), from the Hugging
 * Face Hub, as a visitor's browser does. --model <dir> is for a model that is not published yet:
 * <dir> holds it as WebLLM loads it (mlc-chat-config.json, tensor-cache.json, the
 * params_shard_*.bin files and the tokenizer), and it is served from this machine, under the
 * page's own origin (the page loads development weights from nowhere else: web/ask.js
 * liveModelUrl). Either way the base model's WebGPU library comes from where web/nl-model.js
 * MODEL_LIB pins it.
 *
 * What it does:
 *   1. builds dist/ and serves it as GitHub Pages would (lib/serve.mjs), with a directory's weights beside it;
 *   2. opens the page with ?nl=live in the system Chrome, which reaches the real GPU even headless.
 *      Playwright's own Chromium has no 16-bit shaders (NOTES.md L3). The browser profile is a
 *      throwaway, so no weights from an earlier model are served from a cache;
 *   3. checks what the page relies on of WebLLM, each by doing it: a library that does not match
 *      its pinned hash is refused (L2), the weights are cached under WebLLM's own names (L1), and
 *      a fine-tune's weights run with the base model's library (L4);
 *   4. plays each scripted conversation to its end and puts every sample request
 *      (harness/nl-samples.mjs) to the model once per mode, through the page's own code
 *      (window.ex03.ask.generate): the prompt is the page's, and its hash must be the one
 *      harness/nl.mjs builds in Node for the same store;
 *   5. judges each reply against the sample's reference (harness/nl.mjs judge), and writes the
 *      replies as the model gave them, each with its prompt's hash and its verdict.
 *
 * A reply is never edited. When a sample's reply is wrong the choices are to keep it, marked as it
 * is, or to drop the sample. After a re-recording, `./run.sh` shows what moved in out/nl.txt.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import * as rw from '../../../lib/relate_wasm.mjs';
import { start } from '../../../lib/serve.mjs';
import { build } from '../build.mjs';
import { RELATE } from '../web/memory.js';
import { MODES } from '../web/nl.js';
import { MODEL, MODEL_LIB, PUBLISHED_MODEL, appConfig, promptOf } from '../web/nl-model.js';
import { SCENARIOS, openStore, verdictOf } from './nl.mjs';
import { SAMPLES } from './nl-samples.mjs';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(EX, 'data', 'nl-canned.json');
const argv = process.argv.slice(2);
const arg = (/** @type {string} */ name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1]; };
const published = argv.includes('--published');
const modelDir = published ? '' : path.resolve(arg('--model') ?? process.env.EX03_NL_MODEL ?? '');
if (published ? (!PUBLISHED_MODEL.url || argv.includes('--serve')) : ((!arg('--model') && !process.env.EX03_NL_MODEL) || !fs.existsSync(path.join(modelDir, 'mlc-chat-config.json')))) {
  process.stderr.write('usage: node harness/nl-record.mjs --published [--check|--smoke] [--headed]\n       node harness/nl-record.mjs --model <directory with mlc-chat-config.json and the weights> [--check|--smoke|--serve] [--headed]\n');
  process.exit(2);
}
/** What the recording says it was made from: the published repository at its revision, or the directory's name. */
const name = published ? PUBLISHED_MODEL.url.replace(/^https:\/\/huggingface\.co\//, '').replace(/\/resolve\/([^/]+)\/$/, '@$1') : path.basename(modelDir);
/** The model's own URL for the page: nothing to add for the published one. */
const modelParam = published ? '' : `&nl-model=${encodeURIComponent(`models/${name}/`)}`;
const sha256 = async (/** @type {string} */ file) => {
  if (!published) return createHash('sha256').update(fs.readFileSync(path.join(modelDir, file))).digest('hex');
  const res = await fetch(new URL(file, PUBLISHED_MODEL.url));
  if (!res.ok) throw new Error(`${file}: HTTP ${res.status} from the published weights`);
  return createHash('sha256').update(Buffer.from(await res.arrayBuffer())).digest('hex');
};
const say = (/** @type {string} */ s) => process.stdout.write(`${s}\n`);

await build(path.join(EX, 'dist'), { staleRecordings: true });
// WebLLM asks for <model url>resolve/main/<file>
const server = await start({ example: '03-wasm-agent-memory', port: argv.includes('--serve') ? Number(process.env.EX03_NL_PORT ?? 8713) : 0, routes: published ? {} : { [`models/${name}/resolve/main/`]: modelDir } });
const pageUrl = (/** @type {string} */ scenario) => `${server.base}?scenario=${scenario}&test=1&nl=live${modelParam}`;

if (argv.includes('--serve')) {
  say(`serving dist/ and ${name}: open in a browser with WebGPU`);
  say(`  ${server.base}?nl=live${modelParam}`);
  say('Ctrl-C stops it.');
  await new Promise(() => {});
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ex03-nl-chrome-'));
const browser = await chromium.launchPersistentContext(profile, { channel: 'chrome', headless: !argv.includes('--headed') });
let code = 0;
try {
  const page = await browser.newPage();
  /** @type {string[]} */ const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(pageUrl(SCENARIOS[0]));
  await page.waitForFunction(() => ['1', 'failed'].includes(document.body.dataset.ready ?? ''), null, { timeout: 120000 });
  await page.evaluate(() => /** @type {any} */ (window).ex03.ask.ready);
  const live = await page.evaluate(() => /** @type {any} */ (window).ex03.ask.state().live);
  if (live.status !== 'idle') throw new Error(`the page cannot load the model here: ${live.status}${live.why ? ` (${live.why})` : ''}`);
  const chrome = `Chrome ${/Chrome\/([\d.]+)/.exec(await page.evaluate(() => navigator.userAgent))?.[1] ?? '?'}`;
  say(`${chrome}: WebGPU with 16-bit shaders: yes`);

  // L2: a library that is not the pinned one is refused before anything runs
  const webllm = `./assets/web-llm-${JSON.parse(fs.readFileSync(path.join(EX, 'node_modules/@mlc-ai/web-llm/package.json'), 'utf8')).version}/web-llm.js`;
  const cfg = appConfig(published ? PUBLISHED_MODEL.url : new URL(`models/${name}/`, server.base).href);
  const refused = await page.evaluate(async ({ lib, config, id }) => {
    const w = await import(new URL(lib, location.href).href);
    config.model_list[0].integrity = { model_lib: `sha256-${'A'.repeat(43)}=` };
    try { await w.CreateMLCEngine(id, { appConfig: config }); return 'loaded'; } catch (e) { return `${/** @type {any} */ (e)?.name}: ${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}`; }
  }, { lib: webllm, config: cfg, id: MODEL.id });
  say(`L2 a model library that does not match its hash: ${refused}`);
  if (refused === 'loaded') throw new Error('WebLLM loaded a library that did not match its integrity hash');

  // the model itself, as the visitor loads it
  await page.click('[data-testid="tab-hood"]');
  await page.click('[data-testid="ask-load"]');
  await page.waitForFunction(() => ['ready', 'failed'].includes(/** @type {any} */ (window).ex03.ask.state().live.status), null, { timeout: 900000, polling: 1000 });
  const loaded = await page.evaluate(() => /** @type {any} */ (window).ex03.ask.state().live);
  if (loaded.status !== 'ready') throw new Error(`the model did not load: ${loaded.why}\n${errors.slice(0, 5).join('\n')}`);
  const caches = await page.evaluate(async () => (await caches.keys()).sort());
  say(`L1 the Cache API names after loading: ${caches.join(', ')}`);
  say(`L4 ${name} loaded with ${MODEL_LIB.url.split('/').pop()}`);

  if (argv.includes('--smoke')) {
    // live mode end to end, through the form and the buttons: nothing here is a sample, so nothing is recorded
    const settled = (/** @type {string[]} */ outcomes) => page.waitForFunction((want) => document.body.dataset.busy === '0' && want.includes(/** @type {HTMLElement} */ (document.querySelector('#ask')).dataset.outcome ?? ''), outcomes, { timeout: 300000, polling: 500 });
    const status = async () => ((await page.textContent('[data-testid="ask-status"]')) ?? '').replace(/\s+/g, ' ').trim();
    const type = async (/** @type {string} */ text) => { await page.fill('[data-testid="ask-input"]', text); await page.click('[data-testid="ask-send"]'); };
    await page.evaluate(() => /** @type {any} */ (window).ex03.playAll());
    await page.waitForFunction(() => document.body.dataset.busy === '0' && /** @type {any} */ (window).ex03.state().cursor === /** @type {any} */ (window).ex03.state().steps);
    await type('What do we know about Dana?');
    await settled(['read-ran', 'read-refused', 'declined', 'error']);
    const read = await page.evaluate(() => /** @type {any} */ (window).ex03.ask.state().last);
    say(`a question no sample has: ${read.outcome}, from the ${read.source?.from}; ${read.rows ?? 0} rows: ${(await page.inputValue('[data-testid="cypher"]')).replace(/\s+/g, ' ')}`);
    await page.check('[data-testid="ask-changes"]');
    await type('Note that the deploy freeze starts on Friday');
    await settled(['preview', 'preview-refused', 'read-ran', 'read-refused', 'declined', 'error']);
    const dry = await page.evaluate(() => /** @type {any} */ (window).ex03.ask.state());
    say(`a change, with "Allow changes" on: ${dry.last.outcome}; it would add ${dry.pending?.check.changes?.added.length ?? 0}; the checks ${dry.pending?.check.ok ? 'pass' : `stop it (${dry.pending?.check.problems.join('; ')})`}`);
    if (dry.pending?.check.ok) {
      await page.click('[data-testid="ask-apply"]');
      await settled(['applied', 'applied-differently', 'not-applied', 'error']);
      say(`Apply: ${await status()}`);
      await page.click('[data-testid="ask-undo"]');
      await settled(['undone', 'not-undone', 'error']);
      say(`Undo last change: ${await status()}`);
    }
    const ok = read.outcome === 'read-ran' && read.source?.from === 'model' && dry.pending?.check.ok === true && (await page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#ask')).dataset.outcome)) === 'undone';
    say(ok ? 'live mode works end to end' : 'live mode did NOT get through: see the lines above');
    if (errors.length) say(`console errors on the page: ${errors.slice(0, 5).join(' | ')}`);
    throw Object.assign(new Error('smoke'), { smoke: true, ok });
  }

  const mod = await rw.loadNode(RELATE);
  /** @type {Record<string, any[]>} */ const samples = {};
  /** @type {Record<string, number>} */ const tally = { right: 0, wrong: 0, refused: 0 };
  for (const id of SCENARIOS) {
    await page.click(`[data-testid="scenarios"] button[data-id="${id}"]`);
    await page.waitForFunction((want) => document.body.dataset.scenario === want && document.body.dataset.cursor === '0' && document.body.dataset.busy === '0', id);
    const turns = await page.evaluate(async () => { const ex = /** @type {any} */ (window).ex03; await ex.playAll(); return ex.state().cursor; });
    const store = await openStore(mod, id);
    if (turns !== store.turns) throw new Error(`${id}: the page played ${turns} turns, the script has ${store.turns}`);
    const snapshot = store.snapshot();
    samples[id] = [];
    for (const sample of SAMPLES[id]) {
      /** @type {Record<string, any>} */ const replies = {};
      for (const mode of MODES) {
        const got = await page.evaluate(async ({ text, mode: m }) => {
          const ask = /** @type {any} */ (window).ex03.ask;
          ask.setAllow({ changes: m !== 'read', deleting: m === 'read-write-delete' });
          return ask.generate(text);
        }, { text: sample.text, mode });
        const want = await promptOf({ snapshot, mode, text: sample.text });
        if (got.mode !== mode || got.prompt !== want.sha256) throw new Error(`${sample.id} (${mode}): the page's prompt is not the one harness/nl.mjs builds for the same store`);
        const verdict = verdictOf(store, sample, mode, got.reply);
        tally[verdict]++;
        replies[mode] = { prompt: got.prompt, reply: got.reply, verdict };
        say(`${sample.id.padEnd(9)} ${mode.padEnd(17)} ${verdict.padEnd(7)} ${got.reply.split('\n')[0].slice(0, 90)}${got.reply.includes('\n') ? ' …' : ''}`);
      }
      samples[id].push({ id: sample.id, kind: sample.kind, text: sample.text, replies });
    }
    store.close();
  }
  const out = {
    about: 'The replies of the model that writes Cypher from English (web/nl-model.js) to the sample requests of harness/nl-samples.mjs, on each conversation\'s store after its scripted turns, in each mode. Written by harness/nl-record.mjs from the real model in the page; never edited. prompt: the sha256 of the messages the model was given. verdict: right, wrong, or refused (the page\'s checks stop the statement), as harness/nl.mjs judges it against the sample\'s reference.',
    model: {
      name,
      base: MODEL.base,
      quantisation: MODEL.quantisation,
      files: { 'mlc-chat-config.json': await sha256('mlc-chat-config.json'), 'tensor-cache.json': await sha256('tensor-cache.json') },
      lib: MODEL_LIB.url,
      webllm: JSON.parse(fs.readFileSync(path.join(EX, 'node_modules/@mlc-ai/web-llm/package.json'), 'utf8')).version,
      browser: chrome,
    },
    samples,
  };
  const text = `${JSON.stringify(out, null, 1)}\n`;
  say(`${tally.right + tally.wrong + tally.refused} replies: ${tally.right} right, ${tally.wrong} wrong, ${tally.refused} refused by a check`);
  if (errors.length) say(`console errors on the page: ${errors.slice(0, 5).join(' | ')}`);
  if (argv.includes('--check')) {
    // the replies and their verdicts; the browser's version may have moved without them moving
    const same = fs.existsSync(FILE) && JSON.stringify(JSON.parse(fs.readFileSync(FILE, 'utf8')).samples) === JSON.stringify(samples);
    say(same ? 'data/nl-canned.json holds what the model says now' : 'data/nl-canned.json DIFFERS from what the model says now');
    if (!same) code = 1;
  } else {
    fs.writeFileSync(FILE, text);
    say('wrote data/nl-canned.json: now ./run.sh, and read what moved in out/nl.txt');
  }
} catch (e) {
  if (/** @type {any} */ (e)?.smoke) code = /** @type {any} */ (e).ok ? 0 : 1;
  else {
    process.stderr.write(`nl-record.mjs: FAIL: ${String(/** @type {any} */ (e)?.message ?? e)}\n`);
    code = 1;
  }
} finally {
  await browser.close();
  await server.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(code);
