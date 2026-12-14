// @ts-check
/**
 * anatomy.js (NOTES D41): what each prompt is made of, for the Ask view's "Inside the two prompts". Pure:
 * it builds the prompts with web/prompts.js, as web/session.js does, and reads them by their segments'
 * layers. The Node harness (harness/ask-view.mjs) checks that every prompt it divides is, joined again,
 * the prompt the session sent.
 *
 *   PARTS, PART_WORDS          the instructions and the seven layers, in prompt order, in words
 *   SWITCHABLE                 the layers a visitor may switch off (every layer but structure)
 *   layersFor(choice, off)     the layers a grounded prompt is built with: the choice's ('full': every
 *                              layer; 'focused': FOCUSED_LAYERS) less the ones switched off
 *   partsOf(prompt)            [{part, tokens, share, segments}]: each part's estimated tokens and its
 *                              share of the whole (0 to 1), in PARTS order
 *   runsOf(prompt)             the prompt's text as runs of one part each, in order, for drawing
 *   promptAnatomy({doc, schemaDoc, grounded, layers, refs})   both prompts divided, and for a grounded
 *                              prompt the size each part has with every layer on, so a part switched
 *                              off can say what it would cost; for 'focused', what was kept (selection)
 *   selection(doc, prompt)     for a focused prompt: each element of the document, by kind, given its
 *                              meaning (kept) or left with its structure alone (left out)
 *   readAblations(text)        data/eval/summary.txt's layer ablations: {models: {model: {whole, without:
 *                              {layer: correct}}}, of}
 *   layerCost(table, layer)    [{model, without, whole, of}] for the models measured without the layer
 *
 * Token counts are web/prompts.js estimateTokens, a deliberate over-estimate (D16); the page says so.
 */
import { promptForRecording, FOCUSED_LAYERS, LAYERS, focusedPrompt, groundedPrompt, schemaOnlyPrompt } from './prompts.js';

/** The instructions, then the layers, as a prompt orders them. */
export const PARTS = Object.freeze(['instructions', ...LAYERS]);
/** The layers a visitor may switch off. */
export const SWITCHABLE = Object.freeze(LAYERS.filter((l) => l !== 'structure'));

/** Each part in words: its name and what it holds. */
export const PART_WORDS = Object.freeze({
  instructions: { name: 'Instructions', holds: 'The task, the shape of the reply, and Relate\'s Cypher as a query writer needs it. Both prompts open with the same text.' },
  structure: { name: 'Structure', holds: 'Every label, relationship type (with its direction), property and type, key and index. This is the whole of the schema-only prompt\'s graph.' },
  descriptions: { name: 'Descriptions', holds: 'What each node type, relationship type and property means, in the document\'s words.' },
  aliases: { name: 'Aliases', holds: 'The other words people use for each part of the model.' },
  vocabularies: { name: 'Vocabularies', holds: 'The values a property may take and what each one means, patterns, ranges and units.' },
  labels: { name: 'Shared labels and end counts', holds: 'Which node types also carry the Investor or Place label, and how many relationships a node has at each end.' },
  guidance: { name: 'Rules', holds: 'Rules for a query writer, where the data has a trap.' },
  cookbook: { name: 'Worked examples', holds: 'Questions with the query that answers each one.' },
});

/**
 * The layers a grounded prompt is built with: the choice's, less those switched off (structure stays).
 * @param {{grounded?: 'full' | 'focused'}} choice @param {readonly string[]} off
 */
export function layersFor(choice, off) {
  const base = choice?.grounded === 'focused' ? FOCUSED_LAYERS : LAYERS;
  return base.filter((l) => l === 'structure' || !off.includes(l));
}

/**
 * Each part's estimated tokens and share of the whole.
 * @param {{segments: Array<{layer: string, tokens: number}>, tokens: number}} prompt
 */
export function partsOf(prompt) {
  /** @type {Record<string, {tokens: number, segments: number}>} */ const by = {};
  for (const p of PARTS) by[p] = { tokens: 0, segments: 0 };
  for (const s of prompt.segments) { by[s.layer].tokens += s.tokens; by[s.layer].segments++; }
  return PARTS.map((part) => ({ part, tokens: by[part].tokens, share: prompt.tokens ? by[part].tokens / prompt.tokens : 0, segments: by[part].segments }));
}

/**
 * The prompt's text as runs, each of consecutive segments of one part.
 * @param {{segments: Array<{layer: string, text: string, tokens: number}>}} prompt
 * @returns {Array<{part: string, text: string, tokens: number}>}
 */
