#!/usr/bin/env node
// @ts-check
/**
 * harness/openai.mjs: the OpenAI provider on the page, with a key the visitor pastes (ADR-0020,
 * NOTES D33). Playwright's Chromium drives the built page (dist/, served as GitHub Pages serves it,
 * with its production CSP). Every request to https://api.openai.com is answered here: Chromium
 * resolves api.openai.com to a local HTTPS server (a host-resolver rule, and a self-signed
 * certificate made with openssl into work/ that the browser context accepts), so the browser's own
 * CORS checks apply, preflight included. Playwright routes would not do: route.fulfill lets the page
 * read a cross-origin answer that has no CORS header at all, and while any route is set Playwright
 * answers every CORS preflight itself (NOTES B1). So nothing is routed: every other host resolves to
 * nothing (the same rule), nothing leaves the machine, and a request to another host, seen in the
 * context's request events, fails the section.
 *
 *   node harness/openai.mjs [--out out/openai.txt] [--dist <dir>]        offline, in run.sh (after npm run build)
 *   node harness/openai.mjs --live [--model gpt-6-luna] [--questions <id>,<id>]
 *                                                                        by hand, online: the real API
 *
 * Offline, with an obviously fake key, it checks:
 *   - the CSP: https://api.openai.com is in connect-src, and a fetch to any other origin is blocked;
 *   - the key check: GET /v1/models first, before anything else, with the key in the Authorization
 *     header; a refused key's message is fixed text; the account's list filtered and ordered
 *     (web/providers.js chatModels, web/page-providers.js orderModels), gpt-6.2-sol chosen when the
 *     account has it; a model the list does not offer cannot be chosen;
 *   - one full ask, both sides answered, run and scored: each request's URL, method, headers and body
 *     (the model, two messages that are the side's prompt and the question, the strict reply schema,
 *     max_completion_tokens, reasoning_effort; no temperature, top_p or seed; nothing from the store),
 *     and the usage the API reported, drawn on each side; the same with the focused prompt;
 *   - every failure a stated outcome that says what to do, never judged a wrong answer: a key revoked
 *     after the check, no quota, a rate limit, a model that rejects the request's parameters, a
 *     refusal, a reply cut off, the network, a chat request refused without CORS headers (NOTES O4),
 *     a timeout (Playwright's clock); then Cancel, Forget key with a request in flight, and a reload;
 *   - after every step, that the key is in no storage (localStorage, sessionStorage, IndexedDB names
 *     and records, the Cache API's names, URLs, headers and bodies, cookies), not in the URL, not in any
 *     console message, not in the page's HTML or any field's value once checked, and not in the page's
 *     state or window.ex02.
 * The report is byte-stable: no timings, ports or paths. A check that fails prints
 * `openai.mjs: FAIL: ...` on stderr and exits 1, after writing the report.
 *
 * --live (never in run.sh): the real key from OPENAI_API_KEY in the environment (the root .env, through
 * scripts/env.sh), typed into the real built page with page.fill, checked, then two known questions
 * asked with --model (default gpt-6-luna). No tracing, video, HAR, screenshot or header logging; the
 * key is never printed, and is searched for in what the page holds exactly as offline. It prints the
 * verdicts, the usage and the spend at harness/prices.mjs's rates, and writes no file.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { start } from '../../../lib/serve.mjs';
import { OPENAI_TIMEOUT_MS } from '../web/page-providers.js';
import { layersFor } from '../web/anatomy.js';
import { REPLY_SCHEMA, REPLY_SCHEMA_NAME, schemaOnlyPrompt, groundedPrompt } from '../web/prompts.js';
import { openDocument } from './companies.mjs';
import { costOf } from './prices.mjs';

const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (/** @type {string} */ k, /** @type {string|null} */ d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const live = args.includes('--live');
const outFile = /** @type {string} */ (opt('--out', path.join(EX, 'out', 'openai.txt')));
const distDir = opt('--dist', null);
const liveModel = /** @type {string} */ (opt('--model', 'gpt-6-luna'));
const liveQuestions = /** @type {string} */ (opt('--questions', 'customers-goldman-sachs,ceo-microsoft')).split(',');
const WAIT_MS = Number(process.env.EX02_DRIVE_WAIT_MS ?? 600000);
const API = 'https://api.openai.com';

/** The fake key: shaped like one, and plainly not one. */
const FAKE = 'sk-test-FAKE0000-ex02-not-a-real-key';

/** The needles of the key in use, set once it is known: the key, and a middle piece of it. @type {string[]} */
let secrets = [];
/** The text with every needle replaced, so a failure message or a report line never carries the key. @param {string} t */
const scrub = (t) => secrets.reduce((s, n) => s.split(n).join('<the key>'), String(t));

const lines = [];
const say = (/** @type {string[]} */ ...ss) => lines.push(...(ss.length ? ss : ['']));
let failed = 0;
/** @param {boolean} ok @param {string} what */
function check(ok, what) {
  if (!ok) { failed++; process.stderr.write(`openai.mjs: FAIL: ${scrub(what)}\n`); }
  return ok ? 'yes' : 'NO';
}
/** JSON with object keys sorted. @param {unknown} v @returns {string} */
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(/** @type {any} */ (v)[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const one = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();
const clip = (/** @type {string} */ s, n = 150) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const sha = (/** @type {string} */ t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');

const questions = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'questions.json'), 'utf8')).questions;
const currentSchemaHash = sha(schemaOnlyPrompt(JSON.parse(fs.readFileSync(path.join(EX, 'data', 'companies.schema.json'), 'utf8'))).text);
const recording = JSON.parse(fs.readFileSync(path.join(EX, 'data', 'recorded', 'gpt-6.2-sol.json'), 'utf8'));
const qById = (/** @type {string} */ id) => questions.find((/** @type {any} */ q) => q.id === id);
const qByText = (/** @type {string} */ t) => questions.find((/** @type {any} */ q) => q.question === t);

// ---- the mock of api.openai.com ---------------------------------------------------------------------------------

/** What the account lists: chat models, with the ones chatModels leaves out (a snapshot, pro, audio, images, a fine-tune, a shut-down one). */
const ACCOUNT = [
  { id: 'gpt-6-luna', created: 1760000000, owned_by: 'system' },
  { id: 'gpt-6.2-sol', created: 1770000000, owned_by: 'system' },
  { id: 'gpt-6.2-astra', created: 1771000000, owned_by: 'system' },
  { id: 'gpt-6.1-terra', created: 1765000000, owned_by: 'system' },
  { id: 'gpt-6.3-nova', created: 1780000000, owned_by: 'system' },
  { id: 'o5-mini', created: 1762000000, owned_by: 'system' },
  { id: 'gpt-6.2-sol-2026-10-01', created: 1769000000, owned_by: 'system' },
  { id: 'gpt-6.2-pro', created: 1772000000, owned_by: 'system' },
  { id: 'gpt-6-luna-realtime', created: 1761000000, owned_by: 'system' },
  { id: 'gpt-6-image', created: 1763000000, owned_by: 'system' },
  { id: 'text-embedding-4-large', created: 1764000000, owned_by: 'system' },
  { id: 'whisper-2', created: 1764500000, owned_by: 'system' },
  { id: 'ft:gpt-6-luna:acme::abc123', created: 1766000000, owned_by: 'acme' },
  { id: 'gpt-5.5-mini', created: 1750000000, owned_by: 'system', shutdown_date: '2026-12-01' },
];
const WITHOUT_SOL = ACCOUNT.filter((m) => m.id !== 'gpt-6.2-sol');
const WANT_ORDER = ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-6.3-nova', 'o5-mini'];

