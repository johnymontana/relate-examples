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
 * `progress`, and acts only through ctx.actions (app.js), except the OpenAI panel, which hands the
 * key field's text straight to the provider (web/page-providers.js checkKey) and clears the field,
 * so the key never passes through the state (D33). Test hooks are data-testid attributes; the
 * page's README lists them.
 */
import { loadShare, stageText } from './ask-events.js';
import { TAG_NAMES, TAG_WORDS } from './evidence.js';
import { OPENAI_MEASURED, OPENAI_TIMEOUT_MS } from './page-providers.js';
import { isEngineFailure, isNotJudged } from './session.js';
import { cypherBlock, fmt, h, openDialog, passageLayout, passageList, plural, resultTable, tokens } from './dom.js';
import { RULES, refName } from './lint.js';
import { MODEL } from './ontograph.js';
import { createResultGraph } from './view-graph.js';
import { openPromptView, sideBar, withoutWords } from './view-prompt.js';
import { FOCUSED_LAYERS, LAYERS } from './prompts.js';

/** The embedding model's name as a visitor reads it, and its download in MB. */
const EMBEDDER = MODEL.id.split('/')[1];
const EMBEDDER_MB = Math.round(Object.values(MODEL.files).reduce((n, f) => n + f.bytes, 0) / 1e6);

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
  'unknown-model': 'The provider does not offer this model',
  network: 'The provider could not be reached',
  'bad-request': 'The provider refused the request',
  server: 'The provider failed',
  timeout: 'No answer in time',
  cancelled: 'Cancelled',
  failed: 'Asking the model failed',
});

/** The same, where OpenAI's words are more exact. */
const OPENAI_WORDS = /** @type {Record<string, string>} */ ({
  'bad-key': 'OpenAI refused the key',
  'no-quota': 'No quota left on the key\'s account',
  'rate-limit': 'Rate limited by OpenAI',
  'unknown-model': 'This model is not available to the key',
  network: 'The request to OpenAI did not complete',
  'bad-request': 'The model refused the request\'s parameters',
  server: 'OpenAI failed',
});

/** What to do after each failure of a request to OpenAI. None of them is judged a wrong answer (D33). */
const OPENAI_ADVICE = /** @type {Record<string, string>} */ ({
  'bad-key': 'OpenAI no longer accepts the key. Forget it, then check it or a new one.',
  'no-quota': 'The account behind the key has no quota left (insufficient_quota). Add credit or raise the project\'s spend limit on OpenAI\'s platform, then ask again: waiting will not help.',
  'rate-limit': 'OpenAI limits how many requests a key may send in a minute. Wait a little, then ask again.',
  'unknown-model': 'Pick another model from the list.',
  'bad-request': 'This model does not take the request this page sends (strict JSON output, a reasoning effort, a token limit). Pick another model; gpt-6.2-sol, gpt-6.2-astra, gpt-6.1-terra and gpt-6-luna were measured here.',
  refusal: 'The model declined to write a query. Nothing was run, and it is not counted as a wrong answer.',
  truncated: 'The reply reached the token limit before it ended. Ask again, or pick another model.',
  filtered: 'OpenAI withheld the reply. Ask again, or reword the question.',
  network: 'Check the connection, and whether an extension or a network policy blocks api.openai.com. If it keeps failing, the key may have been revoked: forget it and check it again.',
  server: 'Ask again in a moment.',
  timeout: `OpenAI did not answer within ${Math.round(OPENAI_TIMEOUT_MS / 1000)} seconds, so the page stopped waiting. Ask again; OpenAI may still bill a request it received.`,
  cancelled: 'Nothing more was sent, and a reply that arrived as you stopped is not run. OpenAI may still bill a request it had already received.',
  failed: 'Ask again; if it keeps failing, forget the key and check it again.',
});

/** What a key check that did not succeed means, and what to do. */
const KEY_WORDS = /** @type {Record<string, string>} */ ({
  'bad-key': 'OpenAI refused this key. Check that you pasted all of it and that it has not been revoked, then check it again.',
  'no-quota': 'OpenAI says the key\'s account has no quota left: add credit or raise the project\'s spend limit, then check it again.',
  'rate-limit': 'OpenAI asked this page to slow down. Wait a little, then check the key again.',
  network: 'OpenAI could not be reached. Check the connection, and whether something in the browser blocks api.openai.com.',
  timeout: 'OpenAI did not answer in time. Check the key again.',
  cancelled: 'The check was stopped.',
  server: 'OpenAI failed to answer. Check the key again in a moment.',
  empty: 'Paste a key first.',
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
    case 'refused': return { text: `Not run: it would change the store (${run.error ?? ''})`, cls: 'bad' };
    case 'error': return { text: `Relate could not run it: ${run.error ?? ''}`, cls: 'bad' };
    case 'not-run':
      if (run.reason === 'write') return { text: 'Not run: it writes, and writes are refused', cls: 'bad' };
      if (run.reason === 'syntax') return { text: `Not run: Relate's planner cannot read it (${run.error ?? ''})`, cls: 'bad' };
      if (run.reason === 'no-vector') return { text: `Not run: ${run.error ?? 'no vector for its search text'}`, cls: 'bad' };
      if (run.reason === 'ask-failed') return { text: `Not run: the ask stopped before this side was written (${run.error ?? ''})`, cls: 'bad' };
      return { text: '', cls: 'bad' };
    default: return { text: String(run.outcome), cls: '' };
  }
}

