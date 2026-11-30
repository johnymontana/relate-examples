// @ts-check
/**
 * nl-model.js: where a request in English gets its reply, without the DOM and without WebLLM
 * (ADR-0027; NOTES.md D12, L1 to L4). ask.js, harness/nl.mjs and harness/nl-record.mjs all read it.
 *
 * The model is a small one (Qwen2.5-Coder-0.5B-Instruct, 494M parameters, Apache-2.0) fine-tuned
 * for this one graph model: it learnt the labels, properties and write idioms in training, and is
 * told only what the store holds (nl.js storeCard). It runs in the tab through WebLLM on WebGPU,
 * as 4-bit weights with the WebGPU library its base model already has.
 *
 *   PUBLISHED_MODEL        where the published weights are pinned: a repository on the Hugging Face Hub at a commit
 *   MODEL_LIB              the base model's WebGPU library, at a pinned commit, with its SRI hash
 *   appConfig(url)         WebLLM's AppConfig for weights at a URL
 *   request(messages)      the chat.completions request for one prompt
 *   webgpuStatus(nav)      {ok, reason, adapter}: whether this browser can run the model
 *   modeOf(allow)          the card's mode line from the two switches
 *   promptOf(input)        the messages for a request, and their sha256: what a recording is keyed by
 *   recorded(canned, …)    the recorded reply to a sample request, or why there is none
 *   isChange(cypher)       whether a statement has a clause that writes
 *   REFUSALS               what each `UNSUPPORTED <reason>` means, in the visitor's words
 */
import { MODES, buildMessages, strip } from './nl.js';

/**
 * WHERE THE PUBLISHED MODEL IS PINNED: the fine-tuned weights on the Hugging Face Hub, at a commit,
 * so what a visitor loads cannot change under the page. `bytes` is what the 14 files weigh, and the
 * SRI hashes are those of mlc-chat-config.json and tokenizer.json, which WebLLM checks before it
 * uses either file (L2). `?nl-model=` names other weights, on the page's own origin, for local
 * development.
 *
 * For another model: upload the converted weights, fill in `url` (the repository at a pinned
 * revision, ending `/resolve/<revision>/`), `bytes` and the two hashes, add the weights' origin to
 * site.json `connect` and to the page's CSP if it is not the Hugging Face Hub, and record the
 * samples again from the published weights (`node harness/nl-record.mjs --published`).
 */
export const PUBLISHED_MODEL = Object.freeze({
  url: 'https://huggingface.co/johnymontana/agent-memory-text2cypher-q4f16_1-MLC/resolve/6472de0c99c48ebb4f7007044f2695012cadf453/',
  bytes: 289588510,
  integrity: Object.freeze({
    config: 'sha256-C9EMhe/3/Y+ofDtDHC/nM2GNP89sInrJnzvJOE1SDzw=',
    tokenizer: Object.freeze(/** @type {Record<string, string>} */ ({ 'tokenizer.json': 'sha256-wDghF+oynN8JcEETL21zWSS2l5JNb2/DlFcT6WzodTk=' })),
  }),
});

/** What the model is, for the page's words and its credits. */
export const MODEL = Object.freeze({
  id: 'agent-memory-text2cypher-q4f16_1',
  base: 'Qwen/Qwen2.5-Coder-0.5B-Instruct',
  parameters: '494M',
  quantisation: 'q4f16_1',
  licence: 'Apache-2.0',
  /** About what a first visit downloads: the weights and tokenizer (290 MB), and the library below (6 MB). */
  megabytes: 295,
});

/**
 * The WebGPU model library: WebLLM 0.2.89's prebuilt one for the base model's architecture and
 * quantisation, from mlc-ai/binary-mlc-llm-libs at a pinned commit (the one example 02 pins).
 * Fine-tuning changes the weights and nothing else, so the base model's library runs them (L4).
 * That repository carries no licence, so the library is fetched and never shipped (ADR-0009).
 */
export const MODEL_LIB = Object.freeze({
  url: 'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/5b7251f3bdce957be2a7bf73a6f6c560d9874df4/web-llm-models/v0_2_87/base/Qwen2-0.5B-Instruct-q4f16_1_cs1k-webgpu.wasm',
  integrity: 'sha256-KiA6qSgARP1LbSecLIvz7xHp5FBDW5c+9JTl1GHk8t0=',
  bytes: 5742843,
});

/** The context the page asks for: a prompt is 200 to 400 tokens and a reply at most MAX_TOKENS. */
export const CONTEXT_WINDOW = 4096;
/** The longest reply: a write that stores a memory and its entities is about 300 tokens. */
export const MAX_TOKENS = 512;

/**
 * WebLLM's AppConfig for weights at a URL: PUBLISHED_MODEL.url, or the one `?nl-model=` names.
 * WebLLM adds `resolve/main/` to a URL that has no `/resolve/` in it. The library's hash is always
 * checked; the weights' hashes are those of the published model, and a development URL has none.
 * Weights are cached by WebLLM under its own fixed Cache API names (L1).
 * @param {string} url  absolute, or relative to the page
 */
