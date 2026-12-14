# Run Relate in WebAssembly

For recipe 10 install Node.js 22+ and run this from the [example 04 directory](../../)

```sh
uv run demo --example browser
```

**Five datasets, eight exercises and a read-only check**

[Open the playground](https://johnymontana.github.io/relate-examples/04-markdown/playground/) or serve the static site from the example 04 directory.

```sh
python3 -m http.server 8000 --bind 127.0.0.1 --directory docs
```

Visit http://127.0.0.1:8000/playground/ and run a query. Each run opens a fresh read-only MemoryVfs via the [Rust binding](../../browser/wasm/src/lib.rs). The checked-in WASM module exposes this custom binding’s `query(files_json, statement)` function. Examples 01–03 use the standard `@relate/relate-wasm` package. Use the binding and worker together when adapting the Markdown playground.

The worker runs a second query for the diagram. The diagram shows the selected note’s neighbors, the list shows up to 100 directed edges and results display up to 30 rows. Use small datasets. Edits stay in memory until refresh.

Serving `docs/` runs the playground and ADR report offline. The gallery and ZIP links go to the public site. In a full Git checkout, run `python3 browser/site.py` and serve `dist/` instead to test the generated ZIP.

Regenerate data with `uv run browser/datasets.py` and `uv run browser/exercises.py`. To rebuild the checked-in runtime install Rust 1.100.1 with rustup and wasm-pack, then run `bash browser/build.sh`. The script installs the WebAssembly target and builds against Cargo.lock.

The 57 presets cover both OKF views. The Node check also applies each guided edit and checks the changed answers. The Python test writes each fixture to disk and checks native query counts against the same expected output. **Trace matching links** appears on supported presets with matching paths. Click a relationship to select its wikilink. Custom Cypher still shows the selected file’s neighbors. The previous result summary compares runs of the selected preset in the current view.
