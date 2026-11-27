#!/usr/bin/env node
// @ts-check
/**
 * harness/drive.mjs: example 02's browser section. Headless Chromium (Playwright's) against dist/,
 * served as GitHub Pages serves it (lib/serve.mjs: the sub-path, no custom headers, the page's own
 * CSP <meta>), in recorded mode with ?test=1 (CI has no GPU, and a model's output is not byte-stable).
 *
 *   node harness/drive.mjs [--out out/browser.txt]          (after npm run build and the session section)
 *   node harness/drive.mjs --smoke --base-url <deployed URL> (a deployed site: boots, loads, asks one question)
 *   node harness/drive.mjs --smoke --screenshot screenshot.png   (after npm run build: also retake the picture
 *                                                                 the site's index page shows, 1280x800)
 *   --sample              ask the ten suggested questions only, not all 43 (quicker, while iterating)
 *
 * What it checks, printed deterministically (no timings, ports or paths):
 *   - the page boots with no console error and no CSP violation, every request goes to its own origin
 *     (no model, no hub), and the store's load completes with the nodes and relationships the data's
 *     manifest lists;
 *   - every one of the 43 known questions, asked through window.ex02.ask (the path the chips and the
 *     Ask button take): for each side the query on the page is the recorded reply's, the rows the page
 *     holds and draws are what the Node harness got for it (out/session-asks.json, from harness/session.mjs),
 *     and the verdict and the differences are the harness's, in the state and in the DOM;
 *   - the real controls: a chip, the Ask box with a typed known question, a typed question the
 *     recording lacks (Ask disabled, and why), the prompt dialog, and the focused prompt's retrieval dialog;
 *   - the Ontology view opens an entry and shows its description as the document wrote it, and an
 *     entry opened from a difference lands on that entry;
 *   - the in-browser provider is offered, unavailable under ?test=1 with a reason, and no model, worker
 *     or request for one is made; without ?test=1 it is offered or unavailable, still with no model;
 *   - what the page stored: names in localStorage, sessionStorage, IndexedDB and Cache Storage, all `ex02`.
 * Not covered (no GPU in CI; README, "Testing"): the in-browser model itself, WebGPU, the model download
 * and its cache. A check that fails prints `drive.mjs: FAIL: …` on stderr and exits 1, after writing the report.
 *
 * On a loaded machine: every wait here is generous (WAIT_MS, EX02_DRIVE_WAIT_MS overrides it), and an ask
 * whose side ended in an engine failure (the page's 30 s limit on a running query, or a trap: D25) is
 * asked again once the replaced worker has built the store, at most twice, with a note on stderr. The
 * page's own limit is not changed: a failure that repeats fails the run.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { chromium } from 'playwright';
import { start } from '../../../lib/serve.mjs';
import { passageFields, passageLayout } from '../web/dom.js';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (/** @type {string} */ k, /** @type {string|null} */ d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const smoke = args.includes('--smoke');
const sample = args.includes('--sample');
const outFile = opt('--out', path.join(EX, 'out', 'browser.txt'));
const baseUrl = opt('--base-url', null);
const shot = opt('--screenshot', null);

