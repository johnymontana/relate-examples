// @ts-check
/**
 * engine-client.js: the page's side of web/engine.js's protocol (NOTES D25, ADR-0022). No DOM: the page passes a function
 * that starts the engine worker, and the Node harness one that returns a MessagePort served by
 * web/engine.js attach().
 *
 *   createEngineClient({spawn, timeoutMs?, onStore?, onRestart?})  ->  {call(op, args?, {onProgress?, timeoutMs?}), close()}
 *
 *   spawn      () => a port: {postMessage(m), onmessage, terminate?()}. In the page:
 *              () => new Worker(new URL('./engine.worker.js', import.meta.url), {type: 'module'})
 *   timeoutMs  how long an op other than `build` may take before the worker is given up (default
 *              30,000, as harness/llm-eval.mjs drops a query): a query that never ends holds the
 *              worker's only thread, and nothing can interrupt WebAssembly from outside. The time
 *              an op spends waiting for the store (the worker's {waiting}..{started}) does not count (D25)
 *   onStore    each unsolicited {store: StoreStatus} (web/engine.js), for a status line
 *   onRestart  called with {reason, category} when the worker is replaced
 *   onBuilt    called with the report of the build a replaced worker has run again
 *   onGaveUp   called with {reason} when three workers in a row could not be started again (their init or build
 *              failed): nothing more is tried, and a call made later starts afresh
 *
 * `init` is given at least INIT_TIMEOUT_MS (5 minutes), not the 30 s of a query: it fetches and compiles the 7 MB
 * WebAssembly module, which a slow phone connection needs longer than that for (D25).
 *
 * call() resolves the op's result, or rejects with an Error carrying `category` and `trap` (web/engine.js
 * ERROR_CATEGORIES). The worker is replaced, never reused, when it traps (01's R14), when an op times
 * out (category 'timeout'), or when the worker itself fails: a new one is spawned, `init` is sent, and
 * the last `build` is sent again, so the store comes back on its own. The op that failed is not
 * retried (a query that trapped once would trap again); calls made meanwhile wait for the new worker.
 */

/**
 * @typedef {{postMessage: (m: any) => void, onmessage: any, onerror?: any, terminate?: () => void, close?: () => void}} Port
 */

/**
 * @param {{spawn: () => Port, timeoutMs?: number, onStore?: (s: any) => void, onRestart?: (r: {reason: string, category: string}) => void, onBuilt?: (report: any) => void, onGaveUp?: (r: {reason: string}) => void}} options
 */
const INIT_TIMEOUT_MS = 300000;
const RESTART_ATTEMPTS = 3;

export function createEngineClient({ spawn, timeoutMs = 30000, onStore, onRestart, onBuilt, onGaveUp }) {
  /** @type {Port | null} */ let port = null;
  let nextId = 1;
  /** @type {Map<number, {resolve: (v: any) => void, reject: (e: any) => void, onProgress?: (p: any) => void, timer: any, arm?: () => void}>} */
  const pending = new Map();
  /** @type {any} */ let lastBuild = null;
  /** @type {Promise<void> | null} */ let restarting = null;
  let closed = false;

  /** @param {string} message @param {string} category @param {boolean} [trap] */
  const failure = (message, category, trap = false) => Object.assign(new Error(message), { category, trap });

  function start() {
    const p = spawn();
    p.onmessage = (/** @type {MessageEvent} */ e) => {
      const m = e.data;
      if (m && m.store && m.id === undefined) { onStore?.(m.store); return; }
      const entry = pending.get(m?.id);
      if (!entry) return;
      if (m.progress) { entry.onProgress?.(m.progress); return; }
      // the op is waiting for the store, which is not time it runs: its timer stops until it starts
      if (m.waiting) { clearTimeout(entry.timer); entry.timer = null; return; }
      if (m.started) { entry.arm?.(); return; }
      pending.delete(m.id);
      clearTimeout(entry.timer);
      if (m.ok) entry.resolve(m.result);
      else {
        entry.reject(failure(m.error, m.category ?? 'other', !!m.trap));
        if (m.trap) restart('the engine trapped', 'trap');
      }
    };
    p.onerror = (/** @type {any} */ e) => restart(`the engine worker failed: ${e?.message ?? e}`, 'trap');
    port = p;
  }

  /**
   * Give the worker up: every op still waiting is rejected, a new worker is started, init and the last
   * build are sent again.
   * @param {string} reason @param {string} category
   */
  function restart(reason, category) {
    if (restarting || closed) return restarting;
    const old = port;
    port = null;
    try { old?.terminate?.(); old?.close?.(); } catch { /* already gone */ }
    for (const [id, entry] of pending) { clearTimeout(entry.timer); entry.reject(failure(reason, category, category === 'trap')); pending.delete(id); }
    onRestart?.({ reason, category });
    restarting = (async () => {
      // a new worker whose init or build fails is replaced again, a few times, so the store still comes back
      for (let attempt = 1; attempt <= RESTART_ATTEMPTS && !closed; attempt++) {
        start();
        try {
          await send('init', {}, {});
          if (lastBuild) { const report = await send('build', lastBuild.args, { onProgress: lastBuild.onProgress, timeoutMs: 0 }); onBuilt?.(report); }
          return;
        } catch (e) {
          if (closed) return;
          if (attempt === RESTART_ATTEMPTS) { onGaveUp?.({ reason: String(/** @type {any} */ (e)?.message ?? e) }); return; }
          const old2 = port; port = null;
          try { old2?.terminate?.(); old2?.close?.(); } catch { /* already gone */ }
        }
      }
    })().finally(() => { restarting = null; });
    return restarting;
  }

  /** @param {string} op @param {any} args @param {{onProgress?: (p: any) => void, timeoutMs?: number}} opts */
  function send(op, args, { onProgress, timeoutMs: t = op === 'build' ? 0 : op === 'init' ? Math.max(timeoutMs, INIT_TIMEOUT_MS) : timeoutMs }) {
    if (!port) start();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const arm = () => {
        const entry = pending.get(id);
        if (!entry || t <= 0) return;
        clearTimeout(entry.timer);
        entry.timer = setTimeout(() => {
          if (!pending.has(id)) return;
          pending.delete(id);
          reject(failure(`${op} took longer than ${t} ms; the engine worker was replaced`, 'timeout'));
          restart(`${op} timed out`, 'timeout');
        }, t);
      };
      pending.set(id, { resolve, reject, onProgress, timer: null, arm });
      arm();
      /** @type {Port} */ (port).postMessage({ id, op, ...args });
    });
  }

  return {
    /**
     * One op of web/engine.js's protocol.
     * @param {string} op @param {any} [args] @param {{onProgress?: (p: any) => void, timeoutMs?: number}} [opts]
     */
    async call(op, args = {}, opts = {}) {
      if (closed) throw failure('the engine client is closed', 'other');
      if (restarting) await restarting;
      if (op === 'build') lastBuild = { args, onProgress: opts.onProgress };
      return send(op, args, opts);
    },
    /** Stop the worker; every waiting op is rejected. */
    close() {
      closed = true;
      for (const [id, entry] of pending) { clearTimeout(entry.timer); entry.reject(failure('the engine client was closed', 'other')); pending.delete(id); }
      try { port?.terminate?.(); port?.close?.(); } catch { /* */ }
      port = null;
    },
  };
}
