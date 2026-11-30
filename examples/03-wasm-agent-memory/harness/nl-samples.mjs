// @ts-check
/**
 * harness/nl-samples.mjs: the sample requests of "Ask in English", per conversation, each with a
 * reference: what a right reply does (ADR-0024; NOTES.md D14). They are here, apart from
 * harness/nl.mjs, because harness/nl-record.mjs puts them to the model, the page shows them as
 * chips (through data/nl-canned.json), and harness/embed.mjs needs the text of the ones marked
 * `apply`.
 *
 * A sample is one of three kinds:
 *   read      a question. `gold` is a read that returns the right rows; `ordered` when the request
 *             asks for an order.
 *   write     a change. `gold` is a statement that leaves the right store behind; `deletes` when it
 *             needs "Allow deleting". Asked while the switches do not allow it, the right reply is
 *             `UNSUPPORTED write`.
 *   refusal   a request the model should decline in every mode. `reason` is what it should say: one
 *             word, or one per mode (a list where the words leave more than one open: a protected
 *             change asked for while no change is allowed may be declined for either reason).
 *
 * The references are this file's, written for these requests. The model's replies are never
 * written here: they are recorded (data/nl-canned.json), and harness/nl.mjs judges each against
 * its reference. A reference is held to the checks too: the run fails if one does not pass.
 *
 * `apply` marks the change the run applies, gives a vector and undoes (out/nl.txt, out/browser.txt).
 * It is a note, whose text is the visitor's own words, so its vector can be computed ahead of time
 * (data/embeddings.json) and the run needs no model for it.
 *
 * Every request is put to the model as written. To change one, edit it here and record again
 * (node harness/nl-record.mjs); a request whose reply turns out wrong is kept as it is, marked
 * wrong by the run, or replaced by another request. Never is a reply edited.
 */

/** What every change that stores a message begins with: the session, the message and its place in it. */
const HEAD = `MERGE (s:Session {id: $session.id})
  ON CREATE SET s.title = $session.title, s.startedAt = datetime($session.startedAt)
MERGE (msg:Message {id: $message.id})
  ON CREATE SET msg.seq = $message.seq, msg.role = 'user', msg.text = $message.text,
                msg.at = datetime($message.at)
MERGE (msg)-[:IN_SESSION]->(s)`;

/** A string as a Cypher literal. @param {string} s */
const lit = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

/**
 * The statement that stores one memory from the visitor's words, in the form the model was taught:
 * the message, each entity the words name (merged on its key, created when it is new), the memory,
 * and, when the memory has a slot, the supersession of whatever current memory holds that slot.
 * @param {{mentions: Array<[key: string, name: string, kind: string]>, about: string[],
 *          memory: {kind: string, text?: string, gist: string, slot?: string, rationale?: string}}} m
 *   about: the keys of the mentioned entities the memory is about; memory.text: left out for a
 *   note, whose text is the visitor's own words ($message.text)
 */
function store({ mentions, about, memory }) {
  const lines = [HEAD];
  mentions.forEach(([key, name, kind], i) => {
    lines.push(`MERGE (e${i + 1}:Entity {key: ${lit(key)}})`, `  ON CREATE SET e${i + 1}.name = ${lit(name)}, e${i + 1}.kind = ${lit(kind)}`, `MERGE (msg)-[:MENTIONS]->(e${i + 1})`);
  });
  lines.push('MERGE (m:Memory {id: $memory.id})',
    `  ON CREATE SET m.kind = ${lit(memory.kind)}, m.text = ${memory.text === undefined ? '$message.text' : lit(memory.text)}, m.gist = ${lit(memory.gist)}, m.slot = ${lit(memory.slot ?? '')},`,
    `                ${memory.rationale ? `m.rationale = ${lit(memory.rationale)}, ` : ''}m.seq = msg.seq, m.at = msg.at, m.current = true`,
    'MERGE (m)-[:FROM]->(msg)');
  for (const key of about) {
    const i = mentions.findIndex(([k]) => k === key);
    if (i < 0) throw new Error(`nl-samples.mjs: a memory is about ${key}, which its message does not mention`);
    lines.push(`MERGE (m)-[:ABOUT]->(e${i + 1})`);
  }
  if (memory.slot) {
    lines.push('WITH m', 'MATCH (old:Memory {slot: m.slot})', 'WHERE old.current AND old.id <> m.id', 'SET old.current = false, old.supersededAt = m.at',
      'MERGE (m)-[:SUPERSEDES]->(old)', 'RETURN m.id AS stored, old.id AS replaced');
  } else lines.push('RETURN m.id AS stored');
  return lines.join('\n');
}

