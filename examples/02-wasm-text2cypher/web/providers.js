// @ts-check
/**
 * providers.js: the model transports behind one request shape. A pure ES module, with no imports and
 * no DOM, for the page and for Node (harness/llm-eval.mjs).
 *
 * One request, `{system, user, schema, schemaName?}`: the system text (a prompt of web/prompts.js),
 * the user text (the question) and the reply's JSON Schema (prompts.js REPLY_SCHEMA). Every transport
 * is `{id, kind, ask(request, meta?)}`, and `ask` resolves to an Answer:
 *
 *   {ok: true,  reply, text, usage, finish}                 the reply parsed as JSON
 *   {ok: false, problem, message, text, usage, finish}      the model answered, but not usably:
 *       problem is 'refusal' | 'truncated' | 'filtered' | 'empty' | 'invalid-json'
 *
 * usage is {prompt, completion, reasoning, cached, total} (token counts; 0 where the transport does
 * not say). A transport that cannot reach the model throws a ProviderError whose `outcome` is one of
 * OUTCOMES, which a page can show as it is:
 *
 *   bad-key        the provider refused the key (401, 403)
 *   no-quota       the account has no credit or hit its spend limit (429 with an insufficient-quota code)
 *   rate-limit     too many requests; `retryAfter` is the seconds the provider asked for, or null
 *   unknown-model  the model does not exist or the key may not use it (404, or code model_not_found)
 *   network        the request did not complete (fetch rejected); see KEY_MAY_BE_WRONG
 *   bad-request    the provider refused the request itself (400); the message says why
 *   server         a 5xx
 *   timeout        no answer in the time the caller allowed (a page's fetch that aborts says so)
 *   cancelled      the caller stopped the request (a page's Cancel or Forget key)
 *
 * The last two come from the caller's fetch: a ProviderError it throws passes through unchanged, so a
 * page that aborts a request can say why instead of reporting a network failure.
 *
 * OpenAI is reached by plain `fetch` to /v1/chat/completions; the caller passes the key and a fetch
 * function, so the module holds neither. The key may be a function that returns it, read at each
 * request: the page keeps its key in one variable (web/page-providers.js) and passes a getter. The key goes in one header, to the base URL given (default
 * https://api.openai.com), and into nothing else: no log, no error message, no cache. A provider's
 * own message can echo a key (its 401 quotes the whole key when it is malformed, else a prefix and
 * suffix), so every message is passed through redactKey before it is kept, and a bad-key outcome
 * carries fixed text instead (NOTES O5).
 * A wrong key on the chat endpoint answers without CORS headers, so a page cannot read the refusal:
 * `fetch` rejects with a TypeError that looks like a network failure (KEY_MAY_BE_WRONG says so in the
 * message). Check a key with validateKey, which reads /v1/models (whose 401 is readable), before the
 * first chat request.
 *
 * Seam for the in-browser model: `chatTransport({id, chat})` wraps a function
 * `chat({system, user, schema}) => Promise<string | {text, usage?}>`. web/llm.js's WebLLM engine
 * fits behind it with a few lines in the page (it asks for JSON mode with webllmResponseFormat());
 * nothing here imports it.
 *
 * The recorded transport answers from a recorded file (data/recorded/<model>.json, written by
 * harness/llm-eval.mjs --record) with no network, so the page can replay real replies. `ask` takes
 * `meta = {variant, question}`; the file says, per variant, the SHA-256 of the prompt it was made with, and
 * an answer carries `stale: true` when the system text now sent hashes differently (NOTES D21; the
 * provider's behaviours are NOTES O1 to O5).
 */

export const OUTCOMES = Object.freeze(['bad-key', 'no-quota', 'rate-limit', 'unknown-model', 'network', 'bad-request', 'server', 'timeout', 'cancelled']);

export const OPENAI_BASE = 'https://api.openai.com';

/** Why a `network` outcome from the chat endpoint may really be a wrong key. */
export const KEY_MAY_BE_WRONG = 'the request did not complete: no network, a blocked origin, or a key the provider rejected (a wrong key on the chat endpoint is answered without CORS headers, which a page cannot read)';

/** The reply's default name in a request (prompts.js REPLY_SCHEMA_NAME). */
export const DEFAULT_SCHEMA_NAME = 'cypher_reply';

