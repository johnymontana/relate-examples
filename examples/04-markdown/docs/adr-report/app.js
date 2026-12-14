const $ = (id) => document.getElementById(id);
const el = (tag, text) => {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
};
const id = (name) => "ADR-" + name.slice(0, 4);
const label = (name, record) =>
  id(name) + " · " + (record.title || name.slice(5));
async function load() {
  const [nodes, data] = await Promise.all(
    ["nodes", "report"].map((file) =>
      fetch("./" + file + ".json").then((r) => r.json()),
    ),
  );
  const names = Object.keys(nodes);
  const types = ["REFERENCES", "SUPERSEDES"];
  const incoming = Object.fromEntries(names.map((n) => [n, []]));
  const counts = {};
  for (const name of names) {
    const n = nodes[name];
    counts[n.status] = (counts[n.status] || 0) + 1;
    for (const type of types) {
      counts[type] = (counts[type] || 0) + n[type].length;
      for (const other of n[type]) incoming[other].push({ name, type });
    }
  }
  $("metrics").replaceChildren();
  for (const [key, val] of Object.entries({
    decisions: names.length,
    ...counts,
  })) {
    const card = el("p", key.toLowerCase());
    card.prepend(el("strong", val.toLocaleString("en-US")));
    $("metrics").append(card);
  }
  function button(name, full = false) {
    const b = el("button", full ? label(name, nodes[name]) : id(name));
    b.title = label(name, nodes[name]);
    b.onclick = () => {
      $("search").value = "";
      filter(name);
      $("explore").scrollIntoView({ block: "start" });
    };
    return b;
  }
  function display(name) {
    $("links").replaceChildren();
    if (!name) {
      $("detail").textContent = "No matching decisions.";
      return;
    }
    const n = nodes[name];
    const a = el("a", "Read " + id(name) + " on GitHub ↗");
    a.href =
      "https://github.com/relatedb/relate/blob/v1.6.0/docs/adr/" + name + ".md";
    $("detail").replaceChildren(
      el("b", label(name, n)),
      el(
        "p",
        n.status +
          " · " +
          n.area +
          " · " +
          incoming[name].length +
          " incoming links",
      ),
      a,
    );
    const edge = (type, other, out) => {
      const line = el("div", "");
      const tag = el("span", (out ? "→ " : "← ") + type);
      if (type === "SUPERSEDES") tag.className = "replaces";
      line.append(tag, button(other, true));
      $("links").append(line);
    };
    for (const type of [...types].reverse())
      for (const target of n[type]) edge(type, target, true);
    for (const r of incoming[name]) edge(r.type, r.name, false);
    if (!$("links").children.length)
      $("links").textContent = "No recorded links.";
    $("links").scrollTop = 0;
  }
  function filter(name) {
    const term = $("search").value.toLowerCase();
    const options = names.filter((k) =>
      (label(k, nodes[k]) + " " + nodes[k].status + " " + nodes[k].area)
        .toLowerCase()
        .includes(term),
    );
    $("decision").replaceChildren(
      ...options.map((k) => new Option(label(k, nodes[k]), k)),
    );
    if (name) $("decision").value = name;
    display($("decision").value);
  }
  $("decision").onchange = (e) => display(e.target.value);
  $("search").oninput = () => filter();
  function table(rows) {
    const t = el("table", ""),
      head = t.createTHead().insertRow(),
      body = t.createTBody();
    for (const key of Object.keys(rows[0])) head.append(el("th", key));
    for (const row of rows) {
      const tr = body.insertRow();
      for (const v of Object.values(row)) {
        const cell = tr.insertCell();
        if (Object.hasOwn(nodes, v)) cell.append(button(v));
        else cell.textContent = v;
      }
    }
    return t;
  }
  const keys = new Set(data.none.map((r) => JSON.stringify(r)));
  const difference = data.omitted.filter((r) => !keys.has(JSON.stringify(r)));
  for (const [title, rows] of [
    ["Omits at least one replacement", data.omitted],
    ["Cites no replacement", data.none],
    ["Difference", difference],
  ]) {
    const b = el("button", title);
    b.onclick = () => {
      for (const other of $("filters").children)
        other.setAttribute("aria-pressed", other === b);
      const count = new Set(rows.map((r) => r.reader)).size;
      $("summary").textContent =
        rows.length +
        " " +
        (rows.length === 1 ? "path" : "paths") +
        " across " +
        count +
        " accepted " +
        (count === 1 ? "decision" : "decisions") +
        ". Select an ID to inspect the links.";
      $("paths").replaceChildren(table(rows));
      $("paths").scrollTop = 0;
      if (rows.length === 1) {
        $("search").value = "";
        filter(rows[0].reader);
      }
    };
    $("filters").append(b);
  }
  $("filters").firstChild.click();
  filter(names.find((n) => n.startsWith("0155-")));
  for (const [key, title] of Object.entries({
    counts: "By area and status",
    popular: "Most cited",
    chains: "Two replacement steps",
    unreferenced: "No incoming REFERENCES",
    search: "Title index · checkpoint",
  })) {
    const section = el("details", ""),
      scroll = el("div", "");
    scroll.className = "scroll";
    scroll.append(table(data[key]));
    section.append(el("summary", title), scroll);
    $("more").append(section);
  }
}
load().catch((e) => ($("metrics").textContent = e.message));