const CORS = { 'access-control-allow-origin': '*' };
const JSONH = { ...CORS, 'content-type': 'application/json' };
/** The usage a mocked reply reports, per side. */
const USAGE = {
  schema: { prompt_tokens: 2329, completion_tokens: 76, total_tokens: 2405, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } },
  grounded: { prompt_tokens: 17090, completion_tokens: 68, total_tokens: 17158, prompt_tokens_details: { cached_tokens: 16896 }, completion_tokens_details: { reasoning_tokens: 12 } },
};
/** @param {any} reply @param {'schema'|'grounded'} variant @param {Record<string, any>} [over] */
const completion = (reply, variant, over = {}) => ({
  id: 'chatcmpl-test', object: 'chat.completion', model: 'gpt-6.2-sol',
  choices: [{ index: 0, message: { role: 'assistant', content: reply === null ? null : JSON.stringify(reply), refusal: null, ...over.message }, finish_reason: over.finish ?? 'stop' }],
  usage: USAGE[variant],
});

/**
 * How the mock answers, by step. models: 'account' | 'without-sol' | 'bad-key'. chat: 'recorded' |
 * 'revoked' | 'no-quota' | 'rate-limit' | 'bad-request' | 'refusal' | 'truncated' | 'network' | 'redirect' | 'no-cors' | 'hang'.
 */
const mode = { models: 'account', chat: 'recorded' };
/** @type {Array<{mode: string, method: string, url: string, path: string, variant: string | null, auth: boolean, hasAuth: boolean, contentType: string | null, cookie: boolean, referer: string | null, origin: string | null, body: any}>} */
const calls = [];
/** Requests to a host that is neither the page's nor OpenAI's (aborted). @type {string[]} */
const foreign = [];
/** Requests to OpenAI that the page aborted (requestfailed). @type {string[]} */
const aborted = [];

/** Preflights answered (OPTIONS), apart from `calls`. */
let preflights = 0;
/** Answers held open ('hang'), closed at the end. @type {Set<import('node:http').ServerResponse>} */
const held = new Set();

/**
 * The mock of api.openai.com, as an HTTPS server: CORS as OpenAI answers it (NOTES O4), with the
 * failure each `mode` asks for.
 * @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res
 */
function serveMock(req, res) {
  const chunks = /** @type {Buffer[]} */ ([]);
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const u = new URL(req.url ?? '/', API);
    const h = req.headers;
    const send = (/** @type {number} */ status, /** @type {Record<string, string>} */ headers, /** @type {string} */ body) => { res.writeHead(status, headers); res.end(body); };
    if (req.method === 'OPTIONS') {
      preflights++;
      return send(204, { ...CORS, 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '0' }, '');
    }
    const text = Buffer.concat(chunks).toString('utf8');
    /** @type {any} */ let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    const system = body?.messages?.[0]?.content;
    const variant = u.pathname !== '/v1/chat/completions' ? null : typeof system === 'string' && sha(system) === currentSchemaHash ? 'schema' : 'grounded';
    // the header's value is compared, never kept
    calls.push({ mode: u.pathname === '/v1/models' ? mode.models : mode.chat, method: String(req.method), url: `${API}${u.pathname}${u.search}`, path: u.pathname, variant, auth: h.authorization === `Bearer ${FAKE}`, hasAuth: 'authorization' in h,
      contentType: typeof h['content-type'] === 'string' ? h['content-type'] : null, cookie: 'cookie' in h, referer: typeof h.referer === 'string' ? h.referer : null, origin: typeof h.origin === 'string' ? h.origin : null, body });
    const json = (/** @type {number} */ status, /** @type {any} */ data, extra = {}) => send(status, { ...JSONH, ...extra }, JSON.stringify(data));
    if (u.pathname === '/v1/models' && req.method === 'GET') {
      if (mode.models === 'bad-key') return json(401, { error: { message: `Incorrect API key provided: ${FAKE}. You can find your API key at https://platform.openai.com/account/api-keys.`, type: 'invalid_request_error', param: null, code: 'invalid_api_key' } });
      return json(200, { object: 'list', data: mode.models === 'without-sol' ? WITHOUT_SOL : ACCOUNT });
    }
    if (u.pathname === '/v1/chat/completions' && req.method === 'POST') {
      const q = qByText(body?.messages?.[1]?.content ?? '');
      const v = /** @type {'schema'|'grounded'} */ (variant);
      const err = (/** @type {number} */ status, /** @type {any} */ e, extra = {}) => json(status, { error: e }, extra);
      switch (mode.chat) {
        case 'hang': held.add(res); res.on('close', () => held.delete(res)); return undefined;   // never answered: the page times out, cancels or forgets
        case 'network': return req.socket.destroy();
        // a redirect: the page must not follow it (redirect: 'error'), so /v1/redirected is never asked
        case 'redirect': return send(302, { ...CORS, location: `${API}/v1/redirected` }, '');
        // OpenAI's answer to a wrong key on this endpoint: text, and no access-control-allow-origin (NOTES O4)
        case 'no-cors': return send(401, { 'content-type': 'text/plain' }, 'Unauthorized');
        case 'revoked': return err(401, { message: `Incorrect API key provided: ${FAKE}.`, type: 'invalid_request_error', param: null, code: 'invalid_api_key' });
        case 'no-quota': return err(429, { message: 'You exceeded your current quota, please check your plan and billing details.', type: 'insufficient_quota', param: null, code: 'insufficient_quota' });
        case 'rate-limit': return err(429, { message: `Rate limit reached for ${body?.model} on requests per min (RPM): Limit 3, Used 3, Requested 1. Please try again in 20s.`, type: 'requests', param: null, code: 'rate_limit_exceeded' }, { 'retry-after': '20' });
        case 'bad-request': return err(400, { message: `Unsupported parameter: 'reasoning_effort' is not supported with this model (the request was made with ${FAKE}).`, type: 'invalid_request_error', param: 'reasoning_effort', code: 'unsupported_parameter' });
        case 'refusal': return json(200, completion(null, v, { message: { refusal: 'I can only help with questions about the data.' } }));
        case 'truncated': return json(200, completion(null, v, { message: { content: '{"cypher": "MATCH (o:Organization)-[:HAS_CEO]->(p:Person) WHERE' }, finish: 'length' }));
        default: {
          const reply = q ? recording.replies?.[q.id]?.[v]?.reply : null;
          return json(200, completion(reply ?? { cypher: 'RETURN 1 AS one', search_text: null }, v));
        }
      }
    }
    return json(404, { error: { message: 'not found', type: 'invalid_request_error' } });
  });
}

/** A self-signed certificate for the mock, made with openssl into work/ (the browser context accepts it). */
function tlsFiles() {
  const dir = path.join(EX, 'work', 'openai-tls');
  fs.mkdirSync(dir, { recursive: true });
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=api.openai.com'], { stdio: 'ignore' });
  } catch (e) {
    throw new Error(`openssl could not make the mock's certificate (${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}): install openssl`);
  }
  return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
}

// ---- where the key must not be --------------------------------------------------------------------------------------

/**
 * Everything the page holds that the key must not be in, as [where, text] pairs, read in the page and
 * searched here, so the key itself never travels into the page from this harness.
 * @param {import('playwright').Page} page
 */
