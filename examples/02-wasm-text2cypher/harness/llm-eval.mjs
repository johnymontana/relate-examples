#!/usr/bin/env node
// @ts-check
/**
 * harness/llm-eval.mjs: a hosted model asked the scored questions (data/questions.json) under each
 * prompt variant, and every reply linted, run on the companies store and scored against the gold
 * result (web/score.js). Local and opt-in: run.sh never runs it. The in-browser
 * models' evaluation, on the page, is harness/llm-eval-webllm.mjs.
 *
 *   node harness/llm-eval.mjs [--run <model>:<variant>[,<variant>...]]... [--questions <id>,<id>...]
 *        [--record] [--out data/eval] [--concurrency 4] [--max-spend 12] [--plan] [--import <file>]...
 *
 * --run may repeat; without it, the first evaluation's plan: gpt-6.2-sol on schema and grounded,
 * gpt-6-luna on schema, grounded and focused. Variants:
 *   schema            only the schema: labels, relationship types with their ends, property names and types
 *   grounded          the whole ontology document, every layer (web/prompts.js groundedPrompt)
 *   focused           the schema, and the meaning of the elements retrieval picks for the question
 *                     (web/ontograph.js retrieve, with the question's vector; web/prompts.js focusedPrompt),
 *                     as a model with a small context would get it
 *   grounded-minus-<layer>   the grounded prompt with one layer left out (aliases, descriptions,
 *                     vocabularies, labels, guidance, cookbook)
 *
 * One question, one request: the system text is the prompt and the user text the question, nothing
 * else (no graph data). The model answers {cypher, search_text} under strict Structured Outputs.
 * The reply is checked as the page will check it (web/prompts.js replyIssues, web/lint.js), run on
 * the store (a query the linter finds writing is not run; one that runs longer than 30 s is dropped
 * and counts as not run), and scored by value against the gold query's result. A search_text is
 * embedded in Chromium with the tab's model (harness/embed.mjs embedTexts, cached) and bound as
 * $search_vector, for the gold query as for the reply.
 *
 * Caching. Every API response is kept under .cache/ex02/llm/, named by the SHA-256 of the request
 * (the URL and the JSON body; the key is in a header and never in the name or the file), so a re-run
 * of the same requests costs nothing. The key is read from OPENAI_API_KEY in the environment, is
 * sent only to https://api.openai.com and is written nowhere.
 *
 * --import <file> (NOTES D34) adds the rows an in-browser run wrote (harness/llm-eval-webllm.mjs, out/llm/<model>.json)
 * to results.json and summary.txt, as a model-variant pair of their own, and asks nothing. Their
 * prompt sizes are the page's own estimates and their token counts the model's tokenizer's.
 *
 * Outputs (never diffed; stable for a given set of replies, with no timings):
 *   data/eval/results.json   per model, variant and question: the reply, whether it ran, the verdict
 *                            and its reason, the lint findings, token usage; the aggregate tables by
 *                            model and variant, by tag and by question; retrieval recall. A run adds
 *                            to the file: the model-variant pairs it ran replace theirs.
 *   data/eval/summary.txt    the same tables as text
 *   data/recorded/<model>.json  with --record: the model's replies to every question under schema and
 *                            grounded, with the SHA-256 of each prompt as sent (web/providers.js
 *                            recordedTransport reads it)
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import * as rw from '../../../lib/relate_wasm.mjs';
import { lintAll } from '../web/lint.js';
import { DEFAULTS, MODEL, elements, retrieve, vectorsFor, writeOntology } from '../web/ontograph.js';
import { LAYERS, REPLY_SCHEMA, SEARCH_PARAMETER, estimateTokens, focusedPrompt, groundedPrompt, replyIssues, schemaOnlyPrompt } from '../web/prompts.js';
import { ProviderError, defaultEffort, listModels, openaiTransport, sha256Hex } from '../web/providers.js';
import { readCompare, score } from '../web/score.js';
import { RELATE, EX, openDocument } from './companies.mjs';
import { embedTexts } from './embed.mjs';
import { PRICES, costOf } from './prices.mjs';

const ROOT = path.resolve(EX, '../..');
const CACHE = path.join(ROOT, '.cache', 'ex02', 'llm');
const API = 'https://api.openai.com';
const QUERY_LIMIT_MS = 30_000;


// ---- arguments -----------------------------------------------------------------------------------------------

const argv = process.argv.slice(2);
/** @type {Array<{model: string, variants: string[]}>} */
const runs = [];
let out = path.join(EX, 'data', 'eval');
let onlyQuestions = /** @type {string[]|null} */ (null);
let record = false;
let concurrency = 4;
let maxSpend = 12;
let planOnly = false;
/** @type {string[]} */
const imports = [];
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--run') {
    const [model, v] = String(argv[++i]).split(':');
    if (!model || !v) throw new Error('--run takes <model>:<variant>[,<variant>...]');
    runs.push({ model, variants: v.split(',') });
  } else if (a === '--out') out = path.resolve(argv[++i]);
  else if (a === '--questions') onlyQuestions = argv[++i].split(',');
  else if (a === '--record') record = true;
  else if (a === '--concurrency') concurrency = Number(argv[++i]);
  else if (a === '--max-spend') maxSpend = Number(argv[++i]);
  else if (a === '--plan') planOnly = true;
  else if (a === '--import') imports.push(path.resolve(argv[++i]));
  else throw new Error(`llm-eval.mjs: unknown argument ${a}\nusage: node harness/llm-eval.mjs [--run model:variant,...]... [--questions ids] [--record] [--out dir] [--concurrency n] [--max-spend usd] [--plan]`);
}
if (!runs.length && !imports.length) {
  runs.push({ model: 'gpt-6.2-sol', variants: ['schema', 'grounded'] }, { model: 'gpt-6-luna', variants: ['schema', 'grounded', 'focused'] });
}

