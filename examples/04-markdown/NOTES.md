# Markdown storage in Relate 1.6.0

Run `./run.sh` with the matching CLI, uv and Node 22+. The Python tests verify the native results. The Node check exercises the same compressed module and presets as the browser. Rebuild the runtime with `browser/build.sh`.

| ID | Reproduction | Result |
| --- | --- | --- |
| V1 | Run the rename exercise with both references still pointing at queue. | The two links share a stub. The new decision is accepted, so the stale query still matches. |
| V2 | Change ADR-12 to rejected in the chain exercise. | The eight-hop query filters endpoints only and still returns ADR-19. |
| V3 | Run the search exercise. | A sample of fourteen records and the vault ontology create an in-memory full-text title index. |
| V4 | Run the Obsidian exercise. | The Python adapter resolves both references before WASM reads the projection. |
| V5 | Run `node examples/10-browser-wasm/demo.mjs`. | The embedded engine rejects writes. Each query reopens a fresh in-memory filesystem. |

The numbered records in the dataset are upstream records, distinct from this repository’s own decisions.