async function haystacks(page) {
  return page.evaluate(async () => {
    /** @type {Array<[string, string]>} */ const out = [];
    const push = (/** @type {string} */ where, /** @type {any} */ v) => { try { out.push([where, typeof v === 'string' ? v : JSON.stringify(v) ?? String(v)]); } catch { out.push([where, String(v)]); } };
    for (const [name, st] of /** @type {Array<[string, Storage]>} */ ([['localStorage', localStorage], ['sessionStorage', sessionStorage]])) {
      for (let i = 0; i < st.length; i++) { const k = st.key(i) ?? ''; push(name, k); push(name, st.getItem(k)); }
    }
    for (const d of (indexedDB.databases ? await indexedDB.databases() : [])) {
      push('IndexedDB', d.name);
      const db = /** @type {IDBDatabase} */ (await new Promise((res, rej) => { const r = indexedDB.open(/** @type {string} */ (d.name)); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
      for (const s of [...db.objectStoreNames]) {
        const os = db.transaction(s, 'readonly').objectStore(s);
        const get = (/** @type {IDBRequest} */ q) => new Promise((res) => { q.onsuccess = () => res(q.result); q.onerror = () => res(null); });
        push('IndexedDB', await get(os.getAllKeys()));
        push('IndexedDB', await get(os.getAll()));
      }
      db.close();
    }
    for (const name of await caches.keys()) {
      push('the Cache API', name);
      const c = await caches.open(name);
      for (const r of await c.keys()) {
        push('the Cache API', r.url);
        const res = await c.match(r);
        if (!res) continue;
        push('the Cache API', [...res.headers].join('\n'));
        const n = Number(res.headers.get('content-length') ?? 0);
        if (n < 5e6) push('the Cache API', await res.text());
      }
    }
    // the origin private file system: every name, and the text of each small file
    const walk = async (/** @type {any} */ dir, /** @type {string} */ at) => {
      for await (const [name, h] of dir.entries()) {
        push('the origin private file system', `${at}/${name}`);
        if (h.kind === 'directory') await walk(h, `${at}/${name}`);
        else { const f = await h.getFile(); if (f.size < 262144) push('the origin private file system', await f.text()); }
      }
    };
    try { await walk(await navigator.storage.getDirectory(), ''); } catch { /* none, or not readable */ }
    for (const m of /** @type {any} */ (window).__posted ?? []) push('a message to a worker', m);
    push('a cookie', document.cookie);
    push('the URL', location.href);
    push('the history state', history.state);
    push('the HTML', document.documentElement.outerHTML);
    for (const el of document.querySelectorAll('input, textarea, select')) push('a field\'s value', /** @type {HTMLInputElement} */ (el).value);
    const w = /** @type {any} */ (window).ex02;
    push('the page state', w.store());
    for (const [k, v] of Object.entries(w)) if (typeof v !== 'function') push(`window.ex02.${k}`, v);
    return out;
  });
}

/** The needles: the key, and a middle piece of it (never printed). @param {string} key */
const needlesOf = (key) => [key, key.slice(Math.floor(key.length / 3), Math.floor(key.length / 3) + 12)];

/**
 * Where the key is, of everything the page holds, its console and its cookies; [] when nowhere.
 * @param {import('playwright').Page} page @param {string[]} needles @param {string[]} consoleText
 */
async function whereIsKey(page, needles, consoleText) {
  const found = new Set();
  const has = (/** @type {string} */ t) => needles.some((n) => t.includes(n));
  for (const [where, text] of await haystacks(page)) if (has(text)) found.add(where);
  if (consoleText.some(has)) found.add('a console message');
  for (const c of await page.context().cookies()) if (has(`${c.name}=${c.value}`)) found.add('a cookie');
  return [...found].sort();
}

// ---- the page --------------------------------------------------------------------------------------------------------

/** The state's ask, once it is done. @param {import('playwright').Page} page @param {any} input */
async function askAndWait(page, input) {
  return page.evaluate((i) => /** @type {any} */ (window).ex02.ask(i), input);
}

/** @param {import('playwright').Page} page */
async function sideWords(page) {
  return page.evaluate(() => {
    const t = (/** @type {string} */ id) => document.querySelector(`[data-testid="${id}"]`);
    /** @type {Record<string, any>} */ const out = {};
    for (const v of ['grounded', 'schema']) {
      out[v] = {
        outcome: t(`${v}-status`)?.getAttribute('data-outcome') ?? null,
        status: t(`${v}-status`)?.textContent ?? '',
        advice: t(`${v}-advice`)?.textContent ?? null,
        verdict: t(`${v}-verdict`)?.getAttribute('data-verdict') ?? null,
        verdictText: t(`${v}-verdict`)?.textContent ?? '',
        usage: t(`${v}-usage`)?.textContent ?? null,
        prompt: t(`${v}-prompt`)?.textContent ?? '',
      };
    }
    out.compared = t('differences-provider')?.textContent ?? (t('differences-both-correct') ? 'both correct' : t('differences') ? `${document.querySelectorAll('[data-testid="difference"]').length} differences` : 'nothing');
    out.differences = [...document.querySelectorAll('[data-testid="difference"]')].map((d) => d.getAttribute('data-kind'));
    return out;
  });
}

/** @param {import('playwright').Page} page @param {string} key */
async function checkKey(page, key) {
  await page.fill('[data-testid="openai-key"]', key, { timeout: 15000 });
  await page.click('[data-testid="openai-check"]');
  await page.waitForFunction(() => ['held', 'refused'].includes(/** @type {any} */ (window).ex02.store().providers?.openai?.key ?? ''), null, { timeout: WAIT_MS });
  return page.evaluate(() => {
    const st = /** @type {any} */ (window).ex02.store().providers.openai;
    const sel = /** @type {HTMLSelectElement | null} */ (document.querySelector('[data-testid="openai-model"]'));
    return {
      key: st.key, model: st.model, models: st.models, problem: st.problem,
      field: /** @type {HTMLInputElement} */ (document.querySelector('[data-testid="openai-key"]')).value,
      words: document.querySelector('[data-testid="openai-key-state"]')?.textContent ?? '',
      options: sel ? [...sel.options].map((o) => o.value) : [],
      optionWords: sel ? [...sel.options].map((o) => o.textContent) : [],
      selected: sel?.value ?? null,
      badge: document.querySelector('[data-testid="provider-openai-state"]')?.textContent ?? '',
    };
  });
}

const server = await start({ example: '02-wasm-text2cypher', ...(distDir ? { dist: path.resolve(distDir) } : {}) });
const base = server.base;
const origin = new URL(base).origin;
/** Offline, the mock: an HTTPS server Chromium reaches for api.openai.com. */
const mockServer = live ? null : https.createServer(tlsFiles(), serveMock);
if (mockServer) await new Promise((r) => /** @type {any} */ (mockServer).listen(0, '127.0.0.1', () => r(undefined)));
const mockPort = mockServer ? /** @type {import('node:net').AddressInfo} */ (mockServer.address()).port : 0;
// every host but the page's server and OpenAI's resolves to nothing; offline, OpenAI's to the mock
const rules = mockServer ? `MAP api.openai.com 127.0.0.1:${mockPort}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1` : 'MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE api.openai.com';
// --live types the real key into the page with page.fill, which Playwright's protocol log (DEBUG=pw:*) would print
if (live && /pw:|\*/.test(process.env.DEBUG ?? '')) throw new Error('--live: unset DEBUG first');
// Chromium does not inherit a key from the environment either
const browser = await chromium.launch({ args: [`--host-resolver-rules=${rules}`], env: { ...process.env, OPENAI_API_KEY: '' } });
/** @type {string[]} */ const consoleText = [];

try {
  // offline, the mock's self-signed certificate is accepted; live, nothing is relaxed
  const ctx = await browser.newContext(live ? {} : { ignoreHTTPSErrors: true });
  await ctx.addInitScript(() => {
    /** @type {any} */ (window).__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => /** @type {any} */ (window).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    // every message the page posts to a worker, a port or a channel, as text (binary payloads decoded), for the key search
    /** @type {any} */ (window).__posted = [];
    const text = (/** @type {any} */ v) => { try { if (v instanceof ArrayBuffer) return new TextDecoder().decode(v); if (ArrayBuffer.isView(v)) return new TextDecoder().decode(v.buffer); return JSON.stringify(v) ?? String(v); } catch { return String(v); } };
    for (const C of [Worker, MessagePort, BroadcastChannel]) {
      const orig = C.prototype.postMessage;
      C.prototype.postMessage = /** @type {any} */ (function (/** @type {any} */ m, /** @type {any} */ ...rest) { /** @type {any} */ (window).__posted.push(text(m)); return /** @type {any} */ (orig).call(this, m, ...rest); });
    }
  });
  // nothing is routed, so the browser's own CORS checks apply to OpenAI's answers (NOTES B1); a request
  // to any other host than the page's and OpenAI's is noted (it resolves to nothing)
  ctx.on('request', (r) => {
    const u = new URL(r.url());
    if (!/^https?:$/.test(u.protocol) || u.origin === origin || u.origin === API) return;
    foreign.push(`${u.origin}${u.pathname}`);
  });
  /** @param {import('playwright').Page} p */
  const watch = (p) => {
    p.on('console', (m) => consoleText.push(m.text()));
    p.on('pageerror', (e) => consoleText.push(String(e?.message ?? e)));
    p.on('requestfailed', (r) => { if (r.url().startsWith(API)) aborted.push(`${new URL(r.url()).pathname} ${r.failure()?.errorText ?? ''}`); });
    p.on('dialog', (d) => d.dismiss());
    p.setDefaultTimeout(WAIT_MS);
  };
  const page = await ctx.newPage();
  watch(page);
  /** @param {string} url */
  const open = async (/** @type {import('playwright').Page} */ p, url) => {
    await p.goto(url);
    await p.waitForFunction(() => ['1', 'failed'].includes(document.body.dataset.ready ?? ''), null, { timeout: WAIT_MS });
  };

  if (live) await runLive(page, open);
  else await runOffline(page, ctx, open, watch);
} catch (e) {
  failed++;
  process.stderr.write(`openai.mjs: FAIL: ${scrub(String(/** @type {any} */ (e)?.message ?? e).split('\n')[0])}\n`);
  say('', `the run stopped: ${scrub(String(/** @type {any} */ (e)?.message ?? e).split('\n')[0])}`);
} finally {
  await browser.close();
  await server.close();
  for (const r of held) r.destroy();
  mockServer?.closeAllConnections();
  await new Promise((r) => (mockServer ? mockServer.close(() => r(undefined)) : r(undefined)));
  // the report is searched before it is written or printed: a line that holds the key is replaced, and fails the run
  for (let i = 0; i < lines.length; i++) {
    if (secrets.some((n) => lines[i].includes(n))) { failed++; lines[i] = scrub(lines[i]); process.stderr.write(`openai.mjs: FAIL: line ${i + 1} of the report held the key (replaced)\n`); }
  }
  process.exitCode = failed ? 1 : 0;
  if (live) process.stdout.write(`${lines.join('\n')}\n`);
  else { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, `${lines.join('\n')}\n`); }
}
process.exitCode = failed ? 1 : 0;

// ---- offline ----------------------------------------------------------------------------------------------------------

/**
 * @param {import('playwright').Page} page @param {import('playwright').BrowserContext} ctx
 * @param {(p: import('playwright').Page, url: string) => Promise<void>} open @param {(p: import('playwright').Page) => void} watch
 */
async function runOffline(page, ctx, open, watch) {
  const needles = needlesOf(FAKE);
  secrets = needles;
  /** After a step: the key is nowhere the page keeps anything. @param {string} step */
  const nowhere = async (step, p = page) => {
    const where = await whereIsKey(p, needles, consoleText);
    say(`  the key is in no storage, URL, console message, HTML, field, page state or message to a worker: ${check(where.length === 0, `${step}: the key is in ${where.join(', ')}`)}`);
  };
  /** Chat requests from index `from` on. @param {number} from */
  const chats = (from) => calls.slice(from).filter((c) => c.path === '/v1/chat/completions');

  say('# The OpenAI provider on the page (harness/openai.mjs): dist/ as GitHub Pages serves it, Chromium, every request to api.openai.com answered here');
  say('', `the key used: an obviously fake one, ${JSON.stringify(FAKE.slice(0, 8))}… (never a real key)`, '');

  await open(page, `${base}?test=1&provider=openai`);
  const boot = await page.evaluate(() => ({ ready: document.body.dataset.ready, csp: document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '' }));
  say('## the page and its CSP', '');
  const connect = /connect-src ([^;]*)/.exec(boot.csp)?.[1] ?? '';
  say(`the store is loaded: ${check(boot.ready === '1', 'the page boots with the store loaded')}`);
  say(`connect-src: ${connect}`);
  check(connect.split(/\s+/).includes(API), 'api.openai.com is in connect-src');
  const blocked = await page.evaluate(async () => { try { await fetch('https://example.org/probe', { method: 'POST', body: 'x' }); return 'answered'; } catch { return 'blocked'; } });
  await page.waitForTimeout(200);
  const csp = await page.evaluate(() => /** @type {any} */ (window).__csp);
  say(`a fetch to https://example.org from the page: ${blocked}, the CSP reports ${JSON.stringify(csp)}, and no request left the page: ${check(blocked === 'blocked' && csp.length === 1 && csp[0].startsWith('connect-src https://example.org') && foreign.length === 0, 'a fetch to another origin is blocked by the CSP')}`);
  await page.evaluate(() => { /** @type {any} */ (window).__csp.length = 0; });
  const start0 = await page.evaluate(() => ({
    checked: /** @type {HTMLInputElement} */ (document.querySelector('[data-testid="provider-openai"]')).checked,
    badge: document.querySelector('[data-testid="provider-openai-state"]')?.textContent ?? '',
    field: document.querySelector('[data-testid="openai-key"]')?.getAttribute('type'),
    attrs: ['autocomplete', 'spellcheck'].map((a) => `${a}=${document.querySelector('[data-testid="openai-key"]')?.getAttribute(a)}`).join(' '),
    info: [...document.querySelectorAll('[data-testid="openai-info"] p')].map((p) => p.textContent).join(' '),
    ask: /** @type {HTMLButtonElement} */ (document.querySelector('[data-testid="ask"]')).disabled,
  }));
  await page.fill('[data-testid="question"]', qById('ceo-microsoft').question);
  const hint0 = await page.evaluate(() => ({ disabled: /** @type {HTMLButtonElement} */ (document.querySelector('[data-testid="ask"]')).disabled, hint: document.querySelector('[data-testid="ask-hint"]')?.textContent ?? '' }));
  say('', '## before a key', '');
  say(`?provider=openai picks OpenAI (${start0.checked}), which says "${start0.badge}"; the field is a ${start0.field} field (${start0.attrs})`);
  say(`beside it: ${one(start0.info)}`);
  check(start0.checked && start0.badge === 'no key' && start0.field === 'password' && start0.attrs === 'autocomplete=off spellcheck=false', 'the key field is a password field, autocomplete off, no spellcheck');
  check(/never|Nothing from the store is sent/.test(start0.info) && /billed/.test(start0.info) && /spend limit/.test(start0.info) && /revoke/.test(start0.info) && /cannot protect/.test(start0.info), 'the panel says what is sent, the billing, the project key and what the page cannot protect');
  await page.click('[data-testid="openai-limits"]');
  await page.waitForSelector('[data-testid="openai-limits-dialog"]');
  const limits = one(await page.textContent('[data-testid="openai-limits-dialog"]') ?? '');
  await page.keyboard.press('Escape');
  say(`"what this page cannot protect" opens a dialog naming the origin, extensions, a compromised script, devtools and the password manager: ${check(/origin/.test(limits) && /extensions/.test(limits) && /compromised script/.test(limits) && /developer tools/.test(limits) && /password manager/.test(limits), 'the limits dialog lists what the page cannot protect')}`);
  say(`with a question typed and no key, Ask is disabled (${hint0.disabled}) and the page says: ${JSON.stringify(hint0.hint)}: ${check(hint0.disabled && /check it/.test(hint0.hint), 'no key: Ask is disabled and says why')}`);
  say(`requests to api.openai.com so far: ${check(calls.length === 0, 'nothing is sent to OpenAI before a key is checked') === 'yes' ? 'none' : calls.length}`);
  await nowhere('before a key');

  // ---- the key check ----------------------------------------------------------------------------------------------------
  say('', '## the key check: GET /v1/models first, before anything else', '');
  mode.models = 'bad-key';
  let from = calls.length;
  const refused = await checkKey(page, FAKE);
  let sent = calls.slice(from);
  say(`a key OpenAI refuses (its 401 quotes the key back, NOTES O5): the page sent ${sent.map((c) => `${c.method} ${c.path}`).join(', ')}, with the key in the Authorization header: ${check(sent.length === 1 && sent[0].method === 'GET' && sent[0].url === `${API}/v1/models` && sent[0].auth, 'a key check is one GET /v1/models with the key in the Authorization header')}`);
  say(`  it says "${refused.badge}": ${JSON.stringify(refused.words)}; the field is emptied: ${check(refused.key === 'refused' && refused.field === '' && /refused this key/.test(refused.words) && refused.problem?.message === 'the provider refused the API key (HTTP 401)', 'a refused key: fixed text, the field emptied, nothing kept')}`);
  await nowhere('a refused key');

  mode.models = 'without-sol';
  from = calls.length;
  const noSol = await checkKey(page, FAKE);
  say(`an account without gpt-6.2-sol: ${noSol.options.join(', ')}; chosen: ${noSol.selected}: ${check(noSol.key === 'held' && noSol.selected === 'gpt-6.2-astra' && noSol.model === 'gpt-6.2-astra' && canon(noSol.options) === canon(WANT_ORDER.filter((m) => m !== 'gpt-6.2-sol')), 'without sol, the first of the known models is chosen')}`);
  await page.click('[data-testid="openai-forget"]');
  await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().providers.openai.key === 'none');

  mode.models = 'account';
  from = calls.length;
  const held = await checkKey(page, FAKE);
  sent = calls.slice(from);
  say(`the account lists ${ACCOUNT.length} models: ${ACCOUNT.map((m) => m.id).join(', ')}`);
  say(`the page offers ${held.options.length}, the known ones first: ${held.optionWords.join(' | ')}`);
  check(canon(held.options) === canon(WANT_ORDER), `the model list is filtered and ordered (${held.options.join(', ')})`);
  say(`chosen: ${held.selected}; the provider says "${held.badge}"; the field is emptied: ${check(held.key === 'held' && held.selected === 'gpt-6.2-sol' && held.model === 'gpt-6.2-sol' && held.badge === 'key held' && held.field === '', 'an accepted key: gpt-6.2-sol chosen, the field emptied')}`);
  say(`the check sent ${sent.map((c) => `${c.method} ${c.path}`).join(', ')} and no chat request: ${check(sent.length === 1 && sent[0].path === '/v1/models' && sent[0].auth && !sent[0].cookie, 'an accepted key: one GET /v1/models, no cookie')}`);
  const heldWords = one(await page.evaluate(() => [...document.querySelectorAll('[data-testid="openai-held"] p, [data-testid="openai-held"] button')].map((e) => e.textContent).join(' | ')));
  say(`the page shows: ${JSON.stringify(heldWords)}`);
  check(/held in this tab's memory/.test(heldWords) && /Forget key/.test(heldWords), 'the page says a key is held in memory, with Forget key');
  await page.evaluate(() => {
    const s = /** @type {HTMLSelectElement} */ (document.querySelector('[data-testid="openai-model"]'));
    const o = document.createElement('option');
    o.value = 'gpt-not-offered'; o.textContent = 'gpt-not-offered'; o.id = 'injected';
    s.append(o); s.value = 'gpt-not-offered'; s.dispatchEvent(new Event('change'));
  });
  const afterBogus = await page.evaluate(() => /** @type {any} */ (window).ex02.store().providers.openai.model);
  await page.evaluate(() => { document.getElementById('injected')?.remove(); });
  await page.selectOption('[data-testid="openai-model"]', 'gpt-6-luna');
  const afterLuna = await page.evaluate(() => /** @type {any} */ (window).ex02.store().providers.openai.model);
  await page.selectOption('[data-testid="openai-model"]', 'gpt-6.2-sol');
  say(`a model the list does not offer, forced into the drop-down: the model stays ${afterBogus}; one it offers (gpt-6-luna) is taken: ${check(afterBogus === 'gpt-6.2-sol' && afterLuna === 'gpt-6-luna', 'only an offered model can be chosen')}`);
  const tokensLine = one(await page.textContent('[data-testid="openai-tokens"]') ?? '');
  say(`before sending: ${JSON.stringify(tokensLine)}: ${check(/about [\d,]+ tokens to the schema side and about [\d,]+ tokens to the grounded side/.test(tokensLine), 'the prompt tokens of one question are shown before sending')}`);
  await nowhere('an accepted key');

  // ---- one full ask -----------------------------------------------------------------------------------------------------
  say('', '## one full ask: both sides answered, run and scored', '');
  const fullQ = qById('customers-goldman-sachs');
  from = calls.length;
  await page.fill('[data-testid="question"]', fullQ.question);
  await page.click('[data-testid="ask"]');
  await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().ask?.phase === 'done' && !/** @type {any} */ (window).ex02.store().busy, null, { timeout: WAIT_MS });
  const st = await page.evaluate(() => /** @type {any} */ (window).ex02.store().ask);
  const words = await sideWords(page);
  const asked = chats(from);
  say(`${fullQ.id}: ${asked.length} chat requests, in order ${asked.map((c) => c.variant).join(', ')}: ${check(asked.length === 2 && asked[0].variant === 'grounded' && asked[1].variant === 'schema', 'two chat requests, the grounded side first')}`);
  for (const c of asked) {
    const v = /** @type {'schema'|'grounded'} */ (c.variant);
    const b = c.body ?? {};
    /** @type {string[]} */ const bad = [];
    if (c.method !== 'POST' || c.url !== `${API}/v1/chat/completions`) bad.push(`${c.method} ${c.url}`);
    if (!c.auth) bad.push('the Authorization header is not the key');
    if (c.contentType !== 'application/json') bad.push(`content-type ${c.contentType}`);
    if (c.cookie) bad.push('a cookie');
    if (c.referer !== null) bad.push('a referer');
    const fields = Object.keys(b).sort().join(', ');
    if (fields !== 'max_completion_tokens, messages, model, reasoning_effort, response_format') bad.push(`fields ${fields}`);
    if (b.model !== 'gpt-6.2-sol') bad.push(`model ${b.model}`);
    const m = b.messages ?? [];
    if (m.length !== 2 || m[0]?.role !== 'system' || m[1]?.role !== 'user' || Object.keys(m[0]).length !== 2 || Object.keys(m[1]).length !== 2) bad.push('not one system and one user message');
    if (m[0]?.content !== st.sides[v].prompt.text) bad.push('the system message is not the side\'s prompt');
    if (m[1]?.content !== fullQ.question) bad.push('the user message is not the question');
    const rf = b.response_format ?? {};
    if (rf.type !== 'json_schema' || rf.json_schema?.strict !== true || rf.json_schema?.name !== REPLY_SCHEMA_NAME || canon(rf.json_schema?.schema) !== canon(REPLY_SCHEMA) || Object.keys(rf.json_schema ?? {}).length !== 3) bad.push('response_format is not the strict reply schema');
    if (b.max_completion_tokens !== 8000) bad.push(`max_completion_tokens ${b.max_completion_tokens}`);
    if (b.reasoning_effort !== 'low') bad.push(`reasoning_effort ${b.reasoning_effort}`);
    for (const k of ['temperature', 'top_p', 'seed', 'max_tokens']) if (k in b) bad.push(`it sends ${k}`);
    say(`  the ${v} request: POST ${new URL(c.url).pathname}, Authorization with the key, ${fields}; model ${b.model}, the system message is the ${st.sides[v].prompt.name} prompt (${st.sides[v].prompt.chars} characters) and the user message the question; response_format ${rf.type} "${rf.json_schema?.name}" strict ${rf.json_schema?.strict}; max_completion_tokens ${b.max_completion_tokens}, reasoning_effort ${b.reasoning_effort}; no temperature, top_p, seed, cookie or referer: ${check(!bad.length, `the ${v} request: ${bad.join('; ')}`)}`);
  }
  // nothing from the store: the schema side's request went out after the grounded side's rows were in the tab
  const cells = [...new Set(st.sides.grounded.run.rows.flatMap((/** @type {any} */ r) => Object.values(r)).filter((/** @type {any} */ x) => typeof x === 'string' && x.length >= 3 && !fullQ.question.includes(x)))];
  const schemaBody = JSON.stringify(asked.find((c) => c.variant === 'schema')?.body ?? {});
  const leaked = cells.filter((x) => schemaBody.includes(/** @type {string} */ (x)));
  say(`  nothing from the store: none of the ${cells.length} values in the grounded side's rows is in the schema side's request, sent after them: ${check(cells.length > 0 && leaked.length === 0, `store values in a request: ${leaked.slice(0, 3).join(', ')}`)}`);
  for (const v of /** @type {const} */ (['grounded', 'schema'])) {
    const s = st.sides[v];
    say(`  ${v}: reply ${s.reply.outcome}, run ${s.run.outcome} (${s.run.total ?? 0} rows), ${s.score?.verdict}; ${words[v].usage ?? 'NO USAGE LINE'}`);
    check(s.reply.outcome === 'ok' && ['rows', 'empty'].includes(s.run.outcome) && !!s.score && s.reply.cypher === recording.replies[fullQ.id][v].reply.cypher, `the ${v} side is answered, run and scored`);
    const u = USAGE[v];
    check(!!words[v].usage && words[v].usage.includes(u.prompt_tokens.toLocaleString('en-US')) && words[v].usage.includes(`${u.completion_tokens} completion`), `the ${v} side shows the usage the API reported`);
  }
  say(`  what the ontology changed: ${words.differences.join(', ') || 'nothing'}`);
  await nowhere('an ask');

  // the focused prompt, by the switch
  await page.click('[data-testid="openai-prompt-focused"]');
  const focusedLine = one(await page.textContent('[data-testid="openai-tokens"]') ?? '');
  const fq = qById('ceo-microsoft');
  from = calls.length;
  const fst = await askAndWait(page, { question: fq.question, questionId: fq.id });
  const fcalls = chats(from);
  const fg = fcalls.find((c) => c.variant === 'grounded');
  say(`the switch to the focused prompt: ${JSON.stringify(focusedLine)}`);
  say(`  ${fq.id}: the grounded request's system message is the ${fst.sides.grounded.prompt.name} prompt (${fst.retrieval?.elements?.length ?? 0} elements retrieved, ${fst.retrieval?.mode}): ${check(fst.choice.grounded === 'focused' && fst.sides.grounded.prompt.name === 'focused' && fg?.body?.messages?.[0]?.content === fst.sides.grounded.prompt.text && fst.sides.schema.prompt.name === 'schema-only', 'the switch sends the focused prompt to the grounded side')}; verdicts ${fst.sides.grounded.score?.verdict}, ${fst.sides.schema.score?.verdict}`);
  await page.click('[data-testid="openai-prompt-full"]');

  // a layer's switch reaches the request: worked examples switched off in the dialog, the next grounded request's system
  // message is the prompt the harness builds without them, byte for byte (the schema side is unchanged)
  await page.click('[data-testid="prompt-anatomy"]');
  await page.waitForSelector('[data-testid="prompt-dialog"]');
  await page.click('[data-testid="layer-cookbook"]', { force: true });
  await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().layersOff.join() === 'cookbook');
  await page.keyboard.press('Escape');
  from = calls.length;
  await page.fill('[data-testid="question"]', fq.question);
  await page.click('[data-testid="ask"]');
  await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().ask?.phase === 'done' && !/** @type {any} */ (window).ex02.store().busy, null, { timeout: WAIT_MS });
  const lyr = chats(from);
  const lyrG = lyr.find((c) => c.variant === 'grounded')?.body?.messages?.[0]?.content;
  const lyrS = lyr.find((c) => c.variant === 'schema')?.body?.messages?.[0]?.content;
  const { doc: ontology } = openDocument();
  const without = groundedPrompt(ontology, { layers: layersFor({ grounded: 'full' }, ['cookbook']) }).text;
  const whole = groundedPrompt(ontology).text;
  say(`a layer switched off in the dialog (worked examples): the next grounded request carries the prompt without them, ${without.length} of ${whole.length} characters, byte for byte; the schema side's is as before: ${check(lyrG === without && without !== whole && lyrS === asked.find((c) => c.variant === 'schema')?.body?.messages?.[0]?.content, 'a layer switch does not reach the request')}`);
  await page.click('[data-testid="prompt-anatomy"]');
  await page.waitForSelector('[data-testid="prompt-dialog"]');
  await page.click('[data-testid="layer-cookbook"]', { force: true });
  await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().layersOff.length === 0);
  await page.keyboard.press('Escape');

  // ---- failures ---------------------------------------------------------------------------------------------------------
  say('', '## every failure a stated outcome, with what to do, and never judged a wrong answer', '');
  const failQ = qById('ceo-microsoft');
  /** @type {Array<[string, string, string]>} */
  const FAILURES = [
    ['a key revoked after the check (401)', 'revoked', 'bad-key'],
    ['no quota (429 insufficient_quota)', 'no-quota', 'no-quota'],
    ['a rate limit (429 rate_limit_exceeded)', 'rate-limit', 'rate-limit'],
    ['a model that rejects the request\'s parameters (400 unsupported_parameter)', 'bad-request', 'bad-request'],
    ['a refusal', 'refusal', 'refusal'],
    ['a reply cut off at the token limit', 'truncated', 'truncated'],
    ['the network fails', 'network', 'network'],
    ['a redirect, which the page must not follow', 'redirect', 'network'],
    ['a chat request refused without CORS headers (NOTES O4)', 'no-cors', 'network'],
  ];
  for (const [what, m, want] of FAILURES) {
    mode.chat = m;
    const a = await askAndWait(page, { question: failQ.question, questionId: failQ.id });
    const w = await sideWords(page);
    const ok = ['grounded', 'schema'].every((v) => a.sides[v].reply.outcome === want && a.sides[v].score?.verdict === 'not-scored' && w[v].outcome === want && w[v].verdict === 'not-scored' && !!w[v].advice)
      && /^Not compared/.test(w.compared) && a.differences.length === 0;
    say(`${what}: both sides ${a.sides.grounded.reply.outcome}, not judged, not compared: ${check(ok, `${what}: ${JSON.stringify({ g: a.sides.grounded.reply.outcome, s: a.sides.schema.reply.outcome, v: a.sides.grounded.score?.verdict })}`)}`);
    say(`  "${clip(one(w.grounded.status), 220)}"`);
    say(`  what to do: "${one(w.grounded.advice ?? '')}"`);
    if (m === 'refusal' || m === 'truncated') say(`  the verdict: "${one(w.grounded.verdictText)}"`);
    await nowhere(what);
  }
  mode.chat = 'recorded';
  say(`a redirect to ${API}/v1/redirected was not followed: ${check(!calls.some((c) => c.path === '/v1/redirected'), 'the page followed a redirect')}`);
  await nowhere('the failures');

  // ---- cancel ---------------------------------------------------------------------------------------------------------
  say('', '## cancel, and the elapsed time of a slow request', '');
  mode.chat = 'hang';
  from = calls.length;
  let abortedFrom = aborted.length;
  let pending = askAndWait(page, { question: failQ.question, questionId: failQ.id });
  await page.waitForSelector('[data-testid="grounded-elapsed"]');
  await page.waitForFunction(() => /^[1-9]\d* s$/.test(document.querySelector('[data-testid="grounded-elapsed"]')?.textContent ?? ''), null, { timeout: 15000 });
  const slow = await page.evaluate(() => {
    const st = document.querySelector('[data-testid="grounded-status"]');
    return { words: [...(st?.childNodes ?? [])].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim(), elapsed: st?.querySelector('[data-testid="grounded-elapsed"]')?.textContent ?? '', cancel: st?.querySelector('[data-testid="cancel"]')?.textContent ?? '' };
  });
  await page.click('[data-testid="cancel"]');
  let a = await pending;
  let w = await sideWords(page);
  for (let i = 0; i < 50 && aborted.length - abortedFrom < 1; i++) await page.waitForTimeout(100);
  say(`a request that does not answer: the side says "${slow.words}", counts the seconds it has waited (${/^\d+ s$/.test(slow.elapsed) ? 'N s' : JSON.stringify(slow.elapsed)}) and offers "${slow.cancel}": ${check(slow.words === 'Waiting for gpt-6.2-sol at OpenAI' && /^[1-9]\d* s$/.test(slow.elapsed) && slow.cancel === 'Cancel', 'a slow request shows the time it has taken, and Cancel')}`);
  say(`Cancel: grounded ${a.sides.grounded.reply.outcome} ("${one(w.grounded.status)}"), schema ${a.sides.schema.reply.outcome}; ${chats(from).length} chat request sent, ${aborted.length - abortedFrom} aborted by the page; not judged: ${check(a.sides.grounded.reply.outcome === 'cancelled' && a.sides.schema.reply.outcome === 'cancelled' && chats(from).length === 1 && aborted.length - abortedFrom === 1 && a.sides.grounded.score?.verdict === 'not-scored', 'Cancel aborts the request in flight and sends nothing more')}`);
  say(`  what to do: "${one(w.grounded.advice ?? '')}"`);
  await nowhere('a cancelled ask');

  // ---- Forget key, with a request in flight ------------------------------------------------------------------------------------
  say('', '## Forget key, with a request in flight', '');
  from = calls.length;
  abortedFrom = aborted.length;
  pending = askAndWait(page, { question: failQ.question, questionId: failQ.id });
  await page.waitForSelector('[data-testid="grounded-elapsed"]');
  await page.click('[data-testid="openai-forget"]');
  a = await pending;
  w = await sideWords(page);
  for (let i = 0; i < 50 && aborted.length - abortedFrom < 1; i++) await page.waitForTimeout(100);
  const gone = await page.evaluate(() => ({
    st: /** @type {any} */ (window).ex02.store().providers.openai,
    options: document.querySelectorAll('[data-testid="openai-model"] option').length,
    field: !(/** @type {HTMLElement} */ (document.querySelector('[data-testid="openai-key"]')).closest('[hidden]')),
    ask: /** @type {HTMLButtonElement} */ (document.querySelector('[data-testid="ask"]')).disabled,
  }));
  say(`Forget key: the ask stops (${a.sides.grounded.reply.outcome}: "${a.sides.grounded.reply.message}"), ${aborted.length - abortedFrom} request aborted; the key, the model list (${gone.options} options) and the model are gone, the field is back and Ask is disabled: ${check(a.sides.grounded.reply.outcome === 'cancelled' && a.sides.schema.reply.outcome === 'cancelled' && aborted.length - abortedFrom === 1 && gone.st.key === 'none' && gone.st.models.length === 0 && gone.st.model === null && gone.options === 0 && gone.field && gone.ask, 'Forget key clears the key, the models and the request in flight')}`);
  mode.chat = 'recorded';
  await nowhere('a forgotten key');

  // ---- a timeout, under Playwright's clock -------------------------------------------------------------------------------------
  say('', `## a timeout: no answer within ${OPENAI_TIMEOUT_MS / 1000} s (Playwright's clock, on a second page)`, '');
  const page2 = await ctx.newPage();
  watch(page2);
  await page2.clock.install();
  await open(page2, `${base}?test=1&provider=openai`);
  await checkKey(page2, FAKE);
  mode.chat = 'hang';
  from = calls.length;
  pending = askAndWait(page2, { question: failQ.question, questionId: failQ.id });
  for (let i = 0; i < 2; i++) {
    await page2.waitForFunction(() => document.querySelector('[data-testid="grounded-elapsed"], [data-testid="schema-elapsed"]') !== null);
    const n = chats(from).length;
    await page2.clock.fastForward(OPENAI_TIMEOUT_MS + 1000);
    if (i === 0) await page2.waitForFunction(() => document.querySelector('[data-testid="grounded-status"]')?.getAttribute('data-outcome') === 'timeout');
    void n;
  }
  a = await pending;
  w = await sideWords(page2);
  say(`both requests time out: grounded ${a.sides.grounded.reply.outcome} ("${one(w.grounded.status)}"), schema ${a.sides.schema.reply.outcome}; not judged: ${check(a.sides.grounded.reply.outcome === 'timeout' && a.sides.schema.reply.outcome === 'timeout' && a.sides.grounded.score?.verdict === 'not-scored' && chats(from).length === 2, 'a request with no answer times out, and is not judged')}`);
  say(`  what to do: "${one(w.grounded.advice ?? '')}"`);
  mode.chat = 'recorded';
  await nowhere('a timeout', page2);
  await page2.close();

  // ---- a reload ---------------------------------------------------------------------------------------------------------------
  say('', '## a reload forgets the key', '');
  await checkKey(page, FAKE);
  await page.reload();
  await page.waitForFunction(() => ['1', 'failed'].includes(document.body.dataset.ready ?? ''), null, { timeout: WAIT_MS });
  const reloaded = await page.evaluate(() => ({ st: /** @type {any} */ (window).ex02.store().providers.openai, badge: document.querySelector('[data-testid="provider-openai-state"]')?.textContent ?? '' }));
  say(`after a reload with a key held: "${reloaded.badge}", ${reloaded.st.models.length} models: ${check(reloaded.st.key === 'none' && reloaded.st.models.length === 0 && reloaded.badge === 'no key', 'a reload forgets the key')}`);
  await nowhere('a reload');

  // ---- a link to a question, with no key held ------------------------------------------------------------------------------------
  say('', '## a link with ?provider=openai&ask=<question> and no key', '');
  from = calls.length;
  await open(page, `${base}?test=1&provider=openai&ask=${failQ.id}`);
  await page.waitForTimeout(500);
  const linked = await page.evaluate(() => ({
    ask: /** @type {any} */ (window).ex02.store().ask, box: /** @type {HTMLTextAreaElement | HTMLInputElement} */ (document.querySelector('[data-testid="question"]')).value,
    blamesRelate: document.body.innerText.includes('Relate could not run it'),
  }));
  say(`the question is put in the box, nothing is asked and nothing is sent (${calls.length - from} requests), and the page does not blame Relate: ${check(linked.ask == null && linked.box === failQ.question && calls.length === from && !linked.blamesRelate, 'a link to a question with no key asks nothing')}`);
  // an ask made anyway (the key was forgotten): both sides say they were not run, and a known question is not called "of your own"
  const stopped = await askAndWait(page, { question: failQ.question, questionId: failQ.id });
  const sw = await sideWords(page);
  say(`an ask with no key held: ${stopped.phase}; grounded "${one(sw.grounded.status)}", verdict ${sw.grounded.verdict ?? 'none'}: ${check(stopped.phase === 'failed' && stopped.sides.grounded.run.reason === 'ask-failed' && /^Not run: the ask stopped/.test(sw.grounded.status) && !/Relate could not run it/.test(sw.grounded.status) && !/of your own/.test(sw.grounded.verdictText) && calls.length === from, 'an ask with no key says it was not run, and does not blame Relate')}`);
  await nowhere('a link with no key');

  // ---- in all -----------------------------------------------------------------------------------------------------------------
  say('', '## in all', '');
  const byPath = /** @type {Record<string, number>} */ ({});
  // a request whose connection was dropped ('network') may be sent again by the browser, so those are not counted
  for (const c of calls) if (c.mode !== 'network') byPath[`${c.method} ${c.path}`] = (byPath[`${c.method} ${c.path}`] ?? 0) + 1;
  say(`requests to api.openai.com (less those whose connection the mock dropped, which the browser may send again): ${Object.entries(byPath).map(([k, n]) => `${k} ${n}`).join(', ')}, after CORS preflights (${preflights > 0 ? 'some' : 'NONE'}); each with the key in its Authorization header: ${check(calls.every((c) => c.auth) && preflights > 0, 'every request to OpenAI carries the key in its header, after a preflight')}`);
  say(`requests to any other host: ${foreign.length ? foreign.join(', ') : 'none'}: ${check(foreign.length === 0, `requests to another host: ${foreign.join(', ')}`)}`);
  const csp2 = await page.evaluate(() => /** @type {any} */ (window).__csp);
  say(`CSP violations after the probe: ${csp2.length ? csp2.join(' | ') : 'none'}: ${check(csp2.length === 0, `CSP violations: ${csp2.join(' | ')}`)}`);
}

