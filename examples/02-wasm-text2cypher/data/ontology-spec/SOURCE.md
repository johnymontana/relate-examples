# Where `data/ontology-spec/` comes from

The JSON Schema of the **Neo4j Ontology Graph Specification 1.1.0** (`$id`
`https://neo4j.com/docs/ontology-graph-spec/1.1.0/schema.json`, JSON Schema draft 2020-12; the spec is
documented at <https://neo4j.com/docs/ontology-graph-spec/>), copied verbatim from
[neo4j/ontology-graph-spec](https://github.com/neo4j/ontology-graph-spec) at tag `release/v0.13.0`,
commit `d3b4ec6de7d570139e3ba3aef5d64990155440e4`: the release of the official SDK this example pins
(npm `@neo4j/ontology-graph-spec` 0.13.0). sha256
`c8fc0021c86b944a3090e7c5e084409970274fdabea79c8b715976fc09da78eb`; `harness/document.mjs` pins it.

**Licence:** Apache License 2.0, the same text as `../LICENSE-ontology-graph-spec.txt` (the
repository's `LICENSE` at that commit). **Changes:** none.

**How this example uses it.** `harness/document.mjs` validates `../companies.ontology.yaml` against
it with ajv (a dev dependency, `strict` mode): the strict check that refuses a field the
specification does not have, which the SDK silently drops. It is a harness file and is not shipped in
`dist/`.
