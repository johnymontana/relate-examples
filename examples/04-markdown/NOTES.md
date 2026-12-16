# Markdown storage in Relate 1.7.0

Run `./run.sh` with the matching CLI, uv and Node 22+. The Python tests verify the native results. The Node check exercises the same compressed module and presets as the browser. Rebuild the runtime with `browser/build.sh`.

| ID | Reproduction | Result |
| --- | --- | --- |
| V1 | Run the rename exercise with both references still pointing at queue. | The two links share a stub. The new decision is accepted, so the stale query still matches. |
| V2 | Change ADR-12 to rejected in the chain exercise. | The eight-hop query filters endpoints only and still returns ADR-19. |
| V3 | Run the search exercise. | The sample retains references and replacements among fourteen records. The citation queries give one row and zero. The ontology creates a title index. |
| V4 | Run the Obsidian exercise. | The projection merges the two Atlas references. Only the winter trip reaches a closed notice in two hops. |
| V5 | Run `node examples/10-browser-wasm/demo.mjs`. | The embedded engine rejects writes. Each query reopens a fresh in-memory filesystem. |
| V6 | In OKF, run Count notes and links on both copies. | Original has 9 nodes and no edges. Projected has 9 nodes and 22 edges. |
| V7 | In Architecture, remove VERIFIES and rerun Applicable decision. | Separate optional patterns retain the requirement and return null test fields. |
| V8 | In Link syntax, make RELATED a list. | A second edge replaces a scalar even when the target already has a LINKS edge. |
| V9 | In Memory, accept pnpm and the competing Bun proposal. | Recall returns two rows and Conflicts identifies the pair. The CLI checks before recall. |
| V10 | Run Check every target with an accepted Decision and a link to a Note. | Testing the target label after OPTIONAL MATCH catches the Note even when it is accepted. |
| V11 | Run Replacement dates in the citation exercise. | The two frontmatter dates compare as ISO strings. Missing values are counted separately in the full report. |
| V12 | Mark queue accepted while outbox supersedes it. | Status alone passes. Stale runbooks and Inconsistent status still find queue. |
| V13 | Correct ADR-0144 in the four-file history exercise. | Changing only the status adds one path. |
| V14 | Omit the inner scope with pnpm accepted. | The docs replacement hides the shop preference. Restoring the scope returns it. |
| V15 | Select SUPERSEDES in the two citation exercises on a phone. | The editor scrolls past the wrapped title to show the selected link. |
| V16 | Approve Bun manually with pnpm accepted, then reset and try the shortcut. | A status edit extends the chain. Redirecting Bun to replace cli creates the conflict. |

The numbered records in the dataset are upstream records, distinct from this repository’s own decisions.
