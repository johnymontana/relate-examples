// @ts-check
/**
 * harness/companies.mjs: what harness/store-checks.mjs and harness/introspect.mjs share. They read
 * the companies document and build its store on Relate's WASM build, in memory, as the page will
 * (web/load.js loadPlan and runPlan; NOTES D8 to D10). harness/store.mjs builds the same store and
 * keeps its own copy of these lines, because it also feeds the native twin.
 *
 *   openDocument(file?)   {doc, file, ogs}: the plain document (lib/ogs.mjs parse) and its path
 *   buildStore(doc, file) {db, exec, query, free, nodes, relationships}: a fresh handle, loaded
 *   kebab(name)           the document's id convention: SECFiling -> sec-filing, HAS_CEO -> has-ceo,
 *                         nbEmployees -> nb-employees
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import * as sdk from '@neo4j/ontology-graph-spec';
import { createOgs } from '../../../lib/ogs.mjs';
import * as rw from '../../../lib/relate_wasm.mjs';
import { loadPlan, runPlan } from '../web/load.js';

export const EX = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const RELATE = '1.3.0';
export const DOCUMENT = path.join(EX, 'data/companies.ontology.yaml');
export const SCHEMA_DOCUMENT = path.join(EX, 'data/companies.schema.json');

const sdkVersion = JSON.parse(fs.readFileSync(path.join(EX, 'node_modules/@neo4j/ontology-graph-spec/package.json'), 'utf8')).version;
export const ogs = createOgs({ yaml, sdk, sdkVersion });
export { sdk };

/** @param {string} [file] */
export function openDocument(file = DOCUMENT) {
  return { doc: /** @type {Record<string, any>} */ (ogs.parse(fs.readFileSync(file, 'utf8'))), file };
}

/** @type {any} */
let engine = null;

/**
 * A fresh in-memory store, loaded from the document's tables by its plan. Throws (LoadError, or the
 * engine's error) when the load does not complete: the handle is freed, never reused (ADR-0022).
 * @param {Record<string, any>} doc @param {string} file
 */
export async function buildStore(doc, file) {
  if (!engine) {
    // this example's own bundle (ADR-0008), wherever the harness is started from
    process.env.RELATE_WASM_DIR ??= path.join(EX, 'node_modules/@relate/relate-wasm');
    engine = await rw.loadNode(RELATE);
    engine.initSync();
  }
  const plan = loadPlan(doc);
  const dir = path.join(path.dirname(file), plan.directory);
  const db = new engine.RelateDb();
  const exec = (/** @type {string} */ s, /** @type {any} */ p) => rw.exec(db, s, p);
  try {
    const report = await runPlan(plan, {
      exec,
      readFile: async (name) => {
        const b = fs.readFileSync(path.join(dir, name));
        return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
      },
    });
    return {
      db,
      exec,
      /** @param {string} s @param {Record<string, any>} [p] */
      query: (s, p) => /** @type {Array<Record<string, any>>} */ (rw.exec(db, s, p).rows),
      free: () => db.free(),
      nodes: report.nodes,
      relationships: report.relationships,
    };
  } catch (e) {
    db.free();
    throw e;
  }
}

/** @param {string} s */
export const kebab = (s) => s
  .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
  .replace(/([A-Z]+)([A-Z][a-z])/g, '$1-$2')
  .replaceAll('_', '-')
  .toLowerCase();
