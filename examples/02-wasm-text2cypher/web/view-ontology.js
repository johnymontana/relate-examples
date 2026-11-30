// @ts-check
/**
 * view-ontology.js (NOTES D28, D36 to D40, D50, D54): the Ontology view. Three sections, chosen by the store's
 * `section`: Explore, where a visitor comes to understand the model, with the document shown beside the
 * data it describes (this file); Checks, whether the document is true of the data (web/view-checks.js); and
 * Document, the artefact itself, what people added to what the database can say, and downloads
 * (web/view-document.js). Checks and Document are mounted the first time each is shown.
 *
 *   mount(root, ctx)  ->  {show(), stats(), checksStats(), documentStats()}: NVL starts the first time Explore
 *                         is shown (it needs the panel's size)
 *
 * What it draws, each part a function of the document (web/ontology.js, web/explore.js) or of what the
 * engine answered:
 *   - a search over the ontology by meaning (the engine's `retrieve`, the focused prompt's retrieval):
 *     example searches as chips, what was found and why, lit on the picture (D39);
 *   - the picture (NVL): node types where the document's extensions.display puts them, in its colours,
 *     sized by how many the tables hold, labelled under each circle by an NVL html overlay, every relationship
 *     type named on its line (a loop under its node type's label), and laid out from the document's positions
 *     for a tall picture when the panel is taller than wide (D40, V2); what it lights (a search's elements, or what the last
 *     ask's two queries used, each side marked by a letter, a use against the rules by "!", retrieval's
 *     selection by "R": D39) and a legend for everything it encodes;
 *   - the entry the store's `entry` names (D36): everything the document says of it, and beside it what
 *     the store holds of it, counted by Relate when it opens (the engine's `profile`, D37), each figure's
 *     query a click away;
 *   - an index of every entry, for the keyboard.
 *
 * Selecting in the picture, the index, a search hit or a link sets the store's `entry` through
 * ctx.actions.openEntry, so the Ask view's links land here the same way, and the picture selects what
 * the entry is drawn as. NVL uses its `free` layout, so a node stays where it is put (03's N7), and works
 * in device pixels (03's N6). NVL draws to a canvas; a test reads its state back through stats().
 */
import { entryChecks } from './checks.js';
import { cypherBlock, fmt, h, plural } from './dom.js';
import * as checksSection from './view-checks.js';
import * as documentSection from './view-document.js';
import { SEARCH_EXAMPLES, askOverlay, carriedWords, endWords, rangeWords, searchView } from './explore.js';
import { MODEL } from './ontograph.js';
import { displayName, entry, index as entryIndex, picture, themes } from './ontology.js';

const NODE_MIN = 40;
const NODE_MAX = 76;
/** A label on the picture reads at this size on screen, whatever the zoom, between these bounds (CSS pixels). */
const LABEL_PX = { least: 10.5, most: 13, perZoom: 22 };
/** A label longer than this many characters goes on two lines, between its words. */
const LONG_LABEL = 13;
/** How a portrait panel narrows and stretches the document's layout (D40). */
const PORTRAIT = { x: 0.5, y: 1.62 };
/** On a phone's picture, a node type with at most this many relationship types has them named when its entry is open (D40). */
const PHONE_NAMES = 5;
/** The least camera scale (CSS pixels per layout unit) at which every relationship type is named at once without two names meeting. */
const NAME_ALL = 0.35;
/** How far apart along their lines the names of parallel lines sit, in percent of the line's length. */
const STAGGER = 38;
/** How far toward the shared label its words (is a, may be) sit, in percent of the line's length. */
const ROLE_SHIFT = 22;
const EMBEDDER = MODEL.id.split('/')[1];
const EMBEDDER_MB = Math.round(Object.values(MODEL.files).reduce((n, f) => n + f.bytes, 0) / 1e6);

const KIND_WORDS = /** @type {Record<string, string>} */ ({ node: 'Node type', relationship: 'Relationship type', vocabulary: 'Vocabulary', guidance: 'Rule for a query writer', cookbook: 'Worked example' });

/** The graph's colours, read from the page's CSS (so they follow the theme). */
function palette() {
  const css = getComputedStyle(document.documentElement);
  const v = (/** @type {string} */ name) => css.getPropertyValue(`--g-${name}`).trim();
  return { edge: v('edge'), role: v('role'), hl: v('hl'), gap: v('gap'), disabled: v('disabled'), disabledFont: v('disabled-font'), node: v('node') };
}

/**
 * Where a camera should be to show these nodes whole, as example 03 frames its picture: their box,
 * radii and labels included, fitted into the panel with a margin, never magnified past `most`.
 * @param {Array<{x: number, y: number, size: number}>} held layout units @param {{width: number, height: number}} box CSS pixels
 * @param {number} dpr @param {{margin?: number, most?: number}} [limits]
 */
function frameOf(held, box, dpr, { margin = 26, most = 1.4 } = {}) {
  if (!held.length || box.width < 10 || box.height < 10) return null;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const n of held) {
    const r = n.size * dpr;
    // a label hangs under its circle
    x0 = Math.min(x0, n.x - r * 1.5); y0 = Math.min(y0, n.y - r); x1 = Math.max(x1, n.x + r * 1.5); y1 = Math.max(y1, n.y + r * 1.7);
  }
  const fit = dpr * Math.min((box.width - 2 * margin) / Math.max(1, x1 - x0), (box.height - 2 * margin) / Math.max(1, y1 - y0));
  return { scale: Math.min(fit, most), x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}

/** @param {string} s */
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/**
 * @param {HTMLElement} root
 * @param {{store: any, actions: any, doc: any, counts: Record<string, number>, loadNvl: () => Promise<any>, profile: (ref: string) => Promise<any>,
 *   validate: () => Promise<{sdk: string, counts: Record<string, number>, issues: any[]} | null>, documentUrl: string,
 *   spec: () => Promise<any>, checkIds: string[], schemaUrl: string} & Record<string, any>} ctx the Checks and Document sections are mounted with the same context
 */
