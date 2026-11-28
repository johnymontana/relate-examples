#!/usr/bin/env node
// @ts-check
/**
 * harness/checks.mjs --out <dir>: the Ontology view's Checks section, without a browser (NOTES D50 to
 * D53). Writes <dir>/checks.txt (byte-stable; run.sh diffs it) and <dir>/checks.json (every number,
 * verdict and word the section shows, for harness/drive.mjs to compare the page with; not diffed).
 * Run after harness/store-checks.mjs, whose <dir>/store-checks.json is the reference.
 *
 *   1. the document against the specification: each SDK validation set the run uses (web/checks.js
 *      SPEC_SETS, the rules each holds read from the SDK), on the curated document and on the schema-only
 *      one (data/companies.schema.json), with what the comparison found; then a broken copy of the curated
 *      document, so every issue is shown linked to the element it is about (web/checks.js issueRef)
 *   2. the store against the document, through web/engine.js `checks` on a MessageChannel, as the page's
 *      worker serves it, batch by batch (web/checks.js runInBatches): a batch asked while the store loads
 *      waits for it; every result equal to what harness/store-checks.mjs found running web/conformance.js
 *      directly (violations, refusals, extents); nothing refused by the guard and nothing written; the
 *      requests the op refuses
 *   3. what the section shows (web/checks.js checksView): the totals, by standing, by kind, by element;
 *      every range and count with its standing and why; what each Explore entry says it has; every check's
 *      link opening an entry
 *   4. what a broken rule looks like: the three what-if rules (web/checks.js WHAT_IF), each on this store,
 *      each with violations and the first of them
 * A check that fails prints `PIN: checks: ...` on stderr and the run exits 1, after writing the files.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { KIND_WORDS, STANDING_WORDS, WHAT_IF, brokenWords, checksView, exampleWords, entryChecks, extentWords, holderOf, issueRef, linkOf, rulesOf, runInBatches, specReport, suite, whatIfExtent, whatIfs } from '../web/checks.js';
import { attach, createEngine } from '../web/engine.js';
import { createEngineClient } from '../web/engine-client.js';
import { counts as countsOf, displayName, entryOf, index } from '../web/ontology.js';
import { EX, RELATE, SCHEMA_DOCUMENT, ogs, openDocument, sdk } from './companies.mjs';

const arg = (/** @type {string} */ name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const out = arg('--out');
if (!out) { console.error('usage: checks.mjs --out <dir>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

let failed = false;
/** @param {string} what */
const pin = (what) => { failed = true; process.stderr.write(`PIN: checks: ${what}\n`); };
/** @param {boolean} ok @param {string} what */
const expect = (ok, what) => { if (!ok) pin(what); return ok ? 'yes' : 'NO'; };
/** JSON with object keys sorted. @param {unknown} v @returns {string} */
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : v && typeof v === 'object' ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(/** @type {any} */ (v)[k])}`).join(',')}}` : JSON.stringify(v));

process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
const { doc } = openDocument();
const schemaDoc = JSON.parse(fs.readFileSync(SCHEMA_DOCUMENT, 'utf8'));
const embeddings = JSON.parse(fs.readFileSync(path.join(EX, 'data/embeddings.json'), 'utf8'));
const readFile = async (/** @type {string} */ b, /** @type {string} */ name) => { const x = fs.readFileSync(path.join(b, name)); return new Uint8Array(x.buffer, x.byteOffset, x.byteLength); };
const rowCounts = countsOf(doc, JSON.parse(fs.readFileSync(path.join(EX, 'data/tables/manifest.json'), 'utf8')));
const reference = JSON.parse(fs.readFileSync(path.join(out, 'store-checks.json'), 'utf8')).results;

const L = ['# The Ontology view\'s Checks section (harness/checks.mjs)', ''];
/** @type {Record<string, any>} */ const json = {};

// ---- 1. the document against the specification ---------------------------------------------------------------

