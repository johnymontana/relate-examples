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
 *     entry opened from a difference lands on that entry, with what the ask's queries used lit;
 *   - the Explore section (D36 to D40), against out/explore.json from harness/explore.mjs: the labels under
 *     the circles, the legend, every node type, relationship type and vocabulary opened with the figures
 *     the visitor reads equal to the harness's, a rule and a worked example opening their elements, every
 *     example search (and a typed one, by its words alone), what each query of an ask used, from the Ask
 *     view's action, with the marks on the picture, the focused prompt's retrieval with its scores, and the
 *     picture at a phone's width;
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
import { SEARCH_EXAMPLES, askOverlay, carriedWords, endWords, rangeWords } from '../web/explore.js';
import { entry as entryOf, index as indexOf, themes as themesOf } from '../web/ontology.js';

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

  /** A bare `null` the page printed between its blocks (a missing child handed to a DOM call that prints it): the text nodes of a block that read exactly "null". */
  const strayNull = async () => page.evaluate(() => {
    const found = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const p = n.parentElement;
      if (n.textContent?.trim() === 'null' && p && ['DIV', 'SECTION', 'P', 'LI', 'UL', 'DL', 'DETAILS'].includes(p.tagName)) found.push(`${p.tagName}.${p.className}`);
    }
    return found;
  });

  /**
   * The Ask view's two additions (NOTES D41, D42), compared with what harness/ask-view.mjs computed
   * (out/ask-view.json): inside the two prompts (its parts, its switches under each provider, what removing a
   * layer cost, what the focused prompt kept, the side's "without"), and results drawn as graphs (the entities,
   * the relationships, what both sides name, a node opened and its neighbours shown, the keyboard list).
   * @param {any} doc @param {any[]} questions @param {any} session
   */
  async function askViewSection(doc, questions, session) {
    const av = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'ask-view.json'), 'utf8'));
    const tok = (/** @type {number} */ n) => `about ${NUM.format(Math.round(n / 100) * 100 || n)} tokens`;
    const LAYER_NAMES = { descriptions: 'descriptions', aliases: 'aliases', vocabularies: 'vocabularies', labels: 'shared labels and end counts', guidance: 'rules', cookbook: 'worked examples' };
    say('');
    say('## inside the two prompts (D41)');
    const q0 = questions.find((/** @type {any} */ q) => q.id === 'customers-goldman-sachs');
    await askPage({ question: q0.question, questionId: q0.id });
    const rowsOf = () => page.evaluate(() => Object.fromEntries(['schema', 'grounded'].map((v) => [v, [...document.querySelectorAll(`[data-testid="prompt-part-${v}"]`)].map((r) => ({ part: r.getAttribute('data-part'), tokens: Number(r.getAttribute('data-tokens')), share: r.getAttribute('data-share') }))])));
    const dialog = () => page.evaluate(() => ({
      switches: [...document.querySelectorAll('[data-testid^="layer-"]')].map((i) => ({ layer: i.getAttribute('data-testid')?.slice(6), on: /** @type {HTMLInputElement} */ (i).checked, disabled: /** @type {HTMLInputElement} */ (i).disabled })),
      why: document.querySelector('[data-testid="prompt-switch-why"]')?.textContent ?? '', tokens: document.querySelector('[data-testid="prompt-grounded-tokens"]')?.textContent ?? '',
      without: document.querySelector('[data-testid="prompt-without"]')?.textContent ?? null, sent: document.querySelector('[data-testid="prompt-as-sent"]')?.getAttribute('data-sent') ?? null,
      costs: Object.fromEntries([...document.querySelectorAll('[data-testid="prompt-cost"]')].map((c) => [c.getAttribute('data-part'), c.textContent])),
      kept: Object.fromEntries([...document.querySelectorAll('[data-testid="prompt-kept"]')].map((k) => [k.getAttribute('data-kind'), { kept: Number(k.getAttribute('data-kept')), left: Number(k.getAttribute('data-left')) }])),
      scroll: document.documentElement.scrollWidth,
    }));
    await page.click('[data-testid="prompt-anatomy"]');
    await page.waitForSelector('[data-testid="prompt-dialog"]');
    const want = (/** @type {any[]} */ parts, /** @type {boolean} */ all) => parts.filter((p) => all || p.tokens).map((p) => ({ part: p.part, tokens: p.tokens, share: p.share.toFixed(4) }));
    const r0 = await rowsOf();
    const d0 = await dialog();
    say(`from the Ask box, with the recorded answers: the schema-only prompt in ${r0.schema.length} parts, the grounded one in ${r0.grounded.length}, each part's tokens and share the harness's: ${check(canon(r0.schema) === canon(want(av.anatomy.full.schema, false)) && canon(r0.grounded) === canon(want(av.anatomy.full.grounded, true)), 'the prompt\'s parts differ from harness/ask-view.mjs')}`);
    say(`  the ${d0.switches.length} switches are shown and disabled, saying why (${JSON.stringify(clip(d0.why, 80))}); the dialog says these are the prompts sent (${d0.sent}): ${check(d0.switches.length === 6 && d0.switches.every((x) => x.disabled && x.on) && /recorded answers were given to the whole prompt/.test(d0.why) && d0.sent === 'true', 'the recording\'s switches are not disabled with a reason')}`);
    const wantCosts = Object.fromEntries(Object.entries(av.ablations).filter(([, c]) => /** @type {any[]} */ (c).length).map(([l, c]) => [l, `Measured without it: ${/** @type {any[]} */ (c).map((x) => `${x.model} ${x.without} of ${x.of} right (${x.whole} with it)`).join(' · ')}`]));
    say(`  what removing each layer cost, as data/eval/summary.txt has it, on ${Object.keys(d0.costs).length} layers: ${check(canon(d0.costs) === canon(wantCosts), 'a layer\'s measured cost differs from summary.txt')}`);
    say(`    ${d0.costs.cookbook ?? 'NONE'}`);
    // a live provider: the switches change the next ask's prompt
    await page.keyboard.press('Escape');
    await page.click('[data-testid="provider-openai"]');
    await page.click('[data-testid="prompt-anatomy"]');
    await page.waitForSelector('[data-testid="prompt-dialog"]');
    await page.click('[data-testid="layer-cookbook"]', { force: true });
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().layersOff.join() === 'cookbook');
    const d1 = await dialog();
    const state1 = await page.evaluate(() => document.querySelector('[data-testid="layers-state"]')?.textContent ?? '');
    say(`with OpenAI chosen the switches are live; worked examples switched off: the grounded prompt reads ${JSON.stringify(d1.tokens)} (the harness: ${tok(av.anatomy.without.cookbook.tokens)}), ${JSON.stringify(d1.without)}, and the Ask box says ${JSON.stringify(state1)}: ${check(d1.switches.every((x) => !x.disabled) && d1.tokens === tok(av.anatomy.without.cookbook.tokens) && d1.without === 'without: worked examples' && d1.sent === 'false' && /leaves out: worked examples/.test(state1), 'a live provider\'s switch does not change the next prompt')}`);
    await page.keyboard.press('Escape');
    await page.click('[data-testid="provider-recorded"]');
    const state2 = await page.evaluate(() => document.querySelector('[data-testid="layers-state"]')?.textContent ?? '');
    say(`  back to the recorded answers, the switch is kept for a live model and the recording ignores it (${JSON.stringify(state2)}): ${check(!/leaves out/.test(state2), 'the recording is said to leave a layer out')}`);
    // an ask with a layer left out shows it on its side
    const lq = questions.find((/** @type {any} */ q) => q.id === 'ceo-microsoft');
    const layers = ['structure', 'descriptions', 'aliases', 'vocabularies', 'labels', 'guidance'];
    const lst = await askPage({ question: lq.question, questionId: lq.id, choice: { grounded: 'full', layers } });
    const without = await page.evaluate(() => document.querySelector('[data-testid="grounded-without"]')?.textContent ?? null);
    say(`an ask whose grounded prompt left out the worked examples: its side says ${JSON.stringify(without)}, its prompt ${NUM.format(lst.sides.grounded.prompt.tokens)} tokens (the harness: ${NUM.format(av.anatomy.without.cookbook.tokens)}), and the recording, made for the whole prompt, is not run (${lst.sides.grounded.reply.outcome}): ${check(without === 'without: worked examples' && lst.sides.grounded.prompt.tokens === av.anatomy.without.cookbook.tokens && lst.sides.grounded.reply.outcome === 'stale', 'the side does not say what its prompt left out')}`);
    await page.evaluate(() => /** @type {any} */ (window).ex02.setLayer('cookbook', true));
    // the focused prompt: what it kept
    const f = session.focused;
    await askPage({ question: f.question, questionId: f.id, choice: { grounded: 'focused' } });
    await page.click('[data-testid="grounded-prompt-view"]');
    await page.waitForSelector('[data-testid="prompt-selection"]');
    const r3 = await rowsOf();
    const d3 = await dialog();
    say(`the focused prompt (${f.id}): its parts and what it kept (${Object.entries(d3.kept).map(([k, v]) => `${k} ${v.kept} of ${v.kept + v.left}`).join(', ')}) are the harness's: ${check(f.id === av.anatomy.focused.id && canon(r3.grounded) === canon(want(av.anatomy.focused.parts, true)) && canon(d3.kept) === canon(av.anatomy.focused.selection), 'the focused prompt\'s parts or selection differ')}`);
    const aliases = d3.switches.find((x) => x.layer === 'aliases');
    say(`  its aliases switch says the focused prompt never carries them: ${check(!!aliases && !aliases.on && aliases.disabled, 'the focused prompt offers an aliases switch')}`);
    await page.keyboard.press('Escape');

    say('');
    say('## results as a graph (D42)');
    /** @type {string[]} */ const problems = [];
    /**
     * Whether a picture's captions can be read: no two caption boxes overlap, none is cut down to a few letters, and none runs outside
     * the picture's panel (NVL puts each caption where its circle is, the page cuts it to the room beside it).
     * @param {string} side
     */
    const legible = async (side) => page.evaluate((x) => {
      const stage = document.querySelector(`[data-testid="${x}-graph"] .rg-canvas`)?.getBoundingClientRect();
      // the labels of the picture now drawn (NVL may keep an earlier picture's overlays, clipped out of sight)
      const now = new Set((/** @type {any} */ (window).ex02.graphStats(x)?.nodes ?? []).map((/** @type {any} */ n) => n.id));
      const tags = [...document.querySelectorAll(`[data-testid="${x}-graph"] .nl-tag`)].filter((t) => now.has(t.closest('.nl')?.getAttribute('data-id'))).map((t) => { const r = t.getBoundingClientRect(); const nm = /** @type {HTMLElement | null} */ (t.querySelector('.nl-name'));
        return { name: nm?.textContent ?? '', cut: !!nm && nm.scrollWidth > nm.clientWidth + 1, l: r.left, t: r.top, r: r.right, b: r.bottom }; });
      const overlaps = [];
      for (let i = 0; i < tags.length; i++) for (let j = i + 1; j < tags.length; j++) {
        const a = tags[i]; const b = tags[j];
        if (a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1) overlaps.push(`${a.name} / ${b.name}`);
      }
      return {
        count: tags.length, overlaps,
        narrow: tags.filter((t) => t.cut && t.r - t.l < 44).map((t) => t.name),
        outside: stage ? tags.filter((t) => t.l < stage.left - 1 || t.r > stage.right + 1 || t.b > stage.bottom + 1).map((t) => `${t.name} ${Math.round(t.l - stage.left)},${Math.round(stage.right - t.r)},${Math.round(stage.bottom - t.b)}`) : tags.map((t) => t.name),
      };
    }, side);
    for (const id of ['ceo-microsoft', 'customers-goldman-sachs', 'competitors-count-microsoft', 'word-bank-count', 'grants-energy-department', 'news-boeing-labour']) {
      const q = questions.find((/** @type {any} */ x) => x.id === id);
      await askPage({ question: q.question, questionId: q.id });
      const sides = [];
      /** A side with no rows offers no graph: the page says "No rows." and the harness has nothing to draw. @param {any} w */
      const noRows = (w) => !!w && w.mode === 'none' && /returned no rows/.test(w.why ?? '');
      for (const v of ['schema', 'grounded']) {
        const w = av.graphs[id][v];
        if (!w || noRows(w)) continue;
        await page.click(`[data-testid="${v}-view-graph"]`);
        await page.waitForFunction((x) => !['pending', null, undefined].includes(document.querySelector(`[data-testid="${x}-graph"]`)?.getAttribute('data-mode')), v, { timeout: WAIT_MS });
      }
      await page.waitForFunction(() => /** @type {any} */ (window).ex02.graphStats('grounded')?.nvl !== undefined, null, { timeout: WAIT_MS });
      for (const v of ['schema', 'grounded']) {
        const w = av.graphs[id][v];
        if (!w) { sides.push(`${v} not run`); continue; }
        if (noRows(w)) {
          const offered = await page.locator(`[data-testid="${v}-view"]`).count();
          if (offered) problems.push(`${id} ${v}: no rows, and a graph is offered`);
          sides.push(`${v} no rows, no graph offered`);
          continue;
        }
        const st = await page.evaluate((x) => /** @type {any} */ (window).ex02.graphStats(x), v);
        const dom = await page.evaluate((x) => {
          const el = document.querySelector(`[data-testid="${x}-graph"]`);
          return { mode: el?.getAttribute('data-mode'), nodes: el?.getAttribute('data-nodes') ?? null, why: el?.querySelector(`[data-testid="${x}-graph-why"]`)?.textContent ?? null,
            notes: [...(el?.querySelectorAll(`[data-testid="${x}-graph-note"]`) ?? [])].map((n) => n.textContent),
            labels: [...(el?.querySelectorAll('[data-testid="graph-label"]') ?? [])].map((l) => ({ id: l.getAttribute('data-id'), text: l.querySelector('.nl-name')?.textContent, shared: l.getAttribute('data-shared') })),
            items: el?.querySelectorAll('[data-testid="graph-node-item"]').length ?? 0, pressed: document.querySelector(`[data-testid="${x}-view-graph"]`)?.getAttribute('aria-pressed') };
        }, v);
        const byId = (/** @type {any[]} */ a) => [...a].sort((x, y) => (x.id < y.id ? -1 : 1));
        const bad = [];
        if (st.mode !== w.mode || dom.mode !== w.mode) bad.push(`mode ${st.mode}, the harness ${w.mode}`);
        if (canon(byId(st.nodes)) !== canon(byId(w.nodes))) bad.push(`nodes ${st.nodes.length}, the harness ${w.nodes.length}`);
        if (canon(st.rels) !== canon(w.rels)) bad.push(`relationships ${st.rels.length}, the harness ${w.rels.length}`);
        if (canon(st.notes) !== canon(w.notes) || canon(dom.notes) !== canon(w.notes)) bad.push('the notes differ');
        if ((w.why ?? null) !== (st.why ?? null) || (w.mode === 'none' && dom.why !== w.why)) bad.push(`it says ${JSON.stringify(dom.why)}`);
        if (canon(st.shared) !== canon(av.graphs[id].shared)) bad.push(`both name ${st.shared.length}, the harness ${av.graphs[id].shared.length}`);
        if (w.nodes.length) {
          if (canon(byId(dom.labels.map((l) => ({ id: l.id, caption: l.text })))) !== canon(byId(w.nodes.map((/** @type {any} */ n) => ({ id: n.id, caption: n.caption }))))) bad.push('the captions under the circles differ');
          if (dom.labels.filter((l) => l.shared === 'true').length !== av.graphs[id].shared.length) bad.push('the A B marks differ');
          if (dom.items !== w.nodes.length) bad.push(`the keyboard list has ${dom.items}`);
          if (st.nvl?.nodes !== w.nodes.length || st.nvl?.rels !== w.rels.length) bad.push(`NVL holds ${st.nvl?.nodes} and ${st.nvl?.rels}`);
        }
        if (dom.pressed !== 'true') bad.push('the Graph button is not pressed');
        if (w.nodes.length > 1) {
          await page.waitForTimeout(500);
          const lg = await legible(v);
          if (lg.overlaps.length || lg.narrow.length || lg.outside.length) bad.push(`captions: ${lg.overlaps.length} overlap (${lg.overlaps.slice(0, 2).join('; ')}), ${lg.narrow.length} narrower than a few letters (${lg.narrow.slice(0, 2).join(', ')}), ${lg.outside.length} outside the panel (${lg.outside.slice(0, 2).join(', ')})`);
        }
        for (const b of bad) problems.push(`${id} ${v}: ${b}`);
        const pl = (/** @type {number} */ n, /** @type {string} */ one) => `${n} ${one}${n === 1 ? '' : 's'}`;
        sides.push(`${v} ${w.mode === 'none' ? 'nothing to draw' : `${pl(w.nodes.length, 'node')}, ${pl(w.rels.length, 'relationship')}`}${w.notes.length ? `, ${pl(w.notes.length, 'note')}` : ''}`);
      }
      say(`${id.padEnd(30)} ${sides.join(' | ')} | both name ${av.graphs[id].shared.length}`);
    }
    say(`every picture holds the harness's nodes (keyed by their type's key, captioned and coloured by the document), relationships, notes and reasons, marks what both sides name, and lists every node for the keyboard: ${check(!problems.length, `a result graph differs (${problems.slice(0, 3).join('; ')})`)}`);
    for (const p of problems.slice(0, 8)) say(`    MISMATCH: ${p}`);
    // a node opened, and its neighbours shown a few at a time
    const ex = av.expansion;
    const eq = questions.find((/** @type {any} */ x) => x.id === ex.id);
    await askPage({ question: eq.question, questionId: eq.id });
    await page.click(`[data-testid="${ex.side}-view-graph"]`);
    await page.waitForFunction((x) => document.querySelector(`[data-testid="${x}-graph"]`)?.getAttribute('data-mode') === 'entities', ex.side, { timeout: WAIT_MS });
    await page.click(`[data-testid="${ex.side}-graph"] summary`);
    await page.click(`[data-testid="${ex.side}-graph"] [data-testid="graph-node-item"][data-id="${ex.node}"]`);
    const opened = await page.evaluate((x) => document.querySelector(`[data-testid="${x}-graph-node"]`)?.getAttribute('data-id'), ex.side);
    await page.click(`[data-testid="${ex.side}-graph-node"] [data-testid="graph-expand"]`);
    await page.waitForFunction((x) => !!/** @type {any} */ (window).ex02.graphStats(x.side)?.expanded?.[x.node], ex, { timeout: WAIT_MS });
    const est = await page.evaluate((x) => /** @type {any} */ (window).ex02.graphStats(x), ex.side);
    const after = await page.evaluate((x) => ({ button: document.querySelector(`[data-testid="${x}-graph-node"] [data-testid="graph-expand"]`)?.textContent ?? null, count: document.querySelector(`[data-testid="${x}-graph-node"] [data-testid="graph-expand-count"]`)?.textContent ?? '' }), ex.side);
    const s0 = ex.steps[0];
    const caption = av.graphs[ex.id][ex.side].nodes.find((/** @type {any} */ n) => n.id === ex.node)?.caption ?? ex.node;
    say(`${ex.id}, ${ex.side}: ${caption} opened from the keyboard list (${opened === ex.node ? 'it opens' : 'ANOTHER NODE OPENS'}); its neighbours shown: ${est.expanded[ex.node].shown} of ${est.expanded[ex.node].total}, the picture ${est.nodes.length} nodes and ${est.rels.length} relationships, the same relationships as the harness's (${s0.shown} of ${s0.total}, ${s0.nodes}, ${s0.rels}); the panel says ${JSON.stringify(after.count)} and offers ${JSON.stringify(after.button)}: ${check(opened === ex.node && est.expanded[ex.node].shown === s0.shown && est.expanded[ex.node].total === s0.total && est.nodes.length === s0.nodes && canon(est.rels) === canon(s0.relIds) && after.button === 'Show 5 more' && after.count.startsWith(`${s0.shown} of its ${NUM.format(s0.total)}`), 'a node\'s neighbours differ from the harness\'s')}`);
    const nulls = await strayNull();
    say(`  no stray "null" printed between the blocks of the page, the node's panel and the pictures included: ${check(!nulls.length, `a stray null: ${nulls.join(', ')}`)}`);
    // at a phone's width: the prompt view and the graph fit
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const phoneGraph = await page.evaluate((x) => { const b = document.querySelector(`[data-testid="${x}-graph"]`)?.getBoundingClientRect(); return { w: Math.round(b?.width ?? 0), scroll: document.documentElement.scrollWidth }; }, ex.side);
    await page.waitForTimeout(600);
    const phoneLegible = await legible(ex.side);
    await page.click('[data-testid="prompt-anatomy"]');
    await page.waitForSelector('[data-testid="prompt-dialog"]');
    const phoneDialog = await page.evaluate(() => { const d = /** @type {HTMLElement} */ (document.querySelector('[data-testid="prompt-dialog"]')); return { w: Math.round(d.getBoundingClientRect().width), inner: d.scrollWidth <= d.clientWidth + 1 }; });
    await page.keyboard.press('Escape');
    say(`at 390 pixels wide: the graph is ${phoneGraph.w} pixels wide with no sideways scroll, its ${phoneLegible.count} captions overlapping ${phoneLegible.overlaps.length}, cut to a few letters ${phoneLegible.narrow.length}, outside the panel ${phoneLegible.outside.length}, and the prompt view ${phoneDialog.w} wide, nothing wider inside it: ${check(phoneGraph.scroll <= 390 && phoneGraph.w > 0 && phoneGraph.w <= 390 && phoneDialog.inner && phoneDialog.w <= 390 && !phoneLegible.overlaps.length && !phoneLegible.narrow.length && !phoneLegible.outside.length, `the graph or the prompt view at a phone's width (${JSON.stringify(phoneLegible)})`)}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    for (const v of ['schema', 'grounded']) if (await page.locator(`[data-testid="${v}-view-table"]`).count()) await page.click(`[data-testid="${v}-view-table"]`);
  }

  /**
   * The Ontology view's Explore section (NOTES D36 to D40), compared with what harness/explore.mjs computed
   * (out/explore.json) and with web/explore.js and web/ontology.js run here on the same inputs.
   * @param {any} doc @param {any[]} questions @param {any} session @param {any} recorded
   */
  async function exploreSection(doc, questions, session, recorded) {
    const explore = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'explore.json'), 'utf8'));
    const ix = indexOf(doc);
    const store = () => page.evaluate(() => /** @type {any} */ (window).ex02.store());
    say('');
    say('## the Ontology view: the picture, the entries beside the store, the search, what each query used');
    await page.click('[data-testid="tab-ontology"]');
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('node:organization'));

    // the labels: NVL html overlays under each circle, the label whole (never hyphenated)
    const labels = await page.evaluate(() => [...document.querySelectorAll('[data-testid="onto-label"]')].map((l) => {
      const name = /** @type {HTMLElement} */ (l.querySelector('.nl-name'));
      return { ref: l.getAttribute('data-ref'), text: name.innerText.replace(/\n/g, ''), lines: name.innerText.split('\n').length, inGraph: !!l.closest('[data-testid="onto-graph"]') };
    }));
    const wrongLabels = labels.filter((l) => l.text !== `${doc.nodes[String(l.ref).slice(5)]?.labels?.identifier}` || !l.inGraph);
    const twoLines = labels.filter((l) => l.lines > 1).map((l) => l.text);
    say(`labels: ${labels.length} node types labelled under their circles, each the label whole, none hyphenated (on two lines, between its words: ${twoLines.join(', ') || 'none'}): ${check(labels.length === Object.keys(doc.nodes).length && !wrongLabels.length && twoLines.every((t) => t.length > 13), `a label is not the node type's (${wrongLabels.map((l) => l.text).join(', ')})`)}`);
    const legend = await page.evaluate(() => ({ themes: document.querySelectorAll('[data-testid="onto-legend"] .lg-theme').length, items: document.querySelectorAll('[data-testid="onto-legend"] .lg-list li').length }));
    say(`the legend: ${legend.items} things the picture encodes, and the document's ${legend.themes} colour families: ${check(legend.themes === themesOf(doc).length && legend.items >= 4, 'the legend lacks a theme or an item')}`);

    // every node type, relationship type and vocabulary: the figures the visitor reads are the harness's
    /** @param {string} ref */
    const openAndWait = async (ref) => {
      await page.evaluate((r) => /** @type {any} */ (window).ex02.openEntry(r), ref);
      const at = /** @type {any} */ (entryOf(doc, ref)).ref;
      await page.waitForFunction((r) => { const d = document.querySelector('[data-testid="onto-entry"]'); return d?.getAttribute('data-ref') === r && ['done', 'failed'].includes(d.getAttribute('data-profile') ?? ''); }, at, { timeout: WAIT_MS });
    };
    /** @type {string[]} */ const figureProblems = [];
    let figures = 0;
    for (const ref of [...ix.nodes, ...ix.relationships]) {
      await openAndWait(ref);
      const want = explore.profiles[ref];
      const dom = await page.evaluate(() => {
        const d = /** @type {HTMLElement} */ (document.querySelector('[data-testid="onto-entry"]'));
        return {
          profile: d.getAttribute('data-profile'),
          count: d.querySelector('[data-testid="onto-count"]')?.getAttribute('data-value') ?? null,
          props: [...d.querySelectorAll('[data-testid="onto-property"]')].map((p) => ({ ref: p.getAttribute('data-ref'), carried: p.querySelector('[data-testid="onto-figure"]')?.getAttribute('data-carried') ?? null,
            of: p.querySelector('[data-testid="onto-figure"]')?.getAttribute('data-of') ?? null, words: p.querySelector('[data-testid="onto-figure-words"]')?.textContent ?? null,
            values: [...p.querySelectorAll('[data-testid="onto-value"]')].map((v) => [v.getAttribute('data-value'), Number(v.getAttribute('data-n'))]),
            within: p.querySelector('[data-testid="onto-figure-range"]')?.getAttribute('data-within') ?? null, unlisted: p.querySelector('[data-testid="onto-figure-unlisted"]')?.getAttribute('data-nodes') ?? null,
            queries: p.querySelectorAll('[data-testid="onto-query"] pre.cypher').length })),
          ends: [...d.querySelectorAll('[data-testid="onto-end"]')].map((e) => ({ side: e.getAttribute('data-side'), words: e.querySelector('[data-testid="onto-end-words"]')?.textContent ?? null, holds: e.querySelector('.fig-end')?.getAttribute('data-holds') ?? null })),
          direction: d.querySelector('[data-testid="onto-direction"]')?.getAttribute('data-undirected') ?? null,
        };
      });
      const bad = [];
      if (dom.profile !== 'done') bad.push(`the profile is ${dom.profile}`);
      if (dom.count !== String(want.total.value)) bad.push(`the count reads ${dom.count}, the harness ${want.total.value}`);
      for (const f of want.properties) {
        const p = dom.props.find((x) => x.ref === f.ref);
        if (!p) { bad.push(`${f.ref} is not listed`); continue; }
        figures++;
        if (p.carried !== String(f.carried) || p.of !== String(f.of)) bad.push(`${f.ref}: ${p.carried} of ${p.of}, the harness ${f.carried} of ${f.of}`);
        const r = rangeWords(f);
        const words = `${carriedWords(f)} carry it${f.distinct !== undefined ? ` · ${f.distinct === f.carried && f.carried > 1 ? 'every value different' : `${NUM.format(f.distinct)} distinct`}` : ''}${r ? ` · ${r}` : ''}`;
        if (p.words !== words) bad.push(`${f.ref}: reads "${p.words}", the harness's figures say "${words}"`);
        const shownValues = f.values && !(f.distinct === f.carried && f.carried > 1) ? f.values.slice(0, f.rule ? 12 : 8).map((/** @type {any} */ v) => [v.value ?? '', v.n]) : [];
        if (canon(p.values) !== canon(shownValues)) bad.push(`${f.ref}: its values read ${clip(JSON.stringify(p.values), 80)}, the harness ${clip(JSON.stringify(shownValues), 80)}`);
        if ((f.declared ? String(f.declared.within) : null) !== p.within) bad.push(`${f.ref}: the range check reads ${p.within}`);
        if ((f.unlisted && !f.unlisted.error ? String(f.unlisted.nodes) : null) !== p.unlisted) bad.push(`${f.ref}: the vocabulary check reads ${p.unlisted}`);
        if (p.queries !== f.queries.length) bad.push(`${f.ref}: ${p.queries} queries behind it, the harness ran ${f.queries.length}`);
      }
      for (const side of ['from', 'to']) {
        const e = want.ends?.[side];
        if (!e) continue;
        const d = dom.ends.find((x) => x.side === side);
        const words = `${endWords(e)}; ${NUM.format(e.none)} of ${NUM.format(e.nodes)} have none`;
        if (d?.words !== words || d?.holds !== (e.holds === null ? '' : String(e.holds))) bad.push(`${side}: reads "${d?.words}" (${d?.holds}), the harness "${words}" (${e.holds})`);
      }
      if (ref.startsWith('relationship:') && dom.direction !== String(/** @type {any} */ (entryOf(doc, ref)).direction.undirected)) bad.push(`the direction rule reads ${dom.direction}`);
      for (const b of bad) figureProblems.push(`${ref}: ${b}`);
    }
    say(`every node and relationship type opened: the count, ${figures} property figures (how many carry it, distinct, range or lengths, values, the range and vocabulary checks, the queries behind them) and both ends of each relationship type read as harness/explore.mjs counted them: ${check(!figureProblems.length, `an entry's figures differ (${figureProblems.slice(0, 3).join('; ')})`)}`);
    for (const p of figureProblems.slice(0, 10)) say(`    MISMATCH: ${p}`);
    let vocabOk = 0;
    /** @type {string[]} */ const vocabProblems = [];
    /** @type {string[]} */ const vocabNulls = [];
    for (const ref of ix.vocabularies) {
      await openAndWait(ref);
      const want = explore.profiles[ref].properties.find((/** @type {any} */ f) => f.ref === /** @type {any} */ (entryOf(doc, ref)).property.ref);
      const cells = await page.evaluate(() => [...document.querySelectorAll('[data-testid="onto-vocab"] td.fig-slot')].map((td) => [td.getAttribute('data-value'), Number(td.getAttribute('data-n'))]));
      // against the harness's own second count of every value (out/explore.json `vocabulary`, a statement apart from the profile's)
      vocabNulls.push(...(await strayNull()).map((x) => `${ref} ${x}`));
      const again = explore.vocabulary[ref] ?? {};
      const rest = await page.evaluate(() => document.querySelector('[data-testid="onto-vocab-rest"] .fig-words')?.textContent ?? '');
      const wantRest = `${carriedWords(want)} carry it${want.distinct === undefined ? '' : `, ${NUM.format(want.distinct)} distinct ${want.by ? 'codes' : want.distinct === 1 ? 'value' : 'values'}`}.`;
      const same = cells.length === Object.keys(again).length && cells.every(([v, n]) => Object.hasOwn(again, String(v)) && again[String(v)] === n);
      if (same && rest === wantRest) vocabOk++; else vocabProblems.push(`${ref}: ${clip(JSON.stringify(cells), 60)} against ${clip(JSON.stringify(again), 60)}; "${rest}" against "${wantRest}"`);
    }
    for (const p of vocabProblems.slice(0, 5)) say(`    MISMATCH: ${p}`);
    say(`every vocabulary opened: each value's count in the store beside its meaning, as the harness counted it: ${vocabOk} of ${ix.vocabularies.length} ${check(vocabOk === ix.vocabularies.length, 'a vocabulary\'s counts differ')}; no stray "null" under any of them: ${check(!vocabNulls.length, `a stray null: ${vocabNulls.slice(0, 2).join(', ')}`)}`);
    // a property opens its holder, its row marked, with its figures; a rule and a worked example open with the elements they are about, each a link
    await openAndWait('property:organization.stock-exchange');
    const marked = await page.evaluate(() => document.querySelector('[data-testid="onto-property"].focus')?.getAttribute('data-ref'));
    say(`property:organization.stock-exchange opens :Organization with its row marked (${marked}): ${check(marked === 'property:organization.stock-exchange', 'a property does not open its holder marked')}`);
    for (const ref of [ix.guidance[0], ix.cookbook[0]]) {
      await page.evaluate((r) => /** @type {any} */ (window).ex02.openEntry(r), ref);
      await page.waitForFunction((r) => document.querySelector('[data-testid="onto-entry"]')?.getAttribute('data-ref') === r, ref);
      const e = /** @type {any} */ (entryOf(doc, ref));
      const links = await page.evaluate(() => [...document.querySelectorAll('[data-testid="onto-entry"] .about [data-ref]')].map((b) => b.getAttribute('data-ref')));
      const sel = (await page.evaluate(() => /** @type {any} */ (window).ex02.ontologyStats()))?.selected ?? [];
      const target = e.elements.find((/** @type {any} */ x) => x.known)?.ref;
      await page.click(`[data-testid="onto-entry"] .about [data-ref="${target}"]`);
      const landedOn = await page.evaluate(() => document.querySelector('[data-testid="onto-entry"]')?.getAttribute('data-ref'));
      say(`${ref}: ${links.length} elements it is about, each a link (the document lists ${e.elements.length}); the picture selects ${sel.length}; the first opens ${landedOn}: ${check(canon(links) === canon(e.elements.map((/** @type {any} */ x) => x.ref)) && canon(sel) === canon(e.drawn.slice().sort()) && landedOn === entryOf(doc, target)?.ref, `${ref} does not open its elements`)}`);
    }

    // the search: every example chip, then a question typed under ?test=1 (no model: its words alone)
    /** @type {string[]} */ const searchProblems = [];
    for (const text of SEARCH_EXAMPLES) {
      await page.click(`[data-testid="onto-search-chip"][data-text="${text}"]`);
      await page.waitForFunction((t) => { const s = /** @type {any} */ (window).ex02.store().search; return s?.text === t && s.state !== 'running'; }, text, { timeout: WAIT_MS });
      const want = explore.searches[text].hybrid;
      const dom = await page.evaluate(() => ({
        mode: document.querySelector('[data-testid="onto-search-status"]')?.getAttribute('data-mode'), source: document.querySelector('[data-testid="onto-search-status"]')?.getAttribute('data-source'),
        status: document.querySelector('[data-testid="onto-search-status"]')?.textContent ?? '',
        groups: [...document.querySelectorAll('[data-testid="onto-search-group"]')].map((g) => ({ id: g.getAttribute('data-group'), refs: [...g.querySelectorAll('[data-testid="onto-search-item"]')].map((i) => i.getAttribute('data-ref')) })),
        on: /** @type {any} */ (window).ex02.ontologyStats()?.lit?.on ?? null,
      }));
      const wantGroups = want.groups.map((/** @type {any} */ g) => ({ id: g.id, refs: g.items.map((/** @type {any} */ i) => i.ref) }));
      if (dom.mode !== 'hybrid' || dom.source !== 'committed') searchProblems.push(`${text}: searched ${dom.mode} with a ${dom.source} vector`);
      if (canon(dom.groups) !== canon(wantGroups)) searchProblems.push(`${text}: the groups differ from the harness's`);
      if (canon(dom.on) !== canon(want.lit)) searchProblems.push(`${text}: the picture lights ${dom.on?.length}, the harness ${want.lit.length}`);
      if (!dom.status.startsWith(`${NUM.format(want.total)} part`)) searchProblems.push(`${text}: the status reads "${clip(dom.status, 60)}"`);
      say(`search "${text}": ${want.total} parts in ${wantGroups.map((g) => `${g.id} ${g.refs.length}`).join(', ')}, ${want.lit.length} types lit, by words and meaning with the committed vector`);
    }
    say(`  every example search shows what the harness's retrieval found, grouped as web/explore.js groups it, and the picture lights the same types: ${check(!searchProblems.length, `a search differs (${searchProblems.slice(0, 3).join('; ')})`)}`);
    const far = 'Which carmakers worry about what batteries cost?';
    await page.fill('[data-testid="onto-search-input"]', far);
    await page.click('[data-testid="onto-search-go"]');
    await page.waitForFunction((t) => { const s = /** @type {any} */ (window).ex02.store().search; return s?.text === t && s.state !== 'running'; }, far, { timeout: WAIT_MS });
    const typed = await page.evaluate(() => ({ mode: document.querySelector('[data-testid="onto-search-status"]')?.getAttribute('data-mode'), text: document.querySelector('[data-testid="onto-search-status"]')?.textContent ?? '', items: document.querySelectorAll('[data-testid="onto-search-item"]').length }));
    say(`a typed search under ?test=1, ${JSON.stringify(far)}: ${typed.mode}, ${typed.items} found (the harness: ${explore.searches[far].words.total}); the page says ${JSON.stringify(clip(typed.text, 140))}: ${check(typed.mode === 'words' && /off under \?test=1/.test(typed.text) && typed.items === explore.searches[far].words.total, 'a typed search without a model is not said to be by words alone')}`);
    await page.click('[data-testid="onto-clear"]');
    const cleared = await page.evaluate(() => ({ lit: /** @type {any} */ (window).ex02.store().lit, on: /** @type {any} */ (window).ex02.ontologyStats()?.lit }));
    say(`"Show the whole model" clears what is lit: ${check(cleared.lit === null && cleared.on === null, 'clearing leaves something lit')}`);

    // what each query used: an ask whose schema-only query writes a link against the rules, seen from the Ask view's action
    // competitors-count-microsoft: the schema-only query writes a link against the rules; customers-goldman-sachs: the grounded query uses a full-text index
    for (const usesId of ['competitors-count-microsoft', 'customers-goldman-sachs']) {
      await page.click('[data-testid="tab-ask"]');
      const uq = questions.find((/** @type {any} */ q) => q.id === usesId);
      const ust = await askPage({ question: uq.question, questionId: uq.id });
      await page.click('[data-testid="see-on-ontology"]');
      await page.waitForFunction(() => document.body.dataset.view === 'ontology' && !!document.querySelector('[data-testid="onto-uses-group"]'));
      const want = askOverlay({ question: uq.question, sides: { schema: { reply: { cypher: recorded.replies[uq.id].schema.reply.cypher } }, grounded: { reply: { cypher: recorded.replies[uq.id].grounded.reply.cypher } } }, retrieval: null, choice: ust.choice }, doc);
      const udom = await page.evaluate(() => ({
        groups: Object.fromEntries([...document.querySelectorAll('[data-testid="onto-uses-group"]')].map((g) => [g.getAttribute('data-group'), [...g.querySelectorAll('[data-testid="onto-uses-item"]')].map((i) => i.getAttribute('data-ref'))])),
        misused: [...document.querySelectorAll('[data-testid="onto-misused-item"]')].map((m) => `${m.getAttribute('data-side')} ${m.getAttribute('data-rule')} ${m.getAttribute('data-ref')}`),
        marks: /** @type {any} */ (window).ex02.ontologyStats()?.lit?.marks ?? null,
        loops: [...document.querySelectorAll('[data-testid="onto-loop"]')].map((l) => l.textContent ?? '').sort(),
      }));
      const a = want.sides.schema.refs;
      const b = want.sides.grounded.refs;
      const wantGroups = Object.fromEntries([['both', a.filter((/** @type {string} */ r) => b.includes(r))], ['schema', a.filter((/** @type {string} */ r) => !b.includes(r))], ['grounded', b.filter((/** @type {string} */ r) => !a.includes(r))]].filter(([, v]) => v.length));
      const wantMisused = ['schema', 'grounded'].flatMap((v) => want.sides[v].misused.map((/** @type {any} */ m) => `${v} ${m.rule} ${m.ref}`));
      const wantMarks = Object.fromEntries(Object.entries(want.marks).map(([r, m]) => [r, [m.schema ? 'A' : '', m.grounded ? 'B' : '', m.misused.length ? '!' : '', m.retrieved ? 'R' : ''].filter(Boolean).join(' ')]).filter(([, t]) => t).sort(([x], [y]) => (x < y ? -1 : 1)));
      // a relationship type that starts and ends at one node type is marked on that type's label, not on its line
      const wantLoops = Object.entries(wantMarks).filter(([r]) => r.startsWith('relationship:')).map(([r, t]) => [/** @type {any} */ (entryOf(doc, r)), t]).filter(([e]) => e.from.ref === e.to.ref).map(([e, t]) => `${e.type} ${t}`).sort();
      say(`${uq.id}: ${wantLoops.length} lit relationship types loop on one node type, each marked on its label (${wantLoops.join('; ') || 'none'}): ${check(canon(udom.loops) === canon(wantLoops), `the loops marked on the labels differ (${JSON.stringify(udom.loops)} against ${JSON.stringify(wantLoops)})`)}`);
      say(`${uq.id}, from "See what each query used": both ${wantGroups.both?.length ?? 0}, only the schema-only query ${wantGroups.schema?.length ?? 0}, only the grounded one ${wantGroups.grounded?.length ?? 0}; against the rules: ${wantMisused.join(', ') || 'none'}; marked on the picture ${Object.entries(wantMarks).map(([r, t]) => `${r} ${t}`).join(', ')}: ${check(canon(udom.groups) === canon(wantGroups) && canon(udom.misused) === canon(wantMisused) && canon(udom.marks) === canon(wantMarks), 'what each query used differs from web/uses.js on the recorded queries')}`);
    }
    // the focused prompt's retrieval, with its scores
    const f = session.focused;
    await page.click('[data-testid="tab-ask"]');
    const fst = await askPage({ question: f.question, questionId: f.id, choice: { grounded: 'focused' } });
    await page.evaluate(() => /** @type {any} */ (window).ex02.showUses());
    await page.waitForSelector('[data-testid="onto-retrieved"]');
    const rdom = await page.evaluate(() => [...document.querySelectorAll('[data-testid="onto-retrieved-item"]')].map((i) => [i.getAttribute('data-ref'), i.getAttribute('data-score')]));
    const rwant = fst.retrieval.elements.map((/** @type {any} */ e) => [e.ref, String(e.why.find((/** @type {any} */ w) => w.by === 'vector')?.score ?? '')]);
    say(`the focused prompt (${f.id}): what retrieval selected listed with its scores, ${rdom.length} (the harness: ${f.elements}), and marked R on the picture: ${check(canon(rdom) === canon(rwant) && rdom.length === f.elements, 'the retrieval listed differs')}`);

    // at a phone's width: the picture narrowed and stretched, every type inside it, labels readable
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('[data-testid="onto-clear"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.ontologyStats()?.portrait === true, null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(300);
    const phone = await page.evaluate(() => {
      const s = /** @type {any} */ (window).ex02.ontologyStats();
      const heights = [...document.querySelectorAll('[data-testid="onto-label"] .nl-tag')].map((t) => t.getBoundingClientRect().height);
      return { portrait: s.portrait, outside: s.outside, touching: s.touching, box: s.box, least: Math.min(...heights), scroll: document.documentElement.scrollWidth };
    });
    say(`at 390 pixels wide: the picture is ${phone.box.width} by ${phone.box.height}, narrowed and stretched (${phone.portrait}), ${phone.outside.length} types outside it, ${phone.touching.length} circles touching another, the smallest label ${phone.least >= 12 ? 'at least 12' : 'UNDER 12'} pixels tall, no sideways scroll: ${check(phone.portrait && !phone.outside.length && !phone.touching.length && phone.least >= 12 && phone.scroll <= 390, 'the picture at a phone\'s width')}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(300);
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('node:organization'));
  }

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
    const chipAsk = await page.evaluate(() => /** @type {any} */ (window).ex02.store().ask);
    for (const v of ['schema', 'grounded']) {
      await page.click(`[data-testid="${v}-prompt-view"]`);
      await page.waitForSelector('[data-testid="prompt-dialog"]');
      await page.click('[data-testid="prompt-texts"] summary');
      // the text drawn, layer by layer, is the prompt the side was sent
      const text = await page.evaluate((id) => [...document.querySelectorAll(`[data-testid="prompt-text-${id}"] pre`)].map((p) => p.textContent ?? '').join(''), v);
      const claim = (await page.textContent(`[data-testid="${v}-prompt"]`)) ?? '';
      promptSizes.push(`${v}: ${text === chipAsk.sides[v].prompt.text ? 'the prompt sent' : 'NOT THE PROMPT SENT'} (${/about [\d,]+ tokens/.exec(claim)?.[0] ?? 'no size'})`);
      check(text === chipAsk.sides[v].prompt.text, `the ${v} side's prompt view shows the prompt it was sent`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="prompt-dialog"]', { state: 'detached' });
    }
    say(`"Inside the prompt" opens and closes from each side, its text the side's prompt: ${promptSizes.join('; ')}`);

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
    const offered = await page.evaluate(() => [...document.querySelectorAll('[data-testid="grounded-view"] button')].map((b) => b.textContent));
    for (const to of ['table', 'passages']) {
      await page.click(`[data-testid="grounded-view-${to}"]`);
      layouts.push(await page.evaluate(() => `${document.querySelector('[data-testid="grounded-rows"]')?.getAttribute('data-layout')} (${document.querySelectorAll('[data-testid="grounded-rows"] tbody tr').length || document.querySelectorAll('[data-testid="grounded-rows"] [data-testid="news-item"]').length} rows)`));
    }
    say(`${news.id}: the grounded side offers ${offered.join(', ')}; its passages switch to a table and back: ${layouts.join(', then ')}: ${check(offered.join(',') === 'Passages,Table,Graph' && /^table \(\d+ rows\)$/.test(layouts[0]) && /^passages \(\d+ rows\)$/.test(layouts[1]), 'the passages switch to a table and back')}`);

    await askViewSection(doc, questions, session);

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
    say(`NVL holds ${picture.nodes} node types and ${picture.relationships} relationship types (the document has ${nodeTypes} and ${relTypes}), ${picture.outside.length} outside its panel, ${picture.touching.length} circles touching another: ${check(picture.nodes === nodeTypes && picture.relationships === relTypes && picture.outside.length === 0 && picture.touching.length === 0, 'NVL holds every type of the document, inside its panel')}`);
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
      const lit = await page.evaluate(() => /** @type {any} */ (window).ex02.store().lit);
      landed.push(`${ref} opens ${e.ref}${e.focus ? ` with ${e.focus} marked` : ''}, "${clip(e.desc, 60)}", and lights what the two queries used (${lit}) ${check(okEntry && lit === 'ask', `an entry opened from a difference (${ref}) lands on it, with the ask's uses lit`)}`);
      await page.click('[data-testid="tab-ask"]');
    }
    for (const l of landed) say(`from a difference: ${l}`);

    await exploreSection(doc, questions, session, recorded);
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
