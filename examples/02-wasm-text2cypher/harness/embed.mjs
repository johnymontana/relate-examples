#!/usr/bin/env node
// @ts-check
/**
 * harness/embed.mjs: the vectors of every text this example searches by meaning, made ahead of time
 * with all-MiniLM-L6-v2 and written to data/embeddings.json (ADR-0017 is example 03's decision; this
 * is its twin; NOTES D20, T1). Run by hand after a text changes:
 *
 *   node harness/embed.mjs              write data/embeddings.json (Chromium; the network the first time)
 *   node harness/embed.mjs --check [--out DIR]   offline: fail (`PIN: the embeddings: ...` on stderr),
 *                                       naming the texts, when a needed text has no vector or a vector
 *                                       has no text; writes only DIR/embeddings.txt (run.sh diffs it)
 *   node harness/embed.mjs --precision [--questions <file>]  how far rounding the vectors to 4, 5 or 6 decimals moves the
 *                                       search results, against the model's own numbers (Chromium)
 *   node harness/embed.mjs --page [--texts N] [--headed]   the page's own embedder (web/embed.worker.js, as dist/
 *                                       ships it) in Playwright's Chromium: the page served as Pages serves it,
 *                                       the model fetched from the Hugging Face Hub as a visitor's tab fetches it
 *                                       (online), then N committed texts (default 8: elements, questions, a
 *                                       paraphrase, search texts) embedded in the tab and compared with
 *                                       data/embeddings.json, within PAGE_TOLERANCE per component; prints the
 *                                       largest difference (NOTES T6). Needs `npm run build` first. Not in run.sh.
 *
 * The texts: what each element of the ontology document embeds (web/ontograph.js `elements`), every
 * `question` of data/questions.json and of data/paraphrases.json, every `search_text` of
 * data/questions.json and of data/recorded/*.json, and the Ontology view's example searches
 * (web/explore.js SEARCH_EXAMPLES). Each is keyed by the sha256 of its UTF-8 bytes (`textKey`), so a changed
 * text is a new line and the old one is reported as a vector nothing uses.
 *
 * The vectors come from Transformers.js on onnxruntime-web's WebAssembly build, one thread, one
 * text at a time, in headless Chromium: the page's own configuration (example 03's T5), never the
 * library's Node backend, whose quantised kernels give other numbers. The model's four files are
 * read from .cache/ex02/embedder/<revision>/ (copied from example 03's cache when it has them,
 * else fetched from the Hugging Face Hub) and checked against the pinned sha256s; Chromium's
 * requests for them are answered from there, and nothing else leaves the machine.
 *
 * Other harnesses call `embedTexts(texts)`: the vectors of any texts, rounded as the file is, with
 * the model's own raw numbers kept on disk per text under .cache/ex02/embed/ so each text is
 * embedded once per model, runtime and machine.
 *
 * run.sh does not run the embedding: the regression run reads the file (and `--check`s it).
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { SEARCH_EXAMPLES } from '../web/explore.js';
import { MODEL, DIMS, elements, textKey } from '../web/ontograph.js';
import { EX, openDocument } from './companies.mjs';

const ROOT = path.resolve(EX, '../..');
export const FILE = path.join(EX, 'data', 'embeddings.json');
const CACHE = path.join(ROOT, '.cache', 'ex02');
const MODEL_CACHE = path.join(CACHE, 'embedder', MODEL.revision);
const OTHER_MODEL_CACHE = path.join(ROOT, '.cache', 'ex03-embedder', MODEL.revision);
const HOST = 'https://ex02-embed.test';
const hubUrl = (/** @type {string} */ name) => `https://huggingface.co/${MODEL.id}/resolve/${MODEL.revision}/${name}`;
/** onnxruntime-web's WebAssembly build: the files its `wasm` entry point loads. */
const ORT_FILES = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];

const sha256 = (/** @type {Uint8Array} */ b) => createHash('sha256').update(b).digest('hex');
const version = (/** @type {string} */ pkg) => JSON.parse(fs.readFileSync(path.join(EX, 'node_modules', pkg, 'package.json'), 'utf8')).version;
export const round = (/** @type {number} */ x, /** @type {number} */ d = MODEL.decimals) => Math.round(x * 10 ** d) / 10 ** d;

// ---------------------------------------------------------------------------------------------
// the texts
// ---------------------------------------------------------------------------------------------

