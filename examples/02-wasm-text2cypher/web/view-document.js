// @ts-check
/**
 * view-document.js (NOTES D54 to D56): the Ontology view's Document section, for the reader who wants the
 * artefact itself. Three parts, each a function of web/docforms.js or web/curation.js (the harness,
 * harness/docview.mjs, computes the same words, numbers and files, and harness/drive.mjs compares them):
 *   1. Read the document: the file as YAML and as JSON, as written and in the SDK's own longhand and
 *      shorthand, with a contents list that jumps to a part, a copy button and quiet colouring done by this
 *      page's own scanner. What the SDK really offers is said under it, with this document's numbers;
 *   2. What people added: the schema-only document against the curated one, by kind of addition (how many
 *      there are and where, in both documents, counted by the same code), and one node type or relationship
 *      type at a time with its two versions side by side. It is the difference the two prompts are made of,
 *      and links to "Inside the two prompts";
 *   3. Take it away: five files, each generated from the document by code the harness also runs, and the data
 *      itself as a Relate database file, which the site's build made (web/database.js, NOTES D58): offered only
 *      when the build's manifest says it shipped one, with its size, snapshot, content digest and how to open it.
 * The SDK is loaded when the section is first shown (the forms "as written" need none), and the database's
 * manifest then too.
 *
 *   mount(root, ctx)  ->  {show(), stats()}
 */
import { compareElement, curationView, holderRefs } from './curation.js';
import { databaseWords, openCommands } from './database.js';
import { DOWNLOADS, FORMATS, FORMS, FORM_WORDS, buildDownloads, createForms, formKey, highlight, outline, sdkRewrite, shorthandFolds, textStats } from './docforms.js';
import { fmt, h, plural } from './dom.js';
import { displayName } from './ontology.js';
import { PART_WORDS } from './anatomy.js';
import { openPromptView } from './view-prompt.js';

const PARTS = /** @type {const} */ ([
  ['read', 'Read the document'],
  ['curation', 'What people added'],
  ['take', 'Take it away'],
]);
const FORMAT_WORDS = /** @type {Record<string, string>} */ ({ yaml: 'YAML', json: 'JSON' });
const FORM_NAMES = /** @type {Record<string, string>} */ ({ written: 'As written', longhand: 'Longhand', shorthand: 'Shorthand' });
const NOTHING = 'nothing';

/**
 * @param {HTMLElement} root
 * @param {{store: any, actions: any, doc: any, schemaDoc: any, docText: string, schemaText: string, ogs: () => Promise<any>, documentUrl: string, schemaUrl: string,
 *   questions: any, loadDatabase: () => Promise<{state: 'shipped', manifest: any} | {state: 'absent' | 'error', reason: string}>}} ctx
 */
/** How many lines of a form are drawn at once when it is shown, and how many in each slice after (D54). */
const FIRST_LINES = 240;
const BATCH_LINES = 400;