// ---- the document, the questions, the prompts -------------------------------------------------------------------

const { doc } = openDocument();
const schemaDoc = JSON.parse(fs.readFileSync(path.join(EX, 'data/companies.schema.json'), 'utf8'));
/** @type {{questions: Array<Record<string, any>>, tags: Record<string, string>}} */
const Q = JSON.parse(fs.readFileSync(path.join(EX, 'data/questions.json'), 'utf8'));
const questions = onlyQuestions ? Q.questions.filter((q) => onlyQuestions?.includes(q.id)) : Q.questions;
if (onlyQuestions && questions.length !== onlyQuestions.length) throw new Error('--questions names an id data/questions.json lacks');
const ownDoc = doc.extensions?.custom?.['relate-examples'] ?? {};
void ownDoc;

const SCHEMA_PROMPT = schemaOnlyPrompt(schemaDoc);
const GROUNDED_PROMPT = groundedPrompt(doc);
const VARIANTS_OK = (/** @type {string} */ v) => v === 'schema' || v === 'grounded' || v === 'focused' || (v.startsWith('grounded-minus-') && LAYERS.includes(v.slice(15)) && v.slice(15) !== 'structure');
for (const r of runs) for (const v of r.variants) if (!VARIANTS_OK(v)) throw new Error(`unknown variant ${v}: schema, grounded, focused, or grounded-minus-<layer> (${LAYERS.filter((l) => l !== 'structure').join(', ')})`);
const staticPrompts = new Map(/** @type {Array<[string, {text: string, tokens: number}]>} */ ([['schema', SCHEMA_PROMPT], ['grounded', GROUNDED_PROMPT]]));
for (const r of runs) {
  for (const v of r.variants) {
    if (v.startsWith('grounded-minus-')) staticPrompts.set(v, groundedPrompt(doc, { layers: LAYERS.filter((l) => l !== v.slice(15)) }));
  }
}

// ---- the tasks, and what the plan costs ------------------------------------------------------------------------

const needsFocused = runs.some((r) => r.variants.includes('focused'));

/** The tokens' price. @param {string} model @param {{prompt: number, cached: number, completion: number}} u */
function cost(model, u) {
  return costOf(model, u) ?? 0;
}

if (planOnly) {
  for (const r of runs) {
    for (const v of r.variants) {
      const p = staticPrompts.get(v);
      const tokens = p ? p.tokens : 0;
      const price = PRICES[r.model] ?? [0, 0, 0];
      const est = questions.length * ((tokens * price[0] + 2500 * price[2]) / 1e6);
      console.log(`${r.model} ${v}: ${questions.length} requests, system text ${p ? `~${tokens} tokens (estimate)` : 'per question'}, about $${est.toFixed(2)} at 2500 tokens of reply`);
    }
  }
  process.exit(0);
}

