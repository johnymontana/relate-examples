#!/usr/bin/env node
// @ts-check
/**
 * harness/recorded.mjs: the recorded answers (data/recorded/<model>.json) replayed as the page will
 * replay them offline, and the evaluation file (data/eval/results.json) read for consistency, on
 * Relate's WASM build. No model and no network. From the example's directory:
 *
 *   node harness/recorded.mjs [--out DIR]     writes DIR/recorded.txt (byte-stable, for the diff); DIR defaults to out/
 *        [--recorded DIR]                     another directory of recordings (development: data/recorded/ by default)
 *
 *   1. each recording through web/providers.js recordedTransport, asked with the prompts as they are
 *      now (web/prompts.js schemaOnlyPrompt and groundedPrompt): a reply made with another prompt is
 *      `stale` (D21), and the run fails, saying how to re-record. Every question of
 *      data/questions.json must have a schema and a grounded reply, and no other.
 *   2. every recorded reply checked as the page checks it: the reply contract (replyIssues), the
 *      linter with Relate's EXPLAIN (web/lint.js lintAll), then run on the store built from the
 *      document unless the linter finds a write, then scored against the gold result (web/score.js).
 *      A search_text is bound as $search_vector from data/embeddings.json, and so is the gold
 *      query's (harness/embed.mjs makes the vectors; a missing one fails the run). Per question:
 *      each variant's verdict, rows, findings and the scorer's reason, and what web/compare.js
 *      compareRuns says the ontology changed. The diff of this file pins every outcome.
 *   3. data/eval/results.json is evidence, not a test (README, "What the evaluation showed"): the run
 *      checks only that it describes these questions and this recording (its question ids, every
 *      model and variant answering each question once, the recorded model's replies and prompt
 *      hashes equal to the recording's, its aggregate counts equal to its own rows), and prints its
 *      table. Whether its verdicts equal this run's is printed, not pinned: a scorer change shows here
 *      first, and the evaluation is then re-run by hand.
 *
 * A broken check prints `PIN: the recorded answers: ...` on stderr, and the run exits 1 after
 * writing its file. Timings go to stderr only.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { compareRuns } from '../web/compare.js';
import { lintAll } from '../web/lint.js';
import { vectorsFor } from '../web/ontograph.js';
import { RELATE_VERSION, REPLY_SCHEMA, SEARCH_PARAMETER, groundedPrompt, replyIssues, schemaOnlyPrompt } from '../web/prompts.js';
import { ProviderError, listModels, openaiTransport, recordedTransport, redactKey, sha256Hex } from '../web/providers.js';
import { documentForRecording } from '../web/recording-prompt.js';
import { readCompare, score } from '../web/score.js';
import { RELATE, EX, SCHEMA_DOCUMENT, buildStore, openDocument } from './companies.mjs';

let out = path.join(EX, 'out');
let recDir = path.join(EX, 'data/recorded');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else if (process.argv[i] === '--recorded') recDir = path.resolve(process.argv[++i]);
  else throw new Error(`recorded.mjs: unknown argument ${process.argv[i]}\nusage: node harness/recorded.mjs [--out DIR] [--recorded DIR]`);
}

const VARIANTS = /** @type {const} */ (['schema', 'grounded']);
let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: the recorded answers: ${what}\n`);
};
const yes = (/** @type {boolean} */ b) => (b ? 'yes' : 'NO');
const first = (/** @type {unknown} */ e) => String(/** @type {any} */ (e)?.message ?? e).split('\n')[0];
const rowsWord = (/** @type {number} */ n) => `${n} ${n === 1 ? 'row' : 'rows'}`;
/** @param {string} model */
const rerecord = (model) => `re-record it: bash -c 'cd examples/02-wasm-text2cypher && source ../../scripts/env.sh && node harness/llm-eval.mjs --run ${model}:schema,grounded --record' (needs OPENAI_API_KEY; it also rewrites data/eval/), then node harness/embed.mjs, then ./run.sh --update after reading the diff (AGENTS.md, "Example 02's vectors and recorded answers")`;

const { doc, file } = openDocument();
const schemaDoc = JSON.parse(fs.readFileSync(SCHEMA_DOCUMENT, 'utf8'));
/** @type {{questions: Array<Record<string, any>>, tags: Record<string, string>}} */
const Q = JSON.parse(fs.readFileSync(path.join(EX, 'data/questions.json'), 'utf8'));
const ids = Q.questions.map((q) => q.id);
const embeddings = JSON.parse(fs.readFileSync(path.join(EX, 'data/embeddings.json'), 'utf8'));
const prompts = { schema: schemaOnlyPrompt(schemaDoc), grounded: groundedPrompt(doc) };
const hashes = { schema: await sha256Hex(prompts.schema.text), grounded: await sha256Hex(prompts.grounded.text) };

const recFiles = fs.existsSync(recDir) ? fs.readdirSync(recDir).filter((f) => f.endsWith('.json')).sort() : [];
if (!recFiles.length) pin('data/recorded/ holds no recording');
/** @type {Array<{name: string, rec: any}>} */
const recordings = recFiles.map((name) => ({ name, rec: JSON.parse(fs.readFileSync(path.join(recDir, name), 'utf8')) }));

/** @type {string[]} */
const L = [`# The recorded answers (harness/recorded.mjs, Relate ${RELATE} WASM)`, ''];
L.push(`prompts now: schema ${hashes.schema.slice(0, 16)} (${prompts.schema.chars} chars), grounded ${hashes.grounded.slice(0, 16)} (${prompts.grounded.chars} chars)`, '');

