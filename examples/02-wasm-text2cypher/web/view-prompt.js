// @ts-check
/**
 * view-prompt.js (NOTES D41): "Inside the two prompts", the Ask view's dialog that shows what grounding is
 * made of. Both prompts side by side; the grounded one divided into its layers (web/anatomy.js), each with
 * its name, a quiet colour, its estimated tokens and its share of the whole; for the focused prompt, which
 * parts of the ontology retrieval kept and which it left with their structure alone; and the two texts,
 * layer by layer. For a live model (in the browser, OpenAI) each layer has a switch that changes the
 * prompt the next ask sends (the store's `layersOff`); the recording answers the whole prompt only, so its
 * switches are shown disabled, with the reason. Where data/eval/summary.txt measured a layer's absence,
 * the row says what removing it cost, with the file's numbers.
 *
 *   openPromptView(ctx, {side?})   the dialog, kept up to date with the store while it is open
 *   promptModel(ctx)               what it shows, from the store (a pure reading of the state and the documents)
 */
import { PARTS, PART_WORDS, SWITCHABLE, layerCost, layersFor, promptAnatomy, readAblations } from './anatomy.js';
import { fmt, h, openDialog, plural, tokens } from './dom.js';
import { displayName } from './ontology.js';
import { FOCUSED_LAYERS, LAYERS } from './prompts.js';

/** A share in words: "40%", or "under 1%". @param {number} x */
const pct = (x) => (x > 0 && x < 0.005 ? 'under 1%' : `${Math.round(x * 100)}%`);

/** The layers switched off, in words: "worked examples, rules". @param {readonly string[]} off */
export const withoutWords = (off) => off.map((l) => /** @type {any} */ (PART_WORDS)[l]?.name.toLowerCase() ?? l).join(', ');

/**
 * What the dialog shows now: the provider's grounded prompt with the switches as set, for the last
 * question asked when there is one (the focused prompt needs its retrieval).
 * @param {any} ctx
 */
export function promptModel(ctx) {
  const s = ctx.store.get();
  const p = ctx.providers.get(s.provider);
  const live = !!p && p.id !== 'recorded';
  const a = s.ask;
  // the last ask's prompt when this provider asked it and would ask it the same way again (the recording always would)
  const same = !!a && a.asker === p?.id && (p?.id === 'recorded' || p?.choice?.grounded === a.choice?.grounded);
  const mode = /** @type {'full' | 'focused'} */ ((same ? a.choice?.grounded : p?.choice?.grounded) ?? 'full');
  const off = live ? [...s.layersOff] : [];
  const refs = mode === 'focused' && a?.retrieval && a.retrieval.mode !== 'failed' ? a.retrieval.refs : null;
  const shown = mode === 'focused' && !refs ? 'full' : mode;
  const layers = layersFor({ grounded: shown }, off);
  const anatomy = promptAnatomy({ doc: ctx.doc, schemaDoc: ctx.schemaDoc, grounded: shown, layers, refs, version: live ? undefined : ctx.promptVersion });
  // whether this is what the last ask sent: the same prompt, the same layers
  const sent = a?.sides?.grounded?.prompt ?? null;
  const asSent = !!sent && sent.text === anatomy.grounded.prompt.text;
  return { provider: p, live, mode, shown, off, layers, refs, anatomy, ask: a, asSent, busy: !!s.busy, ablations: readAblations(ctx.evalSummary ?? '') };
}

/** How the last ask's grounded prompt was sent, in words: "with every layer", "without: worked examples". @param {any} a */
function lastWords(a) {
  const base = a.choice?.grounded === 'focused' ? FOCUSED_LAYERS : LAYERS;
  const off = SWITCHABLE.filter((l) => base.includes(l) && a.choice?.layers && !a.choice.layers.includes(l));
  return off.length ? `without: ${withoutWords(off)}` : 'with every layer';
}

/** A stacked bar of a prompt's parts (its words are in the list beside it). @param {Array<{part: string, share: number}>} parts @param {string} [cls] */
function bar(parts, cls = '') {
  return h('span', { class: `an-bar ${cls}`, 'aria-hidden': 'true' }, parts.filter((x) => x.share > 0).map((x) => h('i', { class: `lay lay-${x.part}`, style: `width:${(x.share * 100).toFixed(2)}%` })));
}

/**
 * The bar a side's panel shows beside its prompt's size.
 * @param {any} ctx @param {any} a an ask @param {'schema' | 'grounded'} v
 */
