// @ts-check
/**
 * llm.js: the in-browser model's pure parts: which models, pinned where, and how one request of
 * web/providers.js becomes one WebLLM chat request and its reply the text chatTransport reads. The
 * engine itself is WebLLM (@mlc-ai/web-llm, pinned in package.json) in llm.worker.js, driven by
 * web/webllm.js; this module never imports it, so the Node harness reads it too.
 *
 *   MODELS               the two models the page offers, default first: weights on the Hugging Face Hub
 *                        at a pinned revision, the WebGPU model library at a pinned commit of
 *                        mlc-ai/binary-mlc-llm-libs, and SRI hashes WebLLM checks for the library,
 *                        the chat config and the tokenizer
 *   DEFAULT_MODEL        MODELS[0].id
 *   appConfig(models)    WebLLM's AppConfig for them (model_list of ModelRecords)
 *   CONTEXT_WINDOW, MAX_TOKENS   the context the models get, and a reply's share of it
 *   chatRequest(request) the chat.completions body for {system, user, schema}
 *   replyText(content)   a reply's content without the think block Qwen3.5 opens with (W5)
 *   webgpuStatus(nav)    {ok, reason, adapter}: whether this browser can run the models
 *
 * The page gives these models the focused prompt (web/prompts.js focusedPrompt): the full grounded
 * prompt does not fit their context.
 */

const HF = 'https://huggingface.co/mlc-ai';
/** mlc-ai/binary-mlc-llm-libs at a pinned commit (2026-11-16), the v0_2_87 libraries WebLLM 0.2.89 uses. */
export const MODEL_LIB_BASE = 'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/5b7251f3bdce957be2a7bf73a6f6c560d9874df4/web-llm-models/v0_2_87/base/';

/** The context the models get, above WebLLM's default 4096: the focused prompt is about 5k tokens (harness/prompts.mjs). */
export const CONTEXT_WINDOW = 8192;

/**
 * @typedef {{
 *   id: string, label: string, repo: string, revision: string, lib: string, bytes: number,
 *   vramMB: number, licence: string, base: string,
 *   integrity: {config: string, model_lib: string, tokenizer: Record<string, string>}
 * }} ModelPin
 */

/** @type {readonly ModelPin[]} */
export const MODELS = Object.freeze([
  Object.freeze({
    id: 'Qwen3.5-2B-q4f16_1-MLC',
    label: 'Qwen3.5 2B (default, 1.08 GB)',
    repo: 'mlc-ai/Qwen3.5-2B-q4f16_1-MLC',
    revision: 'dd74e9c8a20c4546df85c844103bff87b6dcacad',
    lib: 'Qwen3.5-2B-q4f16_1_cs1k-webgpu.wasm',
    bytes: 1082564401,
    vramMB: 2245,
    licence: 'Apache-2.0',
    base: 'Qwen/Qwen3.5-2B',
    integrity: Object.freeze({
      config: 'sha256-Q1d7bemkxizw/pxe5XvFLrsvxIfGSiG/eNYkMRhrSwE=',
      model_lib: 'sha256-87PInFBA5gCYIyAwe/FUMdbbPytxnx1CJA34CKGAP9M=',
      tokenizer: Object.freeze({ 'tokenizer.json': 'sha256-X55NSQGpK5l+RjwfRgVQiLbMpcphplItG59kxLuBy0I=' }),
    }),
  }),
  Object.freeze({
    id: 'Qwen3.5-4B-q4f16_1-MLC',
    label: 'Qwen3.5 4B (better, 2.39 GB)',
    repo: 'mlc-ai/Qwen3.5-4B-q4f16_1-MLC',
    revision: '44b42469f9e192814bfd90440e3b377d89ba7a13',
    lib: 'Qwen3.5-4B-q4f16_1_cs1k-webgpu.wasm',
    bytes: 2390497405,
    vramMB: 3868,
    licence: 'Apache-2.0',
    base: 'Qwen/Qwen3.5-4B',
    integrity: Object.freeze({
      config: 'sha256-uU1Tv95bSW2NliOb9GhOJLU5QgnlrvkSeGbvpFQ5VlE=',
      model_lib: 'sha256-Z4sN4KWEAwEQNtMuroLIuBoQqH9qu5Yi7pfbRd+WRks=',
      tokenizer: Object.freeze({ 'tokenizer.json': 'sha256-X55NSQGpK5l+RjwfRgVQiLbMpcphplItG59kxLuBy0I=' }),
    }),
  }),
]);