const DOCUMENTS = [{ id: 'curated', name: 'The curated document', doc }, { id: 'schema', name: 'The schema-only document', doc: schemaDoc }];
{
  const rules = rulesOf(sdk);
  const rep = specReport({ validate: ogs.validate, rules, documents: DOCUMENTS });
  json.spec = rep;
  L.push(`## The documents against the specification (the Ontology Graph Spec SDK ${ogs.sdkVersion}, web/checks.js specReport)`, '');
  for (const s of rep.sets) {
    L.push(`${s.set.padEnd(17)} ${String(s.rules.length).padStart(2)} rules  ${s.results.map((r) => `${r.id}: ${r.vacuous ? 'nothing to check' : `${r.issues.length} issues`}`).join('  ')}`);
    L.push(`    ${s.about}`);
    L.push(`    the rules: ${s.rules.join(', ')}`);
    if (!s.rules.length) pin(`the SDK names no rule in ${s.set}`);
  }
  L.push('', 'what the comparison found:', ...rep.findings.map((f) => `  ${f}`));
  // the harness's own gates agree: document.txt and introspect.txt find no issue in either
  L.push(`both documents have no issue in any set, as document.txt and introspect.txt pin: ${expect(rep.documents.every((d) => d.issues === 0), 'a document has an SDK issue')}`);

  // a broken copy: every issue is shown with the element it is about
  const broken = structuredClone(doc);
  broken.nodes.organization.aliases = [...(broken.nodes.organization.aliases ?? []), 'company', 'company'];
  broken.relationships['has-ceo'].from = { ...broken.relationships['has-ceo'].from, min_count: 3, max_count: 1 };
  broken.nodes.person.constraints['bogus'] = { type: 'UNIQUE', properties: ['nope'], name: 'bogus' };
  delete broken.nodes.city.properties.name.name;
  const b = specReport({ validate: ogs.validate, rules, documents: [{ id: 'broken', name: 'A broken copy', doc: broken }, DOCUMENTS[1]] });
  const issues = b.documents[0].sets.flatMap((/** @type {any} */ s) => s.issues.map((/** @type {any} */ i) => ({ set: s.set, ...i })));
  L.push('', `a copy of the curated document broken in four places (two aliases repeated, end counts that cannot both hold, a constraint on no property, a property with no name): ${issues.length} issues, each with the entry it opens`);
  for (const i of issues) L.push(`  ${i.set} ${i.code} at ${i.path}: ${i.ref ?? 'the document'}${i.ref ? ` (opens ${entryOf(broken, i.ref)})` : ''}`);
  L.push(`every issue names an element that opens an entry: ${expect(issues.length >= 4 && issues.every((/** @type {any} */ i) => i.ref && entryOf(broken, i.ref)), 'an SDK issue opens no entry')}`);
  L.push(`issueRef reads a path to an index and to the document as a whole: ${expect(issueRef(doc, '/nodes/organization/extensions/indexes/organization-name-fulltext/properties/0') === 'index:organization.organization-name-fulltext' && issueRef(doc, '/schema') === null && issueRef(doc, '/relationships/has-ceo/properties/x') === 'relationship:has-ceo', 'issueRef misreads a path')}`);
  json.brokenIssues = issues;
}

// ---- 2. the store against the document, through the engine ---------------------------------------------------

const S = suite(doc);
const ids = S.checks.map((c) => c.id);
const engine = createEngine({ loadGlue: () => rw.loadNode(RELATE), readFile });
const { port1, port2 } = new MessageChannel();
attach(/** @type {any} */ (port1), engine);
const client = createEngineClient({ spawn: () => /** @type {any} */ (port2), timeoutMs: Number(process.env.EX02_HARNESS_TIMEOUT_MS ?? 600000) });
await client.call('init');
const building = client.call('build', { doc, embeddings, base: `${path.join(EX, 'data')}${path.sep}` });
// a batch sent while the store loads waits for the whole store
const early = client.call('checks', { ids: ids.slice(0, 1) });
await building;
const earlyResult = (await early).results[0];
const call = (/** @type {string} */ op, /** @type {any} */ a) => client.call(op, a);
let batches = 0;
const { results } = await runInBatches(call, ids, { onResults: () => { batches++; } });
L.push('', '## The store against the document (web/engine.js `checks`, batch by batch, as the page runs them)', '');
L.push(`${ids.length} checks (${S.checks.length - S.checks.filter((c) => c.id.endsWith('#one_of-used')).length} rules of web/conformance.js plan and ${S.checks.filter((c) => c.id.endsWith('#one_of-used')).length} of coverage), run in ${batches} batches of at most 12; ${S.skipped.length} things the document says that no check can test`);
L.push(`a batch asked while the store was loading waited for it, and its result is the one a later run gives: ${expect(canon(earlyResult) === canon(results[ids[0]]), 'a check asked early answered differently')}`);
{
  const byId = new Map(reference.map((/** @type {any} */ r) => [r.id, r]));
  const differ = ids.filter((id) => { const a = results[id]; const r = byId.get(id); return !r || canon({ v: a?.violations, e: a?.error, x: a?.extent ?? null }) !== canon({ v: r.violations, e: r.error, x: r.extent ?? null }); });
  L.push(`every result through the engine (its guard and its transfer form) equals harness/store-checks.mjs's, run on its own store with web/conformance.js directly (${byId.size} results): ${expect(!differ.length && byId.size === ids.length, `results differ from store-checks.json: ${differ.slice(0, 3).join(', ')}`)}`);
  const refused = ids.filter((id) => results[id]?.error);
  L.push(`none refused by the guard or the engine: ${expect(!refused.length, `refused: ${refused.slice(0, 3).map((id) => `${id} (${results[id].error})`).join(', ')}`)}`);
  const st = await client.call('status');
  L.push(`the store was never written to, so never built again: ${st.data.rebuilds} rebuilds, generation ${st.data.generation} ${expect(st.data.rebuilds === 0 && st.data.generation === 1, 'a check wrote to the store')}`);
}
for (const [args, want] of /** @type {Array<[any, string]>} */ ([[{}, 'bad-request'], [{ ids: ['nosuch#type'] }, 'bad-request'], [{ ids: [] }, 'bad-request'], [{ ids: [ids[0]], whatIf: ['one-ceo'] }, 'bad-request'], [{ whatIf: ['nosuch'] }, 'bad-request'], [{ ids: [ids[0]], examples: 99 }, 'bad-request']])) {
  let got = 'answered';
  try { await client.call('checks', args); } catch (e) { got = /** @type {any} */ (e).category; }
  L.push(`checks ${JSON.stringify(args)}: ${got === 'answered' ? 'answered' : `fails, ${got}`} ${expect(got === want, `checks ${JSON.stringify(args)}: ${got}`)}`);
}

