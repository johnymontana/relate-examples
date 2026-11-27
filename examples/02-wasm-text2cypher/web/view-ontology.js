// @ts-check
/**
 * view-ontology.js (NOTES D28): the Ontology view, first version. The companies model drawn with NVL from the
 * document's own extensions.display (where each node type sits, in its colour; sized by how many the
 * store holds), with an index of every node and relationship type beside it, and the entry the store's
 * `entry` names: its description, aliases, reference, labels, ends, properties (types, constraints,
 * indexes, vocabularies, patterns, ranges) and the rules and worked examples that name it.
 *
 *   mount(root, ctx)  ->  {show()}: NVL starts on the first show (it needs the panel's size)
 *
 * Every word comes from web/ontology.js (picture, entry), a function of the document. Selecting in
 * the picture, the index or a link sets the store's `entry` through ctx.actions.openEntry, so the
 * Ask view's links land here the same way. The picture uses NVL's `free` layout, so a node stays
 * where the document puts it (03's N7), and NVL works in device pixels (03's N6): positions and the
 * camera are multiplied by the pixel ratio. NVL draws to a canvas; a test reads its state back
 * through stats().
 */
import { fmt, h, plural } from './dom.js';
import { entry, picture } from './ontology.js';

const NODE_MIN = 40;
const NODE_MAX = 76;

/** A relationship type's caption on a line is cut to the line (03's N1): keep the type whole elsewhere. */
const KIND_WORDS = /** @type {Record<string, string>} */ ({ node: 'Node type', relationship: 'Relationship type' });

/** The graph's colours, read from the page's CSS (so they follow the theme). */
function palette() {
  const css = getComputedStyle(document.documentElement);
  const v = (/** @type {string} */ name) => css.getPropertyValue(`--g-${name}`).trim();
  return { edge: v('edge'), role: v('role'), hl: v('hl'), gap: v('gap'), disabled: v('disabled'), disabledFont: v('disabled-font'), node: v('node') };
}

/**
 * Where a camera should be to show these nodes whole, as example 03 frames its picture: their box,
 * radii included, fitted into the panel with a margin, never magnified past `most`.
 * @param {Array<{x: number, y: number, size: number}>} held layout units @param {{width: number, height: number}} box CSS pixels
 * @param {number} dpr @param {{margin?: number, most?: number}} [limits]
 */
function frameOf(held, box, dpr, { margin = 28, most = 1.4 } = {}) {
  if (!held.length || box.width < 10 || box.height < 10) return null;
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const n of held) {
    const r = n.size * dpr;
    x0 = Math.min(x0, n.x - r); y0 = Math.min(y0, n.y - r); x1 = Math.max(x1, n.x + r); y1 = Math.max(y1, n.y + r);
  }
  const fit = dpr * Math.min((box.width - 2 * margin) / Math.max(1, x1 - x0), (box.height - 2 * margin) / Math.max(1, y1 - y0));
  return { scale: Math.min(fit, most), x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}

/**
 * @param {HTMLElement} root
 * @param {{store: any, actions: any, doc: any, counts: Record<string, number>, loadNvl: () => Promise<any>,
 *   validate: () => Promise<{sdk: string, counts: Record<string, number>, issues: any[]} | null>, documentUrl: string}} ctx
 */
