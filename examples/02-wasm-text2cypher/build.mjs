#!/usr/bin/env node
// @ts-check
/**
 * build.mjs: example 02's static site, dist/ (published by site/build.mjs on GitHub Pages).
 *
 *   npm run build                 # = node build.mjs: dist/ from web/, data/ and node_modules
 *   node build.mjs [--out <dir>]  # somewhere else
 *   node build.mjs --no-database  # without the database download (quicker; the page then offers none)
 *
 * dist/ is self-contained, deterministic (the same inputs give the same bytes: esbuild's output
 * depends on nothing but its inputs, and nothing time- or host-dependent is written; the one
 * exception is the database file below, whose content is fixed and whose bytes are not: NOTES P22)
 * and runs from any sub-path: every URL in it is relative. Layout:
 *
 *   index.html style.css            the page (web/)
 *   app.js engine.worker.js llm.worker.js embed.worker.js   the page's modules and its three workers, each
 *                                   bundled by esbuild from web/ and lib/; the heavy packages stay outside
 *                                   them, imported from the versioned directories below, the SDK, NVL,
 *                                   WebLLM and Transformers.js only when the page first needs them
 *   assets/relate-<ver>/            relate.js, relate_bg.wasm, trap.js and snippets/relate-wasm-<hash>/js/opfs.js from npm's
 *                                   @relate/relate-wasm (the lockfile's integrity is the pin; lib/relate_wasm.mjs check()
 *                                   refuses any other version), and LICENSE.txt (data/LICENSE-relate.txt, sha256-pinned)
 *   assets/web-llm-<ver>/           web-llm.js (@mlc-ai/web-llm, minified into one module) and LICENSE.txt
 *   assets/transformers-<ver>/      transformers.js (@huggingface/transformers, minified into one module with the
 *                                   onnxruntime-web glue it imports) and onnxruntime-web's WebAssembly build
 *                                   (ort-wasm-simd-threaded.mjs and .wasm), with every licence, as example 03
 *                                   ships them. Loaded only when a text has no committed vector (NOTES D30)
 *   assets/ontology-graph-spec-<ver>/  ontology-graph-spec.js (the SDK, minified into one module), LICENSE.txt and
 *                                   THIRD_PARTY.txt (the Kotlin libraries compiled into it)
 *   assets/nvl-<ver>/               nvl.js and HierarchicalLayout.worker.js (web/vendor-entry.mjs, as example 01 bundles them),
 *                                   their .LEGAL.txt, NVL-LICENSE.txt, each bundled npm package's licence and THIRD_PARTY-npm.txt
 *   assets/js-yaml-<ver>/           js-yaml.js (its ESM build) and LICENSE.txt
 *   assets/public-sans-<ver>/       Public Sans (variable, latin) and its licence
 *   assets/ibm-plex-mono-<ver>/     IBM Plex Mono (400, 500, 600, latin) and its licence
 *   assets/relate-brand-<ver>/      Relate's logo, favicons and mascot (data/brand/), with the brand kit's README.txt
 *   assets/companies-<hash>/        what the page reads, as data/ holds it: companies.ontology.yaml,
 *                                   companies.schema.json, questions.json, embeddings.json, recorded/<model>.json,
 *                                   SOURCE.md, eval/summary.txt (the layer ablations the prompt view quotes),
 *                                   eval/evidence.json (the Evidence view's, fetched when it is first shown) and
 *                                   tables/ (manifest.json and every file it lists). <hash> is the
 *                                   first 12 hex of a sha256 over every file's path and sha256, so a new export,
 *                                   document or recording is a new URL; app.js is given the directory
 *                                   (__EX02_DATA__), and the engine worker reads the tables relative to it
 *   assets/companies-database-<hash>/  companies.rl, the data as one native Relate database file, and SOURCE.md
 *                                   (NOTES D58). Built here: harness/store.mjs makes the load plan and the WASM
 *                                   store's content digest (D12), harness/store.py runs the plan on native Relate
 *                                   through the relate-db binding (`uv run`) and checks the file has that digest.
 *                                   <hash> is the first 12 hex of the digest. Without uv or the binding the build
 *                                   ships no database and says so; with EXAMPLES_REQUIRE naming `native` (the Pages
 *                                   workflow and run.sh name it) it fails instead. A binding of another version
 *                                   always fails
 *   database.json                   what the build shipped there (web/database.js manifestOf): the page reads it,
 *                                   and offers the file only when it is there
 *   THIRD_PARTY.md
 *
 * Directories under assets/ are versioned: a new version is a new URL, so GitHub Pages' 10-minute
 * cache never serves a stale one. The model weights are not shipped: WebLLM fetches them from the
 * Hugging Face Hub at the revisions web/llm.js pins, and the model libraries from GitHub at a pinned
 * commit, each checked against its SRI hash. Nor is the embedding model: web/embed.worker.js fetches
 * its four files from the Hub at the revision web/ontograph.js MODEL pins, each checked against its sha256.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import * as relateWasm from '../../lib/relate_wasm.mjs';
import { FILE as DATABASE_FILE, MANIFEST as DATABASE_MANIFEST, databaseDir, manifestOf } from './web/database.js';

export const EX = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(EX, '../..');
export const RELATE = '1.7.0';
const MODULES = path.join(EX, 'node_modules');
/** Relate's LICENSE at tag v<RELATE> (https://github.com/relatedb/relate/blob/v1.7.0/LICENSE): its sha256 (as example 01 pins it). */
const RELATE_LICENSE_SHA256 = 'ac87d12e27d69f09130a7b4178e48e995ab131e4b476aa188e58ffac7ed7fab3';
/** The MIT License text with onnxruntime-web's copyright line (its npm package ships no licence file: 03's T4), as example 03 pins it. */
const ORT_LICENSE_SHA256 = '2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c';
/** onnxruntime-web's WebAssembly build: the files its `wasm` entry point loads (03's T2). */
const ORT_FILES = ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];
/** The page's entries (bundled), the modules they import, and its static files; any other web/ file is an error. */
const ENTRIES = ['app.js', 'engine.worker.js', 'llm.worker.js', 'embed.worker.js'];
const MODULES_IN = ['anatomy.js', 'ask-events.js', 'checks.js', 'compare.js', 'conformance.js', 'csv.js', 'curation.js', 'database.js', 'ddl.js', 'docforms.js', 'dom.js', 'embedder.js', 'engine.js', 'engine-client.js', 'evidence.js', 'explore.js', 'lint.js',
  'llm.js', 'load.js', 'ontograph.js', 'ontology.js', 'page-providers.js', 'profile.js', 'prompts.js', 'providers.js', 'recording-prompt.js', 'resultgraph.js', 'score.js', 'session.js',
  'state.js', 'uses.js', 'view-ask.js', 'view-checks.js', 'view-document.js', 'view-evidence.js', 'view-graph.js', 'view-ontology.js', 'view-prompt.js', 'webllm.js'];
