#!/usr/bin/env node
// @ts-check
/**
 * harness/ask-view.mjs --out <dir>: the Ask view's two additions without a browser (NOTES D41, D42). Writes
 * <dir>/ask-view.txt (byte-stable; run.sh diffs it) and <dir>/ask-view.json (what the page must show, for
 * harness/drive.mjs to compare it with; not diffed).
 *
 *   1. inside the two prompts (web/anatomy.js): each part of the schema-only, grounded and focused
 *      prompts with its estimated tokens and share; every division joined again is the prompt
 *      web/session.js sends; a layer switched off removes exactly that layer, and the session sends that
 *      prompt for a choice with those layers; what a focused prompt kept; the layer ablations read from
 *      data/eval/summary.txt, each count checked against data/eval/results.json's rows
 *   2. a result as a graph (web/resultgraph.js): web/lint.js shape on fixtures; nodes, relationships and
 *      paths drawn as returned (a relationship's missing ends read); for every recorded answer, the
 *      entities its rows name, found in the store, with every relationship between them, each identity
 *      a node type's key and every colour and caption the document's; what both sides name; a node's
 *      neighbours shown a few at a time, up to the picture's limit; every read through the engine's
 *      guarded `query`
 * A check that fails prints `PIN: ask-view: ...` on stderr and the run exits 1, after writing the files.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import * as rw from '../../../lib/relate_wasm.mjs';
import { PARTS, SWITCHABLE, layerCost, layersFor, promptAnatomy, readAblations, runsOf } from '../web/anatomy.js';
import { createEngine } from '../web/engine.js';
import { shape } from '../web/lint.js';
import { estimateTokens, groundedPrompt, promptParts } from '../web/prompts.js';
import { recordedTransport } from '../web/providers.js';
import { GRAPH, drawResult, entitiesOf, expandNode, neighboursStatement, nodeTypes } from '../web/resultgraph.js';
import { committedVectors, createSession } from '../web/session.js';
import { EX, RELATE, SCHEMA_DOCUMENT, openDocument } from './companies.mjs';

const arg = (/** @type {string} */ name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; };
const out = arg('--out');
if (!out) { console.error('usage: ask-view.mjs --out <dir>'); process.exit(2); }
fs.mkdirSync(out, { recursive: true });

let failed = false;
/** @param {string} what */
const pin = (what) => { failed = true; process.stderr.write(`PIN: ask-view: ${what}\n`); };
/** @param {boolean} ok @param {string} what */
const expect = (ok, what) => { if (!ok) pin(what); return ok ? 'yes' : 'NO'; };
const NUM = new Intl.NumberFormat('en-US', { maximumFractionDigits: 6 });
const fmt = (/** @type {number} */ n) => NUM.format(n);
const pct = (/** @type {number} */ x) => (x > 0 && x < 0.005 ? '<1%' : `${Math.round(x * 100)}%`);

process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
const { doc } = openDocument();
const schemaDoc = JSON.parse(fs.readFileSync(SCHEMA_DOCUMENT, 'utf8'));
const Q = JSON.parse(fs.readFileSync(path.join(EX, 'data/questions.json'), 'utf8'));
const embeddings = JSON.parse(fs.readFileSync(path.join(EX, 'data/embeddings.json'), 'utf8'));
const recFile = fs.readdirSync(path.join(EX, 'data/recorded')).filter((f) => f.endsWith('.json')).sort()[0];
const recorded = JSON.parse(fs.readFileSync(path.join(EX, 'data/recorded', recFile), 'utf8'));
const summary = fs.readFileSync(path.join(EX, 'data/eval/summary.txt'), 'utf8');
const results = JSON.parse(fs.readFileSync(path.join(EX, 'data/eval/results.json'), 'utf8'));
const readFile = async (/** @type {string} */ b, /** @type {string} */ name) => { const x = fs.readFileSync(path.join(b, name)); return new Uint8Array(x.buffer, x.byteOffset, x.byteLength); };