export function appConfig(url) {
  const published = url === PUBLISHED_MODEL.url && url !== '';
  return {
    model_list: [{
      model: url,
      model_id: MODEL.id,
      model_lib: MODEL_LIB.url,
      required_features: ['shader-f16'],
      overrides: { context_window_size: CONTEXT_WINDOW },
      integrity: {
        model_lib: MODEL_LIB.integrity,
        ...(published && PUBLISHED_MODEL.integrity.config ? { config: PUBLISHED_MODEL.integrity.config } : {}),
        ...(published && Object.keys(PUBLISHED_MODEL.integrity.tokenizer).length ? { tokenizer: { ...PUBLISHED_MODEL.integrity.tokenizer } } : {}),
      },
    }],
  };
}

/**
 * The chat.completions request for one prompt: greedy, so the same prompt gets the same reply.
 * @param {Array<{role: string, content: string}>} messages  nl.js buildMessages
 */
export function request(messages) {
  return { messages, temperature: 0, seed: 0, max_tokens: MAX_TOKENS, stream: false };
}

/**
 * Can this browser run the model? WebGPU with an adapter that has shader-f16 (the 4-bit weights
 * are computed with 16-bit floats: L3).
 * @param {any} [nav] navigator
 * @returns {Promise<{ok: boolean, reason: string, adapter: string}>}
 */
export async function webgpuStatus(nav = globalThis.navigator) {
  if (!nav?.gpu) return { ok: false, reason: 'this browser has no WebGPU', adapter: '' };
  let adapter;
  try {
    adapter = await nav.gpu.requestAdapter();
  } catch (e) {
    return { ok: false, reason: `WebGPU refused an adapter: ${e instanceof Error ? e.message : e}`, adapter: '' };
  }
  if (!adapter) return { ok: false, reason: 'WebGPU has no adapter here (no usable GPU, or it is blocked)', adapter: '' };
  const info = adapter.info ?? {};
  const name = [info.vendor, info.architecture, info.description].filter(Boolean).join(' ');
  if (!adapter.features?.has('shader-f16')) return { ok: false, reason: 'the GPU adapter lacks 16-bit shaders (shader-f16), which the model needs', adapter: name };
  return { ok: true, reason: '', adapter: name };
}

/**
 * The card's mode line from the two switches: what the visitor has allowed.
 * @param {{changes: boolean, deleting: boolean}} allow
 * @returns {'read'|'read-write'|'read-write-delete'}
 */
export const modeOf = (allow) => (!allow.changes ? 'read' : allow.deleting ? 'read-write-delete' : 'read-write');

/** @param {string} text */
async function sha256(text) {
  const bytes = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The messages for one request and the sha256 of their JSON. The hash is what a recorded reply is
 * kept under: the same hash means the model was given exactly this prompt.
 * @param {{snapshot: any, mode: string, text: string}} input
 */
export async function promptOf(input) {
  const messages = buildMessages(input);
  return { messages, sha256: await sha256(JSON.stringify(messages)) };
}

/**
 * @typedef {{prompt: string, reply: string, verdict: 'right'|'wrong'|'refused'}} Recording
 *   prompt: the sha256 of the messages the model was given; verdict: whether the reply does what
 *   was asked (right), does something else (wrong), or is stopped by the page's checks (refused)
 * @typedef {{id: string, kind: 'read'|'write'|'refusal', text: string, replies: Record<string, Recording>}} Sample
 */

/** A scenario's sample requests. @param {any} canned  data/nl-canned.json @param {string} scenario @returns {Sample[]} */
export const samplesOf = (canned, scenario) => canned?.samples?.[scenario] ?? [];

/**
 * The recorded reply to a request, when the request is one of the samples. A recording was made on
 * the store as its scripted conversation leaves it; `exact` says whether the prompt the page would
 * send now is that very prompt.
 * @param {any} canned @param {{scenario: string, mode: string, text: string, sha256: string}} ask
 * @returns {{sample: Sample, recording: Recording, exact: boolean} | null}
 */
export function recorded(canned, { scenario, mode, text, sha256: hash }) {
  if (!MODES.includes(mode)) throw new Error(`unknown mode ${mode}`);
  const sample = samplesOf(canned, scenario).find((s) => s.text === String(text).trim());
  const recording = sample?.replies?.[mode];
  return sample && recording ? { sample, recording, exact: recording.prompt === hash } : null;
}

/**
 * Whether a statement has a clause that writes: such a statement takes the write path (a dry run,
 * a preview, a confirmation); any other takes the read path, whatever the mode.
 * @param {string} cypher
 */
export const isChange = (cypher) => /\b(?:CREATE|MERGE|SET|DELETE|DETACH|REMOVE|INSERT)\b/i.test(strip(cypher));

/** What each refusal means, in the visitor's words. */
export const REFUSALS = Object.freeze({
  write: 'it asks for a change the switches do not allow',
  protected: 'it would change something a generated write may not touch: an id or a key, an entity\'s name, a message, or a stored memory\'s text, kind, slot, time or vector',
  out_of_scope: 'it is not a question about this memory, or a change to it, that one statement can make',
});