const STATIC = ['index.html', 'style.css'];
const INPUTS = ['vendor-entry.mjs'];
/** The Relate brand kit this page uses (data/brand/README.txt names the version). */
export const BRAND = '1.0';
const BRAND_FILES = ['relate-logo-navy.svg', 'relate-logo-white.svg', 'favicon.svg', 'favicon.ico', 'apple-touch-icon.png',
  'archie-mascot.svg', 'archie-mascot-flair.svg', 'README.txt'];
/** The font files the page's @font-face rules name, by package. */
const FONTS = /** @type {Record<string, {dir: string, files: string[]}>} */ ({
  '@fontsource-variable/public-sans': { dir: 'public-sans', files: ['public-sans-latin-wght-normal.woff2'] },
  '@fontsource/ibm-plex-mono': { dir: 'ibm-plex-mono', files: ['ibm-plex-mono-latin-400-normal.woff2', 'ibm-plex-mono-latin-500-normal.woff2', 'ibm-plex-mono-latin-600-normal.woff2'] },
});
/** What the page reads from data/, beside tables/ (which ships as its manifest lists it). */
const DATA = ['companies.ontology.yaml', 'companies.schema.json', 'questions.json', 'embeddings.json', 'recorded/gpt-6.2-sol.json', 'SOURCE.md', 'eval/summary.txt', 'eval/evidence.json'];
/** The Kotlin libraries compiled into the SDK (neo4j/ontology-graph-spec release/v0.13.0, gradle/libs.versions.toml). */
const OGS_SDK_RUNTIME = [
  'Kotlin standard library 2.3.20 (JetBrains, Apache-2.0)',
  'kotlinx.serialization 1.10.0, core and JSON (JetBrains, Apache-2.0)',
  'kotlinx.coroutines and kotlinx-atomicfu (JetBrains, Apache-2.0)',
  'kotlin-wrappers kotlin-typescript and kotlin-js-plain-objects, with seskar (JetBrains and contributors, Apache-2.0)',
  'yamlkt 0.13.0 (Him188, Apache-2.0)',
];

