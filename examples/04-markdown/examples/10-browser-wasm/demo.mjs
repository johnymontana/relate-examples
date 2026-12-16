import init, { query } from "../../docs/playground/vault.js";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
const read = (file) =>
  readFileSync(new URL("../../docs/playground/" + file, import.meta.url));
await init({ module_or_path: gunzipSync(read("vault.wasm.gz")) });
const components = JSON.parse(
  query('{"Note/example.md":"hello"}', "CALL dbms.components()"),
);
assert.equal(components.error, null);
assert.deepEqual(components.rows.find((row) => row.name === "Relate")?.versions, ["1.7.0"]);
const tabs = JSON.parse(read("datasets.json"));
const samples = Object.fromEntries(tabs.map((d) => [d.id, d]));
samples.original = samples.okf.original;
Object.assign(samples, JSON.parse(read("exercises.json")));

function run(id, preset) {
  const { files, queries } = samples[id];
  const text = queries[preset || Object.keys(queries)[0]];
  assert(text, id + " " + preset);
  const { rows, error } = JSON.parse(query(JSON.stringify(files), text));
  assert.equal(error, null);
  return rows;
}
function edit(id, label) {
  const { files, changes } = samples[id];
  const { path, before, after } = changes.find((c) => c.label === label);
  assert(files[path].includes(before), label);
  files[path] = files[path].replace(before, after);
}
for (const [id, sample] of Object.entries(samples)) {
  for (const name of Object.keys(sample.queries)) {
    console.log(id, name, run(id, name).length);
  }
}
assert.match(
  JSON.parse(query('{"Note/example.md":"hello"}', "CREATE (:Test)")).error,
  /read.only/i,
);
assert.match(run("runbook")[0].guidance, /same transaction/);
edit("runbook", "Mark queue accepted");
assert.equal(run("runbook", "Check every target").length, 0);
assert.equal(run("runbook")[0].runbook, "retry");
assert.equal(run("runbook", "Inconsistent status")[0].recordedStatus, "accepted");
edit("runbook", "Use outbox");
assert.equal(run("runbook").length, 0);
edit("runbook", "Add a broken link");
assert.equal(run("runbook", "Missing or inactive").length, 0);
assert.equal(run("runbook", "Check every target")[0].target, "queu");
assert.deepEqual(
  run("mixed").map((r) => r.target),
  ["queu", "queue", null],
);
const audit = samples.mixed.files;
const extra = "Runbook/reconciliation.md";
const clean = audit[extra];
audit[extra] = clean.replace(
  '  - "[[Decision/outbox]]"',
  '  - "[[Decision/outbox]]"\n  - "[[Note/other]]"',
);
assert.equal(
  run("mixed").find((r) => r.runbook === "reconciliation").label,
  "Note",
);
audit["Note/other.md"] = "---\ntype: Note\nstatus: accepted\n---\nOther.";
assert.equal(
  run("mixed").find((r) => r.runbook === "reconciliation").status,
  "accepted",
);
audit[extra] = clean;
delete audit["Note/other.md"];
edit("mixed", "Remove the typo");
assert.deepEqual(
  run("mixed").map((r) => r.runbook),
  ["retry", "settlement"],
);
edit("mixed", "Mark queue accepted");
assert.deepEqual(run("mixed").map((r) => r.runbook), ["settlement"]);
assert.equal(run("mixed", "Stale runbooks")[0].runbook, "retry");
assert.equal(run("mixed", "Inconsistent status")[0].decision, "queue");
assert.equal(run("rename").find((d) => d.decision === "queue").body, null);
assert.equal(run("rename", "Stale runbooks")[0].uses, "queue");
edit("rename", "Fix retry");
assert.equal(run("rename", "Stale runbooks").length, 0);
assert.equal(run("rename", "Possible stubs")[0].candidate, "queue");
edit("rename", "Fix outbox");
assert.equal(run("rename", "Possible stubs").length, 0);
assert.equal(run("rename", "Stale runbooks")[0].uses, "payment-queue");
assert.equal(run("links", "Inspect properties")[0].scalar, "[[Note/Guide]]");
edit("links", "Make RELATED a list");
assert.deepEqual(
  run("links").map((d) => d.relationship),
  ["LINKS", "RELATED"],
);
assert.equal(run("links", "Inspect properties")[0].scalar, null);

