// @ts-check
/**
 * evidence.js (NOTES D47 to D49): what the Evidence view says, as pure functions of the compact evidence
 * file (data/eval/evidence.json, which harness/evidence.mjs derives from data/eval/results.json) and of
 * data/questions.json, so the Node harness (harness/evidence.mjs --check) computes every number and
 * verdict the page shows, and the browser test (harness/drive.mjs) compares the two. No DOM.
 *
 *   evidenceView(ev, questions)   the view's six sections as plain data: accuracy, controls against
 *                                 traps and by tag, the grid of questions against cells (with its
 *                                 groups and orders), the layer ablations, the prompts' tokens and
 *                                 the retrieval figures, and the limits, each with the section it
 *                                 qualifies
 *   answerOf(ev, cell, id)        one reply of the file: what the model wrote and how it was scored
 *   gridOrder(grid, order)        the grid's question ids in one of its orders
 *   MARKS, EXPLAINED, MEASURED, shortName(name), PROMPT_WORDS, PROMPT_SHORT, PROMPT_ABOUT, TAG_NAMES, TAG_WORDS, LAYER_WORDS,
 *   ratio(c, n), share(c, n)
 *
 * The evidence file, format 1 (harness/evidence.mjs writes it; nothing else does):
 *   {format, about, results: {file, sha256}, questions: [question id, in data/questions.json order],
 *    models: [{id, name, kind: 'hosted' | 'browser'}],
 *    cells: [{model, variant, n, correct, controls: [right, n], traps: [right, n], ran, no_reply,
 *             tags: {tag: [right, n]}, prompt_tokens: {mean, least, most, by}, cached_share, cost_usd, mean_secs}],
 *    answers: {'<model>|<variant>': [{mark, cypher, search_text, reason, error, findings: [{rule, element,
 *             message}], prompt_tokens}, one per question, in `questions` order]},
 *    retrieval: {evaluated: {questions, gold, found, full}, now: {questions, paraphrases}: retrieval.mjs's totals}}
 * A mark is `right`, `wrong` (it ran and its rows are not the reference's), `failed` (Relate could not
 * plan or run it) or `none` (no query: the reply was cut off at the token limit).
 *
 * The groups and every count are read from the marks, so a re-run evaluation moves them; only EXPLAINED
 * names questions.
 */

/** How a mark reads, without colour: a symbol, its words, and a longer account. */
export const MARKS = Object.freeze({
  right: { symbol: '✓', words: 'right', long: 'its rows match the reference query\'s' },
  wrong: { symbol: '✗', words: 'wrong', long: 'it ran, and its rows are not the reference query\'s' },
  failed: { symbol: '!', words: 'did not run', long: 'Relate could not plan or run the query' },
  none: { symbol: '–', words: 'no query', long: 'the reply was cut off before it held a query' },
});

/**
 * What reading the replies found behind some marks (README, "What the evaluation showed"): notes by hand,
 * keyed by question, shown with that question's marks. They are the only place this module names a
 * question, and each says which replies it read, so a re-run evaluation that moves a mark is seen
 * against it (harness/evidence.mjs checks that every note's question exists).
 */
export const EXPLAINED = Object.freeze(/** @type {Record<string, string>} */ ({
  'word-bank-count': 'Not the ontology\'s doing. gpt-6.2-sol\'s replies that miss it write \\b in a Cypher string, where it is a backspace, and count 0; gpt-6-luna\'s that miss it use CONTAINS \'Bank\', which also counts names where it is part of a longer word, such as SoftBank (30 or 34, not 27). The ones that pass use a full-text SEARCH, or a pattern that avoids or escapes \\b.',
  'naics-sector-of-513210': 'The schema-only replies walk BROADER the right way and pick the sector by the shape of its code; the ontology says a sector is the tree\'s level 1.',
  'ceo-costco': 'gpt-6-luna\'s grounded and focused replies match the exact name \'Costco\', which the ontology\'s guidance warns against.',
  'revenue-over-300-billion': 'gpt-6-luna\'s grounded reply reads the yearly AnnualRevenue figures instead of the headline revenue.',
}));

/** When the evaluation was made (README, "What the evaluation showed"). */
export const MEASURED = '26 and 27 November 2026';

/** A model's name where a column is narrow: gpt-6.2-sol is "sol", Qwen3.5 4B is "Qwen 4B" (the full name is beside it). @param {string} name */
export const shortName = (name) => name.replace(/^gpt-[\d.]+-/, '').replace(/^Qwen[\d.]+ /, 'Qwen ');

