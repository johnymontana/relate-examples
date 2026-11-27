// @ts-check
/**
 * view-ask.js: the Ask view. A question, the provider that answers it, and the two answers side by
 * side as the ask progresses: the query each prompt got (findings marked in place), whether it ran,
 * its rows, and for a known question whether it matches the reference answer; then what the
 * ontology changed, each difference opening the ontology entry behind it.
 *
 *   mount(root, ctx)  draws the view into `root` and keeps it drawn from ctx.store; returns {show()}
 *
 * It reads the store's `ask` (ask-events.js), `provider`, `providers`, `busy`, `engine` and
 * `progress`, and acts only through ctx.actions (app.js). Test hooks are data-testid attributes; the
 * page's README lists them.
 */
import { stageText } from './ask-events.js';
import { isEngineFailure } from './session.js';
import { cypherBlock, fmt, h, openDialog, plural, resultTable, tokens } from './dom.js';
import { RULES, refName } from './lint.js';

/** Rows drawn at first; the rest behind a button (the engine sends at most its row limit). */
const ROWS_SHOWN = 50;

const SIDES = /** @type {const} */ ({
  schema: {
    title: 'Schema only',
    blurb: 'Labels, relationship types and property types: what the database itself can tell a model.',
  },
  grounded: {
    title: 'Grounded in the ontology',
    blurb: 'The same schema, plus what the ontology says the data means: descriptions, aliases, vocabularies, rules and worked examples.',
    focused: 'The same schema, plus what the ontology says about the parts of it retrieved for this question.',
  },
});

const REPLY_WORDS = /** @type {Record<string, string>} */ ({
  'no-cypher': 'The model replied without a query',
  stale: 'Not run: the recording was made for another prompt',
  refusal: 'The model refused to answer',
  truncated: 'The reply was cut off before it ended',
  filtered: 'The reply was filtered by the provider',
  empty: 'The model gave an empty reply',
  'invalid-json': 'The reply was not the JSON asked for',
  'bad-key': 'The provider refused the key',
  'no-quota': 'The account has no quota left',
  'rate-limit': 'Too many requests: try again shortly',
  'unknown-model': 'The provider has no answer for this',
  network: 'The provider could not be reached',
  'bad-request': 'The provider refused the request',
  server: 'The provider failed',
  failed: 'Asking the model failed',
});

const KIND_WORDS = /** @type {Record<string, string>} */ ({
  outcome: 'Outcome', rows: 'Rows', columns: 'Columns', direction: 'Direction', currency: 'Currency', vocabulary: 'Vocabulary', names: 'Names',
});

/** "the reply's text" in one line for a status. @param {any} run */
function runWords(run) {
  if (!run) return { text: '', cls: '' };
  switch (run.outcome) {
    case 'rows': return { text: run.truncated ? `Ran: ${fmt(run.total)} rows; the first ${fmt(run.rows.length)} were sent` : `Ran: ${plural(run.total ?? run.rows.length, 'row')}`, cls: 'ok' };
    case 'empty': return { text: 'Ran: no rows', cls: 'ok' };
    case 'wrote': return { text: 'It wrote to the store, which was built again before anything else read it', cls: 'bad' };
    case 'refused': return { text: `The guard refused it: ${run.error ?? ''}`, cls: 'bad' };
    case 'error': return { text: `Relate could not run it: ${run.error ?? ''}`, cls: 'bad' };
    case 'not-run':
      if (run.reason === 'write') return { text: 'Not run: it writes, and writes are refused', cls: 'bad' };
      if (run.reason === 'syntax') return { text: `Not run: Relate's planner cannot read it (${run.error ?? ''})`, cls: 'bad' };
      if (run.reason === 'no-vector') return { text: `Not run: ${run.error ?? 'no vector for its search text'}`, cls: 'bad' };
      return { text: '', cls: 'bad' };
    default: return { text: String(run.outcome), cls: '' };
  }
}

/**
 * @param {HTMLElement} root
 * @param {{store: any, actions: any, doc: any, questions: any, manifest: any, providers: any, recordingModel: string}} ctx
 */
