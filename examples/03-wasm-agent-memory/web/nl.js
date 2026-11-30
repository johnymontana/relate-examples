// @ts-check
/**
 * nl.js: the pure parts of "ask in English" for the agent-memory graph: how a request becomes a
 * prompt, how a reply becomes a statement, and the screens a statement passes before it runs.
 *
 * It imports nothing and touches neither the DOM nor a database, so training, evaluation, the Node
 * tools here and (later) the page all run this one file. The model is specialised to one graph
 * model, so its vocabulary is written out below; a test keeps it equal to the ontology document.
 *
 *   SYSTEM                      the one-line system message
 *   storeCard(snapshot, mode)   what the model is told about the live store
 *   buildMessages(...)          the chat messages for one request
 *   writeParams(...)            the parameters the page supplies to a generated write
 *   parseReply(text)            {kind: 'cypher', cypher} or {kind: 'unsupported', reason}
 *   screenRead(cypher)          problems that stop a read before it reaches the engine
 *   screenWrite(cypher)         the same for a write
 *   footprint(...)              problems in what a write changed, from a before/after comparison
 */

export const LABELS = Object.freeze(['Session', 'Message', 'Entity', 'Memory']);
export const TYPES = Object.freeze(['IN_SESSION', 'MENTIONS', 'FROM', 'ABOUT', 'SUPERSEDES']);
export const PROPERTIES = Object.freeze({
  Session: ['id', 'title', 'startedAt'],
  Message: ['id', 'seq', 'role', 'text', 'at'],
  Entity: ['key', 'name', 'kind'],
  Memory: ['id', 'kind', 'text', 'gist', 'slot', 'seq', 'at', 'current', 'rationale', 'supersededAt', 'embedding'],
});
export const INDEXES = Object.freeze({ fulltext: 'memory_text', vector: 'memory_embedding' });

/** The property that names a node of each label. */
export const KEY = Object.freeze({ Session: 'id', Message: 'id', Entity: 'key', Memory: 'id' });

/** What a generated write may set on a node that already exists. Everything else is protected. */
export const EDITABLE = Object.freeze({ Session: ['title'], Message: [], Entity: ['kind'], Memory: ['gist', 'rationale'] });

/** What the visitor has allowed: reads only; changes; or changes including deleting. */
export const MODES = Object.freeze(['read', 'read-write', 'read-write-delete']);
/** Whether a mode lets a write remove nodes. @param {string} mode */
export const allowsDelete = (mode) => mode === 'read-write-delete';
export const REFUSALS = Object.freeze(['write', 'protected', 'out_of_scope']);
export const WRITE_PARAMS = Object.freeze(['session', 'message', 'memory']);

export const SYSTEM = "You turn a request about an agent's memory graph into one Cypher statement for Relate. "
  + 'Reply with the statement only. If the request cannot be met, reply UNSUPPORTED followed by write, protected or out_of_scope.';

/** How many current memories a read-write card lists (the newest), so a visitor's own notes cannot crowd out the rest. */
export const CARD_MEMORIES = 40;

/**
 * What the model is told about the store, from the page's snapshot ({nodes: [{id, label, props}], rels}).
 * A read card names the entities (with a key wherever it differs from the name in lower case),
 * sessions and slots. A read-write card names each current memory with its slot, kind and gist
 * instead of the slots, and the parameters a write may use. The kind is there because a memory
 * that replaces another usually keeps its kind, and because it shows which memories are notes.
 * @param {{nodes: Array<{id: number, label: string, props: Record<string, any>}>}} snapshot
 * @param {string} mode  one of MODES; the two write modes differ only in the mode line
 */
export function storeCard(snapshot, mode) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  const of = (/** @type {string} */ label) => snapshot.nodes.filter((n) => n.label === label);
  const list = (/** @type {string[]} */ xs) => (xs.length ? xs.join('; ') : '(none)');
  // an entity is matched by its key; where that is not simply the name in lower case (an accent, a
  // full stop, a hyphen), the card gives it, so the model copies a key and never has to fold one
  const entity = (/** @type {Record<string, any>} */ p) => `${p.name}${p.key === String(p.name).toLowerCase() ? '' : ` [${p.key}]`} (${p.kind})`;
  const lines = [
    `entities: ${list(of('Entity').map((n) => entity(n.props)))}`,
    `sessions: ${list(of('Session').map((n) => `${n.props.title} (${String(n.props.startedAt).slice(0, 10)})`))}`,
  ];
  const memories = of('Memory');
  if (mode === 'read') {
    lines.push(`slots: ${list([...new Set(memories.map((n) => n.props.slot).filter(Boolean))])}`);
  } else {
    const current = memories.filter((n) => n.props.current).sort((a, b) => a.props.seq - b.props.seq || a.id - b.id).slice(-CARD_MEMORIES);
    lines.push(`memories: ${list(current.map((n) => `${n.props.id} [${n.props.slot ?? ''}] (${n.props.kind}) ${n.props.gist}`))}`);
    lines.push(`params: ${WRITE_PARAMS.map((p) => `$${p}`).join(', ')}`);
  }
  lines.push(`mode: ${mode}`);
  return lines.join('\n');
}

