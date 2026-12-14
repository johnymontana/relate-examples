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
const previous = new Map();
function status(text, error = false) {
  $("status").textContent = text;
  $("status").className = error ? "error" : "";
}
function clear() {
  links = null;
  $("graph").hidden = true;
  $("matches").hidden = true;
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
  showQuery(true);
  $("cypher").value = active.queries[$("example").value];
  clear();
}
// Apply only the specified snippet, keeping unrelated edits in the same note.
function updateChanges() {
  for (const [i, button] of [...$("changes").children].entries()) {
    const { path, before, after } = active.changes[i];
    button.disabled =
      busy ||
      !files[path].includes(before) ||
      (after.includes(before) && files[path].includes(after));
  }
}
function focusEditor() {
  const editor = $("note");
  editor.focus({ preventScroll: true });
  // The embedded document is as tall as its contents. The parent scrolls.
  if (embed) {
    const { top, height } = editor.getBoundingClientRect();
    parent.postMessage({ vaultEditor: top + height / 2 }, location.origin);
  } else editor.scrollIntoView({ block: "center" });
}
// Native textareas expose character offsets but no line boxes. Measure the
// same wrapping at the editor's inner width, including any scrollbar gutter.
function revealSelection(editor) {
  if (editor.scrollHeight <= editor.clientHeight) return;
  const style = getComputedStyle(editor);
  const mirror = el("div", editor.value);
  Object.assign(mirror.style, {
    position: "fixed",
    visibility: "hidden",
    top: "0",
    width: editor.clientWidth + "px",
    padding: style.padding,
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    whiteSpace: "pre-wrap",
    overflowWrap: "break-word",
    tabSize: style.tabSize,
  });
  document.body.append(mirror);
  const range = document.createRange();
  range.setStart(mirror.firstChild, editor.selectionStart);
  range.setEnd(mirror.firstChild, editor.selectionEnd);
  const { top, height } = range.getBoundingClientRect();
  mirror.remove();
  // Keep the first line visible even for an edit taller than the editor.
  const space = Math.max(0, (editor.clientHeight - height) / 2);
  editor.scrollTop = top - space;
}
function showText(path, start, length) {
  $("path").value = path;
  file();
  const editor = $("note");
  focusEditor();
  editor.setSelectionRange(start, start + length);
  revealSelection(editor);
}
function changeNote({ path, before, after, explanation }) {
  const start = files[path].indexOf(before);
  if (start < 0) return;
  files[path] = files[path].replace(before, () => after);
  clear();
  showText(path, start, after.length);
  updateChanges();
  status((explanation || "Edited " + filename(path) + ".") + " Run the query again.");
}
function select(id, reset = false) {
  if (busy) stop();
  const tab =
    datasets.find((d) => d.id === id || d.original?.id === id) || datasets[0];
  const keepQuery = !reset && tab.original && ["okf", "original"].includes(active?.id)
    ? $("example").value : null;
  active = tab.original?.id === id ? tab.original : tab;
  $("views").hidden = !tab.original;
  $("original").setAttribute("aria-pressed", active === tab.original);
  $("projected").setAttribute("aria-pressed", active === tab);
  if (reset || !edits.has(active.id)) {
    edits.set(active.id, { ...active.files });
    previous.set(active.id, new Map());
  }
  files = edits.get(active.id);
  for (const button of $("cases").children)
    button.setAttribute("aria-pressed", button.dataset.id === tab.id);
  $("hint").textContent = active.hint;
  $("path").replaceChildren(
    ...Object.keys(files).map((k) => new Option(filename(k), k)),
  );
  $("changes").replaceChildren(
    ...(active.changes || []).map((change) => {
      const button = el("button", change.label);
      button.title = filename(change.path);
      button.onclick = () => changeNote(change);
      return button;
    }),
  );
  updateChanges();
  $("example").replaceChildren();
  const guided = el("optgroup", ""),
    explore = el("optgroup", "");
  guided.label = "Guided queries";
  explore.label = "Explore the vault";
  for (const name of Object.keys(active.queries)) {
    const group = [
      "All links",
      "Note contents",
      "All titles",
      "Projected notes",
    ].includes(name)
      ? explore
      : guided;
    group.append(new Option(name, name));
  }
  $("example").append(guided);
  if (explore.children.length) $("example").append(explore);
  if (keepQuery && Object.hasOwn(active.queries, keepQuery)) $("example").value = keepQuery;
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
  button.dataset.path = path;
  button.setAttribute("aria-pressed", path === $("path").value);
  button.onclick = () => {
    $("path").value = path;
    file();
    focusEditor();
  };
  return button;
}
function relationship(row) {
  // Restrict lookup to the matching YAML field. A note can link to the
  // same target under two keys, or repeat the same wikilink in prose.
  const text = files[row.a] || "";
  const key = "\n" + row.link + ":";
  const start = text.indexOf(key);
  const field = text.slice(start + key.length).split(/\n(?=\S)/)[0];
  const link = "[[" + row.b.replace(/\.md$/, "") + "]]";
  const found = field.indexOf(link);
  const canSelect = start >= 0 && found >= 0;
  const edge = el(canSelect ? "button" : "span", row.link);
  edge.className =
    "edge" +
    (["REPLACES", "SUPERSEDES"].includes(row.link) ? " replacement" : "");
  if (canSelect) {
    edge.title = "Select " + row.link + " in " + filename(row.a);
    edge.setAttribute(
      "aria-label",
      edge.title + " pointing to " + filename(row.b),
    );
    edge.onclick = () =>
      showText(row.a, start + key.length + found, link.length);
  }
  return edge;
}
function connection(row) {
  const line = el("div", "");
  line.className = "flow";
  line.append(
    node(row.a, row.source),
    relationship(row),
    node(row.b, row.target),
  );
  return line;
}
// Only trace unmodified presets that return the actual endpoints. Verify
// each hop against the worker's links rather than inferring arbitrary paths.
function trace(rows) {
  $("routes").replaceChildren();
  if ($("cypher").value.trim() !== active.queries[$("example").value].trim())
    return;
  const matched = new Set();
  function include(a, type, b) {
    const link = links.find(
      (e) =>
        (e.a === a || e.source === a) &&
        e.link === type &&
        (e.b === b || e.target === b),
    );
    if (link) matched.add(link);
  }
  for (const r of rows) {
    if (r.component && r.predecessor && r.decision) {
      const previous = "Decision/" + r.predecessor + ".md";
      const current = "Decision/" + r.decision + ".md";
      include(previous, "GOVERNS", "Component/" + r.component + ".md");
      include(current, "SUPERSEDES", previous);
      if (r.requirement) {
        const requirement = "Requirement/" + r.requirement + ".md";
        include(current, "REFERENCES", requirement);
        if (r.test) include("Test/" + r.test + ".md", "VERIFIES", requirement);
      }
    } else if (r.runbook && r.replacement) {
      include(
        "Runbook/" + r.runbook + ".md",
        "USES",
        "Decision/" + r.uses + ".md",
      );
      include(
        "Decision/" + r.replacement + ".md",
        "SUPERSEDES",
        "Decision/" + r.uses + ".md",
      );
    } else if (r.decision && r.replacement) {
      const folder = active.id === "history" ? "adr/" : "Decision/";
      include(folder + r.replacement + ".md", "SUPERSEDES", folder + r.decision + ".md");
    } else if (r.reader && r.replacement) {
      include(
        "adr/" + r.reader + ".md",
        "REFERENCES",
        "adr/" + r.retired + ".md",
      );
      include(
        "adr/" + r.replacement + ".md",
        "SUPERSEDES",
        "adr/" + r.retired + ".md",
      );
    } else if (Array.isArray(r.route)) {
      r.route
        .slice(1)
        .forEach((name, i) =>
          include(
            "Decision/" + r.route[i] + ".md",
            "SUPERSEDES",
            "Decision/" + name + ".md",
          ),
        );
    } else if (r.plan && r.notice) {
      include(r.plan, "WIKILINK", r.route);
      include(r.route, "WIKILINK", r.notice);
    } else if (r.reader && r.retired) {
      include(r.reader, "LINKS_TO", r.retired);
    } else if (r.policy && r.first) {
      include(r.first, "SOURCED_FROM", r.policy);
      include(r.second, "SOURCED_FROM", r.policy);
    }
  }
  $("matches").hidden = !matched.size;
  $("routes").append(...Array.from(matched, connection));
}
function draw() {
  $("graph").hidden = false;
  $("connections").replaceChildren();
  $("count").textContent =
    links.length + (links.length === 1 ? " link in vault" : " links in vault");
  const selected = $("path").value;
  for (const button of $("routes").querySelectorAll("[data-path]"))
    button.setAttribute("aria-pressed", button.dataset.path === selected);
  drawNetwork($("network"), links, selected, files);
  $("selection").replaceChildren(
    "Selected file ",
    el("strong", filename(selected)),
    ".",
  );
  const score = (r) => Number(r.a === selected || r.b === selected);
  for (const row of [...links].sort((a, b) => score(b) - score(a))) {
    $("connections").append(connection(row));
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
  const history = previous.get(active.id);
  const key = $("example").value;
  const earlier = history.get(key);
  const result = JSON.stringify(data.rows);
  const count = (n) => n + (n === 1 ? " row" : " rows");
  let comparison = "";
  if (earlier) {
    comparison =
      earlier.total !== data.total
        ? " · Previously " + count(earlier.total)
        : earlier.result !== result
          ? " · Values changed"
          : " · Same rows shown";
  }
  status(
    (data.total > 30 ? "First 30 of " : "") + count(data.total) + comparison,
  );
  history.set(key, { total: data.total, result });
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
        cell.append(
          label,
          el("span", typeof value === "string" ? value : JSON.stringify(value)),
        );
      }
    }
    $("results").append(table);
  }
  // Keep edits in the frame, release idle WASM heaps across multiple exercises.
  if (embed) idle = setTimeout(stop, 60000);
  if (
    active.id === "memory" &&
    key === "Recall" &&
    data.rows.some((r) => r.memory === "draft") &&
    !data.rows.some((r) => r.memory === "pnpm") &&
    files["Memory/pnpm.md"].includes("status: proposed")
  ) {
    $("status").append(
      " · Bun is active. Accept pnpm too, then run Conflicts.",
    );
  }
  if ($("cypher").value.trim() === active.queries[key].trim()) {
    if (key === "Applicable decision" && data.rows.some(r => r.requirement && !r.test)) {
      $("status").append(" · A requirement has no linked test. Try Requirements without tests.");
    }
    if ((key === "Conflicts" && data.total) ||
        (key === "Recall" && ["draft", "pnpm"].every(id => data.rows.some(r => r.memory === id))
          && ["draft", "pnpm"].every(id => files["Memory/" + id + ".md"].includes("[[Memory/cli]]")))) {
      $("status").append(" · Two accepted instructions replace the same memory. The Python CLI blocks recall until you resolve the conflict.");
    }
  }
  links = data.links;
  trace(data.rows);
  draw();
}
function setBusy(value) {
  busy = value;
  updateChanges();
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
function showQuery(visible) {
  $("cypher").hidden = !visible;
  $("toggle-query").setAttribute("aria-expanded", visible);
  $("toggle-query").textContent = visible ? "Hide Cypher" : "Show Cypher";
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
  $("original").onclick = () => select("original");
  $("projected").onclick = () => select("okf");
  $("note").oninput = () => {
    files[$("path").value] = $("note").value;
    updateChanges();
    clear();
  };
  $("cypher").oninput = clear;
  $("back").onclick = focusEditor;
  $("toggle-query").onclick = () => showQuery($("cypher").hidden);
  matchMedia("(max-width: 720px)").addEventListener("change", () =>
    showQuery(true),
  );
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
