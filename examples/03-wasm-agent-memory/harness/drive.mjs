#!/usr/bin/env node
// @ts-check
/**
 * harness/drive.mjs: example 03's browser section. Headless Chromium (Playwright's) against dist/,
 * served as GitHub Pages serves it (lib/serve.mjs: the sub-path, no custom headers, the page's own
 * CSP <meta>), with ?test=1 (no animation and no pacing, so every wait is for the engine).
 *
 *   node harness/drive.mjs [--out out/browser.txt]          (after npm run build)
 *   node harness/drive.mjs --smoke --base-url <deployed URL> (a deployed site: boots, remembers, recalls, no CSP errors)
 *   node harness/drive.mjs --smoke --screenshot screenshot.png   (after npm run build: also retake the picture
 *                                                                 the site's index page shows, 1280x800, dark theme)
 *   node harness/drive.mjs --smoke --live                    (online, by hand: the embedding model in the tab, NOTES.md T1-T5.
 *                                                             It fetches 23 MB from the Hugging Face Hub; run.sh never does this)
 *
 * What it checks, printed deterministically (no timings, ports, paths or engine ids):
 *   - the page boots: Relate's version, the three conversations, an empty memory;
 *   - every scripted turn of every conversation, through the page's own code path (window.ex03.next,
 *     what the "Send the next message" button calls): each turn's tools, rows and reply equal the Node
 *     section's (out/replay.json from harness/run.mjs); what NVL holds equals what is stored; and
 *     what NVL has selected equals the paths the engine returned, with everything off them disabled.
 *     NVL draws to a canvas, so these read NVL's own state back (getNodes, getRelationships: web/graph.js
 *     stats), not pixels;
 *   - the buttons: the next-message button, Play, a citation, the scenario switch, Restart;
 *   - typed turns through the input box: a question, a note, a question that shares no word with
 *     the note, two entities to connect; then a note and a question the page has no vector for
 *     (?test=1 keeps the model in the tab off), stored and found by their words;
 *   - nothing was requested from any other origin;
 *   - the other two tabs: the list of what the agent knows, and the console (a read, two writes the
 *     graph type refuses, a result with paths, which the graph highlights);
 *   - the provenance toggle, the theme toggle (the one storage key the page writes carries the
 *     example's prefix), no console errors and no CSP violations;
 *   - the Ontology tab, against what the Node section found (out/replay.json `ontology`): the
 *     picture NVL holds, a label opened, the search, a part's detail, the way from the model to
 *     the store and back, every rule checked on the store and on two stores a console write broke,
 *     and every question the document lists, with its parameters and rows;
 *   - Ask in English (web/ask.js), which ?test=1 answers from the model's recorded replies: every
 *     sample request of every conversation in each mode, against what the Node section found
 *     (out/replay.json `nl`); then the block as a visitor uses it: a question, a request that is no
 *     sample, the two switches, a change previewed, applied, given its vector and undone, a change the
 *     checks stop, a preview gone stale, and where Undo is withheld; then ?nl=off, and ?nl=live
 *     where the model cannot run.
 * A check that fails prints `drive.mjs: FAIL: …` on stderr and exits 1, after writing the report.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { start } from '../../../lib/serve.mjs';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (/** @type {string} */ k, /** @type {string|null} */ d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const smoke = args.includes('--smoke');
const outFile = opt('--out', path.join(EX, 'out', 'browser.txt'));
const baseUrl = opt('--base-url', null);
const shot = opt('--screenshot', null);
const liveModel = args.includes('--live');
const SCENARIOS = ['team', 'trip', 'code'];

const lines = [];
/** Lines for the report; no argument is an empty line. @param {...string} ss */
const say = (...ss) => lines.push(...(ss.length ? ss : ['']));
let failed = 0;
/** @param {boolean} ok @param {string} what */
function check(ok, what) {
  if (!ok) { failed++; process.stderr.write(`drive.mjs: FAIL: ${what}\n`); }
  return ok ? 'yes' : 'NO';
}

/** In the page: one scripted turn, summarised as harness/run.mjs summarises it, with what the DOM shows. */
const TURN = async () => {
  const ex = /** @type {any} */ (window).ex03;
  const res = await ex.next();
  if (!res) return null;
  const s = ex.state();
  return {
    reply: res.reply.parts.map((/** @type {any} */ p) => (p.text !== undefined ? p.text : ` [${p.n}]`)).join(''),
    tools: res.steps.map((/** @type {any} */ st) => ({ tool: st.tool, ids: st.rows ? st.rows.map((/** @type {any} */ r) => `${r.id}/${r.via ?? ''}${r.by ? `/${r.by.join('+')}/${r.similarity}` : ''}`) : st.row ? st.row.trail : [] })),
    lit: [s.lit.strong.nodes.length, s.lit.strong.rels.length, s.lit.soft.nodes.length, s.lit.soft.rels.length],
    problems: res.problems,
    drawn: s.drawn,
    stored: s.stored,
    store: s.store,
    cards: document.querySelectorAll('#transcript .tool').length,
  };
};

/** In the page: the last reply as text, citations as [n], without the agent's label. */
const LAST_REPLY = () => {
  const el = [...document.querySelectorAll('#transcript .msg.agent')].at(-1);
  if (!el) return '';
  return [...el.childNodes].map((n) => (n instanceof HTMLElement ? (n.classList.contains('cite') ? ` [${n.textContent}]` : '') : n.textContent)).join('').replace(/\n/g, ' / ');
};