export function sideBar(ctx, a, v) {
  try {
    const grounded = a.choice?.grounded === 'focused' ? 'focused' : 'full';
    const layers = a.choice?.layers ?? (grounded === 'focused' ? FOCUSED_LAYERS : LAYERS);
    const version = a.provider?.kind === 'recorded' ? ctx.promptVersion : undefined;
    const an = promptAnatomy({ doc: ctx.doc, schemaDoc: ctx.schemaDoc, grounded, layers, refs: a.retrieval?.refs ?? [], version });
    return bar(an[v].parts, 'mini');
  } catch {
    return null;
  }
}

/**
 * @param {any} ctx @param {{side?: 'schema' | 'grounded'}} [opts]
 */
export function openPromptView(ctx, { side } = {}) {
  const body = h('div', { class: 'an' });
  const dlg = openDialog({ title: 'Inside the two prompts', testid: 'prompt-dialog', wide: true, body });
  dlg.classList.add('xwide');
  const draw = () => {
    // a redraw keeps what the visitor opened and where the keyboard was
    const focusKey = /** @type {HTMLElement | null} */ (document.activeElement)?.dataset?.focusKey ?? null;
    const opened = new Set([...body.querySelectorAll('details[open]')].map((d) => /** @type {HTMLElement} */ (d).dataset.key));
    body.replaceChildren(...content(ctx, promptModel(ctx)));
    for (const d of body.querySelectorAll('details')) if (opened.has(/** @type {HTMLElement} */ (d).dataset.key)) d.setAttribute('open', '');
    if (focusKey) /** @type {HTMLElement | null} */ (body.querySelector(`[data-focus-key="${focusKey}"]`))?.focus();
  };
  draw();
  const off = ctx.store.on(['layersOff', 'provider', 'providers', 'ask', 'busy'], draw);
  dlg.addEventListener('close', off);
  if (side) /** @type {HTMLElement | null} */ (body.querySelector(`[data-side="${side}"]`))?.scrollIntoView({ block: 'nearest' });
  return dlg;
}

/** @param {any} ctx @param {ReturnType<typeof promptModel>} m */
function content(ctx, m) {
  const { anatomy: an } = m;
  const g = an.grounded;
  const sch = an.schema;
  const name = m.shown === 'focused' ? 'focused on this question' : 'the whole ontology';
  const intro = h('div', { class: 'an-intro' },
    h('p', null, 'Both prompts open with the same instructions and the same structure of the graph: its labels, relationship types, properties and indexes. The grounded prompt adds what the ontology says the data means, in six layers. Each layer has a name and a colour, in the bars, the list and the text below.'),
    h('p', { class: 'note small' }, 'Token figures are the page\'s own estimate, made without a tokenizer, and run high.'));
  const notes = [];
  if (m.mode === 'focused' && !m.refs) notes.push(h('p', { class: 'note an-note', testid: 'prompt-focused-wait' }, `${m.provider?.label ?? 'This provider'} sends the focused prompt: the structure, with the meaning of the parts of the ontology retrieval finds for the question. Ask a question to see what it keeps. Until then this is the whole ontology's prompt, which the focused one is cut from.`));
  if (m.ask && m.ask.sides?.grounded?.prompt) {
    notes.push(h('p', { class: `note an-note${m.asSent ? '' : ' changed'}`, testid: 'prompt-as-sent', dataset: { sent: String(m.asSent) } }, m.asSent
      ? ['These are the prompts sent for ', h('q', null, m.ask.question), '.']
      : ['With the switches as they are now, for ', h('q', null, m.ask.question), `. This is what the next ask sends; the last ask was sent ${lastWords(m.ask)}.`]));
  }

  // the schema-only side
  const schemaCol = h('section', { class: 'an-col an-schema', dataset: { side: 'schema' }, testid: 'prompt-schema' },
    h('h3', null, h('span', { class: 'side-mark m-schema', 'aria-hidden': 'true' }, 'A'), 'Schema only'),
    h('p', { class: 'an-total' }, h('b', null, tokens(sch.prompt.tokens)), ' · made from the store\'s own description of itself'),
    bar(sch.parts),
    h('ul', { class: 'an-rows' }, sch.parts.filter((x) => x.tokens).map((x) => partRow(ctx, m, x, { side: 'schema' }))),
    h('p', { class: 'note small an-same' }, 'Switch every meaning layer of the grounded prompt off and it is this prompt, byte for byte: what the grounded prompt adds is exactly what the ontology adds.'));

  // the grounded side, with its switches
  const why = !m.live ? 'The recorded answers were given to the whole prompt, so its layers cannot be switched off for them. Choose In your browser or OpenAI to change the prompt the next ask sends.'
    : m.busy ? 'An ask is running: the switches change the next one.' : 'Each switch changes the prompt the next ask sends. Switch a layer off and ask again to see what it did.';
  const groundedCol = h('section', { class: 'an-col an-grounded', dataset: { side: 'grounded' }, testid: 'prompt-grounded' },
    h('h3', null, h('span', { class: 'side-mark m-grounded', 'aria-hidden': 'true' }, 'B'), 'Grounded in the ontology', h('span', { class: 'an-sub' }, name)),
    h('p', { class: 'an-total' }, h('b', { testid: 'prompt-grounded-tokens' }, tokens(g.prompt.tokens)), m.off.length ? [' · ', h('span', { class: 'an-without', testid: 'prompt-without' }, `without: ${withoutWords(m.off)}`)] : ` · ${fmt(Math.round(g.prompt.tokens / Math.max(1, sch.prompt.tokens) * 10) / 10)} times the schema-only prompt`),
    bar(g.parts),
    h('p', { class: `note small an-why${m.live ? '' : ' locked'}`, testid: 'prompt-switch-why' }, why),
    h('ul', { class: 'an-rows' }, PARTS.map((part) => partRow(ctx, m, /** @type {any} */ (g.parts.find((x) => x.part === part)), { side: 'grounded', every: g.every.find((x) => x.part === part) }))),
    costFoot(m));

  const parts = [intro, ...notes, h('div', { class: 'an-cols' }, schemaCol, groundedCol)];
  if (an.selection) parts.push(selectionBlock(ctx, an.selection));
  parts.push(textBlock(sch.runs, g.runs));
  return parts;
}

