// @ts-check
/**
 * view-graph.js (NOTES D42): one side's result drawn as a graph, in the Ask view. NVL draws it; the
 * picture itself comes from web/resultgraph.js drawResult (the nodes, relationships and paths a result
 * returned, or the entities its columns name, looked up in the store), and every read it makes goes
 * through ctx.query, the engine's guarded `query`.
 *
 *   createResultGraph({ctx, side, other})  ->  {el, draw(run, cypher, seq), picture(seq?), stats(), shared(ids), destroy()}
 *     side    'schema' | 'grounded' (its test hooks are `${side}-graph...`)
 *     other   () => the other side's picture ids (a Set), or null: an entity both answers name is marked "A B"
 *
 * A node's colour is its type's display colour and its caption the property its type's display settings
 * name (the document's extensions.display, as the Ontology view's picture), so one entity looks the same
 * on both sides. Opening a node shows its properties and offers its neighbours, GRAPH.step at a time;
 * the picture never holds more than GRAPH.maxNodes, and says when more exist. The layout is NVL's `free`
 * one with positions from staticLayout: nothing moves on its own (so reduced motion needs nothing else), the
 * same result is drawn alike on every visit, and an expansion lays the picture out again. The camera fits
 * the picture with room for its captions until the visitor zooms, pans or drags. A list of every node
 * gives keyboard access.
 */
import { fmt, h, plural, valueNode } from './dom.js';
import { GRAPH, NARROW, NARROW_MOST, drawResult, expandNode, nodeTypes, staticLayout } from './resultgraph.js';

const NODE_SIZE = 22;
/** The panel's shape for the layout: its width over its height, the caption margins left out, between 0.5 and 2.2. @param {DOMRect} box */
const aspectOf = (box) => (box.height > 10 ? Math.max(0.5, Math.min(2.2, (box.width - 100) / box.height)) : 1.6);

/**
 * @param {{ctx: any, side: 'schema' | 'grounded', other: () => Set<string> | null, onDrawn?: () => void}} o
 */
