// @ts-check
/**
 * webllm.js: the in-browser model, on the page's side. WebLLM (@mlc-ai/web-llm, served from
 * ./assets/web-llm-<version>/ by build.mjs) runs in llm.worker.js; this module starts it, loads one
 * of web/llm.js MODELS, and answers web/providers.js chatTransport's `chat(request)`.
 *
 *   createBrowserModel({onStatus})  ->  {load(id), chat(request), unload(), status()}
 *     status   {state: 'idle' | 'loading' | 'ready' | 'failed', model, progress (0..1), text, error}
 *     load     loads a model (the weights download once and stay in WebLLM's caches: NOTES W1, W3);
 *              loading another unloads the first
 *     chat     one request {system, user, schema} -> {text, usage}: web/llm.js chatRequest, the reply
 *              without its think block (W5)
 *
 * WebLLM is imported only when a model is loaded, so a visitor who never picks the in-browser
 * provider never fetches it.
 */
import { appConfig, chatRequest, replyText } from './llm.js';

/**
 * @param {{onStatus?: (s: {state: string, model: string | null, progress: number, text: string, error: string | null}) => void}} [options]
 */
export function createBrowserModel({ onStatus } = {}) {
  /** @type {any} */ let engine = null;
  /** @type {Worker | null} */ let worker = null;
  /** @type {{state: string, model: string | null, progress: number, text: string, error: string | null}} */
  let status = { state: 'idle', model: null, progress: 0, text: '', error: null };
  /** @type {Promise<void> | null} */ let loading = null;
  const set = (/** @type {Partial<typeof status>} */ patch) => { status = { ...status, ...patch }; onStatus?.(status); };

  async function unload() {
    const e = engine;
    engine = null;
    try { await e?.unload?.(); } catch { /* gone */ }
    worker?.terminate();
    worker = null;
    set({ state: 'idle', model: null, progress: 0, text: '', error: null });
  }

  /** @param {string} id a web/llm.js MODELS id */
  function load(id) {
    if (status.state === 'ready' && status.model === id) return Promise.resolve();
    if (loading && status.model === id) return loading;
    loading = (async () => {
      if (engine) await unload();
      set({ state: 'loading', model: id, progress: 0, text: 'Starting WebLLM', error: null });
      try {
        const webllm = await import('@mlc-ai/web-llm');
        worker = new Worker(new URL('./llm.worker.js', import.meta.url), { type: 'module' });
        engine = await webllm.CreateWebWorkerMLCEngine(worker, id, {
          appConfig: appConfig(),
          initProgressCallback: (/** @type {{progress: number, text: string}} */ p) => set({ progress: Number(p.progress) || 0, text: String(p.text ?? '') }),
        });
        set({ state: 'ready', progress: 1, text: 'Ready' });
      } catch (e) {
        worker?.terminate();
        worker = null;
        engine = null;
        set({ state: 'failed', error: String(/** @type {any} */ (e)?.message ?? e).split('\n')[0] });
        throw e;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  /** @param {{system: string, user: string, schema: Record<string, any>}} request */
  async function chat(request) {
    if (!engine) throw Object.assign(new Error('the in-browser model is not loaded'), { outcome: 'unknown-model' });
    const reply = await engine.chat.completions.create(chatRequest(request));
    const content = reply?.choices?.[0]?.message?.content ?? '';
    const u = reply?.usage ?? {};
    return { text: replyText(content), usage: { prompt: u.prompt_tokens ?? 0, completion: u.completion_tokens ?? 0, total: u.total_tokens ?? 0 } };
  }

  return { load, chat, unload, status: () => status };
}
