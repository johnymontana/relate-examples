import { drawNetwork } from "./graph.js";
const $ = (id) => document.getElementById(id);
const embed = window.parent !== window;
document.documentElement.classList.toggle("embed", embed);
document.documentElement.classList.toggle(
  "dark",
  matchMedia("(prefers-color-scheme: dark)").matches,
);
if (embed) {
  addEventListener("message", (e) => {
    if (e.origin === location.origin && e.source === parent && e.data?.theme)
      document.documentElement.classList.toggle(
        "dark",
        e.data.theme === "dark",
      );
  });
  new ResizeObserver(() =>
    parent.postMessage(
      { vaultHeight: Math.ceil(document.body.getBoundingClientRect().height) },
      location.origin,
    ),
  ).observe(document.body);
}
const el = (tag, text) => {
  const e = document.createElement(tag);
  e.textContent = text;
  return e;
};
let datasets,
  active,
  files,
  worker,
  timer,
  links,
  busy = false;
let idle;
const edits = new Map();
function status(text, error = false) {
  $("status").textContent = text;
  $("status").className = error ? "error" : "";
}
function clear() {
  links = null;
  $("graph").hidden = true;
  $("results").replaceChildren();
  status("");
}
function filename(key) {
  const original = active.paths?.[key];
  return original ? original + " · " + key : key;
}
function file() {
  $("note").value = files[$("path").value];
  if (links) draw();
}
function preset() {
  $("cypher").value = active.queries[$("example").value];
  clear();
}
function select(id, reset = false) {
  if (busy) stop();
  active = datasets.find((d) => d.id === id) || datasets[0];
  if (reset || !edits.has(id)) edits.set(id, { ...active.files });
  files = edits.get(id);
  for (const button of $("cases").children)
    button.setAttribute("aria-pressed", button.dataset.id === active.id);
  $("hint").textContent = active.hint;
  $("path").replaceChildren(...Object.keys(files).map((k) => new Option(filename(k), k)));
  $("example").replaceChildren(
    ...Object.keys(active.queries).map((k) => new Option(k, k)),
  );
  preset();
  file();
}
function node(path, title) {
  const button = el(
    "button",
    (title || path).split("/").pop().replace(/\.md$/, ""),
  );
  button.prepend(el("small", path.split("/")[0]));
  button.disabled = !Object.hasOwn(files, path);
  button.title = title || path;
  button.setAttribute("aria-pressed", path === $("path").value);
  button.onclick = () => {
    $("path").value = path;
    file();
    $("note").focus();
  };
  return button;
}
function draw() {
  $("graph").hidden = false;
  $("connections").replaceChildren();
  $("count").textContent =
    links.length + (links.length === 1 ? " link in vault" : " links in vault");
  const selected = $("path").value;
  drawNetwork($("network"), links, selected, files);
  $("selection").replaceChildren("Selected file ", el("strong", filename(selected)), ".");
  const score = (r) => Number(r.a === selected || r.b === selected);
  for (const row of [...links].sort((a, b) => score(b) - score(a))) {
    const line = el("div", "");
    line.className = "flow";
    const edge = el("span", row.link);
    edge.className =
      "edge" +
      (["REPLACES", "SUPERSEDES"].includes(row.link) ? " replacement" : "");
    line.append(node(row.a, row.source), edge, node(row.b, row.target));
    $("connections").append(line);
  }
}
// The article can resize its frame without a window orientation change.
let graphWidth;
new ResizeObserver(([entry]) => {
  const width = Math.floor(entry.contentRect.width);
  if (links && width && width !== graphWidth) {
    graphWidth = width;
    drawNetwork($("network"), links, $("path").value, files);
  }
}).observe($("network"));