const lines = [];
/** Lines for the report; no argument is an empty line. @param {...string} ss */
const say = (...ss) => lines.push(...(ss.length ? ss : ['']));
let failed = 0;
/** @param {boolean} ok @param {string} what */
function check(ok, what) {
  if (!ok) { failed++; process.stderr.write(`drive.mjs: FAIL: ${what}\n`); }
  return ok ? 'yes' : 'NO';
}
/** JSON with object keys sorted. @param {unknown} v @returns {string} */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(/** @type {any} */ (v)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const one = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();
const clip = (/** @type {string} */ s, n = 100) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// the page's number format (web/dom.js fmt) and the text a scalar cell shows (valueNode); null for what is not a scalar
const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const CLIP = 140;
/** @param {any} v @returns {string | null} */
function cellText(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (typeof v === 'number') return Number.isInteger(v) && Math.abs(v) < 10000 ? String(v) : NUM.format(v);
  if (typeof v === 'string') return v.length > CLIP ? `${v.slice(0, CLIP).trimEnd()}… more` : v;
  return null;
}
const ROWS_SHOWN = 50;
/** The longest any one wait may take: long, so a loaded machine does not fail the run (the store's build alone took 26 s under load). */
const WAIT_MS = Number(process.env.EX02_DRIVE_WAIT_MS ?? 600000);
/** The categories of an engine failure (web/session.js isEngineFailure): they say nothing about the query. */
const ENGINE_FAILURES = ['timeout', 'trap', 'not-built', 'build-failed'];

const server = baseUrl ? null : await start({ example: '02-wasm-text2cypher' });
const writeReport = () => {
  const text = `${lines.join('\n')}\n`;
  if (smoke) process.stdout.write(text);
  else fs.mkdirSync(path.dirname(/** @type {string} */ (outFile)), { recursive: true }), fs.writeFileSync(/** @type {string} */ (outFile), text);
};
const base = baseUrl ?? /** @type {any} */ (server).base;
const origin = new URL(base).origin;
const browser = await chromium.launch({ env: { ...process.env, OPENAI_API_KEY: '' } });
try {
  const ctx = await browser.newContext(shot ? { viewport: { width: 1280, height: 800 } } : {});
  // every securitypolicyviolation the page raises, whatever the console says
  await ctx.addInitScript(() => {
    /** @type {any} */ (window).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => /** @type {any} */ (window).__csp.push(`${e.violatedDirective}: ${e.blockedURI}`));
  });
  const page = await ctx.newPage();
  /** @type {string[]} */ const problems = [];
  /** @type {string[]} */ const requested = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('request', (r) => requested.push(r.url()));
  page.on('dialog', (d) => d.dismiss());
  page.setDefaultTimeout(WAIT_MS);

  /**
   * window.ex02.ask, asked again (at most twice) when a side ended in an engine failure, once the
   * replaced worker has built the store again; each retry is noted on stderr, never in the report.
   * @param {any} input
   */
  const askPage = async (input) => {
    for (let attempt = 0; ; attempt++) {
      const st = await page.evaluate((i) => /** @type {any} */ (window).ex02.ask(i), input);
      const failedSide = ['schema', 'grounded'].map((v) => st?.sides?.[v]?.run).find((r) => r?.outcome === 'error' && ENGINE_FAILURES.includes(r.category));
      if (!failedSide || attempt >= 2) return st;
      process.stderr.write(`drive.mjs: note: ${input.questionId ?? input.question}: an engine failure (${failedSide.category}: ${failedSide.error}); asking again once the store is back\n`);
      await page.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: WAIT_MS });
    }
  };

  await page.goto(`${base}?test=1&provider=recorded`);
  await page.waitForFunction(() => ['1', 'failed'].includes(document.body.dataset.ready ?? ''), null, { timeout: WAIT_MS });
  const booted = await page.evaluate(() => ({ ready: document.body.dataset.ready, boot: document.body.dataset.boot, view: document.body.dataset.view,
    title: document.title, phase: document.querySelector('[data-testid="load-status"]')?.getAttribute('data-phase') }));
  say('# Example 02 in headless Chromium (harness/drive.mjs): dist/ as GitHub Pages serves it, ?test=1, recorded answers');
  say('');
  say('## boot and the store');
  say(`the page boots and the store's load completes (phase ${booted.phase}): ${check(booted.ready === '1' && booted.boot === 'ready' && booted.phase === 'complete', 'the page boots and the store completes')}`);
  say(`title: ${booted.title}`);

  // the manifest the page loaded, read again: its totals are what the store must hold
  const manifest = await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').map((e) => e.name).find((n) => /\/tables\/manifest\.json$/.test(n));
    return url ? { url, json: await (await fetch(url)).json() } : null;
  });
  const eng = await page.evaluate(() => /** @type {any} */ (window).ex02.store().engine);
  const totals = manifest?.json?.totals ?? {};
  say(`the manifest: ${manifest ? 'loaded by the page' : 'NOT FOUND'}; it lists ${NUM.format(totals.nodeCount ?? 0)} nodes and ${NUM.format(totals.relationshipCount ?? 0)} relationships`);
  say(`the store holds ${NUM.format(eng.nodes ?? 0)} nodes and ${NUM.format(eng.relationships ?? 0)} relationships, phase ${eng.phase}, Relate ${eng.version}: counts equal the manifest's: ${check(!!manifest && eng.nodes === totals.nodeCount && eng.relationships === totals.relationshipCount && eng.phase === 'complete', 'the store counts equal the manifest totals')}`);
  const loadLine = one(await page.textContent('[data-testid="load-status"]') ?? '');
  say(`the status line says: ${loadLine}`);
  check(loadLine.includes(NUM.format(totals.nodeCount ?? 0)) && loadLine.includes(NUM.format(totals.relationshipCount ?? 0)), 'the status line shows the manifest counts');

  const doc = /** @type {any} */ (yaml.load(fs.readFileSync(path.join(EX, 'data', 'companies.ontology.yaml'), 'utf8'), { schema: yaml.CORE_SCHEMA }));
  const questions = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'questions.json'), 'utf8')).questions;

  if (!smoke) {
    const session = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'session-asks.json'), 'utf8'));
    const recorded = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'recorded', session.model), 'utf8'));
    /** @type {Map<string, any>} */ const harness = new Map(session.asks.map((/** @type {any} */ a) => [a.id, a]));
    const chosen = sample ? questions.filter((/** @type {any} */ q) => q.suggested) : questions;
    say('');
    say(`## every ${sample ? 'suggested' : 'known'} question with a recorded answer (${chosen.length} of ${questions.length}), asked as the Ask button asks it`);
    say(`the recording is ${recorded.model} (effort ${recorded.effort}); the harness's answers are out/session-asks.json from harness/session.mjs`);
    say('per side: the query on the page is the recording\'s, the rows the page holds and draws are the harness\'s (cells compared where a cell is text, a number, a boolean or null), the verdict and the differences too');
    say('');
    let allSame = 0;
    let bothCorrect = 0;
    /** @type {string[]} */ const mismatches = [];
    /** @type {string[]} */ const passagesSeen = [];
    for (const q of chosen) {
      const h = harness.get(q.id);
      const st = await askPage({ question: q.question, questionId: q.id });
      await page.waitForFunction(() => ['schema', 'grounded'].every((v) => document.querySelector(`[data-testid="side-${v}"]`)?.getAttribute('data-stage') === 'done')
        && !document.querySelector('[data-testid="differences-pending"]'), null, { timeout: WAIT_MS });
      const dom = await page.evaluate((limit) => {
        const t = (/** @type {string} */ id) => document.querySelector(`[data-testid="${id}"]`);
        /** @type {Record<string, any>} */ const sides = {};
        for (const v of ['schema', 'grounded']) {
          const rows = t(`${v}-rows`);
          const passages = t(`${v}-passages`);
          const vec = t(`${v}-vector`);
          sides[v] = {
            layout: rows?.getAttribute('data-layout') ?? null,
            passages: passages ? [...passages.querySelectorAll('[data-testid="news-item"]')].slice(0, limit).map((li) => [...li.querySelectorAll('[data-col]')].map((f) => ({ col: f.getAttribute('data-col'), text: f.textContent ?? '' }))) : null,
            vector: vec ? { outcome: vec.getAttribute('data-outcome'), source: vec.getAttribute('data-source'), text: vec.querySelector('q')?.textContent ?? '' } : null,
            query: t(`${v}-query`)?.querySelector('pre.cypher')?.textContent ?? null,
            outcome: t(`${v}-status`)?.getAttribute('data-outcome') ?? null,
            rowsAttr: rows?.getAttribute('data-rows') ?? null,
            columns: [...(rows?.querySelectorAll('thead th') ?? [])].map((th) => th.childNodes[0]?.textContent ?? ''),
            body: [...(rows?.querySelectorAll('tbody tr') ?? [])].slice(0, limit).map((tr) => [...tr.children].map((td) => td.textContent ?? '')),
            verdict: t(`${v}-verdict`)?.getAttribute('data-verdict') ?? null,
            verdictText: t(`${v}-verdict`)?.textContent ?? null,
          };
        }
        return {
          asked: t('asked-question')?.textContent ?? null,
          sides,
          differences: [...document.querySelectorAll('[data-testid="difference"]')].map((d) => ({ kind: d.getAttribute('data-kind'), element: d.getAttribute('data-element') })),
          none: !!t('differences-none'),
          bothCorrect: !!t('differences-both-correct'),
        };
      }, ROWS_SHOWN);
      /** @type {string[]} */ const bad = [];
      if (!h) bad.push('the harness has no such question');
      if (dom.asked !== q.question) bad.push(`the page shows another question: ${dom.asked}`);
      if (st.phase !== 'done') bad.push(`the ask ended ${st.phase}: ${st.error}`);
      const summary = [];
      for (const v of /** @type {const} */ (['schema', 'grounded'])) {
        const s = st.sides[v];
        const hs = h?.sides?.[v];
        const want = recorded.replies?.[q.id]?.[v]?.reply?.cypher ?? null;
        if (want === null) bad.push(`${v}: the recording has no query`);
        if (s.reply?.cypher !== want) bad.push(`${v}: the state's query is not the recorded one`);
        if (dom.sides[v].query !== want) bad.push(`${v}: the query drawn is not the recorded one`);
        if (hs) {
          if (hs.cypher !== want) bad.push(`${v}: the harness ran another query`);
          if (s.run.outcome !== hs.runOutcome) bad.push(`${v}: run ${s.run.outcome}, the harness ${hs.runOutcome}`);
          if (canon(s.run.rows) !== canon(hs.rows)) bad.push(`${v}: the rows the page holds differ from the harness's`);
          if ((s.run.total ?? null) !== hs.total) bad.push(`${v}: total ${s.run.total}, the harness ${hs.total}`);
          if (canon(s.run.columns) !== canon(hs.columns)) bad.push(`${v}: columns differ`);
          if ((s.score?.verdict ?? null) !== hs.verdict) bad.push(`${v}: verdict ${s.score?.verdict}, the harness ${hs.verdict}`);
          if (s.score?.reason !== hs.reason) bad.push(`${v}: the scorer's reason differs`);
          if (dom.sides[v].verdict !== hs.verdict) bad.push(`${v}: the verdict drawn is ${dom.sides[v].verdict}, the harness ${hs.verdict}`);
          // the words the visitor reads, and the mark, say what the verdict says
          if (hs.verdict && dom.sides[v].verdictText !== null) {
            const text = dom.sides[v].verdictText;
            const ok = hs.verdict === 'correct';
            if (!text.startsWith(`${ok ? '✓' : '✗'}${ok ? 'Matches the reference answer' : 'Does not match the reference answer'}`)) bad.push(`${v}: the verdict reads "${text.slice(0, 40)}", the harness ${hs.verdict}`);
          }
          if (dom.sides[v].outcome !== hs.runOutcome) bad.push(`${v}: the status drawn says ${dom.sides[v].outcome}, the harness ${hs.runOutcome}`);
          // a search text: what was searched for, and that its vector is the committed one
          if (s.vector) {
            const dv = dom.sides[v].vector;
            if (!dv) bad.push(`${v}: the page does not say what it searched the news for`);
            else if (dv.text !== (s.vector.text ?? '') || dv.outcome !== s.vector.outcome || dv.source !== (s.vector.source ?? 'none')) bad.push(`${v}: the search note says ${JSON.stringify(dv)}, the state ${JSON.stringify(s.vector)}`);
            else if (s.vector.outcome === 'ok' && s.vector.source !== 'committed') bad.push(`${v}: a recorded search text's vector came from ${s.vector.source}, not the committed file`);
          }
          const layout = hs.rows.length ? passageLayout(hs.columns, hs.rows, s.run.columnTypes ?? []) : null;
          if (layout && hs.rows.length) {
            // rows that carry a passage are drawn as passages: each field as the page's own words for it say
            if (dom.sides[v].layout !== 'passages' || !dom.sides[v].passages) bad.push(`${v}: rows with a passage are not drawn as passages (${dom.sides[v].layout})`);
            else {
              const shown = Math.min(hs.rows.length, ROWS_SHOWN);
              if (dom.sides[v].rowsAttr !== String(hs.rows.length)) bad.push(`${v}: the result holds ${dom.sides[v].rowsAttr} rows, the harness ${hs.rows.length}`);
              if (dom.sides[v].passages.length !== shown) bad.push(`${v}: ${dom.sides[v].passages.length} passages drawn, wanted ${shown}`);
              dom.sides[v].passages.forEach((/** @type {any[]} */ fields, /** @type {number} */ i) => {
                const want = passageFields(layout, hs.rows[i], hs.columns, s.run.columnTypes ?? []).map((f) => ({ col: f.col, text: f.text }));
                if (canon(fields) !== canon(want)) bad.push(`${v}: passage ${i + 1} reads ${clip(JSON.stringify(fields), 120)}, wanted ${clip(JSON.stringify(want), 120)}`);
              });
              passagesSeen.push(`${q.id} ${v}: ${layout.title ? `title "${layout.title}"` : 'no title'}, ${layout.date ? `date "${layout.date}"` : 'no date'}, passage "${layout.passage}"${layout.rest.length ? `, beside it ${layout.rest.join(', ')}` : ''}`);
            }
          } else if (hs.rows.length) {
            const shown = Math.min(hs.rows.length, ROWS_SHOWN);
            if (dom.sides[v].layout !== 'table') bad.push(`${v}: rows without a passage are drawn as ${dom.sides[v].layout}`);
            if (dom.sides[v].rowsAttr !== String(hs.rows.length)) bad.push(`${v}: the table holds ${dom.sides[v].rowsAttr} rows, the harness ${hs.rows.length}`);
            if (dom.sides[v].body.length !== shown) bad.push(`${v}: ${dom.sides[v].body.length} rows drawn, wanted ${shown}`);
            if (canon(dom.sides[v].columns) !== canon(hs.columns)) bad.push(`${v}: the table's columns differ`);
            dom.sides[v].body.forEach((/** @type {string[]} */ cells, /** @type {number} */ i) => hs.columns.forEach((/** @type {string} */ c, /** @type {number} */ j) => {
              const w = cellText(hs.rows[i][c]);
              if (w !== null && cells[j] !== w) bad.push(`${v}: row ${i + 1}, ${c}: drawn ${JSON.stringify(clip(cells[j] ?? ''))}, the harness ${JSON.stringify(clip(w))}`);
            }));
          }
          summary.push(`${v} ${hs.runOutcome === 'rows' || hs.runOutcome === 'empty' ? `${hs.total} row${hs.total === 1 ? '' : 's'}` : hs.runOutcome} ${hs.verdict ?? '-'}`);
        }
      }
      if (h) {
        if (canon(st.differences) !== canon(h.differences)) bad.push('the differences in the state differ from the harness\'s');
        const wantDom = h.differences.map((/** @type {any} */ d) => ({ kind: d.kind, element: d.element ?? '' }));
        if (canon(dom.differences.map((d) => ({ kind: d.kind, element: d.element ?? '' }))) !== canon(wantDom)) bad.push('the differences drawn differ from the harness\'s');
        if (!h.differences.length && !dom.none) bad.push('no difference to list, and the page does not say so');
        const both = h.sides.schema.verdict === 'correct' && h.sides.grounded.verdict === 'correct';
        if (both !== dom.bothCorrect) bad.push(both ? 'both answers match the reference, and the differences do not lead with it' : 'the differences say both answers match the reference, and they do not');
        if (both) bothCorrect++;
      }
      const diffs = (h?.differences ?? []).map((/** @type {any} */ d) => d.kind);
      say(`${q.id.padEnd(34)} ${summary.join(' | ')} | differences: ${diffs.length ? diffs.join(', ') : 'none'} ${bad.length ? 'NO' : 'ok'}`);
      for (const b of bad) { mismatches.push(`${q.id}: ${b}`); say(`    MISMATCH: ${b}`); }
      if (!bad.length) allSame++;
    }
    say('');
    say(`${allSame} of ${chosen.length} questions agree with the recording and the harness in query, rows, verdict and differences: ${check(allSame === chosen.length && mismatches.length === 0, `every asked question agrees (${mismatches.slice(0, 3).join('; ')})`)}`);
    say(`both answers match the reference on ${bothCorrect}, and there "What the ontology changed" leads with that, the differences after it`);
    say('results drawn as passages (a long text in a row), each field as the page words it, title and date when the query returns them:');
    for (const l of passagesSeen) say(`  ${l}`);

    // ---- the real controls ---------------------------------------------------------------------------
    say('');
    say('## the controls: a chip, the Ask box, a question the recording lacks, the prompt and the retrieval');
    const chip = page.locator('[data-testid="chip"]').nth(2);
    const chipId = await chip.getAttribute('data-id');
    await chip.click();
    await page.waitForFunction((id) => /** @type {any} */ (window).ex02.store().ask?.questionId === id && /** @type {any} */ (window).ex02.store().ask?.phase === 'done', chipId, { timeout: WAIT_MS });
    const chipQ = questions.find((/** @type {any} */ q) => q.id === chipId);
    say(`the third chip (${chipId}) asks ${JSON.stringify(chipQ.question)}: both sides drawn: ${check((await page.locator('[data-testid="schema-query"] pre.cypher').count()) === 1 && (await page.locator('[data-testid="grounded-query"] pre.cypher').count()) === 1 && (await page.inputValue('[data-testid="question"]')) === chipQ.question, 'a chip asks its question')}`);
    const promptSizes = [];
    for (const v of ['schema', 'grounded']) {
      await page.click(`[data-testid="${v}-prompt-view"]`);
      await page.waitForSelector('[data-testid="prompt-dialog"]');
      const text = await page.textContent('[data-testid="prompt-text"]') ?? '';
      const claim = (await page.textContent(`[data-testid="${v}-prompt"]`)) ?? '';
      promptSizes.push(`${v}: ${text.length >= 1000 ? 'the whole prompt' : 'TOO SHORT'} (${/about [\d,]+ tokens/.exec(claim)?.[0] ?? 'no size'})`);
      check(text.length >= 1000 && text.includes(chipQ.question) === false, `the ${v} prompt dialog shows the system prompt`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="prompt-dialog"]', { state: 'detached' });
    }
    say(`the prompt dialogs open and close: ${promptSizes.join('; ')}`);

    // a typed known question, through the box and the Ask button (case and the final ? do not matter)
    const typed = questions.find((/** @type {any} */ q) => q.id === 'ceo-microsoft');
    await page.fill('[data-testid="question"]', typed.question.toLowerCase().replace(/\?$/, ''));
    const enabled = await page.locator('[data-testid="ask"]').isEnabled();
    await page.click('[data-testid="ask"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().ask?.phase === 'done' && !/** @type {any} */ (window).ex02.store().busy, null, { timeout: WAIT_MS });
    const typedAsk = await page.evaluate(() => { const a = /** @type {any} */ (window).ex02.store().ask; return { id: a.questionId, known: a.known, q: a.question }; });
    say(`a known question typed in lower case, without its ?: Ask enabled ${enabled}; asked as ${typedAsk.id} (${typedAsk.known ? 'known' : 'NOT known'}), question restored to its own text: ${check(enabled && typedAsk.id === 'ceo-microsoft' && typedAsk.known && typedAsk.q === typed.question, 'a typed known question is matched')}`);
    // a question the recording lacks
    await page.fill('[data-testid="question"]', 'Which organizations are based in Lisbon?');
    const lack = await page.evaluate(() => ({ disabled: /** @type {HTMLButtonElement} */ (document.querySelector('[data-testid="ask"]')).disabled, hint: document.querySelector('[data-testid="ask-hint"]')?.textContent ?? '', state: document.querySelector('[data-testid="ask-hint"]')?.getAttribute('data-state') }));
    say(`a question the recording lacks: Ask disabled ${lack.disabled}; the page says: ${JSON.stringify(clip(lack.hint, 90))}: ${check(lack.disabled && lack.state === 'blocked' && /known questions only/.test(lack.hint), 'a question the recording lacks is refused with a reason')}`);

    // the focused prompt on the recording: retrieval runs and is shown; the grounded reply was recorded for the full prompt, so it is stale
    const f = session.focused;
    const fst = await askPage({ question: f.question, questionId: f.id, choice: { grounded: 'focused' } });
    await page.waitForSelector('[data-testid="retrieved"]');
    const retrievedText = one(await page.textContent('[data-testid="retrieved"]') ?? '');
    await page.click('[data-testid="retrieved"]');
    await page.waitForSelector('[data-testid="retrieval-dialog"]');
    const listed = await page.locator('[data-testid="retrieval-dialog"] [data-testid="open-entry"]').count();
    await page.keyboard.press('Escape');
    const stale = await page.evaluate(() => ({ outcome: document.querySelector('[data-testid="grounded-status"]')?.getAttribute('data-outcome'), schema: document.querySelector('[data-testid="schema-status"]')?.getAttribute('data-outcome') }));
    say(`the focused prompt, ${f.id}: retrieval ${fst.retrieval.mode}, ${fst.retrieval.elements.length} elements (the harness: ${f.mode}, ${f.elements}); the button says ${JSON.stringify(retrievedText)}; the dialog lists ${listed}; the grounded reply is ${stale.outcome} (the recording was made for the full prompt), the schema side ${stale.schema}`);
    check(fst.retrieval.mode === f.mode && fst.retrieval.elements.length === f.elements && listed === f.elements && stale.outcome === 'stale' && f.groundedReply === 'stale' && f.schemaReply === 'ok', 'the focused retrieval equals the harness\'s');
    const fnote = await page.evaluate(() => document.querySelector('[data-testid="retrieval-note"]')?.getAttribute('data-source') ?? null);
    say(`  its retrieval note says the question's vector came with the page: ${check(fnote === 'committed', 'the focused retrieval note names the committed vector')}`);

    // a question of one's own, focused, under ?test=1: the model in the tab is off, so retrieval is by words, and the side says why
    const own = await askPage({ question: 'Which carmakers worry about what batteries cost?', choice: { grounded: 'focused' } });
    const ownNote = await page.evaluate(() => { const n = document.querySelector('[data-testid="retrieval-note"]'); return n ? { mode: n.getAttribute('data-mode'), text: n.textContent ?? '' } : null; });
    say(`a question of one's own, focused, under ?test=1: retrieval ${own.retrieval.mode}, and the grounded side says ${JSON.stringify(clip(ownNote?.text ?? 'nothing', 150))}: ${check(own.retrieval.mode === 'words' && ownNote?.mode === 'words' && /off under \?test=1/.test(ownNote?.text ?? ''), 'a question with no vector is retrieved by words, and the page says why')}`);

    // a news result: passages, and the same rows as a table one click away
    const news = questions.find((/** @type {any} */ q) => q.id === 'news-boeing-labour');
    await askPage({ question: news.question, questionId: news.id });
    const layouts = [];
    for (let i = 0; i < 2; i++) {
      await page.click('[data-testid="grounded-layout"]');
      layouts.push(await page.evaluate(() => `${document.querySelector('[data-testid="grounded-rows"]')?.getAttribute('data-layout')} (${document.querySelectorAll('[data-testid="grounded-rows"] tbody tr').length || document.querySelectorAll('[data-testid="grounded-rows"] [data-testid="news-item"]').length} rows)`));
    }
    say(`${news.id}: the grounded side's passages switch to a table and back: ${layouts.join(', then ')}: ${check(/^table \(\d+ rows\)$/.test(layouts[0]) && /^passages \(\d+ rows\)$/.test(layouts[1]), 'the passages switch to a table and back')}`);

    // ---- the Ontology view ----------------------------------------------------------------------------
    say('');
    say('## the Ontology view');
    await page.click('[data-testid="tab-ontology"]');
    await page.waitForSelector('[data-testid="onto-entry-title"]');
    const entryNow = async () => page.evaluate(() => {
      const e = document.querySelector('[data-testid="onto-entry"]');
      return { ref: e?.getAttribute('data-ref') ?? '', focus: e?.getAttribute('data-focus') ?? '', title: e?.querySelector('[data-testid="onto-entry-title"] code')?.textContent ?? '',
        desc: e?.querySelector('.entry-desc')?.textContent ?? '', props: e?.querySelectorAll('[data-testid="onto-property"]').length ?? 0,
        focused: [...(e?.querySelectorAll('[data-testid="onto-property"].focus') ?? [])].map((p) => p.getAttribute('data-ref')) };
    });
    /** @param {string} ref */
    const definition = (ref) => { const [kind, id] = ref.split(':'); return (kind === 'node' ? doc.nodes : doc.relationships)?.[id]; };
    const first = await entryNow();
    say(`the first entry, ${first.ref} (${first.title}): its description is the document's: ${check(!!first.desc && first.desc === definition(first.ref)?.description, 'the first entry shows its description')}; ${first.props} properties listed`);
    say(`  "${clip(first.desc, 110)}"`);
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.ontologyStats()?.nodes > 0, null, { timeout: WAIT_MS });
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.ontologyStats()?.outside?.length === 0, null, { timeout: 10000 }).catch(() => {});
    const picture = await page.evaluate(() => /** @type {any} */ (window).ex02.ontologyStats());
    const nodeTypes = Object.keys(doc.nodes).length;
    const relTypes = Object.keys(doc.relationships).length;
    say(`NVL holds ${picture.nodes} node types and ${picture.relationships} relationship types (the document has ${nodeTypes} and ${relTypes}), ${picture.outside.length} outside its panel: ${check(picture.nodes === nodeTypes && picture.relationships === relTypes && picture.outside.length === 0, 'NVL holds every type of the document, inside its panel')}`);
    const relItem = page.locator('[data-testid="onto-index-item"][data-ref^="relationship:"]').first();
    const relRef = await relItem.getAttribute('data-ref');
    await relItem.click();
    await page.waitForFunction((ref) => document.querySelector('[data-testid="onto-entry"]')?.getAttribute('data-ref') === ref, relRef);
    const rel = await entryNow();
    say(`a relationship type from the index, ${rel.ref}: its description is the document's: ${check(!!rel.desc && rel.desc === definition(rel.ref)?.description, 'a relationship entry shows its description')}`);
    const sdk = await page.waitForFunction(() => { const s = document.querySelector('[data-testid="onto-status"]')?.textContent ?? ''; return /Checked by|failed|could not/i.test(s) ? s : null; }, null, { timeout: WAIT_MS }).then((j) => j.jsonValue()).catch(() => 'no answer');
    say(`the Ontology Graph Spec SDK's check of the document: ${one(String(sdk))}: ${check(/it decodes, with no core issue, and no issue in the stricter sets/.test(String(sdk)), 'the SDK check finds no issue')}`);

    // an entry opened from a difference: ask a question that has differences on a property and one on a relationship, click each
    await page.click('[data-testid="tab-ask"]');
    /** @type {string[]} */ const landed = [];
    for (const wanted of [{ id: 'board-size-ibm', prefix: 'property:' }, { id: 'competitors-count-microsoft', prefix: 'relationship:' }]) {
      const wq = questions.find((/** @type {any} */ q) => q.id === wanted.id);
      await askPage({ question: wq.question, questionId: wq.id });
      const link = page.locator(`[data-testid="difference"] [data-testid="open-entry"][data-ref^="${wanted.prefix}"]`).first();
      if (!(await link.count())) { landed.push(`${wanted.id}: no ${wanted.prefix} entry among the differences`); check(false, `${wanted.id} has a ${wanted.prefix} difference to open`); await page.click('[data-testid="tab-ask"]'); continue; }
      const ref = /** @type {string} */ (await link.getAttribute('data-ref'));
      await link.click();
      await page.waitForFunction(() => document.body.dataset.view === 'ontology');
      const e = await entryNow();
      const holder = ref.startsWith('property:') ? `${doc.nodes[ref.split(':')[1].split('.')[0]] ? 'node' : 'relationship'}:${ref.split(':')[1].split('.')[0]}` : ref;
      const okEntry = e.ref === holder && (ref === holder ? true : e.focus === ref && e.focused.includes(ref)) && !!e.desc && e.desc === definition(holder)?.description;
      landed.push(`${ref} opens ${e.ref}${e.focus ? ` with ${e.focus} marked` : ''}, "${clip(e.desc, 60)}" ${check(okEntry, `an entry opened from a difference (${ref}) lands on it`)}`);
      await page.click('[data-testid="tab-ask"]');
    }
    for (const l of landed) say(`from a difference: ${l}`);
  }

  // ---- the providers -----------------------------------------------------------------------------------
  say('');
  say('## the in-browser provider (no model is loaded)');
  const prov = await page.evaluate(() => ({
    recorded: document.querySelector('[data-testid="provider-recorded-state"]')?.textContent,
    browser: document.querySelector('[data-testid="provider-browser-state"]')?.textContent,
    browserLabel: document.querySelector('[data-testid="provider-browser"]')?.closest('label')?.getAttribute('title') ?? '',
    browserDisabled: /** @type {HTMLInputElement | null} */ (document.querySelector('[data-testid="provider-browser"]'))?.disabled,
    load: !!document.querySelector('[data-testid="load-model"]'),
  }));
  say(`under ?test=1 the recorded provider is ${prov.recorded}, the in-browser one is ${prov.browser} and cannot be chosen (${prov.browserDisabled}), saying why: ${JSON.stringify(prov.browserLabel.replace(/^[^:]*: /, ''))}: ${check(prov.recorded === 'default' && prov.browser === 'unavailable' && prov.browserDisabled === true && /\S/.test(prov.browserLabel) && !prov.load, 'the in-browser provider is unavailable with a reason, and offers no load button')}`);

  if (!smoke && !shot) {
    const page2 = await ctx.newPage();
    page2.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    page2.on('request', (r) => requested.push(r.url()));
    await page2.goto(`${base}?provider=recorded`);
    await page2.waitForFunction(() => document.body.dataset.boot === 'ready', null, { timeout: WAIT_MS });
    await page2.waitForFunction(() => !/loading|checking/i.test(document.querySelector('[data-testid="provider-browser-state"]')?.textContent ?? 'loading'), null, { timeout: WAIT_MS });
    const st2 = await page2.evaluate(() => ({ state: document.querySelector('[data-testid="provider-browser-state"]')?.textContent ?? '', title: document.querySelector('[data-testid="provider-browser"]')?.closest('label')?.getAttribute('title') ?? '', load: document.querySelector('[data-testid="load-model"]')?.hasAttribute('disabled') ?? null }));
    const offered = st2.state === 'not loaded' || st2.state === 'ready' || (st2.state === 'unavailable' && /\S/.test(st2.title));
    say(`without ?test=1 it is offered ("not loaded") or unavailable with a reason (this machine's WebGPU decides which): ${check(offered, 'the in-browser provider is offered or unavailable with a reason')}; no model is loaded either way`);
    await page2.close();
  }

  // ---- the smoke path: one question, and the picture -------------------------------------------------------
  if (smoke) {
    const q = questions.find((/** @type {any} */ x) => x.id === 'competitors-count-microsoft') ?? questions[0];
    const st = await askPage({ question: q.question, questionId: q.id });
    await page.waitForFunction(() => ['schema', 'grounded'].every((v) => document.querySelector(`[data-testid="side-${v}"]`)?.getAttribute('data-stage') === 'done'));
    say('');
    say('## one question');
    say(`${q.id}: schema ${st.sides.schema.run.outcome} ${st.sides.schema.score?.verdict}, grounded ${st.sides.grounded.run.outcome} ${st.sides.grounded.score?.verdict}: ${check(st.phase === 'done' && st.sides.grounded.score?.verdict === 'correct', 'the grounded side answers the smoke question')}`);
    if (shot) {
      await page.evaluate(() => { const el = document.querySelector('[data-testid="asked"]'); if (el) window.scrollTo({ top: el.getBoundingClientRect().top + window.scrollY - 90, behavior: 'instant' }); });
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.resolve(shot) });
      say(`screenshot: ${shot}`);
    }
  }

  // ---- what the page stored and asked for ---------------------------------------------------------------------
  say('');
  say('## storage, requests, errors');
  if (!smoke || !shot) {
    await page.click('#theme');   // the one thing the page stores for the visitor unprompted
    await page.waitForTimeout(100);
  }
  const stored = await page.evaluate(async () => {
    const ls = []; for (let i = 0; i < localStorage.length; i++) ls.push(localStorage.key(i));
    const ss = []; for (let i = 0; i < sessionStorage.length; i++) ss.push(sessionStorage.key(i));
    const idb = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [];
    const caches_ = 'caches' in window ? await caches.keys() : [];
    return { ls: ls.sort(), ss: ss.sort(), idb: idb.sort(), caches: caches_.sort(), csp: /** @type {any} */ (window).__csp ?? [] };
  });
  const names = [...stored.ls, ...stored.ss, ...stored.idb, ...stored.caches].map(String);
  say(`localStorage: ${stored.ls.length ? stored.ls.join(', ') : 'none'}`);
  say(`sessionStorage: ${stored.ss.length ? stored.ss.join(', ') : 'none'}`);
  say(`IndexedDB: ${stored.idb.length ? stored.idb.join(', ') : 'none'}`);
  say(`Cache Storage: ${stored.caches.length ? stored.caches.join(', ') : 'none'}`);
  say(`every name carries the ex02 prefix: ${check(names.every((n) => /^ex02[-.]/.test(n)), `a storage name without the ex02 prefix: ${names.filter((n) => !/^ex02[-.]/.test(n)).join(', ')}`)}`);
  const own = requested.filter((u) => u.startsWith(origin));
  const foreign = requested.filter((u) => !u.startsWith(origin) && !u.startsWith('data:') && !u.startsWith('blob:'));
  const modelish = requested.filter((u) => /huggingface|\.hf\.co|llm\.worker|web-llm|mlc|raw\.githubusercontent/i.test(u));
  say(`requests: every one to the page's own origin${foreign.length ? '' : ''}: ${check(foreign.length === 0 && own.length > 0, `requests to another origin: ${foreign.slice(0, 3).join(' ')}`)}; for a model, its worker or the hub: ${modelish.length ? modelish.length : 'none'}${check(modelish.length === 0, `a model was fetched: ${modelish.slice(0, 3).join(' ')}`) === 'yes' ? '' : ' NO'}`);
  const csp = [...problems.filter((p) => /Content Security Policy|Refused to/.test(p)), ...stored.csp];
  say(`console errors: ${problems.length ? problems.join(' | ') : 'none'}; CSP violations: ${csp.length ? csp.join(' | ') : 'none'}`);
  check(csp.length === 0, 'no CSP violations');
  check(problems.length === 0, 'no console or page errors');
} catch (e) {
  failed++;
  process.stderr.write(`drive.mjs: FAIL: ${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}\n`);
  say('', `the run stopped: ${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}`);
} finally {
  await browser.close();
  await server?.close();
  writeReport();
}
process.exitCode = failed ? 1 : 0;
