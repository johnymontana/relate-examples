// @ts-check
/**
 * state.js (NOTES D29): the page's one store of state. No DOM. Every view reads from it and subscribes to the
 * keys it draws; nothing but app.js's actions and ask-events.js's reducer writes to it.
 *
 *   createStore(initial)  ->  {get(), set(patch), on(keys, fn), keys()}
 *     get()          the current state (a plain object; treat it as read-only)
 *     set(patch)     shallow-merge `patch` into the state, then call each listener whose keys changed
 *                    (a key changes when its value is not === the old one), once per set
 *     on(keys, fn)   fn(state, changed) for every set that changes one of `keys` ('*' for any);
 *                    returns the function that removes it
 *
 * The keys app.js keeps (a view that needs more adds a key, never a second store):
 *   view       the open view's id ('ask', 'ontology', ...)
 *   entry      the ontology entry the Ontology view shows: a document reference (node:<id>,
 *              relationship:<id>, property:<holder>.<id>), or null
 *   provider   the id of the chosen provider (page-providers.js)
 *   providers  {id: ProviderStatus}: what each provider can do now (page-providers.js)
 *   engine     {phase, ready, complete, generation, rebuilds, error, version, nodes, relationships}
 *   progress   {step, steps, done, rows, id, phase} of the data store's build, or null
 *   ask        the current ask as ask-events.js reduces it, or null before the first
 *   busy       true while an ask runs
 *   data       the loaded inputs (documents, questions, manifest), once they are in, else null
 *   theme      'light' | 'dark' | null (null: the system's)
 *   search     the Ontology view's search: {text, state, mode, source, reason, result, error}, or null
 *   lit        what the Ontology view's picture lights: 'search', 'ask' (what the last ask's queries
 *              used) or null (the model alone)
 *   layersOff  the grounded prompt's layers switched off for a live model's next ask (D41); the
 *              recording ignores them
 *   evidence   {question, seq}: the question whose row the Evidence view brings into view (D48), a new
 *              seq each time it is asked for, or null
 *   section    the Ontology view's section: 'explore', 'checks' or 'document' (D50)
 *   checks     the store checks (D50): {state: 'idle'|'running'|'stopped'|'done'|'failed', done, total,
 *              results: {check id: web/conformance.js Result}, whatIf: [Result] | null, error, seq}
 *   checksFor  the entry whose checks the Checks section shows (an Explore entry's link), or null
 */

/**
 * @template {Record<string, any>} S
 * @param {S} initial
 */
export function createStore(initial) {
  /** @type {S} */ let state = { ...initial };
  /** @type {Array<{keys: Set<string> | null, fn: (s: S, changed: Set<string>) => void}>} */
  const listeners = [];
  return {
    get: () => state,
    /** @param {Partial<S>} patch */
    set(patch) {
      /** @type {Set<string>} */ const changed = new Set();
      for (const [k, v] of Object.entries(patch)) if (state[k] !== v) changed.add(k);
      if (!changed.size) return;
      state = { ...state, ...patch };
      for (const l of [...listeners]) {
        if (l.keys && ![...changed].some((k) => /** @type {Set<string>} */ (l.keys).has(k))) continue;
        try { l.fn(state, changed); } catch (e) { console.error(e); }
      }
    },
    /** @param {string[] | '*'} keys @param {(s: S, changed: Set<string>) => void} fn */
    on(keys, fn) {
      const l = { keys: keys === '*' ? null : new Set(keys), fn };
      listeners.push(l);
      return () => { const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
    },
    keys: () => Object.keys(state),
  };
}
