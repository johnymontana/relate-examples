// @ts-check
/**
 * embedder.js: where the page gets a text's vector (NOTES D30, ADR-0021). No DOM: the page passes a
 * function that starts web/embed.worker.js, as it does for the engine.
 *
 *   createTabEmbedder({spawn, onStatus?})  ->  {embed(texts), load(), status()}
 *     the model in the tab: all-MiniLM-L6-v2 through Transformers.js, in its own worker, started the
 *     first time `embed` or `load` is called. status() is
 *       {state: 'idle' | 'loading' | 'ready' | 'failed', loaded, total, cached, error}
 *     (`loaded` and `total` are bytes of the model's files while they download). A load that failed
 *     stays failed for the page's life: the message says why, and a reload tries again.
 *
 *   pageEmbed({committed, tab, offReason?, onLive?})  ->  (text) => Promise<Embedded>
 *     web/session.js's `embed`: the committed vector first (session.js committedVectors over
 *     data/embeddings.json), then the model in the tab when there is one. Embedded is
 *       {vector: number[] | null, source: 'committed' | 'tab' | null, reason: string | null}
 *     with `reason` saying why there is no vector: the model is off (`offReason`, under ?test=1),
 *     or it could not load or run. `onLive(text | null)` is called around each text the model is
 *     asked for, so a page can show the wait where it happens.
 *
 * A vector made in the tab is rounded to MODEL.decimals, as data/embeddings.json is, by the same
 * model, runtime and settings (harness/embed.mjs; `node harness/embed.mjs --page` checks that the two
 * agree), so a text has one vector wherever it came from.
 */

/**
 * @typedef {{state: 'idle' | 'loading' | 'ready' | 'failed', loaded: number, total: number, cached: boolean | null, error: string | null}} EmbedStatus
 * @typedef {{vector: number[] | null, source: 'committed' | 'tab' | null, reason: string | null}} Embedded
 * @typedef {{postMessage: (m: any) => void, onmessage: any, onerror?: any, terminate?: () => void}} Port
 */

const first = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
/** A browser's network error in words a visitor can act on; any other message is kept. The raw one goes to the console. @param {string} m */
export const plainError = (m) => (/failed to fetch|networkerror|load failed|network request failed|err_internet|err_name_not_resolved|err_blocked|offline/i.test(m) ? 'it could not be downloaded: this device may be offline, or the download blocked' : m);

/**
 * @param {{spawn: () => Port, onStatus?: (s: EmbedStatus) => void}} options
 */
export function createTabEmbedder({ spawn, onStatus }) {
  /** @type {Port | null} */ let port = null;
  let nextId = 1;
  /** @type {Map<number, {resolve: (v: any) => void, reject: (e: any) => void}>} */ const pending = new Map();
  /** @type {EmbedStatus} */ let status = { state: 'idle', loaded: 0, total: 0, cached: null, error: null };
  /** @type {Promise<void> | null} */ let loading = null;
  /** Vectors made in this tab, so a text is embedded once. @type {Map<string, number[]>} */ const made = new Map();
  const set = (/** @type {Partial<EmbedStatus>} */ patch) => { status = { ...status, ...patch }; onStatus?.(status); };

  /** @param {string} reason */
  const fail = (reason) => {
    for (const p of pending.values()) p.reject(new Error(reason));
    pending.clear();
    try { port?.terminate?.(); } catch { /* gone */ }
    port = null;
  };

  /** @param {string} op @param {any} [payload] */
  function rpc(op, payload = {}) {
    if (!port) {
      const p = spawn();
      p.onmessage = (/** @type {MessageEvent} */ e) => {
        const m = e.data ?? {};
        if (m.progress) { set({ loaded: Number(m.progress.loaded) || 0, total: Number(m.progress.total) || 0 }); return; }
        const entry = pending.get(m.id);
        if (!entry) return;
        pending.delete(m.id);
        if (m.ok) entry.resolve(m.result);
        else entry.reject(new Error(String(m.error ?? 'the embedding model failed')));
      };
      p.onerror = (/** @type {any} */ e) => fail(`the embedding worker failed: ${e?.message || 'it did not start'}`);
      port = p;
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      /** @type {Port} */ (port).postMessage({ id, op, ...payload });
    });
  }

  /** Fetch (or find cached) and start the model; rejects with the reason it could not. */
  function load() {
    if (status.state === 'ready') return Promise.resolve();
    if (status.state === 'failed') return Promise.reject(new Error(status.error ?? 'the embedding model could not load'));
    loading ??= (async () => {
      set({ state: 'loading', loaded: 0, total: 0, error: null });
      try {
        const r = await rpc('load');
        set({ state: 'ready', cached: !!r?.cached });
      } catch (e) {
        console.error('the embedding model could not load:', e);
        set({ state: 'failed', error: plainError(first(e)) });
        fail(plainError(first(e)));
        throw e;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  return {
    load,
    /**
     * One vector per text, rounded as data/embeddings.json is. Rejects when the model cannot load or run.
     * @param {string[]} texts @returns {Promise<number[][]>}
     */
    async embed(texts) {
      const missing = [...new Set(texts.filter((t) => !made.has(t)))];
      if (missing.length) {
        await load();
        const vectors = /** @type {number[][]} */ (await rpc('embed', { texts: missing }));
        missing.forEach((t, i) => made.set(t, vectors[i]));
      }
      return texts.map((t) => /** @type {number[]} */ (made.get(t)));
    },
    status: () => status,
  };
}

/**
 * web/session.js's `embed` for the page: the committed vector, else the model in the tab.
 * @param {{committed: (text: string) => Promise<number[] | null>, tab: ReturnType<typeof createTabEmbedder> | null,
 *   offReason?: string, onLive?: (text: string | null) => void}} options
 * @returns {(text: string) => Promise<Embedded>}
 */
export function pageEmbed({ committed, tab, offReason = 'there is no embedding model in this page', onLive }) {
  return async (text) => {
    const v = await committed(text);
    if (v) return { vector: v, source: 'committed', reason: null };
    if (!tab) return { vector: null, source: null, reason: offReason };
    const before = tab.status();
    if (before.state === 'failed') return { vector: null, source: null, reason: `the embedding model could not load (${before.error})` };
    try {
      onLive?.(text);
      const [made] = await tab.embed([text]);
      return { vector: made, source: 'tab', reason: null };
    } catch (e) {
      const s = tab.status();
      return { vector: null, source: null, reason: s.state === 'failed' ? `the embedding model could not load (${s.error})` : `the embedding model failed on this text (${plainError(first(e))})` };
    } finally {
      onLive?.(null);
    }
  };
}
