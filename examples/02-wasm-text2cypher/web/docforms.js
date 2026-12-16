// @ts-check
/**
 * docforms.js (NOTES D54, D55): the Ontology view's Document section without a DOM, for the page and the Node
 * harness (harness/docview.mjs), so a test can compare what a visitor reads and downloads with what this
 * module computes.
 *
 *   FORMATS, FORMS, formKey(format, form), FORM_WORDS    the six ways the document is shown, and what each is
 *   createForms({text, doc, ogs})   {get(format, form), needsSdk(format, form)}: the document's text in a form.
 *                                   "As written" is the file (YAML) or that content as JSON (converted here, no
 *                                   SDK); "longhand" and "shorthand" are the SDK's own rewrite of the model
 *                                   (lib/ogs.mjs encode), in YAML or JSON
 *   sdkRewrite(doc, sdkDoc)         what the SDK's rewrite left out, put in or changed, value for value
 *   shorthandFolds(longDoc, shortDoc)   what the SDK's shorthand folded: node labels, constraints into flags
 *   textStats(text)                 {lines, bytes, chars}
 *   highlight(text, format)         the text as lines of [class, text] pieces: key, str, num, com or null (plain),
 *                                   done here, by this module's own scanner
 *   outline(text, format, doc)      the document's parts, each with the line it starts at and its length in lines
 *   DOWNLOADS, buildDownloads({text, doc, ogs, schemaText})   the files the section offers, each generated from
 *                                   the document by this code; relateSchemaScript(doc) is the Relate one
 *   countKeys(value)                the mapping keys in a value (the test's reference for the highlighter)
 *
 * Imports ddl.js and nothing else; no DOM.
 */
import { schemaLines, storeSchema } from './ddl.js';

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

export const FORMATS = Object.freeze(/** @type {const} */ (['yaml', 'json']));
export const FORMS = Object.freeze(/** @type {const} */ (['written', 'longhand', 'shorthand']));
/** @param {string} format @param {string} form */
export const formKey = (format, form) => `${format}/${form}`;

/** What each way of showing the document is, in a sentence a reader can use. */
export const FORM_WORDS = Object.freeze(/** @type {Record<string, {name: string, words: string}>} */ ({
  'yaml/written': { name: 'YAML as written', words: 'The file itself, with its comments and its layout: the document as its authors wrote it, and the form the page reads.' },
  'json/written': { name: 'JSON as written', words: 'The same content as JSON. The page converts it, with no help from the SDK: the comments are left out and nothing else changes.' },
  'yaml/longhand': { name: 'YAML, longhand', words: 'The SDK\'s own YAML for the document, every constraint spelled out as an entry of constraints. The SDK writes it from its model, so it is a rewrite, not a copy of the file.' },
  'yaml/shorthand': { name: 'YAML, shorthand', words: 'The SDK\'s YAML with its shorthand applied: an unnamed key, unique or required constraint becomes a flag on its property, and a node whose only label is its identifier gets a single `label`.' },
  'json/longhand': { name: 'JSON, longhand', words: 'The SDK\'s own JSON for the document, every constraint spelled out. Written from its model, so a rewrite, not a copy of the file.' },
  'json/shorthand': { name: 'JSON, shorthand', words: 'The SDK\'s JSON with its shorthand applied: an unnamed key, unique or required constraint becomes a flag on its property, and a node whose only label is its identifier gets a single `label`.' },
}));

/** @param {string} text */
export function textStats(text) {
  const lines = text.endsWith('\n') ? text.split('\n').length - 1 : text.split('\n').length;
  return { lines, bytes: new TextEncoder().encode(text).length, chars: text.length };
}

// ---- the forms ---------------------------------------------------------------------------------------

/**
 * The document's text in each form, made once. `o.ogs` is lib/ogs.mjs createOgs(...), read when a form needs
 * it; without it only the forms "as written" can be made (needsSdk says which need it).
 * @param {{text: string, doc: Record<string, any>, ogs?: any}} o
 */