/** @param {any} node @param {string} key @param {(s: string) => void} take */
function walk(node, key, take) {
  if (Array.isArray(node)) { for (const x of node) walk(x, key, take); return; }
  if (node && typeof node === 'object') {
    for (const [k, v] of Object.entries(node)) {
      if (k === key && typeof v === 'string' && v.trim()) take(v);
      else walk(v, key, take);
    }
  }
}

/**
 * Every text that needs a vector, with where it comes from, each once: text -> sources.
 * @returns {Map<string, string[]>}
 */
export function neededTexts() {
  /** @type {Map<string, string[]>} */ const out = new Map();
  const add = (/** @type {string} */ text, /** @type {string} */ from) => { out.set(text, [...(out.get(text) ?? []), from]); };
  const { doc } = openDocument();
  for (const el of elements(doc)) add(el.text, el.ref);
  const qfile = path.join(EX, 'data', 'questions.json');
  if (fs.existsSync(qfile)) {
    const q = JSON.parse(fs.readFileSync(qfile, 'utf8'));
    walk(q, 'question', (s) => add(s, 'questions.json question'));
    walk(q, 'search_text', (s) => add(s, 'questions.json search_text'));
  }
  // the Ontology view's example searches (its chips), searched by meaning under ?test=1 too
  for (const t of SEARCH_EXAMPLES) add(t, 'explore.js example search');
  const pfile = path.join(EX, 'data', 'paraphrases.json');
  if (fs.existsSync(pfile)) walk(JSON.parse(fs.readFileSync(pfile, 'utf8')), 'question', (s) => add(s, 'paraphrases.json question'));
  const rdir = path.join(EX, 'data', 'recorded');
  if (fs.existsSync(rdir)) {
    for (const f of fs.readdirSync(rdir).filter((n) => n.endsWith('.json')).sort()) {
      walk(JSON.parse(fs.readFileSync(path.join(rdir, f), 'utf8')), 'search_text', (s) => add(s, `recorded/${f} search_text`));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// the model's files and the page that runs it
// ---------------------------------------------------------------------------------------------

/** The model's files, verified; fetched when neither cache has them. @returns {Promise<Map<string, Buffer>>} Hub url -> bytes */
async function modelFiles() {
  /** @type {Map<string, Buffer>} */ const out = new Map();
  for (const [name, want] of Object.entries(MODEL.files)) {
    const file = path.join(MODEL_CACHE, name);
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const other = path.join(OTHER_MODEL_CACHE, name);
      if (fs.existsSync(other) && sha256(fs.readFileSync(other)) === want.sha256) fs.copyFileSync(other, file);
      else {
        const res = await fetch(hubUrl(name));
        if (!res.ok) throw new Error(`${name}: the Hub answered ${res.status}`);
        fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
      }
    }
    const bytes = fs.readFileSync(file);
    const got = sha256(bytes);
    if (got !== want.sha256) throw new Error(`${path.relative(ROOT, file)} has sha256 ${got.slice(0, 12)}…, not the pinned ${want.sha256.slice(0, 12)}… (delete it to fetch it again)`);
    out.set(hubUrl(name), bytes);
  }
  return out;
}

/** The module worker: the same pipeline as example 03's web/embed.worker.js, one text at a time. */
const WORKER = `import { env, pipeline } from './transformers.js';
const MODEL = ${JSON.stringify({ id: MODEL.id, revision: MODEL.revision, dtype: MODEL.dtype })};
env.allowLocalModels = false;
env.remotePathTemplate = '{model}/resolve/' + MODEL.revision + '/';
env.useBrowserCache = false;
env.useWasmCache = false;
env.backends.onnx.wasm.wasmPaths = new URL('./', import.meta.url).href;
env.backends.onnx.wasm.numThreads = 1;
let extract = null;
self.onmessage = async (e) => {
  const { id, texts } = e.data;
  try {
    extract ??= await pipeline('feature-extraction', MODEL.id, { revision: MODEL.revision, dtype: MODEL.dtype, device: 'wasm' });
    const out = [];
    for (const text of texts) out.push((await extract([text], { pooling: 'mean', normalize: true })).tolist()[0]);
    self.postMessage({ id, ok: true, result: out });
  } catch (err) {
    self.postMessage({ id, ok: false, error: String((err && err.message) || err).split('\\n')[0] });
  }
};
`;

/** Transformers.js and the runtime's files, bundled once per library version into the cache. @returns {Promise<string>} the directory */
async function runtimeDir() {
  const dir = path.join(CACHE, 'embed-runtime', `transformers-${version('@huggingface/transformers')}`);
  const stamp = path.join(dir, 'worker.js');
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === WORKER) return dir;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  // the page's own bundling (example 03's T2): the library imports onnxruntime-web's WebGPU entry point,
  // and the `wasm` one stands in for it, so the smaller .wasm is the one that loads
  await build({
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'silent', charset: 'utf8', absWorkingDir: EX,
    entryPoints: [path.join(EX, 'node_modules/@huggingface/transformers/dist/transformers.web.js')],
    minify: true, legalComments: 'none', alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/wasm' },
    outfile: path.join(dir, 'transformers.js'),
  });
  for (const f of ORT_FILES) fs.copyFileSync(path.join(EX, 'node_modules/onnxruntime-web/dist', f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>embed</title>');
  fs.writeFileSync(stamp, WORKER);
  return dir;
}

/**
 * The model's raw vectors for some texts, in headless Chromium.
 * @param {string[]} list @returns {Promise<number[][]>}
 */
async function embedInTab(list) {
  const files = await modelFiles();
  const dir = await runtimeDir();
  const browser = await chromium.launch({ env: { ...process.env, OPENAI_API_KEY: '' } });
  try {
    const ctx = await browser.newContext();
    await ctx.route(() => true, async (route) => {
      const url = new URL(route.request().url());
      if (url.origin === HOST) {
        const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
        const file = path.join(dir, name);
        if (!file.startsWith(dir + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: 'not found' });
        const type = name.endsWith('.wasm') ? 'application/wasm' : name.endsWith('.html') ? 'text/html' : 'text/javascript';
        return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(file) });
      }
      const body = files.get(route.request().url());
      return body ? route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body }) : route.abort();
    });
    const page = await ctx.newPage();
    await page.goto(`${HOST}/`);
    return await page.evaluate(async ({ texts, host }) => {
      const w = new Worker(`${host}/worker.js`, { type: 'module' });
      try {
        return await new Promise((resolve, reject) => {
          w.onmessage = (e) => { if (e.data.id === 1) (e.data.ok ? resolve(e.data.result) : reject(new Error(e.data.error))); };
          w.onerror = (e) => reject(new Error(e.message || 'the worker failed to load'));
          w.postMessage({ id: 1, texts });
        });
      } finally { w.terminate(); }
    }, { texts: list, host: HOST });
  } finally {
    await browser.close();
  }
}