/** The three prompts, as a visitor reads them. */
export const PROMPT_WORDS = Object.freeze({ schema: 'Schema only', grounded: 'Whole ontology', focused: 'Focused' });
/** One letter for each, for the grid's narrow columns (its legend spells them out). */
export const PROMPT_SHORT = Object.freeze({ schema: 'S', grounded: 'O', focused: 'F' });
/** What each prompt holds. */
export const PROMPT_ABOUT = Object.freeze({
  schema: 'labels, relationship types, properties and their types: what the database can say of itself',
  grounded: 'the same schema, plus everything the ontology says the data means',
  focused: 'the same schema, plus the meaning of the parts of the ontology retrieved for the question',
});
const MAIN = /** @type {const} */ (['schema', 'grounded', 'focused']);

/** The tags as names (data/questions.json's ids are not shown). */
export const TAG_NAMES = Object.freeze({
  control: 'Control', dialect: 'Relate\'s Cypher', direction: 'Direction', 'one-way': 'One-way links', 'funding-round': 'Funding rounds',
  vocabulary: 'Coded values', alias: 'Another word', money: 'Money', 'head-office': 'Head office', naics: 'NAICS tree',
  'yearly-revenue': 'Yearly revenue', 'applicant-owner': 'Applicant and owner', citations: 'Citations', 'full-text': 'A word in a name',
});
/** What each tag tests, in a few words (data/questions.json has the long account). */
export const TAG_WORDS = Object.freeze({
  control: 'the schema and the shared instructions are enough',
  dialect: 'a control resting on a rule of Relate\'s Cypher that every prompt states',
  direction: 'which way a link between two things of one kind runs',
  'one-way': 'a two-way link stored from one side only',
  'funding-round': 'the round sits between a company and its investors',
  vocabulary: 'a value spelled only as the ontology lists it',
  alias: 'the question\'s word is not the property\'s name',
  money: 'an amount means little without the currency stored beside it',
  'head-office': 'the head office is flagged on few organizations',
  naics: 'sectors and codes in the NAICS industry tree',
  'yearly-revenue': 'a year\'s revenue is a node of its own',
  'applicant-owner': 'a patent\'s applicant and its owner can differ',
  citations: 'a citation runs from the citing patent to the cited one',
  'full-text': 'names compare exactly; a word in one needs the full-text index',
});
/** The layers an ablation leaves out, in prompt order (web/prompts.js LAYERS less structure), as names. */
export const LAYER_WORDS = Object.freeze({
  descriptions: 'Descriptions', aliases: 'Aliases', vocabularies: 'Vocabularies', labels: 'Shared labels and end counts', guidance: 'Rules', cookbook: 'Worked examples',
});
/** What each retrieval stage is, for the cost section. */
const RETRIEVAL_WORDS = Object.freeze({ alias: 'Words alone (names and aliases)', vector: 'Meaning alone (the vector search)', combined: 'Both, as the focused prompt uses them' });

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
/** @param {number} n */
const fmt = (n) => NUM.format(n);
/** "33 of 43". @param {number} c @param {number} n */
export const ratio = (c, n) => `${fmt(c)} of ${fmt(n)}`;
/** "77%", never "0%" for a part nor "100%" for less than all. @param {number} c @param {number} n */
export function share(c, n) {
  if (!n) return '-';
  const p = Math.round((100 * c) / n);
  return `${c > 0 && p === 0 ? '<1' : c < n && p === 100 ? '99' : p}%`;
}
/** A count with its share: "33 of 43 · 77%". @param {number} c @param {number} n */
const both = (c, n) => `${ratio(c, n)} · ${share(c, n)}`;
/** A token count, rounded to tens. @param {number} t */
const toks = (t) => fmt(Math.round(t / 10) * 10);
/** "+1", "−7", "±0". @param {number} d */
const signed = (d) => (d > 0 ? `+${d}` : d < 0 ? `−${-d}` : '±0');
/** A list in words: "a, b and c". @param {string[]} xs */
const and = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** "11 replies". @param {number} n @param {string} one @param {string} [many] */
const count = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

/**
 * The exact two-sided McNemar p value for `b` questions that went from wrong to right and `c` that went from right to wrong
 * between two prompts (a binomial test of b against c on the questions whose answer changed; 1 when none did).
 * @param {number} b @param {number} c
 */
export function mcnemar(b, c) {
  const n = b + c;
  if (!n) return 1;
  let term = 1;
  let sum = 0;
  for (let i = 0; i <= Math.min(b, c); i++) { sum += term; term = (term * (n - i)) / (i + 1); }
  return Math.min(1, (2 * sum) / 2 ** n);
}
/** A p value in words. @param {number} p */
export const pWords = (p) => (p < 0.001 ? 'p < 0.001' : `p = ${p.toFixed(3)}`);