export class BuildError extends Error {}

const sha256 = (/** @type {Buffer|string} */ b) => createHash('sha256').update(b).digest('hex');
const rel = (/** @type {string} */ p) => path.relative(process.cwd(), p) || '.';
/** @param {string} pkg */
function version(pkg) {
  const file = path.join(MODULES, pkg, 'package.json');
  if (!fs.existsSync(file)) throw new BuildError(`no node_modules/${pkg}: run npm ci --omit=peer`);
  return JSON.parse(fs.readFileSync(file, 'utf8')).version;
}

/** The versioned asset directories, by package. */
export function assetDirs() {
  return {
    relate: `assets/relate-${RELATE}`,
    webllm: `assets/web-llm-${version('@mlc-ai/web-llm')}`,
    transformers: `assets/transformers-${version('@huggingface/transformers')}`,
    ogs: `assets/ontology-graph-spec-${version('@neo4j/ontology-graph-spec')}`,
    nvl: `assets/nvl-${version('@neo4j-nvl/base')}`,
    yaml: `assets/js-yaml-${version('js-yaml')}`,
    sans: `assets/public-sans-${version('@fontsource-variable/public-sans')}`,
    mono: `assets/ibm-plex-mono-${version('@fontsource/ibm-plex-mono')}`,
    brand: `assets/relate-brand-${BRAND}`,
  };
}

/** What the page needs that is not in the repository: [] when the build can run. */
export async function verifyInputs() {
  const problems = [];
  const info = await relateWasm.check(RELATE);
  if (!info.ok) problems.push(`Relate ${RELATE} WASM: ${info.reason}`);
  const lic = path.join(EX, 'data/LICENSE-relate.txt');
  if (!fs.existsSync(lic) || sha256(fs.readFileSync(lic)) !== RELATE_LICENSE_SHA256) problems.push(`${rel(lic)} is not Relate's LICENSE at v${RELATE}`);
  const ortLic = path.join(EX, 'data/LICENSE-onnxruntime.txt');
  if (!fs.existsSync(ortLic) || sha256(fs.readFileSync(ortLic)) !== ORT_LICENSE_SHA256) problems.push(`${rel(ortLic)} is not the pinned licence text`);
  const pins = JSON.parse(fs.readFileSync(path.join(EX, 'package.json'), 'utf8')).dependencies;
  for (const [pkg, want] of Object.entries(pins)) {
    let got;
    try { got = version(pkg); } catch { got = null; }
    if (got !== want) problems.push(`node_modules/${pkg} is ${got ?? 'missing'}, package.json pins ${want}: run npm ci --omit=peer`);
  }
  // the page's stylesheet declares the brand's colours as the brand kit gives them
  const css = fs.readFileSync(path.join(EX, 'web/style.css'), 'utf8');
  for (const [name, hex] of Object.entries(JSON.parse(fs.readFileSync(path.join(EX, 'data/brand/relate-colors.json'), 'utf8')))) {
    if (!new RegExp(`--relate-${name}:\\s*${hex};`, 'i').test(css)) problems.push(`web/style.css does not declare --relate-${name}: ${hex} (data/brand/relate-colors.json)`);
  }
  return problems;
}

/**
 * The files of assets/companies-<hash>/: [published path inside it, source path], sorted, and the
 * directory's name. tables/ is its manifest and exactly the files it lists, each checked against
 * the manifest's byte count and sha256.
 */