const [citation] = run("search");
assert.deepEqual(
  [citation.reader, citation.retired, citation.replacement].map((s) =>
    s.slice(0, 4),
  ),
  ["0155", "0144", "0176"],
);
assert.equal(run("search", "Missing all").length, 0);
assert.deepEqual(run("search", "Replacement dates"), [
  {
    ...citation,
    citingDate: "2026-10-01",
    replacementDate: "2026-10-07",
    timing: "later",
  },
]);
edit("search", "Cite ADR-0176");
assert.equal(run("search", "Replacement dates").length, 0);
assert.equal(run("search").length, 0);
assert.equal(run("search", "ADR-0155 citations").length, 3);
assert(run("search", "Title index").some((r) => r.decision.startsWith("0163")));
const index = samples.search.queries;
index["Title index"] = index["Title index"].replace("checkpoint", "imports");
assert(run("search", "Title index").some((r) => r.decision.startsWith("0155")));

assert.equal(run("history", "Missing at least one").length, 0);
assert.equal(run("history")[0].status, "proposed");
edit("history", "Correct ADR-0144");
assert.equal(run("history")[0].status, "superseded");
assert.deepEqual(run("history", "Missing at least one"), [citation]);
assert.equal(run("history", "Missing all").length, 0);
assert.equal(run("conflict")[0].memory, "pnpm");
assert.equal(run("conflict", "Omit inner scope").length, 0);
// Approving the original draft makes a chain. The shortcut also redirects
// its target to cli, so both instructions compete for the same predecessor.
const conflict = samples.conflict.files;
const draft = conflict["Memory/draft.md"];
conflict["Memory/draft.md"] = draft.replace("status: proposed", "status: accepted");
assert.deepEqual(run("conflict").map((r) => r.memory), ["draft"]);
assert.equal(run("conflict", "Conflicts").length, 0);
conflict["Memory/draft.md"] = draft;
edit("conflict", "Accept Bun for the same job");
assert.deepEqual(run("conflict").map((r) => r.memory), ["draft", "pnpm"]);
assert.equal(run("conflict", "Conflicts")[0].original, "cli");

const [context] = run("context");
assert.match(context.description, /offline.*previously downloaded/);
assert.match(context.check, /Disconnect.*new A and unchanged B.*offline/);
edit("context", "Remove VERIFIES");
assert.deepEqual(run("context"), [{ ...context, test: null, check: null }]);
assert.equal(
  run("context", "Requirements without tests")[0].requirement,
  "Offline",
);
assert.equal(run("chain", "Applicable decision")[0].decision, "ADR-12");
assert.deepEqual(run("chain")[0].route, ["ADR-19", "ADR-12", "ADR-07"]);
assert.deepEqual(run("chain", "Check every step"), run("chain"));
edit("chain", "Reject ADR-12");
assert.equal(run("chain")[0].decision, "ADR-19");
assert.equal(run("chain", "Check every step").length, 0);
assert.equal(run("aspect", "Delivery guidance")[0].decision, "ADR-20");
edit("aspect", "Move ADR-20 to storage");
assert.match(samples.aspect.files["Decision/ADR-20.md"], /aspect: storage[\s\S]*network/);
assert.deepEqual(
  run("aspect").map((r) => r.aspect),
  ["storage", "storage"],
);
assert.equal(run("aspect", "Delivery guidance").length, 0);

assert.deepEqual(run("original", "Count notes and links"), [
  { notes: 9, links: 0 },
]);
assert.deepEqual(
  run("original").map((r) => r.policy),
  ["margin-standard", "revenue-recognition", "revenue-recognition"],
);
assert.deepEqual(run("okf", "Count notes and links"), [
  { notes: 9, links: 22 },
]);
assert.equal(
  run("okf", "Shared policy")[0].policy,
  "policies/revenue-recognition.md",
);
edit("okf", "Mark legacy metric stable");
assert.equal(run("okf").length, 0);
assert.match(
  samples.original.files["metrics/gross-margin-legacy.md"],
  /status: deprecated/,
);
assert.equal(run("obsidian")[0].plan, "Trips/Winter.md");
edit("obsidian", "Reopen the route");
assert.equal(run("obsidian").length, 0);
assert.deepEqual(
  run("obsidian", "Backlinks").map((r) => r.backlink),
  ["Maps/Atlas.md", "Trips/Winter.md"],
);
assert.equal(run("memory")[0].memory, "cli");
edit("memory", "Accept pnpm");
assert.equal(run("memory")[0].source, "ci");
assert.equal(run("memory", "History")[0].priorStatus, "accepted");
const scoped = samples.memory.queries.Recall;
samples.memory.queries.Recall = scoped.replace(
  "MATCH (:Memory {scope:'shop',",
  "MATCH (:Memory {",
);
assert.equal(run("memory").length, 0);
samples.memory.queries.Recall = scoped;
edit("memory", "Accept Bun for the same job");
assert.deepEqual(
  run("memory").map((r) => r.memory),
  ["draft", "pnpm"],
);
assert.deepEqual(run("memory", "Conflicts"), [
  { original: "cli", first: "draft", second: "pnpm" },
]);