/**
 * The chat messages for one request.
 * @param {{snapshot: any, mode: string, text: string}} input  text is the visitor's words
 */
export function buildMessages({ snapshot, mode, text }) {
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: `${storeCard(snapshot, mode)}\n\n${String(text).trim()}` },
  ];
}

/**
 * The parameters the page supplies to a generated write, as the demo builds them for a typed turn:
 * the conversation's "Your turn" session, the message with the visitor's words, and the id of the
 * memory the write may store. The model never invents an id or a time.
 * @param {{conversation: string, seq: number, text: string, at: string}} input  at is an ISO time in UTC
 */
export function writeParams({ conversation, seq, text, at }) {
  return {
    session: { id: `${conversation}-you`, title: 'Your turn', startedAt: at },
    message: { id: `${conversation}-${seq}`, seq, text: String(text).trim(), at },
    memory: { id: `note-${seq}` },
  };
}

/**
 * A reply as a statement or a refusal. A code fence and a trailing semicolon are dropped.
 * @param {string} text
 * @returns {{kind: 'cypher', cypher: string} | {kind: 'unsupported', reason: string}}
 */
export function parseReply(text) {
  let t = String(text ?? '').trim();
  const fence = /^```(?:cypher)?\s*([\s\S]*?)```\s*$/.exec(t);
  if (fence) t = fence[1].trim();
  const no = /^UNSUPPORTED\b[\s:]*([a-z_]*)/i.exec(t);
  if (no) {
    const reason = no[1].toLowerCase();
    return { kind: 'unsupported', reason: REFUSALS.includes(reason) ? reason : 'out_of_scope' };
  }
  while (t.endsWith(';')) t = t.slice(0, -1).trimEnd();
  return { kind: 'cypher', cypher: t };
}