// ---- the API, with its disk cache -----------------------------------------------------------------------------------

let liveSpend = 0;
let liveCalls = 0;
let cachedCalls = 0;
/** @type {Map<string, number>} */ const liveByModel = new Map();
fs.mkdirSync(CACHE, { recursive: true });

/**
 * fetch for the transport: a chat request already answered comes from the disk (a 200 only), any
 * other goes to api.openai.com, with the key from the environment and no other destination.
 * @type {typeof fetch}
 */
const cachedFetch = async (url, init) => {
  const u = String(url);
  if (!u.startsWith(`${API}/`)) throw new Error('llm-eval.mjs sends requests to api.openai.com only');
  // its own refusals are a ProviderError, which providers.js passes through and transportFor does not retry
  const refuse = (/** @type {string} */ m) => new ProviderError('bad-request', m);
  const body = String(init?.body ?? '');
  const key = crypto.createHash('sha256').update(`${u}\n${body}`).digest('hex');
  const file = path.join(CACHE, `${key}.json`);
  if (fs.existsSync(file)) {
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      cachedCalls++;
      return new Response(c.body, { status: 200, headers: { 'content-type': 'application/json' } });
    } catch { /* unreadable: asked again */ }
  }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw refuse('OPENAI_API_KEY is not set (source scripts/env.sh), and this request is not in .cache/ex02/llm/');
  if (liveSpend > maxSpend) throw refuse(`the spend limit of $${maxSpend} is reached (so far $${liveSpend.toFixed(2)})`);
  const res = await fetch(u, { ...init, headers: { ...(init?.headers ?? {}), authorization: `Bearer ${apiKey}` } });
  const text = await res.text();
  if (res.ok) {
    fs.writeFileSync(file, JSON.stringify({ body: text }));
    try {
      const j = JSON.parse(text);
      const usage = j.usage ?? {};
      const spent = cost(JSON.parse(body).model, { prompt: usage.prompt_tokens ?? 0, cached: usage.prompt_tokens_details?.cached_tokens ?? 0, completion: usage.completion_tokens ?? 0 });
      liveSpend += spent;
      liveByModel.set(JSON.parse(body).model, (liveByModel.get(JSON.parse(body).model) ?? 0) + spent);
      liveCalls++;
    } catch { /* usage unreadable: not counted */ }
  }
  return new Response(text, { status: res.status, headers: { 'content-type': 'application/json', 'retry-after': res.headers.get('retry-after') ?? '' } });
};

/** The transport for a model, with the retries a rate limit or a server error deserves. @param {string} model */
function transportFor(model) {
  const t = openaiTransport({ apiKey: process.env.OPENAI_API_KEY ?? 'unset', fetch: cachedFetch, model });
  return {
    effort: defaultEffort(model),
    /** @param {{system: string, user: string}} req */
    async ask(req) {
      for (let attempt = 0; ; attempt++) {
        try {
          return await t.ask({ ...req, schema: REPLY_SCHEMA });
        } catch (e) {
          if (!(e instanceof ProviderError) || attempt >= 6) throw e;
          if (e.outcome === 'rate-limit') await sleep(Math.min(60, e.retryAfter ?? 2 ** attempt) * 1000);
          else if (e.outcome === 'server' || e.outcome === 'network') await sleep(2 ** attempt * 1000);
          else throw e;
        }
      }
    },
  };
}
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/** @template T @template R @param {T[]} items @param {number} n @param {(x: T, i: number) => Promise<R>} f */
async function pool(items, n, f) {
  /** @type {R[]} */ const res = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; res[i] = await f(items[i], i); }
  }));
  return res;
}

// ---- retrieval, for the focused variant -------------------------------------------------------------------------------

/** An index reference is its node type's: the retrieval store has no element for an index. @param {string} ref */
const resolveRef = (ref) => { const m = /^index:([^.]+)\./.exec(ref); return m ? `node:${m[1]}` : ref; };