const engine = createEngine({ loadGlue: () => rw.loadNode(RELATE), readFile });
await engine.call('init');
await engine.call('build', { doc, embeddings, base: `${path.join(EX, 'data')}${path.sep}` });
/** Every read the picture makes goes through the engine's own `query`, under its guard; each one is counted. */
const reads = { n: 0, refused: 0 };
/** @type {(cypher: string, params: Record<string, any>) => Promise<any>} */
const query = async (cypher, params) => {
  reads.n++;
  const r = await engine.call('query', { cypher, params });
  if (r.outcome === 'refused' || r.outcome === 'wrote') reads.refused++;
  return r;
};
const embed = committedVectors(embeddings);
const session = createSession({ doc, schemaDoc, questions: Q, engine: { call: (op, a) => engine.call(op, a) }, embed });

const L = ['# The Ask view: inside the two prompts, and a result as a graph (harness/ask-view.mjs)', ''];
/** @type {Record<string, any>} */ const json = { anatomy: {}, graphs: {}, expansion: null, ablations: null };

// ---- 1. inside the two prompts ------------------------------------------------------------------------------

L.push('## Inside the two prompts (web/anatomy.js)', '');
{
  /** @param {string} title @param {any} prompt */
  const partsLine = (title, prompt) => {
    const parts = promptParts(prompt).filter((p) => p.tokens);
    L.push(`${title}: ${fmt(prompt.tokens)} tokens (estimated): ${parts.map((p) => `${p.part} ${fmt(p.tokens)} (${pct(p.share)})`).join(', ')}`);
    const sum = parts.reduce((n, p) => n + p.tokens, 0);
    expect(sum === prompt.tokens, `${title}: the parts add up to ${sum}, not ${prompt.tokens}`);
    return parts;
  };
  const full = promptAnatomy({ doc, schemaDoc, grounded: 'full', layers: layersFor({ grounded: 'full' }, []) });
  partsLine('schema only', full.schema.prompt);
  partsLine('grounded, the whole ontology', full.grounded.prompt);
  // what the page divides is what the session sends
  const sentSchema = (await session.prompt('schema', '')).prompt.text;
  const sentFull = (await session.prompt('grounded', '', { grounded: 'full' })).prompt.text;
  const joined = (/** @type {any[]} */ runs) => runs.map((r) => r.text).join('');
  L.push(`each division, joined again, is the prompt the session sends: schema ${expect(joined(full.schema.runs) === sentSchema, 'the schema-only division is not the prompt sent')}, grounded ${expect(joined(full.grounded.runs) === sentFull, 'the grounded division is not the prompt sent')}`);
  L.push(`runs of one part each, as the page draws the texts: schema ${full.schema.runs.length}, grounded ${full.grounded.runs.length}`);
  const provider = recordedTransport(recorded);
  const version = provider.promptVersion;
  const historical = promptAnatomy({ doc, schemaDoc, grounded: 'full', layers: layersFor({ grounded: 'full' }, []), version });
  json.anatomy.recorded = { schema: historical.schema.parts, grounded: historical.grounded.parts };
  const recordedWithout = promptAnatomy({ doc, schemaDoc, grounded: 'full', layers: layersFor({ grounded: 'full' }, ['cookbook']), version });
  json.anatomy.recordedWithoutCookbook = recordedWithout.grounded.prompt.tokens;
  const q = Q.questions[0];
  const replayed = await session.ask({ question: q.question, questionId: q.id, provider });
  for (const v of /** @type {const} */ (['schema', 'grounded'])) {
    const { prompt, parts, runs } = historical[v];
    const sent = replayed.sides[v].prompt;
    expect(JSON.stringify(parts) === JSON.stringify(sent.parts), `recorded ${v}: result bar parts differ from the prompt sent`);
    expect(prompt.text === sent.text && joined(runs) === sent.text, `recorded ${v}: anatomy differs from the text sent`);
    expect(prompt.chars === sent.chars && sent.chars === sent.text.length, `recorded ${v}: character count differs from the text sent`);
    expect(prompt.tokens === sent.tokens && sent.tokens === estimateTokens(sent.text)
      && parts.reduce((n, p) => n + p.tokens, 0) === sent.tokens, `recorded ${v}: token counts differ from the text sent`);
  }

  const revisedDoc = { ...doc, description: 'A revised description for the live document.' };
  const archived = promptAnatomy({ doc: revisedDoc, schemaDoc, grounded: 'full', layers: layersFor({ grounded: 'full' }, []), version });
  expect(archived.grounded.prompt.text === historical.grounded.prompt.text, 'the archived description changed with the live document');
  expect(groundedPrompt(revisedDoc, { version }).text.includes(revisedDoc.description), 'the generic builder changed the supplied description');

  for (const promptVersion of [undefined, null, '', ' ']) {
    const fresh = createSession({ doc, schemaDoc, engine, embed });
    const input = recordedTransport({ ...recorded, promptVersion, replies: {} });
    expect(input.promptVersion === undefined, 'the recorded transport filled in a prompt version absent from its metadata');
    const first = await fresh.ask({ question: q.question, questionId: q.id, provider: input });
    const next = await fresh.prompt('grounded', q.question);
    expect(first.sides.schema.prompt.text === sentSchema && first.sides.grounded.prompt.text === sentFull
      && next.prompt.text === sentFull, `an empty recording version (${JSON.stringify(promptVersion)}) did not use the current prompt`);
  }

  // every switchable layer off, one at a time: exactly that layer goes, and the session sends that prompt for a choice with those layers
  L.push('', 'each layer switched off (a live model\'s next ask):');
  json.anatomy.without = {};
  for (const layer of SWITCHABLE) {
    const layers = layersFor({ grounded: 'full' }, [layer]);
    const an = promptAnatomy({ doc, schemaDoc, grounded: 'full', layers });
    const sent = (await session.prompt('grounded', '', { grounded: 'full', layers })).prompt;
    const was = full.grounded.parts.find((p) => p.part === layer)?.tokens ?? 0;
    const others = an.grounded.parts.every((p) => p.part === layer ? p.tokens === 0 : p.tokens === (full.grounded.parts.find((x) => x.part === p.part)?.tokens ?? -1));
    json.anatomy.without[layer] = { tokens: an.grounded.prompt.tokens, parts: an.grounded.parts };
    L.push(`  without ${layer}: ${fmt(an.grounded.prompt.tokens)} tokens (${fmt(was)} fewer); only that layer goes ${expect(others && an.grounded.prompt.tokens === full.grounded.prompt.tokens - was, `without ${layer}: other parts moved`)}; the session sends this prompt ${expect(sent.text === joined(an.grounded.runs), `without ${layer}: the session sends another prompt`)}`);
  }
  const bare = promptAnatomy({ doc, schemaDoc, grounded: 'full', layers: ['structure'] });
  L.push(`every meaning layer off: the schema-only prompt byte for byte ${expect(bare.grounded.prompt.text === full.schema.prompt.text, 'the grounded prompt with every layer off is not the schema-only prompt')}`);
  L.push(`the layers a choice is built with: full ${layersFor({ grounded: 'full' }, ['cookbook']).join(', ')}; focused ${layersFor({ grounded: 'focused' }, ['cookbook']).join(', ')} (structure stays: ${expect(layersFor({ grounded: 'full' }, ['structure']).includes('structure'), 'structure can be switched off')})`);

  // a focused prompt: what it kept
  const fq = Q.questions.find((/** @type {any} */ q) => q.id === 'customers-goldman-sachs');
  const sentFocused = await session.prompt('grounded', fq.question, { grounded: 'focused' });
  const fan = promptAnatomy({ doc, schemaDoc, grounded: 'focused', layers: layersFor({ grounded: 'focused' }, []), refs: sentFocused.retrieval.refs });
  L.push('');
  partsLine(`focused, ${fq.id}`, fan.grounded.prompt);
  L.push(`  joined again, the prompt the session sends: ${expect(joined(fan.grounded.runs) === sentFocused.prompt.text, 'the focused division is not the prompt sent')}`);
  const sel = /** @type {Record<string, {kept: string[], left: string[]}>} */ (fan.selection);
  L.push(`  kept (given its meaning) and left with its structure only: ${Object.entries(sel).map(([k, v]) => `${k} ${v.kept.length} kept, ${v.left.length} left`).join('; ')}`);
  L.push(`  node types kept: ${sel.node.kept.join(', ')}`);
  const retrieved = new Set(sentFocused.retrieval.refs);
  const missed = [...sel.node.kept, ...sel.relationship.kept].filter((r) => !retrieved.has(r));
  L.push(`  every node and relationship type kept is one retrieval selected: ${expect(!missed.length, `kept without being selected: ${missed.join(', ')}`)}`);
  const recordedFocused = promptAnatomy({ doc, schemaDoc, grounded: 'focused', layers: layersFor({ grounded: 'focused' }, []), refs: sentFocused.retrieval.refs, version });
  json.anatomy.focused = { id: fq.id, parts: recordedFocused.grounded.parts, selection: Object.fromEntries(Object.entries(sel).map(([k, v]) => [k, { kept: v.kept.length, left: v.left.length }])) };

  // the ablations the page quotes, read from summary.txt and checked against results.json
  const table = readAblations(summary);
  L.push('', `the layer ablations the page quotes (data/eval/summary.txt), of ${table.of} questions:`);
  /** @type {Record<string, number>} */ const correct = {};
  for (const r of results.results) if (r.verdict === 'correct') correct[`${r.model} ${r.variant}`] = (correct[`${r.model} ${r.variant}`] ?? 0) + 1;
  let agree = 0; let all = 0;
  for (const layer of SWITCHABLE) {
    const cost = layerCost(table, layer);
    L.push(`  ${layer}: ${cost.map((c) => `${c.model} ${c.without} without it, ${c.whole} with it`).join('; ') || 'not measured'}`);
    for (const c of cost) { all += 2; if ((correct[`${c.model} grounded-minus-${layer}`] ?? 0) === c.without) agree++; if ((correct[`${c.model} grounded`] ?? 0) === c.whole) agree++; }
  }
  L.push(`  each count is the number of correct rows data/eval/results.json holds for it: ${agree} of ${all} ${expect(agree === all && all > 0, 'an ablation count in summary.txt differs from results.json')}`);
  L.push(`  structure and the instructions are never measured without (no row): ${expect(!layerCost(table, 'structure').length && !layerCost(table, 'instructions').length, 'a row for structure')}`);
  json.ablations = Object.fromEntries(SWITCHABLE.map((l) => [l, layerCost(table, l)]));
  json.anatomy.parts = PARTS;
}