export function createForms(o) {
  const { text, doc } = o;
  /** @type {Map<string, string>} */ const made = new Map();
  /** @param {string} _format @param {string} form */
  const needsSdk = (_format, form) => form !== 'written';
  return {
    needsSdk,
    /** @param {'yaml' | 'json'} format @param {'written' | 'longhand' | 'shorthand'} form @returns {string} */
    get(format, form) {
      const key = formKey(format, form);
      const had = made.get(key);
      if (had !== undefined) return had;
      /** @type {string} */ let t;
      if (form === 'written') t = format === 'yaml' ? text : `${JSON.stringify(doc, null, 2)}\n`;
      else {
        // read when it is needed: a page passes an object whose `ogs` appears once the SDK has loaded
        if (!o.ogs) throw new Error(`the ${format} ${form} form needs the SDK`);
        t = String(o.ogs.encode(doc, format, { form }));
        if (!t.endsWith('\n')) t += '\n';
      }
      made.set(key, t);
      return t;
    },
  };
}

/** A value with its mapping keys sorted, as text. @param {unknown} v @returns {string} */
export function canon(v) {
  return Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(/** @type {any} */ (v)[k])}`).join(',')}}` : JSON.stringify(v);
}

/**
 * What the SDK's rewrite (its longhand JSON, read back) did to the document, value for value: the values
 * it left out (grouped by key and value), those it put in and those it changed.
 * @param {Record<string, any>} doc @param {Record<string, any>} sdkDoc
 * @returns {{dropped: Array<{key: string, value: string, n: number}>, droppedTotal: number, added: string[], changed: string[]}}
 */
export function sdkRewrite(doc, sdkDoc) {
  /** @type {Map<string, number>} */ const dropped = new Map();
  /** @type {string[]} */ const added = [];
  /** @type {string[]} */ const changed = [];
  /** @param {any} a @param {any} b @param {string} p */
  const walk = (a, b, p) => {
    const isMap = (/** @type {any} */ x) => x && typeof x === 'object' && !Array.isArray(x);
    if (isMap(a) && isMap(b)) {
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
        if (!(k in b)) { const id = `${k}\0${JSON.stringify(a[k])}`; dropped.set(id, (dropped.get(id) ?? 0) + 1); }
        else if (!(k in a)) added.push(`${p}/${k}`);
        else walk(a[k], b[k], `${p}/${k}`);
      }
    } else if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) a.forEach((x, i) => walk(x, b[i], `${p}/${i}`));
    else if (canon(a) !== canon(b)) changed.push(p);
  };
  walk(doc, sdkDoc, '');
  const list = [...dropped].map(([id, n]) => { const [key, value] = id.split('\0'); return { key, value, n }; }).sort((x, y) => y.n - x.n || (x.key < y.key ? -1 : 1));
  return { dropped: list, droppedTotal: list.reduce((s, x) => s + x.n, 0), added, changed };
}

/**
 * What the SDK's shorthand folded, read from its two JSON documents: node types that now carry a single
 * `label`, properties that now carry key, unique or must_exist flags, and the constraints that left the
 * `constraints` maps for them.
 * @param {Record<string, any>} longDoc @param {Record<string, any>} shortDoc
 */
export function shorthandFolds(longDoc, shortDoc) {
  const count = (/** @type {Record<string, any>} */ d) => {
    let labels = 0; let flags = 0; let constraints = 0;
    for (const holder of [...Object.values(map(d.nodes)), ...Object.values(map(d.relationships))]) {
      if (typeof holder.label === 'string') labels++;
      for (const p of Object.values(map(holder.properties))) for (const f of ['key', 'unique', 'must_exist']) if (p[f]) flags++;
      constraints += Object.keys(map(holder.constraints)).length;
    }
    return { labels, flags, constraints };
  };
  const a = count(longDoc);
  const b = count(shortDoc);
  return { labels: b.labels - a.labels, flags: b.flags - a.flags, constraintsLeft: a.constraints - b.constraints, constraintsKept: b.constraints };
}

// ---- highlighting ------------------------------------------------------------------------------------

/** @typedef {[string | null, string]} Piece  a class (key, str, num, com) or null for plain text, and its text */

/**
 * One line's pieces. `inFlow` is false for a line's start; a double-quoted string is a key when a colon
 * follows it, in YAML flow maps and in JSON alike; a bare word is a key when a colon and a space (or the end
 * of the line) follow it; a number or true, false, null standing alone is `num`; in YAML a `#` after a space
 * starts a comment, and a single-quoted string is a string.
 * @param {string} line @param {'yaml' | 'json'} format @returns {Piece[]}
 */