export class ProviderError extends Error {
  /**
   * @param {string} outcome one of OUTCOMES
   * @param {string} message
   * @param {{status?: number|null, retryAfter?: number|null, code?: string|null}} [extra]
   */
  constructor(outcome, message, { status = null, retryAfter = null, code = null } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.outcome = outcome;
    this.status = status;
    this.retryAfter = retryAfter;
    this.code = code;
  }
}

/** @typedef {{system: string, user: string, schema: object, schemaName?: string}} ModelRequest */
/** @typedef {{prompt: number, completion: number, reasoning: number, cached: number, total: number}} Usage */
/** @typedef {{ok: true, reply: any, text: string, usage: Usage, finish: string|null}
 *   | {ok: false, problem: string, message: string, text: string|null, usage: Usage, finish: string|null}} Answer */

/** @type {Usage} */
const NO_USAGE = Object.freeze({ prompt: 0, completion: 0, reasoning: 0, cached: 0, total: 0 });

// ---- OpenAI: the request ---------------------------------------------------------------------------------

/**
 * Whether a model id is one of the reasoning families (gpt-5 and later, the o-series): these take
 * `reasoning_effort` and `max_completion_tokens`, and refuse `temperature`, `top_p` and `seed`.
 * @param {string} model
 */
export const isReasoningModel = (model) => /^(gpt-([5-9]|\d\d)|o\d)/.test(model);

/**
 * The effort the page and the harness ask for, by model. The GPT-6.2 models cannot turn reasoning off
 * (`none` is a 400), and the rest accept `low`, so it is `low` for every reasoning family. null: a
 * model that does not reason.
 * @param {string} model @returns {string|null}
 */
export function defaultEffort(model) {
  return isReasoningModel(model) ? 'low' : null;
}

/**
 * The /v1/chat/completions body for a model and a request: strict Structured Outputs, and per family
 * `reasoning_effort` with `max_completion_tokens` (which counts the reasoning, so it needs headroom).
 * Never a temperature, top_p, seed or max_tokens.
 * @param {string} model @param {ModelRequest} request
 * @param {{effort?: string|null, maxCompletionTokens?: number}} [options] effort: null sends none
 */
export function openaiBody(model, request, { effort = defaultEffort(model), maxCompletionTokens = 8000 } = {}) {
  /** @type {Record<string, any>} */
  const body = {
    model,
    messages: [
      { role: 'system', content: request.system },
      { role: 'user', content: request.user },
    ],
    response_format: {
      type: 'json_schema',
      json_schema: { name: request.schemaName ?? DEFAULT_SCHEMA_NAME, strict: true, schema: request.schema },
    },
    max_completion_tokens: maxCompletionTokens,
  };
  if (effort && isReasoningModel(model)) body.reasoning_effort = effort;
  return body;
}

// ---- OpenAI: the reply -----------------------------------------------------------------------------------

/** @param {any} u @returns {Usage} */
function readUsage(u) {
  if (!u || typeof u !== 'object') return { ...NO_USAGE };
  const prompt = Number(u.prompt_tokens) || 0;
  const completion = Number(u.completion_tokens) || 0;
  return {
    prompt,
    completion,
    reasoning: Number(u.completion_tokens_details?.reasoning_tokens) || 0,
    cached: Number(u.prompt_tokens_details?.cached_tokens) || 0,
    total: Number(u.total_tokens) || prompt + completion,
  };
}

/**
 * A chat completion (the parsed JSON of a 200) as an Answer. Checks the refusal before the content
 * (a refusal leaves content null) and `finish_reason` before parsing (`length` means the reasoning
 * ate the budget).
 * @param {any} json @returns {Answer}
 */
export function readOpenAIReply(json) {
  const usage = readUsage(json?.usage);
  const choice = json?.choices?.[0];
  const msg = choice?.message ?? {};
  const finish = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
  const text = typeof msg.content === 'string' ? msg.content : null;
  if (typeof msg.refusal === 'string' && msg.refusal) return { ok: false, problem: 'refusal', message: msg.refusal, text, usage, finish };
  if (finish === 'length') return { ok: false, problem: 'truncated', message: `the reply was cut off at the token limit after ${usage.completion} completion tokens (${usage.reasoning} of reasoning)`, text, usage, finish };
  if (finish === 'content_filter') return { ok: false, problem: 'filtered', message: 'the provider filtered the reply', text, usage, finish };
  if (text === null || !text.trim()) return { ok: false, problem: 'empty', message: 'the reply has no content', text, usage, finish };
  try {
    return { ok: true, reply: JSON.parse(text), text, usage, finish };
  } catch (e) {
    return { ok: false, problem: 'invalid-json', message: `the reply is not JSON: ${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}`, text, usage, finish };
  }
}

