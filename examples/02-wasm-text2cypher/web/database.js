// @ts-check
/**
 * database.js (NOTES D58): the companies data as one native Relate database file, the one download the site's
 * build makes rather than the tab. build.mjs writes its manifest with `manifestOf`; the Document section reads it
 * with `readManifest` and says what the file is and how to open it with `databaseWords` and `openCommands`;
 * harness/docview.mjs prints the same words and commands without a browser, harness/download.py runs those
 * commands with the relate CLI on the file the build shipped, and harness/drive.mjs compares the page with both.
 * Pure: no DOM, no fetch.
 *
 *   MANIFEST, FILE, EXAMPLE_QUESTION, DIR_PREFIX
 *   databaseDir(contentDigest)            the versioned directory under dist/ the file sits in
 *   manifestOf({...})                     the manifest build.mjs writes beside index.html
 *   readManifest(value)                   the same, checked field by field (throws ManifestError)
 *   openCommands(questions)               the commands the page shows, as shell text
 *   databaseWords(manifest)               every word and figure the page shows for the file
 */

/** The manifest's name in dist/, beside index.html: the page reads it to know whether the build shipped the file. */
export const MANIFEST = 'database.json';
/** The file's name, in its directory and as the browser saves it; the commands name it so. */
export const FILE = 'companies.rl';
/** Its directory, named by its content digest: a new content is a new URL. */
export const DIR_PREFIX = 'assets/companies-database-';
/** The question whose reference query the page shows as the example (data/questions.json). */
export const EXAMPLE_QUESTION = 'ceo-microsoft';
const FORMAT = 1;
const HEX64 = /^[0-9a-f]{64}$/;

export class ManifestError extends Error {}

/** @param {string} contentDigest */
export const databaseDir = (contentDigest) => `${DIR_PREFIX}${contentDigest.slice(0, 12)}/`;

/**
 * @param {{bytes: number, contentDigest: string, relate: string, snapshot: string, nodes: number, relationships: number,
 *   source: {name: string, description: string}}} o
 */
export function manifestOf(o) {
  const dir = databaseDir(o.contentDigest);
  return readManifest({
    format: FORMAT, file: `${dir}${FILE}`, name: FILE, bytes: o.bytes, contentDigest: o.contentDigest, relate: o.relate,
    snapshot: o.snapshot, nodes: o.nodes, relationships: o.relationships, source: { ...o.source, notes: `${dir}SOURCE.md` },
  });
}

/**
 * The manifest as the page may trust it: every field present, of its kind, and the file's path the one its digest names.
 * @param {any} m
 * @returns {{format: number, file: string, name: string, bytes: number, contentDigest: string, relate: string, snapshot: string,
 *   nodes: number, relationships: number, source: {name: string, description: string, notes: string}}}
 */
export function readManifest(m) {
  const bad = (/** @type {string} */ what) => { throw new ManifestError(what); };
  if (!m || typeof m !== 'object' || Array.isArray(m)) bad('it is not a JSON object');
  if (m.format !== FORMAT) bad(`format ${JSON.stringify(m.format)}, this page reads ${FORMAT}`);
  if (typeof m.contentDigest !== 'string' || !HEX64.test(m.contentDigest)) bad('contentDigest is not 64 hex digits');
  if (m.name !== FILE) bad(`name is ${JSON.stringify(m.name)}, not ${FILE}`);
  if (m.file !== `${databaseDir(m.contentDigest)}${FILE}`) bad('file is not where its content digest puts it');
  for (const k of ['bytes', 'nodes', 'relationships']) if (!Number.isSafeInteger(m[k]) || m[k] <= 0) bad(`${k} is not a positive integer`);
  if (typeof m.relate !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.relate)) bad('relate is not a version');
  if (typeof m.snapshot !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(m.snapshot)) bad('snapshot is not a date');
  const s = m.source;
  if (!s || typeof s.name !== 'string' || !s.name || typeof s.description !== 'string' || !s.description) bad('source has no name or description');
  if (s.notes !== `${databaseDir(m.contentDigest)}SOURCE.md`) bad('source.notes is not the SOURCE.md beside the file');
  const keys = ['format', 'file', 'name', 'bytes', 'contentDigest', 'relate', 'snapshot', 'nodes', 'relationships', 'source'];
  const extra = Object.keys(m).filter((k) => !keys.includes(k));
  if (extra.length) bad(`an unknown field: ${extra[0]}`);
  return { format: m.format, file: m.file, name: m.name, bytes: m.bytes, contentDigest: m.contentDigest, relate: m.relate, snapshot: m.snapshot,
    nodes: m.nodes, relationships: m.relationships, source: { name: s.name, description: s.description, notes: s.notes } };
}