/** @type {Map<string, {refs: string[], text: string, tokens: number, recall: {gold: string[], found: string[], missed: string[], selected: number, chosen: number}}>} */
const focused = new Map();
if (needsFocused) {
  process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
  const engine = await rw.loadNode(RELATE);
  engine.initSync();
  const els = elements(doc);
  const embeddings = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'embeddings.json'), 'utf8'));
  const known = await vectorsFor(embeddings, els.map((e) => e.text));
  for (const e of els) if (!known.has(e.text)) throw new Error(`data/embeddings.json has no vector for ${e.ref}: run node harness/embed.mjs`);
  const qVectors = await embedTexts(questions.map((q) => q.question));
  const db = new engine.RelateDb();
  try {
    const exec = (/** @type {string} */ s, /** @type {any} */ p) => rw.exec(db, s, p);
    writeOntology(exec, els, (e) => known.get(e.text) ?? null);
    questions.forEach((q, i) => {
      const res = retrieve(exec, els, { question: q.question, vector: qVectors[i] });
      const refs = res.elements.map((e) => e.ref);
      const p = focusedPrompt(doc, refs);
      const gold = [...new Set(/** @type {string[]} */ (q.elements).map(resolveRef))].filter((r) => /^(node|relationship|property):/.test(r));
      const found = gold.filter((g) => refs.includes(g));
      focused.set(q.id, {
        refs, text: p.text, tokens: p.tokens,
        recall: { gold, found, missed: gold.filter((g) => !found.includes(g)), selected: refs.filter((r) => /^(node|relationship|property):/.test(r)).length, chosen: res.elements.filter((e) => e.seed).length },
      });
    });
  } finally {
    db.free();
  }
}

// ---- step 1: ask ----------------------------------------------------------------------------------------------------------

/** @typedef {{model: string, variant: string, question: Record<string, any>, system: string, system_tokens: number}} Task */
/** @type {Task[]} */
const tasks = [];
for (const r of runs) {
  for (const v of r.variants) {
    for (const q of questions) {
      const f = v === 'focused' ? focused.get(q.id) : null;
      const p = f ?? /** @type {{text: string, tokens: number}} */ (staticPrompts.get(v));
      tasks.push({ model: r.model, variant: v, question: q, system: p.text, system_tokens: p.tokens });
    }
  }
}
process.stderr.write(`llm-eval.mjs: ${tasks.length} requests (${runs.map((r) => `${r.model}: ${r.variants.join(', ')}`).join('; ')})\n`);

/** @type {Map<string, ReturnType<typeof transportFor>>} */
const transports = new Map();
const transport = (/** @type {string} */ m) => { let t = transports.get(m); if (!t) transports.set(m, t = transportFor(m)); return t; };

// the key and the models, checked on the model list first (as the page does): its refusal is readable
if (process.env.OPENAI_API_KEY) {
  try {
    const have = await listModels({ apiKey: process.env.OPENAI_API_KEY, fetch });
    const lacking = [...new Set(runs.map((r) => r.model))].filter((m) => !have.includes(m));
    if (lacking.length) process.stderr.write(`llm-eval.mjs: the account's model list lacks ${lacking.join(', ')} (it lists ${have.length} chat models); asking anyway\n`);
  } catch (e) {
    if (e instanceof ProviderError && ['bad-key', 'no-quota'].includes(e.outcome)) { process.stderr.write(`llm-eval.mjs: ${e.outcome}: ${e.message}\n`); process.exit(1); }
  }
} else {
  process.stderr.write('llm-eval.mjs: OPENAI_API_KEY is not set: only requests already in .cache/ex02/llm/ can be answered\n');
}

let done = 0;
const answers = await pool(tasks, concurrency, async (t) => {
  try {
    const a = await transport(t.model).ask({ system: t.system, user: t.question.question });
    return { a, error: /** @type {string|null} */ (null) };
  } catch (e) {
    return { a: null, error: e instanceof ProviderError ? `${e.outcome}: ${e.message}` : String(/** @type {any} */ (e)?.message ?? e) };
  } finally {
    if (++done % 20 === 0) process.stderr.write(`llm-eval.mjs: ${done}/${tasks.length} answered ($${liveSpend.toFixed(2)} spent)\n`);
  }
});
const outcomes = answers.filter((x) => x.error).map((x) => x.error);
if (outcomes.length) {
  const fatal = outcomes.find((e) => /^(bad-key|no-quota|unknown-model|bad-request)/.test(String(e)));
  process.stderr.write(`llm-eval.mjs: ${outcomes.length} requests failed: ${[...new Set(outcomes)].slice(0, 3).join(' | ')}\n`);
  if (fatal && outcomes.length === answers.length) process.exit(1);
}