export function createResultGraph({ ctx, side, other, onDrawn }) {
  const types = nodeTypes(ctx.doc);
  const still = () => !!ctx.store.get().still || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const dpr = Math.max(1, window.devicePixelRatio || 1);
  /** The colours the page's CSS gives (--g-*), so the picture follows the theme as the Ontology view's does. */
  const palette = () => {
    const css = getComputedStyle(document.documentElement);
    const v = (/** @type {string} */ name, /** @type {string} */ fallback) => css.getPropertyValue(`--g-${name}`).trim() || fallback;
    return { node: v('node', '#6D97AB'), edge: v('edge', '#6E8B99'), hl: v('hl', '#0A6190'), gap: v('gap', '#FFFFFF') };
  };
  let colors = palette();

  const head = h('p', { class: 'rg-head', testid: `${side}-graph-head`, 'aria-live': 'polite' });
  const canvasBox = h('div', { class: 'rg-canvas', role: 'img', 'aria-label': 'The result drawn as a graph. The list under it opens every node with the keyboard.' });
  const zoom = h('div', { class: 'zoom' },
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom in', title: 'Zoom in', on: { click: () => zoomBy(1.25) } }, '+'),
    h('button', { type: 'button', class: 'icon', 'aria-label': 'Zoom out', title: 'Zoom out', on: { click: () => zoomBy(0.8) } }, '−'),
    h('button', { type: 'button', class: 'icon fit', 'aria-label': 'Fit the picture', title: 'Fit', on: { click: () => frame(true) } }, 'fit'));
  const reset = h('button', { type: 'button', class: 'link rg-reset', testid: `${side}-graph-reset`, on: { click: () => restart() } }, 'Start again');
  const stage = h('div', { class: 'rg-stage' }, canvasBox,
    h('div', { class: 'rg-foot' }, h('p', { class: 'rg-hint' }, 'Click a node to open it. Scroll with ctrl (or the + and − buttons) to zoom.'), reset, zoom));
  const notes = h('div', { class: 'rg-notes' });
  const panel = h('div', { class: 'rg-panel', testid: `${side}-graph-node`, hidden: true, 'aria-live': 'polite' });
  const listBox = h('details', { class: 'rg-list' });
  const legend = h('p', { class: 'note small rg-legend' });
  const el = h('div', { class: 'rg', testid: `${side}-graph` }, head, stage, notes, panel, listBox, legend);

  /** @type {any} */ let nvl = null;
  /** @type {any[]} */ let handlers = [];
  /** @type {any} */ let drawn = null;
  /** @type {{run: any, cypher: string, seq: any} | null} */ let input = null;
  /** @type {string | null} */ let open = null;
  let handsOff = false;
  /** Where the camera was last put (NVL's own answer lags a frame behind). @type {{x: number, y: number} | null} */
  let camera = null;
  /** @type {ReturnType<typeof setTimeout> | null} */ let follow = null;
  /** @type {Map<string, HTMLElement>} */ const labels = new Map();
  let busy = false;
  /** The node set last laid out. */ let laidOut = '';

  // a theme change restyles the picture (nothing moves)
  const offTheme = ctx.store.on(['theme'], () => { colors = palette(); if (nvl && drawn) { nvl.restart(options(), true); laidOut = ''; sync(true); } });

  /** The label hung under a node's circle (an NVL html overlay, as the Ontology view's: 02's V1). @param {any} n */
  function labelOf(n) {
    let l = labels.get(n.id);
    if (!l) {
      l = h('div', { class: 'nl rg-nl', testid: 'graph-label', dataset: { id: n.id }, 'aria-hidden': 'true' },
        h('span', { class: 'nl-tag' }, h('span', { class: 'nl-name' }, n.caption), h('span', { class: 'nl-marks', hidden: true }, 'A B')));
      labels.set(n.id, l);
    }
    return l;
  }

  function sharedIds() { return other() ?? new Set(); }

  function specs() {
    const both = sharedIds();
    const nodes = [...drawn.nodes.values()].map((n) => {
      const l = labelOf(n);
      const marks = /** @type {HTMLElement} */ (l.querySelector('.nl-marks'));
      marks.hidden = !both.has(n.id);
      l.dataset.shared = String(both.has(n.id));
      l.classList.toggle('on', open === n.id);
      return { id: n.id, color: n.colour ?? colors.node, size: NODE_SIZE, selected: open === n.id, captions: [], html: l };
    });
    // a line's type is not printed on it: NVL's own caption is too small to read at the zoom that shows the picture, and a name
    // that reads would cover the captions of the nodes around a well-connected one; the open node's panel says what each line is
    const rels = [...drawn.rels.values()].map((r) => {
      const near = open && (r.from === open || r.to === open);
      return { id: r.id, from: r.from, to: r.to, captions: [], color: near ? colors.hl : colors.edge, width: near ? 2 : 1 };
    });
    return { nodes, rels };
  }
  const options = () => ({
    layout: 'free', renderer: 'canvas', initialZoom: 1, minZoom: 0.1, maxZoom: 4, disableTelemetry: true, disableWebWorkers: true,
    styling: { defaultRelationshipColor: colors.edge, selectedBorderColor: colors.hl, selectedInnerBorderColor: colors.gap, dropShadowColor: colors.hl },
  });

  async function ensureNvl() {
    if (nvl) return nvl;
    const lib = await ctx.loadNvl();
    const box = h('div', { class: 'nvl' });
    canvasBox.append(box);
    nvl = new lib.NVL(box, [], [], options());
    const click = new lib.ClickInteraction(nvl, { selectOnClick: false });
    handlers = [new lib.PanInteraction(nvl), new lib.DragNodeInteraction(nvl), click];
    click.updateCallback('onNodeClick', (/** @type {any} */ n) => openNode(String(n.id)));
    canvasBox.addEventListener('pointerdown', () => { handsOff = true; }, { passive: true });
    // the wheel scrolls the page past the picture; ctrl or cmd with it (a pinch on a trackpad) zooms it
    canvasBox.addEventListener('wheel', (e) => { if (!e.ctrlKey && !e.metaKey) return; e.preventDefault(); zoomBy(e.deltaY < 0 ? 1.1 : 0.91); }, { passive: false });
    // NVL sizes its own canvas to the panel too, and may keep an earlier size (the panel was hidden while the other view was shown): when the
    // panel's size changes, NVL is restarted where it is, so it measures the panel again, and the picture is framed once it has
    /** @type {ReturnType<typeof setTimeout> | null} */ let settle = null;
    let width = 0;
    new ResizeObserver(() => {
      const w = Math.round(canvasBox.getBoundingClientRect().width);
      if (w < 10) return;
      frame();
      if (settle) clearTimeout(settle);
      settle = setTimeout(() => { if (Math.abs(w - width) > 3 && nvl) { width = w; nvl.restart(options(), true); sync(false); } frame(); }, 150);
    }).observe(canvasBox);
    return nvl;
  }

  /** Put the camera on the whole picture (until the visitor moves it, unless forced). @param {boolean} [force] */
  function frame(force = false) {
    if (!nvl || !drawn || (handsOff && !force)) return;
    if (force) handsOff = false;
    const pos = nvl.getNodePositions?.() ?? [];
    const box = canvasBox.getBoundingClientRect();
    if (!pos.length || box.width < 10) return;
    let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
    for (const p of pos) { if (typeof p.x !== 'number') continue; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); }
    if (!Number.isFinite(x0)) return;
    // room in CSS pixels for a circle and the caption under it: half a caption each side, a caption's height below; laid out in
    // two columns (a narrow panel), each column at a quarter of the width, so each caption has half of it
    const room = { x: aspectOf(box) < NARROW && drawn.nodes.size <= NARROW_MOST ? box.width * 0.25 : Math.max(54, Math.min(90, box.width * 0.17)), top: NODE_SIZE + 12, bottom: NODE_SIZE + 34 };
    const fit = dpr * Math.min((box.width - 2 * room.x) / Math.max(1, x1 - x0), (box.height - room.top - room.bottom) / Math.max(1, y1 - y0));
    const scale = Math.max(0.1, Math.min(fit, 1.2));
    // centred, the caption below the lowest circle taken into account
    camera = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 + ((room.bottom - room.top) / 2) * dpr / scale };
    nvl.setZoomAndPan(scale, camera.x, camera.y);
    sizeLabels(scale);
  }
  /** Labels read at about 12 CSS pixels at any zoom, each as wide as the room beside it allows. @param {number} scale */
  function sizeLabels(scale) {
    const px = Math.max(10.5, Math.min(12.5, 20 * scale));
    canvasBox.style.setProperty('--nl-size', `${(px / Math.max(0.05, scale)).toFixed(2)}px`);
    fitLabels(scale);
  }
  /**
   * A caption is cut with an ellipsis only where its neighbour is too close for it: each label's width is the
   * distance (on the screen) to the nearest node whose label would sit beside it, less a small gap, between
   * 3 and 24 characters' worth. The full text is in the node list and the panel.
   * @param {number} scale
   */
  function fitLabels(scale) {
    if (!nvl || !drawn) return;
    const pos = /** @type {Array<{id: string, x: number, y: number}>} */ (nvl.getNodePositions?.() ?? []).filter((p) => typeof p.x === 'number');
    const tags = new Map([...labels].map(([id, l]) => [id, /** @type {HTMLElement | null} */ (l.querySelector('.nl-tag'))]));
    // CSS pixels on the screen per layout unit; NVL scales a label overlay by the camera's scale itself (the page's pixel ratio does not enter: D40)
    const css = scale / dpr;
    const k = scale;
    const box = canvasBox.getBoundingClientRect();
    const pan = camera ?? nvl.getPan();
    const BAND = 24; const GAP = 8; const MOST = 24 * 6.4; const LEAST = 3 * 6.4 + 12;
    for (const a of pos) {
      const tag = tags.get(a.id);
      if (!tag) continue;
      let room = MOST;
      // nor wider than twice the distance to the panel's side: the caption is centred under its circle
      const sx = box.width / 2 + (a.x - pan.x) * css;
      room = Math.min(room, 2 * Math.min(sx, box.width - sx) - 6);
      for (const b of pos) {
        if (b.id === a.id) continue;
        const dy = Math.abs(b.y - a.y) * css;
        const dx = Math.abs(b.x - a.x) * css;
        // beside it: at about the same height (its circle, or its own label), the captions centred under the circles
        if (dy < BAND) room = Math.min(room, dx - GAP);
      }
      tag.style.maxWidth = `${(Math.max(LEAST, room) / k).toFixed(1)}px`;
    }
  }
  /** @param {number} k */
  function zoomBy(k) {
    if (!nvl) return;
    handsOff = true;
    const p = nvl.getPan();
    const to = Math.min(4, Math.max(0.1, nvl.getScale() * k));
    camera = { x: p.x, y: p.y };
    nvl.setZoomAndPan(to, p.x, p.y);
    sizeLabels(to);
  }
  /** Frame the picture once NVL has the positions (it applies them on its next frame). */
  function followLayout() {
    if (follow) clearTimeout(follow);
    frame();
    follow = setTimeout(() => frame(), still() ? 0 : 60);
  }

  /** Send the picture to NVL. @param {boolean} [fresh] a new picture (positions from scratch) */
  function sync(fresh = false) {
    if (!nvl || !drawn) return;
    const { nodes, rels } = specs();
    if (fresh) nvl.removeNodesWithIds?.(nvl.getNodes().map((/** @type {any} */ n) => n.id));
    nvl.addAndUpdateElementsInGraph(nodes, rels);
    // the still layout (staticLayout), laid out again whenever the nodes change (an expansion); a restyle moves nothing
    // laid out again when the panel turns narrow or wide (two columns or rings: D46)
    const narrow = aspectOf(canvasBox.getBoundingClientRect()) < NARROW;
    const key = [...drawn.nodes.keys()].join('\n') + '\u0000' + drawn.rels.size + (narrow ? ' narrow' : '');
    if (fresh || key !== laidOut) {
      laidOut = key;
      const box = canvasBox.getBoundingClientRect();
      const at = staticLayout([...drawn.nodes.values()], [...drawn.rels.values()], { aspect: aspectOf(box) });
      nvl.setNodePositions([...at].map(([id, p]) => ({ id, x: p.x * dpr, y: p.y * dpr })));
      handsOff = false;
    } else return;
    followLayout();
  }

  function drawHead() {
    const n = drawn.nodes.size;
    const both = sharedIds();
    const common = [...drawn.nodes.keys()].filter((id) => both.has(id)).length;
    const otherSet = other();
    const what = drawn.mode === 'graph' ? 'the nodes and relationships the query returned' : 'the entities its rows name, found in the store';
    head.replaceChildren(h('b', null, `${plural(n, 'node')}, ${plural(drawn.rels.size, 'relationship')}`), ` · ${what}`,
      ...(otherSet ? [h('span', { class: 'rg-common', testid: `${side}-graph-common`, dataset: { n: String(common) } }, ` · ${common ? `${fmt(common)} also in the other answer, marked` : 'none also in the other answer'}`, common ? [' ', h('span', { class: 'lg-mark' }, 'A B')] : '')] : []));
    el.dataset.nodes = String(n);
    el.dataset.rels = String(drawn.rels.size);
  }

  function drawNotes() {
    notes.replaceChildren(...drawn.notes.map((t) => h('p', { class: 'note small rg-note', testid: `${side}-graph-note` }, t)));
  }

  function drawList() {
    const items = [...drawn.nodes.values()];
    listBox.replaceChildren(h('summary', null, `Every node in the picture (${items.length}), to open with the keyboard`),
      h('ul', { class: 'rg-items' }, items.map((n) => h('li', null, h('button', { type: 'button', class: `chip rg-item${open === n.id ? ' active' : ''}`, testid: 'graph-node-item', dataset: { id: n.id }, on: { click: () => openNode(n.id) } },
        h('i', { class: 'sw', style: `background:${n.colour ?? 'var(--g-node)'}` }), n.caption, h('span', { class: 'rg-type' }, ` :${n.label}`))))));
  }

  function drawLegend() {
    legend.replaceChildren('Colours and captions are the ontology document\'s, as on the Ontology view. A line is a relationship the store holds between two nodes drawn; open a node to read what each of its lines is.',
      ...(other() ? [' ', h('span', { class: 'lg-mark' }, 'A B'), ' marks an entity both answers name.'] : []));
  }

  /** The open node's properties and its neighbours. */
  function drawPanel() {
    const n = open ? drawn?.nodes.get(open) : null;
    panel.hidden = !n;
    if (!n) { panel.replaceChildren(); return; }
    panel.dataset.id = n.id;
    const at = drawn.expanded[n.id];
    const full = drawn.nodes.size >= GRAPH.maxNodes;
    const props = Object.entries(n.properties).filter(([, v]) => v !== null && v !== undefined).sort(([a], [b]) => (a === n.key.name ? -1 : b === n.key.name ? 1 : a < b ? -1 : 1));
    const more = !at ? `Show ${GRAPH.step} neighbours` : at.shown >= at.total ? null : `Show ${Math.min(GRAPH.step, at.total - at.shown)} more`;
    const count = at ? (at.total === 0 ? 'It has no relationships.' : at.shown >= at.total ? `All ${plural(at.total, 'relationship')} shown.` : `${fmt(at.shown)} of its ${plural(at.total, 'relationship')} shown.`) : '';
    const expandBtn = more && !full ? h('button', { type: 'button', class: 'primary rg-expand', testid: 'graph-expand', disabled: busy ? true : null, dataset: { shown: String(at?.shown ?? 0), total: String(at?.total ?? '') }, on: { click: () => expand(n) } }, busy ? 'Reading…' : more) : null;
    panel.replaceChildren(
      h('div', { class: 'rg-panel-head' }, h('i', { class: 'sw big', style: `background:${n.colour ?? 'var(--g-node)'}` }), h('b', { class: 'rg-caption' }, n.caption),
        h('button', { type: 'button', class: 'entry-link', on: { click: () => ctx.actions.openEntry(n.ref) } }, `:${n.label}`),
        h('button', { type: 'button', class: 'icon close', 'aria-label': 'Close the node', on: { click: () => openNode(null) } }, '×')),
      h('dl', { class: 'rg-props' }, props.slice(0, 14).flatMap(([k, v]) => [h('dt', null, k, k === n.key.name ? h('span', { class: 'rg-key' }, ' key') : null), h('dd', null, valueNode(v))])),
      ...(props.length > 14 ? [h('p', { class: 'note small' }, `and ${plural(props.length - 14, 'more property', 'more properties')}.`)] : []),
      linksOf(n),
      h('div', { class: 'rg-actions' }, expandBtn, h('span', { class: 'note small', testid: 'graph-expand-count' }, count),
        full && more ? h('span', { class: 'note small', testid: 'graph-full' }, `The picture holds ${GRAPH.maxNodes} nodes, as many as it draws clearly: start again to see other neighbours.`) : null));
  }

  /**
   * What the open node is linked to in the picture, in words: each relationship's type, its direction and the node at its other
   * end (a button that opens it), so what the lines say is read without the picture too.
   * @param {any} n
   */
  function linksOf(n) {
    const links = [...drawn.rels.values()].filter((r) => r.from === n.id || r.to === n.id).map((r) => {
      const out = r.from === n.id;
      const other = drawn.nodes.get(out ? r.to : r.from);
      return { r, out, other };
    }).filter((x) => x.other).sort((a, b) => (a.r.type < b.r.type ? -1 : a.r.type > b.r.type ? 1 : a.other.caption < b.other.caption ? -1 : a.other.caption > b.other.caption ? 1 : 0));
    if (!links.length) return h('p', { class: 'note small rg-links-none', testid: 'graph-links' }, 'Nothing in the picture is linked to it yet.');
    return h('div', { class: 'rg-links', testid: 'graph-links' }, h('p', { class: 'rg-links-head' }, `Linked in the picture (${links.length})`),
      h('ul', null, links.map(({ r, out, other }) => h('li', { testid: 'graph-link', dataset: { type: r.type, other: other.id, out: String(out) } },
        h('span', { class: 'rg-dir', 'aria-label': out ? 'to' : 'from' }, out ? '→' : '←'), ' ', h('code', null, r.type), ' ',
        h('button', { type: 'button', class: 'link', on: { click: () => openNode(other.id) } }, other.caption), h('span', { class: 'rg-type' }, ` :${other.label}`)))));
  }

  /** @param {string | null} id */
  function openNode(id) {
    open = id;
    sync();
    drawPanel();
    drawList();
  }

  /** @param {any} n */
  async function expand(n) {
    if (busy) return;
    busy = true;
    drawPanel();
    try {
      const r = await expandNode(drawn, n, { query: ctx.query, types });
      if (r.added && !still()) handsOff = false;
    } catch (e) {
      drawn.notes.push(`Reading ${n.caption}'s neighbours failed: ${String(/** @type {any} */ (e)?.message ?? e)}`);
    } finally {
      busy = false;
    }
    sync();
    drawHead(); drawNotes(); drawPanel(); drawList();
    onDrawn?.();
  }

  /** Draw again from the result alone (expansions dropped). */
  function restart() {
    if (input) { const i = input; input = null; made.delete(i.seq); void draw(i.run, i.cypher, i.seq, true); }
  }

  /**
   * Draw a result. The picture is made once per ask (`seq`); showing the same ask again keeps it.
   * @param {any} run @param {string} cypher @param {any} seq @param {boolean} [again]
   */
  async function draw(run, cypher, seq, again = false) {
    if (!again && input && input.seq === seq && drawn) { sync(); return drawn; }
    input = { run, cypher, seq };
    drawn = null; open = null; handsOff = false;
    el.dataset.mode = 'pending';
    head.textContent = 'Drawing the result…';
    notes.replaceChildren(); panel.hidden = true; listBox.replaceChildren();
    try {
      const d = await picture(seq, run, cypher);
      if (input?.seq !== seq) return null;
      drawn = d;
    } catch (e) {
      el.dataset.mode = 'failed';
      head.textContent = `The result could not be drawn: ${String(/** @type {any} */ (e)?.message ?? e)}`;
      return null;
    }
    stage.hidden = drawn.mode === 'none' || !drawn.nodes.size;
    listBox.hidden = stage.hidden;
    legend.hidden = stage.hidden;
    if (drawn.mode === 'none' || !drawn.nodes.size) {
      head.replaceChildren(h('span', { class: 'rg-why', testid: `${side}-graph-why` }, drawn.why ?? 'None of the entities the rows name was found in the store.'));
      drawNotes();
      el.dataset.mode = drawn.mode;
      onDrawn?.();
      return drawn;
    }
    drawHead(); drawNotes(); drawList(); drawLegend();
    try {
      await ensureNvl();
    } catch (e) {
      el.dataset.mode = 'failed';
      stage.hidden = true;
      head.textContent = `The picture could not load: ${String(/** @type {any} */ (e)?.message ?? e)}`;
      return null;
    }
    labels.clear();
    sync(true);
    // the mode is set once NVL holds the picture: a test that waits for it reads a drawn picture
    el.dataset.mode = drawn.mode;
    onDrawn?.();
    return drawn;
  }

  /** The pictures made, by ask (only the latest is kept). @type {Map<any, Promise<any>>} */ const made = new Map();
  /** The latest picture made, once it is: the other side marks what both name from it, drawn or not. @type {{seq: any, d: any} | null} */ let resolved = null;
  /**
   * The picture of an ask's result, made once (this side draws it; the other side asks for it to mark
   * what both answers name, whether or not this side is shown as a graph).
   * @param {any} seq @param {any} run @param {string} cypher
   */
  function picture(seq, run, cypher) {
    let p = made.get(seq);
    if (!p) {
      made.clear();
      p = drawResult({ run, cypher, doc: ctx.doc, types, query: ctx.query });
      made.set(seq, p);
      p.then((d) => { if (made.get(seq) === p) resolved = { seq, d }; }, () => {});
    }
    return p;
  }

  return {
    el,
    draw,
    picture,
    /** The ids in this side's picture of ask `seq` (made, if not drawn), or null before it is made. @param {any} seq */
    idsFor: (seq) => (resolved && resolved.seq === seq ? new Set(resolved.d.nodes.keys()) : null),
    /** The other side's picture changed: mark again what both name. */
    refresh() { if (drawn && drawn.nodes.size) { sync(); drawHead(); drawLegend(); } },
    /** What is drawn, for the browser test (NVL draws to a canvas). */
    stats() {
      if (!drawn) return null;
      return {
        mode: drawn.mode,
        nodes: [...drawn.nodes.values()].map((n) => ({ id: n.id, caption: n.caption, colour: n.colour, label: n.label })),
        rels: [...drawn.rels.keys()].sort(),
        why: drawn.why, notes: [...drawn.notes], open,
        expanded: { ...drawn.expanded },
        nvl: nvl ? { nodes: nvl.getNodes().length, rels: nvl.getRelationships().length } : null,
        shared: [...drawn.nodes.keys()].filter((id) => sharedIds().has(id)).sort(),
        statements: drawn.statements.length,
      };
    },
    /** For the test: open a node, expand it once. @param {string} id */
    async expandFor(id) { openNode(id); const n = drawn?.nodes.get(id); if (n) await expand(n); return this.stats(); },
    destroy() { offTheme(); for (const x of handlers) x.destroy?.(); nvl?.destroy(); nvl = null; if (follow) clearTimeout(follow); },
  };
}
