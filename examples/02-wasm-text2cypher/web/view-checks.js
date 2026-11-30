// @ts-check
/**
 * view-checks.js (NOTES D50 to D53): the Ontology view's Checks section. It answers one question: is the
 * document true of the data it claims to describe, and how do we know?
 *
 *   mount(root, ctx)  ->  {show(), stats()}
 *
 * Four parts, each a function of web/checks.js (the harness, harness/checks.mjs, computes the same words
 * and numbers, and harness/drive.mjs compares them):
 *   1. the document against the specification: each of the SDK's validation sets with what it checks, on
 *      the curated document and on the schema-only one, every issue linked to its element, and what the
 *      comparison found (ctx.spec(), run once when the section is first shown);
 *   2. the store against the document: the document's rules as checks Relate runs in this tab, on request
 *      (ctx.actions.runChecks: the engine's `checks` op, a batch at a time, after the store has loaded), a
 *      summary by outcome, by what a check can show (D51), by kind and by element;
 *   3. what a broken rule looks like: three rules the document does not make, run on the same store (D52);
 *   4. every check: what it asserts, its element (a link that opens the Explore entry), what it can show and
 *      why, the queries behind it and its result, with filters. The store's `checksFor` (an Explore entry's
 *      link) filters it to one entry.
 * Charts are plain HTML, each with its numbers as a table under it; standings are told by their names and
 * counts as well as their colours (--ck-*, D53). Nothing runs until the visitor asks, and the store is
 * never written to: every statement is built in the worker from the document and runs under the guard.
 */
import { groupWords, rowWords, KIND_ORDER, KIND_WORDS, STANDING_ORDER, STANDING_WORDS, brokenWords, exampleWords, whatIfExtent, checksView, entryChecks, extentWords, linkOf, ruleWords, suite, whatIfs } from './checks.js';
import { cypherBlock, fmt, h, plural } from './dom.js';
import { displayName } from './ontology.js';

const PARTS = /** @type {const} */ ([
  ['spec', 'The document against the specification'],
  ['store', 'The store against the document'],
  ['whatif', 'What a broken rule looks like'],
  ['all', 'Every check'],
]);

/**
 * @param {HTMLElement} root
 * @param {{store: any, actions: any, doc: any, counts: Record<string, number>, spec: () => Promise<any>, checkIds: string[], documentUrl: string, schemaUrl: string}} ctx
 */