// ---- step 2: the vectors of every search_text ----------------------------------------------------------------------------

/** @param {any} a */ const searchText = (a) => (a?.ok && a.reply && typeof a.reply.search_text === 'string' && a.reply.search_text.trim() ? a.reply.search_text : null);
const texts = [...new Set([
  ...questions.filter((q) => 'search_text' in q).map((q) => /** @type {string} */ (q.search_text)),
  ...answers.map((x) => searchText(x.a)).filter((t) => t !== null),
])];
/** @type {Map<string, number[]>} */
const vecOf = new Map();
if (texts.length) {
  const vs = await embedTexts(/** @type {string[]} */ (texts));
  texts.forEach((t, i) => vecOf.set(/** @type {string} */ (t), vs[i]));
}

// ---- step 3: lint, run, score -----------------------------------------------------------------------------------------------

class Store {
  constructor() { this.nextId = 1; /** @type {Map<number, (m: any) => void>} */ this.waiting = new Map(); this.worker = null; this.ready = null; }

  start() {
    this.worker = new Worker(path.join(EX, 'harness', 'llm-eval-store.mjs'), { env: { ...process.env, OPENAI_API_KEY: '' } });
    this.ready = new Promise((resolve, reject) => {
      /** @type {Worker} */ (this.worker).on('message', (/** @type {any} */ m) => {
        if (m.ready) resolve(m);
        else { const w = this.waiting.get(m.id); if (w) { this.waiting.delete(m.id); w(m); } }
      });
      /** @type {Worker} */ (this.worker).on('error', reject);
    });
    return this.ready;
  }

  /** @param {Record<string, any>} msg @returns {Promise<any>} */
  async call(msg, ms = QUERY_LIMIT_MS) {
    if (!this.worker) await this.start();
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(async () => {
        this.waiting.delete(id);
        const w = this.worker;
        this.worker = null;
        await /** @type {Worker} */ (w).terminate();
        resolve({ ok: false, error: `the query ran longer than ${ms / 1000} s and was stopped`, category: 'timeout', restarted: true });
      }, ms);
      this.waiting.set(id, (m) => { clearTimeout(timer); resolve(m); });
      /** @type {Worker} */ (this.worker).postMessage({ id, ...msg });
    });
  }

  async stop() { if (this.worker) await this.worker.terminate(); this.worker = null; }
}
const store = new Store();
await store.start();

/** The result of a statement, as lib/relate_wasm.mjs exec gives it, or {error}. @param {string} cypher @param {Record<string, any>|null} params */
async function runQuery(cypher, params) {
  const r = await store.call({ op: 'run', cypher, params });
  if (!r.ok) return { error: String(r.error), category: r.category ?? null };
  const moved = Object.entries(r.stats ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0);
  if (moved.length) { await store.stop(); await store.start(); return { error: `the query wrote (${moved.map(([k, v]) => `${k} ${v}`).join(', ')}); the store was rebuilt`, category: 'wrote' }; }
  return { columns: /** @type {string[]} */ (r.columns), rows: /** @type {any[]} */ (r.rows) };
}

// the gold results, with the real vector of the question's search_text
/** @type {Map<string, any>} */
const golds = new Map();
for (const q of questions) {
  const params = 'search_text' in q ? { [SEARCH_PARAMETER]: vecOf.get(q.search_text) } : null;
  const g = await runQuery(q.gold, params);
  if ('error' in g) throw new Error(`the gold query of ${q.id} fails: ${g.error}`);
  golds.set(q.id, g);
}

const outsideStrings = (/** @type {string} */ s) => s.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''");
const raw = async (/** @type {string} */ s) => {
  const r = await store.call({ op: 'raw', cypher: s });
  if (!r.ok) throw new Error(r.error);
  return r.text;
};

