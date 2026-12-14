import init, { query } from "./vault.js";

// Reuse the engine, but open a fresh read-only filesystem for each query.
async function loadEngine() {
  const response = await fetch("./vault.wasm.gz");
  if (!response.ok) throw new Error("Could not download Relate. Try again.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  // Some hosts already serve .gz assets with Content-Encoding: gzip.
  const wasmBytes =
    bytes[0] === 0x1f
      ? await new Response(
          new Blob([bytes])
            .stream()
            .pipeThrough(new DecompressionStream("gzip")),
        ).arrayBuffer()
      : bytes;
  await init({ module_or_path: wasmBytes });
}

const ready = loadEngine();
self.onmessage = async ({ data }) => {
  try {
    await ready;
    const { columns, rows, error } = JSON.parse(
      query(JSON.stringify(data.files), data.statement),
    );
    if (error) throw new Error(error);
    const graph = JSON.parse(
      query(
        JSON.stringify(data.files),
        `
      MATCH (a)-[r]->(b)
      RETURN labels(a)[0] + '/' + a.name + '.md' AS a,
             labels(b)[0] + '/' + b.name + '.md' AS b,
             a.path AS source, b.path AS target, type(r) AS link
      ORDER BY a, link, b LIMIT 100`,
      ),
    );
    if (graph.error) throw new Error(graph.error);
    self.postMessage({
      links: graph.rows,
      columns,
      rows: rows?.slice(0, 30),
      total: rows?.length,
      error,
    });
  } catch (error) {
    self.postMessage({ error: error.message });
  }
};
