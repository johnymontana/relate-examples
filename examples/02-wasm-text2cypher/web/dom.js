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
