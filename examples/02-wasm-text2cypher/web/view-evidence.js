// @ts-check
/**
 * view-evidence.js (NOTES D47 to D49): the Evidence view. What the evaluation measured, so a sceptical
 * reader can judge the page's claim: accuracy per model and prompt, where grounding helps (controls
 * against traps, and by what each trap tests), every question against every cell, the layer ablations,
 * what each prompt costs and the retrieval the focused prompt rests on, and the limits beside the
 * numbers they qualify.
 *
 *   mount(root, ctx)  ->  {show(), stats()}
 *
 * Everything it shows is web/evidence.js evidenceView of data/eval/evidence.json (ctx.loadEvidence, fetched
 * the first time the view is shown) and data/questions.json: the page computes nothing of its own, so
 * harness/evidence.mjs prints the same numbers and harness/drive.mjs compares them. Charts are plain HTML
 * and SVG; each has its numbers as a table under it. Colours come from style.css (`--ev-*`), and nothing
 * is told by colour alone: every bar has its words, every mark its symbol.
 *
 * It reads the store's `evidence` ({question, seq}: the question the Ask view's "See how this question
 * went for every model" asked for) and acts through ctx.actions: askQuestion (a question on the Ask view)
 * and openEntry (a finding's ontology entry). Runs no query.
 */
import { cypherBlock, fmt, h, openDialog } from './dom.js';
import { EXPLAINED, LAYER_WORDS, MARKS, MEASURED, PROMPT_ABOUT, PROMPT_WORDS, answerOf, evidenceView, gridOrder, ratio, share } from './evidence.js';
import { RULES, refName } from './lint.js';

const SECTIONS = /** @type {const} */ ([
  ['accuracy', 'Does grounding help, and how much?'],
  ['where', 'Where does it help?'],
  ['grid', 'Which questions, exactly?'],
  ['ablations', 'Which part of the ontology does the work?'],
  ['cost', 'What does it cost?'],
  ['limits', 'What are the limits?'],
]);
const RESULTS_URL = 'https://github.com/johnymontana/relate-examples/blob/main/examples/02-wasm-text2cypher/data/eval/results.json';
const RECORDED = 'gpt-6.2-sol';
/** A mark's verdict, as the dialog's first line says it. */
const VERDICT_WORDS = /** @type {Record<string, string>} */ ({ right: 'Matches the reference answer', wrong: 'Ran, and does not match the reference answer', failed: 'Did not run: Relate could not plan or run it', none: 'No query: the reply was cut off' });

/**
 * @param {HTMLElement} root
 * @param {{store: any, actions: any, doc: any, questions: any, loadEvidence: () => Promise<any>}} ctx
 */