// ---- live, by hand --------------------------------------------------------------------------------------------------------

/**
 * @param {import('playwright').Page} page @param {(p: import('playwright').Page, url: string) => Promise<void>} open
 */
async function runLive(page, open) {
  const key = process.env.OPENAI_API_KEY ?? '';
  if (!key) throw new Error('--live needs OPENAI_API_KEY in the environment (bash -c \'source ../../scripts/env.sh && node harness/openai.mjs --live\')');
  const needles = needlesOf(key);
  secrets = needles;
  const nowhere = async (/** @type {string} */ step) => {
    const where = await whereIsKey(page, needles, consoleText);
    say(`  the key is in no storage, URL, console message, HTML, field, page state or message to a worker (${step}): ${check(where.length === 0, `${step}: the key is in ${where.join(', ')}`)}`);
  };
  say(`# The OpenAI provider, live: the real API, model ${liveModel}`, '');
  await open(page, `${base}?test=1&provider=openai`);
  await page.fill('[data-testid="openai-key"]', key);
  await page.click('[data-testid="openai-check"]');
  await page.waitForFunction(() => ['held', 'refused'].includes(/** @type {any} */ (window).ex02.store().providers?.openai?.key ?? ''), null, { timeout: 60000 });
  const st = await page.evaluate(() => ({ st: /** @type {any} */ (window).ex02.store().providers.openai, field: /** @type {HTMLInputElement} */ (document.querySelector('[data-testid="openai-key"]')).value === '' }));
  say(`the key check (GET /v1/models): ${st.st.key}${st.st.problem ? ` (${st.st.problem.outcome}: ${st.st.problem.message})` : ''}; the field emptied: ${check(st.field, 'the field is emptied')}`);
  if (st.st.key !== 'held') { check(false, 'the key was not accepted'); return; }
  say(`the account's models, as the page offers them: ${st.st.models.join(', ')}`);
  check(st.st.models.includes(liveModel), `the account offers ${liveModel}`);
  await nowhere('an accepted key');
  await page.selectOption('[data-testid="openai-model"]', liveModel);
  let spend = 0;
  for (const id of liveQuestions) {
    const q = qById(id);
    if (!q) throw new Error(`no question ${id}`);
    await page.fill('[data-testid="question"]', q.question);
    await page.click('[data-testid="ask"]');
    await page.waitForFunction(() => /** @type {any} */ (window).ex02.store().ask?.phase === 'done' && !/** @type {any} */ (window).ex02.store().busy, null, { timeout: 300000 });
    const a = await page.evaluate(() => /** @type {any} */ (window).ex02.store().ask);
    say('', `${id}: ${q.question}`);
    for (const v of ['grounded', 'schema']) {
      const s = a.sides[v];
      const u = s.reply.usage ?? { prompt: 0, cached: 0, completion: 0, reasoning: 0 };
      const c = costOf(liveModel, u) ?? 0;
      spend += c;
      say(`  ${v}: reply ${s.reply.outcome}${s.reply.message ? ` (${s.reply.message})` : ''}, run ${s.run.outcome}, ${s.score?.verdict ?? '-'}; ${u.prompt} prompt tokens (${u.cached} cached), ${u.completion} completion (${u.reasoning} reasoning): $${c.toFixed(5)}`);
      if (s.reply.cypher) say(`    ${one(s.reply.cypher)}`);
    }
    say(`  what the ontology changed: ${a.differences.map((/** @type {any} */ d) => d.kind).join(', ') || 'nothing'}`);
    check(['grounded', 'schema'].every((v) => a.sides[v].reply.outcome === 'ok'), `${id}: both sides answered`);
    await nowhere(id);
  }
  say('', `the spend, at harness/prices.mjs's rates for ${liveModel}: $${spend.toFixed(4)}`);
  await page.click('[data-testid="openai-forget"]');
  await nowhere('forgotten');
  say(`requests to any other host: ${foreign.length ? foreign.join(', ') : 'none'}: ${check(foreign.length === 0, 'requests to another host')}`);
}
