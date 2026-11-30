// @ts-check
/**
 * dom.js: the page's small DOM vocabulary, shared by every view: building elements, numbers and
 * sizes in words, a Cypher query drawn with its lint findings marked in place, a result value in
 * web/engine.js's transfer form, a result table, and a modal dialog. No state of its own.
 *
 *   h(tag, attrs?, ...children)     an element; attrs: class, text, testid (data-testid), on (events),
 *                                   dataset, and any other attribute
 *   fmt(n), plural(n, one, many?), tokens(n)
 *   cypherBlock(text, findings?, {onFinding?})   <pre class="cypher"> with marks at each finding's `at`
 *   valueNode(v, type?)             one value: null, numbers, text (long text clipped, with "more"),
 *                                   dates, points, vectors and texts as the engine sends them, nodes,
 *                                   relationships, lists and maps
 *   resultTable(columns, rows, columnTypes?)
 *   passageLayout(columns, rows, columnTypes?), passageFields(layout, row, ...), passageList(...)
 *                                   rows that carry a long text (a news chunk), drawn to be read:
 *                                   title, date, the other columns, an excerpt that opens (D31)
 *   excerpt(text, max?), dateWords(v)
 *   openDialog({title, body, testid?})
 */

/** @typedef {Record<string, any>} Attrs */

/**
 * @param {string} tag @param {Attrs | null} [attrs] @param {...(Node | string | number | null | undefined | false | Array<Node | string | null | undefined | false>)} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs = null, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else if (k === 'text') el.textContent = String(v);
    else if (k === 'testid') el.dataset.testid = String(v);
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, /** @type {any} */ (fn));
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

/** @param {HTMLElement} el @param {any[]} children */
function append(el, children) {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
}

const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
/** @param {number} n */
export const fmt = (n) => NUM.format(n);
/** @param {number} n @param {string} one @param {string} [many] */
export const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
/** A token estimate in words: "about 4,900 tokens". @param {number} n */
export const tokens = (n) => `about ${fmt(Math.round(n / 100) * 100 || n)} tokens`;

// ---- Cypher, with findings ------------------------------------------------------------------------

const KEYWORDS = new Set(('MATCH OPTIONAL WHERE RETURN WITH ORDER BY LIMIT SKIP AS AND OR XOR NOT IN DISTINCT CALL UNION ALL UNWIND '
  + 'SEARCH VECTOR FULLTEXT INDEX FOR SCORE CASE WHEN THEN ELSE END EXISTS IS NULL TRUE FALSE DESC ASC DESCENDING ASCENDING '
  + 'CONTAINS STARTS ENDS YIELD CREATE MERGE SET DELETE DETACH REMOVE LOAD CSV FROM EXPLAIN PROFILE SHOW').split(' '));
