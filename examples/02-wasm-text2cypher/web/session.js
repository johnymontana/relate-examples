// @ts-check
/**
 * session.js: one ask, from the question to the two answers and what the ontology changed. A pure
 * module: no DOM, no network of its own. The page runs it with web/engine-client.js, the Node harness
 * (harness/session.mjs) with web/engine.js directly; both give it the same `engine.call(op, args)`.
 *
 *   createSession({doc, schemaDoc, questions, engine, embed, limit?})  ->  {ask, prompt, gold, known}
 *   committedVectors(file)   an `embed` that answers from data/embeddings.json (null for a text it lacks)
 *   readEmbedded(got)        what an `embed` answered, as {vector, source, reason}
 *   isEngineFailure(run), isNotJudged(side)   whether a side's answer was never judged (D25, D33)
 *   VARIANTS, REPLY_OUTCOMES, UNJUDGED_REPLIES, RUN_OUTCOMES, EVENT_TYPES
 *
 *   doc        the curated document, parsed (lib/ogs.mjs parse): the grounded prompt, the linter, compareRuns
 *   schemaDoc  data/companies.schema.json, parsed: the schema-only prompt
 *   questions  data/questions.json, parsed: a question asked as one of these is scored against its gold
 *   engine     {call(op, args)}: 'query', 'explain' and 'retrieve' of web/engine.js's protocol
 *   embed      (text) => Promise<number[] | Embedded | null>: a text's vector (all-MiniLM-L6-v2, D20).
 *              A plain list is a committed vector, and null is none (committedVectors, in the harness);
 *              the page gives web/embedder.js pageEmbed, whose Embedded {vector, source, reason} also
 *              says where the vector came from ('committed' or 'tab') or why there is none (D30).
 *
 * session.ask({question, provider, choice?, questionId?}, onEvent?)  ->  Promise<Ask>, never rejected by
 * an ordinary failure: a refusal, invalid JSON, a provider that cannot be reached, a syntax error, a
 * write, an empty result, a missing vector are each a stated outcome. (A programming error, such as no
 * provider, still throws.)
 *
 *   provider   a transport of web/providers.js ({id, kind, ask(request, meta)}): recorded, OpenAI, or the
 *              in-browser model behind chatTransport. It is asked with meta {variant, question}, the
 *              variant 'schema' or 'grounded' and the question's id (null for a question of one's own).
 *   choice     {grounded: 'full' | 'focused', layers?}: the grounded side's prompt. 'full' is
 *              web/prompts.js groundedPrompt with `layers` (default every layer); 'focused' is
 *              focusedPrompt over what retrieval selects for the question (layers default
 *              FOCUSED_LAYERS). The schema side is always schemaOnlyPrompt. A recording holds replies
 *              to the full prompt with every layer, so any other choice makes its answers `stale`.
 *   questionId a question's id; when absent, a question whose text is one of `questions` is that one.
 *
 * Order: retrieval (focused only), then the grounded side, then the schema side (D3), then the
 * comparison. Each side: prompt, reply, lint (web/lint.js with Relate's EXPLAIN), vector (when the reply
 * has a search_text), run (engine 'query', under its guard), score (a known question). Each stage is an
 * event, emitted as it completes, so a page can render progressively:
 *
 *   {type: 'start', question, questionId, known, provider: {id, kind}, choice}
 *   {type: 'retrieval', retrieval}                  Retrieval, focused only
 *   {type: 'prompt', variant, prompt}               PromptInfo
 *   {type: 'reply', variant, reply}                 Reply
 *   {type: 'lint', variant, findings}               web/lint.js Finding[] (the syntax rule included)
 *   {type: 'vector', variant, vector}               VectorUse, when the reply has a search_text
 *   {type: 'run', variant, run}                     Run
 *   {type: 'score', variant, score}                 {verdict, reason}, a known question only
 *   {type: 'compare', differences}                  web/compare.js compareRuns
 *   {type: 'done', ask}                             the Ask below
 *
 * Ask = {question, questionId, known, provider: {id, kind}, choice, retrieval, sides: {grounded, schema}, differences}
 * Side = {variant, prompt, reply, findings, vector, run, score}
 * PromptInfo = {name: 'schema-only' | 'grounded' | 'focused', layers, chars, tokens, text}
 * Reply = {outcome, cypher, searchText, contract, message, usage, stale, staleBy, text}
 *   outcome: 'ok' (a query to run), 'no-cypher' (JSON without a query), 'stale' (a recorded reply to
 *   another prompt or wording: D21; not run), the transport's 'refusal' | 'truncated' | 'filtered' |
 *   'empty' | 'invalid-json', a ProviderError's outcome ('bad-key' | 'no-quota' | 'rate-limit' |
 *   'unknown-model' | 'network' | 'bad-request' | 'server' | 'timeout' | 'cancelled'), or 'failed' (the
 *   transport threw anything else). The outcomes of UNJUDGED_REPLIES are no answer to judge (the model
 *   refused, was cut off or filtered, or the provider was not reached): a known question's side gets
 *   the verdict 'not-scored', never 'wrong', and nothing is compared (D33). `contract` is web/prompts.js replyIssues: shown, never blocking. `text` is what the model
 *   wrote when its reply could not be used (cut off, not JSON, no query), at most REPLY_TEXT_CAP
 *   characters, so a page can show it; null otherwise.
 * VectorUse = {text, outcome: 'ok' | 'missing' | 'unused', source, reason}: 'unused' when the query has no
 *   $search_vector, 'missing' when embed gave none (the query is then not run, and `reason` says why
 *   when embed said); `source` is where the vector came from: 'committed' (data/embeddings.json) or
 *   'tab' (the model in the tab), null without one
 * Run = {outcome, reason, columns, columnTypes, rows, total, truncated, error, category, guard, store}
 *   outcome: 'rows' | 'empty' | 'not-run' | 'refused' | 'error' | 'wrote'; the last four carry `error`.
 *   'not-run' says why in `reason`: 'no-query' (no usable reply), 'write' (the linter found a write: the
 *   session does not send it), 'syntax' (Relate's EXPLAIN cannot plan it), 'no-vector'. 'refused',
 *   'error' and 'wrote' are the engine's (web/engine.js QueryResult; 'error' also when the engine call
 *   itself failed: a trap, a timeout, no store, with `category`). Rows are in web/engine.js's transfer form.
 * Retrieval = {mode: 'hybrid' | 'words' | 'vector' | 'failed', vector: boolean, vectorSource, vectorReason, elements, refs, error}:
 *   web/ontograph.js retrieve's elements, each with why it was chosen; `refs` what the focused prompt
 *   was given. 'failed' (the engine could not retrieve): the focused prompt is the structure alone.
 *   Without a vector for the question, retrieval is by its words alone ('words'); `vectorSource` is
 *   'committed' or 'tab' as in VectorUse, and `vectorReason` says why there is none, when embed said.
 */