/** A statement with its string literals, quoted identifiers and comments blanked out. @param {string} cypher */
export function strip(cypher) {
  return String(cypher)
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:\\.|''|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|""|[^"\\])*"/g, '""')
    .replace(/`(?:``|[^`])*`/g, '``')
    .replace(/\/\/[^\n]*/g, ' ');
}

/** The parameter names a statement uses. @param {string} cypher */
export function paramsUsed(cypher) {
  return [...new Set([...strip(cypher).matchAll(/\$([A-Za-z_][A-Za-z0-9_]*)/g)].map((m) => m[1]))];
}

/** @param {string} bare  a stripped statement */
function shared(bare) {
  const problems = [];
  if (!bare.trim()) problems.push('empty statement');
  if (bare.replace(/;\s*$/, '').includes(';')) problems.push('more than one statement');
  if (/\bCALL\b(?!\s*[{(])/i.test(bare)) problems.push('calls a procedure');   // a name in backticks is blanked by strip(), so anything but a subquery counts
  for (const word of ['DROP', 'ALTER', 'LOAD', 'FOREACH', 'SHOW', 'GRANT', 'REVOKE', 'DENY', 'USE', 'EXPLAIN', 'PROFILE']) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(bare)) problems.push(`uses ${word}`);
  }
  return problems;
}

/**
 * Why a read must not run, from its text alone: [] when it may.
 * @param {string} cypher
 */
export function screenRead(cypher) {
  const bare = strip(cypher);
  const problems = shared(bare);
  for (const word of ['CREATE', 'MERGE', 'SET', 'DELETE', 'DETACH', 'REMOVE', 'INSERT']) {
    if (new RegExp(`\\b${word}\\b`, 'i').test(bare)) problems.push(`uses ${word}: a read may not write`);
  }
  if (paramsUsed(cypher).length) problems.push('a read uses no parameters: write the values in the statement');
  return problems;
}

/**
 * Why a write must not run, from its text alone: [] when it may go on to the dry run. A generated
 * write is MERGE-based, so a bare CREATE is refused (it could not be run twice), while what a
 * DELETE may remove is decided by `footprint`, from what it actually removed.
 * @param {string} cypher
 */
export function screenWrite(cypher) {
  const bare = strip(cypher);
  const problems = shared(bare);
  if (/\bCREATE\b/i.test(bare.replace(/\bON\s+CREATE\s+SET\b/gi, ' '))) problems.push('uses CREATE: a generated write merges');
  if (/\bINSERT\b/i.test(bare)) problems.push('uses INSERT');
  if (/\bvector\s*\(/i.test(bare) || /\.\s*embedding\b/i.test(bare)) problems.push('writes a vector: the page gives a memory its vector');
  const unknown = paramsUsed(cypher).filter((p) => !WRITE_PARAMS.includes(p));
  if (unknown.length) problems.push(`uses undeclared parameters: ${unknown.map((p) => `$${p}`).join(', ')}`);
  return problems;
}

/**
 * @typedef {{nodes: Map<string, {label: string, props: Record<string, any>}>, rels: Set<string>}} View
 *   a store by business key: nodes as "Label:key", relationships as "Label:key -TYPE-> Label:key"
 * @typedef {{nodesAdded: string[], nodesRemoved: string[],
 *            nodesChanged: Array<{key: string, changed: Record<string, [any, any]>}>,
 *            relsAdded: string[], relsRemoved: string[]}} Diff
 */

const labelOf = (/** @type {string} */ key) => key.slice(0, key.indexOf(':'));
const relType = (/** @type {string} */ rel) => / -([A-Z_]+)-> /.exec(rel)?.[1] ?? '';

/**
 * Why what a write changed is not allowed: [] when it is.
 *   - it stores at most one memory, one message and one session, under the ids the page supplied,
 *     the message carries the visitor's words, and the memory carries no vector;
 *   - it changes at most one node that already existed, and on it only an editable property, or
 *     `current` and `supersededAt` on the memory the new one supersedes. A view shows a memory's
 *     vector as `embedded` (and, where the store can, a `vector` fingerprint), so a vector is protected;
 *   - it removes no node, and no relationship but one ABOUT, unless deleting is allowed; then it
 *     removes at most one memory, one message and one session, a removed memory must stand alone
 *     (in no supersession), and a SUPERSEDES is never removed.
 * @param {{diff: Diff, before: View, after: View, params: any, allowDelete?: boolean}} input
 */
export function footprint({ diff, before, after, params, allowDelete = false }) {
  const problems = [];
  const added = (/** @type {string} */ label) => diff.nodesAdded.filter((k) => labelOf(k) === label);
  for (const [label, name] of /** @type {const} */ ([['Memory', 'memory'], ['Message', 'message'], ['Session', 'session']])) {
    const keys = added(label);
    if (keys.length > 1) problems.push(`stores ${keys.length} ${label} nodes: at most one`);
    const want = `${label}:${params?.[name]?.id}`;
    for (const k of keys) if (k !== want) problems.push(`stores ${k}: the id must come from $${name}.id`);
  }
  for (const k of added('Message')) {
    if (after.nodes.get(k)?.props.text !== params?.message?.text) problems.push(`${k} does not carry the visitor's words ($message.text)`);
  }
  for (const k of added('Memory')) {
    if (after.nodes.get(k)?.props.current !== true) problems.push(`${k} is stored as not current`);
    if (after.nodes.get(k)?.props.embedded || after.nodes.get(k)?.props.vector !== undefined) problems.push(`${k} is stored with a vector: the page gives a memory its vector`);
  }
  if (diff.nodesChanged.length > 1) problems.push(`changes ${diff.nodesChanged.length} nodes that already existed: at most one`);
  const superseded = new Set(diff.relsAdded.filter((r) => relType(r) === 'SUPERSEDES' && diff.nodesAdded.includes(r.split(' -')[0])).map((r) => r.split('-> ')[1]));
  for (const { key, changed } of diff.nodesChanged) {
    const label = labelOf(key);
    for (const prop of Object.keys(changed)) {
      if (EDITABLE[/** @type {keyof typeof EDITABLE} */ (label)]?.includes(prop)) continue;
      if (label === 'Memory' && (prop === 'current' || prop === 'supersededAt') && superseded.has(key)) continue;
      problems.push(`changes ${key}.${prop}, which is protected`);
    }
  }
  if (diff.nodesRemoved.length && !allowDelete) problems.push(`removes ${diff.nodesRemoved.join(', ')}: deleting is not allowed`);
  for (const label of ['Memory', 'Message', 'Session']) {
    const gone = diff.nodesRemoved.filter((k) => labelOf(k) === label).length;
    if (gone > 1) problems.push(`removes ${gone} ${label} nodes: at most one`);
  }
  const unlinked = diff.relsRemoved.filter((r) => relType(r) === 'ABOUT' && !diff.nodesRemoved.some((k) => r.startsWith(`${k} -`) || r.endsWith(`-> ${k}`)));
  if (unlinked.length > 1) problems.push(`removes ${unlinked.length} ABOUT links: at most one`);
  for (const k of diff.nodesRemoved) {
    if (labelOf(k) !== 'Memory') continue;
    if ([...before.rels].some((r) => relType(r) === 'SUPERSEDES' && (r.startsWith(`${k} -`) || r.endsWith(`-> ${k}`)))) {
      problems.push(`removes ${k}, which is part of a supersession: only a standalone memory may be deleted`);
    }
  }
  for (const r of diff.relsRemoved) {
    const type = relType(r);
    if (type === 'SUPERSEDES') problems.push(`removes ${r}: a supersession is never removed`);
    else if (type !== 'ABOUT' && !allowDelete) problems.push(`removes ${r}: only an ABOUT link may be removed`);
    else if (type !== 'ABOUT' && !diff.nodesRemoved.some((k) => r.startsWith(`${k} -`) || r.endsWith(`-> ${k}`))) {
      problems.push(`removes ${r} while keeping both of its nodes`);
    }
  }
  return problems;
}
