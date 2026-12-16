// @ts-check
/**
 * app.js: the page. It loads the documents, starts Relate (WebAssembly, in web/engine.worker.js
 * through web/engine-client.js), builds the companies store, and runs each ask through
 * web/session.js. Everything it knows lives in one store (web/state.js); every event of an ask goes
 * through web/ask-events.js reduceAsk into that store; each view (view-ask.js, view-ontology.js) is
 * a module with one mount function that draws from the store and acts through `actions` below.
 *
 * A new view is one entry in VIEWS (an id, a tab label, a mount function); a new provider is one
 * entry in web/page-providers.js. Neither needs a change here beyond that.
 *
 * URL parameters:
 *   ?test=1               no animation, no pacing, no model (the browser test: deterministic)
 *   ?provider=recorded    the provider an ask uses: recorded (the default), browser or openai (no key comes with it)
 *   ?view=ontology        the view to open (ask, the default, ontology or evidence)
 *   ?section=checks       with ?view=ontology: the Ontology view's section (explore, the default, checks or document)
 *   ?entry=<ref>          the ontology entry to open, as the document names it (node:organization)
 *   ?question=<id>        with ?view=evidence: the question whose row the Evidence view brings into view
 *   ?ask=<question id>    ask that question of data/questions.json once the page is ready
 *
 * What it keeps in the browser: the theme (ex02.theme) and the in-browser model picked (ex02.model),
 * in localStorage; the embedding model's four files in the Cache API (ex02-models), the first time a
 * text has no committed vector; WebLLM's own caches when a model is loaded (NOTES W1). Nothing personal.
 * An OpenAI key is never stored: it lives in web/page-providers.js's closure until Forget or a reload
 * (ADR-0020, D33), and nothing here, in the state or in window.ex02 holds it.
 *
 * The embedding model (web/embed.worker.js, through web/embedder.js) is started only for a text with
 * no committed vector: a question of the visitor's own asked with the focused prompt, or a model's
 * search_text. Under ?test=1 it is never started (D30).
 *
 * window.ex02 is the browser test's handle: {ready, store: () => state, ask(input), openEntry(ref, opts?),
 * search(text), showUses(), showView(id), showEvidence(id?), evidenceStats(), ontologyStats(), graphStats(side), graphExpand(side, id), setLayer(layer, on),
 * showChecks(ref?), runChecks(), checksStats(), documentStats(), embedInTab(texts)}; `ready` resolves when the documents are in and
 * the session can ask. embedInTab runs the model in the tab on any texts, committed or not, for
 * `node harness/embed.mjs --page`; under ?test=1 it rejects.
 */
import yaml from 'js-yaml';
import { createOgs, VALIDATION_SETS } from '../../../lib/ogs.mjs';
import { failAsk, loadShare, reduceAsk, startAsk } from './ask-events.js';
import { WHAT_IF, rulesOf, runInBatches, specReport, suite } from './checks.js';
import { fmt, h } from './dom.js';
import { createTabEmbedder, pageEmbed } from './embedder.js';
import { layersFor } from './anatomy.js';
import { createEngineClient } from './engine-client.js';
import { webgpuStatus } from './llm.js';
import { counts as countsOf } from './ontology.js';
import { createProviders } from './page-providers.js';
import { committedVectors, createSession } from './session.js';
import { createStore } from './state.js';
import { MANIFEST as DATABASE_MANIFEST, readManifest } from './database.js';
import * as askView from './view-ask.js';
import * as evidenceView from './view-evidence.js';
import * as ontologyView from './view-ontology.js';
import { createBrowserModel } from './webllm.js';

/** Relate's version: lib/relate_wasm.mjs and the worker refuse any other (ADR-0005). */
export const RELATE = '1.7.0';
/** The Ontology Graph Spec SDK the page checks the document with (package.json pins it). */
export const SDK_VERSION = '0.13.0';
/** Where build.mjs put the companies data: a directory named by its content, so a new export is a new URL. */
// @ts-ignore: defined by build.mjs
const DATA = typeof __EX02_DATA__ === 'string' ? __EX02_DATA__ : './data/';
/** The Relate brand kit's files (data/brand/), as build.mjs ships them. */
// @ts-ignore: defined by build.mjs
const BRAND = typeof __EX02_BRAND__ === 'string' ? __EX02_BRAND__ : './assets/relate-brand-1.0/';
const RECORDING = 'recorded/gpt-6.2-sol.json';
const THEME_KEY = 'ex02.theme';
const MODEL_KEY = 'ex02.model';
/** How long a recorded reply takes to arrive, so the two sides are seen to fill in turn (none under ?test=1). */
const PACE_MS = 650;