export function mount(root, ctx) {
  const { store, actions, doc } = ctx;
  const S = suite(doc);
  const W = whatIfs(doc);
  const total = S.checks.length;
  const view0 = checksView(doc, store.get().checks.results);
  const holderRefs = view0.byHolder.map((x) => x.ref);
  /** @param {string} ref @param {string} [text] @param {string} [cls] */
  const link = (ref, text, cls = 'entry-link') => h('button', { type: 'button', class: cls, dataset: { ref }, on: { click: () => actions.openEntry(ref) } }, text ?? displayName(doc, ref));

  // ---- the frame --------------------------------------------------------------------------------------------

  const head = h('div', { class: 'ck-head' },
    h('h2', null, 'Is the document true of the data?'),
    h('p', { class: 'lede' }, 'The same document builds the store, grounds the prompt and drives the linter, so it had better be right. Two kinds of check say whether it is: the Ontology Graph Spec SDK validates the document itself, and Relate runs the document\'s own rules as queries on the store in this tab.'),
    h('nav', { class: 'ev-toc', 'aria-label': 'In this section' }, h('ol', null, PARTS.map(([id, title]) => h('li', null, h('a', { href: `#ck-${id}`, on: { click: (/** @type {Event} */ e) => { e.preventDefault(); jump(id); } } }, title))))));
  /** @param {string} id @param {string} title @param {...any} body */
  const part = (id, title, ...body) => {
    const n = PARTS.findIndex(([p]) => p === id) + 1;
    return h('section', { class: 'ev-section ck-part', id: `ck-${id}`, testid: `ck-section-${id}`, 'aria-labelledby': `ck-${id}-title`, tabindex: '-1' },
      h('h3', { id: `ck-${id}-title`, class: 'ck-part-title' }, h('span', { class: 'ev-n', 'aria-hidden': 'true' }, String(n)), title), ...body);
  };
  /** @param {string} id */
  function jump(id) {
    const el = /** @type {HTMLElement | null} */ (root.querySelector(`#ck-${id}`));
    if (!el) return;
    const calm = store.get().still || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  }

  // ---- 1. the document against the specification -----------------------------------------------------------------

  const specBody = h('div', { class: 'ck-spec', testid: 'ck-spec', 'aria-live': 'polite' }, h('p', { class: 'note' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), ' Loading the Ontology Graph Spec SDK and checking both documents…'));
  const specPart = part('spec', PARTS[0][1],
    h('p', { class: 'ev-say' }, 'The SDK that reads Ontology Graph Spec documents validates them with sets of rules. Each set is run here, in this tab, on the curated document and on the schema-only document the other prompt is made from (', h('a', { href: ctx.documentUrl, target: '_blank', rel: 'noopener' }, 'curated'), ', ', h('a', { href: ctx.schemaUrl, target: '_blank', rel: 'noopener' }, 'schema only'), ').'),
    specBody);
  let specDrawn = false;
  function drawSpec() {
    if (specDrawn) return;
    specDrawn = true;
    ctx.spec().then((r) => {
      const result = (/** @type {any} */ x, /** @type {string} */ who) => {
        const bad = x.issues.length > 0;
        const words = x.vacuous ? 'nothing to check' : bad ? plural(x.issues.length, 'issue') : 'no issue';
        return h('li', { class: `ck-result ${bad ? 'bad' : x.vacuous ? 'vacuous' : 'ok'}`, testid: 'ck-set-result', dataset: { doc: x.id, issues: String(x.issues.length), vacuous: String(x.vacuous) } },
          h('span', { class: 'ck-mark', 'aria-hidden': 'true' }, bad ? '✗' : x.vacuous ? '–' : '✓'), h('span', { class: 'ck-who' }, who), h('span', { class: 'ck-what' }, words),
          x.vacuous ? h('span', { class: 'note small' }, ' (it has no tables or mappings)') : null,
          bad ? h('ul', { class: 'ck-issues' }, x.issues.map((/** @type {any} */ i) => h('li', { testid: 'ck-issue', dataset: { ref: i.ref ?? '' } }, h('span', null, `${i.message} `), i.ref ? link(i.ref) : h('span', { class: 'note small' }, 'the document as a whole')))) : null);
      };
      const names = /** @type {Record<string, string>} */ ({ curated: 'Curated', schema: 'Schema only' });
      specBody.replaceChildren(
        h('ul', { class: 'ck-sets', testid: 'ck-sets' }, r.sets.map((/** @type {any} */ s) => h('li', { class: 'ck-set', testid: 'ck-set', dataset: { set: s.set, rules: String(s.rules.length) } },
          h('div', { class: 'ck-set-head' }, h('h4', null, s.name), h('span', { class: 'count' }, plural(s.rules.length, 'rule'))),
          h('p', { class: 'ck-set-about' }, s.about),
          h('ul', { class: 'ck-results' }, s.results.map((/** @type {any} */ x) => result(x, names[x.id] ?? x.name))),
          h('details', { class: 'ck-rules' }, h('summary', null, `The ${plural(s.rules.length, 'rule')} it holds`), h('p', { class: 'note small' }, s.rules.map(ruleWords).join(' · ')))))),
        h('div', { class: 'ev-say ck-findings', testid: 'ck-spec-findings' }, h('h4', null, 'What this shows'), ...r.findings.map((/** @type {string} */ f) => h('p', null, f))),
        h('p', { class: 'note small' }, `Checked with the Ontology Graph Spec SDK ${r.sdk}, in this tab. The rule names are the SDK's own.`));
      specBody.dataset.done = '1';
    }, (e) => {
      specDrawn = false;
      specBody.replaceChildren(h('p', { class: 'note bad', testid: 'ck-spec-error' }, `The SDK did not run: ${String(e?.message ?? e).split('\n')[0]}`));
    });
  }

  // ---- 2. the store against the document ----------------------------------------------------------------------

  const runGo = h('button', { type: 'button', class: 'primary', testid: 'ck-run-go', on: { click: () => { actions.runChecks(); } } }, `Run the ${fmt(total)} checks`);
  const runStop = h('button', { type: 'button', testid: 'ck-run-stop', hidden: true, on: { click: () => actions.stopChecks() } }, 'Stop');
  const bar = h('i');
  const progress = h('div', { class: 'ck-progress', role: 'progressbar', 'aria-label': 'Checks run', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': '0', testid: 'ck-progress' }, bar);
  const runStatus = h('p', { class: 'note ck-run-status', testid: 'ck-run-status', 'aria-live': 'polite' });
  const runPanel = h('div', { class: 'ev-card ck-run', testid: 'ck-run' }, h('div', { class: 'ck-run-row' }, runGo, runStop, progress), runStatus);
  const summary = h('div', { class: 'ck-summary', testid: 'ck-summary' });
  const storePart = part('store', PARTS[1][1],
    h('p', { class: 'ev-say' }, `Every rule the document states that data could break becomes a query: ${fmt(total)} checks of ${KIND_ORDER.filter((k) => S.checks.some((c) => (c.id.endsWith('#one_of-used') ? 'in-use' : c.kind) === k)).length} kinds, from the property types to how many relationships each node has. Relate runs them here, on the store in this tab, a dozen at a time, once it has finished loading; each one counts what breaks the rule, and lists the first few when anything does. Nothing is written.`),
    runPanel, summary);

  /**
   * A stacked bar of standings: each segment its count, its name in the legend and the table. Its length is
   * its share of `of` (the largest kind), so a kind of one check is not drawn as long as one of 83.
   * @param {any} t a tally @param {string} testid @param {number} [of]
   */
  const standingBar = (t, testid, of = t.checks) => {
    const unknown = t.checks - t.enforced - t.tests - t.describes;
    const segs = [...STANDING_ORDER.map((st) => [st, t[st]]), ['unknown', unknown]].filter(([, n]) => n > 0);
    return h('span', { class: 'ck-stack', 'aria-hidden': 'true', testid, style: `width:${Math.max(2, (100 * t.checks) / Math.max(1, of))}%`, dataset: Object.fromEntries(segs.map(([st, n]) => [st, String(n)])) },
      segs.map(([st, n]) => h('i', { class: `ck-seg ck-s-${st}`, style: `flex:${n} 1 0`, title: `${st === 'unknown' ? 'known once run' : STANDING_WORDS[st].name}: ${fmt(/** @type {number} */ (n))}` })));
  };
  /** A chart's numbers as a table, under it. @param {string} summaryText @param {string[]} cols @param {Array<Array<any>>} rows @param {string} testid */
  const tableOf = (summaryText, cols, rows, testid) => h('details', { class: 'ev-table', testid },
    h('summary', null, summaryText),
    h('div', { class: 'table-wrap' }, h('table', { class: 'rows' }, h('thead', null, h('tr', null, cols.map((c, i) => h('th', { scope: 'col', class: i ? 'num' : null }, c)))),
      h('tbody', null, rows.map((r) => h('tr', null, r.map((c, i) => (i ? h('td', { class: 'num' }, String(c)) : h('th', { scope: 'row' }, c)))))))));

  function drawSummary(/** @type {ReturnType<typeof checksView>} */ v) {
    const t = v.total;
    const ran = t.pending < t.checks;
    const tile = (/** @type {string} */ id, /** @type {string} */ label, /** @type {number | null} */ n, /** @type {string} */ cls = '') => h('div', { class: `ck-tile ${cls}`, testid: 'ck-tile', dataset: { tile: id, n: n === null ? '' : String(n) } },
      h('span', { class: 'ck-tile-n' }, n === null ? '–' : fmt(n)), h('span', { class: 'ck-tile-label' }, label));
    const standingRows = STANDING_ORDER.map((st) => [STANDING_WORDS[st].name, fmt(t[st])]);
    if (t.checks - t.enforced - t.tests - t.describes) standingRows.push(['Known once run', fmt(t.checks - t.enforced - t.tests - t.describes)]);
    summary.replaceChildren(
      h('div', { class: 'ck-tiles', role: 'group', 'aria-label': 'The checks at a glance' },
        tile('checks', 'checks', t.checks), tile('held', 'hold', ran ? t.held : null, 'ok'), tile('broken', 'broken', ran ? t.broken : null, t.broken ? 'bad' : ''),
        tile('refused', 'could not run', ran ? t.refused : null, t.refused ? 'bad' : ''), ...(t.pending && ran ? [tile('pending', 'still to run', t.pending)] : [])),
      h('div', { class: 'ev-say', testid: 'ck-summary-words' }, v.summary.map((s) => h('p', null, s))),
      h('h4', null, 'What a check can show'),
      h('p', { class: 'note' }, 'A check that holds is not always news. Each is marked by what it can tell you about the data:'),
      h('div', { class: 'ev-card ck-standing' },
        h('div', { class: 'ck-stack-row' }, h('span', { class: 'ck-stack-label' }, `All ${fmt(t.checks)}`), standingBar(t, 'ck-standing-bar')),
        h('ul', { class: 'ck-legend', testid: 'ck-legend' }, STANDING_ORDER.map((st) => h('li', { testid: 'ck-legend-item', dataset: { standing: st, n: String(t[st]) } },
          h('i', { class: `sw ck-s-${st}`, 'aria-hidden': 'true' }), h('b', null, `${STANDING_WORDS[st].name}: ${fmt(t[st])}`), h('span', { class: 'note small' }, ` ${STANDING_WORDS[st].about}`)))),
        t.checks - t.enforced - t.tests - t.describes ? h('p', { class: 'note small' }, `${fmt(t.checks - t.enforced - t.tests - t.describes)} ranges and counts are known once they have run: whether the slice reaches their bounds decides it.`) : null),
      tableOf('The numbers as a table: what each check can show', ['Standing', 'Checks'], standingRows, 'ck-standing-table'),
      h('h4', null, 'By kind'),
      h('ul', { class: 'ck-kinds', testid: 'ck-kinds' }, v.byKind.map((k) => h('li', { class: 'ck-kind', testid: 'ck-kind', dataset: { kind: k.kind, checks: String(k.checks), held: String(k.held), broken: String(k.broken) } },
        h('div', { class: 'ck-kind-head' }, h('b', null, k.name), h('span', { class: 'ck-kind-n' }, ran ? `${fmt(k.held)} of ${fmt(k.checks)} hold${k.broken ? `, ${fmt(k.broken)} broken` : ''}${k.refused ? `, ${fmt(k.refused)} could not run` : ''}` : plural(k.checks, 'check'))),
        h('p', { class: 'note small' }, k.about),
        standingBar(k, 'ck-kind-bar', Math.max(...v.byKind.map((x) => x.checks)))))),
      tableOf('The numbers as a table: every kind', ['Kind', 'Checks', 'Hold', 'Broken', 'Could not run', 'Enforced', 'Describe the slice', 'Test the data'],
        v.byKind.map((k) => [k.name, fmt(k.checks), ran ? fmt(k.held) : '–', ran ? fmt(k.broken) : '–', ran ? fmt(k.refused) : '–', fmt(k.enforced), fmt(k.describes), fmt(k.tests)]), 'ck-kinds-table'),
      h('h4', null, 'By element'),
      h('details', { class: 'ck-elements', testid: 'ck-elements' }, h('summary', null, `Each of the ${fmt(v.byHolder.length)} node and relationship types, with its checks`),
        h('div', { class: 'table-wrap' }, h('table', { class: 'rows ck-element-table', testid: 'ck-element-table' },
          h('thead', null, h('tr', null, ['Element', 'Checks', 'Hold', 'Broken', 'Enforced', 'Describe', 'Test'].map((c, i) => h('th', { scope: 'col', class: i ? 'num' : null }, c)))),
          h('tbody', null, v.byHolder.map((x) => h('tr', { testid: 'ck-element', dataset: { ref: x.ref, checks: String(x.checks), held: String(x.held) } },
            h('th', { scope: 'row' }, h('button', { type: 'button', class: 'entry-link', on: { click: () => { filters.element = x.ref; drawFilters(); applyFilters(); jump('all'); } } }, x.name)),
            ...[x.checks, ran ? x.held : '–', ran ? x.broken : '–', x.enforced, x.describes, x.tests].map((n) => h('td', { class: 'num' }, typeof n === 'number' ? fmt(n) : n)))))))));
  }

  function drawRun() {
    const c = store.get().checks;
    const e = store.get().engine;
    const p = store.get().progress;
    const running = c.state === 'running';
    runGo.hidden = running;
    runStop.hidden = !running;
    runGo.textContent = c.state === 'idle' ? `Run the ${fmt(total)} checks` : 'Run them again';
    progress.setAttribute('aria-valuenow', String(c.done));
    bar.style.width = `${Math.round((100 * c.done) / Math.max(1, total))}%`;
    progress.dataset.state = c.state;
    runStatus.dataset.state = c.state;
    const waiting = running && !c.done && e?.phase !== 'complete';
    const frac = p ? Math.round(100 * Math.min(1, ((p.step - 1) + (p.rows ? p.done / p.rows : 1)) / p.steps)) : 0;
    runStatus.textContent = c.state === 'idle' ? `Nothing has run yet. The checks take a few seconds and change nothing in the store.${e?.phase !== 'complete' ? ' The store is still loading; a run waits for it.' : ''}`
      : waiting ? `Waiting for the store to finish loading (${frac}%): the checks start when every table is in.`
        : running ? `Checking: ${fmt(c.done)} of ${fmt(total)} done…`
          : c.state === 'stopped' ? `Stopped after ${fmt(c.done)} of ${fmt(total)}. The ones that ran are below.`
            : c.state === 'failed' ? `The run stopped after ${fmt(c.done)} of ${fmt(total)}: ${c.error}. Run them again.`
              : `All ${fmt(total)} checks ran on the store in this tab, and the ${W.length} rules below as well.`;
  }

  // ---- 3. what a broken rule looks like ----------------------------------------------------------------------------

  const whatIfBody = h('div', { class: 'ck-whatifs', testid: 'ck-whatifs' });
  const whatIfPart = part('whatif', PARTS[2][1],
    h('p', { class: 'ev-say' }, 'The store refuses every write, so a rule cannot be broken here to watch its check fail. Instead, here are three rules the document does not make, each one of its own made stricter. They are built by the same code and run by Relate on this same store, so this is what a failure looks like: how many break the rule, the first of them, and the query that found them.'),
    whatIfBody);
  function drawWhatIf() {
    const got = store.get().checks.whatIf;
    whatIfBody.replaceChildren(...W.map((w, i) => {
      const r = got?.[i] ?? null;
      const ok = r && !r.error;
      return h('article', { class: 'ev-card ck-whatif', testid: 'ck-whatif', dataset: { id: w.id, violations: r ? String(r.violations ?? '') : '' } },
        h('p', { class: 'kicker' }, 'An example: a rule the document does not make'),
        h('h4', null, `“${w.title}”`),
        h('p', { class: 'note' }, h('b', null, 'What the document says: '), w.rule ? `“${w.rule}”. ` : '', w.actual),
        h('p', { class: 'note small' }, 'On ', link(/** @type {string} */ (linkOf(doc, w.element)))),
        !r ? h('p', { class: 'note small ck-wait' }, 'It runs after the checks above.')
          : r.error ? h('p', { class: 'note bad' }, `It could not run: ${r.error}`)
            : h('div', { class: 'ck-broken', testid: 'ck-whatif-result' },
              h('p', { class: 'ck-broken-line', testid: 'ck-whatif-words' }, h('span', { class: 'ck-mark bad', 'aria-hidden': 'true' }, '✗'), h('b', null, brokenWords(w, r, ctx.counts?.[w.of] ?? null))),
              r.extent ? h('p', { class: 'note small', testid: 'ck-whatif-extent' }, whatIfExtent(w, r)) : null,
              h('p', { class: 'note small' }, 'The first of them:'),
              h('ul', { class: 'ck-examples', testid: 'ck-whatif-examples' }, r.examples.map((/** @type {any} */ x) => h('li', { title: x.id ?? '' }, exampleWords(w.check.kind, x))))),
        ok || !r ? queriesOf(w.check) : null);
    }));
  }

  /** The queries behind a check, to read. @param {any} c */
  function queriesOf(c) {
    const box = h('details', { class: 'fig-query ck-queries', testid: 'ck-queries' }, h('summary', null, c.extent ? 'The three queries behind it' : 'The two queries behind it'));
    const params = (/** @type {Record<string, any>} */ p) => Object.entries(p ?? {}).filter(([k]) => k !== 'limit').map(([k, v]) => `$${k} = ${Array.isArray(v) ? `a list of ${v.length}` : JSON.stringify(v)}`).join(', ');
    let filled = false;
    box.addEventListener('toggle', () => {
      if (filled || !(/** @type {HTMLDetailsElement} */ (box)).open) return;
      filled = true;
      const q = (/** @type {string} */ what, /** @type {any} */ st) => h('div', { class: 'fig-q' }, h('p', { class: 'note small' }, what, params(st.params) ? ` (${params(st.params)})` : ''), cypherBlock(st.text));
      box.append(q('Counts what breaks the rule', c.count), q('Lists the first few, when anything does', c.list), ...(c.extent ? [q('Reads the least and the greatest the store holds', c.extent)] : []));
    });
    return box;
  }

  // ---- 4. every check -------------------------------------------------------------------------------------------

  const filters = { element: /** @type {string} */ (''), kind: '', standing: '', outcome: '' };
  const sel = (/** @type {string} */ id, /** @type {string} */ label, /** @type {keyof typeof filters} */ key) => {
    const s = /** @type {HTMLSelectElement} */ (h('select', { id: `ck-f-${id}`, testid: `ck-filter-${id}`, on: { change: () => { filters[key] = s.value; applyFilters(); } } }));
    return { s, field: h('div', { class: 'ck-filter' }, h('label', { for: `ck-f-${id}`, class: 'field-label' }, label), s) };
  };
  const fElement = sel('element', 'Element', 'element');
  const fKind = sel('kind', 'Kind', 'kind');
  const fStanding = sel('standing', 'What it can show', 'standing');
  const fOutcome = sel('outcome', 'Result', 'outcome');
  const shownLine = h('p', { class: 'note small ck-shown', testid: 'ck-shown', 'aria-live': 'polite' });
  const clearBtn = h('button', { type: 'button', class: 'link small', testid: 'ck-filter-clear', on: { click: () => { Object.assign(filters, { element: '', kind: '', standing: '', outcome: '' }); store.set({ checksFor: null }); drawFilters(); applyFilters(); } } }, 'Show every check');
  const groupsBox = h('div', { class: 'ck-groups', testid: 'ck-groups' });
  const skippedBox = h('div', { class: 'ck-skipped', testid: 'ck-skipped' });
  const allPart = part('all', PARTS[3][1],
    h('p', { class: 'ev-say' }, 'Each check says what it asserts, the part of the document it comes from (it opens in Explore), what it can show and why, the queries behind it, and its result.'),
    h('div', { class: 'ck-filters', role: 'group', 'aria-label': 'Filter the checks' }, fElement.field, fKind.field, fStanding.field, fOutcome.field),
    h('div', { class: 'ck-shown-row' }, shownLine, clearBtn),
    groupsBox, skippedBox);

  /** @param {HTMLSelectElement} s @param {Array<[string, string]>} options @param {string} value */
  const fill = (s, options, value) => { s.replaceChildren(...options.map(([v, t]) => h('option', { value: v }, t))); s.value = value; };
  function drawFilters() {
    const forRef = store.get().checksFor;
    /** @type {Array<[string, string]>} */ const els = [['', `All ${fmt(holderRefs.length)} node and relationship types`], ...holderRefs.map((r) => /** @type {[string, string]} */ ([r, displayName(doc, r)]))];
    if (forRef && !holderRefs.includes(forRef)) els.splice(1, 0, [forRef, displayName(doc, forRef)]);
    fill(fElement.s, els, filters.element);
    fill(fKind.s, [['', 'Every kind'], ...KIND_ORDER.filter((k) => S.checks.some((c) => (c.id.endsWith('#one_of-used') ? 'in-use' : c.kind) === k)).map((k) => /** @type {[string, string]} */ ([k, KIND_WORDS[k].name]))], filters.kind);
    fill(fStanding.s, [['', 'Anything'], ...STANDING_ORDER.map((st) => /** @type {[string, string]} */ ([st, STANDING_WORDS[st].name]))], filters.standing);
    fill(fOutcome.s, [['', 'Any result'], ['held', 'Holds'], ['broken', 'Broken'], ['refused', 'Could not run'], ['pending', 'Not run yet']], filters.outcome);
  }

  /** Each check's row, kept so a batch's results update it in place. @type {Map<string, {li: HTMLElement, mark: HTMLElement, result: HTMLElement, standing: HTMLElement, why: HTMLElement, extent: HTMLElement, examples: HTMLElement}>} */
  const rows = new Map();
  /** Each element's group. @type {Map<string, {box: HTMLDetailsElement, sum: HTMLElement}>} */
  const groups = new Map();
  const byId = new Map(S.checks.map((c) => [c.id, c]));

  function buildRows(/** @type {ReturnType<typeof checksView>} */ v) {
    for (const ref of holderRefs) {
      const sum = h('span', { class: 'ck-group-state' });
      const list = h('ul', { class: 'ck-rows' });
      const box = /** @type {HTMLDetailsElement} */ (h('details', { class: 'ck-group', testid: 'ck-group', dataset: { ref } }, h('summary', null, h('code', null, displayName(doc, ref)), sum), list));
      groups.set(ref, { box, sum });
      groupsBox.append(box);
      for (const r of v.rows.filter((x) => x.holder === ref)) {
        const c = byId.get(r.id);
        const mark = h('span', { class: 'ck-mark', 'aria-hidden': 'true' });
        const result = h('span', { class: 'ck-result-words' });
        const standing = h('span', { class: 'ck-badge' });
        const why = h('p', { class: 'note small ck-why' });
        const extent = h('span', { class: 'ck-extent note small' });
        const examples = h('ul', { class: 'ck-examples', hidden: true });
        const li = h('li', { class: 'ck-row', testid: 'ck-row', dataset: { id: r.id, kind: r.kind } },
          h('div', { class: 'ck-row-main' }, mark, h('span', { class: 'ck-says' }, r.says), h('span', { class: 'sr' }, ': '), result),
          h('div', { class: 'ck-row-meta' }, h('span', { class: 'ck-kind-badge' }, KIND_WORDS[r.kind].name), standing, link(/** @type {string} */ (r.link), r.linkName), extent),
          examples,
          h('details', { class: 'fig-query ck-detail' }, h('summary', null, 'Why, and the queries'), why, queriesOf(c)));
        list.append(li);
        rows.set(r.id, { li, mark, result, standing, why, extent, examples });
      }
    }
    const sk = v.skipped;
    skippedBox.replaceChildren(h('h4', null, `What no check can test (${fmt(sk.length)})`),
      h('ul', { class: 'ck-skip-list' }, sk.map((x) => h('li', null, h('code', null, x.element.startsWith('index:') ? displayName(doc, x.element) : x.name), ` (${x.kind === 'PROPERTY_TYPE' ? 'a property type constraint' : x.kind}): ${x.reason}.`))));
  }

  function updateRows(/** @type {ReturnType<typeof checksView>} */ v) {
    for (const r of v.rows) {
      const el = rows.get(r.id);
      if (!el) continue;
      el.li.dataset.outcome = r.outcome;
      el.li.dataset.standing = r.standing ?? '';
      el.li.dataset.violations = r.violations === null ? '' : String(r.violations);
      el.li.classList.toggle('bad', r.outcome === 'broken' || r.outcome === 'refused');
      const w = rowWords(r);
      el.mark.textContent = w.mark;
      el.mark.className = `ck-mark ${r.outcome === 'held' ? 'ok' : r.outcome === 'pending' ? '' : 'bad'}`;
      el.result.textContent = w.result;
      el.standing.className = `ck-badge ${r.standing ? `ck-b-${r.standing}` : 'ck-b-unknown'}`;
      el.standing.replaceChildren(h('i', { class: `sw ck-s-${r.standing ?? 'unknown'}`, 'aria-hidden': 'true' }), w.badge);
      el.why.textContent = r.why;
      el.extent.textContent = r.extent ? `the store: ${extentWords(r.extent, /year/i.test(r.element))}` : '';
      el.examples.hidden = !r.examples.length;
      el.examples.replaceChildren(...r.examples.map((/** @type {any} */ x) => h('li', { title: x.id ?? '' }, exampleWords(r.kind, x))));
    }
    for (const x of v.byHolder) {
      const g = groups.get(x.ref);
      if (!g) continue;
      const w = groupWords(x);
      g.box.dataset.checks = String(x.checks);
      g.box.dataset.held = String(x.held);
      g.sum.replaceChildren(h('span', { class: 'count' }, w.count),
        w.ran ? h('span', { class: `ck-group-out ${w.state}`, testid: 'ck-group-out' }, w.mark ? h('span', { 'aria-hidden': 'true' }, w.mark) : '', w.words) : h('span', { class: 'note small', testid: 'ck-group-out' }, w.words));
    }
  }

  function applyFilters() {
    const forRef = filters.element;
    const ids = forRef ? new Set(entryChecks(doc, forRef, ctx.checkIds)) : null;
    let shown = 0;
    for (const [id, el] of rows) {
      const d = el.li.dataset;
      const on = (!ids || ids.has(id)) && (!filters.kind || d.kind === filters.kind) && (!filters.standing || d.standing === filters.standing) && (!filters.outcome || d.outcome === filters.outcome);
      el.li.hidden = !on;
      if (on) shown++;
    }
    for (const [ref, g] of groups) {
      const any = [...g.box.querySelectorAll('.ck-row')].some((li) => !(/** @type {HTMLElement} */ (li)).hidden);
      g.box.hidden = !any;
      if (forRef && any) g.box.open = true;
    }
    const any = forRef || filters.kind || filters.standing || filters.outcome;
    shownLine.textContent = any ? `Showing ${fmt(shown)} of ${fmt(total)} checks${forRef ? ` (${displayName(doc, forRef)})` : ''}.` : `All ${fmt(total)} checks, by the node or relationship type they belong to. Open one to read its checks.`;
    shownLine.dataset.shown = String(shown);
    clearBtn.hidden = !any;
  }

  // ---- the view ---------------------------------------------------------------------------------------------------

  root.append(head, specPart, storePart, whatIfPart, allPart);
  buildRows(view0);
  drawFilters();

  function redraw() {
    const v = checksView(doc, store.get().checks.results);
    drawSummary(v);
    updateRows(v);
    applyFilters();
    drawWhatIf();
    root.dataset.state = store.get().checks.state;
    root.dataset.done = String(store.get().checks.done);
  }
  /** The entry whose checks were asked for (an Explore entry's link): filter to it, and show it. */
  let lastFor = /** @type {string | null | undefined} */ (undefined);
  function follow() {
    const f = store.get().checksFor;
    if (f === lastFor) return;
    lastFor = f;
    filters.element = f ?? '';
    drawFilters();
    applyFilters();
    if (f && store.get().view === 'ontology' && store.get().section === 'checks') jump('all');
  }
  store.on(['checks'], () => { redraw(); drawRun(); });
  store.on(['engine', 'progress'], () => drawRun());
  store.on(['checksFor'], () => follow());
  redraw();
  drawRun();

  return {
    show() {
      drawSpec();
      lastFor = undefined;
      follow();
    },
    /** What the section holds, for a browser test: the run's state and which rows are shown. */
    stats() {
      const c = store.get().checks;
      return { state: c.state, done: c.done, total, shown: [...rows].filter(([, el]) => !el.li.hidden).map(([id]) => id), open: [...groups].filter(([, g]) => g.box.open && !g.box.hidden).map(([r]) => r), filters: { ...filters } };
    },
  };
}