const server = baseUrl ? null : await start({ example: '03-wasm-agent-memory' });
const writeReport = () => {
  const text = `${lines.join('\n')}\n`;
  if (smoke) process.stdout.write(text);
  else fs.writeFileSync(/** @type {string} */ (outFile), text);
};
const base = baseUrl ?? /** @type {any} */ (server).base;
const browser = await chromium.launch();
try {
  // the index page's picture is taken in the dark theme, the brand's navy; every check runs in the default (light)
  const ctx = await browser.newContext(shot ? { viewport: { width: 1280, height: 800 }, colorScheme: 'dark' } : { viewport: { width: 1360, height: 860 } });
  const page = await ctx.newPage();
  /** @type {string[]} */ const problems = [];
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  /** Hosts other than the site's own that anything in the context asked for. @type {Set<string>} */ const elsewhere = new Set();
  ctx.on('request', (r) => { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol) && u.origin !== new URL(base).origin) elsewhere.add(u.host); });
  /** The site's own files that only a model in the tab needs: WebLLM, and the embedding runtime. @type {Set<string>} */ const runtimes = new Set();
  ctx.on('request', (r) => { const m = /\/assets\/(web-llm|transformers)-[^/]+\//.exec(new URL(r.url()).pathname); if (m) runtimes.add(m[1]); });
  const ready = async (/** @type {import('playwright').Page} */ p) => {
    await p.waitForFunction(() => ['1', 'failed'].includes(document.body.dataset.ready ?? ''), null, { timeout: 120000 });
    return p.evaluate(() => document.body.dataset.ready);
  };
  const idle = () => page.waitForFunction(() => document.body.dataset.busy === '0', null, { timeout: 30000 });
  const state = () => page.evaluate(() => /** @type {any} */ (window).ex03.state());

  // the picture is taken of the page as a visitor sees it: animated, each turn at its own pace
  await page.goto(`${base}?scenario=team${shot ? '' : '&test=1'}${liveModel ? '&embed=live' : ''}`);
  say(`# Example 03 in headless Chromium (harness/drive.mjs): dist/ as GitHub Pages serves it${shot ? '' : ', ?test=1'}`);
  say('');
  say(`boots: ${check((await ready(page)) === '1', 'the page boots')}; Relate ${await page.evaluate(() => document.body.dataset.relate)}`);
  say(`header: ${await page.textContent('[data-testid="engine"]')}`);
  const titles = await page.$$eval('[data-testid="scenarios"] button', (bs) => bs.map((b) => b.textContent));
  say(`conversations: ${titles.join(' | ')}`);
  const s0 = await state();
  say(`the memory starts empty: ${check(s0.store.nodes === 0 && s0.drawn.entities === 0, 'the memory starts empty')}; schema statements run: ${s0.calls}`);
  const brand = await page.evaluate(async () => {
    await document.fonts.ready;
    const logos = [...document.querySelectorAll('.brand .logo')].map((i) => /** @type {HTMLImageElement} */ (i));
    const shown = logos.filter((i) => getComputedStyle(i).display !== 'none');
    return {
      logo: shown.map((i) => `${i.getAttribute('src')?.split('/').pop()}, ${Math.round(i.getBoundingClientRect().width)}px wide, ${i.naturalWidth > 0 ? 'loaded' : 'NOT loaded'}`),
      fonts: ['600 16px "Public Sans"', '400 12px "IBM Plex Mono"'].map((f) => `${f.split('"')[1]}: ${document.fonts.check(f) ? 'loaded' : 'NOT loaded'}`),
      body: getComputedStyle(document.body).fontFamily.split(',')[0].replace(/"/g, ''),
    };
  });
  say(`brand: the logo is ${brand.logo.join('; ')}; text in ${brand.body}; ${brand.fonts.join(', ')}: ${check(brand.logo.length === 1 && /, loaded$/.test(brand.logo[0]) && parseInt(brand.logo[0].split(', ')[1], 10) >= 120 && brand.fonts.every((f) => f.endsWith(': loaded')) && brand.body === 'Public Sans', 'the brand assets load')}`);
  const gt = (await page.textContent('[data-testid="graphtype"]')) ?? '';
  say(`the graph type read back from the engine names ${['Session', 'Message', 'Entity', 'Memory'].filter((l) => gt.includes(`(:\`${l}\` =>`)).length} of 4 labels and ${['IN_SESSION', 'MENTIONS', 'FROM', 'ABOUT', 'SUPERSEDES'].filter((t) => gt.includes(`[:\`${t}\``)).length} of 5 relationship types`);

  if (smoke) {
    for (let i = 0; i < 4; i++) await page.evaluate(TURN);
    const s = await state();
    const rows = s.last.steps.find((/** @type {any} */ x) => x.tool === 'recall')?.rows.length ?? 0;
    say(`after four turns: ${s.drawn.entities} entities and ${s.drawn.memories} memories drawn; the fourth turn recalled ${rows} memories: ${check(s.drawn.memories === 6 && rows > 0, 'the deployed page remembers and recalls')}`);
    // the Ontology tab: the model drawn, and the engine holding exactly what its document declares
    await page.click('[data-testid="tab-ontology"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex03.ontology.state().drawn?.labels > 0);
    const os = await page.evaluate(() => /** @type {any} */ (window).ex03.ontology.state());
    say(`the Ontology tab draws ${os.drawn.labels} labels and ${os.drawn.types} relationship types; the graph type derived from its document is the engine's: ${check(os.drawn.labels === 4 && os.drawn.types === 5 && os.engineAgrees === true, 'the deployed page shows its ontology')}`);
    await page.click('[data-testid="tab-graph"]');
    say(`requests to other origins so far: ${check(elsewhere.size === 0, 'the scripted turns fetch nothing from elsewhere') === 'yes' ? 'none' : [...elsewhere].join(', ')}`);
    if (liveModel) {
      // a text the page has no vector for starts the model in the tab: fetched, verified, cached, then used
      const text = 'Is anybody travelling abroad soon?';
      const res = await page.evaluate((t) => /** @type {any} */ (window).ex03.send(t), text);
      const hit = res.steps[0].rows[0];
      const st = await state();
      say(`typed ${JSON.stringify(text)}: the model in the tab is ${st.embed}; the first row: ${hit?.id} by ${hit?.by.join(' and ')}, cosine ${hit?.similarity}: ${check(st.embed === 'ready' && hit?.id === 'tomas-away' && hit.by.join() === 'meaning', 'the model in the tab embeds a typed question')}`);
      say(`  ${await page.textContent('[data-testid="embed-status"]')}`);
      say(`  fetched from: ${[...new Set([...elsewhere].map((h) => h.replace(/^[a-z0-9.-]+\.hf\.co$/, '*.hf.co')))].sort().join(', ')}; caches: ${await page.evaluate(async () => (await caches.keys()).join(', '))}`);
      // the same model, the same vectors: every text of data/embeddings.json, embedded in the tab
      const diff = await page.evaluate(async () => {
        const file = await (await fetch(new URL('data/embeddings.json', location.href))).json();
        const texts = Object.keys(file.vectors);
        const w = new Worker(new URL('embed.worker.js', location.href), { type: 'module' });
        const vectors = await new Promise((resolve, reject) => {
          w.onmessage = (e) => { if (e.data.id === 1) (e.data.ok ? resolve(e.data.result) : reject(new Error(e.data.error))); };
          w.postMessage({ id: 1, op: 'embed', texts });
        });
        w.terminate();
        let max = 0;
        texts.forEach((t, i) => file.vectors[t].forEach((/** @type {number} */ x, /** @type {number} */ k) => { max = Math.max(max, Math.abs(x - vectors[i][k])); }));
        return { n: texts.length, max };
      });
      say(`the tab's vectors for the ${diff.n} texts of data/embeddings.json differ from the file's by at most ${diff.max}: ${check(diff.max === 0, 'the tab and the file agree on every vector')}`);
      const before = elsewhere.size;
      elsewhere.clear();
      const p2 = await ctx.newPage();
      await p2.goto(`${base}?scenario=team&test=1&embed=live`);
      await ready(p2);
      await p2.evaluate(() => /** @type {any} */ (window).ex03.send('Where is the conference?'));
      say(`a second tab embeds from the cache: ${check((await p2.evaluate(() => /** @type {any} */ (window).ex03.state().embed)) === 'ready' && elsewhere.size === 0 && before > 0, 'a second tab fetches nothing')} (requests to other origins: ${elsewhere.size})`);
      await p2.close();
    }
    if (shot) {
      // on to the seventh turn, where recall reaches people nobody linked to the question
      for (let i = 0; i < 3; i++) await page.evaluate(TURN);
      await page.waitForTimeout(4000);   // the path has finished lighting and the layout is at rest
      await page.screenshot({ path: path.resolve(shot) });
      say(`screenshot: ${shot}`);
    }
  } else {
    const node = JSON.parse(fs.readFileSync(path.join(EX, 'out', 'replay.json'), 'utf8'));
    say('', '## every scripted turn, as the page runs it');
    for (const id of SCENARIOS) {
      if (id !== 'team') {
        await page.click(`[data-testid="scenarios"] button[data-id="${id}"]`);
        await page.waitForFunction((want) => document.body.dataset.scenario === want && document.body.dataset.cursor === '0', id);
      }
      const want = node.turns[id];
      let same = 0;
      let drawnOk = 0;
      let litOk = 0;
      let n = 0;
      /** @type {any} */ let last = null;
      for (;;) {
        const t = await page.evaluate(TURN);
        if (!t) break;
        const w = want[n++];
        if (w && t.reply === w.reply && JSON.stringify(t.tools) === JSON.stringify(w.tools) && JSON.stringify(t.lit) === JSON.stringify(w.lit) && t.problems.length === 0) same++;
        else process.stderr.write(`drive.mjs: ${id} turn ${n} differs from the Node section\n`);
        // what NVL holds is what is stored: every entity and memory, and their ABOUT and SUPERSEDES
        // relationships (messages and sessions stay hidden unless a path runs through them)
        const d = t.drawn;
        const provenance = d.messages + d.sessions;
        if (d.entities === t.stored.entities && d.memories === t.stored.memories && d.superseded === t.stored.superseded
          && (provenance > 0 ? d.edges >= t.stored.about + t.stored.supersedes : d.edges === t.stored.about + t.stored.supersedes) && d.canvases > 0) drawnOk++;
        // what NVL has selected is what the engine returned; with a highlight on, everything on no path is disabled
        const total = d.entities + d.memories + provenance;
        const lit = t.lit[0] + t.lit[2] > 0;
        if (d.selected.nodes === t.lit[0] && d.selected.rels === t.lit[1]
          && d.disabled.nodes === (lit ? total - t.lit[0] - t.lit[2] : 0) && d.disabled.rels === (lit ? d.edges - t.lit[1] - t.lit[3] : 0)) litOk++;
        last = t;
      }
      say('', `### ${titles[SCENARIOS.indexOf(id)]} (${id}): ${n} turns`);
      say(`each turn's tools, rows, reply and highlight equal the Node section's: ${check(same === n && n === want.length, `${id}: the page's turns equal Node's`)} (${same} of ${want.length})`);
      say(`after each turn, NVL holds the store's entities, memories and their relationships: ${check(drawnOk === n, `${id}: drawn equals stored`)} (${drawnOk} of ${n})`);
      say(`after each turn, NVL's selected elements are the returned paths', and the rest are disabled: ${check(litOk === n, `${id}: lit equals returned`)} (${litOk} of ${n})`);
      if (id === 'team') say(`NVL draws to ${last.drawn.canvases} canvases and adds no element per node`);
      // the camera: once the layout rests, every node is inside the panel (web/graph.js frame). In ?test=1
      // the camera refits on a schedule that ends 4 s after the last change, so wait for a fit, not a fixed time
      const measure = () => {
        const v = /** @type {any} */ (window).ex03.view();
        const out = v.nodes.filter((/** @type {any} */ n) => {
          const r = n.size * v.scale;
          return n.client.x - r < -1 || n.client.y - r < -1 || n.client.x + r > v.width + 1 || n.client.y + r > v.height + 1;
        });
        return { nodes: v.nodes.length, outside: out.length };
      };
      await page.waitForTimeout(1600);
      let fits = await page.evaluate(measure);
      for (let waited = 0; (fits.outside > 0 || fits.nodes === 0) && waited < 6000; waited += 250) {
        await page.waitForTimeout(250);
        fits = await page.evaluate(measure);
      }
      say(`the camera keeps the whole graph in the panel: ${check(fits.outside === 0 && fits.nodes > 0, `${id}: the graph fits the panel`)} (${fits.nodes} nodes drawn, ${fits.outside} outside)`);
      say(`at the end: ${last.store.nodes} nodes and ${last.store.rels} relationships stored; drawn: ${last.drawn.entities} entities, ${last.drawn.memories} memories (${last.drawn.superseded} replaced), ${last.drawn.messages} messages, ${last.drawn.sessions} sessions; ${last.cards} tool cards in the conversation`);
    }

    say('', '## the buttons');
    await page.click('[data-testid="scenarios"] button[data-id="team"]');
    await page.waitForFunction(() => document.body.dataset.scenario === 'team' && document.body.dataset.cursor === '0');
    say(`switching conversation empties the memory: ${check((await state()).store.nodes === 0, 'a switch empties the memory')}`);
    const nextText = await page.textContent('#next-text');
    await page.click('[data-testid="next"]');
    await idle();
    const first = { ...(await page.evaluate(() => ({
      user: document.querySelector('#transcript .msg.user')?.textContent,
      tool: document.querySelector('#transcript .tool .tool-name')?.textContent,
      sum: document.querySelector('#transcript .tool .tool-sum')?.textContent,
    }))), reply: await page.evaluate(LAST_REPLY) };
    say(`the next-message button sends ${JSON.stringify(nextText)}: ${check(first.user === nextText && first.tool === 'remember', 'the next-message button runs a turn')}`);
    say(`  the card: ${first.tool}: ${first.sum}`);
    say(`  the reply: ${first.reply}`);
    await page.click('[data-testid="play"]');
    await page.waitForFunction((n) => document.body.dataset.cursor === String(n) && document.body.dataset.busy === '0', node.turns.team.length, { timeout: 60000 });
    const done = await page.evaluate(() => ({ next: /** @type {HTMLElement} */ (document.querySelector('#next')).hidden, chips: [...document.querySelectorAll('#chips button')].map((b) => b.textContent), caption: document.querySelector('#caption-text')?.textContent }));
    say(`Play runs the rest: ${check(done.next && done.chips.length === 4, 'Play runs to the end and offers the chips')}; the caption: ${done.caption}`);
    say(`then the page offers: ${done.chips.join(' | ')}`);
    await page.click('#transcript .msg.agent:last-of-type .cite >> nth=0');
    const one = (await state()).drawn.selectedMemories;
    say(`clicking a citation selects that memory alone: ${check(one.length === 1, 'a citation lights its memory')} (${one.join(', ')})`);

    say('', '## typed turns (no script: web/agent.js freeTurn)');
    /** Type a message and send it; the last tool card, as the page shows it. @param {string} text */
    const type = async (text) => {
      await page.fill('[data-testid="input"]', text);
      await page.click('[data-testid="send"]');
      await page.waitForFunction((t) => document.body.dataset.busy === '0' && [...document.querySelectorAll('#transcript .msg.user')].at(-1)?.textContent === t, text);
      const got = await page.evaluate(() => {
        const card = [...document.querySelectorAll('#transcript .tool')].at(-1);
        return {
          tool: card?.querySelector('.tool-name')?.textContent,
          sum: card?.querySelector('.tool-sum')?.textContent,
          how: [...(card?.querySelectorAll('.tool-rows .how') ?? [])].map((e) => e.textContent),
        };
      });
      const lit = (await state()).drawn.selected;
      say(`${JSON.stringify(text)}`, `  ${got.tool}: ${got.sum}`);
      if (got.tool === 'recall' && got.how.length) say(`  each row's badge: ${got.how.join(' | ')}`);
      say(`  reply: ${await page.evaluate(LAST_REPLY)}`, `  selected in NVL: ${lit.nodes} nodes, ${lit.rels} relationships`);
      return got;
    };
    // these four have their vectors in data/embeddings.json (they are the suggestions the page offers)
    await type('Who owns the payments service?');
    await type('Dana is on holiday in August');
    const leave = await type('Who is on leave this summer?');
    say(`  a question that shares no word with the note finds it by meaning: ${check(leave.how.slice(0, 2).every((h) => /^meaning 0\.\d\d$/.test(h ?? '')), 'a typed question finds the note by meaning')}`);
    await type('How are Priya and Dana connected?');
    const typed = await state();
    say(`the note is in the store and drawn: ${check(typed.drawn.memories === 8, 'a typed note is stored and drawn')} (${typed.drawn.memories} memories)`);
    // and two the page has no vector for: with the model in the tab off (?test=1), words are all there is
    say('', '## typed turns without a vector (the model in the tab is off)');
    await type('The office moves in spring');
    const words = await type('When does the office move?');
    const off = await state();
    say(`the note is stored without a vector and found by its words: ${check(off.embed === 'off' && off.drawn.memories === 9 && words.how.join() === 'words' && /no vector/.test(words.sum ?? ''), 'a note without a vector is found by its words')} (${off.drawn.memories} memories; the model in the tab: ${off.embed})`);

    say('', '## What it knows');
    await page.click('[data-testid="tab-ledger"]');
    const ledger = await page.$$eval('[data-testid="ledger"] .ent', (es) => es.map((e) => `${e.querySelector('.ent-name')?.textContent}: ${e.querySelectorAll('.mem:not(.old)').length} current, ${e.querySelectorAll('.mem.old').length} replaced`));
    for (const l of ledger) say(l);
    check(ledger.length === 9 && ledger[8].startsWith('Not linked: 1 current'), 'the list has every entity, and the note that names none');

    say('', '## Under the hood');
    await page.click('[data-testid="tab-hood"]');
    say(`statements listed: ${await page.$$eval('[data-testid="calls"] li', (l) => l.length)} (the count on the tab: ${await page.textContent('#calls-count')})`);
    for (const [label, cypher] of [
      ['a read', 'MATCH (now:Memory)-[:SUPERSEDES]->(was:Memory) RETURN was.text AS was, now.text AS now, now.rationale AS because'],
      ['a memory without its kind', "CREATE (:Memory {id: 'oops', text: 'no kind'})"],
      ['an edge between two entities', 'MATCH (a:Entity), (b:Entity) WHERE a <> b WITH a, b ORDER BY a.key, b.key LIMIT 1 CREATE (a)-[:ABOUT]->(b)'],
      ['a result with paths', "MATCH p = (:Entity {key: 'dana'})<-[:ABOUT]-(:Memory)-[:ABOUT]->(:Entity) RETURN p"],
    ]) {
      await page.fill('[data-testid="cypher"]', cypher);
      const before = await page.evaluate(() => /** @type {any} */ (window).ex03.state().calls);
      await page.click('[data-testid="run"]');
      await page.waitForFunction((n) => /** @type {any} */ (window).ex03.state().calls > n, before);
      await page.waitForTimeout(100);
      const got = await page.$eval('[data-testid="result"]', (el) => ({
        state: /** @type {HTMLElement} */ (el).dataset.state,
        error: el.querySelector('.result-error')?.textContent?.split('\n')[0].replace(/`constraint_[0-9a-f]+`/g, '`constraint_<generated>`'),
        meta: el.querySelector('.result-meta')?.textContent,
        rows: [...el.querySelectorAll('table.rows tr')].slice(1).map((tr) => [...tr.children].map((td) => td.textContent).join(' | ')),
      }));
      say(`${label}: ${cypher}`);
      say(got.state === 'error' ? `  refused: ${got.error}` : `  ${got.meta}`);
      for (const r of got.rows) say(`    ${r.length > 200 ? `${r.slice(0, 200)}…` : r}`);
    }
    const afterConsole = await state();
    say(`the refused writes left the store as it was: ${check(afterConsole.store.nodes === off.store.nodes && afterConsole.store.rels === off.store.rels, 'refused writes change nothing')} (${afterConsole.store.nodes} nodes, ${afterConsole.store.rels} relationships)`);
    await page.click('[data-testid="tab-graph"]');
    const shown = { strong: (await state()).drawn.selected.nodes, caption: await page.textContent('#caption-text') };
    say(`the paths in the last result are selected in the graph: ${check(shown.strong === 3, 'a console result with paths is highlighted')} (${shown.strong} nodes; "${shown.caption}")`);

    say('', '## toggles');
    const before = await state();
    await page.check('[data-testid="provenance"]');
    const prov = await state();
    say(`"messages and sessions" draws the provenance: ${check(prov.drawn.messages === 6 && prov.drawn.sessions === 3 && before.drawn.messages === 0, 'the provenance toggle')} (${prov.drawn.messages} messages, ${prov.drawn.sessions} sessions, where there were ${before.drawn.messages})`);
    await page.click('#theme');
    const theme = await page.evaluate(() => ({ attr: document.documentElement.dataset.theme, keys: Object.keys(localStorage) }));
    say(`the theme button sets the theme (${theme.attr}) and the page's only storage key: ${theme.keys.join(', ')}: ${check(theme.keys.length === 1 && theme.keys[0].startsWith('ex03.'), 'storage keys carry the ex03 prefix')}`);
    const rethemed = await state();
    say(`NVL redraws in the new theme and keeps the graph: ${check(rethemed.drawn.memories === prov.drawn.memories && rethemed.drawn.messages === prov.drawn.messages, 'the graph survives a theme change')} (${rethemed.drawn.entities} entities, ${rethemed.drawn.memories} memories, ${rethemed.drawn.messages} messages)`);
    await page.click('[data-testid="restart"]');
    await page.waitForFunction(() => document.body.dataset.cursor === '0' && /** @type {any} */ (window).ex03.state().store.nodes === 0);
    const restarted = await page.evaluate(() => ({ intro: !!document.querySelector('#transcript .intro'), nodes: /** @type {any} */ (window).ex03.state().drawn.entities + /** @type {any} */ (window).ex03.state().drawn.memories, next: document.querySelector('#next-text')?.textContent }));
    say(`Restart empties the memory and the conversation: ${check(restarted.intro && restarted.nodes === 0, 'Restart')}; the next message is again ${JSON.stringify(restarted.next)}`);

    // ---- the Ontology tab: the model as its document says it, against what the Node section found ----
    say('', '## Ontology');
    const want = node.ontology;
    const same = (/** @type {any} */ a, /** @type {any} */ b) => JSON.stringify(a) === JSON.stringify(b);
    const onto = () => page.evaluate(() => /** @type {any} */ (window).ex03.ontology.state());
    /** The team conversation to the end of its script: the store the Node section held the document against. */
    const replay = async () => {
      await page.evaluate(() => /** @type {any} */ (window).ex03.playAll());
      await page.waitForFunction((n) => document.body.dataset.cursor === String(n) && document.body.dataset.busy === '0', node.turns.team.length, { timeout: 60000 });
    };
    await replay();
    await page.click('[data-testid="tab-ontology"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex03.ontology.state().drawn?.labels > 0);
    let o = await onto();
    say(`the tab says the engine enforces what the document declares: ${check(o.engineAgrees === true && ((await page.textContent('[data-testid="onto-status"]')) ?? '').startsWith('✓'), 'the derived graph type is the engine\'s')}`);
    say(`NVL holds the picture: ${o.drawn.labels} labels (${o.drawn.captions.join(', ')}) and ${o.drawn.types} relationship types, on ${o.drawn.canvases} canvases: ${check(o.drawn.labels === want.picture.nodes && o.drawn.types === want.picture.rels && o.drawn.canvases > 0, 'the picture holds the labels and relationship types')}`);
    const opened = [];
    let inside = 0;
    for (const nid of Object.keys(want.picture.opened)) {
      await page.evaluate((k) => /** @type {any} */ (window).ex03.ontology.select(k), `node:${nid}`);
      // NVL places the new nodes on its next frame
      await page.waitForFunction((n) => { const d = /** @type {any} */ (window).ex03.ontology.state().drawn; return d.labels + d.properties === n && d.outside === 0; }, want.picture.opened[nid], { timeout: 5000 }).catch(() => {});
      const s = (await onto()).drawn;
      opened.push(`${nid} ${s.properties}`);
      if (s.labels + s.properties === want.picture.opened[nid] && s.lines === s.properties && s.outside === 0 && same(s.selected, [`node:${nid}`])) inside++;
    }
    say(`opening a label draws its properties around it, selects it, and keeps the whole picture in the panel: ${check(inside === opened.length, 'a label opens')} (${opened.join(', ')})`);
    const tally = Object.entries(want.tally).filter(([k]) => k.startsWith('node:')).map(([, n]) => n);
    const counts = (await page.textContent('[data-testid="onto-counts"]')) ?? '';
    say(`${counts} ${check(same((counts.match(/\d+/g) ?? []).map(Number), tally), 'the counts under the picture are the store\'s')}`);

    say('', '### search');
    for (const text of ['decision', 'replaces', 'required date', 'kubernetes']) {
      await page.fill('[data-testid="onto-q"]', text);
      o = await onto();
      const shown = await page.$$eval('[data-testid="onto-results"] li', (ls) => ls.map((l) => `${l.querySelector('.onto-title')?.textContent} (${l.querySelector('.onto-where')?.textContent})`));
      say(`${JSON.stringify(text)}: ${(await page.textContent('[data-testid="onto-hits"]'))}, as the Node section found: ${check(same(o.hits, want.searches[text]) && shown.length === o.hits.length, `the search for ${text}`)}; dimmed in the picture: ${o.drawn.disabled} of ${o.drawn.labels + o.drawn.properties}`);
      if (shown.length) say(`  ${shown.slice(0, 4).join(' | ')}`);
    }
    await page.fill('[data-testid="onto-q"]', 'decision');
    await page.click('[data-testid="onto-results"] li >> nth=1');
    const detail = await page.$eval('[data-testid="onto-detail"]', (el) => ({
      key: /** @type {HTMLElement} */ (el).dataset.key,
      title: el.querySelector('h3')?.textContent,
      terms: [...el.querySelectorAll('dl > dt')].map((dt) => `${dt.textContent}: ${[...(dt.nextElementSibling?.querySelectorAll('li') ?? [])].map((li) => li.textContent).join(' / ') || dt.nextElementSibling?.textContent}`),
    }));
    o = await onto();
    say(`clicking the second result opens it: ${detail.title}: ${check(detail.key === want.searches.decision[1] && o.selected === detail.key && same(o.drawn.selected, [detail.key]), 'a search result opens its part')}`);
    for (const t of detail.terms) say(`  ${t.length > 150 ? `${t.slice(0, 150)}…` : t}`);
    await page.fill('[data-testid="onto-q"]', '');
    say(`an empty search lights everything again: ${check((await onto()).drawn.disabled === 0, 'clearing the search')}`);

    say('', '### from the model to the store, and back');
    await page.evaluate(() => /** @type {any} */ (window).ex03.ontology.select('relationship:supersedes'));
    await page.click('[data-testid="onto-show"]');
    const lit = await state();
    say(`"show in Memory" on SUPERSEDES lights its ${want.tally['relationship:supersedes']} stored: ${check(lit.drawn.selected.rels === want.tally['relationship:supersedes'] && lit.drawn.selected.nodes === 2 * want.tally['relationship:supersedes'], 'show in Memory')} (${lit.drawn.selected.nodes} nodes, ${lit.drawn.selected.rels} relationship; "${await page.textContent('#caption-text')}")`);
    // click a node in the Memory tab's graph: its inspector links to what the model says of its label
    await page.waitForTimeout(1200);
    const target = await page.evaluate(() => {
      const v = /** @type {any} */ (window).ex03.view();
      const box = /** @type {HTMLElement} */ (document.querySelector('#graph .nvl')).getBoundingClientRect();
      const n = v.nodes.find((/** @type {any} */ x) => x.client.x > 40 && x.client.y > 40 && x.client.x < v.width - 40 && x.client.y < v.height - 40);
      return n ? { x: box.left + n.client.x, y: box.top + n.client.y } : null;
    });
    if (target) await page.mouse.click(target.x, target.y);
    const link = page.locator('[data-testid="insp-model"]');
    const linkText = (await link.count()) ? await link.textContent() : null;
    if (linkText) await link.click();
    o = await onto();
    const label = /^what the model says of a (Session|Message|Entity|Memory)$/.exec(linkText ?? '')?.[1];
    say(`clicking a node in the Memory tab, its inspector links to what the model says of its label, and the link opens that label here: ${check(!!label && o.selected === `node:${label.toLowerCase()}` && (await page.getAttribute('[data-testid="tab-ontology"]', 'aria-selected')) === 'true', 'the inspector\'s link to the model')}`);

    say('', '### the rules the engine does not enforce');
    /** Click "Check the store" and wait for a fresh verdict. */
    const audit = async () => {
      await page.click('[data-testid="onto-check"]');
      await page.waitForFunction(() => { const s = /** @type {any} */ (window).ex03.ontology.state(); return s.audit && !s.stale && document.body.dataset.busy === '0'; });
      return (await onto()).audit;
    };
    say(`before a check: ${await page.textContent('[data-testid="onto-check-note"]')}`);
    const held = await audit();
    say(`the button runs every rule: ${await page.textContent('[data-testid="onto-check-note"]')}: ${check(same(held, want.audit) && held.every((/** @type {any} */ r) => r.violations.length === 0), 'the page\'s check equals Node\'s')} (${held.length} rules, as the Node section judged them)`);
    for (const [i, b] of want.breaks.entries()) {
      if (i > 0) {
        await page.click('[data-testid="restart"]');
        await page.waitForFunction(() => document.body.dataset.cursor === '0' && /** @type {any} */ (window).ex03.state().store.nodes === 0);
        await replay();
      }
      await page.evaluate((q) => /** @type {any} */ (window).ex03.query(q), b.statement);
      const stale = i === 0 ? (await onto()).stale : null;
      const got = (await audit()).filter((/** @type {any} */ r) => r.violations.length);
      say(`${b.what}: ${b.statement}`);
      if (stale !== null) say(`  the earlier verdict is marked as of another store: ${check(stale === true, 'a write makes the verdict stale')}`);
      say(`  ${await page.textContent('[data-testid="onto-check-note"]')}: ${check(same(got, b.broken), `the page finds what ${b.what} breaks`)}`);
      for (const r of got) say(`    ${r.id}: ${r.violations.join('; ')}`);
    }
    const marks = await page.$$eval('[data-testid="onto-rules"] .onto-rule', (ls) => ({ held: ls.filter((l) => l.classList.contains('held')).length, broken: ls.filter((l) => l.classList.contains('broken')).map((l) => `${/** @type {HTMLElement} */ (l).dataset.rule}: ${[...l.querySelectorAll('.onto-violations li')].map((x) => x.textContent).join('; ')}`) }));
    say(`the list shows it: ${marks.held} rules held, ${marks.broken.length} broken (${marks.broken.join(' | ')})`);

    say('', '### the questions the document lists');
    await page.click('[data-testid="restart"]');
    await page.waitForFunction(() => document.body.dataset.cursor === '0' && /** @type {any} */ (window).ex03.state().store.nodes === 0);
    await replay();
    let answered = 0;
    for (const q of want.questions) {
      await page.click(`[data-testid="onto-questions"] [data-question="${q.id}"]`);
      await page.waitForFunction((id) => /** @type {any} */ (window).ex03.ontology.state().answer?.id === id && document.body.dataset.busy === '0', q.id);
      const a = (await onto()).answer;
      const rows = await page.$$eval('[data-testid="onto-answer"] table.rows tr', (trs) => Math.max(0, trs.length - 1));
      if (same(a.params, q.params) && same(a.rows, q.rows) && rows === q.rows.length && !a.error) answered++;
      else process.stderr.write(`drive.mjs: the question ${q.id} differs from the Node section\n`);
    }
    say(`clicking each question runs it with the parameters and rows the Node section got: ${check(answered === want.questions.length, 'the page\'s answers equal Node\'s')} (${answered} of ${want.questions.length})`);
    await page.click('[data-testid="onto-questions"] [data-question="current-beliefs"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex03.ontology.state().answer?.id === 'current-beliefs' && document.body.dataset.busy === '0');
    await page.selectOption('[data-testid="onto-answer"] select[data-param="entity"]', 'tomas');
    await page.waitForFunction(() => /** @type {any} */ (window).ex03.ontology.state().answer?.params.entity === 'tomas' && document.body.dataset.busy === '0');
    const tomas = await page.$$eval('[data-testid="onto-answer"] table.rows tr', (trs) => trs.slice(1).map((tr) => [...tr.children].map((td) => td.textContent).join(' | ')));
    say(`picking another value asks again: $entity = tomas: ${check(tomas.length === 2, 'a parameter can be changed')}`);
    for (const r of tomas) say(`  ${r}`);
    await page.click('[data-testid="tab-hood"]');
    const logged = await page.$$eval('[data-testid="calls"] li .t', (ts) => ({ ask: ts.filter((t) => t.textContent === 'ask').length, check: ts.filter((t) => t.textContent === 'check').length, write: ts.filter((t) => t.classList.contains('write') && ['ask', 'check'].includes(t.textContent ?? '')).length }));
    say(`its statements are logged under the hood, as reads: ${check(logged.ask === want.questions.length + 2 && logged.check === 0 && logged.write === 0, 'the tab\'s statements are logged')} (${logged.ask} ask since the restart)`);
    await page.click('[data-testid="tab-ontology"]');
    await page.evaluate(() => /** @type {any} */ (window).ex03.ontology.select('node:memory'));
    await page.click('#theme');
    await page.waitForFunction(() => { const d = /** @type {any} */ (window).ex03.ontology.state().drawn; return d.properties === 11 && d.outside === 0; }, null, { timeout: 5000 }).catch(() => {});
    o = await onto();
    say(`NVL redraws the picture in the other theme and keeps it: ${check(o.drawn.labels === want.picture.nodes && o.drawn.types === want.picture.rels && o.drawn.outside === 0, 'the picture survives a theme change')} (${o.drawn.labels} labels, ${o.drawn.properties} properties, ${o.drawn.types} relationship types)`);

    // ---- Ask in English: the model's recorded replies, against what the Node section found ----
    say('', '## Ask in English (web/ask.js; ?test=1 answers from the recorded replies, data/nl-canned.json)');
    const nl = node.nl;
    const masked = (/** @type {any} */ v) => JSON.stringify(v).replace(/`constraint_[0-9a-f]+`/g, '`constraint_<generated>`');
    const asking = () => page.evaluate(() => /** @type {any} */ (window).ex03.ask.state());
    const outcome = () => page.evaluate(() => /** @type {HTMLElement} */ (document.querySelector('#ask')).dataset.outcome);
    const status = async () => ((await page.textContent('[data-testid="ask-status"]')) ?? '').replace(/\s+/g, ' ').trim();
    /** Wait for the block to settle on one of these outcomes. @param {...string} outcomes */
    const settled = (...outcomes) => page.waitForFunction((want) => document.body.dataset.busy === '0' && want.includes(/** @type {HTMLElement} */ (document.querySelector('#ask')).dataset.outcome ?? ''), outcomes, { timeout: 30000 });
    /** In the page: one request in one mode, through the code the chips call. */
    const ASK = async (/** @type {{text: string, mode: string}} */ { text, mode }) => {
      const a = /** @type {any} */ (window).ex03.ask;
      a.setAllow({ changes: mode !== 'read', deleting: mode === 'read-write-delete' });
      const r = await a.ask(text);
      return r && { outcome: r.outcome, exact: r.source?.exact, verdict: r.source?.verdict, rows: r.rows ?? null, problems: r.check?.problems ?? [], changes: r.check?.changes ?? null, stored: r.check?.stored ?? null,
        reply: r.reply ?? '', shown: a.state().shown, box: /** @type {HTMLTextAreaElement} */ (document.querySelector('[data-testid="cypher"]')).value };
    };
    const flat = (/** @type {string} */ t) => String(t ?? '').replace(/\s+/g, ' ').trim();
    /** Reads the checks stopped, and how many of them the block showed read-only while the console's box kept what it had. */
    const stoppedReads = { seen: 0, shownOnly: 0 };
    const outcomeOf = (/** @type {any} */ w) => (w.path === 'declined' ? 'declined' : w.path === 'read' ? (w.verdict === 'refused' ? 'read-refused' : 'read-ran') : w.verdict === 'refused' ? 'preview-refused' : 'preview');
    await page.click('[data-testid="tab-hood"]');
    let a = await asking();
    say(`the block is there, answering from the recordings, with both switches off: ${check(a.mode === 'canned' && a.source === 'recorded' && a.told === 'read' && !a.allow.changes && !a.allow.deleting && await page.isVisible('[data-testid="ask"]'), 'the Ask block in canned mode')} (${await page.textContent('[data-testid="ask-told"]')})`);
    for (const id of SCENARIOS) {
      // each conversation played to its end, and nothing else written: the store the recordings were made on
      await page.click(`[data-testid="scenarios"] button[data-id="${id}"]`);
      await page.waitForFunction((want) => document.body.dataset.scenario === want && document.body.dataset.cursor === '0' && document.body.dataset.busy === '0', id);
      await page.evaluate(() => /** @type {any} */ (window).ex03.playAll());
      await page.waitForFunction((n) => document.body.dataset.cursor === String(n) && document.body.dataset.busy === '0', node.turns[id].length, { timeout: 60000 });
      const want = nl.scenarios[id];
      let sameAsNode = 0;
      /** @type {Record<string, number>} */ const by = {};
      for (const w of want) {
        const got = await page.evaluate(ASK, { text: w.text, mode: w.mode });
        const ok = !!got && got.outcome === outcomeOf(w) && got.exact === true && got.verdict === w.verdict && masked(got.problems) === masked(w.problems)
          && masked(got.changes) === masked(w.changes) && (w.rows === null || got.rows === w.rows) && masked(got.stored) === masked(w.stored);
        if (ok) sameAsNode++; else process.stderr.write(`drive.mjs: ${w.id} (${w.mode}) differs from the Node section: ${JSON.stringify(got).slice(0, 300)}\n`);
        if (got?.outcome === 'read-refused') {
          stoppedReads.seen++;
          if (got.shown?.ok === 'false' && flat(got.shown.statement) === flat(got.reply) && flat(got.box) !== flat(got.reply)) stoppedReads.shownOnly++;
        }
        by[got?.outcome ?? 'nothing'] = (by[got?.outcome ?? 'nothing'] ?? 0) + 1;
      }
      a = await asking();
      const chips = await page.$$eval('[data-testid="ask-chips"] button', (bs) => bs.length);
      say(`${id}: ${chips} sample requests as chips; each in three modes, the reply's prompt is the page's own, and what the page makes of it is what the Node section made: ${check(sameAsNode === want.length && chips === a.samples.length && chips * 3 === want.length, `${id}: the page's handling of the recorded replies equals Node's`)} (${sameAsNode} of ${want.length}: ${Object.keys(by).sort().map((k) => `${by[k]} ${k}`).join(', ')})`);
    }
    say(`a read the checks stop is shown in the block, read-only, with what stopped it, and never put in the console's box, which runs what it holds unchecked: ${check(stoppedReads.seen > 0 && stoppedReads.shownOnly === stoppedReads.seen, 'a refused statement stays out of the console\'s box')} (${stoppedReads.shownOnly} of ${stoppedReads.seen})`);

    // the block as a visitor uses it, on the team store after its scripted turns
    say('', '### as a visitor uses it (the team store after its scripted turns)');
    await page.click('[data-testid="scenarios"] button[data-id="team"]');
    await page.waitForFunction(() => document.body.dataset.scenario === 'team' && document.body.dataset.cursor === '0' && document.body.dataset.busy === '0');
    await replay();
    await page.click('[data-testid="tab-hood"]');
    const pristine = await state();
    for (const [kind, label] of [['read', 'questions'], ['write', 'changes'], ['refusal', 'to be declined']]) {
      say(`${label}: ${(await asking()).samples.filter((/** @type {any} */ x) => x.kind === kind).map((/** @type {any} */ x) => x.text).join(' | ')}`);
    }
    const chip = (/** @type {string} */ id) => page.click(`[data-testid="ask-chips"] button[data-sample="${id}"]`);
    await chip('team-q1');
    await settled('read-ran');
    say(`a question's chip: ${await status()}`);
    say(`  the statement is in the box and ran there: ${JSON.stringify((await page.inputValue('[data-testid="cypher"]')).replace(/\s+/g, ' '))}; ${await page.textContent('[data-testid="result"] .result-meta')}: ${check((await page.$$eval('[data-testid="result"] table.rows tr', (trs) => trs.length - 1)) === 1, 'a recorded read runs in the console')}`);
    await page.fill('[data-testid="ask-input"]', 'Who is on call this week?');
    await page.click('[data-testid="ask-send"]');
    await settled('unknown');
    say(`a request that is no sample: ${await status()}`);
    await chip(nl.apply.sample);
    await settled('declined');
    say(`a change's chip, with "Allow changes" off: ${await status()}`);
    await page.check('[data-testid="ask-changes"]');
    say(`"Allow changes" on: ${await page.textContent('[data-testid="ask-told"]')}; "Allow deleting" can now be ticked: ${check(await page.isEnabled('[data-testid="ask-deleting"]'), 'the second switch follows the first')}`);
    await chip(nl.apply.sample);
    await settled('preview');
    /** The preview as the page shows it. */
    const preview = () => page.$eval('[data-testid="ask-preview"]', (el) => ({
      head: el.querySelector('.ask-preview-head')?.textContent,
      lists: Object.fromEntries([...el.querySelectorAll('.ask-list')].map((b) => [/** @type {HTMLElement} */ (b).dataset.list, [...b.querySelectorAll('li:not(.dim)')].map((li) => li.textContent)])),
      checks: [...el.querySelectorAll('.ask-checks > li')].map((li) => `${/** @type {HTMLElement} */ (li).dataset.check} ${li.querySelector('.ask-mark')?.textContent}`).join(' '),
      apply: { text: el.querySelector('[data-testid="ask-apply"]')?.textContent, disabled: /** @type {HTMLButtonElement} */ (el.querySelector('[data-testid="ask-apply"]')).disabled },
    }));
    let pv = await preview();
    say(`then its chip shows a preview: ${pv.head}`);
    say(`  it would add ${pv.lists.added.length}, change ${pv.lists.changed.length}, remove ${pv.lists.removed.length}, as the Node section's dry run said: ${check(same(pv.lists, nl.apply.changes), 'the preview lists the dry run\'s changes')}; the store is as it was: ${check(same((await state()).store, pristine.store), 'a preview changes nothing')}`);
    for (const l of pv.lists.added) say(`    + ${l}`);
    say(`  the checks: ${pv.checks}; Apply is offered: ${check(!pv.apply.disabled && pv.apply.text === 'Apply', 'Apply is offered for a change that passes')}`);
    await page.click('[data-testid="ask-apply"]');
    await settled('applied', 'not-applied');
    const applied = await state();
    say(`Apply: ${await status()}`);
    say(`  the store holds what the Node section's did after the same change: ${check(applied.store.nodes === nl.apply.nodes && applied.store.rels === nl.apply.rels, 'the applied change is the dry run\'s')} (${applied.store.nodes} nodes, ${applied.store.rels} relationships; ${applied.drawn.memories} memories drawn)`);
    a = await asking();
    say(`  Undo last change is offered: ${check(a.log.undo.can && await page.isEnabled('[data-testid="ask-undo"]'), 'Undo is offered after an applied change')} (${await page.textContent('[data-testid="ask-undo-note"]')})`);
    const refusedId = nl.scenarios.team.find((/** @type {any} */ w) => w.path === 'change' && w.verdict === 'refused').id;
    const correction = nl.scenarios.team.find((/** @type {any} */ w) => w.path === 'change' && w.verdict === 'right' && w.stored?.replaces.length);
    await chip(refusedId);
    await settled('preview-refused');
    pv = await preview();
    say(`a change the checks stop (${refusedId}): ${pv.head}`);
    say(`  the checks: ${pv.checks}; Apply is withheld: ${check(pv.apply.disabled, 'Apply is withheld for a change that does not pass')}`);
    for (const l of await page.$$eval('[data-testid="ask-preview"] .ask-checks .ask-problems li', (ls) => ls.map((li) => li.textContent))) say(`    ${l}`);
    say(`  ${await status()}`);
    await page.click('[data-testid="ask-undo"]');
    await settled('undone', 'not-undone');
    const undone = await state();
    say(`Undo last change: ${await status()}`);
    say(`  the store is the one before the change: ${check(same(undone.store, pristine.store) && same(undone.stored, pristine.stored) && undone.drawn.memories === pristine.drawn.memories, 'Undo restores the store')} (${undone.store.nodes} nodes, ${undone.store.rels} relationships)`);
    // a statement the engine refuses changes nothing and still spends engine ids (M10): it is in the log, so the copy stays the store
    await chip(nl.apply.sample);
    await settled('preview');
    await page.click('#samples button:has-text("A malformed memory (refused)")');
    await page.click('[data-testid="run"]');
    await page.waitForFunction(() => /** @type {HTMLElement} */ (document.querySelector('[data-testid="result"]')).dataset.state === 'error' && document.body.dataset.busy === '0');
    pv = await preview();
    say(`the same note previewed, then the console's own sample "A malformed memory (refused)": the store did not change, and the preview is no longer offered as it stands (${JSON.stringify(pv.apply.text)}): ${check(pv.apply.text === 'Check again' && same((await state()).store, pristine.store), 'a refused console statement makes a preview stale')}`);
    await page.click('[data-testid="ask-apply"]');
    await settled('preview', 'preview-refused');
    await page.click('[data-testid="ask-apply"]');
    await settled('applied', 'applied-differently', 'not-applied');
    a = await asking();
    say(`  checked again and applied: ${await outcome()}; the store holds what the Node section's did: ${check((await outcome()) === 'applied' && (await state()).store.nodes === nl.apply.nodes && (await state()).store.rels === nl.apply.rels, 'a change applied after a refused console statement')}; Undo is offered: ${check(a.log.undo.can, 'Undo is offered after a refused console statement')}`);
    await chip(correction.id);
    await settled('preview', 'preview-refused');
    say(`  another change can still be tried on a copy (${correction.id}): ${check((await outcome()) === 'preview', 'the copy is still the store after a refused console statement')}`);
    await page.click('[data-testid="ask-discard"]');
    await page.click('[data-testid="ask-undo"]');
    await settled('undone', 'not-undone');
    const undoneAgain = await state();
    say(`  Undo last change: ${await status()}`);
    say(`  the store is again the one before the change: ${check((await outcome()) === 'undone' && same(undoneAgain.store, pristine.store) && same(undoneAgain.stored, pristine.stored), 'Undo works after a refused console statement')}`);
    // a preview goes stale when something else writes to the store before it is applied
    await chip(correction.id);
    await settled('preview');
    await page.evaluate(() => /** @type {any} */ (window).ex03.send('The office moves in spring'));
    pv = await preview();
    say(`a correction previewed (${correction.id}), then a note typed in the chat before it is applied: the button now says ${JSON.stringify(pv.apply.text)}: ${check(pv.apply.text === 'Check again' && (await asking()).pending.stale === true, 'a preview goes stale')}`);
    await page.click('[data-testid="ask-apply"]');
    await settled('preview', 'preview-refused');
    pv = await preview();
    say(`  checked again, it takes the conversation's next number: ${pv.lists.added.find((/** @type {string} */ l) => l.startsWith('Memory '))?.split(':')[0]}; ${pv.lists.changed.length} changes to the memory it replaces: ${check(pv.apply.text === 'Apply' && !pv.apply.disabled && pv.lists.changed.length === 2, 'a stale preview is made again')}`);
    await page.click('[data-testid="ask-apply"]');
    await settled('applied', 'not-applied');
    say(`  Apply: ${await status()}`);
    // undo is for the last change, when that change came from here
    await page.evaluate(() => /** @type {any} */ (window).ex03.query("MATCH (e:Entity {key: 'lisbon'}) SET e.kind = 'city'"));
    a = await asking();
    say(`after a write from the console, Undo last change is withheld: ${check(!a.log.undo.can && await page.isDisabled('[data-testid="ask-undo"]'), 'Undo is withheld after a console write')} (${await page.textContent('[data-testid="ask-undo-note"]')})`);
    await page.check('[data-testid="ask-deleting"]');
    const removal = nl.scenarios.team.find((/** @type {any} */ w) => w.mode === 'read-write-delete' && w.changes?.removed.length);
    await chip(removal.id);
    await settled('preview', 'preview-refused');
    pv = await preview();
    say(`"Allow deleting" on (${await page.textContent('[data-testid="ask-told"]')}), a delete's chip (${removal.id}): it would remove ${pv.lists.removed.length}; ${pv.checks}`);
    await page.click('[data-testid="ask-apply"]');
    await settled('applied', 'not-applied');
    const afterDelete = await state();
    say(`  Apply: ${await status()}`);
    say(`  the memory, its message and the entity nothing else mentioned are gone: ${check(afterDelete.stored.memories === 8 && afterDelete.stored.messages === 5 && afterDelete.stored.entities === 8, 'a delete is applied')} (${afterDelete.stored.memories} memories, ${afterDelete.stored.messages} messages, ${afterDelete.stored.entities} entities stored)`);
    const askLogged = await page.$$eval('[data-testid="calls"] li .t', (ts) => ['dry run', 'apply', 'vector', 'undo'].map((t) => `${ts.filter((x) => x.textContent === t).length} ${t}`).join(', '));
    say(`under the hood, since the conversation was replayed: ${askLogged}`);

    // the other two modes, each in a page of its own
    say('', '### ?nl=off, and ?nl=live where the model cannot run and where it is offered');
    const other = await ctx.newPage();
    other.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
    other.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    await other.goto(`${base}?scenario=team&test=1&nl=off`);
    await ready(other);
    await other.click('[data-testid="tab-hood"]');
    const nlOff = await other.evaluate(async () => { const ex = /** @type {any} */ (window).ex03; const r = await ex.query('RETURN 1 AS one'); return { ask: ex.ask, visible: !(/** @type {HTMLElement} */ (document.querySelector('#ask')).hidden), rows: r.rows.length }; });
    say(`?nl=off: no block, and the console as before: ${check(nlOff.ask === null && !nlOff.visible && nlOff.rows === 1, '?nl=off removes the block')}`);
    await other.goto(`${base}?scenario=team&test=1&nl=live`);
    await ready(other);
    await other.evaluate(() => /** @type {any} */ (window).ex03.ask.ready);
    const pinned = await other.evaluate(() => ({ s: /** @type {any} */ (window).ex03.ask.state(), about: document.querySelector('#ask .note')?.textContent ?? '' }));
    say(`?nl=live, which is what a page without ?test=1 chooses (ADR-0028), in this browser (no WebGPU with 16-bit shaders: L3): the block says it cannot run the model here, and the recordings stand in: ${check(pinned.s.live.status === 'unavailable' && /This browser cannot run it: /.test(pinned.about) && pinned.s.source === 'recorded' && pinned.s.samples.length > 0, '?nl=live degrades without WebGPU')}`);
    await other.goto(`${base}?scenario=team&test=1&nl=live&nl-model=models%2Fnone%2F`);
    await ready(other);
    await other.evaluate(() => /** @type {any} */ (window).ex03.ask.ready);
    const nogpu = await other.evaluate(() => ({ s: /** @type {any} */ (window).ex03.ask.state(), about: document.querySelector('#ask .note')?.textContent ?? '' }));
    say(`?nl=live with other weights named, in this browser: the same: ${check(nogpu.s.live.status === 'unavailable' && /This browser cannot run it: /.test(nogpu.about) && nogpu.s.source === 'recorded', '?nl=live with weights named degrades without WebGPU')}`);
    await other.goto(`${base}?scenario=team&test=1&nl=live&nl-model=${encodeURIComponent('https://example.com/weights/')}`);
    await ready(other);
    await other.evaluate(() => /** @type {any} */ (window).ex03.ask.ready);
    const foreign = await other.evaluate(() => /** @type {any} */ (window).ex03.ask.state().live.status);
    say(`?nl=live with weights named on another site: they are not loaded: ${check(foreign === 'unpublished', 'development weights come from the page\'s own origin only')}`);
    // a value that is no URL at all must cost nothing but the model
    for (const q of ['&nl-model=http%3A%2F%2F%5B', '&nl=live&nl-model=http%3A%2F%2F%5B']) {
      await other.goto(`${base}?scenario=team&test=1${q}`);
      const booted = await ready(other);
      await other.evaluate(() => /** @type {any} */ (window).ex03.ask?.ready);
      const st = await other.evaluate(() => /** @type {any} */ (window).ex03.ask?.state());
      say(`?${q.slice(1)} (not a URL): the page starts, and answers from the recordings: ${check(booted === '1' && st?.source === 'recorded' && st.samples.length > 0 && (st.mode === 'canned' || st.live.status === 'unpublished'), 'a ?nl-model= that is no URL does not stop the page')}`);
    }
    await other.close();
    // where the model can run it is offered, and until the visitor loads it the recordings answer
    // (ADR-0028): the page is told it has an adapter with 16-bit shaders, and nothing is loaded
    const offer = await ctx.newPage();
    offer.on('console', (m) => { if (m.type() === 'error') problems.push(`console error: ${m.text()}`); });
    offer.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    await offer.addInitScript(() => {
      Object.defineProperty(navigator, 'gpu', { configurable: true, value: { requestAdapter: async () => ({ features: new Set(['shader-f16']), info: { vendor: 'a stand-in adapter', architecture: '', description: '' } }) } });
    });
    await offer.goto(`${base}?scenario=team&test=1&nl=live`);
    await ready(offer);
    await offer.evaluate(async () => { const ex = /** @type {any} */ (window).ex03; await ex.ask.ready; await ex.playAll(); });
    await offer.waitForFunction(() => document.body.dataset.busy === '0');
    await offer.click('[data-testid="tab-hood"]');
    const offered = await offer.evaluate(() => ({ s: /** @type {any} */ (window).ex03.ask.state(), about: document.querySelector('#ask .note')?.textContent ?? '' }));
    const button = (await offer.isVisible('[data-testid="ask-load"]')) ? ((await offer.textContent('[data-testid="ask-load"]')) ?? '') : '';
    say(`?nl=live where the model can run (the page is given an adapter with 16-bit shaders): it is offered and not loaded: ${check(offered.s.live.status === 'idle' && offered.s.source === 'recorded' && /^Load the model \(about \d+ MB, once\)$/.test(button) && /Until it is loaded, the sample requests below are answered from its recorded replies/.test(offered.about), 'the model is offered, and nothing is loaded')} (${button})`);
    const firstRead = (await offer.evaluate(() => /** @type {any} */ (window).ex03.ask.state().samples)).find((/** @type {any} */ x) => x.kind === 'read');
    const fromRecording = await offer.evaluate(async (text) => { const r = await /** @type {any} */ (window).ex03.ask.ask(text); return { outcome: r?.outcome, from: r?.source?.from }; }, firstRead.text);
    const noSample = await offer.evaluate(async () => { const r = await /** @type {any} */ (window).ex03.ask.ask('Who has the most memories about them?'); return { outcome: r?.outcome, said: document.querySelector('[data-testid="ask-status"]')?.textContent ?? '' }; });
    say(`  until it is loaded a sample request is answered from its recording: ${check(fromRecording.outcome === 'read-ran' && fromRecording.from === 'recorded', 'a sample is answered from its recording while the model is only offered')}; a request that is no sample: ${check(noSample.outcome === 'unknown' && /Load it above to ask anything/.test(noSample.said), 'a request that is no sample points to the Load button')}`);
    await offer.close();
    say(`none of this asked the site for WebLLM, which only loading the model does: ${check(!runtimes.has('web-llm'), 'the recorded replies need no WebLLM')}`);
  }
  if (!liveModel) say('', `requests to other origins: ${check(elsewhere.size === 0, 'the page fetches nothing from elsewhere') === 'yes' ? 'none' : [...elsewhere].join(', ')}`);
  const csp = problems.filter((p) => /Content Security Policy|Refused to/.test(p));
  say('', `console errors: ${problems.length ? problems.join(' | ') : 'none'}; CSP violations: ${check(csp.length === 0, 'no CSP violations') === 'yes' ? 'none' : csp.length}`);
  check(problems.length === 0, 'no console or page errors');
} catch (e) {
  failed++;
  process.stderr.write(`drive.mjs: FAIL: ${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}\n`);
} finally {
  await browser.close();
  await server?.close();
  writeReport();
}
process.exitCode = failed ? 1 : 0;