const params = new URLSearchParams(location.search);
const TEST = params.get('test') === '1';
const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const dataUrl = (/** @type {string} */ name) => new URL(`${DATA}${name}`, location.href).href;
const first = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));
/** @param {string} key */
const readLocal = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
/** @param {string} key @param {string} value */
const writeLocal = (key, value) => { try { localStorage.setItem(key, value); } catch { /* storage is off */ } };

const VIEW_IDS = ['ask', 'ontology', 'evidence'];
/** The Ontology view's sections (D50, D54): what the document says, whether it is true of the data, and the file itself. */
const SECTION_IDS = ['explore', 'checks', 'document'];
const store = createStore({
  view: VIEW_IDS.includes(params.get('view') ?? '') ? /** @type {string} */ (params.get('view')) : 'ask',
  entry: params.get('entry'),
  provider: ['browser', 'openai'].includes(params.get('provider') ?? '') ? /** @type {string} */ (params.get('provider')) : 'recorded',
  providers: /** @type {Record<string, any>} */ ({}),
  engine: /** @type {{phase: string, ready: boolean, complete: boolean, generation: number, rebuilds: number, error: string | null, version: string | null, nodes: number | null, relationships: number | null, ms?: number}} */ (
    { phase: 'none', ready: false, complete: false, generation: 0, rebuilds: 0, error: null, version: null, nodes: null, relationships: null }),
  progress: /** @type {any} */ (null),
  /** The model in the tab (web/embedder.js status), and the text it is embedding now, if any. */
  embedder: /** @type {any} */ ({ state: TEST ? 'off' : 'idle', loaded: 0, total: 0, cached: null, error: null, text: null }),
  ask: /** @type {any} */ (null),
  busy: false,
  data: /** @type {any} */ (null),
  theme: /** @type {string | null} */ (null),
  still: TEST,
  boot: { state: 'loading', error: /** @type {string | null} */ (null) },
  /** The Ontology view's search (D39): {text, state: 'running'|'done'|'failed', mode, source, reason, result, error}, or null. */
  search: /** @type {any} */ (null),
  /** What the Ontology view's picture lights: 'search' (the search's elements), 'ask' (what the last ask's queries used), or null. */
  lit: /** @type {string | null} */ (null),
  /** The grounded prompt's layers switched off for a live model's next ask (D41); the recording ignores them. */
  layersOff: /** @type {string[]} */ ([]),
  /** The question the Evidence view brings into view ({question, seq}: a new seq each time it is asked for), or null. */
  evidence: /** @type {{question: string, seq: number} | null} */ (params.get('view') === 'evidence' && params.get('question') ? { question: /** @type {string} */ (params.get('question')), seq: 1 } : null),
  /** The Ontology view's section: 'explore', 'checks' or 'document' (D50, D54). */
  section: SECTION_IDS.includes(params.get('section') ?? '') ? /** @type {string} */ (params.get('section')) : 'explore',
  /**
   * The store checks (D50): {state: 'idle'|'running'|'stopped'|'done'|'failed', done, total, results: {id: Result},
   * whatIf: Result[] | null, error, seq}. Nothing runs until the visitor asks.
   */
  checks: /** @type {any} */ ({ state: 'idle', done: 0, total: 0, results: {}, whatIf: null, error: null, seq: 0 }),
  /** The entry whose checks the Checks section shows (an Explore entry's link), or null for all. */
  checksFor: /** @type {string | null} */ (null),
});

// ---- the theme -------------------------------------------------------------------------------------

function initTheme() {
  const saved = readLocal(THEME_KEY);
  if (saved === 'light' || saved === 'dark') document.documentElement.dataset.theme = saved;
  const current = () => document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  store.set({ theme: current() });
  $('theme').addEventListener('click', () => {
    const to = current() === 'light' ? 'dark' : 'light';
    document.documentElement.dataset.theme = to;
    writeLocal(THEME_KEY, to);
    store.set({ theme: to });
  });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => store.set({ theme: current() }));
}

// ---- the views and the tab bar --------------------------------------------------------------------

/**
 * The views, in tab order. mount(root, ctx) is called once, the first time the view is shown;
 * it returns {show()}, called each time the view is shown again.
 * @type {Array<{id: string, label: string, mount: (root: HTMLElement, ctx: any) => any}>}
 */
const VIEWS = [
  { id: 'ask', label: 'Ask', mount: (root, c) => askView.mount(root, c) },
  { id: 'ontology', label: 'Ontology', mount: (root, c) => ontologyView.mount(root, c) },
  { id: 'evidence', label: 'Evidence', mount: (root, c) => evidenceView.mount(root, c) },
];
/** @type {Record<string, any>} */ const mounted = {};
/** @type {any} */ let ctx = null;

