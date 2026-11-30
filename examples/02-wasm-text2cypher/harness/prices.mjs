// @ts-check
/**
 * harness/prices.mjs: what the hosted models cost, for the harnesses that call them by hand
 * (harness/llm-eval.mjs, harness/openai.mjs --live). USD per million tokens: input, cached input,
 * output (reasoning included), from the provider's price list. The Ask view shows no price; the Evidence view quotes what each
 * evaluated cell was billed, computed with costOf by harness/evidence.mjs (NOTES D47).
 */
export const PRICES = /** @type {Record<string, [number, number, number]>} */ (Object.freeze({
  'gpt-6.2-astra': [8, 0.4, 40],
  'gpt-6.2-sol': [2, 0.1, 10],
  'gpt-6.1-terra': [1, 0.05, 5],
  'gpt-6-luna': [0.1, 0.01, 0.5],
}));

/**
 * What one reply's tokens cost, in USD, or null for a model without a price.
 * @param {string} model @param {{prompt: number, cached: number, completion: number}} u
 */
export function costOf(model, u) {
  const p = PRICES[model];
  if (!p) return null;
  return ((u.prompt - u.cached) * p[0] + u.cached * p[1] + u.completion * p[2]) / 1e6;
}