/**
 * One part of a prompt: its colour and name, what it holds, its tokens and share, and on the grounded
 * side its switch and what the evaluation measured without it.
 * @param {any} ctx @param {ReturnType<typeof promptModel>} m @param {{part: string, tokens: number, share: number}} x
 * @param {{side: 'schema' | 'grounded', every?: {tokens: number}}} o
 */
function partRow(ctx, m, x, { side, every }) {
  const words = /** @type {any} */ (PART_WORDS)[x.part];
  const switchable = side === 'grounded' && SWITCHABLE.includes(x.part);
  const notInFocused = m.shown === 'focused' && x.part === 'aliases';
  const isOn = !m.off.includes(x.part) && !notInFocused;
  const size = x.tokens ? h('span', { class: 'an-tok' }, tokens(x.tokens).replace(/^about /, ''), h('span', { class: 'an-share' }, pct(x.share)))
    : h('span', { class: 'an-tok off' }, notInFocused ? 'not sent' : every?.tokens ? `off · ${tokens(every.tokens).replace(/^about /, '')}` : 'nothing for this question');
  /** @type {HTMLElement | null} */ let sw = null;
  if (side === 'grounded') {
    if (switchable) {
      const disabled = !m.live || notInFocused || m.busy;
      const input = /** @type {HTMLInputElement} */ (h('input', { type: 'checkbox', role: 'switch', id: `layer-${x.part}`, testid: `layer-${x.part}`, dataset: { focusKey: `layer-${x.part}` },
        'aria-describedby': 'prompt-switch-why', checked: isOn ? true : null, disabled: disabled ? true : null }));
      input.addEventListener('change', () => ctx.actions.setLayer(x.part, input.checked));
      sw = h('label', { class: `an-switch${disabled ? ' disabled' : ''}`, for: `layer-${x.part}`, title: notInFocused ? 'The focused prompt never carries aliases: they are used to find its parts.' : '' },
        input, h('span', { class: 'an-knob', 'aria-hidden': 'true' }), h('span', { class: 'sr' }, `${words.name}: `), h('span', { class: 'an-state' }, notInFocused ? 'not used' : isOn ? 'on' : 'off'));
    } else {
      sw = h('span', { class: 'an-switch fixed note small' }, 'always sent');
    }
  }
  const cost = side === 'grounded' ? layerCost(m.ablations, x.part) : [];
  return h('li', { class: `an-row${isOn || side === 'schema' ? '' : ' is-off'}`, testid: `prompt-part-${side}`, dataset: { part: x.part, tokens: String(x.tokens), share: x.share.toFixed(4) } },
    h('span', { class: `an-key lay lay-${x.part}`, 'aria-hidden': 'true' }),
    h('div', { class: 'an-what' }, h('b', null, words.name), h('span', { class: 'note small' }, ` ${words.holds}`),
      cost.length ? h('p', { class: 'an-cost', testid: 'prompt-cost', dataset: { part: x.part } }, 'Measured without it: ', ...cost.flatMap((c, i) => [i ? ' · ' : '', h('b', null, c.model), ` ${c.without} of ${c.of} right (${c.whole} with it)`])) : null),
    size, sw);
}