const TOKEN = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(\$[A-Za-z_][A-Za-z0-9_]*)|(:\s*`[^`]+`|:[A-Za-z_][A-Za-z0-9_]*)|(\b\d+(?:\.\d+)?(?:e[-+]?\d+)?\b)|([A-Za-z_][A-Za-z0-9_]*)/gi;

/** Token classes over the text: [{start, end, cls}] for every highlighted token. @param {string} text */
function highlight(text) {
  /** @type {Array<{start: number, end: number, cls: string}>} */ const out = [];
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    let cls = '';
    if (m[1]) cls = 'c-comment';
    else if (m[2]) cls = 'c-string';
    else if (m[3]) cls = 'c-param';
    else if (m[4]) cls = 'c-label';
    else if (m[5]) cls = 'c-number';
    else if (m[6] && KEYWORDS.has(m[6].toUpperCase())) cls = 'c-keyword';
    if (cls) out.push({ start, end, cls });
  }
  return out;
}

/**
 * A query, highlighted, with each lint finding's place marked (`at.start`..`at.end`, offsets in the
 * text as written: web/lint.js). Overlapping findings share the first one's mark. Each mark carries
 * its finding's message as its title and its number, which the list under the query repeats.
 * @param {string} text @param {Array<{rule: string, message: string, at?: {start: number, end: number} | null}>} [findings]
 * @returns {HTMLElement}
 */
export function cypherBlock(text, findings = []) {
  const pre = h('pre', { class: 'cypher' });
  const code = h('code');
  pre.append(code);
  /** @type {Array<{start: number, end: number, n: number, f: any}>} */ const marks = [];
  findings.forEach((f, i) => {
    const at = f.at;
    if (!at || !(at.end > at.start) || at.start < 0 || at.end > text.length) return;
    if (marks.some((m) => at.start < m.end && at.end > m.start)) return;
    marks.push({ start: at.start, end: at.end, n: i + 1, f });
  });
  marks.sort((a, b) => a.start - b.start);
  const toks = highlight(text);
  const cuts = new Set([0, text.length]);
  for (const t of toks) { cuts.add(t.start); cuts.add(t.end); }
  for (const m of marks) { cuts.add(m.start); cuts.add(m.end); }
  const points = [...cuts].sort((a, b) => a - b);
  /** @type {HTMLElement | null} */ let open = null;
  /** @type {any} */ let openMark = null;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const piece = text.slice(a, b);
    const tok = toks.find((t) => t.start <= a && t.end >= b);
    const node = tok ? h('span', { class: tok.cls }, piece) : document.createTextNode(piece);
    const mark = marks.find((m) => m.start <= a && m.end >= b) ?? null;
    if (mark && mark !== openMark) {
      open = h('mark', { class: `finding r-${mark.f.rule}`, title: mark.f.message, 'data-n': String(mark.n), dataset: { rule: mark.f.rule } });
      code.append(open);
      openMark = mark;
    } else if (!mark) { open = null; openMark = null; }
    (open ?? code).append(node);
  }
  return pre;
}

// ---- values ---------------------------------------------------------------------------------------

/** Longest text shown whole in a cell; longer is clipped with a way to see it. */
export const CLIP = 140;

/** @param {string} text @param {string} [note] */
function clipped(text, note) {
  if (text.length <= CLIP && !note) return h('span', { class: 'v-str' }, text);
  const short = text.length > CLIP ? `${text.slice(0, CLIP).trimEnd()}…` : text;
  const span = h('span', { class: 'v-str clip' }, short);
  const btn = h('button', { type: 'button', class: 'link more', 'aria-expanded': 'false' }, 'more');
  btn.addEventListener('click', () => {
    const open = btn.getAttribute('aria-expanded') === 'true';
    span.textContent = open ? short : text;
    btn.textContent = open ? 'more' : 'less';
    btn.setAttribute('aria-expanded', String(!open));
  });
  const wrap = h('span', { class: 'v-long' }, span, text.length > CLIP ? ' ' : null, text.length > CLIP ? btn : null);
  if (note) wrap.append(h('span', { class: 'v-note' }, ` ${note}`));
  return wrap;
}

/** A name-like property of a node, for its chip. @param {Record<string, any>} p */
const nameOf = (p) => {
  for (const k of ['name', 'title', 'formType', 'code', 'id', 'uri']) if (typeof p?.[k] === 'string') return p[k];
  return null;
};

/**
 * One value of a result row, in web/engine.js's transfer form.
 * @param {any} v @param {string | null} [type] the column's type (P35)
 * @returns {Node}
 */
export function valueNode(v, type = null) {
  if (v === null || v === undefined) return h('span', { class: 'v-null' }, 'null');
  if (typeof v === 'boolean') return h('span', { class: 'v-bool' }, String(v));
  if (typeof v === 'number') return h('span', { class: 'v-num' }, Number.isInteger(v) && Math.abs(v) < 10000 ? String(v) : fmt(v));
  if (typeof v === 'string') {
    if (type === 'DATE' || type === 'DATETIME' || type === 'TIME' || type === 'DURATION') return h('span', { class: 'v-date' }, v);
    return clipped(v);
  }
  if (Array.isArray(v)) {
    const box = h('span', { class: 'v-list' });
    const shown = v.slice(0, 12);
    shown.forEach((x, i) => { if (i) box.append(h('span', { class: 'v-sep' }, ', ')); box.append(valueNode(x)); });
    if (v.length > shown.length) box.append(h('span', { class: 'v-note' }, ` +${fmt(v.length - shown.length)} more`));
    if (!v.length) box.append(h('span', { class: 'v-null' }, '[]'));
    return box;
  }
  if (typeof v === 'object') {
    if (v.kind === 'text') return clipped(String(v.head ?? ''), `(first ${fmt(String(v.head ?? '').length)} of ${fmt(v.length)} characters)`);
    if (v.kind === 'vector') return h('span', { class: 'v-vec', title: `a ${v.dim}-dimensional ${v.type} vector; only its first coordinates are sent to the page` },
      `vector(${v.dim}) [${(v.head ?? []).join(', ')}, …]`);
    if (v.kind === 'node') {
      const name = nameOf(v.properties ?? {});
      return h('span', { class: 'v-node', title: JSON.stringify(v.properties ?? {}).slice(0, 600) },
        h('span', { class: 'v-lab' }, (v.labels ?? []).map((/** @type {string} */ l) => `:${l}`).join('')), name ? ` ${name}` : '');
    }
    if (v.kind === 'relationship') return h('span', { class: 'v-rel', title: JSON.stringify(v.properties ?? {}).slice(0, 600) }, `[:${v.type ?? '?'}]`);
    if (typeof v.latitude === 'number' && typeof v.longitude === 'number') return h('span', { class: 'v-point' }, `point(${v.latitude.toFixed(4)}, ${v.longitude.toFixed(4)})`);
    if (typeof v.x === 'number' && typeof v.y === 'number' && 'srid' in v) return h('span', { class: 'v-point' }, `point(${v.x}, ${v.y})`);
    const box = h('span', { class: 'v-map' }, '{');
    Object.entries(v).slice(0, 12).forEach(([k, x], i) => { if (i) box.append(', '); box.append(h('span', { class: 'v-key' }, `${k}: `), valueNode(x)); });
    box.append('}');
    return box;
  }
  return document.createTextNode(String(v));
}

/**
 * @param {string[]} columns @param {Array<Record<string, any>>} rows @param {string[]} [columnTypes]
 * @param {{testid?: string}} [opts]
 */
export function resultTable(columns, rows, columnTypes = [], { testid } = {}) {
  const table = h('table', { class: 'rows', testid });
  const head = h('tr');
  columns.forEach((c, i) => head.append(h('th', { scope: 'col', title: columnTypes[i] ?? '' }, c, columnTypes[i] ? h('span', { class: 'th-type' }, columnTypes[i].toLowerCase()) : null)));
  table.append(h('thead', null, head));
  const body = h('tbody');
  for (const r of rows) {
    const tr = h('tr');
    columns.forEach((c, i) => {
      const t = columnTypes[i] ?? null;
      tr.append(h('td', { class: t === 'INTEGER' || t === 'FLOAT' ? 'num' : null }, valueNode(r?.[c], t)));
    });
    body.append(tr);
  }
  table.append(body);
  return h('div', { class: 'table-wrap' }, table);
}

// ---- passages: rows that carry a long text (a news chunk) ----------------------------------------

/** A text this long, in any row, makes its column a passage: the rows are drawn as passages, not a table. */
export const PASSAGE_CHARS = 240;
/** How much of a passage is shown at first: an excerpt that ends at a sentence where it can. */
export const EXCERPT_CHARS = 320;

/** The text of a value, when it is one (a long text arrives as its head: P35). @param {any} v */
const textOf = (v) => (typeof v === 'string' ? v : v && typeof v === 'object' && v.kind === 'text' ? String(v.head ?? '') : null);

/**
 * The start of a passage, cut at the end of a sentence (or a line) between half of `max` and `max`,
 * else at a word: {text, cut, sentence}, `sentence` true when the cut falls at a sentence's end. Line
 * breaks are kept; runs of spaces are not.
 * @param {string} text @param {number} [max]
 */
export function excerpt(text, max = EXCERPT_CHARS) {
  const t = String(text).replace(/[ \t]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
  if (t.length <= max) return { text: t, cut: false, sentence: true };
  const head = t.slice(0, max + 1);
  let at = -1;
  for (const m of head.matchAll(/[.!?…]["”’)]?(?=\s)|\n/g)) if ((m.index ?? 0) >= max / 2 && (m.index ?? 0) < max) at = (m.index ?? 0) + (m[0] === '\n' ? 0 : m[0].length);
  const sentence = at >= 0;
  if (at < 0) at = Math.max(head.lastIndexOf(' ', max), max / 2);
  return { text: t.slice(0, at).trimEnd(), cut: true, sentence };
}

/** A datetime or date in words ("3 March 2025"), or null when it is not one. @param {any} v */
export function dateWords(v) {
  const m = typeof v === 'string' ? /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(v) : null;
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * How a result's columns read as passages, or null when none is a passage: the passage column (the
 * first whose text runs past PASSAGE_CHARS in some row), the title (a column named for a title or
 * an article, holding text), the date (a DATE or DATETIME column, or one named for a date), and the
 * rest, shown beside them.
 * @param {string[]} columns @param {Array<Record<string, any>>} rows @param {string[]} [columnTypes]
 * @returns {{passage: string, title: string | null, date: string | null, rest: string[]} | null}
 */
export function passageLayout(columns, rows, columnTypes = []) {
  const passage = columns.find((c) => rows.some((r) => { const t = textOf(r?.[c]); return t !== null && (t.length > PASSAGE_CHARS || typeof r?.[c] === 'object'); }));
  if (!passage) return null;
  const others = columns.filter((c) => c !== passage);
  const isText = (/** @type {string} */ c) => rows.every((r) => r?.[c] === null || r?.[c] === undefined || typeof r[c] === 'string');
  const title = others.find((c) => /title|headline/i.test(c) && isText(c)) ?? others.find((c) => /^(article|news|story)/i.test(c) && isText(c)) ?? null;
  const date = others.find((c) => c !== title && ['DATE', 'DATETIME'].includes(columnTypes[columns.indexOf(c)] ?? '')) ?? others.find((c) => c !== title && /date|published|when/i.test(c) && rows.every((r) => r?.[c] == null || dateWords(r[c]) !== null)) ?? null;
  return { passage, title, date, rest: others.filter((c) => c !== title && c !== date) };
}

/**
 * The words one row shows as a passage, field by field, as passageList draws them (the browser test
 * computes them too): [{col, role, text}], `text` being what the field reads at first.
 * @param {ReturnType<typeof passageLayout>} layout @param {Record<string, any>} row
 * @param {string[]} columns @param {string[]} [columnTypes]
 * @returns {Array<{col: string, role: 'title' | 'date' | 'meta' | 'passage', text: string, full?: string, cut?: boolean}>}
 */
export function passageFields(layout, row, columns, columnTypes = []) {
  if (!layout) return [];
  /** @type {Array<{col: string, role: 'title' | 'date' | 'meta' | 'passage', text: string, full?: string, cut?: boolean}>} */ const out = [];
  if (layout.title) out.push({ col: layout.title, role: 'title', text: row?.[layout.title] == null ? 'untitled' : String(row[layout.title]) });
  if (layout.date) out.push({ col: layout.date, role: 'date', text: dateWords(row?.[layout.date]) ?? (row?.[layout.date] == null ? 'no date' : String(row[layout.date])) });
  for (const c of layout.rest) {
    const v = row?.[c];
    const type = columnTypes[columns.indexOf(c)] ?? null;
    const shown = v === null || v === undefined ? 'null' : typeof v === 'number' ? (type === 'FLOAT' || !Number.isInteger(v) ? v.toFixed(3) : fmt(v)) : typeof v === 'string' ? v : JSON.stringify(v);
    out.push({ col: c, role: 'meta', text: `${c}: ${shown}` });
  }
  const v = row?.[layout.passage];
  const full = textOf(v) ?? (v == null ? '' : String(v));
  const ex = excerpt(full);
  const more = typeof v === 'object' && v?.kind === 'text';
  // an excerpt cut in a sentence ends with "…"; one cut at a sentence's end needs none (the link says there is more)
  out.push({ col: layout.passage, role: 'passage', text: (ex.cut && !ex.sentence) || (more && !ex.cut) ? `${ex.text}…` : ex.text, full: full.replace(/[ \t]+/g, ' ').trim(), cut: ex.cut || more });
  return out;
}

/**
 * Rows that carry a passage, drawn to be read: per row, the title and date when the query returned
 * them, the other columns as small labelled values, and an excerpt of the passage that opens to the
 * whole text. A link switches to the plain table and back.
 * @param {string[]} columns @param {Array<Record<string, any>>} rows @param {string[]} columnTypes
 * @param {NonNullable<ReturnType<typeof passageLayout>>} layout @param {{testid?: string}} [opts]
 */
export function passageList(columns, rows, columnTypes, layout, { testid } = {}) {
  const list = h('ol', { class: 'passages', testid });
  rows.forEach((row, i) => {
    const fields = passageFields(layout, row, columns, columnTypes);
    const head = h('div', { class: 'p-head' });
    const meta = h('div', { class: 'p-meta' });
    const item = h('li', { class: 'passage', testid: 'news-item', dataset: { row: String(i) } });
    for (const f of fields) {
      if (f.role === 'title') head.append(h('span', { class: 'p-title', dataset: { col: f.col } }, f.text));
      else if (f.role === 'date') head.append(h('span', { class: 'p-date', dataset: { col: f.col } }, f.text));
      else if (f.role === 'meta') meta.append(h('span', { class: 'p-field', dataset: { col: f.col } }, f.text));
      else {
        const p = h('p', { class: 'p-text', dataset: { col: f.col } }, f.text);
        const body = h('div', { class: 'p-body' }, p);
        if (f.cut) {
          const btn = h('button', { type: 'button', class: 'link more', 'aria-expanded': 'false' }, 'Read the whole passage');
          btn.addEventListener('click', () => {
            const open = btn.getAttribute('aria-expanded') === 'true';
            p.textContent = open ? f.text : String(f.full);
            btn.textContent = open ? 'Read the whole passage' : 'Show less';
            btn.setAttribute('aria-expanded', String(!open));
          });
          body.append(btn);
        }
        // the passage comes last among the fields, so the title, date and labels are in by now
        item.append(...[head, meta].filter((x) => x.childElementCount), body);
      }
    }
    list.append(item);
  });
  return list;
}

/**
 * A modal dialog (the platform's <dialog>: Escape closes it, focus stays inside), removed when closed.
 * @param {{title: string, body: Node | Node[], testid?: string, wide?: boolean}} o
 */
export function openDialog({ title, body, testid, wide = false }) {
  const close = h('button', { type: 'button', class: 'icon close', 'aria-label': 'Close' }, '×');
  const dlg = /** @type {HTMLDialogElement} */ (h('dialog', { class: `dialog${wide ? ' wide' : ''}`, testid, 'aria-label': title },
    h('div', { class: 'dialog-head' }, h('h2', null, title), close),
    h('div', { class: 'dialog-body' }, ...(Array.isArray(body) ? body : [body]))));
  close.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}