const escapeRegExp = (/** @type {string} */ s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A provider's text with the key it was given removed wherever it occurs, whatever characters it is
 * made of, then anything shaped like an API key (`sk-` and the characters a key is made of, its masked
 * middle `*` included), then the key's own masked form when it does not start with `sk-` (its first six
 * characters, a run of `*` or `.`, and its last four: how the provider quotes a key): each replaced by
 * `sk-...`. The key goes first, so a key with a character the generic pattern does not cover is
 * removed whole.
 * @param {string} text @param {string|null} [apiKey]
 */
export function redactKey(text, apiKey = null) {
  let out = String(text);
  if (apiKey && apiKey.length >= 4) out = out.split(apiKey).join('sk-...');
  out = out.replace(/sk-[A-Za-z0-9_*.-]*[A-Za-z0-9_*]/g, 'sk-...');
  if (apiKey && apiKey.length >= 12) {
    const head = escapeRegExp(apiKey.slice(0, 6));
    const tail = escapeRegExp(apiKey.slice(-4));
    out = out.replace(new RegExp(`${head}[*.]{3,}(?:${tail})?`, 'g'), 'sk-...').replace(new RegExp(`[*.]{3,}${tail}`, 'g'), 'sk-...');
  }
  return out;
}

/** The text of a bad-key outcome: the provider's own message is not kept. */
export const BAD_KEY_MESSAGE = 'the provider refused the API key';

/**
 * An error response as a ProviderError. Reads error.code and error.type, never the status alone. The
 * provider's message is kept after redactKey, except for a bad-key outcome, whose text is fixed.
 * @param {number} status @param {any} body the parsed error JSON, or null @param {string|null} [retryAfterHeader]
 * @param {string|null} [apiKey] the key that was sent, to be removed from the message
 */
export function openaiError(status, body, retryAfterHeader = null, apiKey = null) {
  const e = body?.error ?? {};
  const code = typeof e.code === 'string' ? e.code : null;
  const type = typeof e.type === 'string' ? e.type : null;
  const message = redactKey(typeof e.message === 'string' && e.message ? e.message : `HTTP ${status}`, apiKey);
  const seconds = retryAfterHeader != null && retryAfterHeader !== '' && Number.isFinite(Number(retryAfterHeader)) ? Number(retryAfterHeader) : null;
  const make = (/** @type {string} */ outcome, /** @type {string} */ text = message) => new ProviderError(outcome, text, { status, code, retryAfter: seconds });
  if (status === 401 || status === 403) return make('bad-key', `${BAD_KEY_MESSAGE} (HTTP ${status})`);
  if (status === 429) {
    const quota = code === 'insufficient_quota' || code === 'credit_balance_exhausted' || type === 'insufficient_quota' || /quota|billing|credit/i.test(message);
    return make(quota ? 'no-quota' : 'rate-limit');
  }
  if (status === 404 || code === 'model_not_found') return make('unknown-model');
  if (status >= 500) return make('server');
  return make('bad-request');
}

/** @typedef {string | (() => string | null | undefined)} ApiKey a key, or a function that returns it at each request */

/** The key now, or a bad-key ProviderError when there is none. @param {ApiKey} apiKey @returns {string} */
function keyNow(apiKey) {
  const k = typeof apiKey === 'function' ? apiKey() : apiKey;
  if (typeof k !== 'string' || !k) throw new ProviderError('bad-key', 'no API key is held');
  return k;
}

/**
 * One chat request, and the parsed JSON of its answer, or a ProviderError.
 * @param {{apiKey: ApiKey, fetch: typeof fetch, base?: string}} io
 * @param {Record<string, any>} body
 */