/**
 * @param {HTMLElement} root
 * @param {{store: any, actions: any, doc: any, questions: any, manifest: any, providers: any, recordingModel: string, promptSizes?: any,
 *   sourceUrl: string, manifestUrl: string, brand: (file: string) => string}} ctx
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

  const input = /** @type {HTMLTextAreaElement} */ (h('textarea', { id: 'q', testid: 'question', rows: '2', placeholder: 'Ask about companies, people, funding, patents, filings or news…', 'aria-label': 'Your question', autocomplete: 'off', spellcheck: 'true', 'aria-describedby': 'ask-hint' }));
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
        h('h3', null, /** @type {any} */ (TAG_NAMES)[tag] ?? tag.replace(/-/g, ' '), h('span', { class: 'count' }, String(qs.length))),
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
  const noteBox = h('div', { class: 'provider-note-body' });
  const openaiPanel = drawOpenaiPanel();
  const providerNote = h('div', { class: 'provider-note', testid: 'provider-note' }, noteBox, openaiPanel.el);
  /** @type {Record<string, HTMLInputElement>} */ const radios = {};
  for (const p of ctx.providers.list) {
    const radio = /** @type {HTMLInputElement} */ (h('input', { type: 'radio', name: 'provider', value: p.id, testid: `provider-${p.id}`, id: `provider-${p.id}` }));
    radio.addEventListener('change', () => { if (radio.checked) actions.setProvider(p.id); });
    radios[p.id] = radio;
    // the name and its state on one line when they fit (the state wraps under the name when not), what it is under both
    providerBox.append(h('label', { class: 'provider', for: `provider-${p.id}`, dataset: { id: p.id } },
      radio,
      h('span', { class: 'p-top' }, h('span', { class: 'p-label' }, p.label), h('span', { class: 'p-state', testid: `provider-${p.id}-state` })),
      h('span', { class: 'p-detail' }, p.detail)));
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
      state.textContent = !status.available ? 'unavailable' : status.badge ?? (status.ready ? (p.id === 'recorded' ? 'default' : 'ready') : status.loading ? 'loading' : 'not loaded');
      const detail = /** @type {HTMLElement} */ (label.querySelector('.p-detail'));
      detail.textContent = !status.available && status.reason ? status.reason.replace(/^unavailable: /, '') : p.detail;
      label.title = !status.available && status.reason ? `${p.label}: ${status.reason}` : '';
      state.dataset.state = !status.available ? 'off' : status.ready ? 'ready' : 'idle';
    }
    // the chosen provider's note, and what it needs before an ask
    const p = ctx.providers.get(s.provider);
    noteBox.replaceChildren();
    openaiPanel.el.hidden = s.provider !== 'openai';
    if (!p) return;
    const status = st[p.id] ?? p.status();
    if (p.id === 'openai') openaiPanel.draw(status, !!s.busy);
    const providerNote = noteBox;
    if (status.note) providerNote.append(h('p', { class: 'note' }, status.note));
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

  /**
   * The OpenAI panel (D33): what is sent and billed, the key field and its check, then, once a key is
   * held, Forget key, the model and the grounded side's prompt. Drawn once and updated in place, so a
   * redraw never takes the field's text or focus away. The field is emptied as soon as its text is
   * handed to the provider, whatever the check finds.
   */
  function drawOpenaiPanel() {
    const oa = ctx.providers.get('openai');
    const limitsBtn = h('button', { type: 'button', class: 'link', testid: 'openai-limits', on: { click: showLimits } }, 'what this page cannot protect');
    const info = h('div', { class: 'oa-info', testid: 'openai-info' },
      h('p', null, 'Your question and the two prompts go from this tab straight to OpenAI, with your key in the request\'s header. Nothing from the store is sent: the queries run here, in this tab.'),
      h('p', null, 'Each question is two requests, billed to the key\'s account. Use a project key with a spend limit, and revoke it when you are done. Read ', limitsBtn, ' before you paste one.'));
    const input = /** @type {HTMLInputElement} */ (h('input', { type: 'password', id: 'openai-key', testid: 'openai-key', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off', autocorrect: 'off',
      placeholder: 'sk-…', 'aria-describedby': 'openai-key-state', 'data-1p-ignore': 'true', 'data-lpignore': 'true', 'data-form-type': 'other' }));
    const check = h('button', { type: 'button', class: 'primary', testid: 'openai-check' }, 'Check the key');
    const submit = () => { const text = input.value; input.value = ''; if (oa) void oa.checkKey(text); };
    check.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
    const keyRow = h('div', { class: 'oa-field' }, h('label', { class: 'field-label', for: 'openai-key' }, 'API key'), h('div', { class: 'oa-key' }, input, check));
    const keyState = h('p', { class: 'note small oa-key-state', id: 'openai-key-state', testid: 'openai-key-state', 'aria-live': 'polite' });
    const forget = h('button', { type: 'button', testid: 'openai-forget', on: { click: () => oa?.forgetKey() } }, 'Forget key');
    const held = h('div', { class: 'oa-held', testid: 'openai-held' }, h('span', { class: 'oa-dot', 'aria-hidden': 'true' }),
      h('p', null, h('b', null, 'A key is held in this tab\'s memory. '), 'It is not stored anywhere: reloading or closing the tab forgets it.'), forget);
    const select = /** @type {HTMLSelectElement} */ (h('select', { id: 'openai-model', testid: 'openai-model' }));
    select.addEventListener('change', () => oa?.setModel(select.value));
    const modelNote = h('p', { class: 'note small', testid: 'openai-model-note' });
    const modelRow = h('div', { class: 'oa-field' }, h('label', { class: 'field-label', for: 'openai-model' }, 'Model'), select, modelNote);
    /** @type {Record<string, HTMLInputElement>} */ const modes = {};
    const promptRow = h('fieldset', { class: 'oa-prompt', testid: 'openai-prompt' }, h('legend', { class: 'field-label' }, 'The grounded side gets'),
      ...[['full', 'the whole ontology'], ['focused', 'the focused prompt']].map(([id, words]) => {
        const r = /** @type {HTMLInputElement} */ (h('input', { type: 'radio', name: 'openai-prompt', value: id, id: `openai-prompt-${id}`, testid: `openai-prompt-${id}` }));
        r.addEventListener('change', () => { if (r.checked) oa?.setPrompt(id); });
        modes[id] = r;
        return h('label', { class: 'oa-mode', for: `openai-prompt-${id}` }, r, words);
      }));
    const tokensLine = h('p', { class: 'note small', testid: 'openai-tokens' });
    const el = h('div', { class: 'openai', testid: 'openai-panel', hidden: true }, info, keyRow, keyState, held, modelRow, promptRow, tokensLine);
    let shownModels = '';
    const sizes = ctx.promptSizes ?? {};
    const rec = sizes.recorded ?? {};
    return {
      el,
      /** @param {any} st the provider's status @param {boolean} busy */
      draw(st, busy) {
        const isHeld = st.key === 'held';
        keyRow.hidden = isHeld;
        held.hidden = !isHeld;
        modelRow.hidden = !isHeld;
        input.disabled = st.key === 'checking';
        check.toggleAttribute('disabled', st.key === 'checking');
        check.textContent = st.key === 'checking' ? 'Checking…' : 'Check the key';
        keyState.dataset.state = st.key;
        keyState.classList.toggle('bad', st.key === 'refused');
        keyState.hidden = isHeld;
        keyState.textContent = st.key === 'checking' ? 'Asking OpenAI which models the key may use…'
          : st.key === 'refused' ? `${KEY_WORDS[st.problem?.outcome] ?? st.problem?.message ?? 'The key could not be checked.'}${st.problem?.message && KEY_WORDS[st.problem?.outcome] && !['bad-key', 'empty'].includes(st.problem.outcome) ? ` (${st.problem.message})` : ''}`
            : 'The key is checked with OpenAI before anything else is sent. The field is emptied as soon as the page has read it.';
        const ids = /** @type {string[]} */ (st.models ?? []);
        if (ids.join('\n') !== shownModels) {
          shownModels = ids.join('\n');
          select.replaceChildren(...ids.map((id) => h('option', { value: id }, `${id}${id === rec.model ? ' · recorded' : OPENAI_MEASURED.includes(id) ? ' · measured' : ''}`)));
        }
        if (st.model) select.value = st.model;
        select.disabled = busy;
        modelNote.textContent = !st.model ? ''
          : st.model === rec.model ? `${st.model}'s replies are also the recorded answers, and it was measured on the 43 questions (README).`
            : OPENAI_MEASURED.includes(st.model) ? `${st.model} was measured on the 43 questions (README).` : `${st.model} was not measured on these questions.`;
        for (const [id, r] of Object.entries(modes)) { r.checked = st.prompt === id; r.disabled = busy; }
        const est = (/** @type {number} */ n) => tokens(n);
        const recWords = rec.schema && rec.grounded ? ` In the recording, OpenAI billed ${rec.model} about ${fmt(Math.round(rec.schema / 100) * 100)} and ${fmt(Math.round(rec.grounded / 100) * 100)} prompt tokens a question.` : '';
        const off = store.get().layersOff.filter((/** @type {string} */ l) => (st.prompt === 'focused' ? FOCUSED_LAYERS : LAYERS).includes(l));
        const less = off.length ? ` With ${withoutWords(off)} switched off, the grounded prompt is smaller: Inside the two prompts gives its size.` : '';
        tokensLine.textContent = (st.prompt === 'focused'
          ? `One question sends ${est(sizes.schema ?? 0)} to the schema side and, to the grounded side, the structure plus the meaning of what retrieval selects: about 5,000 to 6,000 tokens, shown on the side once it is made. These are the page's estimates, which run high.`
          : `One question sends ${est(sizes.schema ?? 0)} to the schema side and ${est(sizes.grounded ?? 0)} to the grounded side, by the page's estimate, which runs high.${recWords}`) + less;
      },
    };
  }

  function showLimits() {
    openDialog({
      title: 'What this page cannot protect',
      testid: 'openai-limits-dialog',
      body: [
        h('p', null, 'OpenAI\'s own advice is never to put an API key in code that runs in a browser: its keys are meant for servers. This page has no server of its own (it is a static GitHub Pages site), so your key goes from your browser straight to OpenAI.'),
        h('p', null, 'What the page does: it holds the key in one variable in this tab\'s memory, never in storage, the address, a log or the page itself. It checks the key with OpenAI before anything else, sends it only to api.openai.com (the one outside address its security policy adds for this), and removes anything shaped like a key from the messages it shows. Forget key, or a reload, drops it.'),
        h('p', null, 'What it cannot protect the key from:'),
        h('ul', null,
          h('li', null, `anything else running on this page's origin (${location.host}): on GitHub Pages, every other site of the account shares it;`),
          h('li', null, 'your browser\'s extensions;'),
          h('li', null, 'a compromised script shipped with the page;'),
          h('li', null, 'your own browser\'s developer tools;'),
          h('li', null, 'your browser\'s password manager: the field is a password field, so the browser may offer to save what you typed. Decline, or the key goes into the manager, and may sync with your account.')),
        h('p', { class: 'warn' }, 'So use a project key with a spend limit, and revoke it when you are done. If that is not acceptable, the recorded answers need no key.'),
        h('p', null, 'More in the README: ', h('a', { href: 'https://github.com/johnymontana/relate-examples/tree/main/examples/02-wasm-text2cypher#openai-with-your-own-key', target: '_blank', rel: 'noopener' }, 'OpenAI with your own key'), '.'),
      ],
    });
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
      msg = `The recorded answers cover the ${list.length} known questions only, and this is not one of them. Pick a suggested question, browse them all, or choose In your browser or OpenAI to have a model write queries for your own.`;
      blocked = true;
    } else if (known && text) {
      msg = `A known question: both answers are scored against its reference query.`;
    } else if (text && p && !p.knownOnly) {
      msg = 'Your own question has no reference answer, so the two queries are compared with each other only.';
    }
    if (p && status?.available && status.needs === 'key') {
      msg = 'Paste an OpenAI API key below and check it to ask with OpenAI, or pick another provider.';
      blocked = true;
    }
    // in the first seconds: the store is still loading, and a question asked now waits for it
    if (!msg && !s.engine?.ready && s.engine?.phase !== 'failed') msg = `Relate is loading the companies into this tab${loadShare(s.progress) === null ? '' : ` (${Math.round(/** @type {number} */ (loadShare(s.progress)) * 100)}%)`}. You can ask now: the queries run as soon as the data is in.`;
    if (p && status && !status.available) msg = /^checking/.test(status.reason ?? '') ? `${p.label}: ${status.reason}` : `${p.label} cannot be used here: ${String(status.reason ?? '').replace(/^unavailable: /, '')}.`;
    hint.textContent = msg;
    hint.dataset.state = (p?.knownOnly && text && !known) || (status?.available && status.needs) ? 'blocked' : '';
    askBtn.toggleAttribute('disabled', blocked);
    askBtn.textContent = s.busy ? 'Asking…' : p && !p.knownOnly && status && !status.ready && !status.needs ? 'Load the model and ask' : 'Ask';
  }
  input.addEventListener('input', updateHint);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (!askBtn.hasAttribute('disabled')) /** @type {HTMLFormElement} */ (form).requestSubmit(); }
  });

  // what the two prompts are made of, and the layers a live model's next ask leaves out (D41)
  const layersState = h('span', { class: 'note small layers-state', testid: 'layers-state', 'aria-live': 'polite' });
  const promptLine = h('div', { class: 'prompt-line' },
    h('button', { type: 'button', class: 'inside', testid: 'prompt-anatomy', on: { click: () => openPromptView(ctx) } },
      h('span', { class: 'inside-bar', 'aria-hidden': 'true' }, h('i', { class: 'lay lay-instructions' }), h('i', { class: 'lay lay-structure' }), h('i', { class: 'lay lay-descriptions' }), h('i', { class: 'lay lay-vocabularies' }), h('i', { class: 'lay lay-guidance' }), h('i', { class: 'lay lay-cookbook' })),
      'Inside the two prompts'),
    layersState);
  function drawLayersState() {
    const s = store.get();
    const p = ctx.providers.get(s.provider);
    const live = !!p && p.id !== 'recorded';
    const off = live ? s.layersOff.filter((/** @type {string} */ l) => (p.choice?.grounded === 'focused' ? FOCUSED_LAYERS : LAYERS).includes(l)) : [];
    layersState.textContent = !live ? 'What grounding is made of, layer by layer.'
      : off.length ? `The grounded side's next prompt leaves out: ${withoutWords(off)}.` : 'Switch layers of the grounded prompt off, and ask again.';
    layersState.dataset.off = off.join(',');
    layersState.classList.toggle('changed', off.length > 0);
  }

  const form = h('form', { class: 'ask-box', testid: 'ask-form', autocomplete: 'off' },
    h('div', { class: 'ask-row' }, input, askBtn),
    hint,
    h('div', { class: 'suggest' }, h('span', { class: 'kicker' }, 'Try one'), chips),
    h('div', { class: 'browse-row' }, browseBtn),
    browse,
    providerBox,
    providerNote,
    promptLine);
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

  /** @type {any} */ let drawn = { ask: null, schema: null, grounded: null, differences: undefined, retrieval: undefined, ready: null, embedder: undefined };

  /** Each side's result as a graph (D42), and how the visitor last chose to see a side's rows. */
  /** @type {Record<string, ReturnType<typeof createResultGraph>>} */ const graphs = {};
  for (const v of /** @type {const} */ (['schema', 'grounded'])) {
    const otherSide = v === 'schema' ? 'grounded' : 'schema';
    graphs[v] = createResultGraph({ ctx, side: v, other: () => (store.get().ask ? graphs[otherSide].idsFor(store.get().ask.seq) : null), onDrawn: () => graphs[otherSide].refresh() });
  }
  /** @type {Record<string, string | null>} */ const viewChoice = { schema: null, grounded: null };
  /** Make the other side's picture too, so what both answers name is marked. @param {'schema' | 'grounded'} v @param {any} a */
  function pictureOther(v, a) {
    const o = v === 'schema' ? 'grounded' : 'schema';
    const os = a.sides[o];
    if (!os.run || !['rows', 'empty'].includes(os.run.outcome) || !os.reply?.cypher) return;
    graphs[o].picture(a.seq, os.run, os.reply.cypher).then(() => graphs[v].refresh(), () => {});
  }

  function drawResults() {
    const s = store.get();
    const a = s.ask;
    empty.hidden = !!a;
    echo.hidden = !a;
    cols.hidden = !a;
    diffs.hidden = !a;
    if (!a) return;
    if (drawn.ask?.seq !== a.seq) {
      drawn = { ask: null, schema: null, grounded: null, differences: undefined, retrieval: undefined, ready: null, loaded: null, embedder: undefined };
      drawEcho(a);
      // the control that asked is hidden or disabled while the ask runs (a suggestion, the Ask button): keep the
      // keyboard in place, on the question asked, rather than letting focus fall to the page
      const at = document.activeElement;
      if (!at || at === document.body || !at.isConnected || at.closest('[hidden]') || at === askBtn || at.closest('[data-testid="chip"]')) /** @type {HTMLElement | null} */ (echo.querySelector('[data-testid="asked-question"]'))?.focus();
    }
    const ready = !!s.engine?.ready;
    // while the store loads, a side waiting on it says how far it is, in steps of 5%
    const loaded = ready ? null : Math.round((loadShare(s.progress) ?? 0) * 20);
    const embedder = s.embedder ?? null;
    failure.hidden = a.phase !== 'failed';
    failure.textContent = a.phase === 'failed' ? `The ask stopped: ${a.error}` : '';
    for (const v of /** @type {const} */ (['grounded', 'schema'])) {
      if (drawn[v] !== a.sides[v] || drawn.ready !== ready || (drawn.loaded !== loaded && ['checking', 'running'].includes(a.sides[v].stage)) || (v === 'grounded' && drawn.retrieval !== a.retrieval) || (drawn.embedder !== embedder && (waitsForEmbedder(v, a, embedder) || waitsForEmbedder(v, a, drawn.embedder)))) drawSide(v, a, ready);
      drawn[v] = a.sides[v];
    }
    drawn.retrieval = a.retrieval;
    drawn.ready = ready;
    drawn.loaded = loaded;
    drawn.embedder = embedder;
    if (drawn.differences !== a.differences || drawn.ask?.phase !== a.phase) drawDifferences(a);
    drawn.differences = a.differences;
    drawn.ask = a;
  }

  /** @param {any} a */
  function drawEcho(a) {
    const q = a.questionId ? list.find((x) => x.id === a.questionId) : null;
    echo.replaceChildren(
      h('p', { class: 'kicker' }, 'Question'),
      h('h2', { class: 'asked', testid: 'asked-question', tabindex: '-1' }, a.question));
    if (q) {
      const tagRow = h('div', { class: 'tags' }, (q.tags ?? []).map((/** @type {string} */ tg) => h('span', { class: `tag t-${tg}`, title: /** @type {any} */ (TAG_WORDS)[tg] ? `Tests: ${/** @type {any} */ (TAG_WORDS)[tg]}` : tags[tg] ?? '' }, /** @type {any} */ (TAG_NAMES)[tg] ?? tg.replace(/-/g, ' '))));
      const needs = q.needs && q.needs !== 'nothing' ? h('p', { class: 'needs' }, h('b', null, 'The trap: '), q.needs) : h('p', { class: 'needs' }, h('b', null, 'A control: '), 'the schema alone is enough for this one.');
      const gold = h('details', { class: 'gold' }, h('summary', null, 'The reference query'), cypherBlock(String(q.gold)));
      // one ask is an anecdote: the evaluation asked this question of every model under every prompt (D48)
      const evidence = h('p', { class: 'see-evidence-line' }, h('button', { type: 'button', class: 'link', testid: 'see-evidence', on: { click: () => actions.showEvidence(q.id) } }, 'See how this question went for every model'),
        h('span', { class: 'note small' }, ' in the evaluation'));
      echo.append(tagRow, needs, gold, evidence);
    } else {
      echo.append(h('p', { class: 'needs' }, 'Your own question: there is no reference answer, so only the two queries are compared.'));
    }
  }

  /**
   * Whether side `v` is the one waiting for the model in the tab: the grounded side's retrieval (the
   * question) or this side's search text.
   * @param {'schema' | 'grounded'} v @param {any} a @param {any} e the store's `embedder`
   */
  function waitsForEmbedder(v, a, e) {
    if (!e?.text) return false;
    const s = a.sides[v];
    if (v === 'grounded' && a.choice?.grounded === 'focused' && !a.retrieval && e.text === a.question) return true;
    return !!s.reply?.searchText && s.reply.searchText === e.text && !s.run;
  }

  /** The line a side shows while the model in the tab embeds its text. @param {'schema' | 'grounded'} v @param {any} a */
  function embedWait(v, a) {
    const e = store.get().embedder;
    if (!waitsForEmbedder(v, a, e)) return null;
    const what = v === 'grounded' && !a.retrieval ? 'your question' : 'its search text';
    const fetching = e.state === 'loading' && e.total > 0 && e.loaded < e.total;
    const frac = e.total ? e.loaded / e.total : 0;
    const words = fetching ? `Embedding ${what} in this tab: fetching ${EMBEDDER} once, ${fmt(Math.round(e.loaded / 1e6))} of ${EMBEDDER_MB} MB`
      : e.state === 'loading' ? `Embedding ${what} in this tab: starting ${EMBEDDER}` : `Embedding ${what} in this tab with ${EMBEDDER}`;
    return h('div', { class: 'embed-wait', testid: `${v}-embedding`, dataset: { state: e.state } },
      h('p', { class: 'note small' }, words),
      fetching ? h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'The embedding model\'s download', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(Math.round(frac * 100)) }, h('i', { style: `width:${Math.round(frac * 100)}%` })) : null);
  }

  /** What retrieval searched with, in the grounded side's panel (focused prompt only). @param {any} r */
  function retrievalNote(r) {
    if (!r || r.mode === 'failed') return null;
    const text = r.mode === 'words'
      ? `Retrieved by the question's words only: there is no vector for it${r.vectorReason ? `, because ${r.vectorReason}` : ''}. A question worded away from the ontology's names may miss parts of it.`
      : r.vectorSource === 'tab' ? `Retrieved by the question's words and by its meaning: its vector was made in this tab by ${EMBEDDER}.`
        : 'Retrieved by the question\'s words and by its meaning, with the vector that came with the page.';
    return h('p', { class: `note small retrieval-note${r.mode === 'words' ? ' warn' : ''}`, testid: 'retrieval-note', dataset: { mode: r.mode, source: r.vectorSource ?? 'none' } }, text);
  }

  /** Where a side's search vector came from, and what it searched for. @param {'schema' | 'grounded'} v @param {any} vec */
  function vectorNote(v, vec) {
    const q = h('q', null, vec.text ?? '');
    const from = vec.source === 'tab' ? ` Its vector was made in this tab by ${EMBEDDER}.` : vec.source === 'committed' ? ' Its vector came with the page, made ahead of time by the same model.' : '';
    const body = vec.outcome === 'ok' ? ['Searches the news by meaning for ', q, `.${from}`]
      : vec.outcome === 'missing' ? ['Wants to search the news by meaning for ', q, `, but there is no vector for it${vec.reason ? `: ${vec.reason}` : ''}, so it was not run.`]
        : ['Names a search text it does not use: ', q, '.'];
    return h('p', { class: `note small vector-note${vec.outcome === 'missing' ? ' warn' : ''}`, testid: `${v}-vector`, dataset: { outcome: vec.outcome, source: vec.source ?? 'none' } }, ...body);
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
      const all = a.choice?.grounded === 'focused' ? FOCUSED_LAYERS : LAYERS;
      const off = v === 'grounded' && a.choice?.layers ? all.filter((l) => !a.choice.layers.includes(l)) : [];
      // the page's estimate runs high (D57); a recorded answer carries the count OpenAI reported for its prompt, shown beside it
      const counted = a.provider?.kind === 'recorded' && s.reply?.outcome === 'ok' && s.reply.usage?.prompt ? Number(s.reply.usage.prompt) : null;
      prompt.append(...[h('span', null, `Prompt: ${name}, ${tokens(s.prompt.tokens)}`, h('span', { class: 'note small', testid: `${v}-prompt-counted`, dataset: { counted: counted === null ? '' : String(counted) } },
        counted === null ? ' (the page\'s estimate, which runs high; the Evidence view has the count OpenAI reported)' : ` by the page's estimate, which runs high; OpenAI counted ${fmt(counted)} when this answer was recorded`)), sideBar(s.prompt.parts),
        off.length ? h('span', { class: 'without', testid: `${v}-without`, dataset: { off: off.join(',') } }, `without: ${withoutWords(off)}`) : null,
        h('button', { type: 'button', class: 'link', testid: `${v}-prompt-view`, on: { click: () => openPromptView(ctx, { side: v }) } }, 'Inside the prompt')].filter((x) => x !== null));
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
    const hosted = a.provider?.kind === 'openai';
    if (s.stage !== 'done' && !(reply && reply.outcome !== 'ok' && s.stage === 'scoring')) {
      status.dataset.state = 'working';
      // the grounded side goes first (D3): queued, it is finding the ontology's parts, or about to be asked
      const words = v === 'grounded' && s.stage === 'queued' ? (focused && !a.retrieval ? 'Finding the parts of the ontology this question needs' : 'Starting')
        : hosted && s.stage === 'writing' ? `Waiting for ${a.provider.id} at OpenAI` : stageText(s, { other: 'the grounded query', storeReady: ready, loaded: loadShare(store.get().progress) });
      status.append(h('span', { class: 'spinner', 'aria-hidden': 'true' }), words);
      if (hosted && s.stage === 'writing') {
        // a request in flight: how long it has taken, and a way to stop it
        const key = `${a.seq}:${v}`;
        if (!writingSince.has(key)) writingSince.set(key, performance.now());
        const since = /** @type {number} */ (writingSince.get(key));
        status.append(h('span', { class: 'elapsed', testid: `${v}-elapsed`, dataset: { since: String(since) } }, elapsedWords(since)),
          h('button', { type: 'button', class: 'link cancel', testid: 'cancel', on: { click: () => actions.cancelAsk() } }, 'Cancel'));
        tick();
      }
    }
    /** @type {HTMLElement | null} */ let advice = null;
    if (reply && reply.outcome !== 'ok') {
      const words = (hosted ? OPENAI_WORDS[reply.outcome] : null) ?? REPLY_WORDS[reply.outcome] ?? reply.outcome;
      // a hosted reply cut off says so in the advice, and its token counts are in the usage line: the message would repeat it
      status.replaceChildren(`${words}${reply.message && reply.outcome !== 'stale' && !(hosted && reply.outcome === 'truncated') ? `: ${hosted ? reply.message.replace(/^the request did not complete: /, '') : reply.message}` : ''}`);
      status.dataset.state = 'bad';
      status.dataset.outcome = reply.outcome;
      if (hosted && OPENAI_ADVICE[reply.outcome]) advice = h('p', { class: 'note small advice', testid: `${v}-advice` }, OPENAI_ADVICE[reply.outcome]);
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
      if (s.vector) query.append(vectorNote(v, s.vector));
      if (s.findings?.length) {
        query.append(h('ol', { class: 'findings', testid: `${v}-findings` }, s.findings.map((/** @type {any} */ f, /** @type {number} */ i) => h('li', { dataset: { rule: f.rule } },
          h('span', { class: 'f-n' }, String(i + 1)),
          h('span', { class: 'f-rule' }, RULES[/** @type {keyof typeof RULES} */ (f.rule)] ?? f.rule),
          h('span', { class: 'f-msg' }, f.message),
          f.element ? entryButton(f.element) : null))));
      }
      if (reply.contract?.length) query.append(h('p', { class: 'note small' }, `Not as the instructions ask: ${reply.contract.join('; ')}.`));
    } else if (!reply) {
      query.append(h('div', { class: 'skeleton', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')));
    } else if (reply.text) {
      // a reply that could not be used (cut off, not JSON, no query): what the model wrote, to read
      query.append(h('details', { class: 'gold', testid: `${v}-reply-text` }, h('summary', null, 'What the model wrote'), h('pre', { class: 'prompt-text' }, reply.text)));
    }
    // the rows
    const rows = h('div', { class: 'result', testid: `${v}-rows` });
    if (s.run && (s.run.outcome === 'rows' || s.run.outcome === 'empty')) {
      rows.dataset.rows = String(s.run.rows.length);
      if (!s.run.rows.length) rows.append(h('p', { class: 'note' }, 'No rows.'));
      else {
        // rows that carry a long text (a news passage) read as passages (D31); a table and a graph (D42) are a click away
        const types = s.run.columnTypes ?? [];
        const layout = passageLayout(s.run.columns, s.run.rows, types);
        const modes = [...(layout ? ['passages'] : []), 'table', 'graph'];
        const WORDS = /** @type {Record<string, string>} */ ({ passages: 'Passages', table: 'Table', graph: 'Graph' });
        let mode = viewChoice[v] && modes.includes(/** @type {string} */ (viewChoice[v])) ? /** @type {string} */ (viewChoice[v]) : modes[0];
        let n = ROWS_SHOWN;
        const bodyBox = h('div', { class: 'result-body' });
        const switcher = h('div', { class: 'view-switch', role: 'group', 'aria-label': 'Show the rows as', testid: `${v}-view` });
        const draw = () => {
          rows.dataset.layout = mode;
          switcher.replaceChildren(...modes.map((m) => h('button', { type: 'button', class: `vs${m === mode ? ' on' : ''}`, testid: `${v}-view-${m}`, 'aria-pressed': String(m === mode), on: { click: () => { mode = m; viewChoice[v] = m; draw(); } } }, WORDS[m])));
          if (mode === 'graph') {
            bodyBox.replaceChildren(graphs[v].el);
            void graphs[v].draw(s.run, reply.cypher, a.seq);
            pictureOther(v, a);
            return;
          }
          const shown = s.run.rows.slice(0, n);
          bodyBox.replaceChildren(mode === 'table' || !layout ? resultTable(s.run.columns, shown, types) : passageList(s.run.columns, shown, types, layout, { testid: `${v}-passages` }));
          if (s.run.rows.length > n) bodyBox.append(h('div', { class: 'row-links' }, h('button', { type: 'button', class: 'link more-rows', on: { click: () => { n = s.run.rows.length; draw(); } } }, `Show all ${fmt(s.run.rows.length)} rows`)));
        };
        rows.append(switcher, bodyBox);
        draw();
      }
    }
    // the verdict
    const verdict = h('div', { class: 'verdict', testid: `${v}-verdict` });
    if (s.score?.verdict === 'not-scored') {
      verdict.dataset.verdict = 'not-scored';
      // the outcome id in the reason's last brackets is what the status line above already says in words
      const why = isEngineFailure(s.run) ? 'Relate stopped before the query could run, which says nothing about the query; ask again' : String(s.score.reason).replace(/ \([a-z-]+\)$/, '');
      verdict.append(h('span', { class: 'note small' }, `Not judged: ${why}.`));
    } else if (s.score) {
      const ok = s.score.verdict === 'correct';
      verdict.dataset.verdict = s.score.verdict;
      verdict.append(h('span', { class: 'v-mark', 'aria-hidden': 'true' }, ok ? '✓' : '✗'),
        h('div', null, h('b', null, ok ? 'Matches the reference answer' : 'Does not match the reference answer'), h('span', { class: 'v-reason' }, s.score.reason)));
    } else if (!a.known && !a.questionId && s.stage === 'done') {
      verdict.dataset.verdict = 'none';
      verdict.append(h('span', { class: 'note small' }, 'No reference answer for a question of your own.'));
    } else verdict.hidden = true;
    // what the provider reported it billed for this side
    const u = reply?.usage;
    const usage = hosted && u && (u.prompt || u.completion) ? h('p', { class: 'note small usage', testid: `${v}-usage` },
      `OpenAI reported ${plural(u.prompt, 'prompt token')}${u.cached ? ` (${fmt(u.cached)} of them cached)` : ''} and ${plural(u.completion, 'completion token')}${u.reasoning ? ` (${fmt(u.reasoning)} of them reasoning)` : ''}.`) : null;
    const extra = /** @type {HTMLElement[]} */ ([v === 'grounded' && focused ? retrievalNote(a.retrieval) : null, embedWait(v, a)].filter(Boolean));
    el.replaceChildren(head, prompt, ...extra, status, ...(advice ? [advice] : []), query, ...(usage ? [usage] : []), rows, verdict);
  }

  /** When each side's request went out (the elapsed time a slow request shows), by ask and side. @type {Map<string, number>} */
  const writingSince = new Map();
  /** @type {ReturnType<typeof setInterval> | null} */ let ticker = null;
  /** @param {number} since */
  function elapsedWords(since) {
    const secs = Math.max(0, Math.floor((performance.now() - since) / 1000));
    return secs < 60 ? `${secs} s` : `${Math.floor(secs / 60)} min ${secs % 60} s`;
  }
  /** Keep every elapsed time on the page counting, once a second, while there is one. */
  function tick() {
    if (ticker) return;
    ticker = setInterval(() => {
      const els = root.querySelectorAll('.elapsed[data-since]');
      if (!els.length) { clearInterval(/** @type {any} */ (ticker)); ticker = null; return; }
      for (const e of els) e.textContent = elapsedWords(Number(/** @type {HTMLElement} */ (e).dataset.since));
    }, 1000);
  }

  /**
   * A button that opens an ontology entry; `withUses` also lights what the ask's queries used on the
   * picture (a difference's link: the entry is seen beside what each query reached for, D39).
   * @param {string} ref @param {string} [text] @param {boolean} [withUses]
   */
  function entryButton(ref, text, withUses = false) {
    return h('button', { type: 'button', class: 'entry-link', testid: 'open-entry', dataset: { ref }, on: { click: () => actions.openEntry(ref, withUses ? { lit: 'ask' } : {}) } }, text ?? refName(ref, doc));
  }

  /** @param {any} a */
  function drawDifferences(a) {
    const wrote = ['schema', 'grounded'].some((v) => a.sides[v].reply?.cypher);
    const seeUses = a.phase === 'done' && wrote
      ? h('button', { type: 'button', class: 'see-uses', testid: 'see-on-ontology', on: { click: () => actions.showUses() } }, h('span', { 'aria-hidden': 'true', class: 'see-mark' }, 'A B'), 'See what each query used, on the ontology')
      : null;
    diffs.replaceChildren(h('div', { class: 'diff-head' }, h('h2', { id: 'diff-title' }, 'What the ontology changed'), seeUses));
    if (a.differences === null) {
      diffs.append(h('p', { class: 'note', testid: 'differences-pending' }, a.phase === 'failed' ? 'Nothing to compare: the ask stopped.' : 'The differences appear here once both queries have run.'));
      return;
    }
    const both = a.sides.schema.score?.verdict === 'correct' && a.sides.grounded.score?.verdict === 'correct';
    const ol = h('ol', { class: `diff-list${both ? ' secondary' : ''}`, testid: 'differences' });
    if (isEngineFailure(a.sides.schema.run) || isEngineFailure(a.sides.grounded.run)) {
      diffs.append(h('p', { class: 'note', testid: 'differences-engine' }, 'Not compared: the engine stopped before a query could run. That says nothing about the ontology; ask again.'));
    } else if (isNotJudged(a.sides.schema) || isNotJudged(a.sides.grounded)) {
      const lower = (/** @type {string} */ t) => t.charAt(0).toLowerCase() + t.slice(1);
      const hosted = a.provider?.kind === 'openai';
      const why = [...new Set(['grounded', 'schema'].map((v) => a.sides[v].reply?.outcome).filter((o) => o && o !== 'ok'))].map((o) => lower((hosted ? OPENAI_WORDS[o] : null) ?? REPLY_WORDS[o] ?? o)).join('; ');
      diffs.append(h('p', { class: 'note', testid: 'differences-provider' }, `Not compared: there are not two answers to compare (${why}). That says nothing about the ontology.`));
    } else if (both) {
      // the answer is what matters: when both match the reference, how the two queries differ is detail
      diffs.append(h('p', { class: 'both-correct', testid: 'differences-both-correct' }, h('span', { class: 'v-mark', 'aria-hidden': 'true' }, '✓'),
        'Both answers match the reference answer. The ontology did not change the result here.'));
      diffs.append(h('p', { class: 'note', testid: a.differences.length ? 'differences-secondary' : 'differences-none' }, a.differences.length
        ? `The two queries still differ in how they were written (${plural(a.differences.length, 'difference')}, below), but not in what they return.`
        : 'The two queries also name the same labels, relationship types and properties.'));
    } else if (!a.differences.length) {
      diffs.append(h('p', { class: 'note', testid: 'differences-none' }, 'No difference: the two queries name the same labels, relationship types and properties, and return the same rows.'));
    }
    for (const d of a.differences) {
      const refs = [...new Set([d.element, ...(d.elements ?? [])].filter(Boolean))].slice(0, 4);
      ol.append(h('li', { class: `diff k-${d.kind}`, testid: 'difference', dataset: { kind: d.kind, element: d.element ?? '' } },
        h('span', { class: 'd-kind' }, KIND_WORDS[d.kind] ?? d.kind),
        h('div', { class: 'd-body' }, h('p', null, cap(d.message)), refs.length ? h('p', { class: 'd-refs' }, 'In the ontology: ', ...refs.flatMap((r, i) => (i ? [' ', entryButton(r, undefined, true)] : [entryButton(r, undefined, true)]))) : null)));
    }
    if (a.differences.length) diffs.append(ol);
  }
  const cap = (/** @type {string} */ s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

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
  store.on(['ask', 'engine', 'embedder'], drawResults);
  // while the store loads, an ask in flight and the hint say how far it is
  store.on(['progress'], () => { if (store.get().engine?.ready) return; updateHint(); if (store.get().ask) drawResults(); });
  store.on(['engine'], updateHint);
  store.on(['provider', 'providers', 'busy'], () => { drawProviders(); updateHint(); drawLayersState(); });
  store.on(['layersOff'], () => { drawLayersState(); drawProviders(); });
  drawProviders();
  updateHint();
  drawLayersState();
  drawResults();
  return {
    show() {},
    /** Put a question in the box (app.js, for ?ask=). @param {string} text */
    setQuestion(text) { input.value = text; updateHint(); },
    /** A side's result graph, read back for the browser test. @param {'schema' | 'grounded'} v */
    graphStats: (v) => graphs[v]?.stats() ?? null,
    /** Open a node of a side's graph and show its neighbours once (the browser test). @param {'schema' | 'grounded'} v @param {string} id */
    graphExpand: (v, id) => graphs[v]?.expandFor(id) ?? null,
  };
}