export function mount(root, ctx) {
  const { store, actions, doc } = ctx;
  const pic = picture(doc, ctx.counts);
  const byRef = new Map(pic.nodes.map((n) => [n.ref, n]));
  const maxCount = Math.max(1, ...pic.nodes.map((n) => n.count ?? 1));
  const sizeOf = (/** @type {number | null} */ c) => Math.round(NODE_MIN + (NODE_MAX - NODE_MIN) * Math.log10((c ?? 1) + 1) / Math.log10(maxCount + 1));

  // ---- the frame ----------------------------------------------------------------------------------

  const status = h('p', { class: 'note onto-status', testid: 'onto-status' }, 'Checking the document with the Ontology Graph Spec SDK…');
  const head = h('div', { class: 'onto-head' },
    h('h1', null, 'The ontology'),
    h('p', { class: 'lede' }, `The companies model, written down as an Ontology Graph Spec 1.1 document: ${plural(pic.nodes.length, 'node type')} and ${plural(pic.rels.length, 'relationship type')}, each with what it means, what people call it, the values it takes and the rules a query writer should follow. The same document builds the store, grounds the prompt, drives the linter and explains every difference on the Ask view.`),
    h('p', { class: 'onto-links' }, h('a', { href: ctx.documentUrl, target: '_blank', rel: 'noopener', testid: 'onto-document' }, 'Read the document (YAML)'), status));
  const graph = h('div', { class: 'onto-graph', testid: 'onto-graph', role: 'img', 'aria-label': 'The ontology drawn as a graph: node types as circles, relationship types as arrows. Use the index below it, or the keyboard, to open one.' });
  const tip = h('div', { class: 'tip', hidden: true });
  const zoom = h('div', { class: 'zoom' },
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom in', title: 'Zoom in', on: { click: () => zoomBy(1.25) } }, '+'),
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom out', title: 'Zoom out', on: { click: () => zoomBy(0.8) } }, '−'),
    h('button', { type: 'button', class: 'icon fit', 'aria-label': 'Fit the picture', title: 'Fit', on: { click: () => fit(true) } }, 'fit'));
  const stage = h('div', { class: 'onto-stage' }, graph, tip,
    h('div', { class: 'onto-foot' }, h('p', { class: 'onto-legend' }, 'Circles are node types, sized by how many the store holds; arrows are relationship types; thin lines lead to a shared label. Drag to move, click to open.'), zoom));
  const index = h('nav', { class: 'onto-index', testid: 'onto-index', 'aria-label': 'Every node and relationship type' },
    h('h2', null, 'Node types'),
    h('div', { class: 'chips' }, pic.nodes.map((n) => h('button', { type: 'button', class: 'chip type-chip', dataset: { ref: n.ref }, testid: 'onto-index-item', on: { click: () => actions.openEntry(n.ref) } },
      h('i', { class: 'sw', style: `background:${n.colour ?? 'var(--g-node)'}` }), `:${n.label}`))),
    h('h2', null, 'Relationship types'),
    h('div', { class: 'chips' }, pic.rels.map((r) => h('button', { type: 'button', class: 'chip type-chip mono', dataset: { ref: r.ref }, testid: 'onto-index-item', on: { click: () => actions.openEntry(r.ref) } }, `:${r.type}`))));
  const detail = h('aside', { class: 'onto-detail', testid: 'onto-entry', 'aria-live': 'polite', tabindex: '-1' });
  root.append(head, h('div', { class: 'onto-main' }, h('div', { class: 'onto-left' }, stage, index), detail));

  // ---- the picture (NVL) --------------------------------------------------------------------------

  /** @type {any} */ let nvl = null;
  /** @type {any[]} */ let handlers = [];
  let colors = palette();
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  let handsOff = false;

  const options = () => ({
    layout: 'free', renderer: 'canvas', initialZoom: 1, minZoom: 0.15, maxZoom: 4, disableTelemetry: true, disableWebWorkers: true,
    styling: { defaultRelationshipColor: colors.edge, selectedBorderColor: colors.hl, selectedInnerBorderColor: colors.gap, dropShadowColor: colors.hl,
      disabledItemColor: colors.disabled, disabledItemFontColor: colors.disabledFont },
  });
  const selectedRef = () => entry(doc, store.get().entry ?? 'node:organization', ctx.counts)?.ref ?? null;
  function specs() {
    const sel = selectedRef();
    const near = new Set();
    if (sel?.startsWith('node:')) for (const r of pic.rels) if (r.from === sel || r.to === sel) near.add(r.ref);
    // a hub's many arrows would print their types over each other: its entry lists them, and the picture names only the one selected
    const crowded = near.size > 6;
    const nodes = pic.nodes.map((n) => ({ id: n.ref, color: n.colour ?? colors.node, size: sizeOf(n.count), pinned: true, selected: n.ref === sel, captionSize: 1, captionAlign: 'bottom', captions: [{ value: n.label, styles: ['bold'] }] }));
    const rels = [
      ...pic.rels.map((r) => ({ id: r.ref, from: r.from, to: r.to, captions: crowded && r.ref !== sel ? [] : [{ value: r.type }], captionSize: 2, color: r.ref === sel || near.has(r.ref) ? colors.hl : colors.edge, width: r.ref === sel ? 3 : near.has(r.ref) ? 2 : 1.2, selected: r.ref === sel })),
      ...pic.roles.map((r) => ({ id: r.key, from: r.from, to: r.to, captions: [{ value: r.how === 'implied' ? 'is a' : 'may be' }], captionSize: 1, color: colors.role, width: 0.6 })),
    ];
    return { nodes, rels };
  }
  function sync(moved = false) {
    if (!nvl) return;
    const { nodes, rels } = specs();
    nvl.addAndUpdateElementsInGraph(nodes, rels);
    if (moved) nvl.setNodePositions(pic.nodes.map((n) => ({ id: n.ref, x: n.x * dpr, y: n.y * dpr })));
  }
  /** @param {boolean} [force] */
  function fit(force = false) {
    if (!nvl || (handsOff && !force)) return;
    if (force) handsOff = false;
    const f = frameOf(pic.nodes.map((n) => ({ x: n.x * dpr, y: n.y * dpr, size: sizeOf(n.count) })), graph.getBoundingClientRect(), dpr);
    if (f) nvl.setZoomAndPan(f.scale, f.x, f.y);
  }
  /** @param {number} k */
  function zoomBy(k) {
    if (!nvl) return;
    handsOff = true;
    const p = nvl.getPan();
    nvl.setZoomAndPan(Math.min(4, Math.max(0.15, nvl.getScale() * k)), p.x, p.y);
  }
  /** @param {string} ref @returns {[string, string] | null} */
  function tipFor(ref) {
    const e = entry(doc, ref, ctx.counts);
    if (!e) return null;
    const first = (/** @type {string} */ t) => { const m = /^.*?[.:](?=\s|$)/.exec(t ?? ''); return m ? m[0].replace(/:$/, '.') : t ?? ''; };
    return [e.kind === 'relationship' ? /** @type {any} */ (e).pattern : `${e.title}${e.count !== null ? ` · ${fmt(e.count)}` : ''}`, first(e.description)];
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
      tip.style.left = `${Math.min(Math.max(8, ev.clientX - box.left - 140), box.width - 290)}px`;
      const y = ev.clientY - box.top;
      if (y + 120 > box.height) { tip.style.top = ''; tip.style.bottom = `${box.height - y + 14}px`; } else { tip.style.bottom = ''; tip.style.top = `${y + 18}px`; }
    });
    graph.addEventListener('pointerleave', () => { tip.hidden = true; });
    graph.addEventListener('pointerdown', () => { handsOff = true; }, { passive: true });
    sync(true);
    fit(true);
    new ResizeObserver(() => fit()).observe(graph);
  }

  // ---- the entry ----------------------------------------------------------------------------------

  /** @param {string} ref @param {string} text @param {string} [cls] */
  const link = (ref, text, cls = 'entry-link') => h('button', { type: 'button', class: cls, dataset: { ref }, on: { click: () => actions.openEntry(ref) } }, text);
  const outside = (/** @type {string} */ url) => h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url.replace(/^https?:\/\//, ''));

  /** @param {any} p @param {string | null} focus */
  function propertyRow(p, focus) {
    const badges = h('span', { class: 'badges' },
      p.constraints.map((/** @type {string} */ c) => h('span', { class: `badge b-${c.split(' ')[0].toLowerCase().replace(/[^a-z]/g, '')}` }, c)),
      p.indexes.map((/** @type {any} */ ix) => h('span', { class: 'badge b-index', title: ix.name }, `${ix.type.toLowerCase()} index`)));
    const body = h('div', { class: 'p-body' });
    if (p.description) body.append(h('p', null, p.description));
    if (p.aliases.length) body.append(h('p', { class: 'aliases' }, h('span', { class: 'k' }, 'Also called '), p.aliases.join(', ')));
    if (p.pattern) body.append(h('p', null, h('span', { class: 'k' }, 'Pattern '), h('code', null, p.pattern)));
    if (p.range) body.append(h('p', null, h('span', { class: 'k' }, 'Range '), `${p.range.min ?? '…'} to ${p.range.max ?? '…'}${p.range.unit ? ` ${p.range.unit}` : ''}${p.range.note ? `. ${p.range.note}` : ''}`));
    if (p.vocabulary) {
      const v = p.vocabulary;
      const det = h('details', { class: 'vocab', open: focus === p.ref ? true : null },
        h('summary', null, `${p.oneOf ? 'One of' : 'Values'}: ${plural(v.values.length, 'value')}${v.shared.length ? `, shared with ${v.shared.length} other ${v.shared.length === 1 ? 'property' : 'properties'}` : ''}`),
        v.note ? h('p', { class: 'note small' }, v.note) : null,
        h('dl', null, v.values.flatMap(([val, meaning]) => [h('dt', null, h('code', null, val)), h('dd', null, meaning)])));
      body.append(det);
    } else if (p.oneOf) {
      body.append(h('p', null, h('span', { class: 'k' }, 'One of '), p.oneOf.map((/** @type {string} */ x, /** @type {number} */ i) => [i ? ', ' : '', h('code', null, x)]).flat()));
    }
    if (p.reference) body.append(h('p', { class: 'small' }, h('span', { class: 'k' }, 'Reference '), outside(p.reference)));
    return h('li', { class: `prop${focus === p.ref ? ' focus' : ''}`, dataset: { ref: p.ref }, testid: 'onto-property' },
      h('div', { class: 'p-head' }, h('code', { class: 'p-name' }, p.name), h('span', { class: 'p-type' }, `${p.type}${p.dimension ? `(${p.dimension})` : ''}`), badges),
      body);
  }

  function drawEntry() {
    const ref = store.get().entry ?? 'node:organization';
    const e = /** @type {any} */ (entry(doc, ref, ctx.counts));
    detail.replaceChildren();
    detail.dataset.ref = e?.ref ?? '';
    detail.dataset.focus = e?.focus ?? '';
    if (!e) {
      detail.append(h('p', { class: 'note' }, `The document has no entry ${ref}.`));
      return;
    }
    const role = e.kind === 'node' && e.members.length;
    detail.append(
      h('p', { class: 'kicker' }, role ? 'Shared label' : KIND_WORDS[e.kind]),
      h('h2', { class: 'entry-title', testid: 'onto-entry-title' }, e.kind === 'node' && e.colour ? h('i', { class: 'sw big', style: `background:${e.colour}` }) : null, h('code', null, e.title),
        e.count !== null ? h('span', { class: 'count' }, `${fmt(e.count)} in the store`) : null));
    if (e.kind === 'relationship') {
      detail.append(h('p', { class: 'pattern' }, h('code', null, '('), link(e.from.ref, `:${e.from.label}`), h('code', null, `)-[:${e.type}]->(`), link(e.to.ref, `:${e.to.label}`), h('code', null, ')')));
      const ends = [];
      if (e.from.count) ends.push(`each :${e.from.label} has ${e.from.count} going out`);
      if (e.to.count) ends.push(`each :${e.to.label} has ${e.to.count} coming in`);
      if (ends.length) detail.append(h('p', { class: 'note small' }, `${ends.join('; ')}.`));
    }
    if (e.description) detail.append(h('p', { class: 'entry-desc' }, e.description));
    const dl = h('dl', { class: 'facts' });
    const fact = (/** @type {string} */ k, /** @type {any} */ v) => { if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) dl.append(h('dt', null, k), h('dd', null, v)); };
    fact('Also called', e.aliases.length ? h('span', { class: 'alias-list' }, e.aliases.map((/** @type {string} */ a) => h('span', { class: 'alias' }, a))) : null);
    if (e.kind === 'node') {
      fact('Label', h('code', null, `:${e.label}`));
      if (e.labels.optional.length) fact('May also carry', e.labels.optional.map((/** @type {any} */ l) => (l.ref ? link(l.ref, `:${l.label}`) : h('code', null, `:${l.label}`))));
      if (e.labels.implied.length) fact('Always also carries', e.labels.implied.map((/** @type {any} */ l) => (l.ref ? link(l.ref, `:${l.label}`) : h('code', null, `:${l.label}`))));
      if (e.members.length) fact('Carried by', e.members.flatMap((/** @type {any} */ m, /** @type {number} */ i) => [i ? ', ' : '', link(m.ref, `:${m.label}`), ` (${m.how})`]));
    }
    fact('Reference', e.reference ? outside(e.reference) : null);
    detail.append(dl);
    if (e.kind === 'node' && e.relationships.length) {
      detail.append(h('h3', null, 'Relationships'), h('ul', { class: 'rel-list' }, e.relationships.map((/** @type {any} */ r) => h('li', null,
        h('code', null, r.direction === 'out' ? '-[' : '<-['), link(r.ref, `:${r.type}`), h('code', null, r.direction === 'out' ? ']->(' : ']-('), link(r.otherRef, `:${r.other}`), h('code', null, ')')))));
    }
    if (e.properties.length) {
      detail.append(h('h3', null, `Properties `, h('span', { class: 'count' }, String(e.properties.length))),
        h('ul', { class: 'props' }, e.properties.map((/** @type {any} */ p) => propertyRow(p, e.focus))));
    } else {
      detail.append(h('p', { class: 'note small' }, 'No properties.'));
    }
    if (e.guidance.length) {
      detail.append(h('h3', null, 'Rules for a query writer'), h('ul', { class: 'rules' }, e.guidance.map((/** @type {any} */ g) => h('li', { dataset: { ref: g.ref } }, g.rule))));
    }
    if (e.cookbook.length) {
      detail.append(h('h3', null, 'Worked examples'), ...e.cookbook.map((/** @type {any} */ c) => h('details', { class: 'example' },
        h('summary', null, c.question), c.teaches ? h('p', { class: 'note small' }, c.teaches) : null, h('pre', { class: 'cypher' }, h('code', null, c.cypher)))));
    }
    for (const b of index.querySelectorAll('.type-chip')) b.classList.toggle('active', /** @type {HTMLElement} */ (b).dataset.ref === e.ref);
    if (e.focus) {
      // inside the panel only (when it scrolls on its own): scrollIntoView would move the page too
      const row = /** @type {HTMLElement | null} */ (detail.querySelector(`[data-ref="${CSS.escape(e.focus)}"]`));
      if (row && detail.scrollHeight > detail.clientHeight + 4) detail.scrollTop = Math.max(0, row.offsetTop - 80);
    } else detail.scrollTop = 0;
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
    if (!store.get().entry || store.get().view !== 'ontology') return;
    detail.focus({ preventScroll: true });
    if (window.matchMedia('(max-width: 1079px)').matches) {
      const row = /** @type {HTMLElement | null} */ (detail.querySelector('.focus, [data-focus], li[data-ref].focus'));
      (row ?? detail).scrollIntoView({ block: 'start', behavior: store.get().still ? 'auto' : 'smooth' });
    }
  }

  let started = false;
  store.on(['entry'], () => { drawEntry(); sync(); reveal(); });
  store.on(['theme'], () => { colors = palette(); if (nvl) { nvl.restart(options(), true); sync(true); fit(); } });
  drawEntry();
  return {
    show() {
      if (!started) { started = true; startPicture(); validate(); } else fit();
      reveal();
    },
    /** What NVL holds, for a browser test (NVL draws to a canvas: 03's N5). */
    stats() {
      if (!nvl) return null;
      const box = graph.getBoundingClientRect();
      const scale = nvl.getScale();
      const outside = nvl.getNodes().filter((/** @type {any} */ n) => {
        const r = (n.size ?? 0) * scale;
        const c = n.clientPosition ?? { x: -1, y: -1 };
        return c.x - r < -1 || c.y - r < -1 || c.x + r > box.width + 1 || c.y + r > box.height + 1;
      }).map((/** @type {any} */ n) => n.id);
      return {
        outside,
        box: { width: Math.round(box.width), height: Math.round(box.height) },
        camera: { scale, pan: nvl.getPan() },
        ys: nvl.getNodes().map((/** @type {any} */ n) => [n.id, Math.round(n.clientPosition?.y ?? -1)]).sort((a, b) => a[1] - b[1]).filter((_x, i, a) => i === 0 || i === a.length - 1),
        nodes: nvl.getNodes().length,
        relationships: nvl.getRelationships().filter((/** @type {any} */ r) => !String(r.id).startsWith('role:')).length,
        selected: [...nvl.getNodes().filter((/** @type {any} */ n) => n.selected).map((/** @type {any} */ n) => n.id), ...nvl.getRelationships().filter((/** @type {any} */ r) => r.selected).map((/** @type {any} */ r) => r.id)],
      };
    },
    destroy() { for (const x of handlers) x.destroy(); nvl?.destroy(); },
  };
}
