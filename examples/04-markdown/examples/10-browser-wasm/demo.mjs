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