export function mount(root, ctx) {
  const { store, actions, doc } = ctx;
  const pic = picture(doc, ctx.counts);
  const all = entryIndex(doc);
  const maxCount = Math.max(1, ...pic.nodes.map((n) => n.count ?? 1));
  const sizeOf = (/** @type {number | null} */ c) => Math.round(NODE_MIN + (NODE_MAX - NODE_MIN) * Math.log10((c ?? 1) + 1) / Math.log10(maxCount + 1));
  const defaultRef = 'node:organization';

  // ---- the frame ----------------------------------------------------------------------------------

  const status = h('p', { class: 'note onto-status', testid: 'onto-status' }, 'Checking the document with the Ontology Graph Spec SDK…');
  const statusLink = h('button', { type: 'button', class: 'link small', testid: 'onto-status-checks', on: { click: () => actions.showChecks(null) } }, 'See the checks');
  const head = h('div', { class: 'onto-head' },
    h('h1', null, 'The ontology'),
    h('p', { class: 'lede' }, `The companies model, written down as an Ontology Graph Spec 1.1 document: ${plural(pic.nodes.length, 'node type')} and ${plural(pic.rels.length, 'relationship type')}, each with what it means, what people call it, the values it takes and the rules a query writer should follow. The same document builds the store, grounds the prompt and drives the linter. Open any part of it to read what the document says beside what the store in this tab holds.`),
    h('p', { class: 'onto-links' }, h('a', { href: ctx.documentUrl, target: '_blank', rel: 'noopener', testid: 'onto-document' }, 'Read the document (YAML)'), status, statusLink));

  // the sections: a tab list of its own inside the view (the arrow keys move between them)
  const SECTIONS = /** @type {const} */ ([['explore', 'Explore', 'What the document says, beside what the store holds'], ['checks', 'Checks', 'Whether the document is true of the data'], ['document', 'Document', 'The file itself, what people added, downloads']]);
  const sectionTabs = h('div', { class: 'onto-sections', role: 'tablist', 'aria-label': 'Sections of the Ontology view', testid: 'onto-sections' },
    SECTIONS.map(([id, label, about]) => h('button', { type: 'button', role: 'tab', class: 'onto-section-tab', id: `onto-tab-${id}`, 'aria-controls': `onto-section-${id}`, testid: `onto-tab-${id}`, dataset: { section: id }, on: { click: () => actions.showSection(id) } },
      h('span', { class: 'ost-label' }, label), h('span', { class: 'ost-about' }, about))));
  sectionTabs.addEventListener('keydown', (e) => {
    const i = SECTIONS.findIndex(([id]) => id === store.get().section);
    const to = e.key === 'ArrowRight' ? (i + 1) % SECTIONS.length : e.key === 'ArrowLeft' ? (i + SECTIONS.length - 1) % SECTIONS.length : e.key === 'Home' ? 0 : e.key === 'End' ? SECTIONS.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    actions.showSection(SECTIONS[to][0]);
    /** @type {HTMLElement} */ (sectionTabs.querySelector(`#onto-tab-${SECTIONS[to][0]}`)).focus();
  });

  // the search
  const searchInput = /** @type {HTMLInputElement} */ (h('input', { type: 'search', id: 'onto-q', testid: 'onto-search-input', autocomplete: 'off', spellcheck: 'false', placeholder: 'funding, who owns a company, where is it based…', 'aria-describedby': 'onto-search-status' }));
  const searchGo = h('button', { type: 'submit', class: 'primary', testid: 'onto-search-go' }, 'Search');
  const searchStatus = h('p', { class: 'note small onto-search-status', id: 'onto-search-status', testid: 'onto-search-status', 'aria-live': 'polite' });
  const searchChips = h('div', { class: 'chips', role: 'list', 'aria-label': 'Example searches' },
    SEARCH_EXAMPLES.map((t) => h('button', { type: 'button', class: 'chip', role: 'listitem', testid: 'onto-search-chip', dataset: { text: t }, on: { click: () => { searchInput.value = t; actions.search(t); } } }, t)));
  const searchForm = h('form', { class: 'onto-search', role: 'search', testid: 'onto-search', 'aria-label': 'Search the ontology' },
    h('label', { class: 'field-label', for: 'onto-q' }, 'Search the ontology by meaning'),
    h('div', { class: 'onto-search-row' }, searchInput, searchGo),
    h('div', { class: 'suggest' }, h('span', { class: 'kicker' }, 'Try'), searchChips),
    searchStatus);
  searchForm.addEventListener('submit', (e) => { e.preventDefault(); if (searchInput.value.trim()) actions.search(searchInput.value); });

  // the picture
  const graph = h('div', { class: 'onto-graph', testid: 'onto-graph', role: 'img', 'aria-label': 'The ontology drawn as a graph: node types as circles, relationship types as arrows. The index and the search below it open every part with the keyboard.' });
  const tip = h('div', { class: 'tip', hidden: true });
  const zoom = h('div', { class: 'zoom' },
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom in', title: 'Zoom in', on: { click: () => zoomBy(1.25) } }, '+'),
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom out', title: 'Zoom out', on: { click: () => zoomBy(0.8) } }, '−'),
    h('button', { type: 'button', class: 'icon fit', 'aria-label': 'Fit the picture', title: 'Fit', on: { click: () => fit(true) } }, 'fit'));
  const litText = h('p', { class: 'onto-lit-text', testid: 'onto-lit-text' });
  const clear = h('button', { type: 'button', class: 'link', testid: 'onto-clear', on: { click: () => actions.clearLit() } }, 'Show the whole model');
  const litBar = h('div', { class: 'onto-lit', testid: 'onto-lit', hidden: true }, litText, clear);
  const stage = h('div', { class: 'onto-stage' }, graph, tip,
    h('div', { class: 'onto-foot' }, h('p', { class: 'onto-hint' }, 'Drag to move a type, click one to open it.'), zoom));
  const legend = h('section', { class: 'onto-legend', testid: 'onto-legend', 'aria-label': 'What the picture shows' });
  const panel = h('section', { class: 'onto-panel', testid: 'onto-panel', 'aria-live': 'polite', hidden: true });

  // the index
  const chip = (/** @type {string} */ ref, /** @type {string} */ text, /** @type {string | null} */ colour) => h('button', { type: 'button', class: 'chip type-chip', dataset: { ref }, testid: 'onto-index-item', on: { click: () => actions.openEntry(ref) } },
    colour !== undefined ? h('i', { class: 'sw', style: `background:${colour ?? 'var(--g-node)'}` }) : null, text);
  const group = (/** @type {string} */ title, /** @type {string[]} */ refs, /** @type {boolean} */ open, /** @type {(r: string) => HTMLElement} */ make) => h('details', { class: 'onto-index-group', open: open ? true : null },
    h('summary', null, title, h('span', { class: 'count' }, String(refs.length))), h('div', { class: 'chips' }, refs.map(make)));
  const index = h('nav', { class: 'onto-index', testid: 'onto-index', 'aria-label': 'Every part of the ontology' },
    h('h2', null, 'Every part of the document'),
    group('Node types', all.nodes, true, (r) => chip(r, displayName(doc, r), pic.nodes.find((n) => n.ref === r)?.colour ?? null)),
    group('Relationship types', all.relationships, true, (r) => { const b = chip(r, displayName(doc, r), /** @type {any} */ (undefined)); b.classList.add('mono'); return b; }),
    group('Vocabularies', all.vocabularies, false, (r) => chip(r, displayName(doc, r).replace(/^values of /, ''), /** @type {any} */ (undefined))),
    group('Rules for a query writer', all.guidance, false, (r) => chip(r, displayName(doc, r), /** @type {any} */ (undefined))),
    group('Worked examples', all.cookbook, false, (r) => chip(r, displayName(doc, r), /** @type {any} */ (undefined))));
  const detail = h('aside', { class: 'onto-detail', testid: 'onto-entry', 'aria-live': 'polite', 'aria-label': 'The open entry', tabindex: '-1' });
  const explorePanel = h('div', { class: 'onto-main', id: 'onto-section-explore', role: 'tabpanel', 'aria-labelledby': 'onto-tab-explore', testid: 'onto-section-explore' },
    h('div', { class: 'onto-left' }, searchForm, litBar, stage, panel, legend, index), detail);
  const checksPanel = h('div', { class: 'onto-checks-panel', id: 'onto-section-checks', role: 'tabpanel', 'aria-labelledby': 'onto-tab-checks', testid: 'onto-section-checks', hidden: true });
  const documentPanel = h('div', { class: 'onto-document-panel', id: 'onto-section-document', role: 'tabpanel', 'aria-labelledby': 'onto-tab-document', testid: 'onto-section-document', hidden: true });
  root.append(head, sectionTabs, explorePanel, checksPanel, documentPanel);
  /** @type {any} */ let checks = null;
  /** @type {any} */ let documentView = null;

  // ---- the picture (NVL) --------------------------------------------------------------------------

  /** @type {any} */ let nvl = null;
  /** @type {any[]} */ let handlers = [];
  let colors = palette();
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  let handsOff = false;
  /**
   * When its panel is taller than wide (a phone), the picture takes the document's positions for a tall picture
   * (extensions.display.custom.relate-examples.tall, D40); a node type without them falls back to the wide layout
   * narrowed and stretched (PORTRAIT).
   */
  let portrait = false;
  /** Whether the camera shows the picture large enough for every relationship type's name at once (NAME_ALL). */
  let roomy = true;
  const at = (/** @type {{x: number, y: number, tall?: {x: number, y: number} | null}} */ n) => (portrait ? (n.tall ? { x: n.tall.x * dpr, y: n.tall.y * dpr } : { x: n.x * PORTRAIT.x * dpr, y: n.y * PORTRAIT.y * dpr }) : { x: n.x * dpr, y: n.y * dpr });

  /** Each node type's label, an NVL html overlay under its circle: never hyphenated, in the page's type (D40). */
  /** @type {Map<string, {el: HTMLElement, name: HTMLElement, marks: HTMLElement, loops: Array<{ref: string, el: HTMLElement, marks: HTMLElement}>, folded: HTMLElement}>} */ const labels = new Map();
  for (const n of pic.nodes) {
    // a long label goes on two lines, between the words of its name (Industry / Category), never inside one
    const words = n.label.replace(/([a-z])([A-Z])/g, '$1\u0000$2').split('\u0000');
    const name = h('span', { class: 'nl-name' }, n.label.length > LONG_LABEL && words.length > 1 ? words.flatMap((w, i) => (i ? [h('br'), w] : [w])) : n.label);
    const marks = h('span', { class: 'nl-marks' });
    // a relationship type that starts and ends at this node type draws as a loop on its own circle, where NVL cuts a caption to
    // the loop (V1): it is named here, under the label, and marked here when lit (D40)
    const loops = pic.rels.filter((r) => r.from === n.ref && r.to === n.ref).map((r) => {
      const m = h('span', { class: 'nl-loop-marks' });
      return { ref: r.ref, marks: m, el: h('span', { class: 'nl-loop', testid: 'onto-loop', dataset: { ref: r.ref } }, h('span', { class: 'nl-loop-type' }, r.type), m) };
    });
    const folded = h('span', { class: 'nl-loop', testid: 'onto-loops-folded', hidden: true }, h('span', { class: 'nl-loop-type' }, `${loops.length} types to itself`));
    const el = h('div', { class: 'nl', dataset: { ref: n.ref }, testid: 'onto-label', 'aria-hidden': 'true' }, h('span', { class: 'nl-tag' }, name, marks),
      loops.length ? h('span', { class: 'nl-loops', testid: 'onto-loops' }, loops.map((l) => l.el), folded) : null);
    labels.set(n.ref, { el, name, marks, loops, folded });
  }
  /**
   * Each relationship type's name, an NVL captionHtml overlay on its line: NVL draws a canvas caption at the camera's scale
   * (unreadable at the zoom that shows the whole model), where an overlay reads at the labels' size on screen (D40). A shared
   * label's thin line gets its words ("is a", "may be") the same way.
   * @type {Map<string, {el: HTMLElement, marks: HTMLElement}>}
   */
  const relLabels = new Map();
  const pairOf = (/** @type {{from: string, to: string}} */ x) => [x.from, x.to].sort().join(' ');
  for (const r of [...pic.rels.filter((x) => x.from !== x.to).map((x) => ({ key: x.ref, text: x.type, role: false, pair: pairOf(x) })), ...pic.roles.map((x) => ({ key: x.key, text: x.how === 'implied' ? 'is a' : 'may be', role: true, pair: '' }))]) {
    const marks = h('span', { class: 'rl-marks' });
    // the names of two parallel lines (Organization to Patent: APPLIED_FOR, ASSIGNED) are staggered along them, since NVL
    // draws the lines closer together than a name is tall
    const bundle = r.role ? [] : pic.rels.filter((x) => x.from !== x.to && pairOf(x) === r.pair);
    const shift = bundle.length > 1 ? (bundle.findIndex((x) => x.ref === r.key) - (bundle.length - 1) / 2) * STAGGER : 0;
    relLabels.set(r.key, { marks, el: h('div', { class: `rl${r.role ? ' rl-role' : ''}`, dataset: { ref: r.key }, style: `--rl-shift:${shift}%`, 'aria-hidden': 'true' }, h('span', { class: 'rl-tag', testid: r.role ? 'onto-role-label' : 'onto-rel-label' }, h('span', { class: 'rl-type' }, r.text), marks)) });
  }

  const options = () => ({
    layout: 'free', renderer: 'canvas', initialZoom: 1, minZoom: 0.15, maxZoom: 4, disableTelemetry: true, disableWebWorkers: true,
    styling: { defaultRelationshipColor: colors.edge, selectedBorderColor: colors.hl, selectedInnerBorderColor: colors.gap, dropShadowColor: colors.hl,
      disabledItemColor: colors.disabled, disabledItemFontColor: colors.disabledFont },
  });

  /** What the current entry is drawn as on the picture. */
  const selectedRefs = () => new Set(/** @type {any} */ (entry(doc, store.get().entry ?? defaultRef, ctx.counts))?.drawn ?? []);

  /**
   * What the picture lights now: null (the model alone), or {refs, marks} where `marks` gives each lit
   * type its letters (a search lights without letters).
   */
  function lighting() {
    const s = store.get();
    if (s.lit === 'search' && s.search?.state === 'done' && s.search.result) {
      const v = searchView(s.search.result, doc);
      return { kind: 'search', refs: new Set(v.lit), marks: /** @type {Map<string, string>} */ (new Map()), view: v };
    }
    if (s.lit === 'ask' && s.ask) {
      const o = askOverlay(s.ask, doc);
      /** @type {Map<string, string>} */ const marks = new Map();
      for (const [ref, m] of Object.entries(o.marks)) {
        const letters = [m.schema ? 'A' : '', m.grounded ? 'B' : '', m.misused.length ? '!' : '', m.retrieved ? 'R' : ''].filter(Boolean);
        if (letters.length) marks.set(ref, letters.join(' '));
      }
      return { kind: 'ask', refs: new Set(marks.keys()), marks, overlay: o };
    }
    return null;
  }

  function specs() {
    const sel = selectedRefs();
    const near = new Set();
    for (const r of pic.rels) if (sel.has(r.from) || sel.has(r.to)) near.add(r.ref);
    const light = lighting();
    for (const n of pic.nodes) {
      const l = /** @type {any} */ (labels.get(n.ref));
      const off = !!light && !light.refs.has(n.ref);
      l.el.classList.toggle('off', off);
      l.el.classList.toggle('on', sel.has(n.ref));
      l.marks.textContent = light?.marks.get(n.ref) ?? '';
      l.marks.hidden = !l.marks.textContent;
      for (const loop of l.loops) {
        const m = light?.marks.get(loop.ref) ?? '';
        loop.marks.textContent = m;
        loop.marks.hidden = !m;
        loop.el.dataset.lit = m ? '1' : '';
        loop.el.classList.toggle('off', !!light && !light.refs.has(loop.ref));
        loop.el.classList.toggle('on', sel.has(loop.ref));
        loop.el.classList.toggle('bad', m.includes('!'));
      }
    }
    // on a phone's narrow picture every name at once would print over its neighbours: there what is lit, the open relationship
    // type and the lines of a node type with a few are named, and the entry lists the rest
    const everyName = !portrait && roomy;
    const nearNamed = everyName || near.size <= PHONE_NAMES;
    for (const n of pic.nodes) {
      const l = /** @type {any} */ (labels.get(n.ref));
      if (!l.loops.length) continue;
      // on a phone a node type's many loops are one line, or only those open or lit
      const few = !portrait || l.loops.length <= 2;
      const wanted = (/** @type {any} */ x) => few || sel.has(x.ref) || !!x.el.dataset.lit;
      for (const x of l.loops) x.el.hidden = !wanted(x);
      l.folded.hidden = l.loops.some(wanted);
    }
    named.clear();
    const nodes = pic.nodes.map((n) => ({ id: n.ref, color: n.colour ?? colors.node, size: sizeOf(n.count), pinned: true, selected: sel.has(n.ref),
      disabled: !!light && !light.refs.has(n.ref), captions: [], html: /** @type {any} */ (labels.get(n.ref)).el }));
    /** @type {Map<string, boolean>} */ const shownOf = new Map();
    for (const r of pic.rels) shownOf.set(r.ref, relLabels.has(r.ref) && (light ? light.refs.has(r.ref) : everyName || sel.has(r.ref) || (nearNamed && near.has(r.ref))));
    // the names of three or more parallel lines, and on a phone of two, are stacked in one label on the middle one: staggered
    // along the lines, they would not fit
    /** @type {Map<string, HTMLElement | undefined>} */ const carried = new Map();
    for (const r of pic.rels) {
      const together = pic.rels.filter((x) => x.from !== x.to && pairOf(x) === pairOf(r) && shownOf.get(x.ref));
      if (together.length < (portrait ? 2 : 3) || carried.has(r.ref)) continue;
      const key = together.map((x) => `${x.ref}=${light?.marks.get(x.ref) ?? ''}${sel.has(x.ref) ? '*' : ''}`).join(' ');
      let el = stacks.get(key);
      if (!el) {
        el = h('div', { class: 'rl rl-stack', 'aria-hidden': 'true' }, h('span', { class: 'rl-tag', testid: 'onto-rel-label' }, together.map((x) => {
          const m = light?.marks.get(x.ref) ?? '';
          return h('span', { class: `rl-row${m.includes('!') ? ' bad' : ''}${sel.has(x.ref) ? ' on' : ''}` }, h('span', { class: 'rl-type' }, x.type), m ? h('span', { class: 'rl-marks' }, m) : null);
        })));
        stacks.set(key, el);
      }
      together.forEach((x, i) => carried.set(x.ref, i === Math.floor((together.length - 1) / 2) ? el : undefined));
    }
    const rels = [
      ...pic.rels.map((r) => {
        const on = sel.has(r.ref);
        const off = !!light && !light.refs.has(r.ref);
        const marks = light?.marks.get(r.ref) ?? '';
        const label = relLabels.get(r.ref);
        const shown = !!shownOf.get(r.ref);
        if (label && shown) {
          label.marks.textContent = marks;
          label.marks.hidden = !marks;
          label.el.classList.toggle('bad', marks.includes('!'));
          label.el.classList.toggle('on', on);
          named.set(r.ref, marks ? `${r.type} ${marks}` : r.type);
        }
        const html = carried.has(r.ref) ? carried.get(r.ref) : shown ? label?.el : undefined;
        return { id: r.ref, from: r.from, to: r.to, captions: [], captionHtml: html, captionSize: 3,
          color: on || (!light && near.has(r.ref)) ? colors.hl : colors.edge, width: on ? 3 : !light && near.has(r.ref) ? 2 : light && !off ? 2 : 1.2, selected: on, disabled: off };
      }),
      ...pic.roles.map((r) => {
        const el = relLabels.get(r.key)?.el;
        // "is a" and "may be" on a line more wide than tall sit near the shared label they lead to, out of the way of the
        // member's own label (NVL turns a caption so it reads left to right, so toward the shared label is right or left)
        const a = at(/** @type {any} */ (pic.nodes.find((n) => n.ref === r.from)));
        const b = at(/** @type {any} */ (pic.nodes.find((n) => n.ref === r.to)));
        el?.style.setProperty('--rl-shift', `${Math.abs(b.y - a.y) > Math.abs(b.x - a.x) ? 0 : b.x < a.x ? -ROLE_SHIFT : ROLE_SHIFT}%`);
        return { id: r.key, from: r.from, to: r.to, captions: [], captionHtml: !light && (everyName || sel.has(r.from) || sel.has(r.to)) ? el : undefined,
          captionSize: 1.5, color: colors.role, width: 0.8, disabled: !!light };
      }),
    ];
    return { nodes, rels };
  }
  /** The name each relationship type shows on its line now (a loop's is on its label), for a browser test. @type {Map<string, string>} */
  const named = new Map();
  /** A phone's stacked labels of parallel lines, by what they hold. @type {Map<string, HTMLElement>} */
  const stacks = new Map();
  function sync(moved = false) {
    if (!nvl) return;
    const { nodes, rels } = specs();
    nvl.addAndUpdateElementsInGraph(nodes, rels);
    if (moved) nvl.setNodePositions(pic.nodes.map((n) => ({ id: n.ref, ...at(n) })));
  }
  /**
   * The labels read at one size on screen at any zoom, between LABEL_PX's bounds. NVL scales an html
   * overlay by the camera's scale itself, whatever the pixel ratio (D40).
   * @param {number} scale the camera's (NVL's getScale lags a frame behind setZoomAndPan)
   */
  function labelSize(scale) {
    if (!nvl) return;
    const z = scale;
    const px = Math.max(LABEL_PX.least, Math.min(LABEL_PX.most, LABEL_PX.perZoom * z));
    graph.style.setProperty('--nl-size', `${(px / Math.max(0.05, z)).toFixed(2)}px`);
  }
  /** @param {boolean} [force] */
  function fit(force = false) {
    if (!nvl || (handsOff && !force)) return;
    if (force) handsOff = false;
    const box = graph.getBoundingClientRect();
    const tall = box.height > box.width * 1.15;
    if (tall !== portrait) { portrait = tall; sync(true); }
    const f = frameOf(pic.nodes.map((n) => ({ ...at(n), size: sizeOf(n.count) })), box, dpr);
    if (f) {
      nvl.setZoomAndPan(f.scale, f.x, f.y); labelSize(f.scale);
      roomFor(f.scale);
    }
  }
  /** Every name at once only where the camera leaves room for it (NAME_ALL): a zoom in names more, a zoom out fewer. @param {number} scale */
  function roomFor(scale) {
    const room = scale >= NAME_ALL;
    if (room !== roomy) { roomy = room; sync(); }
  }
  /** @param {number} k */
  function zoomBy(k) {
    if (!nvl) return;
    handsOff = true;
    const p = nvl.getPan();
    const to = Math.min(4, Math.max(0.15, nvl.getScale() * k));
    nvl.setZoomAndPan(to, p.x, p.y);
    labelSize(to);
    roomFor(to);
  }
  /** @param {string} ref @returns {[string, string] | null} */
  function tipFor(ref) {
    const e = /** @type {any} */ (entry(doc, ref, ctx.counts));
    if (!e) return null;
    const first = (/** @type {string} */ t) => { const m = /^.*?[.:](?=\s|$)/.exec(t ?? ''); return m ? m[0].replace(/:$/, '.') : t ?? ''; };
    return [e.kind === 'relationship' ? e.pattern : `${e.title}${e.count !== null ? ` · ${fmt(e.count)}` : ''}`, first(e.description)];
  }

  async function startPicture() {
    let lib;
    try {
      lib = await ctx.loadNvl();
    } catch (e) {
      graph.append(h('p', { class: 'note bad pad' }, `The picture could not load: ${String(/** @type {any} */ (e)?.message ?? e)}`));
      return;
    }
    // NVL styles the element it is given, so it gets one of its own inside the panel
    const canvasBox = h('div', { class: 'nvl' });
    graph.append(canvasBox);
    nvl = new lib.NVL(canvasBox, [], [], options());
    const click = new lib.ClickInteraction(nvl, { selectOnClick: false });
    const hover = new lib.HoverInteraction(nvl, { drawShadowOnHover: true });
    handlers = [new lib.PanInteraction(nvl), new lib.DragNodeInteraction(nvl), hover, click];
    const real = (/** @type {any} */ el) => (el && !String(el.id).startsWith('role:') ? String(el.id) : null);
    click.updateCallback('onNodeClick', (/** @type {any} */ n) => { const r = real(n); if (r) actions.openEntry(r); });
    click.updateCallback('onRelationshipClick', (/** @type {any} */ r) => { const x = real(r); if (x) actions.openEntry(x); });
    hover.updateCallback('onHover', (/** @type {any} */ el, /** @type {any} */ _hits, /** @type {MouseEvent} */ ev) => {
      const t = real(el) ? tipFor(/** @type {string} */ (real(el))) : null;
      if (!t || !ev) { tip.hidden = true; return; }
      tip.replaceChildren(h('div', { class: 'tip-kind' }, t[0]), h('div', null, t[1]));
      tip.hidden = false;
      const box = stage.getBoundingClientRect();
      tip.style.left = `${Math.min(Math.max(8, ev.clientX - box.left - 140), Math.max(8, box.width - 290))}px`;
      const y = ev.clientY - box.top;
      if (y + 120 > box.height) { tip.style.top = ''; tip.style.bottom = `${box.height - y + 14}px`; } else { tip.style.bottom = ''; tip.style.top = `${y + 18}px`; }
    });
    graph.addEventListener('pointerleave', () => { tip.hidden = true; });
    graph.addEventListener('pointerdown', () => { handsOff = true; }, { passive: true });
    portrait = graph.getBoundingClientRect().height > graph.getBoundingClientRect().width * 1.15;
    sync(true);
    fit(true);
    new ResizeObserver(() => fit()).observe(graph);
  }

  // ---- the legend ---------------------------------------------------------------------------------

  function drawLegend() {
    const light = lighting();
    const items = [
      h('li', null, h('span', { class: 'lg-key' }, h('i', { class: 'lg-circle' })), h('span', null, h('b', null, 'A circle'), ' is a node type, labelled under it, sized by how many the store holds.')),
      h('li', null, h('span', { class: 'lg-key' }, h('i', { class: 'lg-arrow' })), h('span', null, h('b', null, 'An arrow'), ' is a relationship type, from where it starts to where it ends, named on the line; where the picture is small, only those of the open entry are. One that starts and ends at the same node type is named under its label, after ↻.')),
      h('li', null, h('span', { class: 'lg-key' }, h('i', { class: 'lg-role' })), h('span', null, h('b', null, 'A thin line'), ' marked “is a” or “may be” joins a node type to a shared label it always or sometimes carries.')),
      h('li', null, h('span', { class: 'lg-key' }, h('i', { class: 'lg-ring' })), h('span', null, h('b', null, 'A ring'), ' marks what the open entry is drawn as.')),
    ];
    if (light?.kind === 'search') items.push(h('li', null, h('span', { class: 'lg-key' }, h('i', { class: 'lg-circle lg-off' })), h('span', null, h('b', null, 'Greyed'), ': not found by this search; the rest was found, or reached from a hit.')));
    if (light?.kind === 'ask') {
      items.push(
        h('li', null, h('span', { class: 'lg-key' }, h('span', { class: 'lg-mark' }, 'A'), h('span', { class: 'lg-mark' }, 'B')), h('span', null, h('b', null, 'A'), ' marks what the schema-only query used, ', h('b', null, 'B'), ' what the grounded query used; greyed, what neither used.')),
        h('li', null, h('span', { class: 'lg-key' }, h('span', { class: 'lg-mark bad' }, '!')), h('span', null, h('b', null, '!'), ' marks a part a query used against the document\'s rules (the list below says how).')));
      if (light.overlay?.retrieval) items.push(h('li', null, h('span', { class: 'lg-key' }, h('span', { class: 'lg-mark' }, 'R')), h('span', null, h('b', null, 'R'), ' marks what retrieval gave the focused prompt.')));
    }
    const swatches = themes(doc).map((t) => h('li', { class: 'lg-theme' }, h('span', { class: 'lg-sws' }, t.nodes.map((n) => h('i', { class: 'sw', style: `background:${n.colour ?? 'var(--g-node)'}`, title: `:${n.label}` }))), h('span', null, t.theme)));
    legend.replaceChildren(h('h2', null, 'What the picture shows'), h('ul', { class: 'lg-list' }, items),
      h('p', { class: 'lg-colours-title' }, 'Colours are the document\'s own, one family for each part of the model:'), h('ul', { class: 'lg-themes' }, swatches));
  }

  // ---- what is lit: a search's answer, or what an ask's queries used ------------------------------------

  /** @param {string} ref @param {string} [text] @param {string} [cls] */
  const link = (ref, text, cls = 'entry-link') => h('button', { type: 'button', class: `${cls}${/^(guidance|cookbook|vocabulary):/.test(ref) && cls === 'entry-link' ? ' prose' : ''}`, dataset: { ref }, on: { click: () => actions.openEntry(ref) } }, text ?? displayName(doc, ref));
  const outside = (/** @type {string} */ url) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url.replace(/^https?:\/\//, ''));

  function drawSearchStatus() {
    const s = store.get().search;
    const e = store.get().embedder;
    searchStatus.dataset.mode = s?.mode ?? '';
    searchStatus.dataset.source = s?.source ?? '';
    searchStatus.dataset.state = s?.state ?? 'idle';
    searchStatus.classList.toggle('warn', s?.state === 'done' && s.mode === 'words');
    for (const b of searchChips.querySelectorAll('.chip')) b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.text === s?.text);
    if (!s) { searchStatus.textContent = 'Words a person might use, or a whole question: it finds the parts of the model by what they are called and by what they mean, as the focused prompt\'s retrieval does.'; return; }
    if (s.state === 'running') {
      const fetching = e?.state === 'loading' && e.total > 0 && e.loaded < e.total;
      searchStatus.textContent = e?.text === s.text ? (fetching ? `Embedding your words in this tab: fetching ${EMBEDDER} once, ${fmt(Math.round(e.loaded / 1e6))} of ${EMBEDDER_MB} MB…` : `Embedding your words in this tab with ${EMBEDDER}…`) : 'Searching…';
      return;
    }
    if (s.state === 'failed') { searchStatus.textContent = `The search failed: ${s.error}`; return; }
    const v = searchView(s.result, doc);
    const how = s.mode === 'hybrid'
      ? `by its words and by its meaning (${s.source === 'tab' ? `its vector was made in this tab by ${EMBEDDER}` : 'its vector came with the page'})`
      : `by its words alone, because ${s.reason ?? 'there is no vector for it'}. A search worded away from the ontology's names may find little this way`;
    searchStatus.textContent = v.total ? `${plural(v.total, 'part')} of the model for “${s.text}”, found ${how}.${v.below ? ' Nothing is called by these words or close in meaning, so these are the nearest by meaning.' : ''}`
      : `Nothing found for “${s.text}”, searched ${how}.`;
  }

  function drawPanel() {
    const s = store.get();
    const light = lighting();
    litBar.hidden = !light && !(s.lit === 'search' && s.search);
    litBar.dataset.lit = s.lit ?? '';
    panel.replaceChildren();
    panel.hidden = true;
    if (s.lit === 'search' && s.search) {
      litText.textContent = s.search.state === 'done' ? `Lit: what the search for “${s.search.text}” found.` : `Searching for “${s.search.text}”…`;
      if (light?.kind !== 'search') return;
      const v = /** @type {NonNullable<typeof light.view>} */ (light.view);
      panel.hidden = false;
      panel.dataset.kind = 'search';
      panel.append(h('h2', null, `Found for “${s.search.text}”`));
      if (!v.groups.length) panel.append(h('p', { class: 'note' }, 'Nothing: no part of the model is called by these words, and the meaning search was not available.'));
      for (const g of v.groups) {
        panel.append(h('section', { class: 'found', testid: 'onto-search-group', dataset: { group: g.id } }, h('h3', null, g.title, h('span', { class: 'count' }, String(g.items.length))),
          h('ul', null, g.items.map((it) => h('li', { testid: 'onto-search-item', dataset: { ref: it.ref } }, link(it.ref, it.name),
            h('span', { class: 'why' }, it.why.slice(0, 2).join(' · ') + (it.why.length > 2 ? ` · and ${it.why.length - 2} more` : '')))))));
      }
      return;
    }
    if (light?.kind === 'ask') {
      const o = /** @type {NonNullable<typeof light.overlay>} */ (light.overlay);
      litText.replaceChildren('Lit: what the two queries for ', h('q', null, o.question), ' used. ', h('span', { class: 'lg-mark' }, 'A'), ' schema only, ', h('span', { class: 'lg-mark' }, 'B'), ' grounded.');
      panel.hidden = false;
      panel.dataset.kind = 'ask';
      const a = new Set(o.sides.schema?.refs ?? []);
      const b = new Set(o.sides.grounded?.refs ?? []);
      const chips = (/** @type {string[]} */ refs) => h('ul', { class: 'used' }, refs.map((r) => h('li', { testid: 'onto-uses-item', dataset: { ref: r } }, link(r))));
      const groups = [
        ['both', 'Both queries used', [...a].filter((r) => b.has(r))],
        ['schema', 'Only the schema-only query (A) used', [...a].filter((r) => !b.has(r))],
        ['grounded', 'Only the grounded query (B) used', [...b].filter((r) => !a.has(r))],
      ];
      panel.append(h('h2', null, 'What each query used'));
      if (!o.sides.schema && !o.sides.grounded) panel.append(h('p', { class: 'note' }, 'Neither side wrote a query to read.'));
      for (const [id, title, refs] of /** @type {Array<[string, string, string[]]>} */ (groups)) {
        if (refs.length) panel.append(h('section', { class: 'found', testid: 'onto-uses-group', dataset: { group: id } }, h('h3', null, title, h('span', { class: 'count' }, String(refs.length))), chips(refs)));
      }
      const misused = /** @type {Array<{v: string, m: any}>} */ ([]);
      for (const v of ['schema', 'grounded']) for (const m of o.sides[v]?.misused ?? []) misused.push({ v, m });
      panel.append(h('section', { class: 'found', testid: 'onto-misused', dataset: { count: String(misused.length) } }, h('h3', null, 'Used against the document\'s rules', h('span', { class: 'count' }, String(misused.length))),
        misused.length ? h('ul', { class: 'misused' }, misused.map(({ v, m }) => h('li', { testid: 'onto-misused-item', dataset: { ref: m.ref, side: v, rule: m.rule } },
          h('span', { class: 'lg-mark bad', title: v === 'schema' ? 'the schema-only query' : 'the grounded query' }, v === 'schema' ? 'A' : 'B'), h('span', { class: 'mis-text' }, cap(m.message), ' ', link(m.ref)))))
          : h('p', { class: 'note small' }, 'Nothing: the linter found no use against the document in either query.')));
      if (o.retrieval) {
        panel.append(h('section', { class: 'found', testid: 'onto-retrieved', dataset: { count: String(o.retrieval.length) } }, h('h3', null, 'What retrieval gave the focused prompt (R)', h('span', { class: 'count' }, String(o.retrieval.length))),
          h('ul', null, o.retrieval.map((/** @type {any} */ e) => h('li', { testid: 'onto-retrieved-item', dataset: { ref: e.ref, score: e.score === null ? '' : String(e.score) } }, link(e.ref, e.name), h('span', { class: 'why' }, e.why.slice(0, 2).join(' · ')))))));
      }
      return;
    }
    litText.textContent = '';
  }

  // ---- the entry ----------------------------------------------------------------------------------

  /** The profile shown now, and the entry it belongs to. @type {{ref: string, slots: Map<string, HTMLElement>} | null} */
  let showing = null;
  /** The open entry's line about its checks (D50), redrawn as a run of them comes back. @type {HTMLElement | null} */
  let checkLine = null;

  function drawCheckLine() {
    if (!checkLine) return;
    const ref = /** @type {string} */ (checkLine.dataset.ref);
    const ids = entryChecks(doc, ref, ctx.checkIds);
    const c = store.get().checks;
    const got = ids.map((id) => c.results[id]).filter(Boolean);
    const broken = got.filter((r) => r.error || r.violations > 0).length;
    const ran = got.length === ids.length && ids.length > 0;
    checkLine.dataset.checks = String(ids.length);
    checkLine.dataset.held = ran ? String(ids.length - broken) : '';
    const words = !ids.length ? 'The document states no rule of its own here that the store could break.'
      : ran ? `${plural(ids.length, 'check')} of its rules ran on the store in this tab: ${broken ? `${fmt(broken)} broken` : 'every one holds'}.`
        : `${plural(ids.length, 'check')} of its rules can be run on the store in this tab.`;
    // replaceChildren, unlike h(), prints a null as the word "null": an entry without checks gets no link, and nothing in its place
    checkLine.replaceChildren(h('span', { class: `ck-mark ${ran ? (broken ? 'bad' : 'ok') : ''}`, 'aria-hidden': 'true' }, ran ? (broken ? '✗' : '✓') : '·'), h('span', null, `${words} `),
      ...(ids.length ? [h('button', { type: 'button', class: 'link', testid: 'onto-checks-link', on: { click: () => actions.showChecks(ref) } }, ran ? 'See them' : 'See them in Checks')] : []));
  }

  /** The words a profile's slot shows while Relate has not counted it yet. */
  const pending = () => {
    const e = store.get().engine;
    const p = store.get().progress;
    if (e?.phase === 'failed') return 'Not available: the store failed to build.';
    if (e?.phase !== 'complete') {
      const frac = p ? Math.round(100 * Math.min(1, ((p.step - 1) + (p.rows ? p.done / p.rows : 1)) / p.steps)) : 0;
      return `Not counted yet: the store in this tab is still loading (${frac}%). The figures appear when it is in.`;
    }
    return 'Counting in the store…';
  };

  /** A statement behind a figure, to read. @param {any} st */
  const queryBlock = (st) => h('div', { class: 'fig-q' }, h('p', { class: 'note small' }, cap(st.what), Object.keys(st.params ?? {}).length ? ` (parameters: ${Object.entries(st.params).map(([k, v]) => `$${k} = ${Array.isArray(v) ? `a list of ${v.length}` : JSON.stringify(v)}`).join(', ')})` : ''), cypherBlock(st.cypher));
  /** @param {any} profile @param {string[]} keys */
  const queries = (profile, keys) => {
    const sts = profile.statements.filter((/** @type {any} */ s) => keys.includes(s.key));
    return sts.length ? h('details', { class: 'fig-query', testid: 'onto-query' }, h('summary', null, sts.length === 1 ? 'The query behind this' : `The ${sts.length} queries behind this`), ...sts.map(queryBlock)) : null;
  };

  /** A bar of how many carry a property, with the number in words beside it. @param {number} part @param {number} whole */
  const meter = (part, whole) => h('span', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${Math.round((100 * part) / Math.max(1, whole))}%` }));

  /**
   * A property's figures from the store.
   * @param {any} f a web/profile.js property figure @param {any} p the entry's property @param {any} profile
   */
  function propertyFigures(f, p, profile) {
    const box = h('div', { class: 'fig', testid: 'onto-figure', dataset: { carried: String(f.carried ?? ''), of: String(f.of ?? '') } });
    if (f.error) { box.append(h('p', { class: 'note small bad' }, `Not counted: ${f.error}`)); return box; }
    const r = rangeWords(f);
    const line = h('p', { class: 'fig-line' }, h('span', { class: 'k' }, 'In the store'), meter(f.carried, f.of ?? f.carried),
      h('span', { class: 'fig-words', testid: 'onto-figure-words' }, `${carriedWords(f)} carry it${f.distinct !== undefined ? ` · ${f.distinct === f.carried && f.carried > 1 ? 'every value different' : `${fmt(f.distinct)} distinct`}` : ''}${r ? ` · ${r}` : ''}`));
    box.append(line);
    if (f.declared) {
      box.append(h('p', { class: `fig-declared ${f.declared.within ? 'ok' : 'bad'}`, testid: 'onto-figure-range', dataset: { within: String(f.declared.within) } },
        h('span', { class: 'mark', 'aria-hidden': 'true' }, f.declared.within ? '✓' : '✗'),
        `${f.declared.within ? 'Within' : 'Outside'} the range the document records, ${f.declared.min ?? '…'} to ${f.declared.max ?? '…'}${f.declared.unit ? ` (${f.declared.unit})` : ''}. ${f.declared.within ? 'The document read these from this slice, so this shows the document still describes it, not a limit the data was held to.' : 'The document no longer describes this slice.'}`));
    }
    const listed = f.values && !(f.distinct === f.carried && f.carried > TOP_LIST_UNIQUE);
    if (listed) {
      const shown = f.rule ? f.values : f.values.slice(0, 8);
      const vs = h('ul', { class: 'fig-values', testid: 'onto-values' }, shown.slice(0, f.rule ? 12 : 8).map((/** @type {any} */ v) => {
        const bad = f.rule === 'one_of' && v.listed === false;
        return h('li', { class: bad ? 'bad' : null, testid: 'onto-value', dataset: { value: v.value ?? '', n: String(v.n), listed: v.listed === undefined ? '' : String(v.listed) } },
          bad ? h('span', { class: 'mark', 'aria-hidden': 'true' }, '!') : null, h('code', null, v.value ?? 'null'), h('span', { class: 'n' }, fmt(v.n)), bad ? h('span', { class: 'sr' }, ' (not one of the allowed values)') : null);
      }));
      box.append(vs);
      if (shown.length > 12) box.append(h('p', { class: 'note small' }, `and ${plural(shown.length - 12, 'more value')}: `, p.vocabulary ? link(p.vocabulary.ref, 'every value, with its meaning and count') : 'see the query below'));
    }
    if (f.unlisted && !f.unlisted.error) {
      const none = !f.unlisted.nodes;
      const words = f.rule === 'one_of'
        ? (none ? `Every value is one of the document's ${fmt(f.listedCount)}.` : `${plural(f.unlisted.nodes, 'node')} (${plural(f.unlisted.distinct, 'value')}) hold a value the document does not allow.`)
        : (none ? (f.by ? 'Every value starts with a character the vocabulary explains.' : `Every value has its meaning in the vocabulary.`)
          : `${plural(f.unlisted.distinct, f.by ? 'first character' : 'value')} of the store ${f.unlisted.distinct === 1 ? 'is' : 'are'} not explained in the vocabulary${f.unlisted.distinct === f.distinct ? '' : ''}.`);
      box.append(h('p', { class: `fig-declared ${none ? 'ok' : f.rule === 'one_of' ? 'bad' : 'neutral'}`, testid: 'onto-figure-unlisted', dataset: { nodes: String(f.unlisted.nodes), rule: f.rule } },
        h('span', { class: 'mark', 'aria-hidden': 'true' }, none ? '✓' : f.rule === 'one_of' ? '✗' : 'i'), words));
    }
    const q = queries(profile, f.queries);
    if (q) box.append(q);
    return box;
  }

  /** @param {any} p @param {string | null} focus */
  function propertyRow(p, focus) {
    const badge = (/** @type {string} */ cls, /** @type {string} */ text, /** @type {string} */ title) => h('span', { class: `badge ${cls}`, title }, text);
    const badges = h('span', { class: 'badges' },
      p.key ? badge('b-key', 'key', 'Every node has it, and no two share a value: the store finds a node by it') : null,
      p.required && !p.key ? badge('b-required', 'required', 'Every node has it (an EXISTS constraint)') : null,
      p.unique && !p.key ? badge('b-unique', 'unique', 'No two share a value (a UNIQUE constraint)') : null,
      p.constraints.filter((/** @type {string} */ c) => /\(/.test(c)).map((/** @type {string} */ c) => badge('b-other', c.toLowerCase(), c)),
      p.indexes.map((/** @type {any} */ ix) => badge('b-index', ix.type === 'RANGE' ? 'range index' : ix.type === 'FULLTEXT' ? 'full-text index' : ix.type === 'VECTOR' ? 'vector index' : `${ix.type.toLowerCase()} index`, `Indexed: ${ix.name}`)));
    const body = h('div', { class: 'p-body' });
    if (p.description) body.append(h('p', { class: 'p-desc' }, p.description));
    const facts = h('dl', { class: 'p-facts' });
    const fact = (/** @type {string} */ k, /** @type {any} */ v) => { if (v) facts.append(h('dt', null, k), h('dd', null, v)); };
    fact('Also called', p.aliases.length ? p.aliases.join(', ') : null);
    if (p.oneOf || p.vocabulary) {
      const values = p.vocabulary ? p.vocabulary.values.map((/** @type {any} */ v) => v[0]) : p.oneOf;
      const allowed = p.oneOf ? `one of ${plural(p.oneOf.length, 'value')}` : `${plural(values.length, 'value')} explained`;
      fact(p.oneOf ? 'Must be' : 'Vocabulary', h('span', null, `${allowed}${p.vocabulary?.shared.length ? `, shared with ${p.vocabulary.shared.map((/** @type {string} */ r) => displayName(doc, r)).join(', ')}` : ''}: `,
        h('span', { class: 'p-oneof' }, (p.oneOf ?? values).slice(0, 4).map((/** @type {string} */ x, /** @type {number} */ i) => [i ? ', ' : '', h('code', null, x)]).flat(), (p.oneOf ?? values).length > 4 ? ', …' : ''),
        p.vocabulary ? [' ', link(p.vocabulary.ref, p.vocabulary.values.length ? 'what each means' : 'the vocabulary')] : null));
    }
    fact('Pattern', p.pattern ? h('code', null, p.pattern) : null);
    fact('Range', p.range ? `${p.range.min ?? '…'} to ${p.range.max ?? '…'}${p.range.unit ? ` ${p.range.unit}` : ''}${p.range.note ? `. ${p.range.note}` : ''}` : null);
    fact('Reference', p.reference ? outside(p.reference) : null);
    if (facts.childElementCount) body.append(facts);
    const slot = h('div', { class: 'fig-slot', dataset: { ref: p.ref } }, h('p', { class: 'note small fig-pending' }, pending()));
    const li = h('li', { class: `prop${focus === p.ref ? ' focus' : ''}`, dataset: { ref: p.ref }, testid: 'onto-property' },
      h('div', { class: 'p-head' }, h('code', { class: 'p-name' }, p.name), h('span', { class: 'p-type' }, `${p.type}${p.dimension ? `(${p.dimension})` : ''}`), badges),
      body, slot);
    return { li, slot };
  }

  /** The rules and worked examples that name an entry. @param {any} e */
  function namedBy(e) {
    const out = [];
    if (e.guidance?.length) {
      out.push(h('h3', null, 'Rules for a query writer', h('span', { class: 'count' }, String(e.guidance.length))),
        h('ul', { class: 'rules' }, e.guidance.map((/** @type {any} */ g) => h('li', { dataset: { ref: g.ref } }, h('span', null, `${g.rule} `), link(g.ref, 'open the rule', 'link open-rule')))));
    }
    if (e.cookbook?.length) {
      out.push(h('h3', null, 'Worked examples', h('span', { class: 'count' }, String(e.cookbook.length))),
        h('ul', { class: 'examples' }, e.cookbook.map((/** @type {any} */ c) => h('li', null, link(c.ref, c.question, 'entry-link q-entry'), c.teaches ? h('span', { class: 'note small' }, ` ${c.teaches}`) : null))));
    }
    return out;
  }

  /** The elements a rule, worked example or vocabulary is about, each a link. @param {any[]} els */
  const aboutList = (els) => h('ul', { class: 'about' }, els.map((x) => h('li', null, x.known ? link(x.ref, x.name) : h('code', null, x.name))));

  /** One end of a relationship type: what the document declares, what the store holds. @param {any} end @param {'from' | 'to'} side */
  function endRow(end, side) {
    const slot = h('td', { class: 'fig-slot', dataset: { ref: `end:${side}` } }, h('span', { class: 'note small fig-pending' }, pending()));
    const tr = h('tr', { testid: 'onto-end', dataset: { side } },
      h('th', { scope: 'row' }, 'Each ', link(end.ref, `:${end.label}`), side === 'from' ? ' going out' : ' coming in'),
      h('td', null, end.declared ? end.declared.words : h('span', { class: 'dim' }, 'no count declared')),
      slot);
    return { tr, slot };
  }

  /** @param {any} end a profile end @param {any} profile */
  function endFigures(end, profile) {
    const box = h('div', { class: 'fig-end', dataset: { holds: end.holds === null ? '' : String(end.holds) } });
    if (end.error) { box.append(h('span', { class: 'note small bad' }, `Not counted: ${end.error}`)); return box; }
    box.append(h('span', { class: 'fig-words', testid: 'onto-end-words' }, `${endWords(end)}; ${fmt(end.none)} of ${fmt(end.nodes)} have none`));
    if (end.distribution.length <= 6) box.append(h('span', { class: 'fig-dist note small' }, ` (${end.distribution.map((/** @type {any} */ d) => `${fmt(d.k)}: ${fmt(d.nodes)}`).join(', ')})`));
    if (end.holds !== null) box.append(h('span', { class: `fig-holds ${end.holds ? 'ok' : 'bad'}` }, h('span', { class: 'mark', 'aria-hidden': 'true' }, end.holds ? '✓' : '✗'), end.holds ? ' holds' : ' does not hold'));
    const q = queries(profile, [end.query]);
    if (q) box.append(q);
    return box;
  }

  function drawEntry() {
    const ref = store.get().entry ?? defaultRef;
    const e = /** @type {any} */ (entry(doc, ref, ctx.counts));
    detail.replaceChildren();
    detail.dataset.ref = e?.ref ?? '';
    detail.dataset.focus = e?.focus ?? '';
    detail.dataset.kind = e?.kind ?? '';
    showing = null;
    if (!e) {
      detail.append(h('p', { class: 'note' }, `The document has no entry ${ref}.`));
      return;
    }
    /** @type {Map<string, HTMLElement>} */ const slots = new Map();
    const role = e.kind === 'node' && e.members.length;
    const countSlot = h('span', { class: 'count', testid: 'onto-count' }, e.kind === 'node' || e.kind === 'relationship' ? (store.get().engine?.phase === 'complete' ? 'counting…' : 'waiting for the store') : '');
    if (e.kind === 'node' || e.kind === 'relationship') slots.set('total', countSlot);
    detail.append(
      h('p', { class: 'kicker' }, role ? 'Shared label' : KIND_WORDS[e.kind]),
      h('h2', { class: 'entry-title', testid: 'onto-entry-title' }, e.kind === 'node' && e.colour ? h('i', { class: 'sw big', style: `background:${e.colour}` }) : null,
        e.kind === 'node' || e.kind === 'relationship' ? h('code', null, e.title) : h('span', { class: 'entry-words' }, cap(e.title)),
        e.kind === 'node' || e.kind === 'relationship' ? countSlot : null));
    if (e.kind === 'relationship') {
      detail.append(h('p', { class: 'pattern' }, h('code', null, '('), link(e.from.ref, `:${e.from.label}`), h('code', null, `)-[:${e.type}]->(`), link(e.to.ref, `:${e.to.label}`), h('code', null, ')')));
    }
    if (e.description) detail.append(h('p', { class: 'entry-desc' }, e.description));
    if (e.kind === 'node' || e.kind === 'relationship' || e.kind === 'vocabulary') {
      checkLine = h('p', { class: 'entry-checks', testid: 'onto-checks', dataset: { ref: e.ref } });
      detail.append(checkLine);
      drawCheckLine();
    } else checkLine = null;

    if (e.kind === 'guidance') {
      detail.append(h('h3', null, 'What it is about'), aboutList(e.elements));
    } else if (e.kind === 'cookbook') {
      detail.append(h('h3', null, 'The query'), cypherBlock(e.cypher), h('h3', null, 'What it uses'), aboutList(e.elements));
    } else if (e.kind === 'vocabulary') {
      detail.append(h('dl', { class: 'facts' }, h('dt', null, 'Of'), h('dd', null, e.elements.map((/** @type {any} */ x, /** @type {number} */ i) => [i ? ', ' : '', link(x.ref, x.name)]).flat()),
        h('dt', null, 'The rule'), h('dd', null, e.oneOf ? `A value must be one of ${plural(e.oneOf.length, 'value')} (one_of); this vocabulary explains ${plural(e.values.length, 'of them', 'of them')}.` : 'No list of allowed values: the vocabulary explains what values mean.')));
      const tbody = h('tbody');
      for (const [val, meaning] of e.values) tbody.append(h('tr', { dataset: { value: val } }, h('td', null, h('code', null, val)), h('td', null, meaning), h('td', { class: 'num fig-slot', dataset: { value: val } }, '…')));
      detail.append(h('h3', null, 'The values, beside the store'),
        h('div', { class: 'table-wrap compact' }, h('table', { class: 'rows vocab-table', testid: 'onto-vocab' }, h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Value'), h('th', { scope: 'col' }, 'What it means'), h('th', { scope: 'col', class: 'num' }, 'In the store'))), tbody)));
      if (e.by) detail.append(h('p', { class: 'note small', testid: 'onto-vocab-by' }, 'The store is counted by the first character of each value: a code such as G06N16/00 counts under G.'));
      const rest = h('div', { class: 'fig-slot', dataset: { ref: 'vocab-rest' } }, h('p', { class: 'note small fig-pending' }, pending()));
      slots.set('vocab-rest', rest);
      detail.append(rest);
      detail.append(...namedBy(e));
    } else {
      const dl = h('dl', { class: 'facts' });
      const fact = (/** @type {string} */ k, /** @type {any} */ v) => { if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) dl.append(h('dt', null, k), h('dd', null, v)); };
      fact('Also called', e.aliases.length ? h('span', { class: 'alias-list' }, e.aliases.map((/** @type {string} */ a) => h('span', { class: 'alias' }, a))) : null);
      if (e.kind === 'node') {
        fact('Label', h('code', null, `:${e.label}`));
        if (e.labels.optional.length) fact('May also carry', e.labels.optional.map((/** @type {any} */ l) => (l.ref ? link(l.ref, `:${l.label}`) : h('code', null, `:${l.label}`))));
        if (e.labels.implied.length) fact('Always also carries', e.labels.implied.map((/** @type {any} */ l) => (l.ref ? link(l.ref, `:${l.label}`) : h('code', null, `:${l.label}`))));
        if (e.members.length) fact('Carried by', e.members.flatMap((/** @type {any} */ m, /** @type {number} */ i) => [i ? ', ' : '', link(m.ref, `:${m.label}`), ` (${m.how === 'implied' ? 'always' : 'sometimes'})`]));
        fact('Key', e.key.length ? e.key.map((/** @type {any} */ k) => link(k.ref, k.name)) : null);
        fact('Theme', e.theme);
      }
      fact('Reference', e.reference ? outside(e.reference) : null);
      detail.append(dl);
      if (e.kind === 'relationship') {
        detail.append(h('div', { class: `direction ${e.direction.undirected ? 'undirected' : ''}`, testid: 'onto-direction', dataset: { undirected: String(e.direction.undirected) } },
          h('p', { class: 'k' }, e.direction.undirected ? 'Match without direction' : 'Direction'), h('p', null, e.direction.words), h('code', null, e.direction.pattern)));
        const tb = h('tbody');
        for (const side of /** @type {const} */ (['from', 'to'])) { const r = endRow(e[side], side); tb.append(r.tr); slots.set(`end:${side}`, r.slot); }
        detail.append(h('h3', null, 'How many, per node at each end'),
          h('div', { class: 'table-wrap compact ends' }, h('table', { class: 'rows ends-table', testid: 'onto-ends' },
            h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'End'), h('th', { scope: 'col' }, 'The document'), h('th', { scope: 'col' }, 'The store'))), tb)),
          h('p', { class: 'note small' }, 'Typical is the median over every node at that end, those with none included.'));
      }
      if (e.kind === 'node' && e.relationships.length) {
        detail.append(h('h3', null, 'Relationships', h('span', { class: 'count' }, String(e.relationships.length))), h('ul', { class: 'rel-list' }, e.relationships.map((/** @type {any} */ r) => h('li', null,
          h('code', null, r.direction === 'out' ? '-[' : '<-['), link(r.ref, `:${r.type}`), h('code', null, r.direction === 'out' ? ']->(' : ']-('), link(r.otherRef, `:${r.other}`), h('code', null, ')')))));
      }
      if (e.properties.length) {
        const list = h('ul', { class: 'props' });
        for (const p of e.properties) { const r = propertyRow(p, e.focus); list.append(r.li); slots.set(p.ref, r.slot); }
        detail.append(h('h3', null, 'Properties ', h('span', { class: 'count' }, String(e.properties.length))), list);
      } else {
        detail.append(h('p', { class: 'note small' }, 'No properties.'));
      }
      detail.append(...namedBy(e));
    }
    if (e.kind === 'guidance' || e.kind === 'cookbook') {
      if (e.kind === 'cookbook') detail.append(h('p', { class: 'note small' }, 'A worked example is one of the document\'s own queries; the grounded prompt carries it whole.'));
    } else {
      showing = { ref: e.ref, slots };
      const mine = showing;
      detail.dataset.profile = 'pending';
      ctx.profile(e.ref).then((profile) => { if (showing === mine) fillProfile(e, profile, slots); }, (err) => {
        if (showing !== mine) return;
        detail.dataset.profile = 'failed';
        for (const s of slots.values()) s.replaceChildren(h('span', { class: 'note small bad' }, `Not counted: ${String(err?.message ?? err)}`));
      });
    }
    for (const b of index.querySelectorAll('.type-chip')) b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.ref === e.ref);
    if (e.focus) {
      // inside the panel only (when it scrolls on its own): scrollIntoView would move the page too
      const row = /** @type {HTMLElement | null} */ (detail.querySelector(`[data-ref="${CSS.escape(e.focus)}"]`));
      if (row && detail.scrollHeight > detail.clientHeight + 4) detail.scrollTop = Math.max(0, row.offsetTop - 80);
    } else detail.scrollTop = 0;
  }

  /** The store's figures, into the slots the entry drew. @param {any} e @param {any} profile @param {Map<string, HTMLElement>} slots */
  function fillProfile(e, profile, slots) {
    detail.dataset.profile = 'done';
    const total = slots.get('total');
    if (total) {
      total.dataset.value = String(profile.total?.value ?? '');
      total.textContent = profile.total?.error ? 'not counted' : `${fmt(profile.total.value)} in the store`;
      total.title = profile.statements.find((/** @type {any} */ s) => s.key === 'total')?.cypher ?? '';
    }
    for (const f of profile.properties) {
      const slot = slots.get(f.ref);
      const p = e.properties?.find((/** @type {any} */ x) => x.ref === f.ref);
      if (slot && p) slot.replaceChildren(propertyFigures(f, p, profile));
    }
    for (const side of /** @type {const} */ (['from', 'to'])) {
      const slot = slots.get(`end:${side}`);
      if (slot && profile.ends?.[side]) slot.replaceChildren(endFigures(profile.ends[side], profile));
    }
    if (e.kind === 'vocabulary') {
      const f = profile.properties.find((/** @type {any} */ x) => x.ref === e.property.ref);
      const counted = new Map((f?.values ?? []).map((/** @type {any} */ v) => [String(v.value), v.n]));
      for (const td of detail.querySelectorAll('td.fig-slot[data-value]')) {
        const value = /** @type {HTMLElement} */ (td).dataset.value ?? '';
        // `missing` is the edges or nodes that lack the property: the holder's count less those that carry it
        const n = value === 'missing' && counted.get(value) === undefined ? (typeof f?.of === 'number' ? f.of - f.carried : undefined) : counted.get(value);
        td.textContent = n === undefined ? '—' : fmt(/** @type {number} */ (n));
        /** @type {HTMLElement} */ (td).dataset.n = String(n ?? 0);
      }
      const rest = slots.get('vocab-rest');
      if (rest && f) {
        const extra = (f.values ?? []).filter((/** @type {any} */ v) => !e.values.some((/** @type {any} */ x) => x[0] === v.value));
        const box = h('div', { class: 'fig', testid: 'onto-vocab-rest', dataset: { extra: String(extra.length) } });
        box.append(h('p', { class: 'fig-line' }, h('span', { class: 'k' }, 'In the store'), h('span', { class: 'fig-words' }, `${carriedWords(f)} carry it${f.distinct === undefined ? '' : `, ${fmt(f.distinct)} distinct ${f.by ? 'codes' : f.distinct === 1 ? 'value' : 'values'}`}.`)));
        if (extra.length) {
          const one = e.oneOf ? 'Values the store holds that this vocabulary does not explain (the one_of allows them):' : 'Values the store holds that this vocabulary does not explain:';
          box.append(h('p', { class: 'note small' }, one), h('ul', { class: 'fig-values' }, extra.slice(0, 16).map((/** @type {any} */ v) => h('li', null, h('code', null, v.value), h('span', { class: 'n' }, fmt(v.n))))),
            ...(extra.length > 16 ? [h('p', { class: 'note small' }, `and ${plural(extra.length - 16, 'more value')}${f.values.length >= 60 ? ' (the first 60 values counted)' : ''}.`)] : []));
        } else box.append(h('p', { class: 'fig-declared ok' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, '✓'), 'Every value the store holds is one this vocabulary explains.'));
        const q = queries(profile, f.queries);
        if (q) box.append(q);
        rest.replaceChildren(box);
      }
    }
  }

  /** The words of every slot still waiting, when the store's progress moves. */
  function refreshPending() {
    for (const el of detail.querySelectorAll('.fig-pending')) el.textContent = pending();
    for (const el of detail.querySelectorAll('[data-testid="onto-count"]:not([data-value])')) el.textContent = store.get().engine?.phase === 'complete' ? 'counting…' : 'waiting for the store';
  }

  // ---- the document's own check -------------------------------------------------------------------

  let validated = false;
  async function validate() {
    if (validated) return;
    validated = true;
    try {
      const r = await ctx.validate();
      if (!r) { status.textContent = ''; return; }
      const core = r.counts.core ?? 0;
      const decode = r.counts.decode ?? 0;
      const others = Object.entries(r.counts).filter(([k, n]) => k !== 'core' && k !== 'decode' && n > 0);
      status.textContent = decode ? `The Ontology Graph Spec SDK ${r.sdk} cannot decode it: ${r.issues[0]?.message ?? ''}`
        : `Checked by the Ontology Graph Spec SDK ${r.sdk}: it decodes, ${core ? `with ${plural(core, 'core issue')}` : 'with no core issue'}${others.length ? `; ${others.map(([k, n]) => `${k} ${n}`).join(', ')} in the stricter sets` : ', and no issue in the stricter sets'}.`;
      status.dataset.state = decode || core ? 'bad' : 'ok';
    } catch (e) {
      status.textContent = `The SDK check did not run: ${String(/** @type {any} */ (e)?.message ?? e)}`;
      status.dataset.state = 'bad';
    }
  }

  // ---- the view -----------------------------------------------------------------------------------

  /** An entry that was asked for: keyboard focus goes to it, and the page scrolls to it where the panel is not beside the picture. */
  function reveal() {
    if (!store.get().entry || store.get().view !== 'ontology' || store.get().section !== 'explore') return;
    detail.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 1079px)').matches) {
      const row = /** @type {HTMLElement | null} */ (detail.querySelector('.prop.focus'));
      const calm = store.get().still || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      (row ?? detail).scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
    }
  }

  let started = false;
  /** Show the section the store names; NVL starts the first time Explore is shown, Checks mounts the first time it is. */
  function showSection() {
    const id = store.get().section;
    for (const b of sectionTabs.querySelectorAll('[role="tab"]')) {
      const on = /** @type {HTMLElement} */ (b).dataset.section === id;
      b.setAttribute('aria-selected', String(on));
      /** @type {HTMLElement} */ (b).tabIndex = on ? 0 : -1;
      b.classList.toggle('active', on);
    }
    explorePanel.hidden = id !== 'explore';
    checksPanel.hidden = id !== 'checks';
    documentPanel.hidden = id !== 'document';
    root.dataset.section = id;
    if (store.get().view !== 'ontology') return;
    if (id === 'explore') {
      if (!started) { started = true; startPicture(); } else fit();
      reveal();
    } else if (id === 'checks') {
      checks ??= checksSection.mount(checksPanel, ctx);
      checks.show();
    } else {
      documentView ??= documentSection.mount(documentPanel, ctx);
      documentView.show();
    }
  }
  store.on(['section'], () => showSection());
  store.on(['checks'], () => drawCheckLine());
  store.on(['entry'], () => { drawEntry(); sync(); reveal(); });
  store.on(['search', 'lit', 'ask'], (/** @type {any} */ _s, /** @type {Set<string>} */ changed) => {
    if (changed.has('search') || changed.has('lit')) drawSearchStatus();
    if (changed.has('ask') && store.get().lit !== 'ask') return;
    drawPanel(); drawLegend(); sync();
  });
  store.on(['embedder'], () => { if (store.get().search?.state === 'running') drawSearchStatus(); });
  store.on(['engine', 'progress'], refreshPending);
  store.on(['theme'], () => { colors = palette(); if (nvl) { nvl.restart(options(), true); sync(true); fit(); } });
  drawEntry();
  drawSearchStatus();
  drawPanel();
  drawLegend();
  return {
    show() {
      validate();
      showSection();
    },
    /** What the Checks section holds, for a browser test. */
    checksStats: () => checks?.stats?.() ?? null,
    /** What the Document section holds, for a browser test. */
    documentStats: () => documentView?.stats?.() ?? null,
    /** What NVL holds, for a browser test (NVL draws to a canvas: 03's N5). */
    stats() {
      if (!nvl) return null;
      const box = graph.getBoundingClientRect();
      const scale = nvl.getScale();
      const outside = nvl.getNodes().filter((/** @type {any} */ n) => {
        const r = (n.size ?? 0) * scale / dpr;
        const c = n.clientPosition ?? { x: -1, y: -1 };
        return c.x - r < -1 || c.y - r < -1 || c.x + r > box.width + 1 || c.y + r > box.height + 1;
      }).map((/** @type {any} */ n) => n.id);
      const light = lighting();
      // circles that touch or overlap (centres closer than their radii), for a browser test: the document's positions leave room
      const circles = nvl.getNodes().map((/** @type {any} */ n) => ({ id: String(n.id), x: n.clientPosition?.x ?? 0, y: n.clientPosition?.y ?? 0, r: (n.size ?? 0) * scale / dpr }));
      /** @type {string[]} */ const touching = [];
      circles.forEach((c, i) => circles.slice(i + 1).forEach((d) => { if (Math.hypot(c.x - d.x, c.y - d.y) < c.r + d.r) touching.push(`${c.id} ${d.id}`); }));
      return {
        outside, touching,
        circles: circles.map((c) => ({ id: c.id, x: Math.round(c.x), y: Math.round(c.y), r: Math.round(c.r) })),
        box: { width: Math.round(box.width), height: Math.round(box.height) },
        portrait,
        camera: { scale, pan: nvl.getPan() },
        ys: nvl.getNodes().map((/** @type {any} */ n) => [n.id, Math.round(n.clientPosition?.y ?? -1)]).sort((a, b) => a[1] - b[1]).filter((_x, i, a) => i === 0 || i === a.length - 1),
        nodes: nvl.getNodes().length,
        relationships: nvl.getRelationships().filter((/** @type {any} */ r) => !String(r.id).startsWith('role:')).length,
        selected: [...nvl.getNodes().filter((/** @type {any} */ n) => n.selected).map((/** @type {any} */ n) => n.id), ...nvl.getRelationships().filter((/** @type {any} */ r) => r.selected).map((/** @type {any} */ r) => r.id)].sort(),
        lit: light ? { kind: light.kind, on: [...nvl.getNodes(), ...nvl.getRelationships()].filter((/** @type {any} */ x) => !x.disabled && !String(x.id).startsWith('role:')).map((/** @type {any} */ x) => x.id).sort(),
          marks: Object.fromEntries([...light.marks].sort(([a], [b]) => (a < b ? -1 : 1))) } : null,
        captions: Object.fromEntries(pic.rels.map((r) => [r.ref, named.get(r.ref) ?? ''])),
      };
    },
    destroy() { for (const x of handlers) x.destroy(); nvl?.destroy(); },
  };
}

/** A text property with every value different is described by its count, not by a list of values seen once. */
const TOP_LIST_UNIQUE = 1;