export function mount(root, ctx) {
  const { store, actions, doc, schemaDoc } = ctx;
  const calm = () => store.get().still || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  /** @type {any} */ let ogs = null;
  /** @type {Promise<any> | null} */ let ogsLoading = null;
  /** The SDK, loaded once; a failure is not kept. */
  const sdk = () => {
    const p = ogsLoading ?? ctx.ogs().then((/** @type {any} */ o) => { ogs = o; return o; });
    if (!ogsLoading) p.catch(() => { ogsLoading = null; });
    ogsLoading = p;
    return p;
  };
  const forms = createForms({ text: ctx.docText, doc, get ogs() { return ogs; } });

  // ---- the frame --------------------------------------------------------------------------------------------

  const head = h('div', { class: 'ck-head dl-head' },
    h('h2', null, 'The document itself'),
    h('p', { class: 'lede' }, 'The whole ontology is one file, an Ontology Graph Spec 1.1 document. Read it as it is written and in the SDK\'s own forms, see what people added to what the database can say about itself, or take it away.'),
    h('nav', { class: 'ev-toc', 'aria-label': 'In this section' }, h('ol', null, PARTS.map(([id, title]) => h('li', null, h('a', { href: `#dl-${id}`, on: { click: (/** @type {Event} */ e) => { e.preventDefault(); jump(id); } } }, title))))));
  /** @param {string} id @param {string} title @param {...any} body */
  const part = (id, title, ...body) => {
    const n = PARTS.findIndex(([p]) => p === id) + 1;
    return h('section', { class: 'ev-section ck-part dl-part', id: `dl-${id}`, testid: `doc-section-${id}`, 'aria-labelledby': `dl-${id}-title`, tabindex: '-1' },
      h('h3', { id: `dl-${id}-title`, class: 'ck-part-title' }, h('span', { class: 'ev-n', 'aria-hidden': 'true' }, String(n)), title), ...body);
  };
  /** @param {string} id */
  function jump(id) {
    const el = /** @type {HTMLElement | null} */ (root.querySelector(`#dl-${id}`));
    if (!el) return;
    el.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
    el.focus({ preventScroll: true });
  }

  // ---- 1. read the document ---------------------------------------------------------------------------------

  let format = /** @type {'yaml' | 'json'} */ ('yaml');
  let form = /** @type {'written' | 'longhand' | 'shorthand'} */ ('written');
  /**
   * Each form once made: its text, its parts, its highlighted pieces, and its lines drawn so far (D54). A form of thousands of lines
   * is drawn a slice at a time: the first FIRST_LINES at once, the rest in BATCH_LINES slices between frames while it is shown, and
   * at once up to a part a jump asks for, so a slow phone answers a switch at once and never stalls for the whole text.
   * @typedef {{el: HTMLElement, lines: HTMLElement[], total: number, pieces: Array<Array<[string | null, string]>>, raw: string[], parts: ReturnType<typeof outline>, text: string, name: string}} Form
   * @type {Map<string, Form>}
   */
  const built = new Map();
  /** @type {ReturnType<typeof setTimeout> | null} */ let drawing = null;
  /** @type {Form | undefined} */ let current;
  let currentPart = /** @type {string | null} */ (null);
  let sdkError = /** @type {string | null} */ (null);
  let jumped = /** @type {string | null} */ (null);

  /** @param {string} name @param {string} label @param {Array<[string, string]>} choices @param {string} testid @param {(v: string) => void} pick */
  const switcher = (name, label, choices, testid, pick) => {
    const box = h('div', { class: 'dl-switch', role: 'group', 'aria-label': label },
      h('span', { class: 'field-label' }, label),
      h('div', { class: 'view-switch' }, choices.map(([v, words]) => h('button', { type: 'button', class: 'vs', 'aria-pressed': 'false', testid: `doc-${name}-${v}`, dataset: { value: v }, on: { click: () => pick(v) } }, words))));
    return box;
  };
  const formatSwitch = switcher('format', 'Format', FORMATS.map((f) => [f, FORMAT_WORDS[f]]), 'format', (v) => { format = /** @type {any} */ (v); draw(); });
  const formSwitch = switcher('form', 'Form', FORMS.map((f) => [f, FORM_NAMES[f]]), 'form', (v) => { form = /** @type {any} */ (v); draw(); });
  const words = h('p', { class: 'dl-words', testid: 'doc-words', 'aria-live': 'polite' });
  const statsLine = h('p', { class: 'note small dl-stats', testid: 'doc-stats' });
  const tocBox = h('nav', { class: 'dl-toc', 'aria-label': 'Parts of the document', testid: 'doc-toc' });
  const reading = h('p', { class: 'dl-reading note small', testid: 'doc-reading', 'aria-live': 'polite' });
  const copyStatus = h('span', { class: 'note small dl-copied', testid: 'doc-copy-status', 'aria-live': 'polite' });
  const copyBtn = h('button', { type: 'button', class: 'dl-copy', testid: 'doc-copy', on: { click: () => copy() } }, 'Copy this text');
  const frame = h('div', { class: 'dl-frame', tabindex: '0', role: 'region', testid: 'doc-frame', 'aria-label': 'The document' });
  const viewer = h('div', { class: 'dl-viewer' },
    tocBox,
    h('div', { class: 'dl-code' }, h('div', { class: 'dl-bar' }, reading, h('span', { class: 'dl-bar-end' }, copyStatus, copyBtn)), frame));
  const offers = h('details', { class: 'dl-offers ev-card', testid: 'doc-sdk-offers' }, h('summary', null, 'What the SDK really offers'), h('div', { class: 'dl-offers-body', testid: 'doc-sdk-body' }, h('p', { class: 'note' }, 'Loading the SDK…')));
  const readPart = part('read', PARTS[0][1],
    h('p', { class: 'ev-say' }, 'Everything the page knows about the model comes from this one file: it builds the store, grounds the prompt and drives the linter. Choose how to see it. The colouring is the page\'s own and only marks keys, strings, numbers and comments.'),
    h('div', { class: 'dl-controls' }, formatSwitch, formSwitch), words, statsLine, viewer, offers);

  /** @param {'yaml' | 'json'} f @param {'written' | 'longhand' | 'shorthand'} fm */
  function make(f, fm) {
    const key = formKey(f, fm);
    let b = built.get(key);
    if (b) return b;
    const text = forms.get(f, fm);
    const pieces = /** @type {Array<Array<[string | null, string]>>} */ (highlight(text, f));
    const el = h('div', { class: 'dl-lines', 'aria-label': `${FORM_WORDS[key].name}, ${plural(pieces.length, 'line')}` });
    b = { el, lines: [], total: pieces.length, pieces, raw: text.split('\n'), parts: outline(text, f, doc), text, name: FORM_WORDS[key].name };
    built.set(key, b);
    return b;
  }

  /** Draw a form's lines up to line `n` (1-based), appended in order (the line numbers are each line's own). @param {Form} b @param {number} n */
  function drawLines(b, n) {
    const to = Math.min(b.total, n);
    if (b.lines.length >= to) return;
    const add = [];
    for (let i = b.lines.length; i < to; i++) {
      const el = h('div', { class: 'dl-l', dataset: { n: String(i + 1) } });
      for (const [cls, t] of b.pieces[i]) el.append(cls ? h('span', { class: `t-${cls}` }, t) : document.createTextNode(t));
      if (!b.pieces[i].length) el.append(document.createTextNode(''));
      // a long line wraps under its own indent: the leading spaces set how far
      el.style.setProperty('--ind', String((b.raw[i].match(/^ */) ?? [''])[0].length));
      add.push(el);
    }
    b.lines.push(...add);
    b.el.append(...add);
    if (b === current) frame.dataset.rendered = b.lines.length >= b.total ? 'all' : String(b.lines.length);
  }

  /** Draw the shown form's remaining lines a slice at a time, between frames, until it is whole or another form is shown. */
  function drawRest() {
    if (drawing) clearTimeout(drawing);
    drawing = null;
    const b = current;
    if (!b || b.lines.length >= b.total) return;
    drawing = setTimeout(() => { drawing = null; if (b !== current) return; drawLines(b, b.lines.length + BATCH_LINES); drawRest(); }, 0);
  }

  function drawControls() {
    for (const b of formatSwitch.querySelectorAll('button')) b.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (b).dataset.value === format));
    for (const b of formSwitch.querySelectorAll('button')) b.setAttribute('aria-pressed', String(/** @type {HTMLElement} */ (b).dataset.value === form));
    for (const b of formSwitch.querySelectorAll('button')) b.classList.toggle('on', /** @type {HTMLElement} */ (b).dataset.value === form);
    for (const b of formatSwitch.querySelectorAll('button')) b.classList.toggle('on', /** @type {HTMLElement} */ (b).dataset.value === format);
  }

  /** The contents list of the shown form: a group per kind of part, each part with its length. */
  function drawToc(/** @type {Form} */ b) {
    /** @type {string[]} */ const groups = [];
    for (const p of b.parts) if (!groups.includes(p.group)) groups.push(p.group);
    const wide = !window.matchMedia('(max-width: 820px)').matches;
    tocBox.replaceChildren(h('details', { class: 'dl-contents', open: wide ? true : null },
      h('summary', null, 'Parts of the document', h('span', { class: 'count' }, String(b.parts.length))),
      groups.map((g) => h('div', { class: 'dl-group' }, h('h4', null, g),
        h('ol', null, b.parts.filter((p) => p.group === g).map((p) => h('li', null, h('button', { type: 'button', class: 'dl-part-link', testid: 'doc-toc-item', 'aria-current': 'false', dataset: { part: p.id, line: String(p.line + 1), lines: String(p.lines) }, on: { click: () => jumpTo(p.id) } },
          h('span', { class: 'dl-part-name' }, p.title), h('span', { class: 'dl-part-len' }, fmt(p.lines))))))))));
  }

  function draw() {
    drawControls();
    const key = formKey(format, form);
    copyStatus.textContent = '';
    if (form !== 'written' && !ogs) {
      words.textContent = `${FORM_WORDS[key].name}: asking the SDK for it…`;
      sdk().then(() => draw(), (e) => {
        sdkError = String(e?.message ?? e).split('\n')[0];
        words.textContent = `The SDK did not load, so the ${FORM_WORDS[key].name} form cannot be made: ${sdkError}`;
        words.classList.add('bad');
      });
      return;
    }
    words.classList.remove('bad');
    const b = make(format, form);
    current = b;
    const st = textStats(b.text);
    words.textContent = FORM_WORDS[key].words;
    statsLine.textContent = `${FORM_WORDS[key].name}: ${plural(st.lines, 'line')}, ${plural(st.bytes, 'byte')}.`;
    statsLine.dataset.lines = String(st.lines);
    statsLine.dataset.bytes = String(st.bytes);
    frame.setAttribute('aria-label', `The document, ${FORM_WORDS[key].name}, ${plural(st.lines, 'line')}`);
    frame.dataset.format = format;
    frame.dataset.form = form;
    frame.dataset.lines = String(st.lines);
    // a form shown again is drawn again from its first slice: putting back thousands of lines at once would stall a slow phone
    if (frame.firstChild !== b.el) { b.el.replaceChildren(); b.lines = []; }
    drawLines(b, FIRST_LINES);
    frame.dataset.rendered = b.lines.length >= b.total ? 'all' : String(b.lines.length);
    frame.replaceChildren(b.el);
    drawRest();
    drawToc(b);
    frame.scrollTop = 0;
    jumped = null;
    track();
  }

  /** The part in view: the last whose first line is at or above the top of the frame; marks it in the contents list and says so. */
  function track() {
    if (!current) return;
    const top = frame.scrollTop + 4;
    let at = current.parts[0];
    for (const p of current.parts) { const l = current.lines[p.line]; if (l && l.offsetTop <= top) at = p; else break; }
    if (!at) return;
    currentPart = at.id;
    for (const b of tocBox.querySelectorAll('.dl-part-link')) b.setAttribute('aria-current', String(/** @type {HTMLElement} */ (b).dataset.part === at.id));
    reading.textContent = `Reading ${at.title}, lines ${fmt(at.line + 1)} to ${fmt(at.line + at.lines)} of ${fmt(current.total)}.`;
    reading.dataset.part = at.id;
  }
  let ticking = false;
  frame.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; track(); }); } });

  /** @param {string} id */
  function jumpTo(id) {
    if (!current) return;
    const p = current.parts.find((x) => x.id === id);
    if (!p) return;
    for (const l of frame.querySelectorAll('.dl-l.hit')) l.classList.remove('hit');
    // the part and a screen beyond it are drawn first, so it lands where it will stay
    drawLines(current, p.line + p.lines + FIRST_LINES);
    const el = current.lines[p.line];
    el.classList.add('hit');
    frame.scrollTo({ top: Math.max(0, el.offsetTop - 2), behavior: 'auto' });
    jumped = id;
    // on a phone the frame may be below the fold of the page
    if (frame.getBoundingClientRect().top < 0 || frame.getBoundingClientRect().top > window.innerHeight * 0.6) frame.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
    track();
  }

  /** Text to the clipboard: true when it got there. @param {string} t */
  async function writeClipboard(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch {
      // no clipboard API (an insecure page, or a refusal): select the text in a field and ask the browser to copy it
      const ta = h('textarea', { 'aria-hidden': 'true', tabindex: '-1', style: 'position:fixed;left:-9999px;top:0' });
      /** @type {HTMLTextAreaElement} */ (ta).value = t;
      document.body.append(ta);
      /** @type {HTMLTextAreaElement} */ (ta).select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch { ok = false; }
      ta.remove();
      return ok;
    }
  }

  async function copy() {
    if (!current) return;
    const t = current.text;
    const ok = await writeClipboard(t);
    copyStatus.textContent = ok ? `Copied ${fmt(textStats(t).lines)} lines.` : 'Could not copy: select the text and copy it yourself.';
    copyStatus.dataset.copied = ok ? String(t.length) : '';
  }

  /** What the SDK offers, with this document's numbers; drawn once the SDK has made its forms. */
  function drawOffers() {
    const longJson = JSON.parse(forms.get('json', 'longhand'));
    const shortJson = JSON.parse(forms.get('json', 'shorthand'));
    const r = sdkRewrite(doc, longJson);
    const f = shorthandFolds(longJson, shortJson);
    const named = f.constraintsKept;
    const dropped = r.dropped.map((d) => `${d.key}: ${d.value.replace(/^"|"$/g, '')} (${fmt(d.n)})`);
    offersBody.replaceChildren(
      h('ul', { class: 'dl-offers-list' },
        h('li', null, h('b', null, 'It reads'), ' YAML or JSON into its model and checks it (the Checks section). The page reads the YAML with js-yaml and hands the SDK the JSON, because the SDK\'s own YAML reader misreads plain YAML, such as a type written LIST<STRING> without quotes.'),
        h('li', { testid: 'doc-sdk-rewrite', dataset: { dropped: String(r.droppedTotal), added: String(r.added.length), changed: String(r.changed.length) } }, h('b', null, 'It writes'), ` the model back as YAML or JSON. That is a rewrite, not a copy: it drops the comments, puts the fields of each element in its own order, and leaves out the values that equal its own defaults, here ${plural(r.droppedTotal, 'value')} (${dropped.join(', ')}). Read back, it says what the file says, value for value: ${plural(r.added.length, 'value')} added, ${plural(r.changed.length, 'value')} changed.`),
        h('li', { testid: 'doc-sdk-folds', dataset: { labels: String(f.labels), flags: String(f.flags), kept: String(named) } }, h('b', null, 'It converts between longhand and shorthand.'), ` Shorthand writes a node's only label as \`label\`, and an unnamed key, unique or required constraint as a flag on its property (key, unique, must_exist). A named constraint stays a constraint. This document names all ${fmt(named)} of its constraints, so its shorthand differs from its longhand in ${plural(f.labels, 'node label')}, and in ${plural(f.flags, 'flag')}. Either form reads back to the other through the SDK.`),
        h('li', null, h('b', null, 'It exports'), ' the model in the Aura Data Importer\'s format, the third file under "Take it away".'),
        h('li', null, h('b', null, 'It does not'), ' write comments or keep the layout of the file: for those, the file as written is the document.')));
  }
  const offersBody = /** @type {HTMLElement} */ (offers.querySelector('.dl-offers-body'));

  // ---- 2. what people added -----------------------------------------------------------------------------------

  const view = curationView(doc, schemaDoc);
  const holderName = (/** @type {string} */ ref) => (ref === 'document' ? 'the document as a whole' : displayName(doc, ref));
  /** A node type or relationship type chip that opens its entry in Explore. @param {string} ref @param {number} [n] */
  const link = (ref, n) => (ref === 'document'
    ? h('span', { class: 'chip type-chip static' }, holderName(ref), n === undefined ? null : h('span', { class: 'chip-n' }, fmt(n)))
    : h('button', { type: 'button', class: 'chip type-chip', dataset: { ref }, on: { click: () => actions.openEntry(ref) } }, holderName(ref), n === undefined ? null : h('span', { class: 'chip-n' }, fmt(n))));

  const insideLink = h('button', { type: 'button', class: 'link', testid: 'doc-inside-prompts', on: { click: () => openPromptView(ctx) } }, 'Inside the two prompts');
  const kinds = h('ul', { class: 'cur-kinds', testid: 'cur-kinds' }, view.map((k) => {
    const layer = k.layer ? /** @type {any} */ (PART_WORDS)[k.layer] : null;
    const where = h('details', { class: 'cur-where' },
      h('summary', null, `Under each node and relationship type`),
      h('div', { class: 'chips', testid: 'cur-holders' }, k.holders.map(([ref, n]) => link(ref, n))));
    return h('li', { class: 'cur-kind', testid: 'cur-kind', dataset: { kind: k.id, schema: String(k.schema), curated: String(k.curated), elements: String(k.elements) } },
      h('div', { class: 'cur-head' },
        h('h4', null, h('i', { class: `cur-sw ${k.layer ? `lay lay-${k.layer}` : 'none'}`, 'aria-hidden': 'true' }), k.name),
        h('div', { class: 'cur-counts', role: 'group', 'aria-label': `${k.name}: how many each document holds` },
          h('span', { class: 'cur-count schema', testid: 'cur-schema' }, h('b', null, fmt(k.schema)), h('span', { class: 'cur-count-who' }, 'schema only')),
          h('span', { class: 'cur-count curated', testid: 'cur-curated' }, h('b', null, fmt(k.curated)), h('span', { class: 'cur-count-who' }, `curated, ${k.unit}`)))),
      h('p', { class: 'cur-what' }, k.what),
      h('p', { class: 'cur-sits', testid: 'cur-sits' }, h('b', null, 'Where: '), k.where, k.detail.length ? h('span', { class: 'note small' }, ` (${k.detail.join('; ')})`) : null),
      k.example ? h('p', { class: 'cur-example note small', testid: 'cur-example' }, h('span', { class: 'kicker' }, 'For example '), k.example) : null,
      h('p', { class: 'cur-layer note small', testid: 'cur-layer', dataset: { layer: k.layer ?? '' } }, k.layer ? `In the grounded prompt, under "${layer?.name}". The schema-only prompt has none of it.` : 'In neither prompt: the page uses it, a model never sees it.'),
      where);
  }));
  const pick = /** @type {HTMLSelectElement} */ (h('select', { id: 'cur-pick', testid: 'cur-pick', 'aria-describedby': 'cur-pick-note' },
    h('optgroup', { label: 'Node types' }, holderRefs(doc).filter((r) => r.startsWith('node:')).map((r) => h('option', { value: r }, holderName(r)))),
    h('optgroup', { label: 'Relationship types' }, holderRefs(doc).filter((r) => r.startsWith('relationship:')).map((r) => h('option', { value: r }, holderName(r))))));
  pick.value = 'node:organization';
  pick.addEventListener('change', () => drawCompare(pick.value));
  const compare = h('div', { class: 'cur-compare', testid: 'cur-compare', 'aria-live': 'polite' });
  const curationPart = part('curation', PARTS[1][1],
    h('p', { class: 'ev-say' }, 'The schema-only document is what the database can tell a model about itself: names, types, keys and indexes, read from the engine\'s catalogue. The curated document is what people wrote on top of that. This is the difference the two prompts are made of: the schema-only prompt holds the first alone, and the grounded prompt adds the kinds below, layer by layer. See each layer, with its size, in ', insideLink, '.'),
    h('p', { class: 'ev-say' }, `Each kind is counted in both documents by the same code, so a zero is a count and not an assumption. The structure is the same in both: all ${fmt(holderRefs(doc).length)} node and relationship types have a twin with the same properties, types, keys and indexes (the comparison below checks it for the type you pick).`),
    kinds,
    h('h4', null, 'One element, both versions'),
    h('div', { class: 'cur-pickrow' }, h('label', { class: 'field-label', for: 'cur-pick' }, 'Node type or relationship type'), pick),
    h('p', { class: 'note small', id: 'cur-pick-note' }, 'What the schema-only document says of it, beside what the curated one says. Nothing means the document holds no word of it.'),
    compare);

  function drawCompare(/** @type {string} */ ref) {
    const c = compareElement(doc, schemaDoc, ref);
    if (!c) { compare.replaceChildren(h('p', { class: 'note bad' }, 'That element is not in the document.')); return; }
    const cell = (/** @type {string | null} */ t, /** @type {string[] | undefined} */ refs, /** @type {boolean} */ curated) => {
      if (refs) return refs.length ? h('div', { class: 'chips' }, refs.map((r) => link(r))) : h('span', { class: 'cur-none' }, NOTHING);
      if (t === null || t === '') return h('span', { class: 'cur-none' }, NOTHING);
      return h('span', { class: curated ? 'cur-text' : 'cur-text schema' }, t);
    };
    const facets = h('table', { class: 'rows cur-cmp', testid: 'cur-facets' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'What the document holds'), h('th', { scope: 'col' }, 'Schema only'), h('th', { scope: 'col' }, 'Curated'))),
      h('tbody', null, c.rows.map((r) => h('tr', { testid: 'cur-facet', dataset: { facet: r.facet, schema: r.schema === null ? '' : '1', curated: ((/** @type {any} */ (r)).refs ? (/** @type {any} */ (r)).refs.length : r.curated === null ? 0 : 1) > 0 ? '1' : '' } },
        h('th', { scope: 'row' }, r.name),
        h('td', { 'data-label': 'Schema only' }, cell(r.schema, undefined, false)),
        h('td', { 'data-label': 'Curated' }, cell(r.curated, /** @type {any} */ (r).refs, true))))));
    const props = h('table', { class: 'rows cur-cmp cur-props', testid: 'cur-props' },
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Property'), h('th', { scope: 'col' }, 'Schema only'), h('th', { scope: 'col' }, 'Curated'))),
      h('tbody', null, c.properties.map((p) => h('tr', { testid: 'cur-prop', dataset: { name: p.name, adds: String(p.adds.length), same: String(p.same) } },
        h('th', { scope: 'row' }, h('span', { class: 'mono cur-pname' }, p.name)),
        h('td', { 'data-label': 'Schema only' }, h('span', { class: 'cur-struct' }, p.schema ? `${p.schema.type}${p.schema.flags ? `, ${p.schema.flags}` : ''}` : NOTHING), h('span', { class: 'cur-none' }, ' and nothing else')),
        h('td', { 'data-label': 'Curated' }, h('span', { class: 'cur-struct' }, `${p.curated.type}${p.curated.flags ? `, ${p.curated.flags}` : ''}`),
          p.adds.length ? h('dl', { class: 'cur-adds' }, p.adds.flatMap((a) => [h('dt', null, a.name), h('dd', null, a.refs ? h('span', { class: 'chips' }, a.refs.map((r) => link(r))) : a.text)])) : h('span', { class: 'cur-none' }, ' and nothing else'))))));
    compare.replaceChildren(
      h('p', { class: 'cur-shared', testid: 'cur-shared' }, h('b', null, `${c.title}: `), 'both documents say ', c.shared.join(' · '), '. ', h('button', { type: 'button', class: 'link', on: { click: () => actions.openEntry(c.ref) } }, 'Open it in Explore')),
      h('div', { class: 'table-wrap tall' }, facets),
      c.properties.length ? h('h4', null, plural(c.properties.length, 'property', 'properties')) : h('p', { class: 'note small' }, 'It has no properties.'),
      // replaceChildren, unlike h(), prints a null as the word "null": an element without properties gets nothing here
      ...(c.properties.length ? [h('div', { class: 'table-wrap tall' }, props)] : []));
    compare.dataset.ref = c.ref;
    pick.value = c.ref;
  }

  // ---- 3. take it away --------------------------------------------------------------------------------------

  const takeList = h('ul', { class: 'dl-items', testid: 'dl-items' });
  const saved = h('p', { class: 'note small dl-saved', testid: 'dl-saved', 'aria-live': 'polite' });
  const dbItem = h('li', { class: 'dl-item dl-db', testid: 'dl-database', dataset: { state: 'loading' } },
    h('div', { class: 'dl-item-main' }, h('h4', null, 'The data as a Relate database'), h('p', { class: 'dl-use note' }, 'Checking what this copy of the page was built with…')));
  const takePart = part('take', PARTS[2][1],
    h('p', { class: 'ev-say' }, 'The first five files are made from the document in this tab, by the code the test harness also runs, so a test compares their bytes with what the code generates; nothing is sent anywhere. The last is the data itself as a Relate database file, made when the site was built.'),
    takeList, saved, h('ul', { class: 'dl-items' }, dbItem));
  /** @type {Map<string, {el: HTMLElement, button: HTMLElement}>} */ const items = new Map();
  /** Draws the list of files; the one that needs the SDK waits for it (a disabled button says so). */
  function drawDownloads() {
    const files = buildDownloads({ text: ctx.docText, doc, ogs, schemaText: ctx.schemaText });
    takeList.replaceChildren();
    items.clear();
    for (const d of DOWNLOADS) {
      const made = files.find((x) => x.id === d.id);
      const lines = made ? textStats(made.text).lines : 0;
      const btn = h('button', { type: 'button', class: 'dl-get', testid: 'dl-get', disabled: made ? null : true, dataset: { file: d.file }, 'aria-describedby': `dl-use-${d.id}`, on: { click: () => save(d.id) } }, made ? 'Download' : 'Loading the SDK…');
      const li = h('li', { class: 'dl-item', testid: 'dl-item', dataset: { id: d.id, file: d.file, bytes: made ? String(made.bytes) : '', lines: made ? String(lines) : '' } },
        h('div', { class: 'dl-item-main' }, h('h4', null, d.title), h('p', { class: 'dl-use', id: `dl-use-${d.id}` }, d.use),
          h('p', { class: 'dl-meta note small' }, h('code', null, d.file), made ? ` · ${plural(made.bytes, 'byte')} · ${plural(lines, 'line')}` : '')),
        btn);
      items.set(d.id, { el: li, button: btn });
      takeList.append(li);
    }
  }
  /** @param {string} id */
  function save(id) {
    const d = buildDownloads({ text: ctx.docText, doc, ogs, schemaText: ctx.schemaText }).find((x) => x.id === id);
    if (!d) return;
    const url = URL.createObjectURL(new Blob([d.text], { type: `${d.type};charset=utf-8` }));
    const a = h('a', { href: url, download: d.file, hidden: true });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    saved.textContent = `Saved ${d.file}: ${plural(d.bytes, 'byte')}.`;
    saved.dataset.file = d.file;
    saved.dataset.bytes = String(d.bytes);
  }

  /**
   * The database file the site's build made (NOTES D58): offered only when the build's manifest says it is there.
   * @param {{state: 'shipped', manifest: any} | {state: 'absent' | 'error', reason: string}} got
   */
  function drawDatabase(got) {
    const title = h('h4', { id: 'dl-db-title' }, 'The data as a Relate database');
    dbItem.dataset.state = got.state;
    if (got.state !== 'shipped') {
      const why = got.state === 'absent'
        ? 'This copy of the page was built without it: the build makes it with Relate\'s Python binding, which was not there. There is nothing to download here.'
        : `The page could not read what this copy was built with (${got.reason}), so it offers no file.`;
      dbItem.replaceChildren(h('div', { class: 'dl-item-main' }, title, h('p', { class: 'dl-use', testid: 'db-absent' }, why)));
      return;
    }
    const m = got.manifest;
    const w = databaseWords(m);
    const status = h('p', { class: 'note small db-copied', 'aria-live': 'polite', testid: 'db-copied' });
    const cmds = openCommands(ctx.questions).map((c) => h('li', { class: 'db-cmd', testid: 'db-cmd', dataset: { id: c.id } },
      h('div', { class: 'db-cmd-line' },
        h('pre', { class: 'db-cmd-text' }, h('code', null, c.text)),
        h('button', { type: 'button', class: 'db-copy', testid: 'db-copy', dataset: { id: c.id }, 'aria-label': `Copy the command ${c.text}`, on: { click: async () => {
          const ok = await writeClipboard(c.text);
          status.textContent = ok ? `Copied: ${c.text}` : 'Could not copy: select the command and copy it yourself.';
          status.dataset.copied = ok ? c.id : '';
        } } }, 'Copy')),
      h('p', { class: 'note small db-does' }, c.does)));
    dbItem.dataset.file = m.file;
    dbItem.dataset.bytes = String(m.bytes);
    dbItem.dataset.digest = m.contentDigest;
    dbItem.replaceChildren(
      h('div', { class: 'dl-item-main' }, title,
        h('p', { class: 'dl-use', id: 'dl-use-database' }, w.use),
        h('dl', { class: 'db-facts', testid: 'db-facts' },
          h('dt', null, 'File'), h('dd', { testid: 'db-size' }, h('code', null, w.file), ` · ${w.size}`),
          h('dt', null, 'Data'), h('dd', { testid: 'db-data' }, `${w.data} `, h('a', { href: m.source.notes, target: '_blank', rel: 'noopener', testid: 'db-source' }, 'How the slice was cut and cleaned (SOURCE.md)'), '.'),
          h('dt', null, 'Content digest'), h('dd', null, h('code', { class: 'db-digest', testid: 'db-digest' }, `sha256 ${w.digest}`), h('span', { class: 'note small db-digest-note' }, w.digestNote)),
          h('dt', null, 'Made'), h('dd', { testid: 'db-made' }, w.made)),
        h('h5', { class: 'db-open' }, 'Open it with the relate command-line tool, version ', m.relate, ' (', h('a', { href: `https://github.com/relatedb/relate/releases/tag/v${m.relate}`, target: '_blank', rel: 'noopener' }, 'its release'), '), in the folder you saved it to'),
        h('ol', { class: 'db-cmds' }, cmds), status),
      h('a', { class: 'dl-get button', href: m.file, download: m.name, testid: 'db-get', 'aria-describedby': 'dl-use-database' }, w.button));
  }

  // ---- the section ------------------------------------------------------------------------------------------

  root.append(head, readPart, curationPart, takePart);
  draw();
  drawDownloads();
  drawCompare('node:organization');
  let started = false;
  return {
    show() {
      if (started) return;
      started = true;
      ctx.loadDatabase().then(drawDatabase, (e) => drawDatabase({ state: 'error', reason: String(e?.message ?? e) }));
      sdk().then(() => { drawOffers(); drawDownloads(); offers.dataset.ready = '1'; }, (e) => {
        sdkError = String(e?.message ?? e).split('\n')[0];
        offersBody.replaceChildren(h('p', { class: 'note bad' }, `The SDK did not load: ${sdkError}. The forms as written and the other downloads work without it.`));
      });
    },
    /** What the section holds, for a browser test. */
    stats() {
      return {
        format, form, lines: current?.total ?? 0, text: current?.text.length ?? 0, parts: current?.parts.length ?? 0, part: currentPart, jumped,
        top: Math.round(frame.scrollTop), rendered: frame.querySelectorAll('.dl-l').length, sdk: !!ogs, error: sdkError, compare: compare.dataset.ref ?? null,
        built: [...built.keys()],
      };
    },
  };
}