function scan(line, format) {
  /** @type {Piece[]} */ const out = [];
  let plain = '';
  const flush = () => { if (plain) { out.push([null, plain]); plain = ''; } };
  const n = line.length;
  let i = 0;
  const wordStart = (/** @type {number} */ k) => k === 0 || /[\s[{,:(-]/.test(line[k - 1]);
  while (i < n) {
    const c = line[i];
    if (c === '"' || (format === 'yaml' && c === "'")) {
      let j = i + 1;
      while (j < n) {
        if (line[j] === '\\' && c === '"') j += 2;
        else if (line[j] === c) { if (c === "'" && line[j + 1] === "'") j += 2; else break; } else j++;
      }
      const end = Math.min(j + 1, n);
      let k = end;
      while (k < n && line[k] === ' ') k++;
      flush();
      out.push([line[k] === ':' && (k + 1 >= n || line[k + 1] === ' ') ? 'key' : 'str', line.slice(i, end)]);
      i = end;
    } else if (format === 'yaml' && c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      flush();
      out.push(['com', line.slice(i)]);
      i = n;
    } else if (/[A-Za-z0-9_$.\-+/@]/.test(c) && wordStart(i)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_$.\-+/@]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (line[j] === ':' && (j + 1 >= n || line[j + 1] === ' ')) { flush(); out.push(['key', word]); } else if (/^(?:-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null|~)$/.test(word)) { flush(); out.push(['num', word]); } else plain += word;
      i = j;
    } else { plain += c; i++; }
  }
  flush();
  return out;
}

/** A YAML line that opens with a plain key, which may hold spaces (`Series A: …`): its indent, a dash or two, the key. */
const PLAIN_KEY = /^(\s*(?:- )*)([^\s#"'[\]{},:-][^#"[\]{}:]*?)(?=:(?:\s|$))/;

/** @param {string} line @returns {Piece[]} */
function yamlLine(line) {
  const m = PLAIN_KEY.exec(line);
  if (!m) return scan(line, 'yaml');
  /** @type {Piece[]} */ const out = [];
  if (m[1]) out.push([null, m[1]]);
  out.push(['key', m[2]]);
  out.push(...scan(line.slice(m[0].length), 'yaml'));
  return out;
}

/**
 * A YAML line's plain scalar value (`name: Companies`, `- Investor`) is a string too: it is split off the plain
 * piece that holds it when nothing but a comment follows.
 * @param {Piece[]} pieces @returns {Piece[]}
 */
function plainStrings(pieces) {
  const last = pieces.length - 1;
  /** @type {Piece[]} */ const out = [];
  pieces.forEach((p, j) => {
    const [cls, t] = p;
    const tail = j === last || pieces[j + 1][0] === 'com';
    if (cls !== null || !tail) { out.push(p); return; }
    let m;
    if (j > 0 && pieces[j - 1][0] === 'key') {
      m = /^(:\s+)([^\s[{>|&*!%@`'"#].*?)(\s*)$/.exec(t);
    } else if (j === 0) {
      m = /^(\s*(?:- )+)([^\s[{>|&*!%@`'"#].*?)(\s*)$/.exec(t);
    }
    if (!m) { out.push(p); return; }
    out.push([null, m[1]], ['str', m[2]]);
    if (m[3]) out.push([null, m[3]]);
  });
  return out;
}

/**
 * The text as lines of pieces. YAML block scalars (`key: >-`, `|`) are strings, whole lines of them; a line that
 * starts with # is a comment. Joined again, a line's pieces are the line, character for character.
 * @param {string} text @param {'yaml' | 'json'} format @returns {Piece[][]}
 */
export function highlight(text, format) {
  const lines = text.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  /** @type {Piece[][]} */ const out = [];
  /** the column the key of a block scalar starts at, while its body runs */
  let block = -1;
  for (const line of lines) {
    if (block >= 0) {
      const indent = line.length - line.trimStart().length;
      if (line.trim() === '' || indent > block) { out.push(line === '' ? [] : [['str', line]]); continue; }
      block = -1;
    }
    if (format === 'yaml' && /^\s*#/.test(line)) { out.push([['com', line]]); continue; }
    const pieces = format === 'yaml' ? plainStrings(yamlLine(line)) : scan(line, format);
    if (format === 'yaml') {
      const m = /^(\s*(?:- )*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s#"'[\]{},:][^#"'[\]{}:]*?):\s+[>|][-+]?\d*\s*(?:#.*)?$/.exec(line);
      if (m) block = m[1].length;
    }
    out.push(pieces);
  }
  return out;
}

/** The mapping keys in a value, all the way down. @param {unknown} v @returns {number} */
export function countKeys(v) {
  if (Array.isArray(v)) return v.reduce((s, x) => s + countKeys(x), 0);
  if (v && typeof v === 'object') return Object.entries(v).reduce((s, [, x]) => s + 1 + countKeys(x), 0);
  return 0;
}

// ---- the parts of the document ---------------------------------------------------------------------------

/** The names of the repository's own extension keys, in words. */
const CUSTOM_PARTS = Object.freeze(/** @type {Record<string, string>} */ ({
  loading: 'Loading settings', guidance: 'Rules for a query writer', vocabulary: 'Vocabularies', ranges: 'Ranges', cookbook: 'Worked examples',
}));
const OWN = 'relate-examples';

/**
 * The parts a reader can jump to, with the path of keys each starts at.
 * @param {Record<string, any>} doc @returns {Array<{id: string, group: string, title: string, path: string[]}>}
 */
export function partsOf(doc) {
  /** @type {Array<{id: string, group: string, title: string, path: string[]}>} */ const out = [];
  out.push({ id: 'identity', group: 'The document', title: 'Identity and description', path: ['schema'] });
  for (const [id, n] of Object.entries(map(doc.nodes))) out.push({ id: `node:${id}`, group: 'Node types', title: `:${n.label ?? n.labels?.identifier ?? id}`, path: ['nodes', id] });
  for (const [id, r] of Object.entries(map(doc.relationships))) out.push({ id: `relationship:${id}`, group: 'Relationship types', title: `:${r.type ?? id}`, path: ['relationships', id] });
  const ext = map(doc.extensions);
  if (ext.data_source_tables) out.push({ id: 'tables', group: 'Extensions', title: 'Tables', path: ['extensions', 'data_source_tables'] });
  if (ext.data_source_mappings) out.push({ id: 'mappings', group: 'Extensions', title: 'Mappings', path: ['extensions', 'data_source_mappings'] });
  const own = map(map(ext.custom)[OWN]);
  for (const k of Object.keys(own)) out.push({ id: `custom:${k}`, group: 'Extensions', title: CUSTOM_PARTS[k] ?? k, path: ['extensions', 'custom', OWN, k] });
  return out;
}

/**
 * Where each key path starts, for paths up to six keys deep: line numbers (0-based) by `a/b/c`. Both forms
 * are indentation-shaped (YAML block style, pretty JSON), so a stack of indents gives each key its path; the
 * body of a YAML block scalar is skipped, because prose in it may look like a key.
 * @param {string} text @param {'yaml' | 'json'} format @returns {Map<string, number>}
 */
export function locate(text, format) {
  const lines = text.split('\n');
  /** @type {Map<string, number>} */ const at = new Map();
  /** @type {Array<{indent: number, key: string}>} */ const stack = [];
  let block = -1;
  const KEY = format === 'json' ? /^(\s*)"((?:[^"\\]|\\.)*)":/ : /^(\s*)(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s#"'[\]{},:\-][^#"[\]{}:]*?)):(?:\s|$)/;
  lines.forEach((line, i) => {
    if (block >= 0) {
      const indent = line.length - line.trimStart().length;
      if (line.trim() === '' || indent > block) return;
      block = -1;
    }
    if (format === 'yaml' && /^\s*#/.test(line)) return;
    const m = KEY.exec(line);
    if (!m) return;
    const key = format === 'json' ? JSON.parse(`"${m[2]}"`) : m[2] !== undefined ? JSON.parse(`"${m[2]}"`) : (m[3] ?? m[4]);
    const indent = m[1].length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    stack.push({ indent, key });
    if (stack.length <= 6) { const p = stack.map((s) => s.key).join('/'); if (!at.has(p)) at.set(p, i); }
    if (format === 'yaml' && /:\s+[>|][-+]?\d*\s*(?:#.*)?$/.test(line)) block = indent;
  });
  return at;
}

/**
 * The parts of the document located in a text: each with the line it starts at (0-based) and the number of
 * lines it runs to the next part (the last runs to the end).
 * @param {string} text @param {'yaml' | 'json'} format @param {Record<string, any>} doc
 * @returns {Array<{id: string, group: string, title: string, line: number, lines: number}>}
 */
export function outline(text, format, doc) {
  const at = locate(text, format);
  const total = textStats(text).lines;
  const found = partsOf(doc).map((p) => ({ ...p, line: at.get(p.path.join('/')) })).filter((p) => p.line !== undefined);
  // the document's first lines (comments and the schema key) belong to Identity: it starts at the first line
  if (found.length && found[0].id === 'identity') found[0].line = 0;
  const sorted = [...found].sort((a, b) => /** @type {number} */ (a.line) - /** @type {number} */ (b.line));
  return found.map((p) => {
    const next = sorted.find((q) => /** @type {number} */ (q.line) > /** @type {number} */ (p.line));
    return { id: p.id, group: p.group, title: p.title, line: /** @type {number} */ (p.line), lines: (next ? /** @type {number} */ (next.line) : total) - /** @type {number} */ (p.line) };
  });
}

// ---- the downloads ----------------------------------------------------------------------------------

/**
 * The Relate script the store is built with: the graph type, then the constraints and the indexes, each
 * statement ending in a semicolon, under comments (web/ddl.js schemaLines, which harness/store.mjs writes its
 * ddl.cypher from too; P40). Run on an empty Relate 1.7.0 database, it gives the same graph type.
 * @param {Record<string, any>} doc
 */
export function relateSchemaScript(doc) {
  return `${[
    '// The Relate graph type, constraints and indexes of the companies store, as web/ddl.js derives them from the curated document (data/companies.ontology.yaml).',
    '// The page builds its store with these statements, in this order. Run the script on an empty Relate 1.7.0 database: relate query -d companies.rl < companies.relate-schema.cypher',
    ...schemaLines(storeSchema(doc)),
  ].join('\n')}\n`;
}

/** The files the section offers: what each is, and what it is for. */
export const DOWNLOADS = Object.freeze([
  { id: 'yaml', file: 'companies.ontology.yaml', type: 'text/yaml', title: 'The document as YAML',
    use: 'The curated document exactly as it is written, comments included. The one to read, edit or keep in version control.' },
  { id: 'json', file: 'companies.ontology.json', type: 'application/json', title: 'The document as JSON',
    use: 'The same content as JSON, for a tool that reads JSON. The page converts it from the YAML; the comments are lost and nothing else.' },
  { id: 'aura', file: 'companies.aura-data-importer.json', type: 'application/json', title: 'The model in the Aura Data Importer\'s format',
    use: 'The shape of the model, its constraints and indexes and how the tables map to it, as the Ontology Graph Spec SDK exports it for Neo4j\'s Aura Data Importer. It leaves out the rules, worked examples, vocabulary notes, ranges and display settings, which that format has no place for.' },
  { id: 'relate', file: 'companies.relate-schema.cypher', type: 'text/plain', title: 'The Relate graph type, constraints and indexes',
    use: 'The statements this page builds its store with. Run them on an empty Relate database to get a store of the same shape, ready to load the data into.' },
  { id: 'schema', file: 'companies.schema.json', type: 'application/json', title: 'The schema-only document',
    use: 'What the database can say about itself: names, types, keys and indexes, and nothing of what they mean. The same document the schema-only prompt is made from.' },
]);

/**
 * Every download, generated: its text and its size in bytes. The Aura file needs the SDK (`ogs`); the others
 * do not, and are made without it when `ogs` is absent (that one is then left out).
 * @param {{text: string, doc: Record<string, any>, ogs?: any, schemaText: string}} o
 * @returns {Array<typeof DOWNLOADS[number] & {text: string, bytes: number}>}
 */
export function buildDownloads({ text, doc, ogs, schemaText }) {
  const enc = new TextEncoder();
  /** @type {Array<typeof DOWNLOADS[number] & {text: string, bytes: number}>} */ const out = [];
  for (const d of DOWNLOADS) {
    let t;
    if (d.id === 'yaml') t = text;
    else if (d.id === 'json') t = `${JSON.stringify(doc, null, 2)}\n`;
    else if (d.id === 'aura') { if (!ogs) continue; t = ogs.exportAs(doc, 'data_model', '3.0.0'); if (!t.endsWith('\n')) t += '\n'; }
    else if (d.id === 'relate') t = relateSchemaScript(doc);
    else t = schemaText;
    out.push({ ...d, text: t, bytes: enc.encode(t).length });
  }
  return out;
}
