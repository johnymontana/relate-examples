import init, { query } from "../../docs/playground/vault.js";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
const read = (file) =>
  readFileSync(new URL("../../docs/playground/" + file, import.meta.url));
await init({ module_or_path: gunzipSync(read("vault.wasm.gz")) });
for (const data of JSON.parse(read("datasets.json"))) {
  for (const [label, text] of Object.entries(data.queries)) {
    const result = JSON.parse(query(JSON.stringify(data.files), text));
    assert.equal(result.error, null);
    console.log(data.id, label, result.rows.length);
  }
}
assert.match(
  JSON.parse(query('{"Note/example.md":"hello"}', "CREATE (:Test)")).error,
  /read.only/i,
);

const exercises = JSON.parse(read("exercises.json"));
const run = (id, index=0) => {
  const {files, queries} = exercises[id];
  const {rows, error} = JSON.parse(query(JSON.stringify(files), Object.values(queries)[index]));
  assert.equal(error, null);
  return rows;
};
for (const [id, sample] of Object.entries(exercises)) {
  for (const [i, name] of Object.keys(sample.queries).entries()) {
    console.log(id, name, run(id, i).length);
  }
}
assert.equal(run("mixed")[0].target,"queu");
assert.equal(run("mixed",1).length,0);
assert.equal(run("rename").find(d=>d.decision==="queue").body,null);
assert.equal(run("rename",1)[0].uses,"queue");
assert(run("search").some(d=>d.decision.startsWith("0163")));
assert.equal(run("chain")[0].decision,"ADR-19");
assert.equal(run("chain",1)[0].decision,"ADR-12");
assert.equal(run("aspect")[0]["r.aspect"],"storage");
assert.equal(run("obsidian")[0].destination,"Maps/Trails.md");

// Follow the edits in the article, keeping the baseline fixtures above intact.
const { mixed, rename, chain, search, aspect, obsidian } = exercises;
assert.equal(run("mixed", 2).length, 0);
mixed.files["Runbook/retry.md"] = mixed.files["Runbook/retry.md"].replace(
  /USES:\n(  - [^\n]+\n)+/, "",
);
assert.deepEqual(run("mixed"), [{ runbook: "retry", target: null, status: null }]);
for (const key of ["Runbook/retry.md", "Decision/outbox.md"]) {
  rename.files[key] = rename.files[key].replace("Decision/queue", "Decision/payment-queue");
}
assert.equal(run("rename").length, 2);
assert.equal(run("rename", 1)[0].uses, "payment-queue");
search.queries["Title index"] = search.queries["Title index"].replace("checkpoint", "imports");
assert(run("search").some(d => d.decision.startsWith("0155")));
const middle = "Decision/ADR-12.md";
const last = "Decision/ADR-19.md";
chain.files[middle] = chain.files[middle].replace("accepted", "rejected");
assert.equal(run("chain")[0].decision, "ADR-19");
chain.files[middle] = chain.files[middle].replace("rejected", "accepted");
chain.files[last] = chain.files[last].replace("accepted", "proposed");
assert.equal(run("chain")[0].decision, "ADR-12");
aspect.files[middle] = aspect.files[middle].replace("storage", "file format");
assert.equal(run("aspect")[0]["r.aspect"], "file format");
const trails = Object.keys(obsidian.paths).find(k => obsidian.paths[k] === "Maps/Trails.md");
obsidian.files[trails] = obsidian.files[trails].replace("routes", "winter");
assert.deepEqual(run("obsidian")[0].tags, ["winter"]);
