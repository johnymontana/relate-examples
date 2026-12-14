// A compact directed view of the selected file and its immediate neighbors.
// Parallel edges share a label. The accessible link list below retains each edge.
export function drawNetwork(target, links, focus, files) {
  target.replaceChildren();
  const subset = links.filter((e) => e.a === focus || e.b === focus);
  if (!subset.length) {
    target.textContent = "This note has no recorded relationships.";
    return;
  }
  const ns = "http://www.w3.org/2000/svg";
  function part(parent, tag, props, label) {
    const item = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(props))
      item.setAttribute(key, value);
    if (label) item.textContent = label;
    parent.append(item);
    return item;
  }
  const pairs = new Map(),
    names = new Map();
  for (const row of subset) {
    names.set(row.a, row.source || row.a);
    names.set(row.b, row.target || row.b);
    const key = JSON.stringify([row.a, row.b]);
    if (!pairs.has(key))
      pairs.set(key, { from: row.a, to: row.b, types: new Set() });
    pairs.get(key).types.add(row.link);
  }
  const items = [...pairs.values()];
  const compact = target.clientWidth < 510;
  const width = compact ? Math.max(230, target.clientWidth) : 510;
  // A shared vertical stem leaves room for legible labels on narrow screens.
  let height = compact ? 46 : items.length * 56 + 18;
  if (compact) {
    for (const item of items) {
      height += 52 + (item.types.size - 1) * 16;
      item.y = height - 26;
    }
  }
  const svg = part(target, "svg", {
    viewBox: "0 0 " + width + " " + height,
    role: "img",
    "aria-label": "Relationships for " + focus,
  });
  const marker = part(part(svg, "defs", {}), "marker", {
    id: "arrow",
    markerWidth: 7,
    markerHeight: 7,
    refX: 6,
    refY: 3.5,
    orient: "auto",
  });
  part(marker, "path", { d: "M0 0 L7 3.5 L0 7Z", fill: "var(--blue)" });
  function node(path, x, y, size = 154) {
    const full = names.get(path).split("/").pop().replace(/\.md$/, "");
    const limit = Math.floor((size - 12) / (compact ? 8 : 7.3));
    const short = full.length > limit ? full.slice(0, limit - 1) + "…" : full;
    part(svg, "rect", {
      x,
      y: y - 16,
      width: size,
      height: 32,
      rx: 7,
      fill: path === focus ? "var(--tint)" : "var(--paper)",
      stroke: path === focus ? "var(--accent)" : "var(--input)",
      "stroke-dasharray": Object.hasOwn(files, path) ? "none" : "4 3",
    });
    part(
      svg,
      "text",
      {
        x: x + size / 2,
        y: y + 4,
        "text-anchor": "middle",
        fill: "var(--ink)",
        "font-size": compact ? 13 : 12,
        ...(short.length >= limit && { textLength: size - 12, lengthAdjust: "spacingAndGlyphs" }),
      },
      short,
    );
  }
  if (compact) {
    node(focus, 6, 24, width - 12);
    const end = Math.round(width * 0.52);
    part(svg, "path", {
      d: "M14 40 V" + items.at(-1).y,
      stroke: "var(--blue)",
      "stroke-width": 1.5,
    });
    for (const { from, to, types, y } of items) {
      const outward = from === focus;
      part(svg, "path", {
        d: outward ? `M14 ${y} H${end - 2}` : `M${end} ${y} H16`,
        stroke: "var(--blue)",
        "stroke-width": 1.5,
        "marker-end": "url(#arrow)",
      });
      node(outward ? to : from, end, y, width - end - 6);
      [...types].forEach((type, i) => {
        const label = part(svg, "text", {
          x: (end + 14) / 2,
          y: y - 9 - (types.size - i - 1) * 16,
          "text-anchor": "middle",
          "font-size": 13,
          class: "edge-label",
          fill: "var(--blue)",
        }, type);
        if (label.getComputedTextLength() > end - 26) {
          label.setAttribute("textLength", end - 26);
          label.setAttribute("lengthAdjust", "spacingAndGlyphs");
        }
      });
    }
    return;
  }
  items.forEach(({ from, to, types }, i) => {
    const y = 37 + i * 56;
    const outward = from === focus;
    // Bend only in the first 42 units. The label occupies x=206…346,
    // above a straight segment, independent of the number or direction of links.
    const port = height / 2 + (items.length === 1 ? 0 : (i / (items.length - 1) - 0.5) * 22);
    const route = outward
      ? `M158 ${port} C181 ${port} 176 ${y} 200 ${y} H352`
      : `M352 ${y} H200 C176 ${y} 181 ${port} 158 ${port}`;
    part(svg, "path", {
      d: route,
      fill: "none",
      stroke: "var(--blue)",
      "stroke-width": 1.5,
      "marker-end": "url(#arrow)",
    });
    node(outward ? to : from, 354, y);
    part(
      svg,
      "text",
      {
        x: 276,
        y: y - 9,
        "text-anchor": "middle",
        "font-size": 11,
        class: "edge-label",
        ...([...types].join(" + ").length > 13 && { textLength: 136, lengthAdjust: "spacingAndGlyphs" }),
        fill: "var(--blue)",
      },
      [...types].join(" + "),
    );
  });
  node(focus, 2, height / 2);
}
