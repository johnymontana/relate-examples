#!/usr/bin/env node
// @ts-check
/**
 * harness/lint.mjs: the checks on a generated query (web/lint.js) and the comparison of two
 * (web/compare.js), against the companies document and its store on Relate's WASM build. From the
 * example's directory:
 *
 *   node harness/lint.mjs [--out DIR]          writes DIR/lint.txt (default: out/)
 *
 *   1. fixtures (harness/lint-fixtures.mjs LINT): per rule, queries that must be flagged and queries
 *      that must not, each with the findings it gets
 *   2. Relate's EXPLAIN as a finding (SYNTAX), and every cookbook query of the document: none may be
 *      flagged, and each must be planned by the engine
 *   3. comparison fixtures (COMPARE): both queries run on the store, the differences compareRuns reports
 * A fixture that does not get what it expects, or a cookbook query that is flagged, prints `PIN: ...`
 * on stderr, and the run exits 1 after writing the report. Nothing in the report depends on the run.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { compareRuns } from '../web/compare.js';
import { analyse, engineFinding, lint, RULES } from '../web/lint.js';
import { buildStore, EX, openDocument, RELATE } from './companies.mjs';
import { COMPARE, LINT, SYNTAX } from './lint-fixtures.mjs';

let out = path.join(EX, 'out');
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--out') out = path.resolve(process.argv[++i]);
  else throw new Error(`lint.mjs: unknown argument ${process.argv[i]}\nusage: node harness/lint.mjs [--out DIR]`);
}

let failed = false;
/** @param {string} what */
const pin = (what) => {
  failed = true;
  process.stderr.write(`PIN: ${what}\n`);
};
/** @param {string} q */
const indent = (q) => q.split('\n').map((l) => `    | ${l}`).join('\n');
/** @param {{rule: string, at: {line: number, column: number, text: string}, message: string, element: string | null, related: string[]}} f */
const show = (f) => `    ${f.rule} at ${f.at.line}:${f.at.column}${f.at.text && f.at.text.length < 40 ? ` \`${f.at.text.replace(/\s+/g, ' ')}\`` : ''}: ${f.message}${f.element ? ` [${f.element}${f.related.length ? ` + ${f.related.join(', ')}` : ''}]` : ''}`;

const { doc, file } = openDocument();
const own = doc.extensions?.custom?.['relate-examples'] ?? {};
const L = [`# The query checks against ${path.relative(EX, file)} (harness/lint.mjs, Relate ${RELATE} WASM)`, ''];

// ---- 1. the rules, fixture by fixture ------------------------------------------------------------------

L.push('## Fixtures', '');
/** @type {Map<string, {flagged: number, clean: number}>} */
const perRule = new Map(Object.keys(RULES).map((r) => [r, { flagged: 0, clean: 0 }]));
for (const f of LINT) {
  const found = lint(f.query, doc);
  const got = found.map((x) => x.rule).sort();
  const want = [...f.expect].sort();
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) pin(`lint fixture ${f.id}: expected [${want.join(', ')}], got [${got.join(', ')}]`);
  const row = perRule.get(f.rule);
  if (!row) pin(`lint fixture ${f.id}: unknown rule ${f.rule}`);
  else if (want.length) row.flagged++;
  else row.clean++;
  L.push(`### ${f.id} (${f.rule}; ${want.length ? `flagged: ${want.join(', ')}` : 'clean'}) ${ok ? 'ok' : 'FAILED'}`, indent(f.query), ...found.map(show), '');
}

// ---- 2. the engine, and the cookbook ---------------------------------------------------------------------

const store = await buildStore(doc, file);
const raw = (/** @type {string} */ s) => store.db.execute(s, null);

L.push('## What a property is attributed to', '');
// a property a written label declares belongs to that label, not also to the role it carries (Investor)
for (const [query, want] of /** @type {Array<[string, string[]]>} */ ([
  ['MATCH (p:Person) RETURN p.uri AS u', ['property:person.uri']],
  ['MATCH (i:Investor:Person) RETURN i.name AS n', ['property:person.name']],
  ['MATCH (i:Investor) RETURN i.uri AS u', ['property:investor.uri']],
])) {
  const got = analyse(query, doc).usage.properties;
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) pin(`attribution of ${query}: expected ${want.join(', ')}, got ${got.join(', ')}`);
  L.push(`${query} -> ${got.join(', ')} ${ok ? 'ok' : 'FAILED'}`);
}
L.push('');

