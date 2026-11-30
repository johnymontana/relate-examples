// @ts-check
/**
 * csv.js: a strict RFC 4180 reader for the tables in data/tables/.
 *
 *   parseCsv(text, {lineEnd})   string[][]: one array of cells per record, the header included
 *   CsvError                    {message, record, line}: where the text breaks the format
 *
 * The format (RFC 4180, as the document's custom.relate-examples.loading.csv states it):
 *   - cells are separated by `,` and records end with `lineEnd` ('\n' by default, or '\r\n');
 *     the last record may end without one, and text that ends with lineEnd has no empty last record;
 *   - a cell that starts with `"` is quoted: it runs to the next `"` not doubled, and may hold
 *     commas, line ends and `""` (one `"`); after its closing quote comes `,`, a line end or the end;
 *   - an unquoted cell holds no `"`, and no `\r` when records end with '\n' (so a CRLF file read as
 *     LF is refused, not read with a `\r` on every last cell);
 *   - nothing is trimmed, an empty cell is '', and an empty line is a record of one empty cell.
 * A byte-order mark is the caller's to refuse: it is data here (the loader checks `bom: false`).
 *
 * Imports nothing; runs in Node, a worker and the page.
 */

export class CsvError extends Error {
  /** @param {string} message @param {number} record 1-based, the header is record 1 @param {number} line 1-based */
  constructor(message, record, line) {
    super(`${message} (record ${record}, line ${line})`);
    this.name = 'CsvError';
    this.record = record;
    this.line = line;
  }
}

const QUOTE = 34;
const COMMA = 44;
const LF = 10;
const CR = 13;

/**
 * @param {string} text
 * @param {{lineEnd?: '\n' | '\r\n'}} [opts]
 * @returns {string[][]}
 */
export function parseCsv(text, { lineEnd = '\n' } = {}) {
  if (typeof text !== 'string') throw new TypeError('parseCsv: text must be a string');
  if (lineEnd !== '\n' && lineEnd !== '\r\n') throw new TypeError('parseCsv: lineEnd is "\\n" or "\\r\\n"');
  const crlf = lineEnd === '\r\n';
  /** @type {string[][]} */
  const records = [];
  /** @type {string[]} */
  let record = [];
  let line = 1;
  const n = text.length;
  let i = 0;
  const fail = (/** @type {string} */ m) => { throw new CsvError(m, records.length + 1, line); };
  /** At i: a record end? Returns its length (0 when not one). */
  const endAt = (/** @type {number} */ j) => {
    const c = text.charCodeAt(j);
    if (!crlf) return c === LF ? 1 : 0;
    if (c === CR && text.charCodeAt(j + 1) === LF) return 2;
    if (c === LF) fail('a line end without its \\r');
    return 0;
  };
  if (n === 0) return records;
  for (;;) {
    // one cell, starting at i
    if (text.charCodeAt(i) === QUOTE) {
      let out = '';
      let from = i + 1;
      for (;;) {
        const q = text.indexOf('"', from);
        if (q < 0) fail('a quoted cell is not closed');
        const chunk = text.slice(from, q);
        for (let k = chunk.indexOf('\n'); k >= 0; k = chunk.indexOf('\n', k + 1)) line++;
        out += chunk;
        if (text.charCodeAt(q + 1) === QUOTE) {
          out += '"';
          from = q + 2;
        } else {
          i = q + 1;
          break;
        }
      }
      record.push(out);
      if (i < n && text.charCodeAt(i) !== COMMA && !endAt(i)) fail('text after a closing quote');
    } else {
      let j = i;
      for (; j < n; j++) {
        const c = text.charCodeAt(j);
        if (c === COMMA || c === LF || (crlf && c === CR && text.charCodeAt(j + 1) === LF)) break;
        if (c === QUOTE) fail('a quote inside an unquoted cell');
        if (c === CR) fail('a \\r outside a quoted cell');
      }
      record.push(text.slice(i, j));
      i = j;
    }
    // what ends the cell: a comma, a record end, or the end of the text
    if (i >= n) {
      records.push(record);
      return records;
    }
    if (text.charCodeAt(i) === COMMA) {
      i++;
      if (i >= n) {
        record.push('');
        records.push(record);
        return records;
      }
      continue;
    }
    const e = endAt(i);
    if (!e) fail('a cell does not end');
    records.push(record);
    record = [];
    i += e;
    line++;
    if (i >= n) return records;
  }
}