import { compareRuns } from './compare.js';
import { engineFinding, lint } from './lint.js';
import { textKey, vectorsFor } from './ontograph.js';
import { FOCUSED_LAYERS, LAYERS, RELATE_VERSION, REPLY_SCHEMA, REPLY_SCHEMA_NAME, SEARCH_PARAMETER, focusedPrompt, groundedPrompt, promptParts, replyIssues, schemaOnlyPrompt } from './prompts.js';
import { documentForRecording } from './recording-prompt.js';
import { readCompare, score } from './score.js';

export const VARIANTS = Object.freeze(['grounded', 'schema']);
export const REPLY_OUTCOMES = Object.freeze(['ok', 'no-cypher', 'stale', 'refusal', 'truncated', 'filtered', 'empty', 'invalid-json',
  'bad-key', 'no-quota', 'rate-limit', 'unknown-model', 'network', 'bad-request', 'server', 'timeout', 'cancelled', 'failed']);
/**
 * The reply outcomes that leave nothing to judge: the model refused, was cut off or filtered, or the
 * provider was not reached or stopped. A known question's side is then 'not-scored', not 'wrong' (D33).
 * A reply that is not JSON, empty, or JSON without a query is the model's answer, and is judged wrong.
 */
export const UNJUDGED_REPLIES = Object.freeze(['refusal', 'truncated', 'filtered',
  'bad-key', 'no-quota', 'rate-limit', 'unknown-model', 'network', 'bad-request', 'server', 'timeout', 'cancelled', 'failed']);
