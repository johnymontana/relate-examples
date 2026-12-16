// @ts-check
/**
 * page-providers.js (NOTES D26): the providers the page offers, behind one shape, so the Ask view draws a choice
 * of them without knowing what each is. The transports themselves are web/providers.js's.
 *
 *   createProviders({recording, browserModel, webgpu, test, model, onChange, onModel, fetch?, openaiTimeoutMs?})
 *     ->  {list, get(id), statuses()}
 *
 * A provider is
 *   {id, label, detail, choice, knownOnly, models?, status(), prepare(options?), transport()}
 *     choice      the grounded side's prompt for web/session.js ask: {grounded: 'full'} for a hosted
 *                 model, {grounded: 'focused'} for a small model whose context the full prompt does not fit
 *     knownOnly   it answers the questions of data/questions.json only (the recording)
 *     status()    {available, ready, reason, note, progress?}: available false says why in `reason`;
 *                 ready false means prepare() must run before an ask (a model to load)
 *     prepare()   makes it ready (loads a model); rejects with the reason
 *     transport() a web/providers.js transport {id, kind, ask}
 *
 * The providers: 'recorded' (gpt-6.2-sol's real answers, NOTES D21; the default, and the provider
 * the browser section uses), 'browser' (WebLLM on WebGPU, web/webllm.js; off under ?test=1) and
 * 'openai' (a hosted model called from the page with a key the visitor pastes: ADR-0020, D33).
 *
 * The OpenAI key. It is held in one variable, `apiKey` below, and nowhere else: not in the page's
 * state (status() never carries it), not in the DOM (the Ask view clears the field once it has
 * handed the text to checkKey), not in any storage, URL, log or worker message. It is checked first
 * against GET /v1/models (NOTES O4), whose answer also lists the models the key may use (filtered
 * by web/providers.js chatModels, ordered by orderModels). web/providers.js openaiTransport reads it
 * through a getter at each request, so after forgetKey() a request not yet sent has no key. Every
 * message kept passes through redactKey, and a bad-key one is fixed text (O5). A reload forgets it.
 *
 * The OpenAI provider's own methods, beyond the shared shape: checkKey(text), forgetKey(),
 * setModel(id) (only an id the account's list offers), setPrompt('full' | 'focused') and cancel()
 * (the ask running now: its request in flight is aborted, and the side not yet asked is not sent).
 * Each request is aborted after `openaiTimeoutMs` (OPENAI_TIMEOUT_MS) as a 'timeout'.
 */
import { DEFAULT_MODEL, MODELS } from './llm.js';
import { BAD_KEY_MESSAGE, ProviderError, chatTransport, listModels, openaiTransport, recordedTransport, redactKey } from './providers.js';

/** The models this page knows, first in the list when the account has them; gpt-6.2-sol's answers are the recorded ones (D21). */
export const OPENAI_FIRST = Object.freeze(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna']);
/** The models the evaluation measured on the 43 questions (README, "What the evaluation showed"). */
export const OPENAI_MEASURED = Object.freeze(['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna']);
/** The model chosen when the account has it. */
export const OPENAI_DEFAULT = 'gpt-6.2-sol';
/** How long one request to OpenAI may take before it is aborted as a timeout. */
export const OPENAI_TIMEOUT_MS = 120_000;

/** The account's chat models (web/providers.js chatModels' order), this page's known ones first. @param {string[]} ids */
export function orderModels(ids) {
  const first = OPENAI_FIRST.filter((id) => ids.includes(id));
  return [...first, ...ids.filter((id) => !OPENAI_FIRST.includes(id))];
}

const firstLine = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];

/**
 * @typedef {{available: boolean, ready: boolean, reason: string | null, note: string, progress?: number | null}} ProviderStatus
 * @typedef {{id: string, label: string, detail: string, choice: {grounded: 'full' | 'focused'}, knownOnly: boolean,
 *   models?: ReadonlyArray<{id: string, label: string}>, model?: () => string, setModel?: (id: string) => void,
 *   status: () => ProviderStatus, prepare: () => Promise<void>, transport: () => any}} Provider
 */

/**
 * The average number of prompt tokens reported for one side of the recording.
 * @param {import('./providers.js').Recording['replies']} replies
 * @param {'schema' | 'grounded'} variant
 * @returns {number | null}
 */