export function mount(root, ctx) {
  const { store, actions, doc } = ctx;
  const list = /** @type {any[]} */ (ctx.questions?.questions ?? []);
  const tags = /** @type {Record<string, string>} */ (ctx.questions?.tags ?? {});
  const suggested = list.filter((q) => q.suggested);
  const normal = (/** @type {string} */ s) => s.trim().replace(/\s+/g, ' ').replace(/[?.!\s]+$/, '').toLowerCase();
  const byText = new Map(list.map((q) => [normal(String(q.question)), q]));
  /** The known question a typed text is, or null. @param {string} text */
  const knownFor = (text) => byText.get(normal(text)) ?? null;

  // ---- the question --------------------------------------------------------------------------------

  const input = /** @type {HTMLTextAreaElement} */ (h('textarea', { id: 'q', testid: 'question', rows: '2', placeholder: 'Ask about the companies, people, funding rounds, patents, filings and news in the data…', 'aria-label': 'Your question', autocomplete: 'off', spellcheck: 'true', 'aria-describedby': 'ask-hint' }));
  const askBtn = h('button', { type: 'submit', class: 'primary ask-btn', testid: 'ask' }, 'Ask');
  const hint = h('p', { class: 'ask-hint', id: 'ask-hint', testid: 'ask-hint', 'aria-live': 'polite' });
  const chips = h('div', { class: 'chips', testid: 'chips', role: 'list', 'aria-label': 'Suggested questions' });
  for (const q of suggested) {
    chips.append(h('button', { type: 'button', class: 'chip', role: 'listitem', testid: 'chip', dataset: { id: q.id }, on: { click: () => askKnown(q) } }, q.question,
      (q.tags ?? []).includes('control') ? h('span', { class: 'chip-tag' }, 'control') : null));
  }
  const browseBtn = h('button', { type: 'button', class: 'link', testid: 'browse', 'aria-expanded': 'false', 'aria-controls': 'browse-panel' }, `All ${list.length} questions, by what they test`);
  const browse = h('div', { class: 'browse', id: 'browse-panel', testid: 'browse-panel', hidden: true });
  browseBtn.addEventListener('click', () => {
    const open = browse.hidden;
    browse.hidden = !open;
    browseBtn.setAttribute('aria-expanded', String(open));
    if (open && !browse.childElementCount) drawBrowse();
  });

  function drawBrowse() {
    browse.append(h('p', { class: 'note' }, 'Each question has a reference query, and every answer is scored against its rows. A control is a question the schema alone is enough for; every other tag names a trap, a place where a schema-only query may go wrong.'));
    const grid = h('div', { class: 'browse-grid' });
    for (const [tag, words] of Object.entries(tags)) {
      const qs = list.filter((q) => (q.tags ?? []).includes(tag));
      if (!qs.length) continue;
      grid.append(h('section', { class: 'browse-group', dataset: { tag } },
        h('h3', null, tag.replace(/-/g, ' '), h('span', { class: 'count' }, String(qs.length))),
        h('p', { class: 'browse-tag' }, words),
        h('ul', null, qs.map((q) => h('li', null, h('button', { type: 'button', class: 'link q-link', testid: 'browse-question', dataset: { id: q.id }, on: { click: () => askKnown(q) } }, q.question))))));
    }
    browse.append(grid);
  }

  /** @param {any} q */
  function askKnown(q) {
    // an ask is running: the box and the results stay on the question asked (a second one would be dropped)
    if (store.get().busy) return;
    input.value = q.question;
    updateHint();
    actions.ask({ question: q.question, questionId: q.id });
    results.scrollIntoView({ block: 'start', behavior: store.get().still ? 'auto' : 'smooth' });
  }

  // ---- the provider --------------------------------------------------------------------------------

  const providerBox = h('fieldset', { class: 'providers', testid: 'provider' }, h('legend', null, 'Answers from'));
  const providerNote = h('div', { class: 'provider-note', testid: 'provider-note' });
  /** @type {Record<string, HTMLInputElement>} */ const radios = {};
  for (const p of ctx.providers.list) {
    const radio = /** @type {HTMLInputElement} */ (h('input', { type: 'radio', name: 'provider', value: p.id, testid: `provider-${p.id}`, id: `provider-${p.id}` }));
    radio.addEventListener('change', () => { if (radio.checked) actions.setProvider(p.id); });
    radios[p.id] = radio;
    providerBox.append(h('label', { class: 'provider', for: `provider-${p.id}`, dataset: { id: p.id } },
      radio,
      h('span', { class: 'p-text' }, h('span', { class: 'p-label' }, p.label), h('span', { class: 'p-detail' }, p.detail)),
      h('span', { class: 'p-state', testid: `provider-${p.id}-state` })));
  }

  function drawProviders() {
    const s = store.get();
    const st = s.providers ?? {};
    for (const p of ctx.providers.list) {
      const status = st[p.id] ?? p.status();
      const radio = radios[p.id];
      radio.checked = s.provider === p.id;
      radio.disabled = !status.available || !!s.busy;
      const label = /** @type {HTMLElement} */ (radio.closest('label'));
      label.classList.toggle('unavailable', !status.available);
      label.classList.toggle('checked', s.provider === p.id);
      const state = /** @type {HTMLElement} */ (label.querySelector('.p-state'));
      state.textContent = !status.available ? 'unavailable' : status.ready ? (p.id === 'recorded' ? 'default' : 'ready') : status.loading ? 'loading' : 'not loaded';
      const detail = /** @type {HTMLElement} */ (label.querySelector('.p-detail'));
      detail.textContent = !status.available && status.reason ? status.reason.replace(/^unavailable: /, '') : p.detail;
      label.title = !status.available && status.reason ? `${p.label}: ${status.reason}` : '';
      state.dataset.state = !status.available ? 'off' : status.ready ? 'ready' : 'idle';
    }
    // the chosen provider's note, and what it needs before an ask
    const p = ctx.providers.get(s.provider);
    providerNote.replaceChildren();
    if (!p) return;
    const status = st[p.id] ?? p.status();
    providerNote.append(h('p', { class: 'note' }, status.note));
    if (p.models && status.available) {
      const select = /** @type {HTMLSelectElement} */ (h('select', { testid: 'model-select', 'aria-label': 'Model', disabled: s.busy || status.loading ? true : null },
        p.models.map((/** @type {any} */ m) => h('option', { value: m.id, selected: m.id === p.model() ? true : null }, m.label))));
      select.addEventListener('change', () => p.setModel(select.value));
      const load = h('button', { type: 'button', testid: 'load-model', disabled: status.ready || status.loading || s.busy ? true : null, on: { click: () => actions.prepareProvider() } },
        status.ready ? 'Loaded' : status.loading ? 'Loading…' : 'Load the model');
      providerNote.append(h('div', { class: 'row' }, select, load));
      if (status.loading) {
        const bar = h('div', { class: 'bar', testid: 'model-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round((status.progress ?? 0) * 100)) }, h('i', { style: `width:${Math.round((status.progress ?? 0) * 100)}%` }));
        providerNote.append(bar, h('p', { class: 'note small' }, status.text ?? ''));
      }
      if (status.reason) providerNote.append(h('p', { class: 'note bad' }, status.reason));
    }
  }

  function updateHint() {
    const s = store.get();
    const p = ctx.providers.get(s.provider);
    const text = input.value.trim();
    const known = text ? knownFor(text) : null;
    const status = p ? (s.providers?.[p.id] ?? p.status()) : null;
    for (const b of root.querySelectorAll('.chip, .q-link')) /** @type {HTMLButtonElement} */ (b).disabled = !!s.busy;
    let msg = '';
    let blocked = !text || !!s.busy || !p || !status?.available;
    if (p?.knownOnly && text && !known) {
      msg = `Recorded answers cover the ${list.length} known questions only, and this is not one of them. Pick a suggested question, browse them all, or switch to a model to have queries written for your own.`;
      blocked = true;
    } else if (known && text) {
      msg = `A known question: both answers are scored against its reference query.`;
    } else if (text && p && !p.knownOnly) {
      msg = 'Your own question has no reference answer, so the two queries are compared with each other only.';
    }
    if (p && status && !status.available) msg = `${p.label} is ${status.reason}.`;
    hint.textContent = msg;
    hint.dataset.state = p?.knownOnly && text && !known ? 'blocked' : '';
    askBtn.toggleAttribute('disabled', blocked);
    askBtn.textContent = s.busy ? 'Asking…' : p && !p.knownOnly && status && !status.ready ? 'Load the model and ask' : 'Ask';
  }
  input.addEventListener('input', updateHint);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!askBtn.hasAttribute('disabled')) form.requestSubmit(); }
  });

  const form = h('form', { class: 'ask-box', testid: 'ask-form', autocomplete: 'off' },
    h('div', { class: 'ask-row' }, input, askBtn),
    hint,
    h('div', { class: 'suggest' }, h('span', { class: 'kicker' }, 'Try one'), chips),
    h('div', { class: 'browse-row' }, browseBtn),
    browse,
    providerBox,
    providerNote);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    const known = knownFor(text);
    actions.ask(known ? { question: known.question, questionId: known.id } : { question: text, questionId: null });
  });

  // ---- the intro and the data line -----------------------------------------------------------------

  const m = ctx.manifest ?? {};
  const fetched = String(m.source?.fetchedAt ?? '').slice(0, 10);
  const when = fetched ? new Date(`${fetched}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }) : 'an unknown date';
  const t = m.totals ?? {};
  const aboutBtn = h('button', { type: 'button', class: 'link', testid: 'about-data' }, 'About the data');
  aboutBtn.addEventListener('click', () => openDialog({ title: 'About the data', testid: 'about-dialog', body: aboutBody() }));
  const intro = h('div', { class: 'intro' },
    h('h1', null, 'Ask about real companies'),
    h('p', { class: 'lede' }, 'A model writes two Cypher queries for your question: one from the database schema alone, one grounded in an ontology that says what the data means. Relate, compiled to WebAssembly, runs both here in your tab, and the page shows what the ontology changed.'),
    h('p', { class: 'data-line', testid: 'data-line' },
      h('span', null, `${fmt(t.nodes?.Organization ?? 0)} organizations, ${fmt(t.nodes?.Person ?? 0)} people and ${fmt(t.nodeCount ?? 0)} nodes in all, from Neo4j's ${m.source?.name ?? 'companies2'} demo database as it was on ${when}. Real names, from an automatically built knowledge graph: it may be out of date or wrong. `),
      aboutBtn),
    h('ol', { class: 'how' },
      h('li', null, h('span', null, h('b', null, 'Pick a question. '), 'Each known question has a reference answer. Most test a trap, a place where the schema alone may mislead a model (a direction, a code list, a currency, a funding round); some are controls the schema is enough for.')),
      h('li', null, h('span', null, h('b', null, 'Two prompts, one model. '), 'One side sees only labels, relationship types and property types; the other also sees the ontology\'s descriptions, vocabularies, rules and examples.')),
      h('li', null, h('span', null, h('b', null, 'Checked and run here. '), 'Each query is linted against the ontology, planned by Relate, and run on a store of real company data in this tab, where writes are refused.')),
      h('li', null, h('span', null, h('b', null, 'See the difference. '), 'Both answers are scored, and every difference opens the ontology entry that explains it.'))));

  function aboutBody() {
    const rows = Object.entries(t.nodes ?? {}).sort((a, b) => /** @type {number} */ (b[1]) - /** @type {number} */ (a[1]));
    return [
      h('p', null, `A slice of ${m.source?.description ?? `Neo4j's ${m.source?.name ?? 'companies2'} demo database`}, read on ${when} from Neo4j ${m.source?.neo4jVersion ?? ''}, when it held ${fmt(m.source?.sourceNodes ?? 0)} nodes and ${fmt(m.source?.sourceRelationships ?? 0)} relationships.`),
      h('p', null, `The slice is anchored on ${m.anchorRule ?? 'the most prominent organizations'}: ${fmt(t.nodeCount ?? 0)} nodes and ${fmt(t.relationshipCount ?? 0)} relationships, loaded into Relate in this tab from ${fmt(t.files ?? 0)} files (${(Number(t.bytes ?? 0) / 1e6).toFixed(1)} MB).`),
      h('p', { class: 'warn' }, 'Real companies and people appear, as the source described them on that day. It is an automatically built knowledge graph, not checked against any other source: it may be out of date, incomplete or wrong.'),
      h('div', { class: 'table-wrap compact' }, h('table', { class: 'rows' },
        h('thead', null, h('tr', null, h('th', null, 'Label'), h('th', { class: 'num' }, 'Nodes'))),
        h('tbody', null, rows.map(([l, n]) => h('tr', null, h('td', null, `:${l}`), h('td', { class: 'num' }, fmt(/** @type {number} */ (n)))))))),
      h('p', null, 'How the slice was chosen, reshaped and checked: ', h('a', { href: ctx.sourceUrl, target: '_blank', rel: 'noopener' }, 'SOURCE.md'), '. Every table and its checksum: ', h('a', { href: ctx.manifestUrl, target: '_blank', rel: 'noopener' }, 'manifest.json'), '.'),
    ];
  }

  // ---- the results ---------------------------------------------------------------------------------

  const results = h('section', { class: 'results', testid: 'results', 'aria-label': 'The two answers' });
  const empty = h('div', { class: 'empty', testid: 'results-empty' },
    h('img', { class: 'archie on-dark', src: ctx.brand('archie-mascot-flair.svg'), alt: '', width: '112', height: '85' }),
    h('img', { class: 'archie on-light', src: ctx.brand('archie-mascot.svg'), alt: '', width: '112', height: '90' }),
    h('p', { class: 'empty-title' }, 'Pick a question to start'),
    h('p', null, 'Each answer appears here twice: the query a model wrote from the schema, and the one it wrote with the ontology. Both run on the same store.'));
  const echo = h('div', { class: 'echo', testid: 'asked' });
  const cols = h('div', { class: 'columns' });
  /** @type {Record<string, HTMLElement>} */ const sideEls = {};
  for (const v of /** @type {const} */ (['schema', 'grounded'])) {
    sideEls[v] = h('article', { class: `side side-${v}`, testid: `side-${v}`, 'aria-labelledby': `side-${v}-title`, 'aria-busy': 'false' });
    cols.append(sideEls[v]);
  }
  const diffs = h('section', { class: 'differences', testid: 'differences-section', 'aria-labelledby': 'diff-title' });
  const failure = h('div', { class: 'banner bad', testid: 'ask-error', hidden: true });
  results.append(empty, echo, failure, cols, diffs);

  /** @type {any} */ let drawn = { ask: null, schema: null, grounded: null, differences: undefined, retrieval: undefined, ready: null };

  function drawResults() {
    const s = store.get();
    const a = s.ask;
    empty.hidden = !!a;
    echo.hidden = !a;
    cols.hidden = !a;
    diffs.hidden = !a;
    if (!a) return;
    if (drawn.ask?.seq !== a.seq) {
      drawn = { ask: null, schema: null, grounded: null, differences: undefined, retrieval: undefined, ready: null };
      drawEcho(a);
    }
    const ready = !!s.engine?.ready;
    failure.hidden = a.phase !== 'failed';
    failure.textContent = a.phase === 'failed' ? `The ask stopped: ${a.error}` : '';
    for (const v of /** @type {const} */ (['grounded', 'schema'])) {
      if (drawn[v] !== a.sides[v] || drawn.ready !== ready || (v === 'grounded' && drawn.retrieval !== a.retrieval)) drawSide(v, a, ready);
      drawn[v] = a.sides[v];
    }
    drawn.retrieval = a.retrieval;
    drawn.ready = ready;
    if (drawn.differences !== a.differences || drawn.ask?.phase !== a.phase) drawDifferences(a);
    drawn.differences = a.differences;
    drawn.ask = a;
  }

  /** @param {any} a */
  function drawEcho(a) {
    const q = a.questionId ? list.find((x) => x.id === a.questionId) : null;
    echo.replaceChildren(
      h('p', { class: 'kicker' }, 'Question'),
      h('h2', { class: 'asked', testid: 'asked-question' }, a.question));
    if (q) {
      const tagRow = h('div', { class: 'tags' }, (q.tags ?? []).map((/** @type {string} */ tg) => h('span', { class: `tag t-${tg}`, title: tags[tg] ?? '' }, tg.replace(/-/g, ' '))));
      const needs = q.needs && q.needs !== 'nothing' ? h('p', { class: 'needs' }, h('b', null, 'The trap: '), q.needs) : h('p', { class: 'needs' }, h('b', null, 'A control: '), 'the schema alone is enough for this one.');
      const gold = h('details', { class: 'gold' }, h('summary', null, 'The reference query'), cypherBlock(String(q.gold)));
      echo.append(tagRow, needs, gold);
    } else {
      echo.append(h('p', { class: 'needs' }, 'Your own question: there is no reference answer, so only the two queries are compared.'));
    }
  }

  /**
   * @param {'schema' | 'grounded'} v @param {any} a @param {boolean} ready
   */
  function drawSide(v, a, ready) {
    const s = a.sides[v];
    const el = sideEls[v];
    const focused = v === 'grounded' && a.choice?.grounded === 'focused';
    el.dataset.stage = s.stage;
    el.setAttribute('aria-busy', String(s.stage !== 'done'));
    const head = h('header', { class: 'side-head' },
      h('span', { class: `side-mark m-${v}`, 'aria-hidden': 'true' }, v === 'schema' ? 'A' : 'B'),
      h('div', null, h('h3', { id: `side-${v}-title` }, SIDES[v].title), h('p', { class: 'side-blurb' }, focused ? SIDES.grounded.focused : SIDES[v].blurb)));
    // the prompt it got
    const prompt = h('div', { class: 'prompt-row', testid: `${v}-prompt` });
    if (s.prompt) {
      const name = s.prompt.name === 'schema-only' ? 'schema only' : s.prompt.name === 'focused' ? 'focused' : 'the whole ontology';
      prompt.append(h('span', null, `Prompt: ${name}, ${tokens(s.prompt.tokens)}`),
        h('button', { type: 'button', class: 'link', testid: `${v}-prompt-view`, on: { click: () => showPrompt(v, s.prompt) } }, 'view it'));
      if (focused && a.retrieval) {
        prompt.append(h('button', { type: 'button', class: 'link', testid: 'retrieved', on: { click: () => showRetrieval(a) } },
          `${plural(a.retrieval.elements.length, 'element')} retrieved${a.retrieval.mode === 'words' ? ' by name' : a.retrieval.mode === 'failed' ? ' (retrieval failed)' : ''}`));
      }
    } else {
      prompt.append(h('span', { class: 'dim' }, v === 'schema' ? 'Prompt: schema only' : focused ? 'Prompt: focused on the question' : 'Prompt: the whole ontology'));
    }
    // the stage, then the outcome
    const status = h('p', { class: 'status', testid: `${v}-status`, 'aria-live': 'polite' });
    const reply = s.reply;
    if (s.stage !== 'done' && !(reply && reply.outcome !== 'ok' && s.stage === 'scoring')) {
      status.dataset.state = 'working';
      status.append(h('span', { class: 'spinner', 'aria-hidden': 'true' }), stageText(s, { other: v === 'schema' ? 'the grounded query' : 'the schema-only query', storeReady: ready }));
    }
    if (reply && reply.outcome !== 'ok') {
      status.replaceChildren(`${REPLY_WORDS[reply.outcome] ?? reply.outcome}${reply.message && reply.outcome !== 'stale' ? `: ${reply.message}` : ''}`);
      status.dataset.state = 'bad';
      status.dataset.outcome = reply.outcome;
    } else if (s.run) {
      const w = runWords(s.run);
      status.replaceChildren(w.text);
      status.dataset.state = w.cls;
      status.dataset.outcome = s.run.outcome;
      if (s.run.store && s.run.store.complete === false) status.append(h('span', { class: 'note small' }, ' (while the news text was still loading)'));
    }
    // the query, its findings
    const query = h('div', { class: 'query', testid: `${v}-query` });
    if (reply?.cypher) {
      query.append(cypherBlock(reply.cypher, s.findings));
      if (s.vector) {
        query.append(h('p', { class: 'note small vector-note' }, s.vector.outcome === 'ok' ? 'Searches the news by meaning for ' : s.vector.outcome === 'missing' ? 'Wants to search the news for ' : 'Names a search text it does not use: ',
          h('q', null, s.vector.text ?? ''), s.vector.outcome === 'missing' ? ', which has no vector here' : ''));
      }
      if (s.findings?.length) {
        query.append(h('ol', { class: 'findings', testid: `${v}-findings` }, s.findings.map((/** @type {any} */ f, /** @type {number} */ i) => h('li', { dataset: { rule: f.rule } },
          h('span', { class: 'f-n' }, String(i + 1)),
          h('span', { class: 'f-rule' }, RULES[/** @type {keyof typeof RULES} */ (f.rule)] ?? f.rule),
          h('span', { class: 'f-msg' }, f.message),
          f.element ? entryButton(f.element) : null))));
      }
      if (reply.contract?.length) query.append(h('p', { class: 'note small' }, `The reply's shape: ${reply.contract.join('; ')}.`));
    } else if (!reply) {
      query.append(h('div', { class: 'skeleton', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')));
    }
    // the rows
    const rows = h('div', { class: 'result', testid: `${v}-rows` });
    if (s.run && (s.run.outcome === 'rows' || s.run.outcome === 'empty')) {
      rows.dataset.rows = String(s.run.rows.length);
      if (!s.run.rows.length) rows.append(h('p', { class: 'note' }, 'No rows.'));
      else {
        const draw = (/** @type {number} */ n) => {
          rows.replaceChildren(resultTable(s.run.columns, s.run.rows.slice(0, n), s.run.columnTypes ?? []));
          if (s.run.rows.length > n) rows.append(h('button', { type: 'button', class: 'link more-rows', on: { click: () => draw(s.run.rows.length) } }, `Show all ${fmt(s.run.rows.length)} rows`));
        };
        draw(ROWS_SHOWN);
      }
    }
    // the verdict
    const verdict = h('div', { class: 'verdict', testid: `${v}-verdict` });
    if (s.score?.verdict === 'not-scored') {
      verdict.dataset.verdict = 'not-scored';
      verdict.append(h('span', { class: 'note small' }, `Not judged: ${s.score.reason}.`));
    } else if (s.score) {
      const ok = s.score.verdict === 'correct';
      verdict.dataset.verdict = s.score.verdict;
      verdict.append(h('span', { class: 'v-mark', 'aria-hidden': 'true' }, ok ? '✓' : '✗'),
        h('div', null, h('b', null, ok ? 'Matches the reference answer' : 'Does not match the reference answer'), h('span', { class: 'v-reason' }, s.score.reason)));
    } else if (!a.known && s.stage === 'done') {
      verdict.dataset.verdict = 'none';
      verdict.append(h('span', { class: 'note small' }, 'No reference answer for a question of your own.'));
    } else verdict.hidden = true;
    el.replaceChildren(head, prompt, status, query, rows, verdict);
  }

  /** A button that opens an ontology entry. @param {string} ref @param {string} [text] */
  function entryButton(ref, text) {
    return h('button', { type: 'button', class: 'entry-link', testid: 'open-entry', dataset: { ref }, on: { click: () => actions.openEntry(ref) } }, text ?? refName(ref, doc));
  }

  /** @param {any} a */
  function drawDifferences(a) {
    diffs.replaceChildren(h('h2', { id: 'diff-title' }, 'What the ontology changed'));
    if (a.differences === null) {
      diffs.append(h('p', { class: 'note', testid: 'differences-pending' }, a.phase === 'failed' ? 'Nothing to compare.' : 'Once both queries have run.'));
      return;
    }
    const ol = h('ol', { class: 'diff-list', testid: 'differences' });
    if (isEngineFailure(a.sides.schema.run) || isEngineFailure(a.sides.grounded.run)) {
      diffs.append(h('p', { class: 'note', testid: 'differences-engine' }, 'Not compared: the engine stopped before a query could run. That says nothing about the ontology; ask again.'));
    } else if (!a.differences.length) {
      diffs.append(h('p', { class: 'note', testid: 'differences-none' }, 'Nothing: the two queries used the same parts of the model and returned the same rows.'));
    }
    for (const d of a.differences) {
      const refs = [...new Set([d.element, ...(d.elements ?? [])].filter(Boolean))].slice(0, 4);
      ol.append(h('li', { class: `diff k-${d.kind}`, testid: 'difference', dataset: { kind: d.kind, element: d.element ?? '' } },
        h('span', { class: 'd-kind' }, KIND_WORDS[d.kind] ?? d.kind),
        h('div', { class: 'd-body' }, h('p', null, cap(d.message)), refs.length ? h('p', { class: 'd-refs' }, 'In the ontology: ', ...refs.flatMap((r, i) => (i ? [' ', entryButton(r)] : [entryButton(r)]))) : null)));
    }
    if (a.differences.length) diffs.append(ol);
  }
  const cap = (/** @type {string} */ s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

  /** @param {string} v @param {any} p */
  function showPrompt(v, p) {
    openDialog({
      title: `The ${v === 'schema' ? 'schema-only' : p.name === 'focused' ? 'focused' : 'grounded'} prompt`,
      testid: 'prompt-dialog',
      wide: true,
      body: [
        h('p', { class: 'note' }, `${fmt(p.chars)} characters, ${tokens(p.tokens)} (estimated). ${p.name === 'schema-only' ? 'Made from the store\'s own description of itself.' : `Layers: ${p.layers.join(', ')}.`} The question follows it as the user message.`),
        h('pre', { class: 'prompt-text', testid: 'prompt-text' }, p.text),
      ],
    });
  }

  /** @param {any} a */
  function showRetrieval(a) {
    const r = a.retrieval;
    const HOP = /** @type {Record<string, (from: string) => string>} */ ({
      end: (f) => `an end of ${f}`, property: (f) => `a property of ${f}`, finder: (f) => `how ${f} is found`, owner: (f) => `the owner of ${f}`,
      'used-by': (f) => `names ${f}`, uses: (f) => `named by ${f}`, between: (f) => `links ${f} to another selected type`,
    });
    const why = (/** @type {any} */ w) => (w.by === 'vector' ? `by meaning, ${Number(w.score).toFixed(2)}` : w.by === 'alias' ? `named “${w.phrase}”`
      : (HOP[w.role] ?? ((/** @type {string} */ f) => `${String(w.role).replace(/-/g, ' ')} of ${f}`))(refName(w.from, doc)));
    const groups = /** @type {Record<string, any[]>} */ ({});
    for (const e of r.elements) (groups[e.kind] ??= []).push(e);
    const names = /** @type {Record<string, string>} */ ({ node: 'Node types', relationship: 'Relationship types', property: 'Properties', guidance: 'Rules', cookbook: 'Worked examples' });
    openDialog({
      title: 'What the focused prompt was given',
      testid: 'retrieval-dialog',
      wide: true,
      body: [
        h('p', { class: 'note' }, r.mode === 'failed' ? `Retrieval failed (${r.error}): the prompt has the structure alone.`
          : `The ontology is a second store in this tab, searched ${r.mode === 'hybrid' ? 'by name and by meaning' : r.mode === 'words' ? 'by name only (there is no vector for this question)' : 'by meaning'}; each hit brings what it needs (a relationship's ends, a property's owner, the rules that name it). The prompt keeps the whole structure and adds the meaning of these ${r.elements.length} elements only.`),
        ...Object.entries(groups).map(([k, els]) => h('section', { class: 'retrieved' }, h('h3', null, names[k] ?? k),
          h('ul', null, els.map((e) => h('li', null, entryButton(e.ref, e.label), h('span', { class: 'why' }, e.why.map(why).join(' · '))))))),
      ],
    });
  }

  // ---- the view ------------------------------------------------------------------------------------

  root.append(h('div', { class: 'ask-top' }, intro, form), results);
  store.on(['ask', 'engine'], drawResults);
  store.on(['provider', 'providers', 'busy'], () => { drawProviders(); updateHint(); });
  drawProviders();
  updateHint();
  drawResults();
  return {
    show() {},
    /** Put a question in the box (app.js, for ?ask=). @param {string} text */
    setQuestion(text) { input.value = text; updateHint(); },
  };
}