/** The cache directory of one model, runtime and library: the numbers depend on all three. */
const embedCacheDir = () => path.join(CACHE, 'embed', `${MODEL.revision.slice(0, 12)}-${MODEL.dtype}-transformers-${version('@huggingface/transformers')}`);

/**
 * The vectors of any texts, as data/embeddings.json holds them (rounded to MODEL.decimals; pass
 * `decimals: null` for the model's own numbers). A text embedded before is read from
 * .cache/ex02/embed/, the rest in one Chromium session.
 * @param {string[]} texts
 * @param {{decimals?: number|null}} [options]
 * @returns {Promise<number[][]>}
 */
export async function embedTexts(texts, { decimals = MODEL.decimals } = {}) {
  const dir = embedCacheDir();
  const keys = await Promise.all(texts.map(textKey));
  /** @type {Map<string, number[]>} */ const raw = new Map();
  for (const k of keys) {
    const f = path.join(dir, `${k}.json`);
    if (fs.existsSync(f)) {
      try { const v = JSON.parse(fs.readFileSync(f, 'utf8')); if (Array.isArray(v) && v.length === DIMS) raw.set(k, v); } catch { /* embedded again */ }
    }
  }
  const missing = [...new Set(keys.filter((k) => !raw.has(k)))];
  if (missing.length) {
    const byKey = new Map(keys.map((k, i) => [k, texts[i]]));
    const made = await embedInTab(missing.map((k) => /** @type {string} */ (byKey.get(k))));
    fs.mkdirSync(dir, { recursive: true });
    missing.forEach((k, i) => {
      if (made[i].length !== DIMS) throw new Error(`the model gave ${made[i].length} numbers, not ${DIMS}`);
      raw.set(k, made[i]);
      fs.writeFileSync(path.join(dir, `${k}.json`), JSON.stringify(made[i]));
    });
  }
  return keys.map((k) => /** @type {number[]} */ (raw.get(k)).map((x) => (decimals == null ? x : round(x, decimals))));
}