export const DEFAULT_MODEL = MODELS[0].id;

/** @param {string} id */
export function modelById(id) {
  const m = MODELS.find((x) => x.id === id);
  if (!m) throw new Error(`unknown model ${id}`);
  return m;
}

/**
 * WebLLM's AppConfig for the pinned models. The overrides follow WebLLM 0.2.89's own prebuilt
 * records for these models (max_history_size, the Qwen3.5 stop tokens), with the context raised
 * to CONTEXT_WINDOW. Weights are cached by WebLLM under its fixed Cache API names (webllm/model,
 * webllm/config, webllm/wasm; NOTES.md).
 * @param {readonly ModelPin[]} [models]
 */
export function appConfig(models = MODELS) {
  return {
    model_list: models.map((m) => ({
      model: `${HF}/${m.id}/resolve/${m.revision}/`,
      model_id: m.id,
      model_lib: MODEL_LIB_BASE + m.lib,
      vram_required_MB: m.vramMB,
      low_resource_required: false,
      required_features: ['shader-f16'],
      overrides: {
        context_window_size: CONTEXT_WINDOW,
        max_history_size: 1,
        conv_config: { stop_token_ids: [248046, 248044] },
      },
      integrity: { ...m.integrity, tokenizer: { ...m.integrity.tokenizer } },
    })),
  };
}

/** The token budget for a reply: one query and its search_text (harness/prompts.mjs budgets the prompt with it). */
export const MAX_TOKENS = 512;

/**
 * The chat.completions body for one request of web/providers.js ({system, user, schema}): the prompt
 * as the system message, the question as the user message, the reply's JSON Schema in
 * response_format as WebLLM 0.2.89 takes it ({type: 'json_object', schema: '<the schema as a
 * string>'}, NOTES W2; the prompt's own instructions tell the model to answer in JSON, as JSON mode
 * wants). extra_body enable_thinking: false prefills an empty think block, so a Qwen3.5 model
 * answers at once. Greedy and seeded, so one question gets one answer, with a repetition penalty: without
 * it the 2B model loops on a condition or a column list until max_tokens (NOTES W6).
 * @param {{system: string, user: string, schema: Record<string, any>}} request
 */
export function chatRequest({ system, user, schema }) {
  return {
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    temperature: 0,
    repetition_penalty: 1.1,
    seed: 0,
    max_tokens: MAX_TOKENS,
    stream: false,
    response_format: { type: 'json_object', schema: JSON.stringify(schema) },
    extra_body: { enable_thinking: false },
  };
}

/** The empty think block a Qwen3.5 reply opens with even with thinking off (NOTES W5). */
const THINK = /^\s*(?:<think>[\s\S]*?<\/think>\s*)+/u;

/**
 * A reply's content without the think block, as the JSON text web/providers.js chatTransport parses.
 * @param {string} content
 */
export function replyText(content) {
  return String(content ?? '').replace(THINK, '').trim();
}

/**
 * Can this browser run the models? WebGPU with an adapter that has shader-f16 (the q4f16 weights).
 * @param {any} [nav] navigator (a page's or a worker's)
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
  if (!adapter.features?.has('shader-f16')) {
    return { ok: false, reason: 'the GPU adapter lacks shader-f16, which the models need', adapter: name };
  }
  return { ok: true, reason: '', adapter: name };
}