// ---- the vectors: every search_text, the questions' and the replies' -------------------------------------------------

/** @param {any} reply */
const searchText = (reply) => (reply && typeof reply.search_text === 'string' && reply.search_text.trim() ? reply.search_text : null);
const texts = [
  ...Q.questions.filter((q) => 'search_text' in q).map((q) => /** @type {string} */ (q.search_text)),
  ...recordings.flatMap(({ rec }) => Object.values(rec.replies ?? {}).flatMap((r) => VARIANTS.map((v) => searchText(/** @type {any} */ (r)?.[v]?.reply)))).filter((t) => t !== null),
];
const vectors = await vectorsFor(embeddings, /** @type {string[]} */ (texts));
for (const t of new Set(texts)) if (t !== null && !vectors.has(t)) pin(`data/embeddings.json has no vector for the search_text ${JSON.stringify(t)}: run node harness/embed.mjs`);

// ---- the store and the gold results --------------------------------------------------------------------------------

const t0 = performance.now();
let store = await buildStore(doc, file);
process.stderr.write(`recorded.mjs: store built in ${Math.round(performance.now() - t0)} ms\n`);
const raw = (/** @type {string} */ s) => store.db.execute(s, null);
const usesVector = (/** @type {string} */ c) => new RegExp(`\\$${SEARCH_PARAMETER}\\b`).test(c.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''"));

/**
 * A statement's result as score() takes it, or {error}; a statement that moves the store's counters
 * fails the run, and the store is built again before anything else reads it (NOTES P7).
 * @param {string} cypher @param {Record<string, any> | null} params @param {string} what
 */
async function run(cypher, params, what) {
  /** @type {any} */
  let env;
  try {
    env = rw.exec(store.db, cypher, params ?? undefined);
  } catch (e) {
    return { error: first(e) };
  }
  const moved = Object.entries(env.stats ?? {}).filter(([, v]) => typeof v === 'number' && v !== 0);
  if (moved.length) {
    pin(`${what} wrote to the store (${moved.map(([k, v]) => `${k} ${v}`).join(', ')})`);
    store.free();
    store = await buildStore(doc, file);
    return { error: 'the query wrote; the store was built again' };
  }
  return { columns: /** @type {string[]} */ (env.columns ?? []), rows: /** @type {any[]} */ (env.rows ?? []) };
}

/** @type {Map<string, any>} */
const golds = new Map();
for (const q of Q.questions) {
  const v = 'search_text' in q ? vectors.get(q.search_text) : null;
  if ('search_text' in q && !v) continue;
  const g = await run(q.gold, v ? { [SEARCH_PARAMETER]: v } : null, `the gold query of ${q.id}`);
  if ('error' in g) pin(`the gold query of ${q.id} fails: ${g.error}`);
  else golds.set(q.id, g);
}

// ---- 1 and 2. each recording ------------------------------------------------------------------------------------------

/** @type {Map<string, Map<string, Record<string, any>>>} model -> "variant|question" -> outcome */
const outcomes = new Map();
const qById = new Map(Q.questions.map((q) => [q.id, q]));
const recordedVersions = new Set();

for (const { name, rec } of recordings) {
  let transport;
  try {
    transport = recordedTransport(rec);
  } catch (e) {
    pin(`data/recorded/${name}: ${first(e)}`);
    continue;
  }
  const model = rec.model;
  const version = transport.promptVersion ?? RELATE_VERSION;
  recordedVersions.add(version);
  const historical = { schema: schemaOnlyPrompt(schemaDoc, { version }), grounded: groundedPrompt(documentForRecording(doc, version), { version }) };
  L.push(`## data/recorded/${name}: ${model} (reasoning effort ${rec.effort ?? 'none'})`, '');
  const have = Object.keys(rec.replies ?? {});
  const extra = have.filter((id) => !qById.has(id));
  const lacking = ids.flatMap((id) => VARIANTS.filter((v) => !rec.replies?.[id]?.[v]).map((v) => `${id}/${v}`));
  if (extra.length) pin(`data/recorded/${name} answers questions data/questions.json lacks: ${extra.join(', ')}; ${rerecord(model)}`);
  if (lacking.length) pin(`data/recorded/${name} has no reply for ${lacking.slice(0, 4).join(', ')}${lacking.length > 4 ? ', ...' : ''}; ${rerecord(model)}`);
  L.push(`a schema and a grounded reply for each of the ${ids.length} questions, and nothing else: ${yes(!extra.length && !lacking.length)}`);

  /** @type {Map<string, Record<string, any>>} */
  const mine = new Map();
  outcomes.set(model, mine);
  /** @type {Record<string, number>} */
  const stale = { schema: 0, grounded: 0 };
  /** @type {string[]} */
  const staleQuestions = [];
  /** @type {string[]} */
  const P = [];
  for (const q of Q.questions) {
    if (lacking.some((x) => x.startsWith(`${q.id}/`))) continue;
    /** @type {Record<string, any>} */
    const sides = {};
    P.push(`${q.id} [${q.tags.join(', ')}]`);
    for (const v of VARIANTS) {
      const a = await transport.ask({ system: historical[v].text, user: q.question, schema: REPLY_SCHEMA }, { variant: v, question: q.id });
      if (a.stale && a.staleBy === 'prompt') stale[v]++;
      else if (a.stale && !staleQuestions.includes(q.id)) staleQuestions.push(q.id);
      /** @type {Record<string, any>} */
      const o = { variant: v, question: q.id, reply: a.ok ? a.reply : null, contract: [], findings: [], ran: false, rows: null, verdict: 'wrong', reason: '' };
      if (!a.ok || typeof a.reply?.cypher !== 'string' || !a.reply.cypher.trim()) {
        o.reason = `no usable reply: ${a.ok ? 'no cypher' : a.problem}`;
        sides[v] = { cypher: '', findings: [], result: { error: o.reason, rows: [] } };
      } else {
        const { cypher } = a.reply;
        o.contract = replyIssues(a.reply);
        const findings = await lintAll(cypher, doc, { exec: raw });
        o.findings = findings.map((f) => f.rule);
        const st = searchText(a.reply);
        const vec = st && usesVector(cypher) ? vectors.get(st) : null;
        /** @type {any} */
        let result;
        if (findings.some((f) => f.rule === 'write-clause')) result = { error: 'not run: the query writes' };
        else if (st && usesVector(cypher) && !vec) result = { error: 'not run: no vector for its search_text' };
        else result = await run(cypher, vec ? { [SEARCH_PARAMETER]: vec } : null, `${model}'s ${v} reply to ${q.id}`);
        o.ran = !('error' in result);
        if (o.ran) o.rows = result.rows.length;
        const gold = golds.get(q.id);
        const s = gold ? score(gold, result, readCompare(q.compare)) : { verdict: 'wrong', reason: 'no gold result' };
        o.verdict = s.verdict;
        o.reason = s.reason;
        sides[v] = { cypher, findings, result: 'error' in result ? { error: result.error, rows: [] } : { error: null, columns: result.columns, rows: result.rows } };
      }
      mine.set(`${v}|${q.id}`, o);
      const shownRows = o.ran ? rowsWord(o.rows) : 'did not run';
      P.push(`  ${v.padEnd(8)}  ${o.verdict.padEnd(7)}  ${shownRows.padEnd(11)}  findings: ${o.findings.length ? o.findings.join(', ') : 'none'}${o.contract.length ? `; contract: ${o.contract.join('; ')}` : ''}`);
      P.push(`            ${o.reason}`);
    }
    const diffs = compareRuns({ schema: sides.schema, grounded: sides.grounded }, doc);
    P.push(`  the ontology changed: ${diffs.length ? diffs.map((d) => `${d.kind}${d.element ? ` (${d.element})` : ''}`).join('; ') : 'nothing'}`);
  }
  for (const v of VARIANTS) {
    const ok = stale[v] === 0;
    if (!ok) {
      pin(`data/recorded/${name} was made with another ${v} prompt (recorded ${String(rec.prompts?.[v]).slice(0, 16)}, now ${hashes[v].slice(0, 16)}): a change to the ontology document, data/companies.schema.json or web/prompts.js makes a recording stale; ${rerecord(model)}`);
    }
    L.push(`its ${v} prompt matches the saved version ${version} (recordedTransport: no reply stale): ${yes(ok)}`);
  }

  if (staleQuestions.length) pin(`data/recorded/${name} holds replies to another wording of ${staleQuestions.slice(0, 4).join(', ')}${staleQuestions.length > 4 ? ', ...' : ''}${staleQuestions.length > 4 ? ` (${staleQuestions.length} questions)` : ''}: a reworded question makes its recorded replies stale; ${rerecord(model)}`);
  L.push(`every reply answers its question as now worded (recordedTransport: no reply stale by its question): ${yes(!staleQuestions.length)}`);

  // the tally
  const all = [...mine.values()];
  /** @param {string} v @param {(q: any) => boolean} f */
  const count = (v, f) => {
    const rs = all.filter((o) => o.variant === v && f(qById.get(o.question)));
    return `${rs.filter((o) => o.verdict === 'correct').length}/${rs.length}`;
  };
  L.push('', 'variant   correct  controls  traps   ran  lint-flagged  contract issues');
  for (const v of VARIANTS) {
    const rs = all.filter((o) => o.variant === v);
    L.push(`${v.padEnd(9)} ${count(v, () => true).padStart(7)}  ${count(v, (q) => q.tags.includes('control')).padStart(8)}  ${count(v, (q) => !q.tags.includes('control')).padStart(5)}  ${String(rs.filter((o) => o.ran).length).padStart(4)}  ${String(rs.filter((o) => o.findings.length).length).padStart(12)}  ${String(rs.filter((o) => o.contract.length).length).padStart(15)}`);
  }
  L.push('', 'by tag (correct/asked): schema, grounded');
  for (const tag of Object.keys(Q.tags)) {
    L.push(`  ${tag.padEnd(16)} ${count('schema', (q) => q.tags.includes(tag)).padStart(5)}  ${count('grounded', (q) => q.tags.includes(tag)).padStart(5)}`);
  }
  const fixed = ids.filter((id) => mine.get(`schema|${id}`)?.verdict === 'wrong' && mine.get(`grounded|${id}`)?.verdict === 'correct');
  const broke = ids.filter((id) => mine.get(`schema|${id}`)?.verdict === 'correct' && mine.get(`grounded|${id}`)?.verdict === 'wrong');
  L.push('', `grounding turned ${fixed.length} wrong answers right: ${fixed.join(', ') || 'none'}`, `and ${broke.length} right answers wrong: ${broke.join(', ') || 'none'}`);
  L.push('', '### Per question: each variant\'s verdict, rows and lint findings, the scorer\'s reason, and what web/compare.js says the ontology changed', '', ...P, '');
}

store.free();

// ---- the provider's errors never carry a key (NOTES O5) -------------------------------------------------------------------

L.push('## The provider\'s error messages carry no key', '');
{
  const secret = 'sk-test-NOTAREALKEY0123456789abcdef';
  const echo = (/** @type {number} */ status, /** @type {string} */ message, /** @type {string} */ code) => async () => new Response(JSON.stringify({ error: { message, type: 'invalid_request_error', code } }), { status, headers: { 'content-type': 'application/json' } });
  /** @type {Array<[string, number, string, string, string, string?, string[]?]>} */
  const cases = [
    ['a malformed key, echoed whole', 401, `Incorrect API key provided: ${secret}. You can find your API key at https://platform.openai.com/account/api-keys.`, 'invalid_api_key', 'bad-key'],
    ['a key shown as prefix and suffix', 401, 'Incorrect API key provided: sk-test-********************cdef. You can find your API key at ...', 'invalid_api_key', 'bad-key'],
    ['the whole key inside another message', 429, `Rate limit reached for the key ${secret} on requests per minute.`, 'rate_limit_exceeded', 'rate-limit'],
    ['a short key inside a bad request', 400, 'Invalid value for the key sk-bad', 'invalid_value', 'bad-request'],
    // keys with a character the generic sk- pattern does not cover, and a key that does not start with sk-: the key itself is removed first
    ['a key with a + in it, in a bad request', 400, 'Invalid value: sk-proj-FAKEabc+def999XYZ.', 'invalid_value', 'bad-request', 'sk-proj-FAKEabc+def999XYZ', ['abc+def', '999XYZ']],
    ['a key with brackets, in a bad request', 400, 'Invalid value: sk-proj-FAKE$abc(def)', 'invalid_value', 'bad-request', 'sk-proj-FAKE$abc(def)', ['$abc', '(def)']],
    ['a key that does not start with sk-, shown as prefix and suffix, in a rate limit', 429, 'Rate limit reached for FAKEKE...3456 on requests per minute.', 'rate_limit_exceeded', 'rate-limit', 'FAKEKEYabcdef123456', ['FAKEKE', '3456']],
    ['the same, in a server error', 500, 'Internal error for FAKEKE...3456', 'server_error', 'server', 'FAKEKEYabcdef123456', ['FAKEKE', '3456']],
  ];
  for (const [what, status, message, code, outcome, own, parts = []] of cases) {
    const key = own ?? secret;
    /** @type {string[]} */
    const seen = [];
    for (const via of ['chat', 'models']) {
      try {
        if (via === 'chat') await openaiTransport({ apiKey: key, fetch: /** @type {any} */ (echo(status, message, code)), model: 'gpt-6-luna' }).ask({ system: 's', user: 'u', schema: REPLY_SCHEMA });
        else await listModels({ apiKey: key, fetch: /** @type {any} */ (echo(status, message, code)) });
        seen.push('no error');
      } catch (e) {
        seen.push(e instanceof ProviderError ? `${e.outcome}: ${e.message}` : `not a ProviderError: ${first(e)}`);
      }
    }
    const clean = seen.every((t) => !t.includes(key) && !t.includes('NOTAREALKEY') && !/sk-bad|sk-test|cdef/.test(t) && !parts.some((x) => t.includes(x)) && t.startsWith(`${outcome}: `));
    if (!clean) pin(`an error of the provider (${what}) leaks a key or has another outcome: ${seen.join(' | ')}`);
    L.push(`${what}: ${seen[0]} [${yes(clean)}]`);
  }
  const text = redactKey(`using ${secret} and sk-proj-abc_DEF-123`, secret);
  const ok = text === 'using sk-... and sk-...';
  if (!ok) pin(`redactKey gave ${text}`);
  L.push(`redactKey: ${text} [${yes(ok)}]`, '');
}

// ---- 3. the evaluation file ----------------------------------------------------------------------------------------------

const EVAL = path.join(EX, 'data/eval/results.json');
L.push('## data/eval/results.json (evidence, read for consistency)', '');
if (!fs.existsSync(EVAL)) pin('data/eval/results.json does not exist');
else {
  const E = JSON.parse(fs.readFileSync(EVAL, 'utf8'));
  /** @type {Array<[string, boolean]>} */
  const checks = [];
  const check = (/** @type {string} */ what, /** @type {boolean} */ ok) => {
    checks.push([what, ok]);
    if (!ok) pin(`data/eval/results.json: ${what}: NO (re-run harness/llm-eval.mjs, or fix the file's writer)`);
  };
  check('format 1, on the recorded prompt version and this document', E.format === 1 && recordedVersions.size === 1 && recordedVersions.has(E.relate) && E.document?.id === doc.id && E.document?.version === doc.version);
  check(`it counts ${ids.length} questions, and every row names one of them`, E.questions === ids.length && E.results.every((/** @type {any} */ r) => qById.has(r.question)));
  /** @type {Map<string, any[]>} */
  const pairs = new Map();
  for (const r of E.results) pairs.set(`${r.model}|${r.variant}`, [...(pairs.get(`${r.model}|${r.variant}`) ?? []), r]);
  check('each model and variant answers every question once', [...pairs.values()].every((rs) => rs.length === ids.length && new Set(rs.map((r) => r.question)).size === ids.length));
  for (const { name, rec } of recordings) {
    const same = VARIANTS.every((v) => (pairs.get(`${rec.model}|${v}`) ?? []).every((r) => JSON.stringify(r.reply) === JSON.stringify(rec.replies?.[r.question]?.[v]?.reply ?? null) && r.prompt?.sha256 === rec.prompts?.[v]))
      && VARIANTS.every((v) => pairs.has(`${rec.model}|${v}`));
    check(`its ${rec.model} schema and grounded rows hold data/recorded/${name}'s replies and prompt hashes`, same);
  }
  const agg = E.aggregates?.by_model_variant ?? {};
  check('its counts by model and variant are its rows\'', [...pairs].every(([p, rs]) => agg[p]?.n === rs.length && agg[p]?.correct === rs.filter((r) => r.verdict === 'correct').length && agg[p]?.ran === rs.filter((r) => r.ran).length)
    && Object.keys(agg).length === pairs.size);
  const byTag = E.aggregates?.by_tag ?? {};
  check('its counts by tag are its rows\'', [...pairs].every(([p, rs]) => Object.keys(Q.tags).every((t) => {
    const sub = rs.filter((r) => qById.get(r.question)?.tags.includes(t));
    return byTag[p]?.[t] === `${sub.filter((r) => r.verdict === 'correct').length}/${sub.length}`;
  })));
  for (const [what, ok] of checks) L.push(`${what}: ${yes(ok)}`);
  L.push('', `${'model and variant'.padEnd(40)} correct  controls  traps`);
  for (const [p, rs] of [...pairs].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const c = (/** @type {(q: any) => boolean} */ f) => { const s = rs.filter((r) => f(qById.get(r.question))); return `${s.filter((r) => r.verdict === 'correct').length}/${s.length}`; };
    L.push(`${p.replace('|', ' ').padEnd(40)} ${c(() => true).padStart(7)}  ${c((q) => q.tags.includes('control')).padStart(8)}  ${c((q) => !q.tags.includes('control')).padStart(5)}`);
  }
  // the verdicts against this run's: printed, not pinned
  for (const [model, mine] of outcomes) {
    const differ = [];
    let n = 0;
    for (const v of VARIANTS) {
      for (const r of pairs.get(`${model}|${v}`) ?? []) {
        n++;
        if (mine.get(`${v}|${r.question}`)?.verdict !== r.verdict) differ.push(`${v}/${r.question}`);
      }
    }
    L.push('', `${model}: the file's verdicts equal this run's for ${n - differ.length} of ${n} replies${differ.length ? ` (not for ${differ.join(', ')}: the scorer, a gold query or the store changed since the evaluation; re-run it by hand)` : ''}`);
  }
}

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'recorded.txt'), `${L.join('\n')}\n`);
process.stderr.write(`recorded.mjs: wrote recorded.txt in ${Math.round(performance.now() - t0)} ms${failed ? ' (with PIN failures)' : ''}\n`);
process.exitCode = failed ? 1 : 0;