async function post({ apiKey, fetch: doFetch, base = OPENAI_BASE }, body) {
  const key = keyNow(apiKey);
  /** @type {Response} */
  let res;
  try {
    res = await doFetch(`${base}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      redirect: 'error',
    });
  } catch (e) {
    // the caller's own outcome (a timeout, a cancel) as it is; else fixed text: nothing of the request, and so nothing of the key
    if (e instanceof ProviderError) throw e;
    throw new ProviderError('network', KEY_MAY_BE_WRONG);
  }
  const raw = await res.text();
  /** @type {any} */ let json = null;
  try { json = JSON.parse(raw); } catch { /* not JSON */ }
  if (!res.ok) throw openaiError(res.status, json, res.headers?.get?.('retry-after') ?? null, key);
  if (!json) throw new ProviderError('server', 'the provider answered with something that is not JSON', { status: res.status });
  return json;
}

/**
 * The OpenAI transport for one model. `apiKey` is the key or a function that returns it (read at each request).
 * @param {{apiKey: ApiKey, fetch: typeof fetch, model: string, base?: string, effort?: string|null, maxCompletionTokens?: number}} options
 */
export function openaiTransport({ apiKey, fetch: doFetch, model, base = OPENAI_BASE, effort, maxCompletionTokens }) {
  if (!apiKey) throw new ProviderError('bad-key', 'no API key');
  if (typeof doFetch !== 'function') throw new TypeError('openaiTransport: fetch is not a function');
  const opts = { ...(effort !== undefined ? { effort } : {}), ...(maxCompletionTokens ? { maxCompletionTokens } : {}) };
  return {
    id: model,
    kind: 'openai',
    /** @param {ModelRequest} request @returns {Promise<Answer>} */
    async ask(request) {
      return readOpenAIReply(await post({ apiKey, fetch: doFetch, base }, openaiBody(model, request, opts)));
    },
  };
}

// ---- OpenAI: the models ----------------------------------------------------------------------------------

/** What a model id may not contain to be a chat model that writes text. */
const NOT_CHAT = /embedding|whisper|tts|transcribe|audio|realtime|image|dall-e|sora|video|moderation|search|computer-use|codex|-pro\b|instruct|babbage|davinci|live|translate|speech/i;

/**
 * The /v1/models list, filtered to the chat models that write text: gpt-N and o-N ids owned by
 * OpenAI, no fine-tunes, no dated snapshots (the alias stands for them), none past its shutdown date,
 * none for audio, images, embeddings, search, code agents or the responses-only pro tier. The list
 * carries no capabilities, so this is a heuristic by id; a model that still fails shows the
 * provider's message.
 * @param {any} json the parsed /v1/models body @returns {string[]} ids, newest first
 */
export function chatModels(json) {
  const data = Array.isArray(json?.data) ? json.data : [];
  return data
    .filter((/** @type {any} */ m) => typeof m?.id === 'string'
      && /^(gpt-\d|o\d)/.test(m.id)
      && !m.id.startsWith('ft:')
      && (m.owned_by === 'openai' || m.owned_by === 'system')
      && !NOT_CHAT.test(m.id)
      && !/-\d{4}-\d{2}-\d{2}$/.test(m.id)
      && !m.shutdown_date)
    .sort((/** @type {any} */ a, /** @type {any} */ b) => (Number(b.created) || 0) - (Number(a.created) || 0) || (a.id < b.id ? -1 : 1))
    .map((/** @type {any} */ m) => m.id);
}

/**
 * GET /v1/models: the chat models the key can see. Doubles as the key check, since its 401 is
 * readable from a page where the chat endpoint's is not.
 * @param {{apiKey: ApiKey, fetch: typeof fetch, base?: string}} io
 * @returns {Promise<string[]>}
 */
export async function listModels({ apiKey, fetch: doFetch, base = OPENAI_BASE }) {
  const key = keyNow(apiKey);
  /** @type {Response} */
  let res;
  try {
    res = await doFetch(`${base}/v1/models`, { method: 'GET', headers: { authorization: `Bearer ${key}` }, redirect: 'error' });
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError('network', 'the request did not complete: no network, or the origin is blocked');
  }
  const raw = await res.text();
  /** @type {any} */ let json = null;
  try { json = JSON.parse(raw); } catch { /* not JSON */ }
  if (!res.ok) throw openaiError(res.status, json, res.headers?.get?.('retry-after') ?? null, key);
  return chatModels(json);
}

/** validateKey is listModels, named for what a page uses it for. */
export const validateKey = listModels;

// ---- the seam for an in-browser model ------------------------------------------------------------------------

/**
 * A transport over a function that writes the reply text: the in-browser model's. `chat` gets the
 * request and returns the reply's text, or `{text, usage?, finish?}`; this reads it as JSON like OpenAI's,
 * and a `finish` of 'length' (the reply hit its token limit) as a reply cut off.
 * @param {{id: string, chat: (request: ModelRequest) => Promise<string | {text: string, usage?: Partial<Usage>, finish?: string | null}>}} options
 */
export function chatTransport({ id, chat }) {
  return {
    id,
    kind: 'chat',
    /** @param {ModelRequest} request @returns {Promise<Answer>} */
    async ask(request) {
      const got = await chat(request);
      const text = typeof got === 'string' ? got : got?.text;
      const usage = { ...NO_USAGE, ...(typeof got === 'object' && got ? got.usage : {}) };
      const finish = typeof got === 'object' && got && typeof got.finish === 'string' ? got.finish : null;
      if (typeof text !== 'string' || !text.trim()) return { ok: false, problem: 'empty', message: 'the reply has no content', text: text ?? null, usage, finish };
      try {
        return { ok: true, reply: JSON.parse(text), text, usage, finish };
      } catch (e) {
        if (finish === 'length') return { ok: false, problem: 'truncated', message: `it reached the token limit after ${usage.completion} tokens`, text, usage, finish };
        return { ok: false, problem: 'invalid-json', message: `the reply is not JSON: ${String(/** @type {any} */ (e)?.message ?? e).split('\n')[0]}`, text, usage, finish };
      }
    },
  };
}

// ---- the recording -----------------------------------------------------------------------------------------

/**
 * The SHA-256 of a text's UTF-8 bytes, in hex: how a prompt is pinned in a recording.
 * @param {string} text @returns {Promise<string>}
 */
export async function sha256Hex(text) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * What data/recorded/<model>.json holds (written by harness/llm-eval.mjs --record):
 *   {format: 1, model, effort, prompts: {schema: sha256, grounded: sha256},
 *    questions: {<question id>: sha256 of the question's text},
 *    replies: {<question id>: {schema: Reply, grounded: Reply}}}
 * where a Reply is {reply: {cypher, search_text} | null, problem: string|null, message: string|null, usage}.
 * @typedef {{reply: any, problem: string|null, message: string|null, usage: Usage}} Recorded
 * @typedef {{format: number, model: string, effort: string|null, promptVersion?: string|null, prompts: Record<string, string>, questions?: Record<string, string>, replies: Record<string, Record<string, Recorded>>}} Recording
 */

/**
 * A transport that answers from a recording. `meta` is {variant, question}: the variant is 'schema'
 * or 'grounded', the question's id. Throws ProviderError('unknown-model') for a pair the recording
 * lacks. The answer carries `stale: true` when the system text of the request no longer hashes to
 * what the recording says it was made with (`staleBy: 'prompt'`), or the user text, the question as
 * worded, no longer hashes to the one the reply answered (`staleBy: 'question'`); a recording without
 * question hashes is stale by its question.
 * @param {Recording} file
 */
export function recordedTransport(file) {
  const replies = file?.replies;
  if (file?.format !== 1 || typeof file.model !== 'string' || !replies || typeof replies !== 'object' || Array.isArray(replies)) {
    throw new TypeError('recordedTransport: not a recording of format 1');
  }
  const version = typeof file.promptVersion === 'string' ? file.promptVersion.trim() : '';
  return {
    id: file.model,
    kind: 'recorded',
    promptVersion: version || undefined,
    /** @param {ModelRequest} request @param {{variant: string, question: string}} meta @returns {Promise<Answer & {stale: boolean, staleBy: 'prompt' | 'question' | null, recorded: true}>} */
    async ask(request, meta) {
      const r = replies[meta?.question]?.[meta?.variant];
      if (!r) throw new ProviderError('unknown-model', `the recording of ${file.model} has no ${meta?.variant} reply for ${meta?.question}`);
      const pinned = file.prompts?.[meta.variant];
      const promptStale = !pinned || pinned !== (await sha256Hex(request.system));
      const wanted = file.questions?.[meta.question];
      const questionStale = !wanted || wanted !== (await sha256Hex(request.user));
      const stale = promptStale || questionStale;
      const staleBy = promptStale ? 'prompt' : questionStale ? 'question' : null;
      const usage = { ...NO_USAGE, ...r.usage };
      const text = r.reply ? JSON.stringify(r.reply) : '';
      if (!r.reply) return { ok: false, problem: r.problem ?? 'empty', message: r.message ?? 'no reply was recorded', text: null, usage, finish: null, stale, staleBy, recorded: true };
      return { ok: true, reply: r.reply, text, usage, finish: null, stale, staleBy, recorded: true };
    },
  };
}