// ---------------------------------------------------------------------------------------------
// the file
// ---------------------------------------------------------------------------------------------

const HEAD = { id: MODEL.id, revision: MODEL.revision, dtype: MODEL.dtype, dims: MODEL.dims, pooling: 'mean', normalized: true, decimals: MODEL.decimals, runtime: 'onnxruntime-web (WebAssembly), one text at a time' };
const preview = (/** @type {string} */ t) => (t.length > 80 ? `${t.slice(0, 79)}…` : t);

/** @param {string} text */
const shown = (text) => JSON.stringify(preview(text));

/** The file's lines: one vector per line, keys sorted. */
function render(/** @type {Array<[string, string, number[]]>} */ entries) {
  const sorted = [...entries].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const vec = sorted.map(([k, , v], i) => `    "${k}": [${v.join(',')}]${i < sorted.length - 1 ? ',' : ''}`);
  const txt = sorted.map(([k, t], i) => `    "${k}": ${JSON.stringify(preview(t))}${i < sorted.length - 1 ? ',' : ''}`);
  return `{\n  "model": ${JSON.stringify(HEAD)},\n  "vectors": {\n${vec.join('\n')}\n  },\n  "texts": {\n${txt.join('\n')}\n  }\n}\n`;
}

async function check() {
  const needed = neededTexts();
  if (!fs.existsSync(FILE)) { console.error('embed.mjs: data/embeddings.json does not exist: run node harness/embed.mjs'); return 1; }
  const file = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  /** @type {string[]} */ const problems = [];
  const m = file.model ?? {};
  for (const f of ['id', 'revision', 'dtype', 'dims', 'decimals']) if (m[f] !== /** @type {any} */ (HEAD)[f]) problems.push(`made with another model or setting: ${f} is ${JSON.stringify(m[f])}, expected ${JSON.stringify(/** @type {any} */ (HEAD)[f])}`);
  const have = file.vectors ?? {};
  /** @type {Set<string>} */ const wanted = new Set();
  for (const [text, from] of needed) {
    const k = await textKey(text);
    wanted.add(k);
    if (!have[k]) problems.push(`no vector for ${shown(text)} (${from.slice(0, 2).join(', ')}${from.length > 2 ? ', …' : ''})`);
  }
  for (const [k, v] of Object.entries(have)) {
    if (!wanted.has(k)) problems.push(`a vector no text needs: ${shown(String(file.texts?.[k] ?? k))}`);
    else if (!Array.isArray(v) || v.length !== DIMS || v.some((x) => typeof x !== 'number' || round(x) !== x)) problems.push(`a malformed vector (${DIMS} numbers of ${MODEL.decimals} decimals expected): ${shown(String(file.texts?.[k] ?? k))}`);
  }
  for (const p of problems) console.error(`PIN: the embeddings: ${p}: run node harness/embed.mjs`);
  const summary = problems.length
    ? `data/embeddings.json is out of date (${problems.length} problems): run node harness/embed.mjs`
    : `data/embeddings.json holds the vector of each of the ${needed.size} texts`;
  console.log(summary);
  const outAt = process.argv.indexOf('--out');
  if (outAt > 0) {
    // the diffed report: what needs a vector, by where it comes from (a text needed twice counts once, under its first source)
    /** @type {Map<string, number>} */ const bySource = new Map();
    for (const from of needed.values()) {
      const kind = from[0].replace(/^(node|relationship|property|guidance|cookbook):.*$/, 'ontology $1').replace(/^recorded\/(.+) search_text$/, 'recorded search_text ($1)');
      bySource.set(kind, (bySource.get(kind) ?? 0) + 1);
    }
    const L = ['# The vectors in data/embeddings.json (harness/embed.mjs --check)', '',
      `model: ${HEAD.id}@${String(HEAD.revision).slice(0, 7)}, ${HEAD.dtype}, ${HEAD.dims} dimensions, ${HEAD.decimals} decimals; the file's: ${yes(!problems.some((p) => p.startsWith('made with')))}`, '',
      'texts that need a vector, by where each first comes from:',
      ...[...bySource].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, n]) => `  ${k.padEnd(44)} ${String(n).padStart(4)}`),
      `  ${'in all'.padEnd(44)} ${String(needed.size).padStart(4)}`, '',
      `every needed text has a vector, every vector a needed text, each ${DIMS} numbers of ${MODEL.decimals} decimals: ${yes(!problems.length)}`,
      `vectors in the file: ${Object.keys(have).length}`];
    const dir = path.resolve(process.argv[outAt + 1]);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'embeddings.txt'), `${L.join('\n')}\n`);
  }
  return problems.length ? 1 : 0;
}
const yes = (/** @type {boolean} */ b) => (b ? 'yes' : 'NO');