/**
 * One reply of the file.
 * @param {any} ev @param {string} cell '<model>|<variant>' @param {string} id a question id
 */
export function answerOf(ev, cell, id) {
  const i = ev.questions.indexOf(id);
  return i < 0 ? null : ev.answers?.[cell]?.[i] ?? null;
}

/**
 * The Evidence view's content.
 * @param {any} ev the evidence file @param {{questions: any[], tags: Record<string, string>}} questions data/questions.json
 */
export function evidenceView(ev, questions) {
  const byId = new Map(questions.questions.map((q) => [q.id, q]));
  const ids = /** @type {string[]} */ (ev.questions);
  const of = ids.length;
  const models = /** @type {Array<{id: string, name: string, kind: string}>} */ (ev.models);
  const name = (/** @type {string} */ m) => models.find((x) => x.id === m)?.name ?? m;
  const cellOf = (/** @type {string} */ m, /** @type {string} */ v) => ev.cells.find((/** @type {any} */ c) => c.model === m && c.variant === v) ?? null;
  const hosted = models.filter((m) => m.kind === 'hosted');
  const browser = models.filter((m) => m.kind === 'browser');
  const mark = (/** @type {string} */ m, /** @type {string} */ v, /** @type {string} */ q) => answerOf(ev, `${m}|${v}`, q)?.mark ?? null;
  const isControl = (/** @type {string} */ q) => (byId.get(q)?.tags ?? []).includes('control');
  const controls = ids.filter(isControl).length;
  const traps = of - controls;
  const range = (/** @type {number[]} */ xs) => (Math.min(...xs) === Math.max(...xs) ? fmt(xs[0]) : `${fmt(Math.min(...xs))} to ${fmt(Math.max(...xs))}`);

  // ---- 1. accuracy ------------------------------------------------------------------------------------
  /** @param {{id: string, name: string, kind: string}} m */
  const accRow = (m) => ({
    model: m.id, name: m.name, kind: m.kind,
    bars: MAIN.map((v) => {
      const c = cellOf(m.id, v);
      if (c) return { variant: v, prompt: PROMPT_WORDS[v], measured: true, correct: c.correct, n: c.n, text: both(c.correct, c.n) };
      const why = m.kind === 'browser' && v === 'grounded' ? 'not asked: it does not fit the model\'s context' : 'not asked';
      return { variant: v, prompt: PROMPT_WORDS[v], measured: false, correct: null, n: null, text: why };
    }),
  });
  const hs = hosted.map((m) => cellOf(m.id, 'schema')?.correct ?? 0);
  const hg = hosted.map((m) => cellOf(m.id, 'grounded')?.correct ?? 0);
  const lifts = hosted.map((m) => `${m.name} ${cellOf(m.id, 'schema')?.correct} to ${cellOf(m.id, 'grounded')?.correct}`);
  const browserWords = browser.filter((m) => cellOf(m.id, 'schema') && cellOf(m.id, 'focused')).map((m) => `${m.name} from ${cellOf(m.id, 'schema').correct} to ${cellOf(m.id, 'focused').correct}`);
  const allUp = hosted.every((m) => (cellOf(m.id, 'grounded')?.correct ?? 0) > (cellOf(m.id, 'schema')?.correct ?? 0));
  // the same questions under two prompts: how many went wrong to right, and how many right to wrong
  const pairOf = (/** @type {{id: string, name: string}} */ m, /** @type {string} */ from, /** @type {string} */ to) => {
    const gained = ids.filter((q) => mark(m.id, from, q) !== 'right' && mark(m.id, to, q) === 'right').length;
    const lost = ids.filter((q) => mark(m.id, from, q) === 'right' && mark(m.id, to, q) !== 'right').length;
    const p = mcnemar(gained, lost);
    return { model: m.id, name: m.name, from, to, gained, lost, p, text: `${m.name}, ${/** @type {any} */ (PROMPT_WORDS)[from].toLowerCase()} to ${/** @type {any} */ (PROMPT_WORDS)[to].toLowerCase()}: ${count(gained, 'question')} went from wrong to right, ${count(lost, 'question')} from right to wrong (${pWords(p)})` };
  };
  const pairs = [
    ...hosted.filter((m) => cellOf(m.id, 'schema') && cellOf(m.id, 'grounded')).map((m) => pairOf(m, 'schema', 'grounded')),
    ...browser.filter((m) => cellOf(m.id, 'schema') && cellOf(m.id, 'focused')).map((m) => pairOf(m, 'schema', 'focused')),
  ];
  const accuracy = {
    of,
    pairs,
    pairsNote: 'The same questions, asked under two prompts: how many the model got wrong before and right after, and how many the other way. The p value is an exact McNemar test on those changes, two-sided. With one run per cell and 43 questions it is a guide to how far a lift stands out from noise, not a proof.',
    groups: [
      { kind: 'hosted', title: 'Hosted models, from OpenAI', note: 'Asked through OpenAI\'s API under strict Structured Outputs, with every prompt.', rows: hosted.map(accRow) },
      { kind: 'browser', title: 'Small models in the browser: Qwen3.5 through WebLLM', note: 'Asked through this page on WebGPU, with the schema-only and the focused prompt: the whole ontology does not fit their 8,192-token context.', rows: browser.map(accRow) },
    ].filter((g) => g.rows.length),
    summary: [
      `From the schema alone to the whole ontology, ${allUp ? 'every' : 'not every'} hosted model answered more questions right: ${and(lifts)}, of ${of}. With the schema alone they answered ${range(hs)}; with the whole ontology, ${range(hg)}.`,
      browserWords.length ? `In the browser, with the focused prompt against the schema alone: ${and(browserWords)}, of ${of}.` : '',
    ].filter(Boolean),
  };

  // ---- 2. controls against traps, and by tag -----------------------------------------------------------
  const mainCells = models.flatMap((m) => MAIN.filter((v) => cellOf(m.id, v)).map((v) => ({ model: m.id, name: m.name, kind: m.kind, variant: v })));
  const split = {
    controls, traps,
    rows: mainCells.map((x) => {
      const c = cellOf(x.model, x.variant);
      return { ...x, prompt: PROMPT_WORDS[/** @type {'schema'} */ (x.variant)], controls: { c: c.controls[0], n: c.controls[1], text: ratio(c.controls[0], c.controls[1]) }, traps: { c: c.traps[0], n: c.traps[1], text: ratio(c.traps[0], c.traps[1]) } };
    }),
    summary: (() => {
      const sc = hosted.map((m) => cellOf(m.id, 'schema').controls[0]);
      const st = hosted.map((m) => cellOf(m.id, 'schema').traps[0]);
      const gc = hosted.map((m) => cellOf(m.id, 'grounded').controls[0]);
      const gt = hosted.map((m) => cellOf(m.id, 'grounded').traps[0]);
      return `With the schema alone the hosted models answered ${range(sc)} of the ${controls} controls and ${range(st)} of the ${traps} traps. With the whole ontology, ${range(gc)} of the controls and ${range(gt)} of the traps.`;
    })(),
  };

  const tagIds = Object.keys(questions.tags);
  /** @param {Array<{model: string, variant: string}>} cs */
  const pooled = (cs, /** @type {string} */ tag) => cs.reduce((a, x) => { const t = cellOf(x.model, x.variant)?.tags?.[tag]; return t ? [a[0] + t[0], a[1] + t[1]] : a; }, [0, 0]);
  /** @param {string} id @param {string} label @param {Record<string, Array<{model: string, variant: string}>>} sets @param {string} note */
  const tagOption = (id, label, sets, note) => ({
    id, label, note,
    rows: tagIds.map((tag) => ({
      tag, name: /** @type {any} */ (TAG_NAMES)[tag] ?? tag, words: /** @type {any} */ (TAG_WORDS)[tag] ?? '', description: questions.tags[tag],
      kind: tag === 'control' || tag === 'dialect' ? 'control' : 'trap',
      questions: ids.filter((q) => (byId.get(q)?.tags ?? []).includes(tag)).length,
      bars: Object.entries(sets).map(([v, cs]) => { const [c, n] = pooled(cs, tag); return { variant: v, prompt: /** @type {any} */ (PROMPT_WORDS)[v], c, n, text: both(c, n) }; }),
    })),
  });
  const options = [
    tagOption('hosted', `The ${hosted.length} hosted models together`, { schema: hosted.map((m) => ({ model: m.id, variant: 'schema' })), grounded: hosted.map((m) => ({ model: m.id, variant: 'grounded' })) },
      `Each question counts once for each of the ${hosted.length} models, so a tag of 6 questions has ${6 * hosted.length} answers. The focused prompt is left out here: it was asked of ${hosted.filter((m) => cellOf(m.id, 'focused')).length} of them.`),
    ...models.map((m) => tagOption(m.id, m.name, Object.fromEntries(MAIN.filter((v) => cellOf(m.id, v)).map((v) => [v, [{ model: m.id, variant: v }]])), '')),
  ];
  // traps where the pooled hosted lift is largest come first, then the controls; the order stays put when the reader picks a model
  const lift = new Map(options[0].rows.map((r) => [r.tag, (r.bars[1].n ? r.bars[1].c / r.bars[1].n : 0) - (r.bars[0].n ? r.bars[0].c / r.bars[0].n : 0)]));
  const tagOrder = [...tagIds].sort((a, b) => {
    const ka = a === 'control' || a === 'dialect' ? 1 : 0;
    const kb = b === 'control' || b === 'dialect' ? 1 : 0;
    return ka - kb || (/** @type {number} */ (lift.get(b)) - /** @type {number} */ (lift.get(a))) || tagIds.indexOf(a) - tagIds.indexOf(b);
  });
  for (const o of options) o.rows.sort((a, b) => tagOrder.indexOf(a.tag) - tagOrder.indexOf(b.tag));
  const tags = { options, order: tagOrder };

  // ---- 3. the grid ---------------------------------------------------------------------------------------
  const columns = mainCells.map((x) => ({ cell: `${x.model}|${x.variant}`, model: x.model, name: x.name, abbr: shortName(x.name), kind: x.kind, variant: x.variant, short: /** @type {any} */ (PROMPT_SHORT)[x.variant], prompt: /** @type {any} */ (PROMPT_WORDS)[x.variant] }));
  const rows = ids.map((q) => {
    const marks = columns.map((c) => {
      const m = /** @type {keyof typeof MARKS} */ (mark(c.model, c.variant, q) ?? 'none');
      return { cell: c.cell, mark: m, symbol: MARKS[m].symbol, label: `${c.name}, ${c.prompt.toLowerCase()}: ${MARKS[m].words}` };
    });
    const hostedSchemaWrong = hosted.filter((m) => mark(m.id, 'schema', q) !== 'right').length;
    const groundedWrong = columns.filter((c) => c.variant !== 'schema' && mark(c.model, c.variant, q) !== 'right').length;
    return { id: q, question: String(byId.get(q)?.question ?? q), tags: (byId.get(q)?.tags ?? []).map((/** @type {string} */ t) => /** @type {any} */ (TAG_NAMES)[t] ?? t), control: isControl(q),
      marks, right: marks.filter((x) => x.mark === 'right').length, hostedSchemaWrong, groundedWrong };
  });
  const groundedCols = columns.filter((c) => c.variant !== 'schema');
  const hostedGrounded = groundedCols.filter((c) => c.kind === 'hosted');
  const groups = [
    { id: 'schema-misses', title: `Wrong for every hosted model with the schema alone`, about: 'and what the ontology did for each of them',
      items: rows.filter((r) => r.hostedSchemaWrong === hosted.length).map((r) => ({ id: r.id, question: r.question,
        note: `right with the whole ontology for ${hosted.filter((m) => mark(m.id, 'grounded', r.id) === 'right').length} of ${hosted.length}` })) },
    { id: 'grounded-misses', title: 'Wrong for a hosted model even when grounded', about: 'with the whole ontology or the focused prompt',
      items: rows.filter((r) => hostedGrounded.some((c) => mark(c.model, c.variant, r.id) !== 'right')).map((r) => ({ id: r.id, question: r.question,
        note: and(hostedGrounded.filter((c) => mark(c.model, c.variant, r.id) !== 'right').map((c) => `${c.name}, ${c.prompt.toLowerCase()}`)) })) },
    { id: 'broke', title: 'Right with the schema alone, wrong when grounded', about: 'the same model, with the whole ontology or the focused prompt',
      items: rows.flatMap((r) => {
        const broke = groundedCols.filter((c) => mark(c.model, 'schema', r.id) === 'right' && mark(c.model, c.variant, r.id) !== 'right');
        return broke.length ? [{ id: r.id, question: r.question, note: and(broke.map((c) => `${c.name}, ${c.prompt.toLowerCase()}`)) }] : [];
      }) },
    { id: 'traps-passed', title: 'Traps every hosted model got right with the schema alone', about: 'for these models the trap did not bite, so they cannot show what grounding adds',
      items: rows.filter((r) => !r.control && r.hostedSchemaWrong === 0).map((r) => ({ id: r.id, question: r.question, note: r.tags.join(', ') })) },
  ];
  const never = rows.filter((r) => r.right === 0);
  const grid = {
    columns, rows, groups,
    orders: [
      { id: 'listed', label: 'As listed: controls, then traps by tag' },
      { id: 'schema', label: 'Most hosted misses with the schema alone first' },
      { id: 'grounded', label: 'Most misses when grounded first' },
    ],
    never: never.length ? `Wrong in every cell: ${and(never.map((r) => r.question))}.` : `No question is wrong in every one of the ${columns.length} cells.`,
    legend: Object.entries(MARKS).map(([k, m]) => ({ mark: k, symbol: m.symbol, words: m.words, long: m.long, n: rows.reduce((s, r) => s + r.marks.filter((x) => x.mark === k).length, 0) })),
  };

  // ---- 4. the layer ablations ------------------------------------------------------------------------------
  const ablModels = models.filter((m) => ev.cells.some((/** @type {any} */ c) => c.model === m.id && String(c.variant).startsWith('grounded-minus-')));
  const ablRows = Object.keys(LAYER_WORDS).filter((l) => ablModels.some((m) => cellOf(m.id, `grounded-minus-${l}`))).map((layer) => ({
    layer, name: /** @type {string} */ (/** @type {any} */ (LAYER_WORDS)[layer]),
    bars: ablModels.filter((m) => cellOf(m.id, `grounded-minus-${layer}`)).map((m) => {
      const whole = cellOf(m.id, 'grounded').correct;
      const without = cellOf(m.id, `grounded-minus-${layer}`).correct;
      const v = `grounded-minus-${layer}`;
      const lost = ids.filter((q) => mark(m.id, 'grounded', q) === 'right' && mark(m.id, v, q) !== 'right');
      const gained = ids.filter((q) => mark(m.id, 'grounded', q) !== 'right' && mark(m.id, v, q) === 'right');
      return { model: m.id, name: m.name, whole, without, n: of, delta: without - whole, text: `${ratio(without, of)} (${signed(without - whole)})`,
        lost: lost.map((q) => ({ id: q, question: String(byId.get(q)?.question ?? q) })), gained: gained.map((q) => ({ id: q, question: String(byId.get(q)?.question ?? q) })) };
    }),
  }));
  const ablations = {
    models: ablModels.map((m) => ({ model: m.id, name: m.name, whole: cellOf(m.id, 'grounded')?.correct ?? null })),
    rows: ablRows,
    summary: ablModels.map((m) => {
      const bs = ablRows.flatMap((r) => r.bars.filter((b) => b.model === m.id).map((b) => ({ ...b, layer: r.name })));
      const most = [...bs].sort((a, b) => a.delta - b.delta)[0];
      const gains = bs.filter((b) => b.delta > 0).length;
      const cost = most.delta < 0 ? `Leaving out ${most.layer.toLowerCase()} cost the most, net: ${count(-most.delta, 'question')} (${most.lost.length} lost, ${most.gained.length} gained).` : `No layer's absence cost it a question, net${gains ? `; without ${count(gains, 'layer')} it answered one more` : ''}.`;
      return `${m.name}: ${ratio(cellOf(m.id, 'grounded').correct, of)} with the whole prompt; ${range(bs.map((b) => b.without))} without one layer. ${cost}`;
    }),
  };

  // ---- 5. what it costs: tokens, the focused prompt's saving, billing, retrieval -----------------------------
  const tokenRow = (/** @type {string} */ group, /** @type {string} */ m, /** @type {string} */ v) => {
    const c = cellOf(m, v);
    const values = (ev.answers[`${m}|${v}`] ?? []).map((/** @type {any} */ a) => a.prompt_tokens);
    return { group, model: m, variant: v, prompt: /** @type {any} */ (PROMPT_WORDS)[v], by: c.prompt_tokens.by, mean: c.prompt_tokens.mean, least: c.prompt_tokens.least, most: c.prompt_tokens.most, values,
      text: c.prompt_tokens.least === c.prompt_tokens.most ? `${toks(c.prompt_tokens.mean)} tokens` : `${toks(c.prompt_tokens.mean)} tokens on average, ${fmt(c.prompt_tokens.least)} to ${fmt(c.prompt_tokens.most)}` };
  };
  const firstWith = (/** @type {typeof models} */ ms, /** @type {string} */ v) => ms.find((m) => cellOf(m.id, v))?.id ?? null;
  const tokenRows = [
    ...MAIN.filter((v) => firstWith(hosted, v)).map((v) => tokenRow('hosted', /** @type {string} */ (firstWith(hosted, v)), v)),
    ...MAIN.filter((v) => firstWith(browser, v)).map((v) => tokenRow('browser', /** @type {string} */ (firstWith(browser, v)), v)),
  ];
  const saving = [...hosted, ...browser].filter((m) => cellOf(m.id, 'focused')).map((m) => {
    const from = m.kind === 'hosted' ? 'grounded' : 'schema';
    const a = cellOf(m.id, from);
    const b = cellOf(m.id, 'focused');
    const fewer = 1 - b.prompt_tokens.mean / a.prompt_tokens.mean;
    return { model: m.id, name: m.name, kind: m.kind, from, fromPrompt: /** @type {any} */ (PROMPT_WORDS)[from], a: { correct: a.correct, tokens: a.prompt_tokens.mean }, b: { correct: b.correct, tokens: b.prompt_tokens.mean },
      delta: b.correct - a.correct, fewer,
      text: fewer > 0
        ? `${toks(b.prompt_tokens.mean)} tokens against ${toks(a.prompt_tokens.mean)} (${share(Math.round(fewer * 1000), 1000)} fewer): ${ratio(b.correct, of)} right against ${a.correct} (${signed(b.correct - a.correct)})`
        : `${toks(b.prompt_tokens.mean)} tokens against ${toks(a.prompt_tokens.mean)} for the schema alone: ${ratio(b.correct, of)} right against ${a.correct} (${signed(b.correct - a.correct)})` };
  });
  const billing = hosted.filter((m) => cellOf(m.id, 'focused') && cellOf(m.id, 'grounded')).map((m) => {
    const g = cellOf(m.id, 'grounded');
    const f = cellOf(m.id, 'focused');
    return { model: m.id, name: m.name, grounded: { cached: g.cached_share, cost: g.cost_usd }, focused: { cached: f.cached_share, cost: f.cost_usd },
      text: `${m.name}: whole ontology ${share(Math.round(g.cached_share * 1000), 1000)} cached, $${g.cost_usd.toFixed(2)} for the ${of} questions; focused ${share(Math.round(f.cached_share * 1000), 1000)} cached, $${f.cost_usd.toFixed(2)}` };
  });
  /** @param {any} t retrieval.mjs's totals */
  const retrievalSet = (t) => (t ? ['alias', 'vector', 'combined'].map((k) => ({ mode: k, name: /** @type {any} */ (RETRIEVAL_WORDS)[k], got: t[k].got, gold: t.gold, full: t[k].full, n: t.n, per: Math.round((t[k].size / t.n) * 10) / 10,
    text: both(t[k].got, t.gold), detail: `every one of them for ${ratio(t[k].full, t.n)} questions; ${(Math.round((t[k].size / t.n) * 10) / 10).toFixed(1)} elements a question` })) : []);
  const R = ev.retrieval ?? {};
  // whether each cell's replies answered the prompt built today (harness/evidence.mjs `today`)
  const earlier = ev.cells.filter((/** @type {any} */ c) => MAIN.includes(c.variant) && c.today?.earlier > 0);
  const focusedCells = ev.cells.filter((/** @type {any} */ c) => c.variant === 'focused');
  const focusedCurrent = focusedCells.length > 0 && focusedCells.every((/** @type {any} */ c) => c.today && c.today.earlier === 0);
  const focusedBySize = focusedCells.some((/** @type {any} */ c) => c.today?.size > 0);
  const cost = {
    tokens: tokenRows,
    scale: Math.max(...tokenRows.map((r) => r.most)),
    saving,
    billing,
    retrieval: {
      questions: { n: R.now?.questions?.n ?? 0, rows: retrievalSet(R.now?.questions) },
      paraphrases: { n: R.now?.paraphrases?.n ?? 0, rows: retrievalSet(R.now?.paraphrases) },
      evaluated: focusedCurrent
        ? `Every focused reply in this view answered the prompt retrieval builds today (each checked by its prompt's hash${focusedBySize ? ', or by its size where a reply was recorded without one' : ''}), so these are the figures those prompts rested on.`
        : R.evaluated ? `When the focused rows above were measured, retrieval's selection held ${fmt(R.evaluated.found)} of the ${fmt(R.evaluated.gold)} elements the reference queries use, every one of them for ${ratio(R.evaluated.full, R.evaluated.questions)} questions.` : '',
    },
  };

  // ---- 6. the limits, each placed beside the numbers it qualifies -------------------------------------------
  const cut = models.flatMap((m) => MAIN.map((v) => ({ m, v, n: (ev.answers[`${m.id}|${v}`] ?? []).filter((/** @type {any} */ a) => a.mark === 'none').length }))).filter((x) => x.n);
  const cutAll = cut.reduce((s, x) => s + x.n, 0);
  const cutMost = [...cut].sort((a, b) => b.n - a.n)[0];
  const explained = ids.filter((q) => q in EXPLAINED);
  const limits = [
    { id: 'one-run', for: 'accuracy', title: 'One run per cell',
      text: `Each model was asked each question once under each prompt it was given. The hosted models were asked without a seed; the in-browser models decode greedily with seed 0, so asking again on the same machine repeats their replies, and a difference for them shows how much the prompt matters, not chance. A difference of one or two questions between two cells is within noise; ${of} questions is a small number.` },
    { id: 'browser', for: 'accuracy', title: 'The browser rows',
      text: `Each Qwen3.5 cell is one run, on one machine (an Apple M4 Max, Chrome 158 headless, WebGPU on Metal), with the schema-only and the focused prompt only, under WebLLM's JSON constraint rather than strict Structured Outputs. They say how small models do on this page, not how they compare with the hosted models on equal terms.${cutAll ? ` A reply cut off at the 512-token limit counts as wrong: ${count(cutAll, 'reply', 'replies')}, ${cutMost.n} of them ${cutMost.m.name}'s with the ${cutMost.v === 'schema' ? 'schema alone' : `${/** @type {any} */ (PROMPT_WORDS)[cutMost.v].toLowerCase()} prompt`}.` : ''}` },
    { id: 'authors', for: 'where', title: 'Who wrote the questions',
      text: `The ${of} questions, their reference queries, the scorer and the ontology were written by the same people, and repaired on these same questions after the first run: four "traps" were retagged as controls, three answers the document stated were taken out of it, and the citation rule was added during the evaluation. Several traps follow a worked example of the ontology with another company, so they also measure how well an example transfers.` },
    { id: 'baseline', for: 'where', title: 'What the schema-only prompt leaves out',
      text: 'The schema-only prompt has names and types only, with no sampled values. A schema that listed each property\'s common values would likely close several coded-value and other-word traps; this evaluation does not say how many.' },
    { id: 'weak', for: 'grid', title: 'Not every trap bites',
      text: `${groups[3].items.length} of the ${traps} traps were answered right by all ${hosted.length} hosted models with the schema alone (listed above), so for those models they cannot show what grounding adds. And a miss is not always the prompt's doing: where the replies were read, the marks of that question say what they show (${count(explained.length, 'question')}).` },
    { id: 'ablation', for: 'ablations', title: 'Two models, one run each',
      text: `The ablations were run for ${and(ablModels.map((m) => m.name))} only, once each. ${ablModels[0]?.name ?? ''} answered ${ratio(ablations.models[0]?.whole ?? 0, of)} with the whole prompt, so a layer it can do without shows as a change of one or none, in either direction.` },
    ...(earlier.length ? [{ id: 'earlier-prompt', for: 'accuracy', title: 'Some replies answered an earlier prompt',
      text: `${and(earlier.map((/** @type {any} */ c) => `${name(c.model)} with the ${/** @type {any} */ (PROMPT_WORDS)[c.variant].toLowerCase()} prompt (${ratio(c.today.earlier, c.n)} replies)`))}: the prompt changed after those replies were measured, and they were not asked again, so ${earlier.length === 1 ? 'that score is' : 'those scores are'} partly of the earlier prompt.` }] : []),
    { id: 'billing', for: 'cost', title: 'Tokens, not dollars',
      text: 'The prompt sizes are the count each model\'s own tokenizer or API reported. The dollar figures are what OpenAI\'s reported usage cost at the prices of the day of the evaluation (harness/prices.mjs): the whole-ontology prompt is the same for every question, so OpenAI served most of it from its cache, at a tenth to a twentieth of the price, by model; the focused prompt changes with the question, and none of it was cached.' },
  ];

  return {
    of, controls, traps, cells: ev.cells.length, replies: Object.values(ev.answers).reduce((s, a) => s + /** @type {any[]} */ (a).length, 0),
    accuracy, split, tags, grid, ablations, cost, limits,
  };
}

/**
 * The grid's question ids in an order: as listed, most hosted misses with the schema alone first, or
 * most misses in a grounded cell first (ties keep the listed order).
 * @param {ReturnType<typeof evidenceView>['grid']} grid @param {string} order
 */
export function gridOrder(grid, order) {
  const at = new Map(grid.rows.map((r, i) => [r.id, i]));
  const key = order === 'schema' ? (/** @type {any} */ r) => -r.hostedSchemaWrong : order === 'grounded' ? (/** @type {any} */ r) => -r.groundedWrong : () => 0;
  return [...grid.rows].sort((a, b) => key(a) - key(b) || /** @type {number} */ (at.get(a.id)) - /** @type {number} */ (at.get(b.id))).map((r) => r.id);
}