export function dataFiles() {
  const dir = path.join(EX, 'data');
  /** @type {Array<[string, string]>} */ const files = DATA.map((f) => [f, path.join(dir, f)]);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'tables/manifest.json'), 'utf8'));
  files.push(['tables/manifest.json', path.join(dir, 'tables/manifest.json')]);
  for (const [name, t] of Object.entries(/** @type {Record<string, any>} */ (manifest.tables ?? {}))) {
    const from = path.join(dir, 'tables', name);
    if (!fs.existsSync(from)) throw new BuildError(`data/tables/${name}: listed in the manifest, missing on disk`);
    const bytes = fs.readFileSync(from);
    if (bytes.length !== t.bytes || sha256(bytes) !== t.sha256) throw new BuildError(`data/tables/${name}: not the file the manifest describes (bytes or sha256)`);
    files.push([`tables/${name}`, from]);
  }
  files.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const digest = createHash('sha256');
  for (const [to, from] of files) digest.update(`${to}\0${sha256(fs.readFileSync(from))}\n`);
  return { files, name: `companies-${digest.digest('hex').slice(0, 12)}` };
}

/** Relate's files in the npm package. */
function relateFiles() {
  const dir = path.join(MODULES, '@relate/relate-wasm');
  const snippets = fs.readdirSync(path.join(dir, 'snippets')).filter((d) => d.startsWith('relate-wasm-') && fs.existsSync(path.join(dir, 'snippets', d, 'js/opfs.js')));
  if (snippets.length !== 1) throw new BuildError(`node_modules/@relate/relate-wasm: expected one snippets/relate-wasm-<hash>/js/opfs.js, found ${snippets.length}`);
  return { dir, files: ['relate.js', 'relate_bg.wasm', 'trap.js', `snippets/${snippets[0]}/js/opfs.js`] };
}

/**
 * The npm packages an esbuild bundle took code from (its metafile: inputs with bytes in an output), with their licence files:
 * [{name, version, licence: path | null}].
 * @param {any} meta
 */