function drawTabs() {
  const bar = $('tabs');
  for (const v of VIEWS) {
    const tab = h('button', { type: 'button', role: 'tab', class: 'tab', id: `tab-${v.id}`, 'aria-controls': `view-${v.id}`, testid: `tab-${v.id}`, dataset: { view: v.id } }, v.label);
    tab.addEventListener('click', () => actions.showView(v.id));
    bar.append(tab);
    $('views').append(h('section', { class: `view view-${v.id}`, id: `view-${v.id}`, role: 'tabpanel', 'aria-labelledby': `tab-${v.id}`, hidden: true, testid: `view-${v.id}` },
      h('div', { class: 'view-loading' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Loading the questions and the ontology…')));
  }
  bar.addEventListener('keydown', (e) => {
    const i = VIEWS.findIndex((v) => v.id === store.get().view);
    const to = e.key === 'ArrowRight' ? (i + 1) % VIEWS.length : e.key === 'ArrowLeft' ? (i + VIEWS.length - 1) % VIEWS.length : e.key === 'Home' ? 0 : e.key === 'End' ? VIEWS.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    actions.showView(VIEWS[to].id);
    $(`tab-${VIEWS[to].id}`).focus();
  });
  store.on(['view', 'data'], (_s, changed) => { if (changed.has('view')) window.scrollTo(0, 0); showCurrent(); });
}

function showCurrent() {
  const s = store.get();
  for (const v of VIEWS) {
    const on = v.id === s.view;
    const tab = $(`tab-${v.id}`);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    tab.classList.toggle('active', on);
    $(`view-${v.id}`).hidden = !on;
  }
  document.body.dataset.view = s.view;
  if (!ctx) return;
  const root = $(`view-${s.view}`);
  if (!mounted[s.view]) {
    const v = VIEWS.find((x) => x.id === s.view);
    root.replaceChildren();
    mounted[s.view] = v?.mount(root, ctx) ?? {};
  }
  mounted[s.view].show?.();
}

// ---- the store's status line ------------------------------------------------------------------------

function drawLoad() {
  const s = store.get();
  const el = $('load-status');
  const e = s.engine;
  const p = s.progress;
  const bar = /** @type {HTMLElement} */ (el.querySelector('.bar i'));
  const text = /** @type {HTMLElement} */ (el.querySelector('.load-text'));
  let phase = e.phase;
  let words = '';
  let frac = null;
  if (s.boot.state === 'failed') { phase = 'failed'; words = `The page could not start: ${s.boot.error}`; }
  else if (s.boot.state === 'loading') { phase = 'documents'; words = 'Loading the documents'; frac = 0.02; }
  else if (e.phase === 'restarting') words = 'The engine stopped; starting a new one';
  else if (e.phase === 'failed') words = `The store failed to build: ${e.error ?? ''}`;
  else if (e.phase === 'complete') words = `${fmt(e.nodes ?? 0)} nodes · ${fmt(e.relationships ?? 0)} relationships, in this tab`;
  else {
    frac = loadShare(p) ?? 0.04;
    if (e.phase === 'deferred') words = `Ready · loading the news text, ${Math.round(frac * 100)}%`;
    else if (e.phase === 'verify') words = 'Ready · checking the counts';
    else if (e.phase === 'load') words = `Loading the companies, ${Math.round(frac * 100)}%`;
    else words = 'Starting Relate';
  }
  el.dataset.phase = phase;
  el.dataset.ready = String(!!e.ready);
  el.title = e.phase === 'complete' ? `Relate ${e.version ?? RELATE} (WebAssembly) holds the companies store in this tab; it was built in ${fmt(e.ms ?? 0)} ms.` : words;
  text.textContent = words;
  bar.parentElement?.toggleAttribute('hidden', frac === null);
  if (frac !== null) bar.style.width = `${Math.round(frac * 100)}%`;
  document.body.dataset.ready = e.phase === 'complete' ? '1' : e.ready ? 'partial' : s.boot.state === 'failed' || e.phase === 'failed' ? 'failed' : '0';
}

// ---- the actions ------------------------------------------------------------------------------------

/** @type {any} */ let session = null;
/** The engine, once the build is on its way (an op sent before it would find no store). @type {any} */ let gatedEngine = null;
/** The page's `embed` (web/embedder.js pageEmbed): committed vectors, then the model in the tab. @type {(text: string) => Promise<any>} */
let embedForPage = async () => ({ vector: null, source: null, reason: 'the page is still starting' });
let searchSeq = 0;
/** Each entry's profile, once Relate has counted it (web/profile.js): ref -> Promise. A failure is not kept. @type {Map<string, Promise<any>>} */
const profiles = new Map();
/** @type {any} */ let providers = null;
/** The Evidence view's file (data/eval/evidence.json), fetched the first time the view is shown; a failure is not kept. @type {Promise<any> | null} */
let evidenceFile = null;
/** The documents against the specification (web/checks.js specReport), once the SDK has run; a failure is not kept. @type {Promise<any> | null} */
let specFile = null;
/** What the build shipped of the database download (database.json), read the first time the Document section is shown. @type {Promise<any> | null} */
let databaseFile = null;
/** Set by Stop: the run ends at the next batch boundary. */
let checksStop = false;
/** @type {ReturnType<typeof createTabEmbedder> | null} */ let tabEmbedder = null;
let seq = 0;
/** @type {(v: any) => void} */ let markReady = () => {};
const ready = new Promise((r) => { markReady = r; });

/** @param {any} t a transport @param {number} ms */
const paced = (t, ms) => ({ ...t, ask: async (/** @type {any} */ req, /** @type {any} */ meta) => { await sleep(ms); return t.ask(req, meta); } });

const actions = {
  /**
   * Ask a question with the chosen provider; resolves the finished ask (ask-events.js AskState).
   * `choice` overrides the provider's prompt choice (a test asks the recording with the focused prompt).
   * @param {{question: string, questionId?: string | null, choice?: any}} input
   */
  async ask(input) {
    await ready;
    const s = store.get();
    if (s.busy) return s.ask;
    const p = providers.get(s.provider);
    if (!p) throw new Error(`no provider ${s.provider}`);
    const mySeq = ++seq;
    // a live model's grounded prompt leaves out the layers switched off (D41); the recording answers the whole prompt only
    const off = p.id === 'recorded' ? [] : s.layersOff;
    const choice = input.choice ?? (off.length ? { ...p.choice, layers: layersFor(p.choice, off) } : p.choice);
    store.set({ busy: true, ask: startAsk({ question: input.question, questionId: input.questionId ?? null, providerId: p.id, choice, seq: mySeq }) });
    try {
      if (!p.status().ready) {
        await p.prepare();
        refreshProviders();
      }
      const t = p.transport();
      const transport = p.id === 'recorded' && !TEST ? paced(t, PACE_MS) : t;
      const result = await session.ask({ question: input.question, questionId: input.questionId ?? null, provider: transport, choice },
        (/** @type {any} */ e) => { if (store.get().ask?.seq === mySeq) store.set({ ask: reduceAsk(store.get().ask, e) }); });
      if (input.questionId && !TEST) {
        const url = new URL(location.href);
        url.searchParams.set('ask', input.questionId);
        history.replaceState(null, '', url);
      }
      return result && store.get().ask;
    } catch (e) {
      console.error(e);
      refreshProviders();
      if (store.get().ask?.seq === mySeq) store.set({ ask: failAsk(store.get().ask, e) });
      return store.get().ask;
    } finally {
      store.set({ busy: false });
    }
  },
  /**
   * Switch a layer of the grounded prompt on or off for a live model's next ask (D41). Structure stays.
   * @param {string} layer @param {boolean} on
   */
  setLayer(layer, on) {
    if (layer === 'structure' || store.get().busy) return;
    const off = new Set(store.get().layersOff);
    if (on) off.delete(layer); else off.add(layer);
    store.set({ layersOff: [...off].sort() });
  },
  /** @param {string} id */
  setProvider(id) {
    if (!providers?.get(id)) return;
    store.set({ provider: id });
  },
  /** Stop the running ask's request to its provider, when the provider can (OpenAI). */
  cancelAsk() {
    // the provider chosen when the ask began: the choice cannot change while an ask runs
    const p = providers?.get(store.get().provider);
    if (store.get().busy && typeof p?.cancel === 'function') p.cancel();
  },
  async prepareProvider() {
    const p = providers?.get(store.get().provider);
    try { await p?.prepare(); } catch (e) { console.warn(first(e)); }
    refreshProviders();
  },
  /**
   * Open an ontology entry in the Ontology view. `lit: 'ask'` also lights what the last ask's queries
   * used (a difference's link does: the entry is seen beside what each query reached for).
   * @param {string} ref @param {{lit?: string | null}} [opts]
   */
  openEntry(ref, opts = {}) {
    store.set({ entry: ref, ...(opts.lit !== undefined && (opts.lit !== 'ask' || store.get().ask) ? { lit: opts.lit } : {}) });
    actions.showSection('explore');
    actions.showView('ontology');
    if (!TEST) {
      const url = new URL(location.href);
      url.searchParams.set('view', 'ontology');
      url.searchParams.set('entry', ref);
      history.replaceState(null, '', url);
    }
  },
  /**
   * The Evidence view, with a question's row in view (the Ask view's "See how this question went for
   * every model", D48).
   * @param {string | null} [questionId]
   */
  showEvidence(questionId = null) {
    if (questionId) store.set({ evidence: { question: questionId, seq: (store.get().evidence?.seq ?? 0) + 1 } });
    actions.showView('evidence');
    if (!TEST && questionId) {
      const url = new URL(location.href);
      url.searchParams.set('question', questionId);
      history.replaceState(null, '', url);
    }
  },
  /**
   * A known question on the Ask view (the Evidence view's rows, D48): it is put in the box and asked when
   * the chosen provider can answer at once (the recorded answers, a model already loaded, a key held);
   * otherwise it waits in the box for the visitor, as a link with ?ask= does.
   * @param {string} questionId
   */
  askQuestion(questionId) {
    const q = ctx?.questions?.questions?.find((/** @type {any} */ x) => x.id === questionId);
    if (!q) return;
    actions.showView('ask');
    if (store.get().busy) return;
    mounted.ask?.setQuestion?.(q.question);
    const st = providers?.get(store.get().provider)?.status();
    if (st?.available && !st.needs && (st.ready || store.get().provider === 'recorded')) void actions.ask({ question: q.question, questionId: q.id });
  },
  /** @param {string} id the Ontology view's section */
  showSection(id) {
    if (!SECTION_IDS.includes(id)) return;
    store.set({ section: id });
    if (!TEST) {
      const url = new URL(location.href);
      if (id === SECTION_IDS[0]) url.searchParams.delete('section'); else url.searchParams.set('section', id);
      history.replaceState(null, '', url);
    }
  },
  /**
   * The Checks section, showing one entry's checks (an Explore entry's link) or all of them.
   * @param {string | null} [ref]
   */
  showChecks(ref = null) {
    store.set({ checksFor: ref });
    actions.showSection('checks');
    actions.showView('ontology');
  },
  /**
   * Run the document's checks on the store (D50): web/checks.js runInBatches through the engine's
   * `checks` op, BATCH at a time, so the page draws each batch and can stop between them; then the
   * what-if rules. The op waits until the store is complete. Resolves the final state.
   */
  async runChecks() {
    await ready;
    const now = store.get().checks;
    if (now.state === 'running') return now;
    checksStop = false;
    const mySeq = now.seq + 1;
    const ids = ctx.checkIds;
    const mine = () => store.get().checks.seq === mySeq;
    const put = (/** @type {any} */ patch) => { if (mine()) store.set({ checks: { ...store.get().checks, ...patch } }); };
    store.set({ checks: { state: 'running', done: 0, total: ids.length, results: {}, whatIf: null, error: null, seq: mySeq } });
    try {
      const { stopped } = await runInBatches((op, a) => gatedEngine.call(op, a), ids, {
        onResults: (rs, done) => put({ done, results: { ...store.get().checks.results, ...Object.fromEntries(rs.map((r) => [r.id, r])) } }),
        stopped: () => checksStop || !mine(),
      });
      if (stopped) { put({ state: 'stopped' }); return store.get().checks; }
      const w = await gatedEngine.call('checks', { whatIf: WHAT_IF.map((x) => x.id) });
      put({ state: 'done', whatIf: w.results });
    } catch (e) {
      put({ state: 'failed', error: first(e) });
    }
    return store.get().checks;
  },
  /** Stop a run of the checks at the next batch boundary. */
  stopChecks() { checksStop = true; },
  /** The Ontology view's picture lights what the last ask's two queries used (D39). */
  showUses() {
    if (!store.get().ask) return;
    store.set({ lit: 'ask' });
    actions.showView('ontology');
  },
  /** The picture shows the model alone again. */
  clearLit() { store.set({ lit: null }); },
  /**
   * Search the ontology by meaning (D39): the same retrieval the focused prompt uses, through the
   * engine's `retrieve`, with the text's committed vector, else one made in this tab, else its words
   * alone (and the reason). The picture lights what it found.
   * @param {string} text
   */
  async search(text) {
    const q = String(text ?? '').trim();
    if (!q) return store.get().search;
    await ready;
    const mySeq = ++searchSeq;
    store.set({ search: { text: q, state: 'running', mode: null, source: null, reason: null, result: null, error: null }, lit: 'search' });
    /** @type {any} */ let got = { vector: null, source: null, reason: null };
    try {
      got = await embedForPage(q);
      const res = await gatedEngine.call('retrieve', { question: q, vector: got.vector });
      if (mySeq === searchSeq) store.set({ search: { text: q, state: 'done', mode: res.mode, source: got.source, reason: got.reason, result: res, error: null } });
    } catch (e) {
      if (mySeq === searchSeq) store.set({ search: { text: q, state: 'failed', mode: null, source: got.source, reason: got.reason, result: null, error: first(e) } });
    }
    return store.get().search;
  },
  /** @param {string} id */
  showView(id) {
    if (!VIEWS.some((v) => v.id === id)) return;
    store.set({ view: id });
    if (!TEST) {
      // the address follows the tab: a reload or a shared link opens the view that was showing
      const url = new URL(location.href);
      if (id === VIEWS[0].id) { url.searchParams.delete('view'); url.searchParams.delete('entry'); } else url.searchParams.set('view', id);
      if (id !== 'ontology') { url.searchParams.delete('entry'); url.searchParams.delete('section'); } else if (store.get().section !== 'explore') url.searchParams.set('section', store.get().section);
      if (id !== 'evidence') url.searchParams.delete('question');
      history.replaceState(null, '', url);
    }
  },
};

function refreshProviders() {
  if (providers) store.set({ providers: providers.statuses() });
}

// ---- start --------------------------------------------------------------------------------------------

/** @param {string} name @param {'text' | 'json'} kind */
async function fetchData(name, kind) {
  const res = await fetch(dataUrl(name));
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return kind === 'json' ? res.json() : res.text();
}

async function boot() {
  if (TEST) document.body.classList.add('still');
  initTheme();
  drawTabs();
  store.on(['engine', 'progress', 'boot'], drawLoad);
  drawLoad();
  showCurrent();

  const [docText, schemaText, questions, recording, embeddings, manifest, evalSummary] = await Promise.all([
    fetchData('companies.ontology.yaml', 'text'), fetchData('companies.schema.json', 'text'), fetchData('questions.json', 'json'),
    fetchData(RECORDING, 'json').catch(() => null), fetchData('embeddings.json', 'json'), fetchData('tables/manifest.json', 'json'),
    // the evaluation's layer ablations, quoted by the prompt view; without them it says less, and nothing else changes
    fetchData('eval/summary.txt', 'text').catch(() => null),
  ]);
  // the document as lib/ogs.mjs parse reads it: YAML's core schema, one document (so the prompts hash as the recording's did)
  const doc = /** @type {Record<string, any>} */ (yaml.load(docText, { schema: yaml.CORE_SCHEMA }));
  // the schema-only document, as committed (the Document section offers its bytes)
  const schemaDoc = JSON.parse(schemaText);

  // the engine: init, then the store, built in the worker while the page is already usable
  const engine = createEngineClient({
    spawn: () => /** @type {any} */ (new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' })),
    onStore: (st) => store.set({ engine: { ...store.get().engine, ...st } }),
    onRestart: () => store.set({ engine: { ...store.get().engine, phase: 'restarting', ready: false, complete: false } }),
    onBuilt: (report) => store.set({ engine: { ...store.get().engine, nodes: report.data.nodes, relationships: report.data.relationships, ms: report.data.ms } }),
    onGaveUp: ({ reason }) => store.set({ engine: { ...store.get().engine, phase: 'failed', ready: false, error: `${reason}. Reload the page to try again.` } }),
  });
  const onProgress = (/** @type {any} */ p) => { if (p.store === 'data') store.set({ progress: p }); };
  /** Settles once `build` is on its way: an op sent after it waits in the worker for the store, one sent before would find none. */
  /** @type {() => void} */ let buildSent = () => {};
  let buildWasSent = false;
  const sent = new Promise((/** @type {(v?: any) => void} */ r) => { buildSent = r; });
  (async () => {
    try {
      const { version } = await engine.call('init', {});
      store.set({ engine: { ...store.get().engine, version } });
      const building = engine.call('build', { doc, embeddings, base: dataUrl('') }, { onProgress });
      buildSent();
      buildWasSent = true;
      const report = await building;
      store.set({ engine: { ...store.get().engine, nodes: report.data.nodes, relationships: report.data.relationships, ms: report.data.ms } });
    } catch (e) {
      console.error(e);
      buildSent();
      // a worker that was replaced after the build was sent builds the store again by itself: not a failure
      if (buildWasSent && (/** @type {any} */ (e)?.category === 'timeout' || /** @type {any} */ (e)?.trap)) return;
      store.set({ engine: { ...store.get().engine, phase: 'failed', ready: false, error: first(e) } });
    }
  })();
  const gated = { call: async (/** @type {string} */ op, /** @type {any} */ args = {}, /** @type {any} */ opts = undefined) => { await sent; return engine.call(op, args, opts); } };

  // vectors: the committed ones first; the model in the tab for a text they lack, started only then (D30)
  tabEmbedder = TEST ? null : createTabEmbedder({
    spawn: () => /** @type {any} */ (new Worker(new URL('./embed.worker.js', import.meta.url), { type: 'module' })),
    onStatus: (st) => store.set({ embedder: { ...store.get().embedder, ...st } }),
  });
  const embed = pageEmbed({ committed: committedVectors(embeddings), tab: tabEmbedder, offReason: 'the embedding model is off under ?test=1',
    onLive: (text) => store.set({ embedder: { ...store.get().embedder, text } }) });
  session = createSession({ doc, schemaDoc, questions, engine: gated, embed });
  gatedEngine = gated;
  embedForPage = embed;
  const browserModel = TEST ? null : createBrowserModel({ onStatus: () => refreshProviders() });
  providers = createProviders({ recording, browserModel, webgpu: TEST ? Promise.resolve({ ok: false, reason: 'turned off by ?test=1', adapter: '' }) : webgpuStatus(),
    test: TEST, model: readLocal(MODEL_KEY), onChange: () => refreshProviders(), onModel: (m) => writeLocal(MODEL_KEY, m) });
  refreshProviders();
  const rowCounts = countsOf(doc, manifest);
  // what one question sends, by the page's estimate, and what the recorded model was billed for it (the OpenAI panel)
  const [schemaSize, groundedSize] = await Promise.all([session.prompt('schema', ''), session.prompt('grounded', '', { grounded: 'full' })]);
  const validatedRecording = providers.get('recorded')?.status().available ? recording : null;
  const billed = (/** @type {string} */ v) => {
    const us = Object.values(validatedRecording?.replies ?? {}).map((r) => {
      const count = (/** @type {any} */ (r))?.[v]?.usage?.prompt;
      return typeof count === 'number' || typeof count === 'string' ? Number(count) : 0;
    }).filter((n) => Number.isFinite(n) && n > 0);
    return us.length ? Math.round(us.reduce((a, b) => a + b, 0) / us.length) : null;
  };
  const promptSizes = { schema: schemaSize.prompt.tokens, grounded: groundedSize.prompt.tokens, recorded: { model: validatedRecording?.model ?? '', schema: billed('schema'), grounded: billed('grounded') } };
  ctx = {
    store, actions, doc, schemaDoc, docText, schemaText, questions, manifest, providers, evalSummary,
    promptVersion: providers.recordedPromptVersion,
    counts: rowCounts,
    promptSizes,
    brand: (/** @type {string} */ f) => `${BRAND}${f}`,
    sourceUrl: dataUrl('SOURCE.md'),
    loadEvidence: () => {
      evidenceFile ??= fetchData('eval/evidence.json', 'json');
      evidenceFile.catch(() => { evidenceFile = null; });
      return evidenceFile;
    },
    /** What the build shipped of the database download (NOTES D58): its manifest beside index.html, read once; a 404 is a build without it. */
    loadDatabase: () => {
      databaseFile ??= (async () => {
        /** @type {Response} */ let res;
        try { res = await fetch(DATABASE_MANIFEST, { cache: 'no-cache' }); } catch (e) { return { state: 'error', reason: first(e) }; }
        if (res.status === 404) return { state: 'absent', reason: 'not built' };
        if (!res.ok) return { state: 'error', reason: `HTTP ${res.status}` };
        try { return { state: 'shipped', manifest: readManifest(await res.json()) }; } catch (e) { return { state: 'error', reason: `its manifest: ${first(e)}` }; }
      })();
      return databaseFile;
    },
    manifestUrl: dataUrl('tables/manifest.json'),
    documentUrl: dataUrl('companies.ontology.yaml'),
    // @ts-expect-error -- an alias build.mjs resolves to the bundled NVL, not a package TypeScript can find
    loadNvl: () => import('vendor:nvl'),
    /** A read on the data store, under the engine's guard (the result graph's lookups and expansions, D42). @param {string} cypher @param {Record<string, any>} params */
    query: (cypher, params) => gated.call('query', { cypher, params }),
    /** What the store holds of an entry (the engine's `profile`), counted once per entry. @param {string} ref */
    profile: (ref) => {
      let p = profiles.get(ref);
      if (!p) {
        p = gated.call('profile', { ref });
        profiles.set(ref, p);
        p.catch(() => { if (profiles.get(ref) === p) profiles.delete(ref); });
      }
      return p;
    },
    validate: async () => {
      const sdk = await import('@neo4j/ontology-graph-spec');
      const ogs = createOgs({ yaml, sdk, sdkVersion: SDK_VERSION });
      const { issues } = ogs.validate(doc, VALIDATION_SETS);
      /** @type {Record<string, number>} */ const c = {};
      for (const i of issues) c[i.set] = (c[i.set] ?? 0) + 1;
      return { sdk: SDK_VERSION, counts: c, issues };
    },
    /** The SDK's reader and writer for the Document section (D54), loaded when first asked for; a failure is not kept. */
    ogs: () => import('@neo4j/ontology-graph-spec').then((sdk) => createOgs({ yaml, sdk, sdkVersion: SDK_VERSION })),
    /** Both documents against the SDK's validation sets (the Checks section, D50), run once, when first asked for. */
    spec: () => {
      specFile ??= (async () => {
        const sdk = await import('@neo4j/ontology-graph-spec');
        const ogs = createOgs({ yaml, sdk, sdkVersion: SDK_VERSION });
        return { sdk: SDK_VERSION, ...specReport({ validate: ogs.validate, rules: rulesOf(sdk), documents: [{ id: 'curated', name: 'The curated document', doc }, { id: 'schema', name: 'The schema-only document', doc: schemaDoc }] }) };
      })();
      specFile.catch(() => { specFile = null; });
      return specFile;
    },
    /** The ids of every check the Checks section runs, in its order (web/checks.js suite). */
    checkIds: suite(doc).checks.map((c) => c.id),
    schemaUrl: dataUrl('companies.schema.json'),
  };
  store.set({ data: { questions: questions.questions.length }, boot: { state: 'ready', error: null } });
  document.body.dataset.boot = 'ready';
  markReady(true);

  const id = params.get('ask');
  const q = id ? questions.questions.find((/** @type {any} */ x) => x.id === id) : null;
  if (q) {
    mounted.ask?.setQuestion?.(q.question);
    // Leave the question in the box when OpenAI needs a key or the recording is unavailable.
    const selected = store.get().provider;
    const st = providers.get(selected)?.status();
    if (!st?.needs && (selected !== 'recorded' || st?.available)) actions.ask({ question: q.question, questionId: q.id });
  }
}

/** @type {any} */ (window).ex02 = {
  ready,
  store: () => store.get(),
  ask: (/** @type {any} */ input) => actions.ask(input),
  openEntry: (/** @type {string} */ ref, /** @type {any} */ opts) => actions.openEntry(ref, opts),
  search: (/** @type {string} */ text) => actions.search(text),
  showUses: () => actions.showUses(),
  showView: (/** @type {string} */ id) => actions.showView(id),
  /** The Evidence view, with a question's row in view. @param {string} [id] */
  showEvidence: (/** @type {string | undefined} */ id) => actions.showEvidence(id ?? null),
  /** What the Evidence view holds: {loaded, rows, hit, focus}. */
  evidenceStats: () => mounted.evidence?.stats?.() ?? null,
  ontologyStats: () => mounted.ontology?.stats?.() ?? null,
  /** What the Document section holds: {format, form, lines, parts, part, ...} (D54). */
  documentStats: () => mounted.ontology?.documentStats?.() ?? null,
  /** What the Checks section holds: {state, done, total, shown, open, filters}. */
  checksStats: () => mounted.ontology?.checksStats?.() ?? null,
  /** A side's result graph, read back (D42). @param {'schema' | 'grounded'} v */
  graphStats: (/** @type {'schema' | 'grounded'} */ v) => mounted.ask?.graphStats?.(v) ?? null,
  /** Open a node of a side's graph and show its next neighbours. @param {'schema' | 'grounded'} v @param {string} id */
  graphExpand: (/** @type {'schema' | 'grounded'} */ v, /** @type {string} */ id) => mounted.ask?.graphExpand?.(v, id) ?? null,
  /** The Checks section, for one entry or all (D50). @param {string} [ref] */
  showChecks: (/** @type {string | undefined} */ ref) => actions.showChecks(ref ?? null),
  /** Run the store checks and resolve their final state. */
  runChecks: () => actions.runChecks(),
  /** Switch a layer of the grounded prompt for a live model's next ask (D41). @param {string} layer @param {boolean} on */
  setLayer: (/** @type {string} */ layer, /** @type {boolean} */ on) => actions.setLayer(layer, on),
  /** The model in the tab on these texts, whether or not they have a committed vector. @param {string[]} texts */
  embedInTab: async (texts) => {
    await ready;
    if (!tabEmbedder) throw new Error('the embedding model is off under ?test=1');
    return tabEmbedder.embed(texts);
  },
};

boot().catch((e) => {
  console.error(e);
  store.set({ boot: { state: 'failed', error: first(e) } });
  const view = $('view-ask');
  view.hidden = false;
  view.replaceChildren(h('div', { class: 'banner bad', testid: 'boot-error' }, `The page could not start: ${first(e)}`));
});