/** @type {Array<Record<string, any>>} */
const results = [];
for (let i = 0; i < tasks.length; i++) {
  const t = tasks[i];
  const { a, error } = answers[i];
  const q = t.question;
  const f = t.variant === 'focused' ? focused.get(q.id) : null;
  /** @type {Record<string, any>} */
  const r = {
    model: t.model, variant: t.variant, question: q.id,
    prompt: { sha256: await sha256Hex(t.system), tokens_estimate: t.system_tokens },
    reply: a?.ok ? { cypher: a.reply.cypher ?? null, search_text: a.reply.search_text ?? null } : null,
    problem: a ? (a.ok ? null : a.problem) : 'unavailable',
    message: a ? (a.ok ? null : a.message) : error,
    contract: [], ran: false, error: null, rows: null, verdict: 'wrong', reason: '', findings: [],
    usage: a?.usage ?? { prompt: 0, completion: 0, reasoning: 0, cached: 0, total: 0 },
  };
  if (f) r.retrieval = { ...f.recall, refs: f.refs.length };
  if (!a?.ok || typeof a.reply?.cypher !== 'string' || !a.reply.cypher.trim()) {
    r.reason = `no usable reply: ${r.problem}${r.message ? ` (${String(r.message).split('\n')[0]})` : ''}`;
    results.push(r);
    continue;
  }
  const { cypher } = a.reply;
  r.contract = replyIssues(a.reply);
  const findings = await lintAll(cypher, doc, { exec: raw });
  r.findings = findings.map((x) => ({ rule: x.rule, element: x.element ?? null, message: x.message }));
  const st = searchText(a);
  const uses = new RegExp(`\\$${SEARCH_PARAMETER}\\b`).test(outsideStrings(cypher));
  /** @type {any} */ let result;
  if (findings.some((x) => x.rule === 'write-clause')) result = { error: 'not run: the query writes' };
  else result = await runQuery(cypher, uses && st ? { [SEARCH_PARAMETER]: vecOf.get(st) } : null);
  r.ran = !('error' in result);
  r.error = r.ran ? null : String(result.error).split('\n')[0];
  if (r.ran) { r.rows = result.rows.length; r.columns = result.columns; }
  const v = score(golds.get(q.id), result, readCompare(q.compare));
  r.verdict = v.verdict;
  r.reason = v.reason;
  results.push(r);
}
await store.stop();
for (const f of imports) {
  const j = JSON.parse(fs.readFileSync(f, 'utf8'));
  if (j.format !== 1 || !Array.isArray(j.results)) throw new Error(`${f} is not an in-browser run's file`);
  for (const r of j.results) {
    if (!Q.questions.some((q) => q.id === r.question)) throw new Error(`${f}: no question ${r.question}`);
    results.push(r);
  }
}

// ---- merge with the earlier file, aggregate, write --------------------------------------------------------------------------

const resultsFile = path.join(out, 'results.json');
/** @type {Array<Record<string, any>>} */
let kept = [];
if (fs.existsSync(resultsFile)) {
  const old = JSON.parse(fs.readFileSync(resultsFile, 'utf8'));
  const ran = new Set(results.map((r) => `${r.model}|${r.variant}|${r.question}`));
  // a row of a question that is no longer asked is dropped; a row of another run of the same questions is kept
  const asked = new Set(Q.questions.map((q) => q.id));
  kept = (old.results ?? []).filter((/** @type {any} */ r) => asked.has(r.question) && !ran.has(`${r.model}|${r.variant}|${r.question}`));
}
const qIndex = new Map(Q.questions.map((q, i) => [q.id, i]));
const all = [...kept, ...results].sort((a, b) => (a.model < b.model ? -1 : a.model > b.model ? 1 : 0) || (a.variant < b.variant ? -1 : a.variant > b.variant ? 1 : 0) || (qIndex.get(a.question) ?? 0) - (qIndex.get(b.question) ?? 0));
const qById = new Map(Q.questions.map((q) => [q.id, q]));