export function mount(root, ctx) {
  const { store, actions, doc } = ctx;
  const qById = new Map((ctx.questions?.questions ?? []).map((/** @type {any} */ q) => [q.id, q]));
  const status = h('div', { class: 'view-loading', testid: 'ev-loading' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), 'Loading the evaluation…');
  root.append(status);
  /** @type {any} */ let ev = null;
  /** @type {ReturnType<typeof evidenceView> | null} */ let view = null;
  /** @type {any} */ let grid = null;

  ctx.loadEvidence().then((e) => {
    ev = e;
    view = evidenceView(e, ctx.questions);
    root.replaceChildren(...draw(view));
    root.dataset.loaded = '1';
    reveal();
  }, (e) => {
    status.replaceChildren(h('div', { class: 'banner bad', testid: 'ev-error' }, `The evaluation could not be loaded: ${String(e?.message ?? e).split('\n')[0]}`));
  });

  // ---- the frame ----------------------------------------------------------------------------------------

  /** @param {NonNullable<typeof view>} v */
  function draw(v) {
    const head = h('div', { class: 'ev-head' },
      h('h1', null, 'The evidence'),
      h('p', { class: 'lede' }, `One ask on the Ask view is an anecdote. This is what was measured: each model was asked each of the ${v.of} questions once under each prompt it was given (the chart in section 1 says which), each reply linted, run on the same store and scored against the reference query's rows. ${fmt(v.cells)} cells, ${fmt(v.replies)} replies, measured on ${MEASURED}.`),
      h('p', { class: 'note ev-source' }, 'Every number here is read from the evaluation\'s own file, ', h('a', { href: RESULTS_URL, target: '_blank', rel: 'noopener' }, 'data/eval/results.json'), ', which also holds each reply\'s usage and the prompts\' hashes. A question\'s marks open what the model wrote.'));
    // the contents: under the page's header while the view scrolls, on a screen wide enough for it on one line (style.css), with
    // the section in view marked; on a narrower screen it stays at the top, and each section ends with a link back to it (D49)
    const toc = h('nav', { class: 'ev-toc', id: 'ev-toc', testid: 'ev-toc', tabindex: '-1', 'aria-label': 'On this view' },
      h('ol', null, SECTIONS.map(([id, title]) => h('li', null, link(`ev-${id}`, title, null, `ev-toc-${id}`)))));
    const sections = [accuracySection(v), whereSection(v), gridSection(v), ablationSection(v), costSection(v), limitsSection(v)];
    watchSections(toc, sections);
    return [head, toc, ...sections];
  }

  /** @type {IntersectionObserver | null} */ let watcher = null;
  /**
   * Mark the contents' link of the section being read (`aria-current`): the last section whose top has passed under the header
   * and the contents. @param {HTMLElement} toc @param {HTMLElement[]} sections
   */
  function watchSections(toc, sections) {
    watcher?.disconnect();
    if (typeof IntersectionObserver !== 'function') return;
    /** @type {Set<Element>} */ const above = new Set();
    const mark = () => {
      const current = [...sections].reverse().find((sec) => above.has(sec)) ?? null;
      for (const a of toc.querySelectorAll('a')) {
        const on = !!current && a.getAttribute('href') === `#${current.id}`;
        if (on) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
      }
    };
    // a section counts as reached once its top is within the band under the header and the contents (a thin line there)
    watcher = new IntersectionObserver((entries) => {
      for (const e of entries) { if (e.isIntersecting || e.boundingClientRect.top < 140) above.add(e.target); else above.delete(e.target); }
      mark();
    }, { rootMargin: '-140px 0px -60% 0px' });
    for (const sec of sections) watcher.observe(sec);
  }

  /** Whether to move without animation: in a test, and for a visitor who asks for less motion. */
  const calm = () => store.get().still || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** Scroll to an element of this view and put the keyboard on it (a bare #anchor would leave a hash in the address and move no focus). @param {string} id */
  function jump(id) {
    const el = /** @type {HTMLElement | null} */ (root.querySelector(`#${id}`));
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  }

  /** A link that jumps. @param {string} id @param {string} words @param {string | null} [cls] @param {string} [testid] */
  const link = (id, words, cls, testid) => h('a', { href: `#${id}`, class: cls ?? null, testid: testid ?? null, on: { click: (/** @type {Event} */ e) => { e.preventDefault(); jump(id); } } }, words);

  /** @param {string} id @param {string} title @param {...any} body */
  function section(id, title, ...body) {
    const n = SECTIONS.findIndex(([s]) => s === id) + 1;
    return h('section', { class: 'ev-section', id: `ev-${id}`, testid: `ev-section-${id}`, 'aria-labelledby': `ev-${id}-title`, tabindex: '-1' },
      h('h2', { id: `ev-${id}-title` }, h('span', { class: 'ev-n', 'aria-hidden': 'true' }, String(n)), title), ...body,
      h('p', { class: 'ev-back note small' }, link('ev-toc', 'Back to the contents')));
  }

  /** A limit, beside the numbers it qualifies. @param {NonNullable<typeof view>} v @param {string} id */
  function limit(v, id) {
    const l = v.limits.find((x) => x.id === id);
    return l ? h('aside', { class: 'ev-limit', testid: 'ev-limit', dataset: { limit: l.id }, 'aria-label': `Read with care: ${l.title}` },
      h('p', null, h('b', null, `Read with care: ${l.title}. `), l.text)) : null;
  }

  /** A chart's numbers as a table, under it. @param {string} summary @param {string[]} head @param {Array<Array<string | number>>} rows @param {string} testid */
  function tableOf(summary, head, rows, testid) {
    const cellOf = (/** @type {string | number} */ c, /** @type {number} */ i) => (i ? h('td', { class: 'num' }, String(c)) : h('th', { scope: 'row' }, String(c)));
    const headRow = h('tr', null, head.map((c, i) => h('th', { scope: 'col', class: i ? 'num' : null }, c)));
    const table = h('table', { class: 'rows' }, h('thead', null, headRow), h('tbody', null, rows.map((r) => h('tr', null, r.map(cellOf)))));
    return h('details', { class: 'ev-table', testid }, h('summary', null, summary), h('div', { class: 'table-wrap' }, table));
  }

  /** The prompts' key: a swatch, the name and what it holds. @param {string[]} variants */
  const promptKey = (variants) => h('ul', { class: 'ev-key', 'aria-label': 'The prompts' },
    variants.map((p) => h('li', null, h('i', { class: `sw ev-c-${p}`, 'aria-hidden': 'true' }), h('b', null, /** @type {any} */ (PROMPT_WORDS)[p]), h('span', { class: 'note small' }, ` ${/** @type {any} */ (PROMPT_ABOUT)[p]}`))));

  /**
   * One bar on a track of `n`: its prompt's name, the fill, and its words. A prompt not asked draws an
   * empty, dashed track and says so.
   * @param {{variant: string, prompt: string, measured?: boolean, correct?: number | null, c?: number, n: number | null, text: string}} b @param {string} testid @param {Record<string, string>} [data]
   */
  function bar(b, testid, data = {}) {
    const c = b.correct ?? b.c ?? 0;
    const measured = b.measured !== false && b.n !== null;
    return h('div', { class: `ev-bar${measured ? '' : ' unasked'}`, testid, dataset: { variant: b.variant, correct: measured ? String(c) : '', n: measured ? String(b.n) : '', ...data } },
      h('span', { class: 'ev-bar-label' }, b.prompt),
      h('span', { class: 'ev-track', 'aria-hidden': 'true' }, measured ? h('i', { class: `ev-fill ev-c-${b.variant}`, style: `width:${(100 * c) / Math.max(1, /** @type {number} */ (b.n))}%` }) : null),
      h('span', { class: 'ev-bar-value' }, b.text));
  }

  // ---- 1. accuracy ------------------------------------------------------------------------------------------

  /** @param {NonNullable<typeof view>} v */
  function accuracySection(v) {
    const a = v.accuracy;
    const groups = a.groups.map((g) => h('div', { class: `ev-card ev-acc-group`, testid: 'ev-acc-group', dataset: { kind: g.kind } },
      h('h3', null, g.title), h('p', { class: 'note small' }, g.note),
      h('ul', { class: 'ev-acc' }, g.rows.map((r) => h('li', { class: 'ev-acc-row', testid: 'ev-acc-row', dataset: { model: r.model } },
        h('span', { class: 'ev-model' }, r.name),
        h('div', { class: 'ev-bars' }, r.bars.map((b) => bar(b, 'ev-acc-bar', { model: r.model }))))))));
    const rows = a.groups.flatMap((g) => g.rows.map((r) => [r.name, ...r.bars.map((b) => (b.measured ? ratio(/** @type {number} */ (b.correct), /** @type {number} */ (b.n)) : 'not asked'))]));
    return section('accuracy', SECTIONS[0][1],
      h('div', { class: 'ev-say', testid: 'ev-acc-summary' }, a.summary.map((s) => h('p', null, s))),
      promptKey(['schema', 'grounded', 'focused']),
      h('div', { class: 'ev-acc-groups' }, groups),
      h('div', { class: 'ev-card ev-pairs', testid: 'ev-pairs' }, h('h3', null, 'Paired: what changed question by question'),
        h('ul', null, a.pairs.map((x) => h('li', { testid: 'ev-pair', dataset: { model: x.model, gained: String(x.gained), lost: String(x.lost) } }, x.text))),
        h('p', { class: 'note small' }, a.pairsNote)),
      limit(v, 'one-run'), limit(v, 'browser'), limit(v, 'earlier-prompt'),
      tableOf('The numbers as a table: right answers of 43', ['Model', PROMPT_WORDS.schema, PROMPT_WORDS.grounded, PROMPT_WORDS.focused], rows, 'ev-acc-table'));
  }

  // ---- 2. where it helps ------------------------------------------------------------------------------------

  /** @param {NonNullable<typeof view>} v */
  function whereSection(v) {
    const s = v.split;
    let last = '';
    const meter = (/** @type {{c: number, n: number, text: string}} */ m, /** @type {string} */ variant, /** @type {string} */ part) => h('div', { class: 'ev-meter', testid: 'ev-split-meter', dataset: { part, c: String(m.c), n: String(m.n) } },
      // where the header row is hidden (a phone), each meter names its part
      h('span', { class: 'ev-meter-part', 'aria-hidden': 'true' }, part === 'controls' ? 'Controls' : 'Traps'),
      h('span', { class: 'ev-track', 'aria-hidden': 'true' }, h('i', { class: `ev-fill ev-c-${variant}`, style: `width:${(100 * m.c) / Math.max(1, m.n)}%` })),
      h('span', { class: 'ev-bar-value' }, `${m.text} · ${share(m.c, m.n)}`));
    const splitList = h('div', { class: 'ev-card ev-split', role: 'table', 'aria-label': 'Right answers on the controls and on the traps, by model and prompt' },
      h('div', { class: 'ev-split-head', role: 'row' }, h('span', { role: 'columnheader' }, 'Model and prompt'), h('span', { role: 'columnheader' }, `Controls, of ${s.controls}`), h('span', { role: 'columnheader' }, `Traps, of ${s.traps}`)),
      s.rows.map((r) => {
        const first = r.model !== last;
        last = r.model;
        return h('div', { class: `ev-split-row${first ? ' first' : ''}`, role: 'row', testid: 'ev-split-row', dataset: { model: r.model, variant: r.variant } },
          h('span', { class: 'ev-split-name', role: 'rowheader' }, h('span', { class: `ev-model${first ? '' : ' again'}` }, r.name), h('span', { class: 'sr' }, ', '), h('span', { class: 'ev-split-prompt' }, h('i', { class: `sw ev-c-${r.variant}`, 'aria-hidden': 'true' }), r.prompt)),
          h('span', { role: 'cell' }, meter(r.controls, r.variant, 'controls')), h('span', { role: 'cell' }, meter(r.traps, r.variant, 'traps')));
      }));

    // by tag, for the models the reader picks
    const select = /** @type {HTMLSelectElement} */ (h('select', { id: 'ev-tags-who', testid: 'ev-tags-select' }, v.tags.options.map((o) => h('option', { value: o.id }, o.label))));
    const tagNote = h('p', { class: 'note small', testid: 'ev-tags-note' });
    const tagBox = h('div', { class: 'ev-tags', testid: 'ev-tags' });
    const drawTags = () => {
      const o = v.tags.options.find((x) => x.id === select.value) ?? v.tags.options[0];
      tagNote.textContent = o.note;
      const kinds = [['trap', 'Traps: something only the ontology says'], ['control', 'Controls: the schema should be enough']];
      const tagRow = (/** @type {any} */ r) => h('li', { class: 'ev-tag-row', testid: 'ev-tag-row', dataset: { tag: r.tag } },
        h('div', { class: 'ev-tag-name' }, h('b', null, r.name), h('span', { class: 'count' }, r.questions === 1 ? '1 question' : `${r.questions} questions`), h('span', { class: 'note small ev-tag-words' }, r.words)),
        h('div', { class: 'ev-bars' }, r.bars.map((/** @type {any} */ b) => bar(b, 'ev-tag-bar', { tag: r.tag }))));
      const groupOf = (/** @type {string} */ kind, /** @type {string} */ title) => h('div', { class: 'ev-tag-group' }, h('h4', null, title),
        h('ul', { class: 'ev-tag-list' }, o.rows.filter((r) => r.kind === kind).map(tagRow)));
      tagBox.replaceChildren(...kinds.map(([kind, title]) => groupOf(kind, title)));
    };
    select.addEventListener('change', drawTags);
    drawTags();
    const pooled = v.tags.options[0];
    const tagRows = pooled.rows.map((r) => [r.name, ...r.bars.map((b) => ratio(b.c, b.n))]);
    return section('where', SECTIONS[1][1],
      h('p', { class: 'note' }, `A control is a question the schema and the shared instructions are enough for (${s.controls} of them). A trap has something only the ontology says (${s.traps}). Each trap is tagged with what it tests; a question can carry two tags.`),
      h('h3', null, 'Controls against traps'),
      h('p', { class: 'ev-say', testid: 'ev-split-summary' }, s.summary),
      splitList,
      tableOf('The numbers as a table: controls and traps', ['Model and prompt', `Controls, of ${s.controls}`, `Traps, of ${s.traps}`], s.rows.map((r) => [`${r.name}, ${r.prompt.toLowerCase()}`, r.controls.text, r.traps.text]), 'ev-split-table'),
      h('h3', null, 'By what each trap tests'),
      h('div', { class: 'ev-pick' }, h('label', { class: 'field-label', for: 'ev-tags-who' }, 'Whose answers'), select, tagNote),
      tagBox,
      limit(v, 'authors'), limit(v, 'baseline'),
      tableOf('The numbers as a table: the four hosted models together, by tag', ['Tag', ...pooled.rows[0].bars.map((b) => b.prompt)], tagRows, 'ev-tags-table'));
  }

  // ---- 3. the grid ------------------------------------------------------------------------------------------

  /** @param {NonNullable<typeof view>} v */
  function gridSection(v) {
    const g = v.grid;
    const groups = h('div', { class: 'ev-groups' }, g.groups.map((gr) => h('div', { class: 'ev-card ev-group', testid: 'ev-group', dataset: { group: gr.id, n: String(gr.items.length) } },
      h('h3', null, gr.title, h('span', { class: 'count' }, String(gr.items.length))), h('p', { class: 'note small' }, gr.about),
      gr.items.length ? h('ul', null, gr.items.map((i) => h('li', null,
        h('button', { type: 'button', class: 'link q-link', testid: 'ev-group-item', dataset: { q: i.id }, on: { click: () => jumpTo(i.id) } }, i.question),
        h('span', { class: 'note small ev-group-note' }, i.note)))) : h('p', { class: 'note small' }, 'None.'))));
    const legend = h('div', { class: 'ev-legend', testid: 'ev-grid-legend' },
      h('ul', { class: 'ev-marks-key', 'aria-label': 'What a mark means' }, g.legend.map((m) => h('li', null, h('span', { class: `ev-mark m-${m.mark}`, 'aria-hidden': 'true' }, m.symbol), h('b', null, m.words), h('span', { class: 'note small' }, ` ${m.long} (${fmt(m.n)})`)))),
      h('p', { class: 'note small' }, 'Columns: ', h('b', null, 'S'), ' schema only, ', h('b', null, 'O'), ' the whole ontology, ', h('b', null, 'F'), ' the focused prompt. ', g.never));
    const order = /** @type {HTMLSelectElement} */ (h('select', { id: 'ev-grid-order', testid: 'ev-grid-order' }, g.orders.map((o) => h('option', { value: o.id }, o.label))));
    const wrap = h('div', { class: 'ev-grid-wrap', testid: 'ev-grid-wrap' });
    grid = buildGrid(v);
    wrap.append(grid.table);
    order.addEventListener('change', () => grid.sort(order.value));
    return section('grid', SECTIONS[2][1],
      h('p', { class: 'note' }, `Each row is a question, each column a model under a prompt. Choose a question to ask it on the Ask view: the recorded answers there replay ${RECORDED}'s real replies. Choose a mark to read what that model wrote and why it was scored as it was. With the keyboard, the arrow keys move in the grid.`),
      groups, legend,
      h('div', { class: 'ev-pick' }, h('label', { class: 'field-label', for: 'ev-grid-order' }, 'Order the questions'), order),
      h('p', { class: 'note small ev-scroll-hint' }, 'The grid scrolls inside its frame, sideways and down: the questions and the column heads stay in view.'),
      wrap,
      limit(v, 'weak'));
  }

  /** The grid as a table with one tab stop: the arrow keys move between its buttons (the ARIA grid pattern). @param {NonNullable<typeof view>} v */
  function buildGrid(v) {
    const g = v.grid;
    const cols = g.columns;
    const kinds = [...new Set(cols.map((c) => c.kind))];
    const models = [...new Set(cols.map((c) => c.model))];
    const head = h('thead', null,
      h('tr', { class: 'ev-gh-kind' }, h('th', { rowspan: '3', scope: 'col', class: 'ev-qh' }, 'Question'),
        kinds.map((k) => h('th', { scope: 'colgroup', colspan: String(cols.filter((c) => c.kind === k).length), class: 'ev-gh-group' }, k === 'hosted' ? 'Hosted' : 'In the browser'))),
      h('tr', null, models.map((m) => { const c = /** @type {any} */ (cols.find((x) => x.model === m)); return h('th', { scope: 'colgroup', colspan: String(cols.filter((x) => x.model === m).length), class: 'ev-gh-model' }, h('abbr', { title: c.name }, c.abbr)); })),
      h('tr', null, cols.map((c, i) => h('th', { scope: 'col', class: `ev-gh-prompt${i && cols[i - 1].model !== c.model ? ' sep' : ''}` }, h('abbr', { title: `${c.name}, ${c.prompt.toLowerCase()}` }, c.short)))));
    const body = h('tbody');
    /** @type {Map<string, HTMLElement>} */ const rowEls = new Map();
    for (const r of g.rows) {
      const tr = h('tr', { testid: 'ev-row', dataset: { q: r.id }, class: r.control ? 'control' : null },
        h('th', { scope: 'row', class: 'ev-qcell' },
          h('button', { type: 'button', class: 'ev-q', testid: 'ev-q', dataset: { q: r.id }, tabindex: '-1', title: 'Ask it on the Ask view', on: { click: () => askOnPage(r.id) } }, r.question),
          h('span', { class: 'ev-qtags' }, r.control ? 'control' : r.tags.join(' · '), EXPLAINED[r.id] ? h('span', { class: 'ev-read', title: 'The replies were read: open a mark for what they show' }, ' · replies read') : null)),
        r.marks.map((m, i) => h('td', { class: i && cols[i - 1].model !== cols[i].model ? 'sep' : null },
          h('button', { type: 'button', class: `ev-mark m-${m.mark}`, testid: 'ev-mark', dataset: { cell: m.cell, mark: m.mark, q: r.id }, tabindex: '-1', 'aria-label': m.label, title: m.label, on: { click: () => openMark(m.cell, r.id) } }, m.symbol))));
      rowEls.set(r.id, tr);
      body.append(tr);
    }
    const table = h('table', { class: 'ev-grid', role: 'grid', testid: 'ev-grid', 'aria-label': `${g.rows.length} questions against ${cols.length} cells: what each model answered under each prompt`, 'aria-rowcount': String(g.rows.length + 3), 'aria-colcount': String(cols.length + 1) }, head, body);
    // roving tabindex: one button takes the tab stop; the arrows, Home and End move it
    /** @type {HTMLElement | null} */ let current = null;
    const buttons = () => [...body.querySelectorAll('tr')].map((tr) => /** @type {HTMLElement[]} */ ([...tr.querySelectorAll('button.ev-q, button.ev-mark')]));
    const setCurrent = (/** @type {HTMLElement} */ b, focus = false) => {
      if (current) current.tabIndex = -1;
      current = b;
      b.tabIndex = 0;
      if (focus) b.focus();
    };
    table.addEventListener('focusin', (e) => { const t = /** @type {HTMLElement} */ (e.target); if (t.matches('button.ev-q, button.ev-mark')) setCurrent(t); });
    table.addEventListener('keydown', (e) => {
      if (!current) return;
      const m = buttons();
      const r = m.findIndex((row) => row.includes(/** @type {HTMLElement} */ (current)));
      const c = m[r].indexOf(/** @type {HTMLElement} */ (current));
      const to = e.key === 'ArrowRight' ? [r, c + 1] : e.key === 'ArrowLeft' ? [r, c - 1] : e.key === 'ArrowDown' ? [r + 1, c] : e.key === 'ArrowUp' ? [r - 1, c]
        : e.key === 'Home' ? (e.ctrlKey ? [0, 0] : [r, 0]) : e.key === 'End' ? (e.ctrlKey ? [m.length - 1, m[0].length - 1] : [r, m[r].length - 1]) : null;
      if (!to) return;
      e.preventDefault();
      const rr = Math.max(0, Math.min(m.length - 1, to[0]));
      const cc = Math.max(0, Math.min(m[rr].length - 1, to[1]));
      setCurrent(m[rr][cc], true);
    });
    const firstButton = /** @type {HTMLElement} */ (body.querySelector('button.ev-q'));
    setCurrent(firstButton);
    return {
      table,
      /** @param {string} order */
      sort(order) { for (const id of gridOrder(g, order)) body.append(/** @type {HTMLElement} */ (rowEls.get(id))); },
      /** @param {string} id */
      row: (id) => rowEls.get(id) ?? null,
      /** @param {HTMLElement} b */
      focus: (b) => setCurrent(b, true),
    };
  }

  /** Bring a question's row into view, mark it, and put the keyboard on it. @param {string} id */
  function jumpTo(id) {
    const tr = grid?.row(id);
    if (!tr) return;
    for (const x of root.querySelectorAll('tr.hit')) x.classList.remove('hit');
    tr.classList.add('hit');
    tr.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
    grid.focus(/** @type {HTMLElement} */ (tr.querySelector('button.ev-q')));
  }

  /** The question the Ask view asked for, once the view is shown and drawn. */
  let revealed = 0;
  function reveal() {
    const want = store.get().evidence;
    if (!want?.question || !view || root.hidden || want.seq === revealed) return;
    revealed = want.seq;
    jumpTo(want.question);
  }
  store.on(['evidence'], () => reveal());

  /** @param {string} id */
  function askOnPage(id) { actions.askQuestion(id); }

  /**
   * What one model wrote for one question, and why it was scored as it was; the question's other cells
   * a click away.
   * @param {string} cell @param {string} id
   */
  function openMark(cell, id) {
    const body = h('div', { class: 'ev-answer' });
    const dlg = openDialog({ title: 'What the model wrote', testid: 'ev-mark-dialog', wide: true, body });
    /** @param {string} c */
    const fill = (c) => {
      const [model, variant] = c.split('|');
      const a = answerOf(ev, c, id);
      const m = /** @type {any} */ (ev.models.find((/** @type {any} */ x) => x.id === model));
      const prompt = variant.startsWith('grounded-minus-') ? `whole ontology without ${String(/** @type {any} */ (LAYER_WORDS)[variant.slice(15)] ?? variant.slice(15)).toLowerCase()}` : /** @type {any} */ (PROMPT_WORDS)[variant]?.toLowerCase() ?? variant;
      const q = /** @type {any} */ (qById.get(id));
      const mk = /** @type {any} */ (MARKS)[a?.mark ?? 'none'];
      const cellRow = /** @type {NonNullable<typeof view>} */ (view).grid.rows.find((r) => r.id === id);
      const others = h('div', { class: 'ev-others' }, h('span', { class: 'field-label' }, 'This question in every cell'),
        h('ul', null, (cellRow?.marks ?? []).map((x) => {
          const col = /** @type {any} */ (/** @type {NonNullable<typeof view>} */ (view).grid.columns.find((cc) => cc.cell === x.cell));
          return h('li', null, h('button', { type: 'button', class: `ev-other${x.cell === c ? ' on' : ''}`, testid: 'ev-other', dataset: { cell: x.cell }, 'aria-pressed': String(x.cell === c), 'aria-label': x.label, on: { click: () => fill(x.cell) } },
            h('span', { class: `ev-mark m-${x.mark}`, 'aria-hidden': 'true' }, x.symbol), h('span', null, `${col.abbr} ${col.short}`)));
        })));
      const findings = a?.findings?.length ? h('div', null, h('h4', null, 'What the linter found in it'),
        h('ol', { class: 'findings', testid: 'ev-answer-findings' }, a.findings.map((/** @type {any} */ f, /** @type {number} */ i) => h('li', { dataset: { rule: f.rule } },
          h('span', { class: 'f-n' }, String(i + 1)), h('span', { class: 'f-rule' }, /** @type {any} */ (RULES)[f.rule] ?? f.rule), h('span', { class: 'f-msg' }, f.message),
          f.element ? h('button', { type: 'button', class: 'entry-link', testid: 'open-entry', dataset: { ref: f.element }, on: { click: () => { dlg.close(); actions.openEntry(f.element); } } }, refName(f.element, doc)) : null))),
        h('p', { class: 'note small' }, 'The linter\'s findings are shown, not scored: the verdict is the rows\'.')) : null;
      body.replaceChildren(...[
        h('p', { class: 'kicker' }, `${m?.name ?? model}, ${prompt}`),
        h('h3', { class: 'ev-answer-q', testid: 'ev-answer-question' }, q?.question ?? id),
        h('div', { class: 'verdict', testid: 'ev-answer-verdict', dataset: { verdict: a?.mark === 'right' ? 'correct' : 'wrong', mark: a?.mark ?? 'none' } },
          h('span', { class: 'v-mark', 'aria-hidden': 'true' }, mk.symbol),
          h('div', null, h('b', null, VERDICT_WORDS[a?.mark ?? 'none']), h('span', { class: 'v-reason', testid: 'ev-answer-reason' }, a?.reason ?? ''))),
        EXPLAINED[id] ? h('p', { class: 'note ev-read-note', testid: 'ev-answer-read' }, h('b', null, 'Read against the replies: '), EXPLAINED[id]) : null,
        a?.cypher ? h('div', { testid: 'ev-answer-query' }, h('h4', null, 'What it wrote'), cypherBlock(a.cypher)) : h('p', { class: 'note', testid: 'ev-answer-query' }, 'It wrote no query: the reply was cut off at the token limit.'),
        a?.search_text ? h('p', { class: 'note small' }, 'It searched the news by meaning for ', h('q', null, a.search_text), '.') : null,
        a?.error ? h('p', { class: 'note small bad', testid: 'ev-answer-error' }, a.error) : null,
        findings,
        h('p', { class: 'note small' }, `Its prompt: ${fmt(a?.prompt_tokens ?? 0)} tokens, as ${m?.kind === 'hosted' ? 'the API' : 'the model\'s tokenizer'} counted them.${model === RECORDED && (variant === 'schema' || variant === 'grounded') ? ' This is the reply the Ask view replays.' : ''}`),
        h('details', { class: 'gold' }, h('summary', null, 'The reference query'), cypherBlock(String(q?.gold ?? ''))),
        others,
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'primary', testid: 'ev-answer-ask', on: { click: () => { dlg.close(); askOnPage(id); } } }, 'Ask it on the Ask view'))].filter((x) => x !== null));
      body.dataset.cell = c;
    };
    fill(cell);
  }

  // ---- 4. the layer ablations -------------------------------------------------------------------------------

  /** @param {NonNullable<typeof view>} v */
  function ablationSection(v) {
    const ab = v.ablations;
    const span = Math.max(3, ...ab.rows.flatMap((r) => r.bars.map((b) => Math.abs(b.delta))));
    const moved = (/** @type {any} */ b, /** @type {string} */ layer) => {
      const list = (/** @type {any[]} */ xs, /** @type {string} */ words) => (xs.length ? h('p', { class: 'note small' }, `${words}: `, ...xs.flatMap((x, i) => [i ? ' · ' : '',
        h('button', { type: 'button', class: 'link q-link', testid: 'ev-abl-q', dataset: { q: x.id, cell: `${b.model}|grounded-minus-${layer}` }, on: { click: () => openMark(`${b.model}|grounded-minus-${layer}`, x.id) } }, x.question)])) : null);
      return [list(b.lost, `${b.name} lost`), list(b.gained, `${b.name} gained`)].filter(Boolean);
    };
    const rows = h('ul', { class: 'ev-card ev-abl' }, ab.rows.map((r) => {
      const movedEls = r.bars.flatMap((b) => moved(b, r.layer));
      return h('li', { class: 'ev-abl-row', testid: 'ev-abl-row', dataset: { layer: r.layer } },
        h('span', { class: 'ev-abl-name' }, h('span', { class: 'note small' }, 'without '), h('b', null, r.name)),
        h('div', { class: 'ev-abl-bars' }, r.bars.map((b) => h('div', { class: 'ev-abl-bar', testid: 'ev-abl-bar', dataset: { model: b.model, without: String(b.without), delta: String(b.delta) } },
          h('span', { class: 'ev-bar-label' }, b.name),
          h('span', { class: 'ev-diverge', 'aria-hidden': 'true' }, h('i', { class: `ev-dfill ${b.delta < 0 ? 'loss' : 'gain'}`, style: b.delta < 0 ? `right:50%;width:${(50 * -b.delta) / span}%` : `left:50%;width:${(50 * b.delta) / span}%` })),
          h('span', { class: 'ev-bar-value' }, b.text)))),
        movedEls.length ? h('details', { class: 'ev-moved' }, h('summary', null, 'Which questions moved'), ...movedEls) : h('p', { class: 'note small ev-moved' }, 'No question moved.'));
    }));
    return section('ablations', SECTIONS[3][1],
      h('p', { class: 'note' }, `The whole-ontology prompt with one layer left out, asked of ${ab.models.map((m) => `${m.name} (${ratio(/** @type {number} */ (m.whole), v.of)} with every layer)`).join(' and ')}. Each bar is the change against the whole prompt, in questions: left is fewer right, right is more.`),
      h('div', { class: 'ev-say', testid: 'ev-abl-summary' }, ab.summary.map((s) => h('p', null, s))),
      h('ul', { class: 'ev-key', 'aria-label': 'What a bar means' }, h('li', null, h('i', { class: 'sw ev-c-loss', 'aria-hidden': 'true' }), h('b', null, 'Fewer right'), h('span', { class: 'note small' }, ' without the layer')), h('li', null, h('i', { class: 'sw ev-c-gain', 'aria-hidden': 'true' }), h('b', null, 'More right'), h('span', { class: 'note small' }, ' without the layer'))),
      rows,
      limit(v, 'ablation'),
      tableOf('The numbers as a table: right answers of 43 without each layer', ['Left out', ...ab.models.map((m) => m.name)], [['nothing (the whole prompt)', ...ab.models.map((m) => String(m.whole))], ...ab.rows.map((r) => [r.name, ...ab.models.map((m) => { const b = r.bars.find((x) => x.model === m.model); return b ? `${b.without} (${b.delta > 0 ? '+' : b.delta < 0 ? '−' : '±'}${Math.abs(b.delta)})` : '-'; })])], 'ev-abl-table'));
  }

  // ---- 5. what it costs ---------------------------------------------------------------------------------------

  /** @param {NonNullable<typeof view>} v */
  function costSection(v) {
    const c = v.cost;
    // the strip: each question's prompt as a dot, one row per prompt and kind of model, on one axis of tokens (HTML, so
    // its words keep their size at any width)
    const scale = Math.ceil(c.scale / 5000) * 5000;
    const at = (/** @type {number} */ t) => `${((100 * t) / scale).toFixed(2)}%`;
    const ticks = []; for (let t = 0; t <= scale; t += 5000) ticks.push(t);
    const gridLines = () => ticks.map((t) => h('i', { class: 'ev-tickline', style: `left:${at(t)}` }));
    const plot = h('div', { class: 'ev-strip', testid: 'ev-strip', role: 'img', 'aria-label': `Prompt tokens for each of the ${v.of} questions, one dot a question: ${c.tokens.map((r) => `${r.group === 'hosted' ? 'hosted' : 'Qwen'} ${r.prompt.toLowerCase()}, ${r.text}`).join('; ')}` },
      ...c.tokens.map((r) => h('div', { class: 'ev-strip-row', testid: 'ev-strip-row', dataset: { variant: r.variant, group: r.group, mean: String(r.mean) } },
        h('span', { class: 'ev-strip-name' }, h('b', null, r.prompt), h('span', { class: 'note small' }, r.group === 'hosted' ? 'hosted models, the API\'s count' : 'Qwen, its tokenizer\'s count')),
        h('span', { class: 'ev-strip-track', 'aria-hidden': 'true' }, ...gridLines(),
          ...r.values.map((t, j) => h('i', { class: `ev-dot ev-c-${r.variant}`, style: `left:${at(t)}`, title: `${String(v.grid.rows[j]?.question ?? '')}: ${fmt(t)} tokens` })),
          h('i', { class: 'ev-mean', style: `left:${at(r.mean)}`, title: `mean: ${fmt(Math.round(r.mean))} tokens` })))),
      h('div', { class: 'ev-strip-row ev-strip-axis', 'aria-hidden': 'true' }, h('span', { class: 'ev-strip-name note small' }, 'tokens'),
        h('span', { class: 'ev-strip-track' }, ticks.map((t) => h('span', { class: 'ev-tick', style: `left:${at(t)}` }, fmt(t))))));
    const tokenList = h('ul', { class: 'ev-token-list' }, c.tokens.map((r) => h('li', { testid: 'ev-token-row', dataset: { variant: r.variant, group: r.group } }, h('i', { class: `sw ev-c-${r.variant}`, 'aria-hidden': 'true' }), h('b', null, `${r.prompt}${r.group === 'browser' ? ' (Qwen)' : ''}: `), r.text)));
    const tokenRows = v.grid.rows.map((q, j) => [q.question, ...c.tokens.map((r) => fmt(r.values[j]))]);
    const saving = h('ul', { class: 'ev-card ev-saving' }, c.saving.map((s) => h('li', { class: 'ev-saving-row', testid: 'ev-saving-row', dataset: { model: s.model, from: s.from } },
      h('span', { class: 'ev-model' }, s.name),
      h('div', { class: 'ev-bars' },
        h('div', { class: 'ev-bar' }, h('span', { class: 'ev-bar-label' }, s.fromPrompt), h('span', { class: 'ev-track', 'aria-hidden': 'true' }, h('i', { class: `ev-fill ev-c-${s.from}`, style: `width:${(100 * s.a.tokens) / scale}%` })), h('span', { class: 'ev-bar-value' }, `${fmt(Math.round(s.a.tokens / 10) * 10)} tokens · ${ratio(s.a.correct, v.of)} right`)),
        h('div', { class: 'ev-bar' }, h('span', { class: 'ev-bar-label' }, PROMPT_WORDS.focused), h('span', { class: 'ev-track', 'aria-hidden': 'true' }, h('i', { class: 'ev-fill ev-c-focused', style: `width:${(100 * s.b.tokens) / scale}%` })), h('span', { class: 'ev-bar-value' }, `${fmt(Math.round(s.b.tokens / 10) * 10)} tokens · ${ratio(s.b.correct, v.of)} right`))),
      h('p', { class: 'note small ev-saving-text' }, s.text))));
    const retrieval = (/** @type {any} */ set, /** @type {string} */ id, /** @type {string} */ title) => h('div', { class: 'ev-card ev-ret', testid: 'ev-retrieval', dataset: { set: id } }, h('h4', null, title),
      h('ul', { class: 'ev-ret-list' }, set.rows.map((/** @type {any} */ r) => h('li', { class: 'ev-ret-row', testid: 'ev-retrieval-row', dataset: { mode: r.mode, got: String(r.got), gold: String(r.gold) } },
        h('span', { class: 'ev-bar-label' }, r.name),
        h('span', { class: 'ev-track', 'aria-hidden': 'true' }, h('i', { class: `ev-fill ${r.mode === 'combined' ? 'ev-c-focused' : 'ev-c-schema'}`, style: `width:${(100 * r.got) / Math.max(1, r.gold)}%` })),
        h('span', { class: 'ev-bar-value' }, r.text), h('span', { class: 'note small ev-ret-detail' }, r.detail)))));
    return section('cost', SECTIONS[4][1],
      h('h3', null, 'Prompt tokens, question by question'),
      h('p', { class: 'note' }, 'The schema-only and whole-ontology prompts are the same for every question but the question itself; the focused prompt changes with what retrieval selects. One dot is one question; the line is the mean.'),
      h('div', { class: 'ev-card ev-strip-card' }, plot, tokenList),
      tableOf('The numbers as a table: each question\'s prompt tokens', ['Question', ...c.tokens.map((r) => `${r.prompt}${r.group === 'browser' ? ' (Qwen)' : ''}`)], tokenRows, 'ev-tokens-table'),
      h('h3', null, 'The focused prompt\'s saving, set against its accuracy'),
      h('p', { class: 'note' }, 'For the hosted models, the focused prompt against the whole ontology; for the browser models, which cannot take the whole ontology, against the schema alone.'),
      saving,
      tableOf('The numbers as a table: tokens and right answers', ['Model', 'Prompt', 'Mean prompt tokens', `Right, of ${v.of}`], c.saving.flatMap((x) => [[x.name, x.fromPrompt, fmt(Math.round(x.a.tokens)), String(x.a.correct)], [x.name, PROMPT_WORDS.focused, fmt(Math.round(x.b.tokens)), String(x.b.correct)]]), 'ev-saving-table'),
      h('div', { class: 'ev-say', testid: 'ev-billing' }, h('p', null, 'What the cells were billed: ', ...c.billing.flatMap((b, i) => [i ? '; ' : '', b.text]), '.')),
      limit(v, 'billing'),
      h('h3', null, 'What the focused prompt rests on: retrieval'),
      h('p', { class: 'note' }, 'The focused prompt is only as good as what retrieval finds. These are the elements each reference query uses (node types, relationship types, properties) that the selection holds, on the questions, and on ten paraphrases worded away from the ontology\'s names.'),
      h('div', { class: 'ev-rets' }, retrieval(c.retrieval.questions, 'questions', `On the ${c.retrieval.questions.n} questions`), retrieval(c.retrieval.paraphrases, 'paraphrases', `On ${c.retrieval.paraphrases.n} paraphrases`)),
      tableOf('The numbers as a table: what retrieval holds', ['Selection', 'Questions: elements held', 'Questions: elements a question', 'Paraphrases: elements held', 'Paraphrases: elements a question'],
        c.retrieval.questions.rows.map((r, i) => { const p = c.retrieval.paraphrases.rows[i]; return [r.name, `${r.got} of ${r.gold}`, r.per.toFixed(1), p ? `${p.got} of ${p.gold}` : '-', p ? p.per.toFixed(1) : '-']; }), 'ev-retrieval-table'),
      h('p', { class: 'ev-say', testid: 'ev-retrieval-evaluated' }, c.retrieval.evaluated));
  }

  // ---- 6. the limits -------------------------------------------------------------------------------------------

  /** @param {NonNullable<typeof view>} v */
  function limitsSection(v) {
    const where = /** @type {Record<string, string>} */ (Object.fromEntries(SECTIONS));
    return section('limits', SECTIONS[5][1],
      h('p', { class: 'note' }, 'Each of these is also shown beside the numbers it qualifies.'),
      h('ul', { class: 'ev-limits' }, v.limits.map((l) => h('li', { testid: 'ev-limits-item', dataset: { limit: l.id } },
        h('b', null, `${l.title}.`), h('span', null, ` ${l.text} `), link(`ev-${l.for}`, `(${where[l.for] ?? l.for})`, 'note small')))));
  }

  return {
    show() { reveal(); },
    /** What the view holds, for the browser test. */
    stats: () => ({ loaded: !!view, rows: grid ? root.querySelectorAll('[data-testid="ev-row"]').length : 0, hit: root.querySelector('tr.hit')?.getAttribute('data-q') ?? null,
      focus: /** @type {HTMLElement | null} */ (document.activeElement)?.dataset?.q ?? null }),
  };
}