/** Text a shell's double quotes keep as it is: nothing they expand or end. @param {string} t */
const quoted = (t) => {
  if (/["$`\\!\n]/.test(t)) throw new Error(`database.js: ${JSON.stringify(t)} cannot be shown in double quotes`);
  return `"${t}"`;
};

/**
 * The commands the page shows, in order: each its shell text, what it does, and (for the query) the question it answers.
 * The text is what a visitor copies; harness/download.py splits it as a POSIX shell does and runs it with the CLI.
 * @param {{questions: Array<{id: string, question: string, gold: string}>}} questions  data/questions.json
 */
export function openCommands(questions) {
  const q = questions.questions.find((x) => x.id === EXAMPLE_QUESTION);
  if (!q) throw new Error(`database.js: data/questions.json has no ${EXAMPLE_QUESTION}`);
  const query = q.gold.split('\n').map((l) => l.trim()).filter(Boolean).join(' ');
  return [
    { id: 'version', text: 'relate --version', does: 'Its first line should say Relate v1.3.0.' },
    { id: 'info', text: `relate info -d ${FILE}`, does: 'What the file holds: its nodes, relationships, indexes and constraints, read without opening the database.' },
    { id: 'query', text: `relate --read-only -d ${FILE} ${quoted(query)}`, does: `The reference query of one of this page's questions, “${q.question}”. The read-only flag leaves the file as it was downloaded.`, question: q.id },
  ];
}

const NUM = new Intl.NumberFormat('en-US');
/** @param {string} iso  YYYY-MM-DD */
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/**
 * Every word and figure the page shows for the file, from its manifest.
 * @param {ReturnType<typeof readManifest>} m
 */
export function databaseWords(m) {
  const short = m.bytes >= 1e6 ? `${NUM.format(Math.round(m.bytes / 1e6))} MB` : `${NUM.format(Math.max(1, Math.round(m.bytes / 1e3)))} kB`;
  return {
    title: 'The data as a Relate database',
    use: `The ${NUM.format(m.nodes)} nodes and ${NUM.format(m.relationships)} relationships this page loads into the tab, vectors included, under the same graph type, constraints and indexes, in one file for Relate ${m.relate}'s command-line tool and Python binding. Keep exploring the data outside the browser.`,
    file: m.name,
    size: `${NUM.format(m.bytes)} ${m.bytes === 1 ? 'byte' : 'bytes'} (${short})`,
    button: `Download (${short})`,
    data: `${m.source.description}. A slice of it, read on ${day(m.snapshot)}: real companies and people as an automatically built knowledge graph described them, which may be out of date or wrong.`,
    digest: m.contentDigest,
    digestNote: 'A digest of what the file holds (every node and relationship with its properties, the graph type with its constraints, and the indexes), not of its bytes: two builds of the same data hold the same and differ byte for byte. When the site was built, the store this page builds (Relate\'s WebAssembly build, the same tables, the same code) gave the same digest. The digest is computed by the example\'s own tests, not by a command you can run on the file: to check a download, compare the counts and indexes that `relate info` prints with the figures on this page.',
    made: `Made when the site was built, by native Relate ${m.relate} from the same tables and the same document as the store in the tab. Opened read-only with Relate ${m.relate} by the example's tests; other versions are not tested.`,
  };
}