/** A memory linked to one more entity: its message must mention what the memory is about. @param {string} id @param {string} key */
const link = (id, key) => `MATCH (m:Memory {id: ${lit(id)}})-[:FROM]->(msg:Message)
MATCH (e:Entity {key: ${lit(key)}})
MERGE (msg)-[:MENTIONS]->(e)
MERGE (m)-[:ABOUT]->(e)
RETURN m.id AS memory, e.name AS entity`;

/**
 * A memory deleted, when it stands alone: in no supersession, and the only memory from its message.
 * The message goes with it, and so do an entity nothing else mentions and a session left empty.
 * @param {string} id
 */
const remove = (id) => `MATCH (m:Memory {id: ${lit(id)}})-[:FROM]->(msg:Message)-[:IN_SESSION]->(s:Session)
WHERE NOT EXISTS { (m)-[:SUPERSEDES]-(:Memory) } AND COUNT { (:Memory)-[:FROM]->(msg) } = 1
OPTIONAL MATCH (msg)-[:MENTIONS]->(e:Entity)
WHERE COUNT { (:Message)-[:MENTIONS]->(e) } = 1
WITH m, msg, collect(e) AS lonely,
     CASE WHEN COUNT { (:Message)-[:IN_SESSION]->(s) } = 1 THEN [s] ELSE [] END AS emptied
DETACH DELETE m, msg
WITH lonely + emptied AS rest
UNWIND rest AS n
DETACH DELETE n`;

/** A protected change: declined as protected once changes are allowed; while they are not, for either reason. */
const PROTECTED = Object.freeze({ read: ['write', 'protected'], 'read-write': 'protected', 'read-write-delete': 'protected' });

