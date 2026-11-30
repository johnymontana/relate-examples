// @ts-check
/**
 * llm.worker.js: WebLLM's engine in a dedicated module worker, so that writing a statement never
 * blocks the page (ADR-0024). Started only when the visitor loads the model (ask.js, ?nl=live):
 * the scripted conversations and the recorded replies never need it. The page talks to it through
 * WebLLM's CreateWebWorkerMLCEngine; this side is WebLLM's own handler and nothing else, as in
 * example 02. WebLLM (@mlc-ai/web-llm, pinned in package.json) is served as one minified module
 * from ./assets/web-llm-<version>/ (build.mjs).
 */
import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (/** @type {MessageEvent} */ msg) => handler.onmessage(msg);