/**
 * How far a vector the page makes may be from the committed one, per component. Both are the model's
 * numbers rounded to MODEL.decimals by the same rule, so a text gives the same vector unless the
 * runtime moved a number across a rounding boundary: one step of the last decimal.
 */
export const PAGE_TOLERANCE = 10 ** -MODEL.decimals;

/** The page's own embedder against the committed vectors (by hand: it needs the model from the network). */
async function pageCheck() {
  const dist = path.join(EX, 'dist', 'embed.worker.js');
  if (!fs.existsSync(dist)) { console.error('embed.mjs --page: no dist/embed.worker.js: run npm run build first'); return 2; }
  const at = process.argv.indexOf('--texts');
  const n = at > 0 ? Math.max(1, Number(process.argv[at + 1]) || 8) : 8;
  const file = JSON.parse(fs.readFileSync(FILE, 'utf8'));
  // a spread of committed texts: ontology elements, questions, a paraphrase, search texts
  const needed = neededTexts();
  const by = (/** @type {RegExp} */ re) => [...needed].filter(([, from]) => from.some((f) => re.test(f))).map(([t]) => t);
  const pick = [...new Set([...by(/^node:/).slice(0, 1), ...by(/^property:/).slice(3, 4), ...by(/^cookbook:/).slice(0, 1), ...by(/questions\.json question/).slice(0, 2),
    ...by(/paraphrases\.json/).slice(0, 1), ...by(/search_text/).slice(0, 2), ...by(/questions\.json question/).slice(10)])].slice(0, n);
  const { start } = await import('../../../lib/serve.mjs');
  const server = await start({ example: '02-wasm-text2cypher' });
  const browser = await chromium.launch({ headless: !process.argv.includes('--headed'), env: { ...process.env, OPENAI_API_KEY: '' } });
  try {
    const page = await browser.newPage();
    /** @type {string[]} */ const foreign = [];
    page.on('request', (r) => { if (!r.url().startsWith(new URL(server.base).origin)) foreign.push(r.url()); });
    /** @type {string[]} */ const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(server.base);
    await page.waitForFunction(() => document.body.dataset.boot === 'ready', null, { timeout: 120000 });
    const t0 = Date.now();
    const made = /** @type {number[][]} */ (await page.evaluate((texts) => /** @type {any} */ (window).ex02.embedInTab(texts), pick));
    const secs = (Date.now() - t0) / 1000;
    const t1 = Date.now();
    await page.evaluate((texts) => /** @type {any} */ (window).ex02.embedInTab(texts), [`${pick[0]} (again, a new text)`]);
    const again = (Date.now() - t1) / 1000;
    const cacheNames = await page.evaluate(() => globalThis.caches.keys());
    const status = await page.evaluate(() => /** @type {any} */ (window).ex02.store().embedder);
    let worst = 0;
    let worstText = '';
    for (let i = 0; i < pick.length; i++) {
      const want = file.vectors[await textKey(pick[i])];
      if (!Array.isArray(want)) throw new Error(`no committed vector for ${shown(pick[i])}`);
      if (made[i].length !== DIMS) throw new Error(`the page gave ${made[i].length} numbers for ${shown(pick[i])}`);
      const d = Math.max(...want.map((x, j) => Math.abs(x - made[i][j])));
      const cos = want.reduce((acc, x, j) => acc + x * made[i][j], 0);
      console.log(`  ${d.toExponential(2).padStart(9)}  cosine ${cos.toFixed(6)}  ${shown(pick[i])}`);
      if (d >= worst) { worst = d; worstText = pick[i]; }
    }
    const ok = worst <= PAGE_TOLERANCE + 1e-12;
    console.log(`the page's embedder on ${pick.length} committed texts: the largest difference from data/embeddings.json is ${worst.toExponential(2)} per component (${shown(worstText)}), tolerance ${PAGE_TOLERANCE}: ${yes(ok)}`);
    console.log(`model: ${status.cached ? 'found in the cache' : 'fetched'} (${Math.round(status.total / 1e6)} MB); load and ${pick.length} texts: ${secs.toFixed(1)} s; one more text: ${again.toFixed(2)} s`);
    console.log(`Cache Storage: ${cacheNames.join(', ') || 'none'}; requests to another origin: ${[...new Set(foreign.map((u) => new URL(u).host))].join(', ') || 'none'}${errors.length ? `; page errors: ${errors.join(' | ')}` : ''}`);
    return ok && !errors.length && cacheNames.every((c) => c.startsWith('ex02')) ? 0 : 1;
  } finally {
    await browser.close();
    await server.close();
  }
}