/** The categories of a failed engine call that say nothing about the query (a timeout, a trap, no store). */
const ENGINE_CATEGORIES = ['timeout', 'trap', 'not-built', 'build-failed'];
/** True when a run is an engine failure: the query was never judged (D25). @param {any} run */
export const isEngineFailure = (run) => run?.outcome === 'error' && ENGINE_CATEGORIES.includes(run.category);
/** True when a side was never judged: an engine failure, or a reply with nothing to judge. @param {any} side */
export const isNotJudged = (side) => isEngineFailure(side?.run) || UNJUDGED_REPLIES.includes(side?.reply?.outcome);

export const RUN_OUTCOMES = Object.freeze(['rows', 'empty', 'not-run', 'refused', 'error', 'wrote']);
export const EVENT_TYPES = Object.freeze(['start', 'retrieval', 'prompt', 'reply', 'lint', 'vector', 'run', 'score', 'compare', 'done']);

const first = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
/** The most of an unusable reply's text a Reply keeps. */
export const REPLY_TEXT_CAP = 4000;
/** @param {any} t */
const capText = (t) => (typeof t === 'string' && t ? (t.length > REPLY_TEXT_CAP ? `${t.slice(0, REPLY_TEXT_CAP)}…` : t) : null);
/** The query's text with its string literals blanked, so a `$` inside one is not a parameter. @param {string} q */
const outsideStrings = (q) => q.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''");
const usesVector = (/** @type {string} */ cypher) => new RegExp(`\\$${SEARCH_PARAMETER}(?![A-Za-z0-9_])`).test(outsideStrings(cypher));

/**
 * An embed function over data/embeddings.json: a text's committed vector, or null. Throws (once, on
 * first use) when the file was made with another model.
 * @param {any} file data/embeddings.json, parsed
 * @returns {(text: string) => Promise<number[] | null>}
 */
export function committedVectors(file) {
  /** @type {Promise<void> | null} */ let checked = null;
  return async (text) => {
    checked ??= vectorsFor(file, []).then(() => undefined);
    await checked;
    const v = file?.vectors?.[await textKey(text)];
    return Array.isArray(v) ? v : null;
  };
}

/**
 * What an `embed` answered, as {vector, source, reason}: a plain list is a committed vector.
 * @param {any} got @returns {{vector: number[] | null, source: 'committed' | 'tab' | null, reason: string | null}}
 */
export function readEmbedded(got) {
  if (Array.isArray(got)) return { vector: got, source: 'committed', reason: null };
  const vector = Array.isArray(got?.vector) ? got.vector : null;
  return { vector, source: vector ? (got.source === 'tab' ? 'tab' : 'committed') : null, reason: vector ? null : (typeof got?.reason === 'string' ? got.reason : null) };
}

/**
 * @typedef {{call: (op: string, args?: any) => Promise<any>}} Engine
 * @typedef {{grounded?: 'full' | 'focused', layers?: readonly string[]}} Choice
 */

/**
 * @param {{doc: Record<string, any>, schemaDoc: Record<string, any>, questions?: {questions: Array<Record<string, any>>} | null,
 *   engine: Engine, embed: (text: string) => Promise<any>, limit?: number}} options
 */