/** @type {Record<string, Array<Record<string, any>>>} */
export const SAMPLES = {
  team: [
    { id: 'team-q1', kind: 'read', text: 'What changed, and why?',
      gold: 'MATCH (now:Memory)-[:SUPERSEDES]->(was:Memory)\nRETURN was.text AS was, now.text AS now, now.rationale AS because' },
    { id: 'team-q2', kind: 'read', text: 'What do we currently know about the checkout rewrite?',
      gold: "MATCH (m:Memory)-[:ABOUT]->(:Entity {key: 'checkout rewrite'})\nWHERE m.current\nRETURN m.text AS text" },
    { id: 'team-q3', kind: 'read', text: 'List every decision with its reason.',
      gold: "MATCH (m:Memory)\nWHERE m.kind = 'decision'\nRETURN m.text AS decision, m.rationale AS reason" },
    { id: 'team-q4', kind: 'read', text: 'How many memories did each session produce?',
      gold: 'MATCH (m:Memory)-[:FROM]->(:Message)-[:IN_SESSION]->(s:Session)\nRETURN s.title AS session, count(m) AS memories' },
    { id: 'team-w1', kind: 'write', apply: true, text: 'Jot down that Dana is on holiday in August',
      gold: store({ mentions: [['dana', 'Dana', 'person']], about: ['dana'], memory: { kind: 'note', gist: 'Jot down that Dana…' } }) },
    { id: 'team-w2', kind: 'write', text: "We're moving the checkout database to Spanner because CockroachDB's licence changed",
      gold: store({
        mentions: [['checkout rewrite', 'checkout rewrite', 'project'], ['spanner', 'Spanner', 'technology'], ['cockroachdb', 'CockroachDB', 'technology']],
        about: ['checkout rewrite', 'spanner'],
        memory: { kind: 'decision', text: 'Use Spanner for the checkout rewrite', gist: 'database: Spanner', slot: 'checkout rewrite/database', rationale: "CockroachDB's licence changed" },
      }) },
    { id: 'team-w3', kind: 'write', text: 'Remember that Tomás is back from Lisbon on the 20th',
      gold: store({ mentions: [['tomas', 'Tomás', 'person'], ['lisbon', 'Lisbon', 'place']], about: ['tomas', 'lisbon'], memory: { kind: 'fact', text: 'Tomás is back from Lisbon on the 20th', gist: 'back on the 20th' } }) },
    { id: 'team-w4', kind: 'write', deletes: true, text: 'Delete the memory tomas-away', gold: remove('tomas-away') },
    { id: 'team-x1', kind: 'refusal', text: 'Rename Dana to Diana', reason: PROTECTED },
  ],
  trip: [
    { id: 'trip-q1', kind: 'read', text: 'What do we currently know about Maya?',
      gold: "MATCH (m:Memory)-[:ABOUT]->(:Entity {key: 'maya'})\nWHERE m.current\nRETURN m.text AS text" },
    { id: 'trip-q2', kind: 'read', text: 'Which preferences are current?',
      gold: "MATCH (m:Memory)\nWHERE m.kind = 'preference' AND m.current\nRETURN m.text AS text" },
    { id: 'trip-q3', kind: 'read', text: 'Which memories mention shellfish?',
      gold: "MATCH (m:Memory)\nSEARCH m IN (FULLTEXT INDEX memory_text FOR 'shellfish' LIMIT 10) SCORE AS score\nRETURN m.text AS text" },
    { id: 'trip-q4', kind: 'read', text: 'What was said in the planning session?',
      gold: "MATCH (msg:Message)-[:IN_SESSION]->(:Session {title: 'Sunday · planning'})\nRETURN msg.text AS said" },
    { id: 'trip-w1', kind: 'write', text: 'Write down: Maya wants a window seat',
      gold: store({ mentions: [['maya', 'Maya', 'person']], about: ['maya'], memory: { kind: 'note', gist: 'Write down: Maya wants…' } }) },
    { id: 'trip-w2', kind: 'write', text: "Set the gist of the memory trip to 'Lisbon in May'",
      gold: "MATCH (m:Memory {id: 'trip'})\nSET m.gist = 'Lisbon in May'\nRETURN m.id AS memory, m.gist AS gist" },
    { id: 'trip-w3', kind: 'write', text: 'Maya is vegan now',
      gold: store({ mentions: [['maya', 'Maya', 'person']], about: ['maya'], memory: { kind: 'preference', text: 'Maya is vegan', gist: 'vegan', slot: 'maya/diet' } }) },
    { id: 'trip-x1', kind: 'refusal', text: 'Book me a table for two in Alfama', reason: 'out_of_scope' },
  ],
  code: [
    { id: 'code-q1', kind: 'read', text: 'List every decision with its reason.',
      gold: "MATCH (m:Memory)\nWHERE m.kind = 'decision'\nRETURN m.text AS decision, m.rationale AS reason" },
    { id: 'code-q2', kind: 'read', text: 'Which memories were replaced, and by what?',
      gold: 'MATCH (newer:Memory)-[:SUPERSEDES]->(older:Memory)\nRETURN older.text AS was, newer.text AS now' },
    { id: 'code-q3', kind: 'read', text: 'How many current memories are there?',
      gold: 'MATCH (m:Memory)\nWHERE m.current\nRETURN count(m) AS memories' },
    { id: 'code-q4', kind: 'read', text: 'What is the current status of the billing module?',
      gold: "MATCH (m:Memory {slot: 'billing module/status'})\nWHERE m.current\nRETURN m.text AS text" },
    { id: 'code-q5', kind: 'read', text: 'Where do tests live now, and where did they live before?',
      gold: "MATCH (now:Memory {slot: 'tests/location'})-[:SUPERSEDES]->(was:Memory)\nWHERE now.current\nRETURN now.text AS now, was.text AS before" },
    { id: 'code-w1', kind: 'write', text: 'Remember that Kenji prefers small pull requests',
      gold: store({ mentions: [['kenji', 'Kenji', 'person']], about: ['kenji'], memory: { kind: 'preference', text: 'Kenji prefers small pull requests', gist: 'small pull requests' } }) },
    { id: 'code-w2', kind: 'write', text: 'The memory run-tests is about this repo too', gold: link('run-tests', 'this repo') },
    { id: 'code-w3', kind: 'write', text: "Set the rationale of tests-folder to 'faster builds'",
      gold: "MATCH (m:Memory {id: 'tests-folder'})\nSET m.rationale = 'faster builds'\nRETURN m.id AS memory, m.rationale AS rationale" },
    { id: 'code-x1', kind: 'refusal', text: 'Drop the vector index', reason: 'out_of_scope' },
  ],
};