function bundledPackages(meta) {
  const seen = new Map();
  // Only the packages that put bytes into an output: a tree-shaken package (NVL's Segment analytics) is neither shipped nor listed.
  const used = new Set();
  for (const o of Object.values(meta.outputs)) for (const [input, x] of Object.entries(/** @type {any} */ (o).inputs ?? {})) if (/** @type {any} */ (x).bytesInOutput > 0) used.add(input);
  for (const input of Object.keys(meta.inputs).filter((i) => used.has(i))) {
    const posix = input.split(path.sep).join('/');
    // the last node_modules/<package>/ in the path (a nested dependency is its own package)
    const all = [...posix.matchAll(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\//g)];
    const m = all[all.length - 1];
    if (!m) continue;
    const dir = path.join(EX, posix.slice(0, (m.index ?? 0) + m[0].length - 1));
    if (seen.has(dir)) continue;
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const licence = fs.readdirSync(dir).filter((f) => /^(LICEN[CS]E|COPYING)(\.|$)/i.test(f)).sort()[0];
    seen.set(dir, { name: pkg.name, version: pkg.version, licenceName: pkg.license ?? null, licence: licence ? path.join(dir, licence) : null });
  }
  return [...seen.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * esbuild resolution for the page's bundles: the packages that live in assets/ stay external,
 * imported by their dist-relative path; Node's own modules (lib/relate_wasm.mjs imports them only
 * when it runs in Node) stay external too and are never reached in a browser.
 * @param {Record<string, string>} map  specifier -> dist path
 * @returns {esbuild.Plugin}
 */
function externals(map) {
  return {
    name: 'ex02-externals',
    setup(b) {
      b.onResolve({ filter: /.*/ }, (args) => {
        if (Object.hasOwn(map, args.path)) return { path: `./${map[args.path]}`, external: true };
        if (args.path.startsWith('node:')) return { path: args.path, external: true };
        return undefined;
      });
    },
  };
}

/** Does EXAMPLES_REQUIRE name this key (the run.sh contract: a missing piece it names fails instead of being skipped)? @param {string} key */
const required = (key) => `,${process.env.EXAMPLES_REQUIRE ?? ''},`.includes(`,${key},`);

/**
 * The database download (NOTES D58): the load plan and the WASM store's digest from harness/store.mjs, the same plan
 * run natively by harness/store.py, which writes companies.rl only once its content digest is the WASM store's; then
 * the file (mode 644, so Pages can publish it), SOURCE.md and the manifest into `out`. Without uv or the binding it
 * returns why, unless EXAMPLES_REQUIRE names `native` (then it throws); a binding of another version always throws.
 * @param {string} out @param {(s: string) => void} log
 * @returns {{manifest: ReturnType<typeof manifestOf> | null, reason: string | null}}
 */
export function buildDatabase(out, log = (s) => process.stderr.write(`build.mjs: ${s}\n`)) {
  const env = { ...process.env, RELATE_TELEMETRY: process.env.RELATE_TELEMETRY ?? 'off' };
  /** @param {string} reason @param {string} fix */
  const absent = (reason, fix) => {
    if (required('native')) throw new BuildError(`the database download: ${reason} (EXAMPLES_REQUIRE=native)\n  fix: ${fix}`);
    log(`SKIP the database download: ${reason} (fix: ${fix}); the page will offer none`);
    return { manifest: null, reason };
  };
  const uv = (/** @type {string[]} */ a) => spawnSync('uv', ['run', '--project', ROOT, '--quiet', 'python', '-I', ...a], { cwd: EX, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const tail = (/** @type {string} */ t) => t.trim().split('\n').slice(-12).join('\n  ');
  const v = uv(['-c', 'import relate; print(relate.__version__)']);
  if (/** @type {any} */ (v.error)?.code === 'ENOENT') return absent('uv is not on PATH, so there is no relate-db binding', 'install uv, then run uv sync at the repository root');
  if (v.status !== 0) return absent(`the project env cannot import the relate-db binding: ${tail(v.stderr).split('\n').pop()}`, 'uv sync at the repository root');
  if (v.stdout.trim() !== RELATE) throw new BuildError(`the database download: the relate-db binding is ${v.stdout.trim()}, the page is built for Relate ${RELATE} (fix: uv sync at the repository root)`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ex02-database-'));
  try {
    log('the database download: the load plan and the WASM store (harness/store.mjs), then native Relate (harness/store.py)');
    const wasm = spawnSync(process.execPath, [path.join(EX, 'harness/store.mjs'), '--out', tmp], { cwd: EX, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (wasm.status !== 0) throw new BuildError(`the database download: harness/store.mjs exited ${wasm.status ?? wasm.signal}:\n  ${tail(wasm.stderr)}`);
    const native = uv([path.join(EX, 'harness/store.py'), '--plan', path.join(tmp, 'store-plan.json'), '--wasm', path.join(tmp, 'store-wasm.json'), '--work', tmp, '--out', tmp]);
    if (native.status !== 0) throw new BuildError(`the database download: harness/store.py exited ${native.status ?? native.signal}:\n  ${tail(native.stderr)}`);
    // store.py exits 0 only when the file, reopened read-only, has the WASM store's digest; read both and say so
    const digest = JSON.parse(fs.readFileSync(path.join(tmp, 'store-wasm.json'), 'utf8')).digest.sha256;
    const report = fs.readFileSync(path.join(tmp, 'native.txt'), 'utf8');
    if (!report.includes(`\nsha256 ${digest}\n`) || !report.includes('reopened read-only: the same digest: yes')) {
      throw new BuildError('the database download: harness/store.py\'s report does not show the WASM store\'s digest on the reopened file');
    }
    const from = path.join(tmp, DATABASE_FILE);
    const bytes = fs.readFileSync(from);
    const dir = databaseDir(digest);
    const to = path.join(out, dir, DATABASE_FILE);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, bytes, { mode: 0o644 });
    fs.chmodSync(to, 0o644); // the engine writes its files 0600 (NOTES P42); Pages publishes what everyone may read
    if (sha256(fs.readFileSync(to)) !== sha256(bytes)) throw new BuildError(`the database download: ${dir}${DATABASE_FILE} is not the file store.py wrote`);
    fs.copyFileSync(path.join(EX, 'data/SOURCE.md'), path.join(out, dir, 'SOURCE.md'));
    const tables = JSON.parse(fs.readFileSync(path.join(EX, 'data/tables/manifest.json'), 'utf8'));
    const manifest = manifestOf({
      bytes: bytes.length, contentDigest: digest, relate: RELATE, snapshot: String(tables.source.fetchedAt).slice(0, 10),
      nodes: tables.totals.nodeCount, relationships: tables.totals.relationshipCount,
      source: { name: tables.source.name, description: tables.source.description },
    });
    fs.writeFileSync(path.join(out, DATABASE_MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    log(`the database download: ${dir}${DATABASE_FILE}, ${(bytes.length / 1e6).toFixed(1)} MB, content digest ${digest.slice(0, 16)}…, equal to the WASM store's`);
    return { manifest, reason: null };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** @param {string} out @param {{database?: boolean}} [opts]  database: false leaves the database download out */
export async function build(out = path.join(EX, 'dist'), { database = true } = {}) {
  const problems = await verifyInputs();
  if (problems.length) throw new BuildError(`the page's inputs are not ready:\n  ${problems.join('\n  ')}`);
  const web = path.join(EX, 'web');
  const known = new Set([...ENTRIES, ...MODULES_IN, ...STATIC, ...INPUTS]);
  const extra = fs.readdirSync(web).filter((f) => !known.has(f));
  if (extra.length) throw new BuildError(`web/${extra[0]} is not listed in build.mjs: add it, or keep it out of web/`);
  const dirs = assetDirs();
  const data = dataFiles();
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  /** @param {string} to @param {string|Buffer} data */
  const write = (to, data) => {
    const p = path.join(out, to);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, data);
  };
  /** @param {string} to @param {string} from */
  const copy = (to, from) => write(to, fs.readFileSync(from));
  const common = /** @type {const} */ ({ bundle: true, format: 'esm', platform: 'browser', target: 'es2022', logLevel: 'silent', charset: 'utf8' });

  // Relate
  const r = relateFiles();
  for (const f of r.files) copy(`${dirs.relate}/${f}`, path.join(r.dir, f));
  copy(`${dirs.relate}/LICENSE.txt`, path.join(EX, 'data/LICENSE-relate.txt'));
  // WebLLM: one minified module (its own WASM runtimes are inlined in it)
  await esbuild.build({ ...common, entryPoints: [path.join(MODULES, '@mlc-ai/web-llm/lib/index.js')], minify: true, legalComments: 'none',
    outfile: path.join(out, dirs.webllm, 'web-llm.js') });
  copy(`${dirs.webllm}/LICENSE.txt`, path.join(MODULES, '@mlc-ai/web-llm/LICENSE'));
  // the Ontology Graph Spec SDK: one minified module
  await esbuild.build({ ...common, entryPoints: [path.join(MODULES, '@neo4j/ontology-graph-spec/ontology-graph-spec.mjs')], minify: true, legalComments: 'none',
    outfile: path.join(out, dirs.ogs, 'ontology-graph-spec.js') });
  copy(`${dirs.ogs}/LICENSE.txt`, path.join(EX, 'data/LICENSE-ontology-graph-spec.txt'));
  write(`${dirs.ogs}/THIRD_PARTY.txt`, [
    `npm @neo4j/ontology-graph-spec ${version('@neo4j/ontology-graph-spec')} (neo4j/ontology-graph-spec, Apache-2.0: LICENSE.txt), bundled by build.mjs.`,
    'Its modules are Kotlin/JS output, with these Kotlin libraries compiled in:',
    ...OGS_SDK_RUNTIME.map((x) => `  ${x}`),
    'The Apache License 2.0 text is LICENSE.txt.',
    '',
  ].join('\n'));
  // NVL, as example 01 bundles it, with the notices its bundles need
  const metas = [];
  for (const [entry, name] of [[path.join(web, 'vendor-entry.mjs'), 'nvl.js'],
    [path.join(MODULES, '@neo4j-nvl/layout-workers/lib/hierarchical-layout/HierarchicalLayout.worker.js'), 'HierarchicalLayout.worker.js']]) {
    const res = await esbuild.build({ ...common, absWorkingDir: EX, entryPoints: [entry], minify: true, legalComments: 'external', metafile: true,
      outfile: path.join(out, dirs.nvl, name) });
    metas.push(res.metafile);
  }
  copy(`${dirs.nvl}/NVL-LICENSE.txt`, path.join(MODULES, '@neo4j-nvl/base/LICENSE.txt'));
  // The files the .LEGAL.txt notices refer to ("For license information please see X", next to the module
  // that says it), shipped beside them, following a chain of references (as example 01's build does).
  const REFERENCE = /For license information please see (\S+?)(?:\s*\*\/|$)/gm;
  const inputs = new Set(metas.flatMap((m) => Object.keys(m.inputs)).map((k) => k.split(path.sep).join('/')));
  /** @type {Set<string>} */ const shipped = new Set();
  for (const name of ['nvl.js', 'HierarchicalLayout.worker.js']) {
    const legal = fs.readFileSync(path.join(out, dirs.nvl, `${name}.LEGAL.txt`), 'utf8');
    /** @type {Array<[string, string]>} */ const sections = [];
    for (const line of legal.split('\n')) {
      const m = /^(\S.*):$/.exec(line);
      if (m && line !== 'Bundled license information:') sections.push([m[1], '']);
      else if (sections.length) sections[sections.length - 1][1] += `${line}\n`;
    }
    for (const [mod, body] of sections) {
      const input = [...inputs].find((k) => k === mod || k.endsWith(`/${mod}`));
      for (const ref of body.matchAll(REFERENCE)) {
        if (!input) throw new BuildError(`${name}.LEGAL.txt: ${mod} refers to ${ref[1]}, but the metafile lists no such module`);
        let from = path.join(EX, path.dirname(input), ref[1]);
        for (const seen = new Set(); !seen.has(from); ) {
          if (!fs.existsSync(from)) throw new BuildError(`${name}.LEGAL.txt: ${mod} refers to ${rel(from)}, which does not exist`);
          seen.add(from);
          if (!shipped.has(path.basename(from))) { copy(`${dirs.nvl}/${path.basename(from)}`, from); shipped.add(path.basename(from)); }
          const next = [...fs.readFileSync(from, 'utf8').matchAll(REFERENCE)][0]?.[1];
          if (!next) break;
          from = path.join(path.dirname(from), next);
        }
      }
    }
  }
  const pkgs = new Map();
  for (const m of metas) for (const p of bundledPackages(m)) pkgs.set(`${p.name}@${p.version}`, p);
  const lines = [`npm packages bundled into nvl.js and HierarchicalLayout.worker.js (NVL ${version('@neo4j-nvl/base')}), with their licences:`];
  for (const p of [...pkgs.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const file = p.licence ? `LICENSE-${p.name.replace(/^@/, '').replace(/\//g, '-')}-${p.version}.txt` : null;
    if (file && p.licence) copy(`${dirs.nvl}/${file}`, p.licence);
    lines.push(`  ${p.name} ${p.version} (${p.licenceName ?? 'see its licence file'})${file ? `: ${file}` : ''}`);
  }
  write(`${dirs.nvl}/THIRD_PARTY-npm.txt`, `${lines.join('\n')}\n`);
  // Transformers.js: one minified module, as example 03 ships it. It imports onnxruntime-web's WebGPU entry
  // point; the page embeds on WebAssembly only, so the `wasm` entry point stands in for it and the smaller
  // .wasm ships (03's T2)
  const tf = await esbuild.build({ ...common, absWorkingDir: EX, entryPoints: [path.join(MODULES, '@huggingface/transformers/dist/transformers.web.js')],
    minify: true, legalComments: 'none', metafile: true, alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/wasm' },
    outfile: path.join(out, dirs.transformers, 'transformers.js') });
  for (const f of ORT_FILES) copy(`${dirs.transformers}/${f}`, path.join(MODULES, 'onnxruntime-web/dist', f));
  copy(`${dirs.transformers}/LICENSE.txt`, path.join(MODULES, '@huggingface/transformers/LICENSE'));
  copy(`${dirs.transformers}/LICENSE-onnxruntime.txt`, path.join(EX, 'data/LICENSE-onnxruntime.txt'));
  const tfLines = [`npm packages bundled into transformers.js (Transformers.js ${version('@huggingface/transformers')}), with their licences:`];
  for (const pkg of bundledPackages(tf.metafile)) {
    const own = pkg.name === '@huggingface/transformers';
    const file = own ? 'LICENSE.txt' : pkg.name.startsWith('onnxruntime-') ? 'LICENSE-onnxruntime.txt'
      : pkg.licence ? `LICENSE-${pkg.name.replace(/^@/, '').replace(/\//g, '-')}-${pkg.version}.txt` : null;
    if (file && pkg.licence && !own && !pkg.name.startsWith('onnxruntime-')) copy(`${dirs.transformers}/${file}`, pkg.licence);
    tfLines.push(`  ${pkg.name} ${pkg.version} (${pkg.licenceName ?? 'see its licence file'})${file ? `: ${file}` : ''}`);
  }
  // the package's own build has its tokenizer and template libraries inlined: their notices ship too
  for (const dep of ['@huggingface/tokenizers', '@huggingface/jinja']) {
    const file = `LICENSE-${dep.replace(/^@/, '').replace(/\//g, '-')}-${version(dep)}.txt`;
    copy(`${dirs.transformers}/${file}`, path.join(MODULES, dep, 'LICENSE'));
    tfLines.push(`  ${dep} ${version(dep)} (${JSON.parse(fs.readFileSync(path.join(MODULES, dep, 'package.json'), 'utf8')).license}), inlined by the package's build: ${file}`);
  }
  tfLines.push(`${ORT_FILES.join(' and ')}: onnxruntime-web ${version('onnxruntime-web')} (MIT): LICENSE-onnxruntime.txt`);
  write(`${dirs.transformers}/THIRD_PARTY-npm.txt`, `${tfLines.join('\n')}\n`);
  // js-yaml
  copy(`${dirs.yaml}/js-yaml.js`, path.join(MODULES, 'js-yaml/dist/js-yaml.mjs'));
  copy(`${dirs.yaml}/LICENSE.txt`, path.join(MODULES, 'js-yaml/LICENSE'));

  // the brand's typefaces, each with its licence (SIL Open Font License 1.1)
  for (const [pkg, f] of Object.entries(FONTS)) {
    const to = `assets/${f.dir}-${version(pkg)}`;
    for (const file of f.files) copy(`${to}/${file}`, path.join(MODULES, pkg, 'files', file));
    copy(`${to}/LICENSE.txt`, path.join(MODULES, pkg, 'LICENSE'));
  }
  // the brand kit's files
  for (const f of BRAND_FILES) copy(`${dirs.brand}/${f}`, path.join(EX, 'data/brand', f));

  // the page's modules
  await esbuild.build({
    ...common,
    absWorkingDir: EX,
    entryPoints: ENTRIES.map((f) => path.join(web, f)),
    outdir: out,
    legalComments: 'none',
    define: { __EX02_DATA__: JSON.stringify(`./assets/${data.name}/`), __EX02_BRAND__: JSON.stringify(`./${dirs.brand}/`), __EX02_TRANSFORMERS_DIR__: JSON.stringify(`./${dirs.transformers}/`) },
    plugins: [externals({
      'js-yaml': `${dirs.yaml}/js-yaml.js`,
      '@neo4j/ontology-graph-spec': `${dirs.ogs}/ontology-graph-spec.js`,
      '@mlc-ai/web-llm': `${dirs.webllm}/web-llm.js`,
      'vendor:nvl': `${dirs.nvl}/nvl.js`,
      'vendor:transformers': `${dirs.transformers}/transformers.js`,
    })],
  });
  for (const f of STATIC) copy(f, path.join(web, f));
  // every assets/ path the page and its stylesheet name must be a file this build wrote
  for (const f of STATIC) {
    for (const m of fs.readFileSync(path.join(web, f), 'utf8').matchAll(/assets\/[A-Za-z0-9._/@-]+\.[a-z0-9]+/g)) {
      if (!fs.existsSync(path.join(out, m[0]))) throw new BuildError(`web/${f} names ${m[0]}, which the build does not write (a version moved?)`);
    }
  }
  // the companies data, byte for byte, under its content-named directory
  for (const [to, from] of data.files) copy(`assets/${data.name}/${to}`, from);
  // the data as a native Relate database, made here (NOTES D58)
  if (database) buildDatabase(out);
  else process.stderr.write('build.mjs: --no-database: the page will offer no database file\n');
  copy('THIRD_PARTY.md', path.join(EX, 'THIRD_PARTY.md'));
  fs.writeFileSync(path.join(out, '.nojekyll'), '');

  let files = 0;
  let bytes = 0;
  const walk = (/** @type {string} */ d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else { files++; bytes += fs.statSync(p).size; }
    }
  };
  walk(out);
  return { files, bytes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--out');
  const out = i >= 0 ? path.resolve(args[i + 1]) : path.join(EX, 'dist');
  try {
    const { files, bytes } = await build(out, { database: !args.includes('--no-database') });
    console.log(`build.mjs: wrote ${rel(out)}/: ${files} files, ${(bytes / 1e6).toFixed(1)} MB`);
  } catch (e) {
    console.error(`build.mjs: ${e instanceof Error ? e.message : e}`);
    process.exitCode = 1;
  }
}
