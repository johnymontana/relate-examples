// @ts-check
/**
 * page-providers.js (NOTES D26): the providers the page offers, behind one shape, so the Ask view draws a choice
 * of them without knowing what each is. The transports themselves are web/providers.js's.
 *
 *   createProviders({recording, browserModel, webgpu, test, model, onChange, onModel})  ->  {list, get(id), statuses()}
 *
 * A provider is
 *   {id, label, detail, choice, knownOnly, models?, status(), prepare(options?), transport()}
 *     choice      the grounded side's prompt for web/session.js ask: {grounded: 'full'} for a hosted
 *                 model, {grounded: 'focused'} for a small model whose context the full prompt does not fit
 *     knownOnly   it answers the questions of data/questions.json only (the recording)
 *     status()    {available, ready, reason, note, progress?}: available false says why in `reason`;
 *                 ready false means prepare() must run before an ask (a model to load)
 *     prepare()   makes it ready (loads a model); rejects with the reason
 *     transport() a web/providers.js transport {id, kind, ask}
 *
 * Today: 'recorded' (gpt-6.2-sol's real answers, NOTES D21; the default, and the only provider a
 * test uses) and 'browser' (WebLLM on WebGPU, web/webllm.js; off under ?test=1). The next provider,
 * OpenAI with a pasted key, is one more entry here: its transport is web/providers.js
 * openaiTransport, its key lives in this module's closure and nowhere else, and the Ask view needs
 * no change beyond the key field it adds.
 */
import { DEFAULT_MODEL, MODELS } from './llm.js';
import { chatTransport, recordedTransport } from './providers.js';

/**
 * @typedef {{available: boolean, ready: boolean, reason: string | null, note: string, progress?: number | null}} ProviderStatus
 * @typedef {{id: string, label: string, detail: string, choice: {grounded: 'full' | 'focused'}, knownOnly: boolean,
 *   models?: ReadonlyArray<{id: string, label: string}>, model?: () => string, setModel?: (id: string) => void,
 *   status: () => ProviderStatus, prepare: () => Promise<void>, transport: () => any}} Provider
 */

/**
 * @param {{recording: any, browserModel: ReturnType<typeof import('./webllm.js').createBrowserModel> | null,
 *   webgpu: Promise<{ok: boolean, reason: string, adapter: string}>, test: boolean, model?: string | null,
 *   onChange?: () => void}} options
 */
export function createProviders({ recording, browserModel, webgpu, test, model = null, onChange }) {
  /** @type {{ok: boolean, reason: string, adapter: string} | null} */ let gpu = null;
  webgpu.then((g) => { gpu = g; onChange?.(); }, (e) => { gpu = { ok: false, reason: String(e?.message ?? e), adapter: '' }; onChange?.(); });
  let chosenModel = MODELS.some((m) => m.id === model) ? /** @type {string} */ (model) : DEFAULT_MODEL;
  const recordedName = String(recording?.model ?? 'the recorded model');

  /** @type {Provider} */
  const recorded = {
    id: 'recorded',
    label: 'Recorded',
    detail: `${recordedName}'s real answers`,
    choice: { grounded: 'full' },
    knownOnly: true,
    status: () => ({
      available: !!recording,
      ready: !!recording,
      reason: recording ? null : 'the recorded answers did not load',
      note: `Answers that ${recordedName}, a hosted model, really gave to the 43 known questions, replayed with no model and no network. Each side got its prompt in full. A question you type yourself needs a model.`,
    }),
    prepare: async () => {},
    transport: () => recordedTransport(recording),
  };

  /** @type {Provider} */
  const browser = {
    id: 'browser',
    label: 'In your browser',
    detail: 'Qwen3.5 on WebGPU',
    choice: { grounded: 'focused' },
    knownOnly: false,
    models: MODELS.map((m) => ({ id: m.id, label: m.label })),
    model: () => chosenModel,
    setModel: (id) => { if (MODELS.some((m) => m.id === id)) { chosenModel = id; onModel?.(id); onChange?.(); } },
    status() {
      if (test) return { available: false, ready: false, reason: 'turned off by ?test=1', note: '' };
      if (!gpu) return { available: false, ready: false, reason: 'checking for WebGPU…', note: '' };
      if (!gpu.ok) return { available: false, ready: false, reason: `unavailable: ${gpu.reason}`, note: '' };
      const s = browserModel?.status();
      const pin = MODELS.find((m) => m.id === chosenModel);
      const size = pin ? `${(pin.bytes / 1e9).toFixed(1)} GB` : '';
      const loaded = s?.state === 'ready' && s.model === chosenModel;
      const note = 'A small model runs on this machine\'s GPU: nothing you type leaves the tab. It gets the focused prompt: the ontology elements retrieved for the question, since the whole document does not fit its context.';
      if (s?.state === 'loading' && s.model === chosenModel) return { available: true, ready: false, reason: null, note, progress: s.progress, loading: true, text: s.text };
      if (s?.state === 'failed' && s.model === chosenModel) return { available: true, ready: false, reason: `the model did not load: ${s.error}`, note };
      return { available: true, ready: loaded, reason: null, note: loaded ? note : `${note} Loading it downloads ${size} once; the browser keeps it.`, progress: null };
    },
    prepare: async () => {
      if (!browserModel) throw new Error('no in-browser model');
      await browserModel.load(chosenModel);
    },
    transport: () => {
      if (!browserModel) throw new Error('no in-browser model');
      return chatTransport({ id: chosenModel, chat: (request) => browserModel.chat(request) });
    },
  };

  const list = [recorded, browser];
  return {
    list,
    /** @param {string} id */
    get: (id) => list.find((p) => p.id === id) ?? null,
    /** {id: status} for the store. */
    statuses: () => Object.fromEntries(list.map((p) => [p.id, p.status()])),
  };
}
