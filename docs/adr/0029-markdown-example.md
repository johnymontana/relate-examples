# Keep the Markdown example runnable on its own

Status: accepted · Decided: 2026-12-13 · Scope: example 04

A reader coming from the article needs a few Markdown files and Cypher queries. Requiring the
extraction model or the full gallery build would add hundreds of megabytes to that first run.

Keep the fixtures, Python project, lockfile, tests and browser runtime in `examples/04-markdown/`.
Build the Pages download from tracked files there. The CLI and Rust crate follow ADR-0005.
The Rust bridge opens the Markdown snapshot on a virtual filesystem. Keeping its compiled module
with the exercises lets readers run the same engine offline with Node.js and in a browser worker.

The report preserves upstream ADR titles and paths verbatim in `docs/adr-report/nodes.json`
and `docs/adr-report/report.json` inside the example. These two datasets include historical
project names so readers can locate the original decisions. The exception covers only this
attributed upstream metadata. The browser import and export rules in R10 and R22 still apply.

`run.sh` checks the Python examples and compares the WebAssembly output with `expected/wasm.txt`.
Gallery builds run `browser/site.py` and publish the exercises and ZIP alongside examples 01–03.