L.push('## Relate\'s EXPLAIN as a finding', '');
for (const f of SYNTAX) {
  const found = await engineFinding(f.query, raw);
  const ok = (found === null) === f.ok;
  if (!ok) pin(`syntax fixture ${f.id}: expected ${f.ok ? 'a plan' : 'an error'}, got ${found ? found.message : 'a plan'}`);
  L.push(`### ${f.id} (${f.ok ? 'plans' : 'refused'}) ${ok ? 'ok' : 'FAILED'}`, indent(f.query), ...(found ? [show(found)] : []), '');
}

L.push('## The document\'s cookbook', '');
/** @type {string[]} */
const flaggedCookbook = [];
for (const q of own.cookbook ?? []) {
  const found = lint(q.cypher, doc);
  const engine = await engineFinding(q.cypher, raw);
  const all = engine ? [...found, engine] : found;
  if (all.length) {
    flaggedCookbook.push(q.id);
    pin(`cookbook query ${q.id} is flagged: ${all.map((x) => `${x.rule}: ${x.message}`).join('; ')}`);
  }
  L.push(`${q.id}: ${all.length ? 'FLAGGED' : 'clean'}`, ...all.map(show));
}
L.push('');

// ---- 3. the comparison -----------------------------------------------------------------------------------

/** @param {string} cypher */
async function runOn(cypher) {
  const findings = lint(cypher, doc);
  const syntax = await engineFinding(cypher, raw);
  if (syntax) return { cypher, findings: [...findings, syntax], result: { error: syntax.message, rows: /** @type {any[]} */ ([]) } };
  try {
    const env = JSON.parse(raw(cypher));
    if (env.error) return { cypher, findings, result: { error: String(env.error).split('\n')[0], rows: [] } };
    return { cypher, findings, result: { error: null, columns: env.columns ?? [], rows: env.rows ?? [] } };
  } catch (e) {
    return { cypher, findings, result: { error: String(/** @type {any} */ (e)?.message ?? e).split('\n')[0], rows: [] } };
  }
}

L.push('## Comparison', '');
for (const f of COMPARE) {
  const schema = await runOn(f.schema);
  const grounded = await runOn(f.grounded);
  const diffs = compareRuns({ schema, grounded }, doc);
  const kinds = diffs.map((d) => d.kind);
  const ok = JSON.stringify(kinds) === JSON.stringify(f.expect);
  if (!ok) pin(`compare fixture ${f.id}: expected [${f.expect.join(', ')}], got [${kinds.join(', ')}]`);
  for (const d of diffs) if (!d.element && d.kind !== 'outcome' && d.kind !== 'columns') pin(`compare fixture ${f.id}: a ${d.kind} difference carries no element`);
  const n = (/** @type {any} */ s) => (s.result.error ? `failed (${s.result.error.split(':')[0]})` : `${s.result.rows.length} ${s.result.rows.length === 1 ? 'row' : 'rows'}`);
  L.push(`### ${f.id}: ${f.question} ${ok ? 'ok' : 'FAILED'}`,
    '  schema only:', indent(f.schema), `    -> ${n(schema)}; findings: ${schema.findings.length ? schema.findings.map((x) => x.rule).join(', ') : 'none'}`,
    '  grounded:', indent(f.grounded), `    -> ${n(grounded)}; findings: ${grounded.findings.length ? grounded.findings.map((x) => x.rule).join(', ') : 'none'}`,
    '  differences:', ...(diffs.length ? diffs.map((d) => `    ${d.kind}: ${d.message} [${d.element ?? 'no element'}${d.elements.length > 1 ? `; ${d.elements.join(', ')}` : ''}]`) : ['    none']), '');
}
store.free();

// ---- the summary ------------------------------------------------------------------------------------------

const table = ['## Rules', '', 'rule                   flagged  clean  checks'];
for (const [rule, c] of perRule) {
  if (rule === 'syntax') continue;
  if (!c.flagged || !c.clean) pin(`rule ${rule} has ${c.flagged} fixtures that must be flagged and ${c.clean} that must not`);
  table.push(`${rule.padEnd(22)} ${String(c.flagged).padStart(7)}  ${String(c.clean).padStart(5)}  ${RULES[/** @type {keyof typeof RULES} */ (rule)]}`);
}
table.push(`syntax                 ${String(SYNTAX.filter((s) => !s.ok).length).padStart(7)}  ${String(SYNTAX.filter((s) => s.ok).length).padStart(5)}  ${RULES.syntax}`);
table.push('', `cookbook queries: ${(own.cookbook ?? []).length}, flagged: ${flaggedCookbook.length ? flaggedCookbook.join(', ') : 'none'}`, '');
L.splice(2, 0, ...table);

fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'lint.txt'), `${L.join('\n')}\n`);
process.exit(failed ? 1 : 0);