export function runsOf(prompt) {
  /** @type {Array<{part: string, text: string, tokens: number}>} */ const out = [];
  for (const s of prompt.segments) {
    const last = out[out.length - 1];
    if (last && last.part === s.layer) { last.text += s.text; last.tokens += s.tokens; } else out.push({ part: s.layer, text: s.text, tokens: s.tokens });
  }
  return out;
}

/** @param {unknown} m @returns {Record<string, any>} */
const map = (m) => (m && typeof m === 'object' && !Array.isArray(m) ? /** @type {Record<string, any>} */ (m) : {});

/**
 * What a focused prompt kept: every element of the document by kind, given its meaning or left with its
 * structure alone. An element is kept when one of the prompt's meaning segments is about it (a shared
 * vocabulary counts for each property it names); a rule or a worked example when the prompt carries it.
 * @param {Record<string, any>} doc @param {{segments: Array<{layer: string, ref: string | null, refs: string[]}>}} prompt
 */
export function selection(doc, prompt) {
  const all = groundedPrompt(doc).segments;
  const meaning = (/** @type {any} */ s) => s.layer !== 'structure' && s.layer !== 'instructions';
  const kept = new Set();
  for (const s of prompt.segments) {
    if (!meaning(s)) continue;
    if (s.layer === 'guidance' || s.layer === 'cookbook') { if (s.ref) kept.add(s.ref); continue; }
    for (const r of s.refs) kept.add(r);
  }
  const KINDS = /** @type {const} */ (['node', 'relationship', 'property', 'guidance', 'cookbook']);
  /** @type {Record<string, {kept: string[], left: string[]}>} */ const out = {};
  for (const k of KINDS) out[k] = { kept: [], left: [] };
  const seen = new Set();
  for (const s of all) {
    const ref = s.ref;
    if (!ref || seen.has(ref)) continue;
    const kind = ref.split(':')[0];
    if (!(kind in out)) continue;
    // an element counts when the document says something of it beyond its structure
    if (!all.some((x) => x.ref === ref && meaning(x))) continue;
    seen.add(ref);
    out[kind][kept.has(ref) ? 'kept' : 'left'].push(ref);
  }
  return out;
}

/**
 * Both prompts, divided. `refs` is what retrieval selected (focused only).
 * @param {{doc: Record<string, any>, schemaDoc: Record<string, any>, grounded: 'full' | 'focused', layers: readonly string[], refs?: string[] | null, version?: string}} o
 */
export function promptAnatomy({ doc, schemaDoc, grounded, layers, refs = null, version }) {
  const schema = schemaOnlyPrompt(schemaDoc);
  const g = grounded === 'focused' ? focusedPrompt(doc, refs ?? [], { layers }) : groundedPrompt(doc, { layers });
  const every = grounded === 'focused' ? focusedPrompt(doc, refs ?? [], { layers: FOCUSED_LAYERS }) : groundedPrompt(doc);
  if (version) {
    for (const prompt of [schema, g]) {
      prompt.text = promptForRecording(prompt.text, version);
      prompt.segments = prompt.segments.map(s => ({...s, text: promptForRecording(s.text, version)}));
    }
  }
  return {
    schema: { prompt: schema, parts: partsOf(schema), runs: runsOf(schema) },
    grounded: { prompt: g, parts: partsOf(g), runs: runsOf(g), every: partsOf(every), layers: [...layers] },
    selection: grounded === 'focused' && refs ? selection(doc, g) : null,
  };
}

/**
 * The layer ablations of data/eval/summary.txt: per model, the correct answers with the whole grounded
 * prompt and without each layer, of `of` questions. Rows the file does not have are left out.
 * @param {string} text
 */
export function readAblations(text) {
  /** @type {Record<string, {whole: number | null, without: Record<string, number>}>} */ const models = {};
  let of = 0;
  for (const m of String(text ?? '').matchAll(/^(\S+)\s+grounded(?:-minus-([a-z]+))?\s+(\d+)\s+(\d+)\s/gm)) {
    const [, model, layer, n, correct] = m;
    models[model] ??= { whole: null, without: {} };
    if (layer) models[model].without[layer] = Number(correct);
    else models[model].whole = Number(correct);
    of = Math.max(of, Number(n));
  }
  for (const k of Object.keys(models)) if (!Object.keys(models[k].without).length) delete models[k];
  return { models, of };
}

/**
 * What removing a layer cost each model the evaluation measured without it.
 * @param {ReturnType<typeof readAblations>} table @param {string} layer
 * @returns {Array<{model: string, without: number, whole: number, of: number}>}
 */
export function layerCost(table, layer) {
  return Object.entries(map(table?.models)).filter(([, v]) => v.whole !== null && layer in v.without)
    .map(([model, v]) => ({ model, without: v.without[layer], whole: /** @type {number} */ (v.whole), of: table.of })).sort((a, b) => (a.model < b.model ? -1 : 1));
}