export function createSession({ doc, schemaDoc, questions = null, engine, embed, limit }) {
  if (!engine || typeof engine.call !== 'function') throw new TypeError('createSession: engine.call is needed');
  if (typeof embed !== 'function') throw new TypeError('createSession: embed is needed');
  const list = questions?.questions ?? [];
  const byId = new Map(list.map((q) => [String(q.id), q]));
  const byText = new Map(list.map((q) => [String(q.question), q]));
  const schemaPrompt = schemaOnlyPrompt(schemaDoc);
  /** @type {Map<string, any>} */ const groundedCache = new Map();
  /** @type {Map<string, Promise<any>>} */ const goldCache = new Map();

  /** The question of data/questions.json an ask is, or null. @param {string} question @param {string | null | undefined} id */
  const known = (question, id) => (id ? byId.get(id) ?? null : byText.get(question) ?? null);

  /** @param {Choice | undefined} choice */
  const readChoice = (choice) => {
    const grounded = choice?.grounded ?? 'full';
    if (grounded !== 'full' && grounded !== 'focused') throw new TypeError(`choice.grounded is 'full' or 'focused', not ${grounded}`);
    const layers = [...(choice?.layers ?? (grounded === 'focused' ? FOCUSED_LAYERS : LAYERS))];
    return { grounded, layers };
  };

  /**
   * The engine's 'query', never rejected: a failed call is an 'error' outcome.
   * @param {string} cypher @param {Record<string, any> | null} params
   */
  async function runQuery(cypher, params) {
    try {
      return await engine.call('query', { cypher, ...(params ? { params } : {}), ...(limit ? { limit } : {}) });
    } catch (e) {
      const err = /** @type {any} */ (e);
      return { outcome: 'error', columns: [], columnTypes: [], rows: [], total: 0, truncated: false, error: first(err), category: err?.category ?? 'other', guard: null, store: null };
    }
  }

  /**
   * The gold result of a known question, as score() takes it: {columns, rows} or {error}. A result is
   * cached; a failure is not, so the next ask of the question tries again (an engine that was busy or
   * replaced says nothing about the gold query).
   * @param {Record<string, any>} q
   */
  function gold(q) {
    let p = goldCache.get(q.id);
    if (!p) {
      const made = (async () => {
        let params = null;
        if (typeof q.search_text === 'string') {
          const { vector, reason } = readEmbedded(await embed(q.search_text));
          if (!vector) return { error: `no vector for the gold query's search_text ${JSON.stringify(q.search_text)}${reason ? `: ${reason}` : ''}` };
          params = { [SEARCH_PARAMETER]: vector };
        }
        const r = await runQuery(q.gold, params);
        if (r.outcome !== 'rows' && r.outcome !== 'empty') return { error: `the gold query: ${r.error ?? r.outcome}` };
        if (r.truncated) return { error: `the gold query returns ${r.total} rows, more than the ${r.limit} sent` };
        return { columns: r.columns, rows: r.rows };
      })().catch((e) => ({ error: `the gold query: ${first(e)}` }));
      /** @type {Promise<any>} */
      const kept = made.then((g) => { if ('error' in g && goldCache.get(q.id) === kept) goldCache.delete(q.id); return g; });
      p = kept;
      goldCache.set(q.id, kept);
    }
    return p;
  }

  /**
   * The grounded side's prompt for a choice; for 'focused', with the retrieval it rests on.
   * @param {ReturnType<typeof readChoice>} choice @param {string} question @param {string} [version]
   * @returns {Promise<{prompt: import('./prompts.js').Prompt, retrieval: any}>}
   */
  async function groundedFor(choice, question, version = RELATE_VERSION) {
    const promptDoc = documentForRecording(doc, version);
    const options = { layers: choice.layers, version };
    if (choice.grounded === 'full') {
      const key = `${version}:${choice.layers.join(',')}`;
      if (!groundedCache.has(key)) groundedCache.set(key, groundedPrompt(promptDoc, options));
      return { prompt: groundedCache.get(key), retrieval: null };
    }
    /** @type {any} */ let retrieval;
    /** @type {ReturnType<typeof readEmbedded>} */ let got = { vector: null, source: null, reason: null };
    try {
      got = readEmbedded(await embed(question));
      const res = await engine.call('retrieve', { question, vector: got.vector });
      const refs = res.elements.map((/** @type {any} */ e) => e.ref);
      retrieval = { mode: res.mode, vector: !!got.vector, vectorSource: got.source, vectorReason: got.reason, elements: res.elements, refs, error: null };
    } catch (e) {
      retrieval = { mode: 'failed', vector: !!got.vector, vectorSource: got.source, vectorReason: got.reason, elements: [], refs: [], error: first(e) };
    }
    return { prompt: focusedPrompt(promptDoc, retrieval.refs, options), retrieval };
  }

  /** @param {import('./prompts.js').Prompt} p */
  const promptInfo = (p) => ({ name: p.variant, layers: [...p.layers], chars: p.chars, tokens: p.tokens, text: p.text, parts: promptParts(p) });

  /**
   * One side: reply, lint, vector, run, score.
   * @param {'grounded'|'schema'} variant @param {import('./prompts.js').Prompt} prompt @param {{question: string, id: string | null, q: any, provider: any}} ask
   * @param {(e: any) => void} emit
   */
  async function side(variant, prompt, { question, id, q, provider }, emit) {
    const s = { variant, prompt: promptInfo(prompt), reply: null, findings: [], vector: null, run: null, score: null };
    emit({ type: 'prompt', variant, prompt: s.prompt });

    // the reply
    /** @type {any} */ let reply;
    try {
      const a = await provider.ask({ system: prompt.text, user: question, schema: REPLY_SCHEMA, schemaName: REPLY_SCHEMA_NAME }, { variant, question: id });
      const base = { cypher: null, searchText: null, contract: [], message: a.message ?? null, usage: a.usage ?? null, stale: !!a.stale, staleBy: a.staleBy ?? null, text: null };
      if (!a.ok) reply = { ...base, outcome: a.problem ?? 'empty', text: capText(a.text) };
      else {
        const r = a.reply;
        const cypher = r && typeof r === 'object' && typeof r.cypher === 'string' && r.cypher.trim() ? r.cypher : null;
        const searchText = r && typeof r === 'object' && typeof r.search_text === 'string' && r.search_text.trim() ? r.search_text : null;
        reply = { ...base, cypher, searchText, contract: replyIssues(r), outcome: cypher ? 'ok' : 'no-cypher', text: cypher ? null : capText(a.text) };
        if (cypher && a.stale) reply = { ...reply, outcome: 'stale', message: `the recording was made with another ${a.staleBy === 'question' ? 'wording of the question' : 'prompt'}: its reply is not run` };
      }
    } catch (e) {
      const err = /** @type {any} */ (e);
      const outcome = typeof err?.outcome === 'string' && REPLY_OUTCOMES.includes(err.outcome) ? err.outcome : 'failed';
      reply = { outcome, cypher: null, searchText: null, contract: [], message: first(err), usage: null, stale: false, staleBy: null, text: null };
    }
    s.reply = reply;
    emit({ type: 'reply', variant, reply });

    /** @type {any} */
    const notRun = (/** @type {string} */ reason, /** @type {string} */ error) => ({ outcome: 'not-run', reason, columns: [], columnTypes: [], rows: [], total: 0, truncated: false, error, category: null, guard: null, store: null });
    if (reply.outcome !== 'ok') {
      s.run = notRun('no-query', reply.message ?? `no query to run (${reply.outcome})`);
    } else {
      const cypher = /** @type {string} */ (reply.cypher);
      // lint, with Relate's EXPLAIN as the syntax rule
      /** @type {any} */ let plan = null;
      /** @type {any} */ let failedCall = null;
      try {
        plan = await engine.call('explain', { cypher });
      } catch (e) {
        // the engine could not be asked (a trap, a timeout, no store): an engine outcome, not a syntax finding
        failedCall = { error: first(e), category: /** @type {any} */ (e)?.category ?? 'other' };
      }
      const syntax = failedCall || plan.plans ? null : await engineFinding(cypher, () => ({ error: plan.error }));
      s.findings = [...lint(cypher, doc), ...(syntax ? [syntax] : [])];
      emit({ type: 'lint', variant, findings: s.findings });
      // the vector
      let params = null;
      const wants = usesVector(cypher);
      if (reply.searchText || wants) {
        const got = reply.searchText && wants ? readEmbedded(await embed(reply.searchText)) : { vector: null, source: null, reason: null };
        s.vector = { text: reply.searchText, outcome: !wants ? 'unused' : got.vector ? 'ok' : 'missing', source: got.source, reason: got.reason };
        emit({ type: 'vector', variant, vector: s.vector });
        if (got.vector) params = { [SEARCH_PARAMETER]: got.vector };
      }
      if (failedCall) s.run = { ...notRun('no-query', failedCall.error), outcome: 'error', reason: null, category: failedCall.category };
      else if (s.findings.some((f) => f.rule === 'write-clause')) s.run = notRun('write', 'not run: the query writes');
      else if (syntax) s.run = notRun('syntax', syntax.message);
      else if (wants && !params) s.run = notRun('no-vector', reply.searchText ? `no vector for its search_text ${JSON.stringify(reply.searchText)}${s.vector?.reason ? `: ${s.vector.reason}` : ''}` : `the query uses $${SEARCH_PARAMETER} and its search_text is null`);
      else {
        const r = await runQuery(cypher, params);
        s.run = { outcome: r.outcome, reason: null, columns: r.columns, columnTypes: r.columnTypes, rows: r.rows, total: r.total, truncated: r.truncated, error: r.error ?? null, category: r.category ?? null, guard: r.guard ?? null, store: r.store ?? null };
      }
    }
    emit({ type: 'run', variant, run: s.run });

    // the score, against the gold rows
    if (q) {
      const g = UNJUDGED_REPLIES.includes(reply.outcome) ? null : await gold(q);
      if (!g) s.score = { verdict: 'not-scored', reason: `there was no query to judge (${reply.outcome})` };
      else if (isEngineFailure(s.run)) s.score = { verdict: 'not-scored', reason: `the engine could not run it (${s.run.category}), so it was not judged` };
      else if ('error' in g) s.score = { verdict: 'wrong', reason: `no gold result: ${g.error}` };
      else {
        const ran = s.run.outcome === 'rows' || s.run.outcome === 'empty';
        const candidate = !ran ? { error: s.run.error ?? s.run.outcome }
          : s.run.truncated ? { error: `returned ${s.run.total} rows, more than the ${s.run.rows.length} sent; the reference has ${g.rows.length}` }
            : { columns: s.run.columns, rows: s.run.rows };
        s.score = score(g, candidate, readCompare(q.compare));
      }
      emit({ type: 'score', variant, score: s.score });
    }
    return s;
  }

  /**
   * @param {{question: string, provider: any, choice?: Choice, questionId?: string | null}} input
   * @param {(event: any) => void} [onEvent]
   */
  async function ask(input, onEvent) {
    const question = String(input?.question ?? '');
    if (!question.trim()) throw new TypeError('ask: a question is needed');
    const provider = input?.provider;
    if (!provider || typeof provider.ask !== 'function') throw new TypeError('ask: a provider (web/providers.js) is needed');
    const choice = readChoice(input.choice);
    const q = known(question, input.questionId);
    const id = q ? String(q.id) : input.questionId ?? null;
    const emit = (/** @type {any} */ e) => { try { onEvent?.(e); } catch { /* a page's renderer never stops an ask */ } };
    const who = { id: String(provider.id ?? ''), kind: String(provider.kind ?? '') };
    emit({ type: 'start', question, questionId: id, known: !!q, provider: who, choice });

    const version = provider.kind === 'recorded' ? provider.promptVersion ?? RELATE_VERSION : RELATE_VERSION;
    const { prompt: gPrompt, retrieval } = await groundedFor(choice, question, version);
    if (retrieval) emit({ type: 'retrieval', retrieval });
    const ctx = { question, id, q, provider };
    const grounded = await side('grounded', gPrompt, ctx, emit);
    const schema = await side('schema', version === RELATE_VERSION ? schemaPrompt : schemaOnlyPrompt(schemaDoc, { version }), ctx, emit);

    const asSide = (/** @type {any} */ s) => ({
      cypher: s.reply.cypher ?? '',
      findings: s.findings,
      result: s.run.outcome === 'rows' || s.run.outcome === 'empty' ? { error: null, columns: s.run.columns, rows: s.run.rows } : { error: s.run.error ?? s.run.outcome, rows: [] },
    });
    // an engine that failed, or a side with no answer to judge, says nothing about the ontology: nothing is compared (D25, D33)
    const differences = isNotJudged(schema) || isNotJudged(grounded) ? [] : compareRuns({ schema: asSide(schema), grounded: asSide(grounded) }, doc);
    emit({ type: 'compare', differences });
    const result = { question, questionId: id, known: !!q, provider: who, choice, retrieval, sides: { grounded, schema }, differences };
    emit({ type: 'done', ask: result });
    return result;
  }

  /**
   * The prompt one side gets for a choice and question, without asking anything (for the page's prompt view).
   * @param {'grounded'|'schema'} variant @param {string} question @param {Choice} [choice]
   */
  async function prompt(variant, question, choice) {
    if (variant === 'schema') return { prompt: promptInfo(schemaPrompt), retrieval: null };
    const r = await groundedFor(readChoice(choice), question);
    return { prompt: promptInfo(r.prompt), retrieval: r.retrieval };
  }

  return {
    ask,
    prompt,
    /** The gold result of a question of data/questions.json, by id. @param {string} id */
    gold: (id) => { const q = byId.get(id); return q ? gold(q) : Promise.resolve({ error: `no question ${id}` }); },
    /** The question of data/questions.json with this text or id, or null. @param {string} text @param {string} [id] */
    known: (text, id) => known(text, id),
  };
}
