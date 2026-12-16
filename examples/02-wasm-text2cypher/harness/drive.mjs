#!/usr/bin/env node
// @ts-check
/**
 * harness/drive.mjs: example 02's browser section. Headless Chromium (Playwright's) against dist/,
 * served as GitHub Pages serves it (lib/serve.mjs: the sub-path, no custom headers, the page's own
 * CSP <meta>), in recorded mode with ?test=1 (CI has no GPU, and a model's output is not byte-stable).
 *
 *   node harness/drive.mjs [--out out/browser.txt]          (after npm run build and the session section)
 *   node harness/drive.mjs --smoke --base-url <deployed URL> (a deployed site: boots, loads, asks one question,
 *                                                         and its database file is served at the manifest's size)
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
 *   - the Checks section (D50 to D53), against out/checks.json from harness/checks.mjs: nothing runs until asked; the
 *     SDK's sets on both documents and what the comparison found; a run of every check through the engine, its
 *     progress, the totals, the standings, every kind and element, every row's result, standing and extent, the three
 *     what-if rules with their first violations; an Explore entry's count of its checks and its link landing on them; a
 *     check's link opening its entry; the section tabs from the keyboard; a table under every chart; 390 pixels wide;
 *   - the Document section (D54 to D56), against out/docview.json from harness/docview.mjs: the six forms, the contents
 *     list and its jumps, Copy, what the SDK offers, every kind of addition in both documents, an element's two versions,
 *     and the five downloads equal, byte for byte, to what the harness generates; the database file the build shipped
 *     (dist/database.json, D58) offered with every word web/database.js gives for it, its commands docview.json's, served
 *     as Pages serves it and saved byte for byte, and not offered (with the reason) when its manifest is missing or
 *     wrong; 390 pixels wide;
 *   - the Evidence view (D47 to D49), against out/evidence-view.json from harness/evidence.mjs: the evidence file
 *     fetched only when the view is shown; every bar, meter, mark, group, order, ablation, dot and retrieval figure
 *     the visitor reads equal to the harness's; a mark's answer as the file has it; the grid's keyboard; every
 *     limit beside the section it qualifies; a table under every chart; the Ask view's link landing on the
 *     question's row, a row asking its question on the Ask view; the view at a phone's width;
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
import { STANDING_ORDER, extentWords, groupWords, rowWords } from '../web/checks.js';
import { databaseWords, readManifest } from '../web/database.js';
import { EXPLAINED, share } from '../web/evidence.js';
import { SEARCH_EXAMPLES, askOverlay, carriedWords, endWords, rangeWords } from '../web/explore.js';
import { entry as entryOf, index as indexOf, picture as pictureOf, themes as themesOf } from '../web/ontology.js';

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
/** Drawn lengths (percent) against the lengths the numbers give, within a rounding: a bar can be wrong while its words are right. @param {Array<number | string | null>} got @param {Array<number | string | null>} want */
const lengthsEqual = (got, want) => got.length === want.length && got.length > 0 && got.every((x, i) => (typeof x === 'number' && typeof want[i] === 'number' ? Math.abs(x - want[i]) < 0.05 : x === want[i]));
/** @param {number} c @param {number} n */
const frac = (c, n) => (100 * c) / Math.max(1, n);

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
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(base).origin }).catch(() => {});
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

  /**
   * The Explore picture's text, read as a visitor sees it (NOTES D40): every node type's label, every name under a label (a loop's),
   * every relationship type's name on its line, each an oriented box (NVL turns a line's name with the line), and which of them
   * overlap another, cover a circle not their own or run outside the picture's panel.
   */
  const pictureText = async () => page.evaluate(async () => {
    // NVL moves its overlays on its next frame after the camera moves (a view shown again is framed again): read after it
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 200))));
    const graph = /** @type {HTMLElement} */ (document.querySelector('[data-testid="onto-graph"]'));
    const g = graph.getBoundingClientRect();
    /** @type {Array<{name: string, own: string | null, cx: number, cy: number, w: number, h: number, angle: number}>} */ const boxes = [];
    /** @param {Element} el @param {string | null} own */
    const add = (el, own) => {
      const e0 = /** @type {HTMLElement} */ (el);
      if (!e0.offsetWidth || e0.closest('[hidden]')) return;
      let m = new DOMMatrix();
      for (let e = /** @type {HTMLElement | null} */ (e0); e && e !== graph; e = e.parentElement) { const t = getComputedStyle(e).transform; if (t && t !== 'none') m = new DOMMatrix(t).multiply(m); }
      const r = e0.getBoundingClientRect();
      const scale = Math.hypot(m.a, m.b);
      boxes.push({ name: (e0.textContent ?? '').trim(), own, cx: (r.left + r.right) / 2 - g.left, cy: (r.top + r.bottom) / 2 - g.top, w: e0.offsetWidth * scale, h: e0.offsetHeight * scale, angle: Math.atan2(m.b, m.a) });
    };
    for (const t of graph.querySelectorAll('.nl-tag, .nl-loop')) add(t, t.closest('.nl')?.getAttribute('data-ref') ?? null);
    for (const t of graph.querySelectorAll('.rl-tag')) add(t, null);
    /** @param {typeof boxes[number]} b @returns {number[][]} */
    const corners = (b) => { const c = Math.cos(b.angle); const sn = Math.sin(b.angle); return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => [b.cx + (u * b.w / 2) * c - (v * b.h / 2) * sn, b.cy + (u * b.w / 2) * sn + (v * b.h / 2) * c]); };
    /** separated along an edge's normal of either box (half a pixel's grace) @param {typeof boxes[number]} a @param {typeof boxes[number]} b */
    const apart = (a, b) => { const pa = corners(a); const pb = corners(b);
      for (const poly of [pa, pb]) for (let i = 0; i < 4; i++) {
        const [x1, y1] = poly[i]; const [x2, y2] = poly[(i + 1) % 4]; const nx = y2 - y1; const ny = x1 - x2;
        const A = pa.map(([x, y]) => x * nx + y * ny); const B = pb.map(([x, y]) => x * nx + y * ny);
        const len = Math.hypot(nx, ny) || 1;
        if (Math.max(...A) < Math.min(...B) + 0.5 * len || Math.max(...B) < Math.min(...A) + 0.5 * len) return true;
      }
      return false; };
    const overlaps = [];
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) if (!apart(boxes[i], boxes[j])) overlaps.push(`${boxes[i].name} / ${boxes[j].name}`);
    const s = /** @type {any} */ (window).ex02.ontologyStats();
    const onCircle = [];
    for (const b of boxes) for (const c of s.circles) {
      if (c.id === b.own) continue;
      const ca = Math.cos(-b.angle); const sa = Math.sin(-b.angle); const dx = c.x - b.cx; const dy = c.y - b.cy;
      const lx = dx * ca - dy * sa; const ly = dx * sa + dy * ca;
      if (Math.hypot(lx - Math.max(-b.w / 2, Math.min(b.w / 2, lx)), ly - Math.max(-b.h / 2, Math.min(b.h / 2, ly))) < c.r - 1) onCircle.push(`${b.name} on ${c.id}`);
    }
    const outside = boxes.filter((b) => corners(b).some(([x, y]) => x < -1 || y < -1 || x > g.width + 1 || y > g.height + 1)).map((b) => b.name);
    return { count: boxes.length, overlaps, onCircle, outside, captions: s.captions, portrait: s.portrait, scale: s.camera.scale, box: s.box,
      loops: [...graph.querySelectorAll('[data-testid="onto-loop"]')].filter((l) => !/** @type {HTMLElement} */ (l).hidden).map((l) => ({ holder: l.closest('.nl')?.getAttribute('data-ref'), ref: l.getAttribute('data-ref'), text: l.querySelector('.nl-loop-type')?.textContent ?? '' })),
      folded: [...graph.querySelectorAll('[data-testid="onto-loops-folded"]')].filter((l) => !/** @type {HTMLElement} */ (l).hidden).map((l) => `${l.closest('.nl')?.getAttribute('data-ref')}: ${l.textContent}`) };
  });
  /** Whether a pictureText() reading is legible, and its problems in a few words. @param {any} t */
  const textProblems = (t) => { const p = [...t.overlaps.map((/** @type {string} */ x) => `overlap: ${x}`), ...t.onCircle, ...t.outside.map((/** @type {string} */ x) => `outside: ${x}`)]; return p.length ? [`at scale ${Number(t.scale).toFixed(3)} in ${t.box.width} by ${t.box.height}`, ...p] : p; };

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
    say(`from the Ask box, with the recorded answers: the schema-only prompt in ${r0.schema.length} parts, the grounded one in ${r0.grounded.length}, each part's tokens and share the harness's: ${check(canon(r0.schema) === canon(want(av.anatomy.recorded.schema, false)) && canon(r0.grounded) === canon(want(av.anatomy.recorded.grounded, true)), 'the prompt\'s parts differ from harness/ask-view.mjs')}`);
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
    say(`an ask whose grounded prompt left out the worked examples: its side says ${JSON.stringify(without)}, its prompt ${NUM.format(lst.sides.grounded.prompt.tokens)} tokens (the harness: ${NUM.format(av.anatomy.recordedWithoutCookbook)}), and the recording, made for the whole prompt, is not run (${lst.sides.grounded.reply.outcome}): ${check(without === 'without: worked examples' && lst.sides.grounded.prompt.tokens === av.anatomy.recordedWithoutCookbook && lst.sides.grounded.reply.outcome === 'stale', 'the side does not say what its prompt left out')}`);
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
        cut: tags.filter((t) => t.cut).length, shortestCut: Math.round(Math.min(Infinity, ...tags.filter((t) => t.cut).map((t) => t.r - t.l))),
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
    // the open node's panel says, in words, what each of its lines in the picture is
    const links = await page.evaluate((x) => [...document.querySelectorAll(`[data-testid="${x}-graph-node"] [data-testid="graph-link"]`)].map((l) => `${l.getAttribute('data-out') === 'true' ? '->' : '<-'} ${l.getAttribute('data-type')} ${l.getAttribute('data-other')}`), ex.side);
    const wantLinks = est.rels.map((/** @type {string} */ id) => /^(.*) -([A-Z_]+)-> (.*)$/.exec(id)).filter((/** @type {any} */ m) => m && (m[1] === ex.node || m[3] === ex.node))
      .map((/** @type {any} */ m) => ({ out: m[1] === ex.node, type: m[2], other: m[1] === ex.node ? m[3] : m[1] }))
      .map((/** @type {any} */ l) => ({ ...l, caption: est.nodes.find((/** @type {any} */ n) => n.id === l.other)?.caption ?? '' }))
      .sort((/** @type {any} */ a, /** @type {any} */ b) => (a.type < b.type ? -1 : a.type > b.type ? 1 : a.caption < b.caption ? -1 : a.caption > b.caption ? 1 : 0))
      .map((/** @type {any} */ l) => `${l.out ? '->' : '<-'} ${l.type} ${l.other}`);
    say(`  its panel lists what it is linked to in the picture, ${links.length} relationships each with its type, direction and other end (${links.slice(0, 3).map((l) => { const [dir, type, ...rest] = l.split(' '); return `${dir} ${type} ${est.nodes.find((/** @type {any} */ n) => n.id === rest.join(' '))?.caption ?? '?'}`; }).join('; ')}…), the picture's own: ${check(links.length > 0 && canon(links) === canon(wantLinks), `the node's links differ (${JSON.stringify(links.slice(0, 3))} against ${JSON.stringify(wantLinks.slice(0, 3))})`)}`);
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
    say(`at 390 pixels wide: the graph is ${phoneGraph.w} pixels wide with no sideways scroll, its ${phoneLegible.count} captions laid out in two columns overlapping ${phoneLegible.overlaps.length}, cut to a few letters ${phoneLegible.narrow.length}, cut at all ${phoneLegible.cut} (${phoneLegible.cut ? `the shortest still ${phoneLegible.shortestCut >= 120 ? 'at least 120' : 'UNDER 120'} pixels wide` : 'none'}), outside the panel ${phoneLegible.outside.length}, and the prompt view ${phoneDialog.w} wide, nothing wider inside it: ${check(phoneGraph.scroll <= 390 && phoneGraph.w > 0 && phoneGraph.w <= 390 && phoneDialog.inner && phoneDialog.w <= 390 && !phoneLegible.overlaps.length && !phoneLegible.narrow.length && !phoneLegible.outside.length && (!phoneLegible.cut || phoneLegible.shortestCut >= 120), `the graph or the prompt view at a phone's width (${JSON.stringify(phoneLegible)})`)}`);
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
    // the names: every relationship type on its line, one that loops under its node type's label; and every piece of text legible
    // (with nothing lit: the entries opened from differences above left what an ask used lit)
    if (await page.locator('[data-testid="onto-clear"]').isVisible()) await page.click('[data-testid="onto-clear"]');
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('node:organization'));
    const pic = pictureOf(doc);
    await page.waitForTimeout(300);
    const t0 = await pictureText();
    const lines = pic.rels.filter((r) => r.from !== r.to);
    const loops = pic.rels.filter((r) => r.from === r.to);
    const unnamed = lines.filter((r) => t0.captions[r.ref] !== r.type).map((r) => r.type);
    const wantLoops = loops.map((r) => ({ holder: r.from, ref: r.ref, text: r.type }));
    const holders = [...new Set(loops.map((r) => r.from))].map((ref) => `${String(ref).slice(5)} ${loops.filter((r) => r.from === ref).length}`);
    say(`names: ${lines.length} relationship types named on their lines, and ${loops.length} that start and end at one node type named under its label (${holders.join(', ')}): ${check(!unnamed.length && canon(t0.loops) === canon(wantLoops), `a relationship type is not named (${unnamed.join(', ')}; loops ${JSON.stringify(t0.loops)})`)}`);
    say(`  at ${page.viewportSize()?.width} by ${page.viewportSize()?.height}, with :Organization open: ${t0.count} pieces of text, none over another, none on another type's circle, none outside the panel: ${check(!textProblems(t0).length, `the picture's text (${textProblems(t0).slice(0, 4).join('; ')}; ${t0.count} pieces)`)}`);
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
            meter: (() => { const i = /** @type {HTMLElement | null} */ (p.querySelector('[data-testid="onto-figure"] .meter i')); return i ? parseFloat(i.style.width) : null; })(),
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
        // the meter beside "In the store" is drawn as long as the share of the nodes that carry it (rounded to a whole percent)
        if (p.meter === null || Math.abs(p.meter - Math.round((100 * f.carried) / Math.max(1, f.of ?? f.carried))) > 0.5) bad.push(`${f.ref}: its meter is ${p.meter}% long, ${f.carried} of ${f.of ?? f.carried} carry it`);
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
      const tx = await pictureText();
      if (textProblems(tx).length) searchProblems.push(`${text}: the picture's text (${textProblems(tx).slice(0, 3).join('; ')})`);
      if (Object.entries(tx.captions).some(([r, c]) => c && !want.lit.includes(r))) searchProblems.push(`${text}: a relationship type not found is named`);
      say(`search "${text}": ${want.total} parts in ${wantGroups.map((g) => `${g.id} ${g.refs.length}`).join(', ')}, ${want.lit.length} types lit, by words and meaning with the committed vector`);
    }
    say(`  every example search shows what the harness's retrieval found, grouped as web/explore.js groups it, and the picture lights the same types, naming only those, its text legible: ${check(!searchProblems.length, `a search differs (${searchProblems.slice(0, 3).join('; ')})`)}`);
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
        loops: [...document.querySelectorAll('[data-testid="onto-loop"][data-lit="1"]')].map((l) => `${l.querySelector('.nl-loop-type')?.textContent} ${l.querySelector('.nl-loop-marks')?.textContent}`).sort(),
      }));
      const ut = await pictureText();
      const a = want.sides.schema.refs;
      const b = want.sides.grounded.refs;
      const wantGroups = Object.fromEntries([['both', a.filter((/** @type {string} */ r) => b.includes(r))], ['schema', a.filter((/** @type {string} */ r) => !b.includes(r))], ['grounded', b.filter((/** @type {string} */ r) => !a.includes(r))]].filter(([, v]) => v.length));
      const wantMisused = ['schema', 'grounded'].flatMap((v) => want.sides[v].misused.map((/** @type {any} */ m) => `${v} ${m.rule} ${m.ref}`));
      const wantMarks = Object.fromEntries(Object.entries(want.marks).map(([r, m]) => [r, [m.schema ? 'A' : '', m.grounded ? 'B' : '', m.misused.length ? '!' : '', m.retrieved ? 'R' : ''].filter(Boolean).join(' ')]).filter(([, t]) => t).sort(([x], [y]) => (x < y ? -1 : 1)));
      // a relationship type that starts and ends at one node type is marked on that type's label, not on its line
      const wantLoops = Object.entries(wantMarks).filter(([r]) => r.startsWith('relationship:')).map(([r, t]) => [/** @type {any} */ (entryOf(doc, r)), t]).filter(([e]) => e.from.ref === e.to.ref).map(([e, t]) => `${e.type} ${t}`).sort();
      say(`${uq.id}: ${wantLoops.length} lit relationship types loop on one node type, each marked on its label (${wantLoops.join('; ') || 'none'}), the picture's text legible: ${check(canon(udom.loops) === canon(wantLoops) && !textProblems(ut).length, `the loops marked on the labels differ (${JSON.stringify(udom.loops)} against ${JSON.stringify(wantLoops)}), or the text (${textProblems(ut).slice(0, 3).join('; ')})`)}`);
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

    // at a phone's width: the picture from the document's tall positions, every type inside it, labels readable
    await page.setViewportSize({ width: 390, height: 844 });
    await page.click('[data-testid="onto-clear"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.ontologyStats()?.portrait === true, null, { timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(300);
    const phone = await page.evaluate(() => {
      const s = /** @type {any} */ (window).ex02.ontologyStats();
      const heights = [...document.querySelectorAll('[data-testid="onto-label"] .nl-tag')].map((t) => t.getBoundingClientRect().height);
      return { portrait: s.portrait, outside: s.outside, touching: s.touching, box: s.box, least: Math.min(...heights), scroll: document.documentElement.scrollWidth };
    });
    say(`at 390 pixels wide: the picture is ${phone.box.width} by ${phone.box.height}, drawn from the document's positions for a tall picture (${phone.portrait}), ${phone.outside.length} types outside it, ${phone.touching.length} circles touching another, the smallest label ${phone.least >= 12 ? 'at least 12' : 'UNDER 12'} pixels tall, no sideways scroll: ${check(phone.portrait && !phone.outside.length && !phone.touching.length && phone.least >= 12 && phone.scroll <= 390, 'the picture at a phone\'s width')}`);
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('node:organization'));
    await page.waitForTimeout(300);
    const pt0 = await pictureText();
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('node:person'));
    await page.waitForTimeout(300);
    const pt1 = await pictureText();
    const personLines = pictureOf(doc).rels.filter((r) => r.from !== r.to && (r.from === 'node:person' || r.to === 'node:person'));
    say(`  with the whole model, no relationship type is named on a line (${Object.values(pt0.captions).filter(Boolean).length}) and the loops of a node type with more than two are folded into one line (${pt0.folded.join(', ')}); with :Person open, its ${personLines.length} named (${Object.entries(pt1.captions).filter(([, c]) => c).map(([, c]) => c).join(', ')}); either way the text legible: ${check(!Object.values(pt0.captions).some(Boolean) && canon(pt0.folded) === canon(['node:organization: 6 types to itself']) && canon(Object.keys(pt1.captions).filter((r) => pt1.captions[r]).sort()) === canon(personLines.map((r) => r.ref).sort()) && !textProblems(pt0).length && !textProblems(pt1).length, `the phone's picture (${[...textProblems(pt0), ...textProblems(pt1)].slice(0, 4).join('; ')})`)}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(300);
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('node:organization'));
  }

  /**
   * The Checks section (NOTES D50 to D53), compared with what harness/checks.mjs computed (out/checks.json): the
   * SDK's sets, the run, every figure and row the visitor reads, the what-ifs, and the ways in and out.
   */
  async function checksSection() {
    const C = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'checks.json'), 'utf8'));
    const V = C.view;
    say('');
    say('## the Ontology view\'s Checks section (D50 to D53)');
    await page.click('[data-testid="tab-ontology"]');
    // an Explore entry says how many checks it has, before any has run
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('node:organization'));
    const line0 = await page.evaluate(() => { const l = document.querySelector('[data-testid="onto-checks"]'); return { checks: l?.getAttribute('data-checks'), held: l?.getAttribute('data-held'), text: (l?.textContent ?? '').replace(/\s+/g, ' ').trim() }; });
    say(`the Organization entry in Explore says it has ${line0.checks} checks (the harness: ${C.entries['node:organization']}), none run yet: ${check(Number(line0.checks) === C.entries['node:organization'] && line0.held === '', 'the entry\'s count of checks differs')}`);
    say(`  "${clip(line0.text, 120)}"`);
    // the section tabs, from the keyboard
    await page.focus('[data-testid="onto-tab-explore"]');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('[data-testid="ck-sets"]', { timeout: WAIT_MS });
    const tabs = await page.evaluate(() => ({ section: /** @type {any} */ (window).ex02.store().section, focus: document.activeElement?.getAttribute('data-testid'), explore: document.querySelector('[data-testid="onto-section-explore"]')?.hasAttribute('hidden'), selected: document.querySelector('[data-testid="onto-tab-checks"]')?.getAttribute('aria-selected') }));
    say(`the arrow key moves from Explore to Checks, with the focus, and hides Explore: ${check(tabs.section === 'checks' && tabs.focus === 'onto-tab-checks' && tabs.explore === true && tabs.selected === 'true', `the section tabs (${JSON.stringify(tabs)})`)}`);
    const idle = await page.evaluate(() => ({ state: /** @type {any} */ (window).ex02.store().checks.state, pending: document.querySelectorAll('[data-testid="ck-row"][data-outcome="pending"]').length, rows: document.querySelectorAll('[data-testid="ck-row"]').length }));
    say(`opening the section runs nothing: the run is ${idle.state}, ${idle.pending} of ${idle.rows} rows not run yet (the harness: ${V.total.checks} checks): ${check(idle.state === 'idle' && idle.pending === V.total.checks && idle.rows === V.total.checks, 'checks ran before they were asked for, or a row is missing')}`);

    // 1. the specification
    await page.waitForFunction(() => document.querySelector('[data-testid="ck-spec"]')?.getAttribute('data-done') === '1', null, { timeout: WAIT_MS });
    const sets = await page.$$eval('[data-testid="ck-set"]', (els) => els.map((e) => ({ set: e.getAttribute('data-set'), rules: Number(e.getAttribute('data-rules')),
      results: [...e.querySelectorAll('[data-testid="ck-set-result"]')].map((r) => ({ id: r.getAttribute('data-doc'), issues: Number(r.getAttribute('data-issues')), vacuous: r.getAttribute('data-vacuous') === 'true' })) })));
    const setsWant = C.spec.sets.map((/** @type {any} */ x) => ({ set: x.set, rules: x.rules.length, results: x.results.map((/** @type {any} */ r) => ({ id: r.id, issues: r.issues.length, vacuous: r.vacuous })) }));
    say(`1. the specification: ${sets.length} SDK sets, each with its rules and its result on both documents, the harness's: ${check(canon(sets) === canon(setsWant), 'the SDK sets differ from harness/checks.mjs')}`);
    for (const x of sets) say(`   ${x.set.padEnd(17)} ${String(x.rules).padStart(2)} rules  ${x.results.map((r) => `${r.id} ${r.vacuous ? 'nothing to check' : `${r.issues} issues`}`).join(', ')}`);
    const findings = await page.$$eval('[data-testid="ck-spec-findings"] p', (els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()));
    say(`   what the comparison found is the harness's: ${check(canon(findings) === canon(C.spec.findings), 'the findings differ')}`);

    // 2. the run
    const t0 = requested.length;
    await page.click('[data-testid="ck-run-go"]');
    await page.waitForFunction(() => ['done', 'failed', 'stopped'].includes(document.querySelector('[data-testid="ck-section-store"]')?.closest('.onto-checks-panel')?.getAttribute('data-state') ?? ''), null, { timeout: WAIT_MS });
    const run = await page.evaluate(() => ({ state: /** @type {any} */ (window).ex02.store().checks.state, now: document.querySelector('[data-testid="ck-progress"]')?.getAttribute('aria-valuenow'), max: document.querySelector('[data-testid="ck-progress"]')?.getAttribute('aria-valuemax'),
      status: document.querySelector('[data-testid="ck-run-status"]')?.textContent ?? '', rebuilds: /** @type {any} */ (window).ex02.store().engine.rebuilds }));
    say(`2. Run: the checks ran through the engine, ${run.now} of ${run.max} (${run.state}), the store never written to (${run.rebuilds} rebuilds), and no request left the page (${requested.length - t0} made): ${check(run.state === 'done' && Number(run.now) === V.total.checks && run.rebuilds === 0 && requested.slice(t0).every((u) => u.startsWith(origin)), `the run (${JSON.stringify(run)})`)}`);
    say(`   "${one(run.status)}"`);
    const tiles = await page.$$eval('[data-testid="ck-tile"]', (els) => Object.fromEntries(els.map((e) => [e.getAttribute('data-tile'), Number(e.getAttribute('data-n'))])));
    say(`   the tiles: ${tiles.checks} checks, ${tiles.held} hold, ${tiles.broken} broken, ${tiles.refused} could not run, the harness's: ${check(tiles.checks === V.total.checks && tiles.held === V.total.held && tiles.broken === V.total.broken && tiles.refused === V.total.refused, 'a tile differs')}`);
    const words = await page.$$eval('[data-testid="ck-summary-words"] p', (els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()));
    say(`   the summary is the harness's: ${check(canon(words) === canon(V.summary), 'the summary differs')}`);
    for (const w of words) say(`   "${clip(w, 160)}"`);
    const legend = await page.$$eval('[data-testid="ck-legend-item"]', (els) => Object.fromEntries(els.map((e) => [e.getAttribute('data-standing'), Number(e.getAttribute('data-n'))])));
    const bar0 = await page.evaluate(() => { const b = /** @type {HTMLElement} */ (document.querySelector('[data-testid="ck-standing-bar"]')); return { ...b.dataset }; });
    say(`   what a check can show: ${legend.enforced} enforced, ${legend.describes} describe the slice, ${legend.tests} test the data, in the legend and the bar: ${check(legend.enforced === V.total.enforced && legend.describes === V.total.describes && legend.tests === V.total.tests && Number(bar0.enforced) === V.total.enforced && Number(bar0.describes) === V.total.describes && Number(bar0.tests) === V.total.tests && !bar0.unknown, 'the standings differ')}`);
    const kinds = await page.$$eval('[data-testid="ck-kind"]', (els) => els.map((e) => { const b = /** @type {HTMLElement} */ (e.querySelector('[data-testid="ck-kind-bar"]')); return [e.getAttribute('data-kind'), Number(e.getAttribute('data-checks')), Number(e.getAttribute('data-held')), Number(e.getAttribute('data-broken')), Number(b.dataset.enforced ?? 0), Number(b.dataset.describes ?? 0), Number(b.dataset.tests ?? 0)]; }));
    say(`   ${kinds.length} kinds, each with its checks, those that hold and its standings, the harness's: ${check(canon(kinds) === canon(V.byKind.map((/** @type {any} */ k) => [k.kind, k.checks, k.held, k.broken, k.enforced, k.describes, k.tests])), 'a kind differs')}`);
    const stacks = await page.$$eval('[data-testid="ck-standing-bar"], [data-testid="ck-kind-bar"]', (els) => els.map((e) => ({ kind: e.getAttribute('data-testid'), w: parseFloat(/** @type {HTMLElement} */ (e).style.width), segs: [...e.querySelectorAll('.ck-seg')].map((x) => [/ck-s-(\w+)/.exec(x.className)?.[1], parseFloat(/** @type {HTMLElement} */ (x).style.flexGrow)]) })));
    const maxKind = Math.max(...V.byKind.map((/** @type {any} */ k) => k.checks));
    const stackOf = (/** @type {any} */ t, /** @type {number} */ of) => ({ w: Math.max(2, frac(t.checks, of)), segs: [...STANDING_ORDER.map((st) => [st, t[st]]), ['unknown', t.checks - t.enforced - t.tests - t.describes]].filter(([, n]) => n > 0) });
    const stacksWant = [{ kind: 'ck-standing-bar', ...stackOf(V.total, V.total.checks) }, ...V.byKind.map((/** @type {any} */ k) => ({ kind: 'ck-kind-bar', ...stackOf(k, maxKind) }))];
    say(`   each stacked bar (all checks, each kind) is as long as its share of the largest and each segment its count: ${check(stacks.length === stacksWant.length && stacks.every((x, i) => x.kind === stacksWant[i].kind && Math.abs(x.w - stacksWant[i].w) < 0.05 && canon(x.segs) === canon(stacksWant[i].segs)), `a stacked bar (${JSON.stringify(stacks[0])})`)}`);
    const els = await page.$$eval('[data-testid="ck-element"]', (rs) => rs.map((e) => [e.getAttribute('data-ref'), Number(e.getAttribute('data-checks')), Number(e.getAttribute('data-held'))]));
    say(`   ${els.length} elements in the table, each with its checks, the harness's: ${check(canon(els) === canon(V.byHolder.map((/** @type {any} */ x) => [x.ref, x.checks, x.held])), 'an element differs')}`);
    const tables = await page.evaluate(() => ['ck-standing-table', 'ck-kinds-table', 'ck-element-table'].map((t) => !!document.querySelector(`[data-testid="${t}"] table, table[data-testid="${t}"]`)));
    say(`   a table under each chart (standings, kinds) and the elements as a table: ${check(tables.every(Boolean), 'a chart has no table')}`);
    const byId = (/** @type {any[]} */ a) => [...a].sort((x, y) => (x.id < y.id ? -1 : 1));
    const rows = await page.$$eval('[data-testid="ck-row"]', (rs) => rs.map((e) => ({ id: e.getAttribute('data-id'), outcome: e.getAttribute('data-outcome'), standing: e.getAttribute('data-standing'), violations: e.getAttribute('data-violations'),
      extent: (e.querySelector('.ck-extent')?.textContent ?? ''), why: (e.querySelector('.ck-why')?.textContent ?? ''),
      mark: e.querySelector('.ck-mark')?.textContent ?? '', result: e.querySelector('.ck-result-words')?.textContent ?? '', badge: e.querySelector('.ck-badge')?.textContent ?? '' })));
    const rowsWant = V.rows.map((/** @type {any} */ r) => ({ id: r.id, outcome: r.outcome, standing: r.standing ?? '', violations: r.violations === null ? '' : String(r.violations), extent: r.extent ? `the store: ${extentWords(r.extent, /year/i.test(r.element))}` : '', why: r.why, ...rowWords(r) }));
    say(`4. every check: ${rows.length} rows, each with its result, its standing, why, and the store's extent where it has one, the harness's: ${check(canon(byId(rows)) === canon(byId(rowsWant)), `a row differs (${byId(rows).filter((r, i) => canon(r) !== canon(byId(rowsWant)[i])).slice(0, 2).map((r) => r.id).join(', ')})`)}`);
    const groupsNow = await page.$$eval('[data-testid="ck-group"]', (gs) => gs.map((g) => ({ ref: g.getAttribute('data-ref'), count: g.querySelector('summary .count')?.textContent ?? '', out: g.querySelector('[data-testid="ck-group-out"]')?.textContent ?? '' })));
    const groupsWant = V.byHolder.map((/** @type {any} */ x) => { const w = groupWords(x); return { ref: x.ref, count: w.count, out: `${w.mark}${w.words}` }; });
    say(`   each of the ${groupsNow.length} groups says its count of checks and how they went, the harness's: ${check(canon(groupsNow) === canon(groupsWant), `a group's summary differs (${groupsNow.find((g, i) => canon(g) !== canon(groupsWant[i]))?.ref})`)}`);
    const rr = rows.find((r) => r.id === 'property:organization.importance#range');
    say(`   e.g. ${rr?.id}: ${rr?.standing}, ${rr?.extent}`);
    // a query behind a check opens when asked for, and is the statement the module builds
    await page.click('[data-testid="ck-group"][data-ref="node:organization"] > summary');
    await page.click('[data-testid="ck-row"][data-id="property:organization.importance#range"] .ck-detail > summary');
    await page.click('[data-testid="ck-row"][data-id="property:organization.importance#range"] [data-testid="ck-queries"] > summary');
    await page.waitForSelector('[data-testid="ck-row"][data-id="property:organization.importance#range"] [data-testid="ck-queries"] pre.cypher');
    const qs = await page.$$eval('[data-testid="ck-row"][data-id="property:organization.importance#range"] [data-testid="ck-queries"] pre.cypher', (ps) => ps.map((p) => p.textContent ?? ''));
    say(`   its three queries open on request: ${check(qs.length === 3 && qs[0].includes('n.`importance` < $min') && qs[2].includes('min(n.`importance`) = $min AS atMin'), 'a check\'s queries')}`);

    // 3. the what-ifs
    const wi = await page.$$eval('[data-testid="ck-whatif"]', (cs) => cs.map((c) => ({ id: c.getAttribute('data-id'), words: c.querySelector('[data-testid="ck-whatif-words"] b')?.textContent ?? null, extent: c.querySelector('[data-testid="ck-whatif-extent"]')?.textContent ?? null,
      examples: [...c.querySelectorAll('[data-testid="ck-whatif-examples"] li')].map((l) => l.textContent ?? '') })));
    const wiWant = C.whatIf.map((/** @type {any} */ x) => ({ id: x.id, words: x.words, extent: x.extent, examples: x.examples }));
    say(`3. what a broken rule looks like: ${wi.length} rules the document does not make, each with how many break it and the first of them, the harness's: ${check(canon(wi) === canon(wiWant), 'a what-if differs')}`);
    for (const x of wi) say(`   ${x.id}: ${x.words}${x.extent ? `; ${x.extent}` : ''}; first ${clip(x.examples[0] ?? '', 40)}`);

    // the ways in and out: an Explore entry's link lands on its checks; a check's link opens its entry
    await page.evaluate(() => /** @type {any} */ (window).ex02.openEntry('relationship:has-chunk'));
    const line1 = await page.evaluate(() => { const l = document.querySelector('[data-testid="onto-checks"]'); return { checks: l?.getAttribute('data-checks'), held: l?.getAttribute('data-held') }; });
    await page.click('[data-testid="onto-checks-link"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().section === 'checks');
    const landed = await page.evaluate(() => /** @type {any} */ (window).ex02.ontologyStats && /** @type {any} */ (window).ex02.checksStats());
    say(`from Explore, :HAS_CHUNK says ${line1.held} of its ${line1.checks} checks hold, and its link lands on them: ${landed?.shown.length} shown, its group open (${landed?.open.join(', ')}): ${check(Number(line1.checks) === C.entries['relationship:has-chunk'] && line1.held === line1.checks && landed?.shown.length === C.entries['relationship:has-chunk'] && canon(landed?.open) === canon(['relationship:has-chunk']), `the entry's link (${JSON.stringify(landed)})`)}`);
    await page.click('[data-testid="ck-row"][data-id="relationship:has-chunk.from#count"] .ck-row-meta .entry-link');
    const back = await page.evaluate(() => ({ section: /** @type {any} */ (window).ex02.store().section, entry: document.querySelector('[data-testid="onto-entry"]')?.getAttribute('data-ref') }));
    say(`a check's link opens its entry in Explore (${back.entry}): ${check(back.section === 'explore' && back.entry === 'relationship:has-chunk', 'a check\'s link does not open its entry')}`);
    // at a phone's width
    await page.click('[data-testid="onto-tab-checks"]');
    await page.click('[data-testid="ck-filter-clear"]');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const phone = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, wide: [...document.querySelectorAll('#onto-section-checks *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > 391 && !e.closest('.table-wrap') && !e.closest('pre'); }).length }));
    say(`at 390 pixels wide the section has no sideways scroll, and nothing in it runs past the screen but a table in its own frame: ${check(phone.scroll <= 390 && phone.wide === 0, `the section at a phone's width (${JSON.stringify(phone)})`)}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.click('[data-testid="onto-tab-explore"]');
  }

  /**
   * The Document section (NOTES D54 to D56), compared with what harness/docview.mjs computed (out/docview.json): the
   * six forms, the contents list, the copy button, what the SDK offers, the kinds of addition in both documents, an
   * element's two versions, and the five downloads, byte for byte.
   */
  async function documentSection() {
    const D = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'docview.json'), 'utf8'));
    say('');
    say('## the Ontology view\'s Document section (D54 to D56)');
    await page.click('[data-testid="tab-ontology"]');
    await page.click('[data-testid="onto-tab-checks"]');
    await page.focus('[data-testid="onto-tab-checks"]');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('[data-testid="doc-frame"] .dl-l', { timeout: WAIT_MS });
    const tabs = await page.evaluate(() => ({ section: /** @type {any} */ (window).ex02.store().section, focus: document.activeElement?.getAttribute('data-testid'), checks: document.querySelector('[data-testid="onto-section-checks"]')?.hasAttribute('hidden') }));
    say(`the arrow key moves from Checks to Document, with the focus (${tabs.section}), and the arrow back returns: ${check(tabs.section === 'document' && tabs.focus === 'onto-tab-document' && tabs.checks === true, `the section tabs (${JSON.stringify(tabs)})`)}`);
    await page.keyboard.press('ArrowLeft');
    check((await page.evaluate(() => /** @type {any} */ (window).ex02.store().section)) === 'checks', 'ArrowLeft goes back to Checks');
    await page.click('[data-testid="onto-tab-document"]');
    await page.waitForFunction(() => document.querySelector('[data-testid="doc-sdk-offers"]')?.getAttribute('data-ready') === '1');

    // 1. the forms
    const frameNow = () => page.evaluate(() => { const f = /** @type {HTMLElement} */ (document.querySelector('[data-testid="doc-frame"]')); return { format: f.dataset.format, form: f.dataset.form, lines: Number(f.dataset.lines), rendered: f.querySelectorAll('.dl-l').length,
      text: [...f.querySelectorAll('.dl-l')].map((l) => l.textContent ?? '').join('\n'), words: document.querySelector('[data-testid="doc-words"]')?.textContent ?? '', stats: document.querySelector('[data-testid="doc-stats"]')?.getAttribute('data-bytes') }; });
    for (const format of ['yaml', 'json']) {
      for (const form of ['written', 'longhand', 'shorthand']) {
        // a long form is drawn a slice at a time (D54): its first lines at once, the rest between frames; read in the same task as the click
        const first = await page.evaluate((k) => {
          const shown = /** @type {HTMLElement} */ (document.querySelector('[data-testid="doc-frame"]'));
          if (shown.dataset.format === k[0] && shown.dataset.form === k[1]) return 0;
          /** @type {HTMLElement} */ (document.querySelector(`[data-testid="doc-format-${k[0]}"]`)).click();
          /** @type {HTMLElement} */ (document.querySelector(`[data-testid="doc-form-${k[1]}"]`)).click();
          const f = /** @type {HTMLElement} */ (document.querySelector('[data-testid="doc-frame"]'));
          return f.dataset.format === k[0] && f.dataset.form === k[1] ? f.querySelectorAll('.dl-l').length : -1;
        }, [format, form]);
        await page.waitForFunction((k) => { const f = /** @type {HTMLElement | null} */ (document.querySelector('[data-testid="doc-frame"]')); return f?.dataset.format === k[0] && f?.dataset.form === k[1] && f.dataset.rendered === 'all'; }, [format, form]);
        const sliced = first === 0 ? 'shown when the section opened' : first === 240 ? 'its first 240 lines at once, the rest after' : `${first} LINES AT ONCE`;
        if (first !== 240 && first !== 0) check(false, `the ${format}/${form} form was not drawn a slice at a time (${first} lines at first)`);
        const f = await frameNow();
        const want = D.forms[`${format}/${form}`];
        const joined = `${f.text}\n`;
        const crypto = await import('node:crypto');
        const sha = crypto.createHash('sha256').update(joined, 'utf8').digest('hex');
        say(`${format}/${form}: ${f.lines} lines drawn (${f.rendered}; ${sliced}), ${f.stats} bytes, the text drawn is the harness's (sha ${sha.slice(0, 12)}): ${check(f.lines === want.lines && f.rendered === want.lines && Number(f.stats) === want.bytes && sha === want.sha, `the ${format}/${form} form differs from harness/docview.mjs`)}`);
      }
    }
    // 2. the contents list and the keyboard
    await page.click('[data-testid="doc-format-yaml"]');
    await page.click('[data-testid="doc-form-written"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.documentStats().form === 'written' && /** @type {any} */ (window).ex02.documentStats().format === 'yaml');
    const toc = await page.$$eval('[data-testid="doc-toc-item"]', (els) => els.map((e) => [e.getAttribute('data-part'), Number(e.getAttribute('data-line')), Number(e.getAttribute('data-lines'))]));
    const wantToc = D.forms['yaml/written'].outline.map((/** @type {any} */ p) => [p.id, p.line + 1, p.lines]);
    say(`the contents list has ${toc.length} parts, each with its line and length, the harness's: ${check(canon(toc) === canon(wantToc), 'the contents list differs')}`);
    for (const id of ['node:organization', 'relationship:has-ceo', 'custom:cookbook']) {
      await page.focus(`[data-testid="doc-toc-item"][data-part="${id}"]`);
      await page.keyboard.press('Enter');
      const j = await page.evaluate((pid) => { const f = /** @type {HTMLElement} */ (document.querySelector('[data-testid="doc-frame"]')); const hit = f.querySelector('.dl-l.hit'); const fr = f.getBoundingClientRect(); const hr = hit?.getBoundingClientRect();
        return { line: hit?.getAttribute('data-n'), text: (hit?.textContent ?? '').trim(), visible: !!hr && hr.top >= fr.top - 1 && hr.top < fr.bottom, reading: document.querySelector('[data-testid="doc-reading"]')?.getAttribute('data-part'), pid, current: document.querySelector('.dl-part-link[aria-current="true"]')?.getAttribute('data-part') }; }, id);
      const p = D.forms['yaml/written'].outline.find((/** @type {any} */ x) => x.id === id);
      say(`  ${id}: Enter on its entry brings line ${j.line} into view, "${clip(j.text, 40)}", and the list marks it: ${check(Number(j.line) === p.line + 1 && j.visible && j.reading === id && j.current === id, `jump to ${id} (${JSON.stringify(j)})`)}`);
    }
    // the frame is reachable and scrolls from the keyboard
    await page.focus('[data-testid="doc-frame"]');
    const before = await page.evaluate(() => /** @type {any} */ (window).ex02.documentStats().top);
    await page.keyboard.press('PageDown');
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => /** @type {any} */ (window).ex02.documentStats().top);
    say(`the frame takes the keyboard (PageDown moves it ${after > before ? 'down' : 'not at all'}): ${check(after > before, 'the frame does not scroll from the keyboard')}`);
    // copy
    await page.click('[data-testid="doc-copy"]');
    await page.waitForFunction(() => (document.querySelector('[data-testid="doc-copy-status"]')?.textContent ?? '') !== '');
    const copied = await page.evaluate(async () => ({ clip: await navigator.clipboard.readText().catch(() => null), status: document.querySelector('[data-testid="doc-copy-status"]')?.textContent ?? '' }));
    say(`Copy puts the shown text on the clipboard (${copied.status}): ${check(copied.clip === fs.readFileSync(path.join(EX, 'data', 'companies.ontology.yaml'), 'utf8'), 'the clipboard is not the file')}`);
    // what the SDK offers
    const rw = await page.$eval('[data-testid="doc-sdk-rewrite"]', (e) => ({ ...(/** @type {HTMLElement} */ (e)).dataset }));
    const fo = await page.$eval('[data-testid="doc-sdk-folds"]', (e) => ({ ...(/** @type {HTMLElement} */ (e)).dataset }));
    say(`what the SDK offers says it left out ${rw.dropped} values, put in ${rw.added} and changed ${rw.changed}, and that shorthand folds ${fo.labels} labels and ${fo.flags} flags against ${fo.kept} named constraints, the harness's: ${check(Number(rw.dropped) === D.rewrite.droppedTotal && Number(rw.added) === 0 && Number(rw.changed) === 0 && Number(fo.labels) === D.folds.labels && Number(fo.flags) === D.folds.flags && Number(fo.kept) === D.folds.constraintsKept, 'what the SDK offers differs')}`);

    // 3. what people added
    const kinds = await page.$$eval('[data-testid="cur-kind"]', (els) => els.map((e) => ({ kind: e.getAttribute('data-kind'), schema: Number(e.getAttribute('data-schema')), curated: Number(e.getAttribute('data-curated')), elements: Number(e.getAttribute('data-elements')),
      sits: (e.querySelector('[data-testid="cur-sits"]')?.textContent ?? '').replace(/\s+/g, ' ').trim(), layer: e.querySelector('[data-testid="cur-layer"]')?.getAttribute('data-layer') ?? '',
      holders: [...e.querySelectorAll('[data-testid="cur-holders"] .chip')].map((c) => [c.getAttribute('data-ref') ?? 'document', Number(c.querySelector('.chip-n')?.textContent?.replace(/,/g, ''))]) })));
    const wantKinds = D.curation.map((/** @type {any} */ k) => ({ kind: k.id, schema: k.schema, curated: k.curated, elements: k.elements, sits: `Where: ${k.where}${k.detail.length ? ` (${k.detail.join('; ')})` : ''}`, layer: k.layer ?? '', holders: k.holders }));
    say(`${kinds.length} kinds of addition, each counted in both documents, where it sits, and under which node and relationship types, the harness's: ${check(canon(kinds) === canon(wantKinds), 'the kinds differ from harness/docview.mjs')}`);
    for (const k of kinds) say(`   ${String(k.kind).padEnd(13)} schema only ${k.schema}, curated ${k.curated}: ${clip(k.sits, 110)}`);
    const link = await page.evaluate(async () => { document.querySelector('[data-testid="doc-inside-prompts"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); await new Promise((r) => setTimeout(r, 300)); const d = document.querySelector('[data-testid="prompt-dialog"]'); const ok = !!d && d.hasAttribute('open'); d?.querySelector('button.close')?.dispatchEvent(new MouseEvent('click', { bubbles: true })); return ok; });
    say(`"Inside the two prompts" opens the prompt dialog from here: ${check(link, 'the link to the two prompts does not open it')}`);
    for (const ref of ['relationship:has-ceo', 'node:investor', 'node:organization']) {
      await page.selectOption('[data-testid="cur-pick"]', ref);
      const c = await page.evaluate(() => ({ ref: document.querySelector('[data-testid="cur-compare"]')?.getAttribute('data-ref'), shared: (document.querySelector('[data-testid="cur-shared"]')?.textContent ?? '').replace(/\s+/g, ' ').trim(),
        facets: [...document.querySelectorAll('[data-testid="cur-facet"]')].map((r) => [r.getAttribute('data-facet'), r.getAttribute('data-schema'), r.getAttribute('data-curated')]),
        props: [...document.querySelectorAll('[data-testid="cur-prop"]')].map((r) => [r.getAttribute('data-name'), Number(r.getAttribute('data-adds')), r.getAttribute('data-same')]) }));
      const w = D.compare[ref];
      const wantFacets = w.rows.map((/** @type {any} */ r) => [r.facet, r.schema === null ? '' : '1', (r.refs ? r.refs.length : r.curated === null ? 0 : 1) > 0 ? '1' : '']);
      const wantProps = w.properties.map((/** @type {any} */ p) => [p.name, p.adds.length, String(p.same)]);
      say(`  ${w.title}: both say ${clip(c.shared.replace(/^.*?both documents say /, ''), 70)}; ${c.facets.length} facets and ${c.props.length} properties, each with what each document holds, the harness's: ${check(c.ref === ref && canon(c.facets) === canon(wantFacets) && canon(c.props) === canon(wantProps) && c.shared.includes(w.shared.join(' · ')), `the comparison of ${ref} differs`)}`);
    }
    // every element's comparison, those without properties included: nothing but its words (a null handed to replaceChildren prints "null")
    const strays = await page.evaluate(async () => {
      const pick = /** @type {HTMLSelectElement} */ (document.querySelector('[data-testid="cur-pick"]'));
      const out = [];
      for (const o of [...pick.options]) {
        pick.value = o.value;
        pick.dispatchEvent(new Event('change', { bubbles: true }));
        const c = /** @type {HTMLElement} */ (document.querySelector('[data-testid="cur-compare"]'));
        if (c.getAttribute('data-ref') !== o.value) out.push(`${o.value}: not drawn`);
        else if ([...c.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() === 'null')) out.push(o.value);
      }
      return { n: pick.options.length, out };
    });
    const pickDoc = /** @type {any} */ (yaml.load(fs.readFileSync(path.join(EX, 'data', 'companies.ontology.yaml'), 'utf8')));
    const elementCount = Object.keys(pickDoc.nodes).length + Object.keys(pickDoc.relationships).length;
    say(`  every one of the ${strays.n} node and relationship types' comparisons draws, with no stray "null" (one without properties included): ${check(strays.n === elementCount && !strays.out.length, `a comparison prints a stray null (${strays.out.slice(0, 3).join(', ')})`)}`);
    // 4. the downloads, byte for byte
    const crypto = await import('node:crypto');
    const items = await page.$$eval('[data-testid="dl-item"]', (els) => els.map((e) => ({ id: e.getAttribute('data-id'), file: e.getAttribute('data-file'), bytes: Number(e.getAttribute('data-bytes')) })));
    say(`${items.length} files offered: ${items.map((i) => i.file).join(', ')}: ${check(canon(items.map((i) => [i.id, i.file, i.bytes])) === canon(D.downloads.map((/** @type {any} */ d) => [d.id, d.file, d.bytes])), 'the list of downloads differs')}`);
    for (const d of D.downloads) {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click(`[data-testid="dl-get"][data-file="${d.file}"]`)]);
      const p = await dl.path();
      const bytes = fs.readFileSync(/** @type {string} */ (p));
      const sha = crypto.createHash('sha256').update(bytes).digest('hex');
      say(`  ${d.file}: saved as ${dl.suggestedFilename()}, ${bytes.length} bytes, sha-256 ${sha.slice(0, 12)}, the harness's: ${check(dl.suggestedFilename() === d.file && bytes.length === d.bytes && sha === d.sha, `the download ${d.file} differs from what harness/docview.mjs generates`)}`);
    }
    const fileOf = (/** @type {string} */ f) => fs.readFileSync(path.join(EX, 'data', f), 'utf8');
    const dls = await Promise.all(['yaml', 'schema'].map(async (id) => { const d = D.downloads.find((/** @type {any} */ x) => x.id === id); return [id, d.sha]; }));
    say(`the YAML and the schema-only document are the committed files, byte for byte: ${check(dls.every(([id, sha]) => sha === crypto.createHash('sha256').update(fileOf(id === 'yaml' ? 'companies.ontology.yaml' : 'companies.schema.json'), 'utf8').digest('hex')), 'a download is not its committed file')}`);

    // 5. the database file the site's build made (NOTES D58): the page against dist/database.json, web/database.js and
    // out/docview.json (whose commands harness/download.py runs with the CLI)
    say('the data as a Relate database (D58), against dist/database.json:');
    const manifest = readManifest(JSON.parse(fs.readFileSync(path.join(EX, 'dist', 'database.json'), 'utf8')));
    const words = databaseWords(manifest);
    await page.waitForFunction(() => document.querySelector('[data-testid="dl-database"]')?.getAttribute('data-state') !== 'loading');
    const db = await page.evaluate(() => {
      const el = /** @type {HTMLElement} */ (document.querySelector('[data-testid="dl-database"]'));
      const t = (/** @type {string} */ sel) => (el.querySelector(sel)?.textContent ?? '').replace(/\s+/g, ' ').trim();
      const a = /** @type {HTMLAnchorElement | null} */ (el.querySelector('[data-testid="db-get"]'));
      return { state: el.dataset.state, title: t('h4'), use: t('.dl-use'), size: t('[data-testid="db-size"]'), data: t('[data-testid="db-data"]'), digest: t('[data-testid="db-digest"]'),
        note: t('.db-digest-note'), made: t('[data-testid="db-made"]'), button: a?.textContent ?? '', href: a?.getAttribute('href') ?? '', url: a?.href ?? '', download: a?.getAttribute('download') ?? '',
        source: /** @type {HTMLAnchorElement | null} */ (el.querySelector('[data-testid="db-source"]'))?.href ?? '',
        commands: [...el.querySelectorAll('[data-testid="db-cmd"]')].map((c) => ({ id: c.getAttribute('data-id'), text: c.querySelector('code')?.textContent ?? '', does: (c.querySelector('.db-does')?.textContent ?? '').trim() })) };
    });
    const sameWords = db.state === 'shipped' && db.title === words.title && db.use === words.use && db.size === `${words.file} · ${words.size}` && db.data === `${words.data} How the slice was cut and cleaned (SOURCE.md).`
      && db.digest === `sha256 ${words.digest}` && db.note === words.digestNote && db.made === words.made && db.button === words.button && db.href === manifest.file && db.download === manifest.name;
    say(`  offered as the manifest says: ${manifest.name}, its size, the snapshot of ${manifest.snapshot}, Relate ${manifest.relate}, sha256 ${manifest.contentDigest.slice(0, 16)}…, every word web/database.js gives: ${check(sameWords, `the database item differs from the manifest (${JSON.stringify(db).slice(0, 300)})`)}`);
    const wantCmds = D.database.commands.map((/** @type {any} */ c) => ({ id: c.id, text: c.text, does: c.does }));
    say(`  its ${db.commands.length} commands are the ones harness/docview.mjs printed and harness/download.py runs with the CLI (${db.commands.map((c) => c.id).join(', ')}): ${check(canon(db.commands) === canon(wantCmds), 'the commands on the page differ from docview.json')}`);
    const served = await ctx.request.fetch(db.url, { method: 'HEAD' });
    say(`  served at its link as Pages serves a file of a type it does not know: ${served.status()}, ${served.headers()['content-type']}, the manifest's size: ${check(served.status() === 200 && served.headers()['content-type'] === 'application/octet-stream' && Number(served.headers()['content-length']) === manifest.bytes, 'the database file is not served as Pages would')}`);
    const notes = await ctx.request.get(db.source);
    say(`  its SOURCE.md link is data/SOURCE.md: ${check(notes.status() === 200 && (await notes.text()) === fs.readFileSync(path.join(EX, 'data', 'SOURCE.md'), 'utf8'), 'the SOURCE.md beside the database is not data/SOURCE.md')}`);
    {
      const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-testid="db-get"]')]);
      const p = /** @type {string} */ (await dl.path());
      const hash = (/** @type {string} */ f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
      const shipped = path.join(EX, 'dist', ...manifest.file.split('/'));
      say(`  the link saves ${dl.suggestedFilename()}, byte for byte the file dist holds: ${check(dl.suggestedFilename() === manifest.name && fs.statSync(p).size === manifest.bytes && hash(p) === hash(shipped), 'the downloaded database is not the shipped file')}`);
      await dl.delete();
    }
    await page.click('[data-testid="db-copy"][data-id="query"]');
    const copiedCmd = await page.evaluate(async () => ({ clip: await navigator.clipboard.readText().catch(() => null), status: document.querySelector('[data-testid="db-copied"]')?.textContent ?? '' }));
    const query = D.database.commands.find((/** @type {any} */ c) => c.id === 'query').text;
    say(`  Copy puts the query's command on the clipboard as shown (${clip(copiedCmd.status, 40)}): ${check(copiedCmd.clip === query, 'the copied command is not the one shown')}`);
    // what a build without the file, or with a manifest the page cannot trust, shows: the manifest answered by a route
    for (const [what, reply, want] of /** @type {Array<[string, {status: number, body: string}, RegExp]>} */ ([
      ['no manifest (404)', { status: 404, body: 'not found' }, /^This copy of the page was built without it/],
      ['a manifest of another format', { status: 200, body: '{"format": 2}' }, /^The page could not read what this copy was built with \(its manifest: format 2/],
    ])) {
      const other = await browser.newContext();
      await other.route('**/database.json', (r) => r.fulfill({ status: reply.status, contentType: 'application/json', body: reply.body }));
      const p2 = await other.newPage();
      await p2.goto(`${base}?test=1&view=ontology&section=document`);
      await p2.waitForFunction(() => ['absent', 'error'].includes(document.querySelector('[data-testid="dl-database"]')?.getAttribute('data-state') ?? ''), null, { timeout: WAIT_MS });
      const got = await p2.evaluate(() => ({ state: document.querySelector('[data-testid="dl-database"]')?.getAttribute('data-state'), text: (document.querySelector('[data-testid="db-absent"]')?.textContent ?? '').trim(),
        link: !!document.querySelector('[data-testid="db-get"]'), others: document.querySelectorAll('[data-testid="dl-item"]').length }));
      say(`  with ${what}, it offers no file and says why ("${clip(got.text, 70)}"), and the five other files stay: ${check(want.test(got.text) && !got.link && got.others === D.downloads.length, `the database item with ${what} (${JSON.stringify(got)})`)}`);
      await other.close();
    }

    // at a phone's width
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const phone = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth,
      wide: [...document.querySelectorAll('#onto-section-document *')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.right > 391 && !e.closest('.table-wrap') && !e.closest('.dl-frame'); }).length,
      frameInside: (() => { const r = document.querySelector('[data-testid="doc-frame"]')?.getBoundingClientRect(); return !!r && r.right <= 391 && r.left >= 0; })() }));
    say(`at 390 pixels wide there is no sideways scroll, the frame stays on the screen and nothing else runs past it: ${check(phone.scroll <= 390 && phone.wide === 0 && phone.frameInside, `the section at a phone's width (${JSON.stringify(phone)})`)}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.click('[data-testid="onto-tab-explore"]');
  }

  /**
   * The Evidence view (NOTES D47 to D49), compared with what harness/evidence.mjs computed from the committed
   * evidence file (out/evidence-view.json): every number and verdict the visitor reads, the grid's marks and
   * orders, a mark's answer, the keyboard, the limits beside their sections, the two links to and from the
   * Ask view, and the view at a phone's width.
   * @param {any[]} questions @param {any} session
   */
  async function evidenceSection(questions, session) {
    const { view: V, orders } = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'evidence-view.json'), 'utf8'));
    const evidence = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'eval', 'evidence.json'), 'utf8'));
    say('');
    say('## the Evidence view (D47 to D49)');
    const before = requested.filter((u) => /\/eval\/evidence\.json$/.test(u)).length;
    await page.click('[data-testid="tab-evidence"]');
    await page.waitForFunction(() => document.querySelector('#view-evidence')?.getAttribute('data-loaded') === '1', null, { timeout: WAIT_MS });
    const fetched = requested.filter((u) => /\/eval\/evidence\.json$/.test(u)).length;
    say(`the evidence file is fetched when the view is first shown, not before (${before} requests before, ${fetched} after): ${check(before === 0 && fetched === 1, 'the evidence file is fetched once, when the view is shown')}`);
    const text = (/** @type {string} */ sel) => page.$$eval(sel, (els) => els.map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()));

    // 1. accuracy
    const acc = await page.$$eval('[data-testid="ev-acc-bar"]', (els) => els.map((e) => [e.getAttribute('data-model'), e.getAttribute('data-variant'), e.getAttribute('data-correct'), e.getAttribute('data-n'), (e.querySelector('.ev-bar-value')?.textContent ?? '').trim()]));
    const accWant = V.accuracy.groups.flatMap((/** @type {any} */ g) => g.rows.flatMap((/** @type {any} */ r) => r.bars.map((/** @type {any} */ b) => [r.model, b.variant, b.measured ? String(b.correct) : '', b.measured ? String(b.n) : '', b.text])));
    say(`1. accuracy: ${acc.length} bars (${accWant.filter((/** @type {any} */ b) => b[2]).length} measured, the rest "not asked"), each model's right answers and words the harness's: ${check(canon(acc) === canon(accWant), 'an accuracy bar differs from the harness')}`);
    const accSay = await text('[data-testid="ev-acc-summary"] p');
    say(`   its summary is the harness's: ${check(canon(accSay) === canon(V.accuracy.summary), 'the accuracy summary differs')}`);
    for (const s of accSay) say(`   "${clip(s, 150)}"`);
    const pairsNow = await page.$$eval('[data-testid="ev-pair"]', (els) => els.map((e) => [e.getAttribute('data-model'), e.getAttribute('data-gained'), e.getAttribute('data-lost'), (e.textContent ?? '').trim()]));
    say(`   the paired counts (wrong to right, right to wrong, McNemar p) of ${pairsNow.length} comparisons, the harness's: ${check(canon(pairsNow) === canon(V.accuracy.pairs.map((/** @type {any} */ x) => [x.model, String(x.gained), String(x.lost), x.text])), 'a paired count differs')}`);
    const accLen = await page.$$eval('[data-testid="ev-acc-bar"]', (els) => els.map((e) => { const f = /** @type {HTMLElement | null} */ (e.querySelector('.ev-fill')); return f ? parseFloat(f.style.width) : null; }));
    say(`   each accuracy bar is drawn as long as its share of the 43 (a not-asked bar is empty): ${check(lengthsEqual(accLen, V.accuracy.groups.flatMap((/** @type {any} */ g) => g.rows.flatMap((/** @type {any} */ r) => r.bars.map((/** @type {any} */ b) => (b.measured ? frac(b.correct, b.n) : null))))), `an accuracy bar's length (${accLen.join(' ')})`)}`);

    // 2. controls against traps, and by tag, for every choice of whose answers
    const split = await page.$$eval('[data-testid="ev-split-row"]', (els) => els.map((e) => [e.getAttribute('data-model'), e.getAttribute('data-variant'),
      ...[...e.querySelectorAll('[data-testid="ev-split-meter"]')].map((m) => `${m.getAttribute('data-part')} ${m.getAttribute('data-c')}/${m.getAttribute('data-n')} ${(m.querySelector('.ev-bar-value')?.textContent ?? '').trim()}`)]));
    const splitWant = V.split.rows.map((/** @type {any} */ r) => [r.model, r.variant, `controls ${r.controls.c}/${r.controls.n} ${r.controls.text} · ${share(r.controls.c, r.controls.n)}`, `traps ${r.traps.c}/${r.traps.n} ${r.traps.text} · ${share(r.traps.c, r.traps.n)}`]);
    say(`2. controls against traps: ${split.length} rows, each meter the harness's: ${check(canon(split) === canon(splitWant), 'a controls or traps meter differs')}; the summary: ${check((await text('[data-testid="ev-split-summary"]'))[0] === V.split.summary, 'the split summary differs')}`);
    const splitLen = await page.$$eval('[data-testid="ev-split-meter"] .ev-fill', (els) => els.map((e) => parseFloat(/** @type {HTMLElement} */ (e).style.width)));
    say(`   each controls and traps meter is drawn as long as its share: ${check(lengthsEqual(splitLen, V.split.rows.flatMap((/** @type {any} */ r) => [frac(r.controls.c, r.controls.n), frac(r.traps.c, r.traps.n)])), `a meter's length (${splitLen.slice(0, 4).join(' ')} ...)`)}`);
    /** @type {string[]} */ const tagLines = [];
    let tagsOk = true;
    for (const o of V.tags.options) {
      await page.selectOption('[data-testid="ev-tags-select"]', o.id);
      const rows = await page.$$eval('[data-testid="ev-tag-row"]', (els) => els.map((e) => [e.getAttribute('data-tag'), ...[...e.querySelectorAll('[data-testid="ev-tag-bar"]')].map((b) => `${b.getAttribute('data-variant')} ${b.getAttribute('data-correct')}/${b.getAttribute('data-n')} ${(b.querySelector('.ev-bar-value')?.textContent ?? '').trim()}`)]));
      const want = o.rows.map((/** @type {any} */ r) => [r.tag, ...r.bars.map((/** @type {any} */ b) => `${b.variant} ${b.c}/${b.n} ${b.text}`)]);
      const note = (await text('[data-testid="ev-tags-note"]'))[0] ?? '';
      const tagLen = await page.$$eval('[data-testid="ev-tag-bar"] .ev-fill', (els) => els.map((e) => parseFloat(/** @type {HTMLElement} */ (e).style.width)));
      const tagLenWant = o.rows.flatMap((/** @type {any} */ r) => r.bars.filter((/** @type {any} */ b) => b.n !== null).map((/** @type {any} */ b) => frac(b.c, b.n)));
      const ok = canon(rows) === canon(want) && note === o.note && lengthsEqual(tagLen, tagLenWant);
      tagsOk &&= ok;
      tagLines.push(`${o.label}: ${rows.length} tags ${ok ? 'equal' : 'DIFFER'}`);
    }
    await page.selectOption('[data-testid="ev-tags-select"]', V.tags.options[0].id);
    say(`   by tag, for each of the ${V.tags.options.length} choices of whose answers, every tag's bars in the harness's order (traps by the hosted models' lift, then the controls): ${check(tagsOk, 'a tag row differs for some choice')}`);
    say(`   ${tagLines.join('; ')}`);

    // 3. the grid
    const gridDom = await page.$$eval('[data-testid="ev-row"]', (rows) => rows.map((r) => [r.getAttribute('data-q'), (r.querySelector('[data-testid="ev-q"]')?.textContent ?? '').trim(),
      ...[...r.querySelectorAll('[data-testid="ev-mark"]')].map((m) => `${m.getAttribute('data-cell')} ${m.getAttribute('data-mark')} ${m.textContent} ${m.getAttribute('aria-label')}`)]));
    const gridWant = V.grid.rows.map((/** @type {any} */ r) => [r.id, r.question, ...r.marks.map((/** @type {any} */ m) => `${m.cell} ${m.mark} ${m.symbol} ${m.label}`)]);
    const counts = Object.fromEntries(V.grid.legend.map((/** @type {any} */ m) => [m.mark, m.n]));
    say(`3. the grid: ${gridDom.length} questions by ${V.grid.columns.length} cells, every mark's verdict, symbol and spoken label the harness's (${V.grid.legend.map((/** @type {any} */ m) => `${m.symbol} ${m.words} ${m.n}`).join(', ')}): ${check(canon(gridDom) === canon(gridWant), 'a mark of the grid differs')}`);
    // every mark is also its reply's in the committed file, read here directly
    const fileMarks = gridWant.every((/** @type {any} */ r) => r.slice(2).every((/** @type {string} */ m) => { const [cell, mark] = m.split(' '); return evidence.answers[cell][evidence.questions.indexOf(r[0])].mark === mark; }));
    say(`   and every mark is its reply's in data/eval/evidence.json: ${check(fileMarks, 'a mark differs from the evidence file')}; ${Object.values(counts).reduce((a, b) => a + /** @type {number} */ (b), 0)} marks in all`);
    const groupsDom = await page.$$eval('[data-testid="ev-group"]', (gs) => gs.map((g) => [g.getAttribute('data-group'), ...[...g.querySelectorAll('[data-testid="ev-group-item"]')].map((i) => i.getAttribute('data-q'))]));
    const groupsWant = V.grid.groups.map((/** @type {any} */ g) => [g.id, ...g.items.map((/** @type {any} */ i) => i.id)]);
    say(`   the four groups over the grid are the harness's: ${check(canon(groupsDom) === canon(groupsWant), 'a group over the grid differs')} (${V.grid.groups.map((/** @type {any} */ g) => `${g.title.toLowerCase()}: ${g.items.length}`).join('; ')})`);
    let ordersOk = true;
    for (const o of V.grid.orders) {
      await page.selectOption('[data-testid="ev-grid-order"]', o.id);
      const got = await page.$$eval('[data-testid="ev-row"]', (rows) => rows.map((r) => r.getAttribute('data-q')));
      ordersOk &&= canon(got) === canon(orders[o.id]);
    }
    await page.selectOption('[data-testid="ev-grid-order"]', 'listed');
    say(`   each of its ${V.grid.orders.length} orders puts the rows where the harness does: ${check(ordersOk, 'an order of the grid differs')}`);
    // a group's question brings its row into view, marked, with the keyboard on it
    const jump = V.grid.groups[0].items[0];
    await page.click(`[data-testid="ev-group-item"][data-q="${jump.id}"]`);
    const jumped = await page.evaluate(() => /** @type {any} */ (window).ex02.evidenceStats());
    say(`   a group's question brings its row into view, marked, with the keyboard on it: ${check(jumped.hit === jump.id && jumped.focus === jump.id, 'a group item does not land on its row')}`);
    // the keyboard: one tab stop; the arrows move between the buttons
    const keys = [];
    await page.focus(`[data-testid="ev-q"][data-q="${V.grid.rows[0].id}"]`);
    for (const k of ['ArrowRight', 'ArrowRight', 'ArrowDown', 'End', 'Home', 'ArrowUp']) {
      await page.keyboard.press(k);
      keys.push(await page.evaluate(() => { const a = /** @type {HTMLElement} */ (document.activeElement); return `${a.dataset.q}:${a.dataset.cell ?? 'question'}`; }));
    }
    const c0 = V.grid.columns;
    const r0 = V.grid.rows[0].id;
    const r1 = V.grid.rows[1].id;
    const keysWant = [`${r0}:${c0[0].cell}`, `${r0}:${c0[1].cell}`, `${r1}:${c0[1].cell}`, `${r1}:${c0[c0.length - 1].cell}`, `${r1}:question`, `${r0}:question`];
    const stops = await page.$$eval('[data-testid="ev-grid"] [tabindex="0"]', (els) => els.length);
    say(`   the keyboard: one tab stop in the grid (${stops}), and right, right, down, End, Home and up move it as the grid pattern does: ${check(stops === 1 && canon(keys) === canon(keysWant), `the grid's keyboard: ${keys.join(' ')}`)}`);

    // a mark's answer: one of each kind, then another cell of the same question from inside the dialog
    /** @type {string[]} */ const opened = [];
    let answersOk = true;
    for (const kind of ['right', 'wrong', 'failed', 'none']) {
      const r = V.grid.rows.find((/** @type {any} */ x) => x.marks.some((/** @type {any} */ m) => m.mark === kind));
      const m = r.marks.find((/** @type {any} */ x) => x.mark === kind);
      await page.click(`[data-testid="ev-mark"][data-q="${r.id}"][data-cell="${m.cell}"]`);
      await page.waitForSelector('[data-testid="ev-mark-dialog"]');
      const got = await page.evaluate(() => {
        const d = document.querySelector('[data-testid="ev-mark-dialog"]');
        return { cell: d?.querySelector('.ev-answer')?.getAttribute('data-cell'), mark: d?.querySelector('[data-testid="ev-answer-verdict"]')?.getAttribute('data-mark'), question: (d?.querySelector('[data-testid="ev-answer-question"]')?.textContent ?? '').trim(),
          reason: (d?.querySelector('[data-testid="ev-answer-reason"]')?.textContent ?? '').trim(), query: (d?.querySelector('[data-testid="ev-answer-query"] pre')?.textContent ?? d?.querySelector('[data-testid="ev-answer-query"]')?.textContent ?? '').trim(),
          findings: d?.querySelectorAll('[data-testid="ev-answer-findings"] li').length ?? 0, others: d?.querySelectorAll('[data-testid="ev-other"]').length ?? 0, read: !!d?.querySelector('[data-testid="ev-answer-read"]'),
          stray: [...(d?.querySelectorAll('.ev-answer') ?? [])].some((x) => [...x.childNodes].some((n) => n.nodeType === 3 && /null/.test(n.textContent ?? ''))) };
      });
      const a = evidence.answers[m.cell][evidence.questions.indexOf(r.id)];
      const q = questions.find((/** @type {any} */ x) => x.id === r.id);
      const ok = got.cell === m.cell && got.mark === kind && got.question === q.question && got.reason === a.reason && (a.cypher ? got.query === a.cypher.trim() : /no query/.test(got.query))
        && got.findings === a.findings.length && got.others === V.grid.columns.length && !got.stray;
      answersOk &&= ok;
      opened.push(`${kind} (${m.label}): ${a.findings.length} findings${got.read ? ', a note read from the replies' : ''} ${ok ? 'as the file has it' : 'DIFFERS'}`);
      if (kind === 'wrong') {
        const other = V.grid.columns.find((/** @type {any} */ c) => c.cell !== m.cell).cell;
        await page.click(`[data-testid="ev-other"][data-cell="${other}"]`);
        const now = await page.evaluate(() => ({ cell: document.querySelector('[data-testid="ev-mark-dialog"] .ev-answer')?.getAttribute('data-cell'), pressed: document.querySelector('[data-testid="ev-other"][aria-pressed="true"]')?.getAttribute('data-cell') }));
        const okOther = now.cell === other && now.pressed === other;
        answersOk &&= okOther;
        opened.push(`from inside it, the same question's ${other.replace('|', ', ')} ${okOther ? 'opens in its place' : 'DOES NOT OPEN'}`);
      }
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="ev-mark-dialog"]', { state: 'detached' });
    }
    say(`   a mark opens what that model wrote and why it was scored so (its verdict, reason, query, findings and the question's ${V.grid.columns.length} cells), no stray null: ${check(answersOk, 'a mark\'s answer differs from the file')}`);
    for (const l of opened) say(`     ${l}`);

    // the notes read from the replies, by hand (web/evidence.js EXPLAINED): each in its question's dialog, word for word
    /** @type {string[]} */ const notes = [];
    for (const id of Object.keys(EXPLAINED)) {
      const r = V.grid.rows.find((/** @type {any} */ x) => x.id === id);
      const m = r.marks.find((/** @type {any} */ x) => x.mark !== 'right') ?? r.marks[0];
      await page.click(`[data-testid="ev-mark"][data-q="${id}"][data-cell="${m.cell}"]`);
      await page.waitForSelector('[data-testid="ev-mark-dialog"]');
      const note = (await page.$eval('[data-testid="ev-mark-dialog"]', (d) => d.querySelector('[data-testid="ev-answer-read"]')?.textContent ?? '')).replace(/\s+/g, ' ').trim();
      notes.push(`${id}: ${note === `Read against the replies: ${EXPLAINED[id]}`.replace(/\s+/g, ' ').trim() ? 'as written' : `DIFFERS: ${note}`}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="ev-mark-dialog"]', { state: 'detached' });
    }
    say(`   the ${notes.length} notes read from the replies, each in its question's dialog, in web/evidence.js's words: ${check(notes.every((n) => n.endsWith('as written')), 'a note read from the replies differs')}`);
    for (const n of notes) say(`     ${n}`);

    // 4. the ablations
    const abl = await page.$$eval('[data-testid="ev-abl-bar"]', (els) => els.map((e) => [e.closest('[data-testid="ev-abl-row"]')?.getAttribute('data-layer'), e.getAttribute('data-model'), e.getAttribute('data-without'), e.getAttribute('data-delta'), (e.querySelector('.ev-bar-value')?.textContent ?? '').trim()]));
    const ablWant = V.ablations.rows.flatMap((/** @type {any} */ r) => r.bars.map((/** @type {any} */ b) => [r.layer, b.model, String(b.without), String(b.delta), b.text]));
    const ablSay = await text('[data-testid="ev-abl-summary"] p');
    say(`4. the ablations: ${abl.length} bars, each the harness's count without the layer and its change against the whole prompt: ${check(canon(abl) === canon(ablWant), 'an ablation bar differs')}; the summary: ${check(canon(ablSay) === canon(V.ablations.summary), 'the ablation summary differs')}`);
    const span = Math.max(3, ...V.ablations.rows.flatMap((/** @type {any} */ r) => r.bars.map((/** @type {any} */ b) => Math.abs(b.delta))));
    const ablLen = await page.$$eval('[data-testid="ev-abl-bar"] .ev-dfill', (els) => els.map((e) => { const st = /** @type {HTMLElement} */ (e).style; return [parseFloat(st.width), st.right ? 'fewer' : 'more']; }));
    const ablLenWant = V.ablations.rows.flatMap((/** @type {any} */ r) => r.bars.map((/** @type {any} */ b) => [(50 * Math.abs(b.delta)) / span, b.delta < 0 ? 'fewer' : 'more']));
    say(`   each ablation bar is drawn from the middle, as long as its change against the largest (${span}), to the left for fewer right: ${check(ablLen.length === ablLenWant.length && ablLen.length > 0 && ablLen.every((x, i) => Math.abs(/** @type {number} */ (x[0]) - ablLenWant[i][0]) < 0.05 && x[1] === ablLenWant[i][1]), 'an ablation bar\'s length or side')}`);
    const lost = V.ablations.rows.flatMap((/** @type {any} */ r) => r.bars.flatMap((/** @type {any} */ b) => b.lost.map((/** @type {any} */ x) => ({ layer: r.layer, model: b.model, id: x.id }))))[0];
    if (lost) {
      await page.$eval(`[data-testid="ev-abl-row"][data-layer="${lost.layer}"] details`, (d) => d.setAttribute('open', ''));
      await page.click(`[data-testid="ev-abl-q"][data-q="${lost.id}"][data-cell="${lost.model}|grounded-minus-${lost.layer}"]`);
      await page.waitForSelector('[data-testid="ev-mark-dialog"]');
      const cell = await page.$eval('[data-testid="ev-mark-dialog"] .ev-answer', (e) => e.getAttribute('data-cell'));
      say(`   a question an ablation lost opens that ablation's reply: ${check(cell === `${lost.model}|grounded-minus-${lost.layer}`, 'an ablation question does not open its reply')}`);
      await page.keyboard.press('Escape');
      await page.waitForSelector('[data-testid="ev-mark-dialog"]', { state: 'detached' });
    }

    // 5. the cost
    const strip = await page.$$eval('[data-testid="ev-strip-row"]', (els) => els.map((e) => [e.getAttribute('data-group'), e.getAttribute('data-variant'), e.getAttribute('data-mean'), e.querySelectorAll('.ev-dot').length,
      ...[...e.querySelectorAll('.ev-dot')].map((d) => parseFloat(/** @type {HTMLElement} */ (d).style.left).toFixed(2))]));
    const scale = Math.ceil(V.cost.scale / 5000) * 5000;
    const stripWant = V.cost.tokens.map((/** @type {any} */ r) => [r.group, r.variant, String(r.mean), r.values.length, ...r.values.map((/** @type {number} */ t) => ((100 * t) / scale).toFixed(2))]);
    const tokenRows = await text('[data-testid="ev-token-row"]');
    say(`5. the prompts' tokens: ${strip.length} rows of ${V.of} dots, each dot where its question's prompt is and each mean the harness's: ${check(canon(strip) === canon(stripWant), 'a dot or a mean of the tokens strip differs')}; their words: ${check(canon(tokenRows) === canon(V.cost.tokens.map((/** @type {any} */ r) => `${r.prompt}${r.group === 'browser' ? ' (Qwen)' : ''}: ${r.text}`)), 'the tokens words differ')}`);
    const saving = await text('[data-testid="ev-saving-row"] .ev-saving-text');
    const billing = (await text('[data-testid="ev-billing"]'))[0] ?? '';
    say(`   the focused prompt's saving set against its accuracy: ${check(canon(saving) === canon(V.cost.saving.map((/** @type {any} */ s) => s.text)), 'the saving rows differ')}; what the cells were billed: ${check(V.cost.billing.every((/** @type {any} */ b) => billing.includes(b.text)), 'the billing line differs')}`);
    for (const s of saving) say(`     ${s}`);
    const ret = await page.$$eval('[data-testid="ev-retrieval-row"]', (els) => els.map((e) => [e.closest('[data-testid="ev-retrieval"]')?.getAttribute('data-set'), e.getAttribute('data-mode'), e.getAttribute('data-got'), e.getAttribute('data-gold'), (e.querySelector('.ev-bar-value')?.textContent ?? '').trim(), (e.querySelector('.ev-ret-detail')?.textContent ?? '').trim()]));
    const retWant = ['questions', 'paraphrases'].flatMap((k) => V.cost.retrieval[k].rows.map((/** @type {any} */ r) => [k, r.mode, String(r.got), String(r.gold), r.text, r.detail]));
    say(`   retrieval, on the questions and the paraphrases, by words, by meaning and both: ${check(canon(ret) === canon(retWant), 'a retrieval figure differs')}; and what retrieval the focused rows answered: ${check((await text('[data-testid="ev-retrieval-evaluated"]'))[0] === V.cost.retrieval.evaluated, 'the evaluated retrieval line differs')}`);

    // the drawn lengths: each saving bar as long as its mean prompt tokens on the strip's axis, each retrieval bar as long as its
    // share of the gold elements, and each gridline of the strip where its tick is
    const savingLen = await page.$$eval('[data-testid="ev-saving-row"]', (els) => els.map((e) => [...e.querySelectorAll('.ev-bar .ev-fill')].map((f) => parseFloat(/** @type {HTMLElement} */ (f).style.width))));
    const savingLenWant = V.cost.saving.map((/** @type {any} */ s) => [(100 * s.a.tokens) / scale, (100 * s.b.tokens) / scale]);
    const retLen = await page.$$eval('[data-testid="ev-retrieval-row"] .ev-fill', (els) => els.map((e) => parseFloat(/** @type {HTMLElement} */ (e).style.width)));
    const retLenWant = ['questions', 'paraphrases'].flatMap((k) => V.cost.retrieval[k].rows.map((/** @type {any} */ r) => (100 * r.got) / Math.max(1, r.gold)));
    const tickLeft = await page.$$eval('[data-testid="ev-strip-row"]', (els) => [...els[0].querySelectorAll('.ev-tickline')].map((e) => parseFloat(/** @type {HTMLElement} */ (e).style.left)));
    const tickWant = []; for (let t = 0; t <= scale; t += 5000) tickWant.push((100 * t) / scale);
    say(`   each saving bar, retrieval bar and gridline of the strip is drawn where its figure is: ${check(lengthsEqual(savingLen.flat(), savingLenWant.flat()) && lengthsEqual(retLen, retLenWant) && lengthsEqual(tickLeft, tickWant), `a saving bar (${savingLen.flat().join(' ')}), a retrieval bar (${retLen.join(' ')}) or a gridline (${tickLeft.join(' ')}) is the wrong length`)}`);

    // 6. the limits: each beside the section it qualifies, and all of them listed
    const limits = await page.$$eval('[data-testid="ev-limit"]', (els) => els.map((e) => [e.getAttribute('data-limit'), e.closest('section.ev-section')?.id ?? '', (e.textContent ?? '').replace(/\s+/g, ' ').trim()]));
    const limitsWant = V.limits.map((/** @type {any} */ l) => [l.id, `ev-${l.for}`, `Read with care: ${l.title}. ${l.text}`.replace(/\s+/g, ' ').trim()]);
    const listed = await page.$$eval('[data-testid="ev-limits-item"]', (els) => els.map((e) => e.getAttribute('data-limit')));
    say(`6. the limits: each of the ${V.limits.length} beside the section it qualifies, in the harness's words: ${check(canon([...limits].sort()) === canon([...limitsWant].sort()), 'a limit is missing, misplaced or differs')}; all listed in the last section: ${check(canon(listed) === canon(V.limits.map((/** @type {any} */ l) => l.id)), 'the limits list differs')}`);
    const tables = await page.$$eval('#view-evidence details.ev-table', (els) => els.map((e) => e.getAttribute('data-testid')));
    say(`   a table of numbers under every chart: ${tables.join(', ')}: ${check(canon(tables) === canon(['ev-acc-table', 'ev-split-table', 'ev-tags-table', 'ev-abl-table', 'ev-tokens-table', 'ev-saving-table', 'ev-retrieval-table']), 'a chart has no table')}`);

    // the Ask view's link lands on the question's row; a row asks its question on the Ask view
    const link = session.asks.find((/** @type {any} */ a) => V.grid.groups[1].items.some((/** @type {any} */ i) => i.id === a.id)) ?? session.asks[0];
    const lq = questions.find((/** @type {any} */ x) => x.id === link.id);
    await page.click('[data-testid="tab-ask"]');
    await askPage({ question: lq.question, questionId: lq.id });
    await page.click('[data-testid="see-evidence"]');
    const arrived = await page.waitForFunction((id) => document.body.dataset.view === 'evidence' && /** @type {any} */ (window).ex02.evidenceStats()?.hit === id, lq.id, { timeout: Math.min(WAIT_MS, 10000) }).then(() => true, () => false);
    check(arrived, `the Ask view's "See how this question went for every model" link (${lq.id}) did not open the Evidence view on that question's row within 10 s`);
    if (!arrived) throw new Error('the see-evidence link did not land');
    const landed = await page.evaluate(() => { const s = /** @type {any} */ (window).ex02.evidenceStats(); const r = document.querySelector('tr.hit')?.getBoundingClientRect(); return { ...s, visible: !!r && r.top >= 0 && r.bottom <= window.innerHeight }; });
    say(`from the Ask view, "See how this question went for every model" on ${lq.id} lands on its row, marked, in view, with the keyboard on it: ${check(landed.hit === lq.id && landed.focus === lq.id && landed.visible, 'the Ask view\'s link does not land on the question\'s row')}`);
    const back = V.grid.rows.find((/** @type {any} */ r) => r.id !== lq.id && r.id === V.grid.groups[0].items[0].id) ?? V.grid.rows[1];
    await page.click(`[data-testid="ev-q"][data-q="${back.id}"]`);
    await page.waitForFunction((id) => document.body.dataset.view === 'ask' && /** @type {any} */ (window).ex02.store().ask?.questionId === id && /** @type {any} */ (window).ex02.store().ask?.phase === 'done', back.id, { timeout: WAIT_MS });
    const asked = await page.evaluate(() => { const a = /** @type {any} */ (window).ex02.store().ask; return { schema: a.sides.schema.score?.verdict, grounded: a.sides.grounded.score?.verdict, box: /** @type {HTMLTextAreaElement} */ (document.querySelector('[data-testid="question"]')).value }; });
    const h = session.asks.find((/** @type {any} */ a) => a.id === back.id);
    const marks = V.grid.rows.find((/** @type {any} */ r) => r.id === back.id).marks;
    const recMark = (/** @type {string} */ v) => marks.find((/** @type {any} */ m) => m.cell === `${session.model.replace(/\.json$/, '')}|${v}`)?.mark;
    say(`a row's question asks it on the Ask view with the recorded answers (${back.id}: schema ${asked.schema}, grounded ${asked.grounded}), as the harness's session and the grid's ${session.model.replace(/\.json$/, '')} marks (${recMark('schema')}, ${recMark('grounded')}) have it: ${check(asked.box === questions.find((/** @type {any} */ x) => x.id === back.id).question && asked.schema === h.sides.schema.verdict && asked.grounded === h.sides.grounded.verdict
      && (asked.schema === 'correct') === (recMark('schema') === 'right') && (asked.grounded === 'correct') === (recMark('grounded') === 'right'), 'a row\'s question is not asked on the Ask view as recorded')}`);

    // the contents, at 1280 pixels wide: under the header while the view scrolls, the section a link jumps to read below both, and
    // marked as the one in view; the keyboard's focus never under them (D49)
    await page.click('[data-testid="tab-evidence"]');
    await page.click('[data-testid="ev-toc-ablations"]');
    await page.waitForTimeout(400);
    const toc = await page.evaluate(() => {
      const bar = /** @type {HTMLElement} */ (document.querySelector('[data-testid="ev-toc"]'));
      const top = /** @type {HTMLElement} */ (document.querySelector('header.top')).getBoundingClientRect();
      const b = bar.getBoundingClientRect();
      const title = /** @type {HTMLElement} */ (document.querySelector('#ev-ablations-title')).getBoundingClientRect();
      return { position: getComputedStyle(bar).position, under: Math.abs(b.top - top.bottom) <= 1.5, clear: title.top >= b.bottom, current: bar.querySelector('a[aria-current]')?.getAttribute('href') ?? null, focus: document.activeElement?.id ?? '', lines: Math.round(b.height / 30) };
    });
    // Tab through what follows the section's heading: every control it reaches is below the contents
    /** @type {string[]} */ const under = [];
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab');
      const r = await page.evaluate(() => { const a = document.activeElement; const bar = document.querySelector('[data-testid="ev-toc"]')?.getBoundingClientRect(); if (!a || !bar || a.closest('[data-testid="ev-toc"]')) return null; const b = a.getBoundingClientRect(); return b.top < bar.bottom - 1 && b.bottom > 0 ? (a.textContent ?? '').trim().slice(0, 30) : null; });
      if (r) under.push(r);
    }
    say(`the contents at 1280 pixels wide stay under the page's header (${toc.position}, ${toc.under ? 'right under it' : 'NOT UNDER IT'}), on one line; a link to section 4 lands with its heading clear of them (${toc.clear}), the keyboard on it (${toc.focus}), and marks it as the one in view (${toc.current}); 12 presses of Tab from there reach nothing hidden under them (${under.length}): ${check(toc.position === 'sticky' && toc.under && toc.lines <= 2 && toc.clear && toc.focus === 'ev-ablations' && toc.current === '#ev-ablations' && !under.length, `the contents (${JSON.stringify({ ...toc, under })})`)}`);

    // at a phone's width: nothing scrolls sideways but the grid, whose question column stays put; the contents stay at the top
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    const phoneToc = await page.evaluate(() => ({ position: getComputedStyle(/** @type {HTMLElement} */ (document.querySelector('[data-testid="ev-toc"]'))).position,
      back: [...document.querySelectorAll('#view-evidence .ev-section > .ev-back a')].filter((a) => a.getAttribute('href') === '#ev-toc').length, sections: document.querySelectorAll('#view-evidence .ev-section').length }));
    say(`at 390 pixels wide the contents do not follow the scroll (${phoneToc.position}), and each of the ${phoneToc.sections} sections ends with a link back to them (${phoneToc.back}): ${check(phoneToc.position === 'static' && phoneToc.back === phoneToc.sections && phoneToc.sections === 6, 'the contents on a phone')}`);
    const phone = await page.evaluate(() => {
      const wrap = /** @type {HTMLElement} */ (document.querySelector('[data-testid="ev-grid-wrap"]'));
      const cell = /** @type {HTMLElement} */ (document.querySelector('.ev-qcell'));
      const clipped = [...document.querySelectorAll('#view-evidence .ev-bar-value, #view-evidence .ev-bar-label')].filter((e) => e.scrollWidth > e.clientWidth + 1).length;
      return { page: document.documentElement.scrollWidth, wrap: wrap.scrollWidth > wrap.clientWidth, sticky: getComputedStyle(cell).position, clipped, hint: getComputedStyle(/** @type {HTMLElement} */ (document.querySelector('.ev-scroll-hint'))).display !== 'none' };
    });
    say(`at 390 pixels wide: no sideways scroll on the page (${phone.page <= 390 ? 'none' : phone.page}), the grid scrolls inside its frame (${phone.wrap}) with its question column ${phone.sticky} and a line saying so (${phone.hint}), no figure or label clipped (${phone.clipped}): ${check(phone.page <= 390 && phone.wrap && phone.sticky === 'sticky' && phone.hint && phone.clipped === 0, 'the Evidence view at a phone\'s width')}`);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.waitForTimeout(200);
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
    let counted = 0;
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
            counted: t(`${v}-prompt-counted`)?.getAttribute('data-counted') ?? null,
            countedText: t(`${v}-prompt-counted`)?.textContent ?? '',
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
        // beside the page's estimate of the prompt, the count OpenAI reported when the answer was recorded (D57)
        const billed = recorded.replies?.[q.id]?.[v]?.usage?.prompt ?? null;
        if (billed && dom.sides[v].counted === String(billed) && dom.sides[v].countedText === ` by the page's estimate, which runs high; OpenAI counted ${NUM.format(billed)} when this answer was recorded`) counted++;
        else bad.push(`${v}: the prompt's count reads ${JSON.stringify(dom.sides[v].countedText)} (${dom.sides[v].counted}), the recording ${billed}`);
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
    say(`  on ${counted} of ${2 * chosen.length} sides the prompt's size is the page's estimate with, beside it, the prompt tokens OpenAI reported when the answer was recorded, as the recording has them: ${check(counted === 2 * chosen.length, 'a side does not show the recorded prompt count')}`);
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
    await page.focus('[data-testid="ask"]');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().ask?.phase === 'done' && !/** @type {any} */ (window).ex02.store().busy, null, { timeout: WAIT_MS });
    const askFocus = await page.evaluate(() => { const a = document.activeElement; return a?.getAttribute('data-testid') ?? a?.tagName ?? ''; });
    const typedAsk = await page.evaluate(() => { const a = /** @type {any} */ (window).ex02.store().ask; return { id: a.questionId, known: a.known, q: a.question }; });
    say(`a known question typed in lower case, without its ?: Ask enabled ${enabled}; asked as ${typedAsk.id} (${typedAsk.known ? 'known' : 'NOT known'}), question restored to its own text: ${check(enabled && typedAsk.id === 'ceo-microsoft' && typedAsk.known && typedAsk.q === typed.question, 'a typed known question is matched')}`);
    say(`  the keyboard asked it (Enter on the Ask button) and is still in the page's controls or on the question, not on the page: ${check(askFocus !== 'BODY' && askFocus !== 'HTML', `focus after Ask is ${askFocus}`)}`);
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
    await checksSection();
    await documentSection();
    await evidenceSection(questions, session);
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
    const q = questions.find((/** @type {any} */ q) => q.id === 'ceo-microsoft');
    const paced = await page2.evaluate(async ({ question, id }) => {
      const ask = await /** @type {any} */ (window).ex02.ask({ question, questionId: id });
      return ['schema', 'grounded'].map((v) => {
        const side = ask.sides[v];
        const widths = [...document.querySelectorAll(`[data-testid="${v}-prompt"] .an-bar.mini i`)].map((el) =>
          Number.parseFloat(/** @type {HTMLElement} */ (el).style.width));
        const shares = side.prompt?.parts.filter((/** @type {{share: number}} */ p) => p.share > 0)
          .map((/** @type {{share: number}} */ p) => p.share * 100);
        return { reply: side.reply?.outcome, shares, widths };
      });
    }, q);
    check(paced.every((s) => s.reply === 'ok' && lengthsEqual(s.widths, s.shares)),
      'the paced recording does not use its historical prompt and draw its layer shares');
    const archiveRoute = '**/recorded/gpt-6.2-sol.json';
    for (const [body, reason] of [
      ['{"format":2,"model":"old","replies":{}}', 'not a recording of format 1'],
      ['{"format":1,"model":"old","replies":[]}', 'not a recording of format 1'],
      ['{', 'the recorded answers did not load'],
    ]) {
      await page2.route(archiveRoute, (route) => route.fulfill({ contentType: 'application/json', body }));
      await page2.goto(`${base}?test=1&ask=${q.id}`);
      await page2.waitForFunction(() => document.body.dataset.boot === 'ready' || document.querySelector('[data-testid="boot-error"]'), null, { timeout: WAIT_MS });
      const fallback = await page2.evaluate(() => {
        const state = /** @type {any} */ (window).ex02.store();
        return { boot: state.boot.state, recorded: state.providers.recorded, openai: state.providers.openai, ask: state.ask };
      });
      check(fallback.boot === 'ready' && !fallback.recorded?.available && !fallback.recorded?.ready
        && fallback.recorded?.reason?.includes(reason) && fallback.openai?.available && !fallback.ask,
      `the invalid recording (${body}) did not leave the page and OpenAI available without starting a recorded ask`);
      await page2.unroute(archiveRoute);
    }
    await page2.goto(`${base}?test=1&provider=browser&ask=${q.id}`);
    await page2.waitForFunction(() => document.body.dataset.boot === 'ready', null, { timeout: WAIT_MS });
    const linked = await page2.evaluate(() => {
      const state = /** @type {any} */ (window).ex02.store();
      const box = /** @type {HTMLInputElement | null} */ (document.querySelector('[data-testid="question"]'));
      return { provider: state.provider, available: state.providers.browser?.available, ask: state.ask, question: box?.value };
    });
    check(linked.provider === 'browser' && linked.available === false && linked.question === q.question && !linked.ask,
      'a question linked to an unavailable browser provider should wait in the Ask box');
    await page2.close();

    // the first seconds: while the store loads (its tables held back by a route, in a context of its own), the Ask box says a
    // question can be asked now, and an ask made then says on its side that it waits for the data, not that it is checking
    say('');
    say('## the first seconds, while the store loads');
    const slow = await browser.newContext();
    /** @type {() => void} */ let release = () => {};
    const held = new Promise((r) => { release = () => r(undefined); });
    await slow.route(/\/tables\/[^/]+\.(csv|f32)$/, async (r) => { await held; await r.continue(); });
    const p3 = await slow.newPage();
    await p3.goto(`${base}?test=1`);
    await p3.waitForSelector('[data-testid="chip"]', { timeout: WAIT_MS });
    await p3.waitForFunction(() => /loading the companies/.test(document.querySelector('[data-testid="ask-hint"]')?.textContent ?? ''), null, { timeout: WAIT_MS });
    const early = await p3.evaluate(() => ({ ready: document.body.dataset.ready, hint: document.querySelector('[data-testid="ask-hint"]')?.textContent ?? '' }));
    const firstChip = await p3.evaluate(() => document.querySelector('[data-testid="chip"]')?.getAttribute('data-id'));
    await p3.focus('[data-testid="chip"] >> nth=0');
    await p3.keyboard.press('Enter');
    await p3.waitForFunction(() => /Waiting for Relate to finish loading the companies/.test(document.querySelector('[data-testid="grounded-status"]')?.textContent ?? ''), null, { timeout: WAIT_MS });
    const waiting = await p3.evaluate(() => document.querySelector('[data-testid="grounded-status"]')?.textContent ?? '');
    const chipFocus = await p3.evaluate(() => { const a = document.activeElement; return a?.getAttribute('data-testid') ?? a?.tagName ?? ''; });
    release();
    await p3.waitForFunction(() => ['schema', 'grounded'].every((v) => document.querySelector(`[data-testid="side-${v}"]`)?.getAttribute('data-stage') === 'done'), null, { timeout: WAIT_MS });
    const after = await p3.evaluate(() => ({ hint: document.querySelector('[data-testid="ask-hint"]')?.textContent ?? '', verdict: document.querySelector('[data-testid="grounded-verdict"]')?.getAttribute('data-verdict') }));
    const asks = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'session-asks.json'), 'utf8')).asks;
    const want = asks.find((/** @type {any} */ a) => a.id === firstChip)?.sides?.grounded?.verdict ?? null;
    const noPct = (/** @type {string} */ t) => t.replace(/ \(\d+%\)/, '');
    say(`before the data is in (${early.ready}), the Ask box says ${JSON.stringify(noPct(early.hint))}: ${check(early.ready === '0' && /^Relate is loading the companies into this tab( \(\d+%\))?\. You can ask now: the queries run as soon as the data is in\.$/.test(early.hint), 'the Ask box does not say the store is loading')}`);
    say(`  a suggestion asked then (${firstChip}) says on its grounded side ${JSON.stringify(noPct(waiting))}, and once the data is in it runs and is scored (${after.verdict}), and the Ask box says nothing of loading: ${check(/^Waiting for Relate to finish loading the companies( \(\d+%\))?; it runs then$/.test(waiting) && !!after.verdict && after.verdict === want && !/loading/.test(after.hint), 'an ask made while the store loads')}`);
    say(`  the keyboard was on the chip when Enter asked it, and is on the question asked afterwards, not on the page: ${check(chipFocus === 'asked-question', `focus after a chip is ${chipFocus}`)}`);
    await slow.close();

    // a slow connection: the WebAssembly module (7 MB) arrives after longer than an op's 30 s; init is not given up at 30 s
    // (web/engine-client.js INIT_TIMEOUT_MS), so the page still becomes ready on the first worker (D25)
    say('');
    say('## the engine module held back for longer than 30 s');
    const late = await browser.newContext();
    /** @type {string[]} */ const lateErrors = [];
    let wasmRequests = 0;
    await late.route(/relate_bg[^/]*\.wasm$/, async (r) => { wasmRequests++; await new Promise((res) => setTimeout(res, 32000)); await r.continue(); });
    const p4 = await late.newPage();
    p4.on('console', (m) => { if (m.type() === 'error') lateErrors.push(m.text()); });
    await p4.goto(`${base}?test=1`);
    await p4.waitForFunction(() => document.body.dataset.ready === '1', null, { timeout: WAIT_MS });
    const lateText = await p4.evaluate(() => document.querySelector('[data-testid="load-status"] .load-text')?.textContent ?? document.querySelector('#load-status .load-text')?.textContent ?? '');
    say(`the module was requested ${wasmRequests} time(s) and the page became ready with ${JSON.stringify(lateText.replace(/\d[\d,]*/g, 'N'))}: ${check(wasmRequests === 1 && /nodes/.test(lateText) && !lateErrors.some((t) => /took longer/.test(t)), 'the page did not become ready on the first worker when the engine module was slow')}`);
    await late.close();
  }

  // ---- the smoke path: one question, and the picture -------------------------------------------------------
  if (smoke) {
    const q = questions.find((/** @type {any} */ x) => x.id === 'competitors-count-microsoft') ?? questions[0];
    const st = await askPage({ question: q.question, questionId: q.id });
    await page.waitForFunction(() => ['schema', 'grounded'].every((v) => document.querySelector(`[data-testid="side-${v}"]`)?.getAttribute('data-stage') === 'done'));
    say('');
    say('## one question');
    say(`${q.id}: schema ${st.sides.schema.run.outcome} ${st.sides.schema.score?.verdict}, grounded ${st.sides.grounded.run.outcome} ${st.sides.grounded.score?.verdict}: ${check(st.phase === 'done' && st.sides.grounded.score?.verdict === 'correct', 'the grounded side answers the smoke question')}`);
    // the database file the site offers (D58): its manifest, and the file served at the size it states
    const mres = await ctx.request.get(new URL('database.json', base).href);
    if (mres.status() === 200) {
      const m = readManifest(await mres.json());
      const head = await ctx.request.fetch(new URL(m.file, base).href, { method: 'HEAD' });
      say(`the database file: ${m.file}, ${head.status()}, ${head.headers()['content-type']}, ${head.headers()['content-length']} bytes against the manifest's ${m.bytes}: ${check(head.status() === 200 && Number(head.headers()['content-length']) === m.bytes, 'the database file is not served at the manifest\'s size')}`);
    } else say(`the database file: database.json answers ${mres.status()}, so the page offers none (a deployed site must have it): ${check(!baseUrl, 'the deployed site has no database.json')}`);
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