// ---- 2. a result as a graph --------------------------------------------------------------------------------

L.push('', '## A result as a graph (web/resultgraph.js)', '');
const types = nodeTypes(doc);
{
  L.push(`node types: ${types.size}, each with its key, its display colour and the caption its display settings name: ${expect([...types.values()].every((t) => t.key && t.colour && t.caption), 'a node type lacks a key, a colour or a caption')}`);
  L.push(`  captions: ${[...types.values()].map((t) => `${t.label} ${t.caption}`).join(', ')}`);
  L.push(`  shared labels (never a node's own type): ${[...types.values()].filter((t) => t.shared).map((t) => t.label).join(', ')}`);
  L.push(`the limits: at most ${GRAPH.maxNodes} nodes, ${GRAPH.step} neighbours at a time, ${GRAPH.perSource} values looked up for each column, ${GRAPH.maxEdges} relationships read`);

  // the query's own shape, on fixtures
  L.push('', 'web/lint.js shape, on fixtures:');
  const fixtures = [
    "MATCH (:Organization {name: 'Microsoft'})-[:HAS_CEO]->(ceo:Person) RETURN ceo.name AS ceo",
    "MATCH (o:Organization)-[:HAS_CEO]->(p) WHERE o.name = 'Costco' WITH p, o RETURN p.name AS name, collect(DISTINCT o.name) AS companies",
    "MATCH (o:Organization) WITH o.name AS name, o.nbEmployees AS n RETURN name, n ORDER BY n DESC LIMIT 3",
    "MATCH (o:Organization) RETURN count(o) AS total",
    "MATCH (a:Organization) RETURN a.name AS name UNION MATCH (b:Person) RETURN b.name AS name",
  ];
  for (const f of fixtures) {
    const s = shape(f);
    L.push(`  ${f}`, `    columns ${s.columns.map((c) => `${c.column}=${c.variable ? `${c.variable}${c.property ? `.${c.property}` : ''}${c.list ? '[]' : ''}` : '?'}`).join(' ') || 'none'}; anchors ${s.anchors.map((a) => `${a.variable}.${a.property}='${a.value}'`).join(' ') || 'none'}; links ${s.links.map((l) => `${l.from}-${l.types.join('|')}-${l.direction}-${l.to}`).join(' ') || 'none'}${s.union ? '; a UNION: no columns' : ''}`);
    const e = entitiesOf(s.columns.map((c) => c.column), [{}], f, doc, types);
    L.push(`    names: ${e.sources.map((x) => `${x.kind} ${x.column ?? x.variable} -> ${x.label}.${x.property} (${x.how})`).join('; ') || `nothing (${e.why})`}`);
  }

  // nodes, relationships and paths, drawn as returned
  L.push('', 'a result of nodes, relationships or paths is drawn as it is:');
  for (const cypher of [
    "MATCH p = (o:Organization {name: 'Microsoft'})-[:HAS_CEO]->(:Person) RETURN p",
    "MATCH (:Organization {name: 'Microsoft'})-[r:HAS_CEO]->(:Person) RETURN r",
    "MATCH (o:Organization {name: 'Nike'})-[:HAS_PARTNER]-(p:Organization) RETURN o, p ORDER BY p.name LIMIT 3",
  ]) {
    const run = await engine.call('query', { cypher });
    const d = await drawResult({ run, cypher, doc, types, query });
    L.push(`  ${cypher}`, `    ${d.mode}: ${[...d.nodes.values()].map((n) => `${n.caption} (${n.label})`).join(', ')}; ${[...d.rels.values()].map((r) => r.type).join(', ') || 'no relationship'} ${expect(d.mode === 'graph' && d.nodes.size >= 2 && d.rels.size >= 1, `${cypher}: not drawn as returned`)}`);
  }

  // every recorded answer
  L.push('', `every recorded answer (${recFile}), drawn from its rows:`);
  /** @type {Record<string, number>} */ const modes = { graph: 0, entities: 0, none: 0 };
  let keyed = 0; let nodesAll = 0; let relsChecked = 0; let relsTrue = 0; let shared = 0; let bothDrawn = 0;
  const transport = recordedTransport(recorded);
  for (const q of Q.questions) {
    /** @type {Record<string, any>} */ const sides = {};
    const a = await session.ask({ question: q.question, questionId: q.id, provider: transport });
    for (const v of /** @type {const} */ (['schema', 'grounded'])) {
      const s = a.sides[v];
      if (!s.run || !['rows', 'empty'].includes(s.run.outcome)) { sides[v] = null; continue; }
      const d = await drawResult({ run: s.run, cypher: s.reply.cypher, doc, types, query });
      modes[d.mode]++;
      for (const n of d.nodes.values()) {
        nodesAll++;
        const t = types.get(n.label);
        if (t && n.key.name === t.key && n.id === `${t.label} ${String(n.properties[t.key])}` && n.colour === t.colour) keyed++;
      }
      // every line is one the store holds: each is counted again by its ends' keys
      for (const r of [...d.rels.values()].slice(0, 6)) {
        relsChecked++;
        const from = /** @type {any} */ (d.nodes.get(r.from)); const to = /** @type {any} */ (d.nodes.get(r.to));
        const c = await engine.call('query', { cypher: `MATCH (a:\`${from.label}\` {\`${from.key.name}\`: $a})-[r:\`${r.type}\`]->(b:\`${to.label}\` {\`${to.key.name}\`: $b}) RETURN count(r) AS n`, params: { a: from.key.value, b: to.key.value } });
        if (c.rows?.[0]?.n >= 1) relsTrue++;
      }
      sides[v] = { mode: d.mode, why: d.why, notes: d.notes, nodes: [...d.nodes.values()].map((n) => ({ id: n.id, caption: n.caption, colour: n.colour, label: n.label })), rels: [...d.rels.keys()].sort(),
        sources: d.sources.map((x) => `${x.kind}:${x.column ?? x.variable}:${x.label}.${x.property}:${x.how}`) };
    }
    const ids = (/** @type {any} */ x) => new Set((x?.nodes ?? []).map((/** @type {any} */ n) => n.id));
    const both = [...ids(sides.schema)].filter((id) => ids(sides.grounded).has(id)).sort();
    if (sides.schema?.nodes.length && sides.grounded?.nodes.length) { bothDrawn++; if (both.length) shared++; }
    json.graphs[q.id] = { ...sides, shared: both };
    const pl = (/** @type {number} */ n, /** @type {string} */ one) => `${n} ${one}${n === 1 ? '' : 's'}`;
    const word = (/** @type {any} */ x) => (!x ? 'not run' : x.mode === 'none' ? 'nothing to draw' : `${pl(x.nodes.length, 'node')}, ${pl(x.rels.length, 'relationship')}${x.notes.length ? ` (${pl(x.notes.length, 'note')})` : ''}`);
    L.push(`  ${q.id.padEnd(32)} schema ${word(sides.schema)} | grounded ${word(sides.grounded)} | both name ${both.length}`);
  }
  L.push('', `pictures: ${modes.entities} of the entities rows name, ${modes.none} that name none (each says why), ${modes.graph} of nodes returned`);
  L.push(`every node drawn is keyed by its type's key, in its type's display colour: ${keyed} of ${nodesAll} ${expect(keyed === nodesAll && nodesAll > 0, 'a node is not keyed by its type\'s key')}`);
  L.push(`every relationship drawn is one the store holds, from its start to its end (the first 6 of each picture, counted again by their ends' keys): ${relsTrue} of ${relsChecked} ${expect(relsTrue === relsChecked && relsChecked > 0, 'a relationship drawn is not in the store')}`);
  L.push(`questions whose two pictures share an entity, keyed alike on both sides: ${shared} of the ${bothDrawn} where both sides drew one`);
  {
    const g = json.graphs['customers-goldman-sachs'];
    const centre = (/** @type {any} */ x) => !!x?.nodes.some((/** @type {any} */ n) => n.caption === 'Goldman Sachs' && n.label === 'Organization');
    L.push(`an entity the query names only inside a full-text SEARCH is drawn too: Goldman Sachs is in the grounded picture (found through organization_name_fulltext) as in the schema-only one: grounded ${centre(g.grounded) ? 'yes' : 'NO'}, schema-only ${centre(g.schema) ? 'yes' : 'NO'} ${expect(centre(g.grounded) && centre(g.schema), 'an entity found by a SEARCH is not drawn')}`);
  }
  const whys = [...new Set(Object.values(json.graphs).flatMap((g) => [g.schema?.why, g.grounded?.why]).filter(Boolean))].sort();
  L.push('what a picture with nothing to draw says:', ...whys.map((w) => `  ${w}`));
  const notes = [...new Set(Object.values(json.graphs).flatMap((g) => [...(g.schema?.notes ?? []), ...(g.grounded?.notes ?? [])]))].sort();
  L.push('what a picture says it left out:', ...notes.map((w) => `  ${w}`));

  // a node's neighbours, a few at a time, up to the limit
  L.push('', 'a node\'s neighbours, a few at a time:');
  const eq = Q.questions.find((/** @type {any} */ q) => q.id === 'ceo-microsoft');
  const ea = await session.ask({ question: eq.question, questionId: eq.id, provider: transport });
  const d = await drawResult({ run: ea.sides.grounded.run, cypher: ea.sides.grounded.reply.cypher, doc, types, query });
  const start = [...d.nodes.values()].find((n) => n.label === 'Organization') ?? [...d.nodes.values()][0];
  {
    // most telling first (D42, P43): one of each kind of relationship before a second, the kinds the node has fewest of first,
    // each kind's best-connected neighbour first; counted here another way, by type and by each neighbour's degree
    const st = neighboursStatement(types, start, { skip: 0, limit: GRAPH.step * 2 });
    const page = (await engine.call('query', { cypher: st.cypher, params: st.params })).rows ?? [];
    const kinds = (await engine.call('query', { cypher: `MATCH (n:\`${start.label}\` {\`${start.key.name}\`: $k})-[r]-() RETURN type(r) AS type, count(r) AS n ORDER BY n, type`, params: { k: start.key.value } })).rows ?? [];
    const best = [];
    for (const k of kinds) {
      const top = await engine.call('query', { cypher: `MATCH (n:\`${start.label}\` {\`${start.key.name}\`: $k})-[r]-(m) WHERE type(r) = $t RETURN max(COUNT { (m)--() }) AS most`, params: { k: start.key.value, t: k.type } });
      best.push(top.rows?.[0]?.most ?? null);
    }
    const wantTypes = [...kinds.map((k) => k.type), ...kinds.filter((k) => k.n > 1).map((k) => k.type)].slice(0, GRAPH.step * 2);
    const gotTypes = page.map((/** @type {any} */ r) => r.type);
    const degrees = [];
    for (const r of page.slice(0, kinds.length)) {
      const c = await engine.call('query', { cypher: 'MATCH (m)--() WHERE id(m) = $id RETURN count(*) AS n', params: { id: r.node.id } });
      degrees.push(c.rows?.[0]?.n ?? null);
    }
    const capOf = (/** @type {any} */ r) => { const t = types.get(r.node.labels.find((/** @type {string} */ l) => types.has(l))); return String(r.node.properties[t?.caption ?? ''] ?? r.node.properties[t?.key ?? ''] ?? '?').slice(0, 40); };
    L.push(`  ${start.caption}'s first ${GRAPH.step}: ${page.slice(0, GRAPH.step).map((/** @type {any} */ r) => `${r.type} ${capOf(r)}`).join('; ')}`);
    L.push(`  its ${kinds.length} kinds of relationship, fewest first (${kinds.map((/** @type {any} */ k) => `${k.type} ${k.n}`).join(', ')}): the first ${gotTypes.length} neighbours take one of each kind in that order before a second of any, and each kind's first is its best-connected neighbour ${expect(JSON.stringify(gotTypes) === JSON.stringify(wantTypes) && degrees.every((x, i) => x === best[i]), `the neighbours' order (${gotTypes.join(', ')}; degrees ${degrees.join(', ')} against ${best.join(', ')})`)}`);
  }
  const steps = [];
  for (let i = 0; i < 3; i++) {
    const r = await expandNode(d, start, { query, types });
    steps.push({ added: r.added, shown: r.shown, total: r.total, nodes: d.nodes.size, rels: d.rels.size, relIds: [...d.rels.keys()].sort() });
    // every relationship the expansion added is one the store holds, in the direction drawn: counted again by its ends' keys
    let held = 0;
    for (const rel of d.rels.values()) {
      const from = /** @type {any} */ (d.nodes.get(rel.from)); const to = /** @type {any} */ (d.nodes.get(rel.to));
      const c = await engine.call('query', { cypher: `MATCH (a:\`${from.label}\` {\`${from.key.name}\`: $a})-[r:\`${rel.type}\`]->(b:\`${to.label}\` {\`${to.key.name}\`: $b}) RETURN count(r) AS n`, params: { a: from.key.value, b: to.key.value } });
      if (c.rows?.[0]?.n >= 1) held++;
    }
    L.push(`  after expansion ${i + 1}: ${held} of ${d.rels.size} relationships drawn are held by the store, from start to end ${expect(held === d.rels.size && d.rels.size > 0, `an expansion drew a relationship the store does not hold (${held} of ${d.rels.size})`)}`);
  }
  L.push(`  ${eq.id}, grounded: ${start.caption} (${start.label}) has ${fmt(steps[0].total)} relationships; three expansions show ${steps.map((s) => s.shown).join(', ')} of them, the picture ${steps.map((s) => s.nodes).join(', ')} nodes ${expect(steps.every((s, i) => s.shown === Math.min(s.total, GRAPH.step * (i + 1))), 'an expansion did not show the next step')}`);
  json.expansion = { id: eq.id, side: 'grounded', node: start.id, steps };
  let full = { shown: 0, total: 0, full: false };
  for (let i = 0; i < 40 && !full.full && full.shown <= full.total; i++) { full = await expandNode(d, start, { query, types, step: 10 }); if (full.shown >= full.total) break; }
  L.push(`  shown on until the picture is full: ${d.nodes.size} nodes (the limit ${GRAPH.maxNodes}), ${fmt(full.shown)} of ${fmt(full.total)} relationships shown, and it says so ${expect(d.nodes.size <= GRAPH.maxNodes && (full.full || full.shown >= full.total), 'the picture grew past its limit')}`);
  // several values of a caption that picks out many nodes: each counted, none cut short by a common one
  {
    const cypher = 'MATCH (i:Investment) RETURN i.series AS series, count(*) AS rounds ORDER BY rounds DESC';
    const run = await engine.call('query', { cypher });
    const dm = await drawResult({ run, cypher, doc, types, query });
    const said = [...dm.notes.join(' ').matchAll(/'([^']+)' matches ([\d,]+)/g)].map((m) => [m[1], Number(m[2].replace(/,/g, ''))]);
    let right = 0;
    for (const [v, n] of said) {
      const c = await engine.call('query', { cypher: 'MATCH (i:Investment) WHERE i.series = $v RETURN count(i) AS n', params: { v } });
      if (c.rows?.[0]?.n === n) right++;
    }
    const varied = new Set((run.rows ?? []).map((/** @type {any} */ r) => r.series)).size;
    L.push('', `a caption with several values (Investment.series, ${varied} different, the commonest on over 60 rounds): the notes name ${said.length} of them with the counts the store gives, ${right} of ${said.length} equal ${expect(said.length > 0 && right === said.length && said.some(([, n]) => n > GRAPH.maxNodes), 'a count in a note is cut short by the read\'s limit or differs from the store')}`);
    json.caption = { notes: dm.notes, said };
  }
  L.push('', `reads the pictures made through the engine's guarded query: ${fmt(reads.n)}, refused or writing: ${reads.refused} ${expect(reads.refused === 0 && reads.n > 0, 'a picture\'s read was refused by the guard')}`);
}

fs.writeFileSync(path.join(out, 'ask-view.txt'), `${L.join('\n')}\n`);
fs.writeFileSync(path.join(out, 'ask-view.json'), `${JSON.stringify(json)}\n`);
process.exitCode = failed ? 1 : 0;