// ---- 3. what the section shows -------------------------------------------------------------------------------

const view = checksView(doc, results);
json.view = view;
{
  const t = view.total;
  L.push('', '## What the section shows (web/checks.js checksView)', '');
  L.push(...view.summary.map((s) => `"${s}"`));
  L.push(`totals: ${t.checks} checks, ${t.held} hold, ${t.broken} broken, ${t.refused} refused, ${t.pending} not run; ${t.enforced} enforced, ${t.tests} tests, ${t.describes} describe the slice`);
  L.push(`  the same totals as store-checks.txt (its plan and its one_of lists): ${expect(t.checks === reference.length && t.held === reference.filter((/** @type {any} */ r) => r.violations === 0).length, 'the totals differ from store-checks')}`);
  L.push(`  every check has one standing and every standing is counted once: ${expect(t.enforced + t.tests + t.describes === t.checks, 'a check has no standing')}`);
  L.push('', 'by kind (checks, hold; enforced, tests, describes):');
  for (const k of view.byKind) L.push(`  ${k.name.padEnd(22)} ${String(k.checks).padStart(3)} ${String(k.held).padStart(3)}   ${String(k.enforced).padStart(3)} ${String(k.tests).padStart(3)} ${String(k.describes).padStart(3)}   ${k.about}`);
  L.push(`  the kinds add up to the total: ${expect(view.byKind.reduce((s, k) => s + k.checks, 0) === t.checks, 'the kinds do not add up')}`);
  L.push('', 'by element (checks, hold; enforced, tests, describes):');
  for (const h of view.byHolder) L.push(`  ${h.name.padEnd(22)} ${String(h.checks).padStart(3)} ${String(h.held).padStart(3)}   ${String(h.enforced).padStart(3)} ${String(h.tests).padStart(3)} ${String(h.describes).padStart(3)}`);
  L.push(`  every check belongs to one node or relationship type, and the types add up to the total: ${expect(view.rows.every((r) => r.holder) && view.byHolder.reduce((s, h) => s + h.checks, 0) === t.checks, 'a check belongs to no element')}`);
  const dead = view.rows.filter((r) => !r.link || !entryOf(doc, r.link));
  L.push(`  every check's link opens an Explore entry: ${expect(!dead.length, `a check's link opens nothing: ${dead.slice(0, 3).map((r) => r.id).join(', ')}`)}`);
  L.push('', 'what each standing means:', ...Object.values(STANDING_WORDS).map((s) => `  ${s.name}: ${s.about}`));
  L.push('', 'every range and count, with what it can show:');
  for (const r of view.rows.filter((x) => x.kind === 'range' || x.kind === 'count')) L.push(`  ${r.standing?.padEnd(9)} ${r.id}: ${r.says}; the store: ${r.extent ? extentWords(r.extent, /year/i.test(r.element)) : 'not run'}`, `      ${r.why}`);
  const enforcedKinds = [...new Set(view.rows.filter((r) => r.standing === 'enforced').map((r) => r.kind))].sort();
  L.push('', `the kinds Relate enforces on this store (web/ddl.js storeSchema, from the same document): ${enforcedKinds.join(', ')}; every check of those kinds is enforced: ${expect(view.rows.filter((r) => ['type', 'EXISTS', 'KEY', 'UNIQUE', 'ends'].includes(r.kind)).every((r) => r.standing === 'enforced') && enforcedKinds.join() === 'EXISTS,KEY,UNIQUE,ends,type', 'a check of an enforced kind is not marked enforced')}`);
  for (const k of ['type', 'EXISTS', 'KEY', 'ends']) { const r = view.rows.find((x) => x.kind === k); if (r) L.push(`  e.g. ${r.id}: ${r.why}`); }
  L.push('', `not checked (${view.skipped.length}):`, ...view.skipped.map((x) => `  ${x.element} (${x.kind}): ${x.reason}`));
}
{
  // what each Explore entry says it has
  const ix = index(doc);
  /** @type {Record<string, number>} */ const entries = {};
  for (const ref of [...ix.nodes, ...ix.relationships, ...ix.vocabularies]) entries[ref] = entryChecks(doc, ref, ids).length;
  json.entries = entries;
  L.push('', 'the checks each Explore entry has (its own and its properties\'; a vocabulary its property\'s):');
  const line = (/** @type {string[]} */ refs) => refs.map((r) => `${displayName(doc, r)} ${entries[r]}`).join(', ');
  L.push(`  node types: ${line(ix.nodes)}`, `  relationship types: ${line(ix.relationships)}`, `  vocabularies: ${line(ix.vocabularies)}`);
  const sum = [...ix.nodes, ...ix.relationships].reduce((s, r) => s + entries[r], 0);
  L.push(`  the node and relationship types' counts add up to every check: ${expect(sum === ids.length, `the entries' counts add to ${sum}, not ${ids.length}`)}`);
  L.push(`  a property opens its holder's checks: ${expect(canon(entryChecks(doc, 'property:organization.name', ids)) === canon(entryChecks(doc, 'node:organization', ids)), 'a property\'s checks are not its holder\'s')}`);
  L.push(`  holderOf and linkOf on a constraint: ${holderOf(doc, 'constraint:organization.organization-uri-key')} and ${linkOf(doc, 'constraint:organization.organization-uri-key')}`);
}

// ---- 4. what a broken rule looks like -----------------------------------------------------------------------------

{
  const w = whatIfs(doc);
  const got = await client.call('checks', { whatIf: WHAT_IF.map((x) => x.id) });
  json.whatIf = w.map((x, i) => ({ id: x.id, title: x.title, actual: x.actual, rule: x.rule, says: x.check.says, element: x.element, link: linkOf(doc, x.element), result: got.results[i],
    words: got.results[i].error ? null : brokenWords(x, got.results[i], rowCounts[x.of] ?? null), extent: got.results[i].extent ? whatIfExtent(x, got.results[i]) : null,
    examples: got.results[i].examples.map((/** @type {any} */ e) => exampleWords(x.check.kind, e)) }));
  L.push('', '## What a broken rule looks like: three rules the document does not make, each one of its own made stricter, on this store', '');
  for (const x of json.whatIf) {
    const r = x.result;
    L.push(`${x.id}: "${x.title}" (${x.says}); the document says ${x.rule ? `"${x.rule}"` : 'nothing of it'}`);
    L.push(`  ${r.error ? `refused: ${r.error}` : x.words}${x.extent ? `; ${x.extent}` : ''}; the first: ${x.examples.join(', ')}`);
    if (!(r.violations > 0) || r.examples.length !== Math.min(5, r.violations)) pin(`the what-if ${x.id} found ${r.violations ?? r.error}: it must find a few`);
  }
  L.push(`each what-if is its own check: a statement of the document's, made stricter, by the same plan: ${expect(json.whatIf.every((/** @type {any} */ x) => S.byId.has(x.result.id) ? S.byId.get(x.result.id).says !== x.says : true), 'a what-if is the document\'s own rule')}`);
}

client.close();
port1.close();
json.kinds = KIND_WORDS;
fs.writeFileSync(path.join(out, 'checks.txt'), `${L.join('\n')}\n`);
fs.writeFileSync(path.join(out, 'checks.json'), `${JSON.stringify(json)}\n`);
process.exitCode = failed ? 1 : 0;