/** What the measurements under the rows rest on. @param {ReturnType<typeof promptModel>} m */
function costFoot(m) {
  const models = Object.keys(m.ablations.models);
  if (!models.length) return null;
  return h('p', { class: 'note small an-foot' }, `“Measured without it” is the committed evaluation: the whole-ontology prompt with one layer left out, ${models.join(' and ')} on the ${m.ablations.of} questions, one run each. A difference of one or two questions is within noise.`);
}

/** What retrieval kept for the focused prompt, by kind. @param {any} ctx @param {Record<string, {kept: string[], left: string[]}>} sel */
function selectionBlock(ctx, sel) {
  const KIND = /** @type {Record<string, string>} */ ({ node: 'Node types', relationship: 'Relationship types', property: 'Properties', guidance: 'Rules', cookbook: 'Worked examples' });
  const chip = (/** @type {string} */ r, /** @type {boolean} */ kept) => h('li', null, h('button', { type: 'button', class: `entry-link${kept ? '' : ' left'}${/^(guidance|cookbook):/.test(r) ? ' prose' : ''}`, dataset: { ref: r }, on: { click: () => ctx.actions.openEntry(r) } }, displayName(ctx.doc, r)));
  return h('section', { class: 'an-sel', testid: 'prompt-selection' },
    h('h3', null, 'What the focused prompt kept'),
    h('p', { class: 'note' }, 'The focused prompt keeps the whole structure, so every part of the model is still named. It adds the meaning (descriptions, vocabularies, labels, rules and examples) only for what retrieval found for the question, and what that needs.'),
    h('div', { class: 'an-sel-grid' }, Object.entries(sel).filter(([, v]) => v.kept.length + v.left.length).map(([k, v]) => h('div', { class: 'an-sel-kind', testid: 'prompt-kept', dataset: { kind: k, kept: String(v.kept.length), left: String(v.left.length) } },
      h('h4', null, KIND[k] ?? k, h('span', { class: 'count' }, `${fmt(v.kept.length)} of ${fmt(v.kept.length + v.left.length)}`)),
      v.kept.length ? h('ul', { class: 'an-chips' }, v.kept.map((r) => chip(r, true))) : h('p', { class: 'note small' }, 'None kept.'),
      v.left.length ? h('details', { class: 'an-left', dataset: { key: `left-${k}` } }, h('summary', null, `${plural(v.left.length, 'left with its structure only', 'left with their structure only')}`), h('ul', { class: 'an-chips' }, v.left.map((r) => chip(r, false)))) : null))));
}

/** The two texts, layer by layer. @param {any[]} a @param {any[]} b */
function textBlock(a, b) {
  const column = (/** @type {any[]} */ runs, /** @type {string} */ id, /** @type {string} */ title) => h('div', { class: 'an-text-col' }, h('h4', null, title),
    h('div', { class: 'an-text', testid: `prompt-text-${id}`, tabindex: '0', role: 'region', 'aria-label': `The ${title.toLowerCase()} prompt as sent` },
      runs.map((r, i) => h('div', { class: `an-run lay-${r.part}`, dataset: { part: r.part } },
        i === 0 || runs[i - 1].part !== r.part ? h('span', { class: 'an-tag' }, /** @type {any} */ (PART_WORDS)[r.part].name) : null,
        h('pre', null, r.text)))));
  return h('details', { class: 'an-texts', testid: 'prompt-texts', dataset: { key: 'texts' } }, h('summary', null, 'Read the two prompts as sent, layer by layer'),
    h('p', { class: 'note small' }, 'The question follows each prompt as the user message.'),
    h('div', { class: 'an-text-cols' }, column(a, 'schema', 'Schema only'), column(b, 'grounded', 'Grounded')));
}
