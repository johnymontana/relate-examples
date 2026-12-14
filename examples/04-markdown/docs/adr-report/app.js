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
  let selected;
  $("back").onclick = () => {
    if (selected?.isConnected) selected.focus();
  };
  function button(name, full = false) {
    const b = el("button", full ? label(name, nodes[name]) : id(name));
    b.title = label(name, nodes[name]);
    b.onclick = () => {
      if (!full) {
        selected = b;
        $("back").hidden = false;
      }
      $("search").value = "";
      filter(name);
      $("explore").focus({ preventScroll: true });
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
          (n.date ? " · " + n.date : "") +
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
  const labels = {
    reader: "Citing ADR",
    retired: "Superseded ADR",
    replacement: "Missing replacement",
    timing: "Relative date",
    latest: "Latest",
    middle: "Middle",
    earliest: "Earliest",
  };
  const periods = {
    later: "Later",
    earlier: "Earlier",
    same: "Same day",
    unknown: "Date missing",
  };
  function table(rows) {
    if (!rows.length) return el("p", "No paths match this filter.");
    const t = el("table", "");
    t.setAttribute("role", "table");
    const header = t.createTHead(),
      body = t.createTBody();
    header.setAttribute("role", "rowgroup");
    body.setAttribute("role", "rowgroup");
    const head = header.insertRow();
    head.setAttribute("role", "row");
    const columns = Object.keys(rows[0]).filter(
      (k) => !["citingDate", "replacementDate"].includes(k),
    );
    for (const key of columns) {
      const th = el("th", labels[key] || key);
      th.scope = "col";
      th.setAttribute("role", "columnheader");
      head.append(th);
    }
    for (const row of rows) {
      const tr = body.insertRow();
      tr.setAttribute("role", "row");
      for (const key of columns) {
        const cell = tr.insertCell(),
          value = row[key];
        cell.setAttribute("role", "cell");
        const field = el("span", labels[key] || key);
        field.className = "field";
        field.setAttribute("aria-hidden", "true");
        const content = el("span", "");
        if (Object.hasOwn(nodes, value)) {
          content.append(button(value));
          const date = { reader: "citingDate", replacement: "replacementDate" }[
            key
          ];
          if (date && Object.hasOwn(row, date))
            content.append(el("small", row[date] || "No date"));
        } else content.textContent = key === "timing" ? periods[value] : value;
        cell.append(field, content);
      }
    }
    return t;
  }
  const keys = new Set(data.none.map((r) => JSON.stringify(r)));
  const difference = data.omitted.filter((r) => !keys.has(JSON.stringify(r)));
  const pageSize = 10;
  let results, page;
  function renderPage() {
    const start = page * pageSize;
    $("back").hidden = true;
    selected = null;
    $("paths").replaceChildren(table(results.slice(start, start + pageSize)));
    $("paths").scrollTop = 0;
    $("pager").hidden = results.length <= pageSize;
    $("position").textContent = "Page " + (page + 1) + " of " + Math.ceil(results.length / pageSize);
    $("prev").disabled = !page;
    $("next").disabled = start + pageSize >= results.length;
  }
  for (const [id, step] of [["prev", -1], ["next", 1]]) {
    $(id).onclick = () => {
      page += step;
      renderPage();
      if ($(id).disabled) $(step > 0 ? "prev" : "next").focus();
    };
  }
  function show(rows) {
    const count = new Set(rows.map((r) => r.reader)).size;
    $("summary").textContent =
      rows.length +
      (rows.length === 1 ? " path" : " paths") +
      " across " +
      count +
      (count === 1 ? " accepted decision" : " accepted decisions") +
      ". Select an ID to inspect the links.";
    results = rows;
    page = 0;
    renderPage();
    if (rows.length === 1) {
      $("search").value = "";
      filter(rows[0].reader);
    }
  }
  const dated = data.chronology;
  const count = (period) => dated.filter((row) => row.timing === period).length;
  $("comparison").textContent =
    "Of the " +
    (dated.length - count("unknown")) +
    " paths with both dates, " +
    count("later") +
    " have a later replacement. Document dates cannot tell us when a link was added.";
  for (const [key, label] of Object.entries({ all: "All paths", ...periods })) {
    const total = key === "all" ? dated.length : count(key);
    $("timing").append(new Option(label + " (" + total + ")", key));
  }
  function showDates() {
    show(
      dated.filter(
        (row) =>
          $("timing").value === "all" || row.timing === $("timing").value,
      ),
    );
  }
  $("timing").onchange = showDates;
  for (const [title, rows] of [
    ["Omits at least one replacement", data.omitted],
    ["Cites no replacement", data.none],
    ["Difference", difference],
    ["Replacement dates", dated],
  ]) {
    const b = el("button", title);
    b.onclick = () => {
      for (const other of $("filters").children)
        other.setAttribute("aria-pressed", other === b);
      $("chronology").hidden = rows !== dated;
      if (rows === dated) showDates();
      else show(rows);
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