function render(data) {
  setBusy(false);
  if (data.error) {
    stop();
    status(data.error, true);
    return;
  }
  status(
    (data.total > 30 ? "First 30 of " : "") +
      data.total +
      (data.total === 1 ? " row" : " rows"),
  );
  if (data.total) {
    const table = el("table", "");
    // Explicit roles preserve the header associations when small screens stack cells.
    table.setAttribute("role", "table");
    const header = table.createTHead();
    header.setAttribute("role", "rowgroup");
    const head = header.insertRow();
    head.setAttribute("role", "row");
    for (const column of data.columns) {
      const th = el("th", column);
      th.scope = "col";
      th.setAttribute("role", "columnheader");
      head.append(th);
    }
    const body = table.createTBody();
    body.setAttribute("role", "rowgroup");
    for (const row of data.rows) {
      const tr = body.insertRow();
      tr.setAttribute("role", "row");
      for (const col of data.columns) {
        const value = row[col];
        const cell = tr.insertCell();
        cell.setAttribute("role", "cell");
        const label = el("span", "");
        label.className = "field";
        label.setAttribute("aria-hidden", "true");
        label.dataset.column = col;
        cell.append(label, el("span", typeof value === "string" ? value : JSON.stringify(value)));
      }
    }
    $("results").append(table);
  }
  // Keep edits in the frame, release idle WASM heaps across multiple exercises.
  if (embed) idle = setTimeout(stop, 60000);
  links = data.links;
  draw();
}
function setBusy(value) {
  busy = value;
  $("run").disabled = value;
  $("reset").textContent = value ? "Cancel" : "Reset";
  for (const id of ["note", "cypher"]) $(id).readOnly = value;
  $("example").disabled = value;
  if (!value) clearTimeout(timer);
}
function stop() {
  worker?.terminate();
  worker = null;
  clearTimeout(idle);
  setBusy(false);
}
function run() {
  if (busy) return;
  clear();
  if (!$("cypher").value.trim()) {
    status("Enter a Cypher query.", true);
    return;
  }
  clearTimeout(idle);
  status(worker ? "Running…" : "Loading Relate in this tab…");
  setBusy(true);
  try {
    worker ??= new Worker("./worker.js", { type: "module" });
    worker.onmessage = (e) => render(e.data);
    worker.onerror = () =>
      render({
        error:
          "Could not start the WebAssembly worker. Check your browser and connection.",
      });
    timer = setTimeout(
      () =>
        render({
          error: "Run timed out. Try a smaller query or check your connection.",
        }),
      30000,
    );
    worker.postMessage({ files, statement: $("cypher").value });
  } catch (e) {
    render({ error: e.message });
  }
}
async function start() {
  const exercise = new URLSearchParams(location.search).get("exercise");
  if (exercise) {
    const lessons = await (await fetch("./exercises.json")).json();
    if (!Object.hasOwn(lessons, exercise)) throw new Error("Unknown exercise.");
    datasets = [lessons[exercise]];
    document.querySelector("h1").textContent = datasets[0].title;
    $("cases").hidden = true;
    document.documentElement.classList.add("exercise");
  } else {
    datasets = await (await fetch("./datasets.json")).json();
  }
  for (const data of datasets) {
    const button = el("button", data.title);
    button.dataset.id = data.id;
    button.onclick = () => {
      select(data.id);
      if (!embed && !exercise) history.replaceState(null, "", "#" + data.id);
    };
    $("cases").append(button);
  }
  function selectFromURL() {
    const id = location.hash.slice(1);
    select(datasets.find((d) => d.id === id)?.id || datasets[0].id);
  }
  selectFromURL();
  if (!embed && !exercise) addEventListener("hashchange", selectFromURL);
  $("note").oninput = () => {
    files[$("path").value] = $("note").value;
    clear();
  };
  $("cypher").oninput = clear;
  $("path").onchange = file;
  $("example").onchange = preset;
  $("run").onclick = run;
  $("run").disabled = false;
  $("reset").onclick = () => {
    if (busy) {
      stop();
      clear();
    } else select(active.id, true);
  };
  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      run();
    }
  });
}
start().catch((e) => status(e.message, true));
