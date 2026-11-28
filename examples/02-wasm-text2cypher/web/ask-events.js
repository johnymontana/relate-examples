// @ts-check
/**
 * ask-events.js (NOTES D29): the one place where an ask's events (web/session.js EVENT_TYPES) become page
 * state. A pure reducer, no DOM: app.js feeds it every event of the running ask and stores what it
 * returns as `ask` (web/state.js); each view draws from that. A later view that wants more of an
 * ask (a grounding trace, results as a graph) reads it from here, or adds a field here, and never
 * listens to the session itself.
 *
 *   startAsk({question, questionId, providerId, choice, seq})  ->  AskState before any event
 *   reduceAsk(state, event)  ->  the next AskState (a new object; `state` is not changed)
 *   failAsk(state, error)    ->  the AskState of an ask that stopped before it could run (a provider that was not ready, a lost worker); a side with no run reads as not run, never as a failure of the engine
 *   stageText(side, ctx)     ->  one line for a side's progress, as the page shows it
 *   loadShare(progress)      ->  how far the data store's build is, 0 to 1 (or null)
 *
 * AskState = {seq, question, questionId, known, provider, asker, choice, phase: 'running' | 'done' | 'failed',
 *   error, retrieval, sides: {schema: SideState, grounded: SideState}, differences, started: boolean}
 * SideState = {variant, stage, prompt, reply, findings, vector, run, score}
 *   stage: 'queued' (the other side goes first: D3), 'writing' (the prompt is out, no reply yet),
 *   'checking' (a reply, being linted and planned), 'running' (on the store), 'scoring', 'done'
 */
import { VARIANTS } from './session.js';

/** @param {string} variant */
const emptySide = (variant) => ({ variant, stage: 'queued', prompt: null, reply: null, findings: [], vector: null, run: null, score: null });

/**
 * @param {{question: string, questionId?: string | null, providerId: string, choice: any, seq: number}} input
 */
export function startAsk({ question, questionId = null, providerId, choice, seq }) {
  return {
    seq,
    question,
    questionId,
    known: false,
    provider: { id: providerId, kind: '' },
    /** The page's provider that asked (page-providers.js id); `provider` becomes the transport's own on 'start'. */
    asker: providerId,
    choice,
    phase: 'running',
    error: null,
    retrieval: null,
    sides: { schema: emptySide('schema'), grounded: emptySide('grounded') },
    differences: null,
    started: false,
  };
}

/**
 * @param {ReturnType<typeof startAsk>} state @param {any} e an event of web/session.js
 * @returns {ReturnType<typeof startAsk>}
 */
export function reduceAsk(state, e) {
  if (!e || typeof e.type !== 'string') return state;
  /** @param {string} variant @param {Record<string, any>} patch */
  const side = (variant, patch) => {
    if (!VARIANTS.includes(variant)) return state;
    return { ...state, sides: { ...state.sides, [variant]: { ...state.sides[/** @type {'schema'|'grounded'} */ (variant)], ...patch } } };
  };
  switch (e.type) {
    case 'start':
      return { ...state, question: e.question, questionId: e.questionId, known: !!e.known, provider: e.provider, choice: e.choice, started: true };
    case 'retrieval':
      return { ...state, retrieval: e.retrieval };
    case 'prompt':
      return side(e.variant, { prompt: e.prompt, stage: 'writing' });
    case 'reply':
      return side(e.variant, { reply: e.reply, stage: e.reply?.outcome === 'ok' ? 'checking' : state.known ? 'scoring' : 'done' });
    case 'lint':
      return side(e.variant, { findings: e.findings ?? [], stage: 'running' });
    case 'vector':
      return side(e.variant, { vector: e.vector });
    case 'run':
      return side(e.variant, { run: e.run, stage: state.known ? 'scoring' : 'done' });
    case 'score':
      return side(e.variant, { score: e.score, stage: 'done' });
    case 'compare':
      return { ...state, differences: e.differences ?? [] };
    case 'done': {
      const a = e.ask ?? {};
      const fin = (/** @type {'schema'|'grounded'} */ v) => ({ ...state.sides[v], ...(a.sides?.[v] ?? {}), stage: 'done' });
      return { ...state, phase: 'done', retrieval: a.retrieval ?? state.retrieval, differences: a.differences ?? state.differences ?? [],
        sides: { schema: fin('schema'), grounded: fin('grounded') } };
    }
    default:
      return state;
  }
}

/** @param {ReturnType<typeof startAsk>} state @param {unknown} error */
export function failAsk(state, error) {
  const message = String(/** @type {any} */ (error)?.message ?? error).split('\n')[0];
  const stop = (/** @type {any} */ s) => (s.stage === 'done' ? s : { ...s, stage: 'done', run: s.run ?? { outcome: 'not-run', reason: 'ask-failed', error: message, rows: [], columns: [], columnTypes: [] } });
  return { ...state, phase: 'failed', error: message, sides: { schema: stop(state.sides.schema), grounded: stop(state.sides.grounded) } };
}

/**
 * How far the data store's build is, from 0 to 1, from its progress events ({step, steps, done, rows}), or null before the first.
 * @param {{step: number, steps: number, done?: number, rows?: number} | null | undefined} p
 */
export function loadShare(p) {
  if (!p || !p.steps) return null;
  return Math.max(0, Math.min(1, ((p.step - 1) + (p.rows ? (p.done ?? 0) / p.rows : 1)) / p.steps));
}

/**
 * A side's progress in a few words. Checking and running a query both need the store: while it is still loading, the side
 * says so, with how far it is, so an ask made in the first seconds is not taken for one that hangs.
 * @param {ReturnType<typeof emptySide>} s @param {{other?: string, storeReady?: boolean, loaded?: number | null}} [ctx]
 */
export function stageText(s, { other = 'the other query', storeReady = true, loaded = null } = {}) {
  const waiting = `Waiting for Relate to finish loading the companies${loaded === null ? '' : ` (${Math.round(loaded * 100)}%)`}; it runs then`;
  switch (s.stage) {
    case 'queued': return `Waiting: ${other} is written first`;
    case 'writing': return 'Writing the query';
    case 'checking': return storeReady ? 'Checking it against the ontology and Relate\'s planner' : waiting;
    case 'running': return storeReady ? 'Running it on Relate, in this tab' : waiting;
    case 'scoring': return 'Comparing with the reference answer';
    default: return '';
  }
}