async function write() {
  const needed = neededTexts();
  const list = [...needed.keys()];
  const vectors = await embedTexts(list);
  const entries = /** @type {Array<[string, string, number[]]>} */ (await Promise.all(list.map(async (t, i) => [await textKey(t), t, vectors[i]])));
  fs.writeFileSync(FILE, render(entries));
  console.log(`wrote data/embeddings.json: ${list.length} vectors of ${DIMS} numbers (${(fs.statSync(FILE).size / 1e3).toFixed(0)} kB)`);
  return 0;
}

/** What rounding to 4, 5 and 6 decimals does to the similarity of every needed text pair, and to the order of the nearest ten. */
async function precision() {
  const { doc } = openDocument();
  const els = elements(doc).map((e) => e.text);
  const own = process.argv.indexOf('--questions');   // development: another question file stands in for data/questions.json
  /** @type {Set<string>} */ const extra = new Set();
  if (own > 0) walk(JSON.parse(fs.readFileSync(process.argv[own + 1], 'utf8')), 'question', (t) => extra.add(t));
  const list = [...new Set([...els, ...neededTexts().keys(), ...extra])];
  const raw = await embedTexts(list, { decimals: null });
  const nEl = els.length;
  const cos = (/** @type {number[]} */ a, /** @type {number[]} */ b) => a.reduce((s, x, i) => s + x * b[i], 0);
  const queries = raw.slice(nEl);   // elements come first in neededTexts(); the rest are questions and search texts
  const targets = raw.slice(0, nEl);
  console.log(`${list.length} texts (${nEl} elements, ${queries.length} others); float32 is what the engine stores`);
  for (const d of [4, 5, 6]) {
    const r = raw.map((v) => v.map((x) => Math.fround(round(x, d))));
    const f = raw.map((v) => v.map((x) => Math.fround(x)));
    let maxDelta = 0;
    let orderChanged = 0;
    let setChanged = 0;
    let normOff = 0;
    for (const v of r) normOff = Math.max(normOff, Math.abs(Math.sqrt(v.reduce((s, x) => s + x * x, 0)) - 1));
    for (let q = 0; q < queries.length; q++) {
      const a = targets.map((_, i) => cos(f[nEl + q], f[i]));
      const b = targets.map((_, i) => cos(r[nEl + q], r[i]));
      for (let i = 0; i < a.length; i++) maxDelta = Math.max(maxDelta, Math.abs(a[i] - b[i]));
      const top = (/** @type {number[]} */ s) => s.map((x, i) => [x, i]).sort((x, y) => y[0] - x[0] || x[1] - y[1]).slice(0, 10).map((x) => x[1]);
      const ta = top(a); const tb = top(b);
      if (ta.join() !== tb.join()) orderChanged++;
      if ([...ta].sort().join() !== [...tb].sort().join()) setChanged++;
    }
    console.log(`${d} decimals: max cosine change ${maxDelta.toExponential(2)}, norm off by up to ${normOff.toExponential(2)}; of ${queries.length} queries, nearest-ten order changed for ${orderChanged}, the set for ${setChanged}`);
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv.includes('--check') ? check : process.argv.includes('--precision') ? precision : process.argv.includes('--page') ? pageCheck : write;
    process.exitCode = await mode();
  } catch (e) {
    console.error(`embed.mjs: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