const round = (/** @type {number} */ x, d = 4) => Math.round(x * 10 ** d) / 10 ** d;
/** @param {Array<Record<string, any>>} rs */
function tally(rs) {
  const n = rs.length;
  const correct = rs.filter((r) => r.verdict === 'correct').length;
  const ran = rs.filter((r) => r.ran).length;
  return { n, correct, accuracy: n ? round(correct / n) : null, ran, failed_to_run: n - ran, no_reply: rs.filter((r) => !r.reply).length, flagged: rs.filter((r) => r.findings.length).length };
}
const pairs = [...new Set(all.map((r) => `${r.model}|${r.variant}`))];
/** @type {Record<string, any>} */ const byVariant = {};
/** @type {Record<string, Record<string, any>>} */ const byTag = {};
/** @type {Record<string, Record<string, string>>} */ const byQuestion = {};
for (const p of pairs) {
  const rs = all.filter((r) => `${r.model}|${r.variant}` === p);
  const model = rs[0].model;
  const sum = (/** @type {string} */ k) => rs.reduce((s, r) => s + (r.usage[k] ?? 0), 0);
  const usage = { prompt: sum('prompt'), cached: sum('cached'), completion: sum('completion'), reasoning: sum('reasoning') };
  byVariant[p] = {
    ...tally(rs),
    controls: tally(rs.filter((r) => qById.get(r.question)?.tags.includes('control'))),
    traps: tally(rs.filter((r) => !qById.get(r.question)?.tags.includes('control'))),
    system_tokens_estimate: rs[0].prompt.tokens_estimate,
    tokens: { ...usage, mean_prompt: round(usage.prompt / rs.length, 1), mean_completion: round(usage.completion / rs.length, 1), mean_reasoning: round(usage.reasoning / rs.length, 1) },
    cost_usd: PRICES[model] ? round(cost(model, usage), 4) : null,
    ...(rs.some((r) => typeof r.secs === 'number') ? { mean_secs: round(rs.reduce((t, r) => t + (r.secs ?? 0), 0) / rs.length, 1) } : {}),
  };
  byTag[p] = {};
  for (const tag of Object.keys(Q.tags)) {
    const sub = rs.filter((r) => qById.get(r.question)?.tags.includes(tag));
    if (sub.length) byTag[p][tag] = `${sub.filter((r) => r.verdict === 'correct').length}/${sub.length}`;
  }
  for (const r of rs) (byQuestion[r.question] ??= {})[p] = r.verdict === 'correct' ? 'correct' : r.ran ? 'wrong' : 'wrong (did not run)';
}
// retrieval recall for the focused variant (it depends on the question only, so once)
const retrievalRows = all.filter((r) => r.retrieval).filter((r, i, a) => a.findIndex((x) => x.question === r.question) === i);
let retrieval = null;
if (retrievalRows.length) {
  const gold = retrievalRows.reduce((s, r) => s + r.retrieval.gold.length, 0);
  const found = retrievalRows.reduce((s, r) => s + r.retrieval.found.length, 0);
  retrieval = {
    questions: retrievalRows.length,
    gold_elements: gold,
    found,
    recall: round(found / gold),
    questions_with_full_recall: retrievalRows.filter((r) => !r.retrieval.missed.length).length,
    mean_schema_elements_selected: round(retrievalRows.reduce((s, r) => s + r.retrieval.selected, 0) / retrievalRows.length, 1),
    missed: Object.fromEntries(retrievalRows.filter((r) => r.retrieval.missed.length).map((r) => [r.question, r.retrieval.missed])),
  };
}
const spend = round(pairs.reduce((s, p) => s + (byVariant[p].cost_usd ?? 0), 0), 4);

const file = {
  format: 1,
  document: { id: doc.id, version: doc.version },
  relate: RELATE,
  embedding_model: MODEL.id,
  questions: Q.questions.length,
  settings: { reply_schema: 'cypher_reply, strict', reasoning_effort: 'low (models that reason)', defaults: DEFAULTS },
  aggregates: { by_model_variant: byVariant, by_tag: byTag, by_question: byQuestion, retrieval, cost_usd_total: spend },
  results: all,
};
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(resultsFile, `${JSON.stringify(file, null, 2)}\n`);

// ---- the text tables -----------------------------------------------------------------------------------------------------------------