function averagePromptTokens(replies, variant) {
  const counts = Object.values(replies).map((question) => {
    const value = question?.[variant]?.usage?.prompt;
    return typeof value === 'number' || typeof value === 'string' ? Number(value) : 0;
  }).filter((count) => Number.isFinite(count) && count > 0);
  return counts.length ? Math.round(counts.reduce((sum, count) => sum + count, 0) / counts.length) : null;
}

/**
 * @param {{recording: import('./providers.js').Recording | null, browserModel: ReturnType<typeof import('./webllm.js').createBrowserModel> | null,
 *   webgpu: Promise<{ok: boolean, reason: string, adapter: string}>, test: boolean, model?: string | null,
 *   onChange?: () => void, onModel?: (id: string) => void, fetch?: typeof fetch, openaiTimeoutMs?: number}} options
 */
export function createProviders({ recording, browserModel, webgpu, test, model = null, onChange, onModel, fetch: doFetch = (u, i) => globalThis.fetch(u, i), openaiTimeoutMs = OPENAI_TIMEOUT_MS }) {
  /** @type {{ok: boolean, reason: string, adapter: string} | null} */ let gpu = null;
  webgpu.then((g) => { gpu = g; onChange?.(); }, (e) => { gpu = { ok: false, reason: String(e?.message ?? e), adapter: '' }; onChange?.(); });
  let chosenModel = MODELS.some((m) => m.id === model) ? /** @type {string} */ (model) : DEFAULT_MODEL;
  /** @type {{transport: ReturnType<typeof recordedTransport>, prompt: {model: string, version: string | undefined,
   *   schema: number | null, grounded: number | null}} | null} */
  let saved = null;
  let recordedUnavailable = 'the recorded answers did not load';
  if (recording != null) {
    try {
      const transport = recordedTransport(recording);
      saved = {
        transport,
        prompt: {
          model: transport.id,
          version: transport.promptVersion,
          schema: averagePromptTokens(recording.replies, 'schema'),
          grounded: averagePromptTokens(recording.replies, 'grounded'),
        },
      };
    } catch (e) {
      recordedUnavailable = `the recorded answers did not pass validation (${firstLine(e)})`;
    }
  }
  const recordedName = saved?.prompt.model ?? 'the recorded model';

  /** @type {Provider} */
  const recorded = {
    id: 'recorded',
    label: 'Recorded',
    detail: `${recordedName}'s real answers`,
    choice: { grounded: 'full' },
    knownOnly: true,
    status: () => ({
      available: !!saved,
      ready: !!saved,
      reason: saved ? null : recordedUnavailable,
      note: saved ? `Answers that ${recordedName}, a hosted model, really gave to the 43 known questions, replayed with no model and no network. Each side got its prompt in full. A question you type yourself needs a model.` : '',
    }),
    prepare: async () => {},
    transport() {
      if (!saved) throw new ProviderError('unknown-model', recordedUnavailable);
      return saved.transport;
    },
  };

  /** @type {Provider} */
  const browser = {
    id: 'browser',
    label: 'In your browser',
    detail: 'Qwen3.5 on WebGPU',
    choice: { grounded: 'focused' },
    knownOnly: false,
    models: MODELS.map((m) => ({ id: m.id, label: m.label })),
    model: () => chosenModel,
    setModel: (id) => { if (MODELS.some((m) => m.id === id)) { chosenModel = id; onModel?.(id); onChange?.(); } },
    status() {
      if (test) return { available: false, ready: false, reason: 'turned off by ?test=1', note: '' };
      if (!gpu) return { available: false, ready: false, reason: 'checking for WebGPU…', note: '' };
      if (!gpu.ok) return { available: false, ready: false, reason: `unavailable: ${gpu.reason}`, note: '' };
      const s = browserModel?.status();
      const pin = MODELS.find((m) => m.id === chosenModel);
      const size = pin ? `${(pin.bytes / 1e9).toFixed(1)} GB` : '';
      const loaded = s?.state === 'ready' && s.model === chosenModel;
      const note = 'A small model runs on this machine\'s GPU: nothing you type leaves the tab. It gets the focused prompt: the ontology elements retrieved for the question, since the whole document does not fit its context.';
      if (s?.state === 'loading' && s.model === chosenModel) return { available: true, ready: false, reason: null, note, progress: s.progress, loading: true, text: s.text };
      if (s?.state === 'failed' && s.model === chosenModel) return { available: true, ready: false, reason: s.lost ? String(s.error) : `the model did not load: ${s.error}`, note };
      return { available: true, ready: loaded, reason: null, note: loaded ? note : `${note} Loading it downloads ${size} once; the browser keeps it.`, progress: null };
    },
    prepare: async () => {
      if (!browserModel) throw new Error('no in-browser model');
      await browserModel.load(chosenModel);
    },
    transport: () => {
      if (!browserModel) throw new Error('no in-browser model');
      return chatTransport({ id: chosenModel, chat: (request) => browserModel.chat(request) });
    },
  };

  // ---- OpenAI, with the visitor's key ---------------------------------------------------------------

  /** The visitor's OpenAI key: this variable, and nowhere else. null when none is held. */
  /** @type {string | null} */ let apiKey = null;
  /** @type {string[]} */ let openaiModels = [];
  /** @type {string | null} */ let openaiModel = null;
  /** @type {'none' | 'checking' | 'held' | 'refused'} */ let keyState = 'none';
  /** @type {{outcome: string, message: string} | null} */ let keyProblem = null;
  /** @type {'full' | 'focused'} */ let promptMode = 'full';
  let checkSeq = 0;
  /** Every request in flight, with what aborting it means. @type {Map<AbortController, {why: string | null}>} */
  const inflight = new Map();
  /** The ask running now: its requests, and why it stopped, once it has. @type {{stopped: string | null, controllers: Set<AbortController>} | null} */
  let scope = null;

  /**
   * fetch with a timeout and an abort that says why. The body is read here, so the timeout covers the
   * whole answer; the request carries no cookie and no referrer, and follows no redirect.
   * @param {string} url @param {RequestInit} init @param {{controllers: Set<AbortController>} | null} within
   * @returns {Promise<Response>}
   */
  async function call(url, init, within) {
    const ctl = new AbortController();
    const entry = { why: /** @type {string | null} */ (null) };
    inflight.set(ctl, entry);
    within?.controllers.add(ctl);
    const timer = setTimeout(() => { entry.why = 'timeout'; ctl.abort(); }, openaiTimeoutMs);
    try {
      const res = await doFetch(url, { ...init, signal: ctl.signal, credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error' });
      const body = await res.text();
      return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
    } catch (e) {
      if (entry.why === 'timeout') throw new ProviderError('timeout', `OpenAI did not answer within ${Math.round(openaiTimeoutMs / 1000)} s`);
      if (entry.why) throw new ProviderError('cancelled', entry.why);
      throw e;
    } finally {
      clearTimeout(timer);
      inflight.delete(ctl);
      within?.controllers.delete(ctl);
    }
  }

  /** Abort every request in flight, saying why. @param {string} why */
  const abortAll = (why) => { for (const [ctl, entry] of inflight) { entry.why ??= why; ctl.abort(); } };

  /** @type {Provider & Record<string, any>} */
  const openai = {
    id: 'openai',
    label: 'OpenAI',
    detail: 'with your API key',
    get choice() { return { grounded: promptMode }; },
    knownOnly: false,
    status() {
      const held = keyState === 'held' && !!apiKey;
      return {
        available: true,
        ready: held && !!openaiModel,
        reason: null,
        note: '',
        badge: held ? 'key held' : keyState === 'checking' ? 'checking' : keyState === 'refused' ? (keyProblem?.outcome === 'no-models' ? 'no chat model' : 'key refused') : 'no key',
        key: keyState,
        problem: keyProblem,
        model: held ? openaiModel : null,
        models: held ? [...openaiModels] : [],
        prompt: promptMode,
        needs: held ? null : 'key',
      };
    },
    /**
     * Check a key against GET /v1/models before anything else (NOTES O4). Accepted, it is kept, with
     * the account's models; refused, nothing is kept but what went wrong, without the key.
     * @param {string} text
     */
    async checkKey(text) {
      const candidate = String(text ?? '').trim();
      const mine = ++checkSeq;
      abortAll('a new key was checked');
      apiKey = null; openaiModels = []; openaiModel = null;
      if (!candidate) { keyState = 'refused'; keyProblem = { outcome: 'empty', message: 'Paste a key first.' }; onChange?.(); return; }
      keyState = 'checking'; keyProblem = null;
      onChange?.();
      try {
        const ids = orderModels(await listModels({ apiKey: candidate, fetch: (u, i) => call(String(u), i ?? {}, null) }));
        if (mine !== checkSeq) return;
        if (!ids.length) {
          keyState = 'refused';
          keyProblem = { outcome: 'no-models', message: 'OpenAI accepted the key, but its account lists no chat model this page can use.' };
          return;
        }
        apiKey = candidate;
        openaiModels = ids;
        openaiModel = ids.includes(OPENAI_DEFAULT) ? OPENAI_DEFAULT : ids[0];
        keyState = 'held';
      } catch (e) {
        if (mine !== checkSeq) return;
        const outcome = /** @type {any} */ (e)?.outcome ?? 'failed';
        keyState = 'refused';
        // a refused key's message is fixed text (O5); any other passes through redactKey
        keyProblem = { outcome, message: outcome === 'bad-key' ? `${BAD_KEY_MESSAGE} (HTTP ${/** @type {any} */ (e)?.status ?? 401})` : redactKey(firstLine(e), candidate) };
      } finally {
        if (mine === checkSeq) onChange?.();
      }
    },
    /** Forget the key, the model list and any request in flight. */
    forgetKey() {
      checkSeq++;
      apiKey = null; openaiModels = []; openaiModel = null; keyState = 'none'; keyProblem = null;
      if (scope) scope.stopped ??= 'the key was forgotten';
      abortAll('the key was forgotten');
      onChange?.();
    },
    /** @param {string} id */
    setModel(id) { if (keyState === 'held' && openaiModels.includes(id)) { openaiModel = id; onChange?.(); } },
    /** @param {string} mode */
    setPrompt(mode) { if (mode === 'full' || mode === 'focused') { promptMode = mode; onChange?.(); } },
    /** Stop the ask running now: abort its request in flight; a side not yet asked is not sent. */
    cancel() {
      if (!scope) return;
      scope.stopped ??= 'you cancelled the ask';
      for (const ctl of scope.controllers) { const e = inflight.get(ctl); if (e) e.why ??= 'you cancelled the ask'; ctl.abort(); }
    },
    prepare: async () => {
      if (!apiKey || keyState !== 'held') throw new ProviderError('bad-key', 'no OpenAI key is held: paste one and check it');
    },
    transport() {
      if (!apiKey || !openaiModel) throw new ProviderError('bad-key', 'no OpenAI key is held: paste one and check it');
      const mine = { stopped: /** @type {string | null} */ (null), controllers: new Set() };
      scope = mine;
      const t = openaiTransport({ apiKey: () => apiKey, model: openaiModel, fetch: /** @type {any} */ ((u, i) => call(String(u), i ?? {}, mine)) });
      return {
        id: t.id,
        kind: t.kind,
        /** @param {any} request */
        async ask(request) {
          if (mine.stopped) throw new ProviderError('cancelled', mine.stopped);
          try {
            const answer = await t.ask(request);
            // Cancel or Forget key arrived while the body was being read: the reply is dropped, not run
            if (mine.stopped) throw new ProviderError('cancelled', mine.stopped);
            return answer;
          } catch (e) {
            if (mine.stopped && /** @type {any} */ (e)?.outcome !== 'timeout') throw new ProviderError('cancelled', mine.stopped);
            if (e instanceof ProviderError) {
              throw new ProviderError(e.outcome, redactKey(e.message, apiKey), { status: e.status, retryAfter: e.retryAfter, code: e.code });
            }
            throw new Error(redactKey(firstLine(e), apiKey));
          }
        },
      };
    },
  };

  const list = [recorded, browser, openai];
  return {
    list,
    recordedPrompt: saved?.prompt ?? null,
    /** @param {string} id */
    get: (id) => list.find((p) => p.id === id) ?? null,
    /** {id: status} for the store. */
    statuses: () => Object.fromEntries(list.map((p) => [p.id, p.status()])),
  };
}
