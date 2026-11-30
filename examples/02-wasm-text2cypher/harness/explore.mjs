#!/usr/bin/env node
// @ts-check
/**
 * harness/explore.mjs --out <dir>: the Ontology view's Explore section, without a browser (NOTES D36 to
 * D39). Writes <dir>/explore.txt (byte-stable; run.sh diffs it) and <dir>/explore.json (every profile,
 * search and use the page will show, for harness/drive.mjs to compare the page with; not diffed).
 *
 *   1. the entries (web/ontology.js entry): one for every node type, relationship type, vocabulary,
 *      guidance note and cookbook entry; every element an entry names opens an entry; every property
 *      and index reference opens its holder; what each relationship type's direction rule says
 *   2. the profiles (web/profile.js, through web/engine.js `profile` on a MessageChannel, as the page's
 *      worker serves it): every node type, relationship type and vocabulary measured on the loaded
 *      store, each figure printed, and checked against what is known without it: a count equals the
 *      manifest's, a KEY or EXISTS property is on every node, no value is outside a `one_of`, every
 *      declared range and every declared end count holds (store-checks.txt finds no rule broken; these
 *      figures must agree); a profile asked before the store is complete waits for it
 *   3. what each query uses (web/uses.js): every gold query uses exactly the elements data/questions.json
 *      lists for it (an index counts for the properties it covers), and none against the document's
 *      rules; then the recorded replies, side by side
 *   4. the example searches (web/explore.js SEARCH_EXAMPLES) through the engine's `retrieve`, with their
 *      committed vectors and by their words alone, as web/explore.js searchView groups them
 * A check that fails prints `PIN: explore: ...` on stderr and the run exits 1, after writing the files.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { attach, createEngine } from '../web/engine.js';
import { createEngineClient } from '../web/engine-client.js';
import { SEARCH_EXAMPLES, carriedWords, endWords, rangeWords, searchView } from '../web/explore.js';
import { counts, displayName, entry, entryOf, index } from '../web/ontology.js';
import { covers, queryUses } from '../web/uses.js';
import { committedVectors } from '../web/session.js';
import { EX, RELATE, openDocument } from './companies.mjs';

const arg = (/** @type {string} */ name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const out = arg('--out');
if (!out) { console.error('usage: explore.mjs --out <dir>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

let failed = false;
/** @param {string} what */
const pin = (what) => { failed = true; process.stderr.write(`PIN: explore: ${what}\n`); };
/** @param {boolean} ok @param {string} what */
const expect = (ok, what) => { if (!ok) pin(what); return ok ? 'yes' : 'NO'; };
const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const fmt = (/** @type {number} */ n) => NUM.format(n);

process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
const { doc } = openDocument();
const manifest = JSON.parse(fs.readFileSync(path.join(EX, 'data/tables/manifest.json'), 'utf8'));
const Q = JSON.parse(fs.readFileSync(path.join(EX, 'data/questions.json'), 'utf8')).questions;
const embeddings = JSON.parse(fs.readFileSync(path.join(EX, 'data/embeddings.json'), 'utf8'));
const recFile = fs.readdirSync(path.join(EX, 'data/recorded')).filter((f) => f.endsWith('.json')).sort()[0];
const recorded = JSON.parse(fs.readFileSync(path.join(EX, 'data/recorded', recFile), 'utf8'));
const readFile = async (/** @type {string} */ b, /** @type {string} */ name) => { const x = fs.readFileSync(path.join(b, name)); return new Uint8Array(x.buffer, x.byteOffset, x.byteLength); };
const ix = index(doc);
const rowCounts = counts(doc, manifest);

const L = ['# The Ontology view\'s Explore section (harness/explore.mjs)', ''];
/** @type {Record<string, any>} */ const json = { profiles: {}, searches: {}, entries: {} };

// ---- 1. the entries ------------------------------------------------------------------------------------------

L.push('## The entries (web/ontology.js entry)', '');
{
  const all = [...ix.nodes, ...ix.relationships, ...ix.vocabularies, ...ix.guidance, ...ix.cookbook];
  let broken = 0;
  /** @type {Record<string, number>} */ const kinds = {};
  for (const ref of all) {
    const e = /** @type {any} */ (entry(doc, ref, rowCounts));
    if (!e || e.ref !== ref) { broken++; pin(`${ref} opens no entry of its own`); continue; }
    kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
    const names = [...(e.elements ?? []), ...(e.guidance ?? []).map((/** @type {any} */ g) => ({ ref: g.ref })), ...(e.cookbook ?? []).map((/** @type {any} */ c) => ({ ref: c.ref })),
      ...(e.properties ?? []).map((/** @type {any} */ p) => ({ ref: p.ref })), ...(e.properties ?? []).filter((/** @type {any} */ p) => p.vocabulary).map((/** @type {any} */ p) => ({ ref: p.vocabulary.ref }))];
    const dead = names.filter((n) => !entryOf(doc, n.ref));
    if (dead.length) { broken++; pin(`${ref} names what opens nothing: ${dead.map((d) => d.ref).join(', ')}`); }
    json.entries[ref] = { kind: e.kind, title: e.title, description: e.description };
  }
  L.push(`${all.length} entries: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(', ')}; every element an entry names opens an entry: ${expect(!broken, 'an entry names an element that opens nothing')}`);
  const props = Object.entries(doc.nodes).flatMap(([id, n]) => Object.keys(/** @type {any} */ (n).properties ?? {}).map((p) => [`property:${id}.${p}`, `node:${id}`]));
  const opens = props.filter(([p, h]) => { const e = /** @type {any} */ (entry(doc, p)); return e?.ref === h && e.focus === p; }).length;
  L.push(`every node property opens its holder with itself marked: ${opens} of ${props.length} ${expect(opens === props.length, 'a property does not open its holder')}`);
  const undirected = ix.relationships.filter((r) => /** @type {any} */ (entry(doc, r)).direction.undirected);
  L.push(`direction: ${ix.relationships.length - undirected.length} relationship types are written in their direction, ${undirected.length} matched without it (${undirected.map((r) => displayName(doc, r)).join(', ')})`);
  for (const r of undirected.slice(0, 1)) L.push(`  ${displayName(doc, r)}: ${/** @type {any} */ (entry(doc, r)).direction.words}`);
  const declared = ix.relationships.flatMap((r) => { const e = /** @type {any} */ (entry(doc, r)); return [e.from, e.to].filter((x) => x.says).map((x) => `${displayName(doc, r)}: ${x.says}`); });
  L.push(`end counts the document declares (${declared.length}):`, ...declared.map((d) => `  ${d}`), '');
}

// ---- 2. the profiles -----------------------------------------------------------------------------------------

const engine = createEngine({ loadGlue: () => rw.loadNode(RELATE), readFile });
const { port1, port2 } = new MessageChannel();
attach(/** @type {any} */ (port1), engine);
const client = createEngineClient({ spawn: () => /** @type {any} */ (port2), timeoutMs: Number(process.env.EX02_HARNESS_TIMEOUT_MS ?? 600000) });
await client.call('init');
const building = client.call('build', { doc, embeddings, base: `${path.join(EX, 'data')}${path.sep}` });
// sent while the store loads: it waits for the whole store, then counts it
const early = client.call('profile', { ref: 'node:chunk' });
await building;
const earlyProfile = await early;

L.push('## The store beside the document (web/profile.js, the engine\'s `profile`)', '');
L.push(`a profile asked while the store was loading waited for it: :Chunk ${fmt(earlyProfile.total?.value ?? -1)} (the manifest: ${fmt(rowCounts['node:chunk'])}) ${expect(earlyProfile.total?.value === rowCounts['node:chunk'], 'a profile asked early did not wait for the whole store')}`);
for (const [args, want] of /** @type {Array<[any, string]>} */ ([[{}, 'bad-request'], [{ ref: 'node:nosuch' }, 'none']])) {
  try {
    const r = await client.call('profile', args);
    L.push(`profile ${JSON.stringify(args)}: ${r.kind} ${expect(want === r.kind, `profile ${JSON.stringify(args)} answered ${r.kind}`)}`);
  } catch (e) {
    L.push(`profile ${JSON.stringify(args)}: fails, ${/** @type {any} */ (e).category} ${expect(want === /** @type {any} */ (e).category, `profile ${JSON.stringify(args)} failed ${/** @type {any} */ (e).category}`)}`);
  }
}
const sameAsHolder = await client.call('profile', { ref: 'property:organization.name' });
L.push(`a property's profile is its holder's: ${sameAsHolder.holder} ${expect(sameAsHolder.holder === 'node:organization', 'a property profile is not its holder\'s')}`, '');

let statements = 0;
const problems = { total: 0, required: 0, unlisted: 0, range: 0, ends: 0, errors: 0 };
/** @param {any} f */
const valueWords = (f) => {
  if (!f.values) return '';
  const shown = f.values.slice(0, 4).map((/** @type {any} */ v) => `${v.value === null ? 'null' : JSON.stringify(v.value)} ${fmt(v.n)}${f.rule === 'one_of' && v.listed === false ? ' (not allowed)' : ''}`).join(', ');
  return `; values ${shown}${f.values.length > 4 ? ', …' : ''}`;
};
for (const ref of [...ix.nodes, ...ix.relationships]) {
  const p = await client.call('profile', { ref });
  json.profiles[ref] = p;
  statements += p.statements.length;
  const want = rowCounts[ref];
  if (p.total?.value !== want) { problems.total++; pin(`${ref}: the store holds ${p.total?.value}, the manifest ${want}`); }
  L.push(`${displayName(doc, ref)} ${fmt(p.total?.value ?? -1)} (manifest ${fmt(want)}), ${p.statements.length} statements`);
  for (const f of p.properties) {
    if (f.error) { problems.errors++; pin(`${f.ref}: ${f.error}`); L.push(`  ${f.name}: ERROR ${f.error}`); continue; }
    if (p.required.includes(f.ref) && f.carried !== f.of) { problems.required++; pin(`${f.ref} is required, and ${f.carried} of ${f.of} carry it`); }
    if (f.rule === 'one_of' && f.unlisted?.nodes) { problems.unlisted++; pin(`${f.ref}: ${f.unlisted.nodes} values outside its one_of`); }
    if (f.declared && !f.declared.within) { problems.range++; pin(`${f.ref}: ${rangeWords(f)} is outside the declared ${f.declared.min} to ${f.declared.max}`); }
    const r = rangeWords(f);
    L.push(`  ${f.name} (${f.type}): ${carriedWords(f)}${f.distinct !== undefined ? `, ${fmt(f.distinct)} distinct` : ''}${r ? `, ${r}` : ''}${f.declared ? ` (declared ${f.declared.min ?? '…'} to ${f.declared.max ?? '…'}: ${f.declared.within ? 'within' : 'OUTSIDE'})` : ''}${valueWords(f)}${f.unlisted ? `; outside the ${f.rule === 'one_of' ? 'allowed values' : 'vocabulary'}: ${fmt(f.unlisted.nodes)}` : ''}`);
  }
  if (p.ends) {
    for (const side of /** @type {const} */ (['from', 'to'])) {
      const e = p.ends[side];
      if (e.holds === false) { problems.ends++; pin(`${ref} ${side}: ${endWords(e)} breaks the declared ${e.declared.words}`); }
      L.push(`  per :${e.label} ${side === 'from' ? 'going out' : 'coming in'}: ${endWords(e) ?? e.error}, ${fmt(e.none)} of ${fmt(e.nodes)} with none${e.declared ? `; declared ${e.declared.words}: ${e.holds ? 'holds' : 'BROKEN'}` : ''}`);
    }
  }
}
for (const ref of ix.vocabularies) {
  const p = await client.call('profile', { ref });
  const prop = /** @type {any} */ (entry(doc, ref)).property.ref;
  const f = p.properties.find((/** @type {any} */ x) => x.ref === prop);
  json.profiles[ref] = p;
  L.push(`${displayName(doc, ref)}: ${f ? `${fmt(f.values?.length ?? 0)} values counted, ${fmt(f.listedCount ?? 0)} in the ${f.rule === 'one_of' ? 'one_of' : 'vocabulary'}, ${fmt(f.unlisted?.nodes ?? 0)} nodes outside it${valueWords(f)}` : 'NO PROFILE'}`);
  if (!f) { pin(`${ref}: its profile has no figure for ${prop}`); continue; }
  // each value counted again, by a statement of its own that does not share the profile's grouping: the whole value,
  // its first character where the vocabulary explains that, or the nodes and edges that lack the property for `missing`
  const e = /** @type {any} */ (entry(doc, ref));
  const holder = /** @type {any} */ (entry(doc, `property:${ref.slice('vocabulary:'.length)}`));
  const pname = /** @type {string} */ (holder.properties.find((/** @type {any} */ x) => x.ref === prop)?.name);
  const label = holder.kind === 'node' ? `\`${holder.label}\`` : null;
  const match = label ? `MATCH (x:${label})` : `MATCH ()-[x:\`${holder.type}\`]->()`;
  /** @type {Record<string, number>} */ const independent = {};
  let differ = 0;
  for (const [val] of e.values) {
    const absent = val === 'missing';
    const test = absent ? 'x.`P` IS NULL' : e.by ? 'left(toString(x.`P`), 1) = $v' : 'toString(x.`P`) = $v';
    const r = await client.call('query', { cypher: `${match} WHERE ${test.replace('P', pname)} RETURN count(x) AS n`, params: { v: val } });
    independent[val] = Number(r.rows?.[0]?.n ?? -1);
    const said = absent ? f.of - f.carried : (f.values ?? []).find((/** @type {any} */ v) => v.value === val)?.n ?? 0;
    if (said !== independent[val]) { differ++; pin(`${ref}: ${val} is counted ${said} by the profile, ${independent[val]} by a statement of its own`); }
  }
  json.vocabulary ??= {};
  json.vocabulary[ref] = independent;
  L.push(`  each value counted again by its own statement: ${Object.keys(independent).length} values, ${differ} differ ${expect(!differ, `${ref}: a value's count differs from an independent count`)}`);
}
L.push('', `${fmt(statements)} statements in ${ix.nodes.length + ix.relationships.length} profiles, each run through the guard as a generated query is`);
L.push(`counts equal the manifest's, required properties on every node, no value outside a one_of, every declared range and end count holds: ${expect(!Object.values(problems).some(Boolean), `profile problems ${JSON.stringify(problems)}`)}`, '');

// ---- 3. what each query uses -------------------------------------------------------------------------------

L.push('## What each query uses (web/uses.js), against the gold queries\' own element lists', '');
{
  let same = 0;
  let misused = 0;
  for (const q of Q) {
    const u = queryUses(q.gold, doc);
    const listed = new Set(q.elements);
    const covered = new Set(u.refs.flatMap((r) => covers(doc, r)));
    const unlisted = u.refs.filter((r) => !listed.has(r));
    const unused = [...listed].filter((r) => !u.refs.includes(r) && !covered.has(r));
    if (u.misused.length) { misused++; pin(`${q.id}: the gold query uses ${u.misused.map((m) => m.ref).join(', ')} against the document's rules`); }
    if (unlisted.length || unused.length) { pin(`${q.id}: uses.js reads ${unlisted.length ? `${unlisted.join(', ')} the list lacks` : ''}${unlisted.length && unused.length ? '; ' : ''}${unused.length ? `not ${unused.join(', ')}` : ''}`); L.push(`DIFFERS ${q.id}: +${unlisted.join(',')} -${unused.join(',')}`); }
    else same++;
  }
  L.push(`gold queries whose elements uses.js reads exactly as data/questions.json lists them: ${same} of ${Q.length} ${expect(same === Q.length, 'a gold query\'s elements differ')}; used against the rules: ${misused} ${expect(misused === 0, 'a gold query is flagged')}`);
  /** @type {Record<string, {queries: number, elements: number, misused: number, asks: number, rules: Record<string, number>}>} */ const sides = {};
  /** @type {string[]} */ const lines = [];
  for (const q of Q) {
    const parts = [];
    for (const v of ['schema', 'grounded']) {
      const cypher = recorded.replies?.[q.id]?.[v]?.reply?.cypher;
      const s = (sides[v] ??= { queries: 0, elements: 0, misused: 0, asks: 0, rules: {} });
      if (typeof cypher !== 'string') { parts.push(`${v} -`); continue; }
      const u = queryUses(cypher, doc);
      s.queries++;
      s.elements += u.refs.length;
      s.misused += u.misused.length;
      if (u.misused.length) s.asks++;
      for (const m of u.misused) s.rules[m.rule] = (s.rules[m.rule] ?? 0) + 1;
      parts.push(`${v} ${u.refs.length}${u.misused.length ? ` (${u.misused.map((m) => `${m.rule} ${displayName(doc, m.ref)}`).join('; ')})` : ''}`);
    }
    lines.push(`  ${q.id.padEnd(34)} ${parts.join(' | ')}`);
  }
  L.push(`the recording (${recorded.model}), per question: elements each side's query uses, and those used against the rules:`, ...lines);
  for (const [v, s] of Object.entries(sides)) {
    L.push(`${v}: ${s.queries} queries, ${fmt(s.elements)} element uses, ${s.misused} against the rules in ${s.asks} queries${s.misused ? ` (${Object.entries(s.rules).sort(([a], [b]) => (a < b ? -1 : 1)).map(([r, n]) => `${r} ${n}`).join(', ')})` : ''}`);
  }
  L.push('');
}

// ---- 4. the example searches ------------------------------------------------------------------------------

L.push('## The example searches (web/explore.js SEARCH_EXAMPLES, the engine\'s `retrieve`)', '');
{
  const embed = committedVectors(embeddings);
  for (const text of SEARCH_EXAMPLES) {
    const vector = await embed(text);
    if (!vector) { pin(`the example search ${JSON.stringify(text)} has no committed vector: run node harness/embed.mjs`); continue; }
    const both = searchView(await client.call('retrieve', { question: text, vector }), doc);
    const words = searchView(await client.call('retrieve', { question: text, vector: null }), doc);
    json.searches[text] = { hybrid: both, words };
    L.push(`### ${JSON.stringify(text)}: ${both.mode}, ${both.total} elements, ${both.lit.length} types lit; by its words alone ${words.total} ${expect(both.total > 0, `the example search ${text} finds nothing`)}`);
    for (const g of both.groups) {
      L.push(`  ${g.title}:`);
      for (const it of g.items) L.push(`    ${it.name.padEnd(42)} ${it.why.join(' · ')}`);
    }
  }
  // a question worded far from the ontology, by its words alone (as the page searches under ?test=1, with no model)
  const far = 'Which carmakers worry about what batteries cost?';
  const farWords = searchView(await client.call('retrieve', { question: far, vector: null }), doc);
  json.searches[far] = { words: farWords };
  L.push(`### ${JSON.stringify(far)}, typed, by its words alone (no vector): ${farWords.total} elements (none of its words names an element; with its vector, retrieval keeps the nearest by meaning: D19)`);
  L.push('');
}

client.close();
port1.close();
fs.writeFileSync(path.join(out, 'explore.txt'), `${L.join('\n')}\n`);
fs.writeFileSync(path.join(out, 'explore.json'), `${JSON.stringify(json)}\n`);
process.exitCode = failed ? 1 : 0;