const pct = (/** @type {number|null} */ x) => (x === null ? '-' : `${(100 * x).toFixed(1)}%`);
/** @type {string[]} */
const L = ['# The models on the scored questions (harness/llm-eval.mjs; the Qwen3.5 rows come from harness/llm-eval-webllm.mjs)', ''];
L.push('pair                                  n  correct  accuracy  controls  traps    ran  no-reply  flagged  mean prompt  mean reply  cost');
for (const p of pairs) {
  const v = byVariant[p];
  L.push(`${p.replace('|', ' ').padEnd(34)} ${String(v.n).padStart(4)} ${String(v.correct).padStart(8)} ${pct(v.accuracy).padStart(9)} ${pct(v.controls.accuracy).padStart(9)} ${pct(v.traps.accuracy).padStart(6)} ${String(v.ran).padStart(6)} ${String(v.no_reply).padStart(9)} ${String(v.flagged).padStart(8)} ${String(v.tokens.mean_prompt).padStart(12)} ${String(v.tokens.mean_completion).padStart(11)}  ${v.cost_usd === null ? '-' : '$' + v.cost_usd.toFixed(2)}`);
}
L.push('', `by tag (correct/asked)`);
const tags = Object.keys(Q.tags);
L.push(`${'pair'.padEnd(34)} ${tags.map((t) => t.slice(0, 9).padEnd(9)).join(' ')}`);
for (const p of pairs) L.push(`${p.replace('|', ' ').padEnd(34)} ${tags.map((t) => (byTag[p][t] ?? '-').padEnd(9)).join(' ')}`);
if (retrieval) L.push('', `retrieval for the focused variant: ${retrieval.found} of ${retrieval.gold_elements} gold elements (${pct(retrieval.recall)}) in the selection over ${retrieval.questions} questions; every gold element found for ${retrieval.questions_with_full_recall}; ${retrieval.mean_schema_elements_selected} schema elements per question`);
const timed = pairs.filter((p) => byVariant[p].mean_secs !== undefined);
if (timed.length) {
  L.push('', 'in-browser rows: "focused" is the page\'s grounded side, and "mean prompt" is the model\'s own token count. An ask runs both sides, so the seconds are per ask, both sides, for the run each row came from: ' + timed.map((p) => `${p.replace('|', ' ')} ${byVariant[p].mean_secs}`).join('; '));
  L.push('a reply cut off at the token limit counts as wrong here (the page shows it as not scored)');
}
L.push('', `cost of the replies in this file (hosted models only): $${spend.toFixed(2)}`);
fs.writeFileSync(path.join(out, 'summary.txt'), `${L.join('\n')}\n`);
console.log(L.join('\n'));
console.log(`\nthis run: ${liveCalls} live requests, ${cachedCalls} from the cache, $${liveSpend.toFixed(2)} spent${[...liveByModel].map(([m, s]) => `; ${m} $${s.toFixed(2)}`).join('')}`);

// ---- the recording ---------------------------------------------------------------------------------------------------------------------------

if (record) {
  const dir = path.join(EX, 'data', 'recorded');
  fs.mkdirSync(dir, { recursive: true });
  for (const model of new Set(runs.map((r) => r.model))) {
    const mine = all.filter((r) => r.model === model && (r.variant === 'schema' || r.variant === 'grounded'));
    const missing = Q.questions.flatMap((q) => ['schema', 'grounded'].filter((v) => !mine.some((r) => r.question === q.id && r.variant === v)).map((v) => `${q.id}/${v}`));
    if (missing.length) { process.stderr.write(`llm-eval.mjs: not recording ${model}: no reply for ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ', ...' : ''}\n`); continue; }
    const prompts = { schema: await sha256Hex(SCHEMA_PROMPT.text), grounded: await sha256Hex(GROUNDED_PROMPT.text) };
    /** @type {Record<string, any>} */ const replies = {};
    for (const q of Q.questions) {
      replies[q.id] = {};
      for (const v of ['schema', 'grounded']) {
        const r = /** @type {Record<string, any>} */ (mine.find((x) => x.question === q.id && x.variant === v));
        replies[q.id][v] = { reply: r.reply, problem: r.problem, message: r.message, usage: r.usage };
      }
    }
    const questions = Object.fromEntries(await Promise.all(Q.questions.map(async (q) => [q.id, await sha256Hex(q.question)])));
    const rec = { format: 1, model, effort: defaultEffort(model), prompts, questions, replies };
    fs.writeFileSync(path.join(dir, `${model}.json`), `${JSON.stringify(rec, null, 1)}\n`);
    console.log(`recorded data/recorded/${model}.json`);
  }
}
