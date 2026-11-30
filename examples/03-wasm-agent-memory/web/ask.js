// @ts-check
/**
 * ask.js: "Ask in English", above the console's Cypher box (ADR-0027; NOTES.md D12 to D14).
 *
 * A small language model, fine-tuned for this one graph model, turns a request into one Cypher
 * statement, or declines (nl.js has the prompt and the reply's two forms; nl-model.js the model).
 * This module is the page's side of it, and the only one that touches the DOM:
 *
 *   where the reply comes from   ?nl=live (the default: ADR-0028) offers the model, which runs in the
 *                                tab through WebLLM on WebGPU once the visitor loads it from its
 *                                published weights. Until then, and where it cannot run, the
 *                                sample requests are answered from the model's recorded replies
 *                                (data/nl-canned.json). ?nl=canned answers from the recordings
 *                                and offers nothing else. ?nl=off removes the whole block.
 *                                ?test=1 means canned.
 *   a read                       is checked on a scratch copy (the worker's nlRead). One that passes
 *                                is put in the Cypher box and run by the console's own query():
 *                                the result table and the graph's highlight are the console's. One
 *                                that does not is shown here, read-only, with what stopped it: the
 *                                box runs whatever it holds, unchecked, so nothing refused goes there.
 *   a change                     is only possible once "Allow changes" is on (and a delete once
 *                                "Allow deleting" is): the switches are what the model is told. It
 *                                is tried on a scratch copy (nlDryRun) and shown as a preview: what
 *                                it would add, change and remove, and each check's result. Apply
 *                                runs it on the store, where the worker checks it once more. Undo
 *                                last change rebuilds the store without it.
 *
 * The page thread decides nothing about a statement's safety: every check is the worker's
 * (nl-check.js), and the worker refuses to apply what does not pass.
 *
 * createAsk(...) returns what app.js hooks in: opened() when a conversation starts, storeChanged(res)
 * after every engine answer, refresh() when the page turns busy or idle, and the same actions the
 * buttons call (ask, setAllow, apply, discard, undo, load, generate, state), which window.ex03.ask
 * exposes to scripts.
 */
import { parseReply, writeParams } from './nl.js';
import { MODEL, PUBLISHED_MODEL, REFUSALS, appConfig, isChange, modeOf, promptOf, recorded, request, samplesOf, webgpuStatus } from './nl-model.js';

/**
 * The mode: what `?nl=` says when it says off, canned or live. Otherwise the model is offered
 * (live) when its weights are published, and the recordings alone answer (canned) under ?test=1,
 * whose page must fetch nothing, or when nothing is published (ADR-0028).
 * @param {string|null} param @param {{test?: boolean, published?: boolean}} [page]
 * @returns {'off'|'canned'|'live'}
 */
export const askMode = (param, { test = false, published = PUBLISHED_MODEL.url !== '' } = {}) => (
  param === 'off' || param === 'canned' || param === 'live' ? param : published && !test ? 'live' : 'canned');

/**
 * Where live mode loads the weights from: the published model, or for local development the URL
 * `?nl-model=` names, which must be on the page's own origin (harness/nl-record.mjs serves the
 * weights there). '' when there is nowhere, with the reason: no parameter and nothing published,
 * a value that is no URL, or another site's.
 * @param {string|null} param @param {string} href  the page's URL
 * @returns {{url: string, why: string}}
 */
export function liveModelUrl(param, href) {
  if (!param) return { url: PUBLISHED_MODEL.url, why: PUBLISHED_MODEL.url ? '' : 'The model is not published: there are no weights for this page to load.' };
  let u;
  try {
    u = new URL(param, href);
  } catch {
    return { url: '', why: '?nl-model= is not a URL, so there are no weights for this page to load.' };
  }
  if (u.origin !== new URL(href).origin) return { url: '', why: '?nl-model= names another site, and this page loads development weights from its own only.' };
  return { url: u.href, why: '' };
}

const KINDS = /** @type {const} */ ([['read', 'Questions'], ['write', 'Changes'], ['refusal', 'It should decline']]);
const plural = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => `${n} ${n === 1 ? one : many}`;

/**
 * @param {{
 *   root: HTMLElement, mode: 'off'|'canned'|'live', model: {url: string, why: string}, canned: any,
 *   ui: {h: (tag: string, cls?: string, text?: string) => HTMLElement, cypher: (text: string) => HTMLElement},
 *   rpc: (op: string, payload?: Record<string, any>) => Promise<any>,
 *   hooks: {
 *     scenario: () => string, snapshot: () => any, idle: () => boolean,
 *     hold: (fn: () => Promise<any>) => Promise<any>, guard: (p: Promise<any>) => Promise<any>,
 *     answered: (res: any) => void, run: (cypher: string) => Promise<any>,
 *     peekSeq: () => number, tookSeq: (seq: number) => void, gaveBackSeq: (seq: number) => void, now: () => string,
 *     vectorOf: (text: string) => Promise<number[]|null>, show: (memoryId: string) => void,
 *   },
 * }} options
 *   model: liveModelUrl(...), where live mode loads the weights from; canned: data/nl-canned.json;
 *   hooks: the page's own state and actions (app.js says what each is)
 */
export function createAsk({ root, mode, model, canned, ui, rpc, hooks }) {
  const { h } = ui;
  const modelUrl = model.url;
  /** One action at a time, holding the page busy. An engine trap goes on to the page; anything else is said here. @param {() => Promise<any>} fn */
  const safely = (fn) => hooks.hold(fn).catch((err) => {
    if (err?.trap) throw err;
    say('error', `Something failed: ${err?.message ?? err}`);
    return null;
  });
  const allow = { changes: false, deleting: false };
  /** The model in the tab. status: none (not live mode), unpublished, unavailable, idle, loading, ready, failed. */
  const live = { status: mode === 'live' ? 'idle' : 'none', why: '', adapter: '', /** @type {any} */ engine: null };
  /** @type {{text: string, cypher: string, params: any, allowDelete: boolean, check: any, logged: number, seq: number} | null} */
  let pending = null;
  /** What the worker last said of its log: how many statements it holds, how many of them wrote, and whether the last change can be undone. */
  let log = { logged: 0, writes: 0, undo: { can: false, why: '' } };
  /** The changes applied from here, newest last, each by the sequence number it took (null when it stored no message): what Undo gives back. @type {Array<number|null>} */
  let applied = [];
  /** @type {any} */ let last = null;

  // ---- the block -------------------------------------------------------------------------------
  root.replaceChildren();
  if (mode === 'off') { root.hidden = true; }
  const el = {
    about: h('p', 'note'),
    changes: /** @type {HTMLInputElement} */ (h('input')),
    deleting: /** @type {HTMLInputElement} */ (h('input')),
    told: h('span', 'dim ask-told'),
    live: h('div', 'ask-live'),
    load: /** @type {HTMLButtonElement} */ (h('button', 'primary', `Load the model (about ${MODEL.megabytes} MB, once)`)),
    liveNote: h('span', 'dim'),
    chips: h('div', 'ask-chips'),
    form: /** @type {HTMLFormElement} */ (h('form', 'ask-form')),
    input: /** @type {HTMLInputElement} */ (h('input')),
    send: /** @type {HTMLButtonElement} */ (h('button', 'primary', 'Ask')),
    status: h('div', 'ask-status'),
    preview: h('div', 'ask-preview'),
    undo: /** @type {HTMLButtonElement} */ (h('button', '', 'Undo last change')),
    undoNote: h('span', 'dim'),
  };
  {
    el.changes.type = 'checkbox'; el.changes.dataset.testid = 'ask-changes';
    el.deleting.type = 'checkbox'; el.deleting.dataset.testid = 'ask-deleting'; el.deleting.disabled = true;
    el.told.dataset.testid = 'ask-told';
    const sw = h('div', 'ask-switches');
    const l1 = h('label', 'key toggle'); l1.append(el.changes, ' Allow changes');
    const l2 = h('label', 'key toggle'); l2.append(el.deleting, ' Allow deleting');
    sw.append(l1, l2, el.told);
    el.load.type = 'button'; el.load.dataset.testid = 'ask-load';
    el.live.dataset.testid = 'ask-live';
    el.live.append(el.load, el.liveNote);
    el.chips.dataset.testid = 'ask-chips';
    el.input.dataset.testid = 'ask-input'; el.input.autocomplete = 'off'; el.input.spellcheck = false;
    el.input.setAttribute('aria-label', 'A request in English');
    el.send.type = 'submit'; el.send.dataset.testid = 'ask-send';
    el.form.append(el.input, el.send);
    el.status.dataset.testid = 'ask-status'; el.status.setAttribute('aria-live', 'polite');
    el.preview.dataset.testid = 'ask-preview'; el.preview.hidden = true;
    el.undo.type = 'button'; el.undo.dataset.testid = 'ask-undo';
    el.undoNote.dataset.testid = 'ask-undo-note';
    const undoRow = h('div', 'row ask-undo');
    undoRow.append(el.undo, el.undoNote);
    root.append(h('h2', '', 'Ask in English'), el.about, sw, el.live, el.chips, el.form, el.status, el.preview, undoRow);
    el.changes.addEventListener('change', () => setAllow({ changes: el.changes.checked, deleting: el.deleting.checked }));
    el.deleting.addEventListener('change', () => setAllow({ changes: el.changes.checked, deleting: el.deleting.checked }));
    el.load.addEventListener('click', () => { load(); });
    el.form.addEventListener('submit', (e) => {
      e.preventDefault();
      const text = el.input.value;
      if (text.trim() && hooks.idle()) { el.input.value = ''; hooks.guard(ask(text)); }
    });
    el.undo.addEventListener('click', () => { hooks.guard(undo()); });
  }

  /** Whether replies come from the model in the tab; otherwise from the recordings. */
  const usingModel = () => mode === 'live' && live.status === 'ready';
  /** Whether asking must wait: only while the model loads. Before that the recordings answer (ADR-0028). */
  const mustLoad = () => mode === 'live' && live.status === 'loading';
  /** Whether the row with the Load button and its note shows: the model can be, is being or has been loaded. */
  const offered = () => mode === 'live' && (live.status === 'idle' || live.status === 'loading' || live.status === 'ready');

  function renderAbout() {
    const what = `A small language model (${MODEL.base.split('/')[1]}, ${MODEL.parameters} parameters), fine-tuned for this one graph, turns a request into one Cypher statement, or declines.`;
    const after = 'What follows the reply is live either way: Relate checks the statement and runs it in this tab. A question lands in the box below, where you can edit it. A change is tried on a copy of the store first and waits for you to apply it.';
    const recordedOnly = 'Below are its recorded replies to a set of sample requests: the model\'s own words, right or wrong, never edited.';
    let how;
    if (mode === 'canned') how = `The model is not loaded on this page. ${recordedOnly}`;
    else if (live.status === 'unpublished') how = `${model.why} ${recordedOnly}`;
    else if (live.status === 'unavailable') how = `This browser cannot run it: ${live.why}. The console works as before. ${recordedOnly}`;
    else if (live.status === 'failed') how = `It could not be loaded here: ${live.why}. ${recordedOnly}`;
    else if (live.status === 'ready') how = 'It is loaded and runs in this tab, on your GPU. Nothing you type leaves the tab.';
    else how = `It runs in this tab, on your GPU (WebGPU). Loading it downloads about ${MODEL.megabytes} MB once, which the browser then keeps; nothing is fetched until you ask for it. Until it is loaded, the sample requests below are answered from its recorded replies: the model's own words, right or wrong, never edited.`;
    el.about.textContent = `${what} ${how} ${after}`;
    root.dataset.mode = mode;
    root.dataset.live = live.status;
    root.dataset.source = usingModel() ? 'model' : 'recorded';
  }

  function renderChips() {
    const samples = samplesOf(canned, hooks.scenario());
    el.chips.replaceChildren();
    for (const [kind, label] of KINDS) {
      const of = samples.filter((s) => s.kind === kind);
      if (!of.length) continue;
      const row = h('div', 'samples');
      row.append(h('span', 'dim ask-kind', label));
      for (const s of of) {
        const b = /** @type {HTMLButtonElement} */ (h('button', '', s.text));
        b.type = 'button';
        b.dataset.sample = s.id;
        b.addEventListener('click', () => { if (hooks.idle()) hooks.guard(ask(s.text)); });
        row.append(b);
      }
      el.chips.append(row);
    }
  }

  /** Enable what can be used now. */
  function refresh() {
    if (mode === 'off') return;
    const free = hooks.idle();
    const blocked = mustLoad();
    el.changes.disabled = !free;
    el.deleting.disabled = !free || !allow.changes;
    el.told.textContent = `the model is told: mode: ${modeOf(allow)}`;
    for (const b of el.chips.querySelectorAll('button')) /** @type {HTMLButtonElement} */ (b).disabled = !free || blocked;
    el.input.disabled = !free || blocked;
    el.send.disabled = !free || blocked;
    el.input.placeholder = usingModel() ? 'Ask the memory something, or tell it to change something' : 'One of the sample requests above, word for word';
    el.live.hidden = !offered();
    el.load.hidden = live.status !== 'idle';
    el.load.disabled = !free;
    el.undo.disabled = !free || !log.undo.can;
    el.undoNote.textContent = log.undo.can ? `rebuilds the store from its log of ${plural(log.writes, 'write', 'writes')}, without the last change` : applied.length ? `not possible: ${log.undo.why}` : '';
    const apply = /** @type {HTMLButtonElement|null} */ (el.preview.querySelector('[data-testid="ask-apply"]'));
    if (apply) apply.disabled = !free || (!stale() && !pending?.check.ok);
    const discard = /** @type {HTMLButtonElement|null} */ (el.preview.querySelector('[data-testid="ask-discard"]'));
    if (discard) discard.disabled = !free;
  }

  /** @param {string} outcome @param {...(string|Node)} parts */
  function say(outcome, ...parts) {
    root.dataset.outcome = outcome;
    el.status.replaceChildren(...parts);
  }
  /** A list of problems, as the checks worded them. @param {string[]} problems */
  const problemList = (problems) => {
    const ul = h('ul', 'ask-problems');
    for (const p of problems) ul.append(h('li', '', p));
    return ul;
  };
  /** Each check with its mark and what it objected to. @param {any} check */
  const checkList = (check) => {
    const checks = h('ul', 'ask-checks');
    for (const c of check.checks) {
      const li = h('li', c.ok === null ? 'skipped' : c.ok ? 'held' : 'broken');
      li.dataset.check = c.id;
      li.append(h('span', 'ask-mark', c.ok === null ? '·' : c.ok ? '✓' : '✗'), h('span', '', c.ok === null ? `${c.says} (not reached)` : c.says));
      if (c.problems.length) li.append(problemList(c.problems));
      checks.append(li);
    }
    return checks;
  };
  /** Where a reply came from, in words. @param {any} source */
  function sourceLine(source) {
    if (source.from === 'model') return 'The model wrote this, in this tab.';
    const verdict = { right: 'The run that checks this page finds it right.', wrong: 'The run that checks this page finds it wrong: it is not what was asked for.', refused: 'The run that checks this page finds that the checks stop it.' }[/** @type {string} */ (source.verdict)] ?? '';
    return source.exact
      ? `A recorded reply: the model's answer to exactly the prompt this page would send it now. ${verdict}`
      : `A recorded reply, made on the store as the scripted conversation leaves it. Your store is not that one (the conversation is not played to its end, or the store has changed since), so the model was given another card than it would be now. ${verdict}`;
  }

  // ---- the preview of a change -----------------------------------------------------------------

  /** Whether the store has changed since the preview was made. */
  const stale = () => !!pending && pending.logged !== log.logged;

  function clearPreview() {
    pending = null;
    el.preview.hidden = true;
    el.preview.replaceChildren();
  }

  function renderPreview() {
    if (!pending) return clearPreview();
    const { check, cypher, params } = pending;
    el.preview.hidden = false;
    el.preview.dataset.ok = String(check.ok);
    const head = h('div', 'ask-preview-head', check.ok ? 'A change, tried on a copy of the store. Nothing has changed yet.' : 'A change the checks stop. It ran on a copy of the store at most, and cannot be applied.');
    const stmt = h('div', 'stmt');
    stmt.append(ui.cypher(cypher));
    // the ids and the time are the page's, never the model's: shown when the statement uses them
    if (cypher.includes('$')) stmt.append(h('div', 'stmt-meta', `parameters the page supplies: ${JSON.stringify(params)}`));
    el.preview.replaceChildren(head, stmt);
    if (check.changes) {
      const lists = h('div', 'ask-changes');
      for (const [key, title] of /** @type {const} */ ([['added', 'It would add'], ['changed', 'It would change'], ['removed', 'It would remove']])) {
        const lines = check.changes[key];
        const box = h('div', `ask-list ask-${key}`);
        box.dataset.list = key;
        box.append(h('div', 'ask-list-title', `${title} (${lines.length})`));
        const ul = h('ul');
        for (const line of lines) ul.append(h('li', '', line));
        if (!lines.length) ul.append(h('li', 'dim', 'nothing'));
        box.append(ul);
        lists.append(box);
      }
      el.preview.append(lists);
    }
    el.preview.append(checkList(check));
    const row = h('div', 'row');
    const apply = /** @type {HTMLButtonElement} */ (h('button', 'primary', stale() ? 'Check again' : 'Apply'));
    apply.type = 'button'; apply.dataset.testid = 'ask-apply';
    apply.addEventListener('click', () => { hooks.guard(applyPending()); });
    const discard = /** @type {HTMLButtonElement} */ (h('button', '', 'Discard'));
    discard.type = 'button'; discard.dataset.testid = 'ask-discard';
    discard.addEventListener('click', () => { clearPreview(); say('discarded', 'Discarded. Nothing changed.'); refresh(); });
    const note = h('span', 'dim', stale() ? 'The store has changed since this preview was made.' : check.ok ? 'Apply runs it on the store, after the same checks once more.' : 'It does not pass, so there is nothing to apply.');
    row.append(apply, discard, note);
    el.preview.append(row);
    refresh();
  }

  /**
   * A statement the checks stopped before it could run as a read: shown here, read-only, with each
   * check's result. It never goes into the console's box, which runs what it holds unchecked.
   * @param {string} cypher @param {any} check
   */
  function showRefused(cypher, check) {
    pending = null;
    el.preview.hidden = false;
    el.preview.dataset.ok = 'false';
    const stmt = h('div', 'stmt');
    stmt.append(ui.cypher(cypher));
    el.preview.replaceChildren(h('div', 'ask-preview-head', 'A statement the checks stop. It was not run, and is not in the box below.'), stmt, checkList(check));
  }

  /** Try a change on a scratch copy and show what it would do. @param {string} text @param {string} cypher @param {boolean} allowDelete */
  async function dryRun(text, cypher, allowDelete) {
    const seq = hooks.peekSeq();
    const params = writeParams({ conversation: hooks.scenario(), seq, text, at: hooks.now() });
    const res = await rpc('nlDryRun', { cypher, params, allowDelete });
    hooks.answered(res);
    pending = { text, cypher, params, allowDelete, check: res.check, logged: res.nl.logged, seq };
    renderPreview();
    return res.check;
  }

  /** The preview made again, on the store as it is now. */
  function recheck() {
    if (!pending || !hooks.idle()) return Promise.resolve(null);
    const { text, cypher, allowDelete } = pending;
    return safely(async () => {
      const check = await dryRun(text, cypher, allowDelete);
      say(check.ok ? 'preview' : 'preview-refused', 'Checked again, on the store as it is now.');
      return (last = { ...last, outcome: check.ok ? 'preview' : 'preview-refused', check });
    });
  }

  /** Apply the previewed change: the worker checks it once more, runs it, and the page gives the memory its vector. */
  function applyPending() {
    if (!pending || !hooks.idle()) return Promise.resolve(null);
    if (stale()) return recheck();
    const p = pending;
    return safely(async () => {
      const res = await rpc('nlApply', { cypher: p.cypher, params: p.params, allowDelete: p.allowDelete });
      hooks.answered(res);
      if (!res.applied) {
        pending = { ...p, check: res.check, logged: res.nl.logged };
        renderPreview();
        say('not-applied', `Not applied: ${res.why}. The store is as it was.`, problemList(res.check.problems));
        return (last = { ...last, outcome: 'not-applied', why: res.why });
      }
      // the conversation's next number is spent when the store now holds the message that carries it
      const took = hooks.snapshot().nodes.some((/** @type {any} */ n) => n.label === 'Message' && n.props.id === p.params.message.id);
      if (took) hooks.tookSeq(p.seq);
      applied.push(took ? p.seq : null);
      if (res.diverged) {
        // the statement ran, and the store is not what its copy became: said as it is, and nothing more is done
        clearPreview();
        say('applied-differently', h('b', '', 'Applied, but not as previewed: '), `${res.why}. This should not happen. The change is on the store; look at it in the Memory tab. Undo and further changes are withheld until you restart the conversation.`);
        return (last = { ...last, outcome: 'applied-differently', why: res.why });
      }
      const stored = res.check.stored;
      let vector = 'nothing stored';
      if (stored) {
        const v = await hooks.vectorOf(stored.text);
        if (v) {
          const set = await rpc('nlVector', { memory: stored.id, vector: v });
          hooks.answered(set);
          vector = set.set ? 'given its vector' : 'left without a vector';
        } else vector = 'stored without a vector';
      }
      clearPreview();
      const words = [`Applied: ${res.check.changes.added.length} added, ${res.check.changes.changed.length} changed, ${res.check.changes.removed.length} removed.`];
      /** @type {Array<string|Node>} */ const more = [];
      if (stored) {
        words.push(` The memory ${stored.id} is a ${stored.kind}: “${stored.text}”.`);
        if (stored.replaces.length) words.push(` It replaces ${stored.replaces.join(', ')}, which stays as history.`);
        words.push(vector === 'given its vector' ? ' It has its vector, so it is found by meaning too.'
          : vector === 'stored without a vector' ? ' It has no vector (the embedding model is not loaded in this tab), so it is found by its words.' : '');
        const see = /** @type {HTMLButtonElement} */ (h('button', 'onto-link', 'show it in the Memory tab'));
        see.type = 'button';
        see.addEventListener('click', () => hooks.show(stored.id));
        more.push(' ', see);
      }
      say('applied', words.join(''), ...more);
      return (last = { ...last, outcome: 'applied', stored, vector });
    });
  }

  /** The store without its last change. */
  function undo() {
    if (!hooks.idle()) return Promise.resolve(null);
    return safely(async () => {
      const res = await rpc('nlUndo');
      hooks.answered(res);
      if (!res.undone) {
        say('not-undone', `Not undone: ${res.why}.`);
        return (last = { outcome: 'not-undone', why: res.why });
      }
      const seq = applied.pop();
      if (typeof seq === 'number') hooks.gaveBackSeq(seq);
      clearPreview();
      say('undone', `Undone: the store was rebuilt from its log of ${plural(res.replayed, 'write', 'writes')}, without the ${plural(res.removed, 'statement', 'statements')} of the last change.`);
      return (last = { outcome: 'undone', removed: res.removed, replayed: res.replayed });
    });
  }

  // ---- a request ---------------------------------------------------------------------------------

  /** One reply from the model in the tab, greedily, with nothing kept from the request before. @param {any[]} messages */
  async function complete(messages) {
    await live.engine.resetChat();
    const res = await live.engine.chat.completions.create(request(messages));
    return String(res.choices[0].message.content ?? '').trim();
  }

  /**
   * What the model in the tab replies to a request on the store as it is, and nothing more: no
   * check, no run. harness/nl-record.mjs records the sample requests through this.
   * @param {string} text
   */
  async function generate(text) {
    if (!usingModel()) throw new Error('the model is not loaded');
    const told = modeOf(allow);
    const { messages, sha256 } = await promptOf({ snapshot: hooks.snapshot(), mode: told, text });
    return { mode: told, prompt: sha256, messages, reply: await complete(messages) };
  }

  /**
   * Ask: the reply (the model's, or its recording), then the read path or the write path.
   * @param {string} text
   */
  function ask(text) {
    const t = text.trim();
    if (!t || !hooks.idle() || mode === 'off' || mustLoad()) return Promise.resolve(null);
    return safely(async () => {
      clearPreview();
      const told = modeOf(allow);
      const { messages, sha256 } = await promptOf({ snapshot: hooks.snapshot(), mode: told, text: t });
      /** @type {any} */ let source;
      let reply;
      if (usingModel()) {
        say('writing', 'The model is writing…');
        reply = await complete(messages);
        source = { from: 'model' };
      } else {
        const hit = recorded(canned, { scenario: hooks.scenario(), mode: told, text: t, sha256 });
        if (!hit) {
          const known = samplesOf(canned, hooks.scenario()).some((s) => s.text === t);
          say('unknown', known ? 'There is no recording of this request for this mode.'
            : live.status === 'idle' ? 'The recorded replies cover the sample requests above and nothing else, and the model is not loaded yet. Load it above to ask anything, or pick one of the samples.'
              : 'The recorded replies cover the sample requests above and nothing else: this page is replaying what the model said, and the model is not running here. Pick one of the samples, or type one word for word.');
          return (last = { text: t, mode: told, outcome: 'unknown' });
        }
        reply = hit.recording.reply;
        source = { from: 'recorded', exact: hit.exact, verdict: hit.recording.verdict, sample: hit.sample.id };
      }
      const parsed = parseReply(reply);
      last = { text: t, mode: told, prompt: sha256, source, reply, kind: parsed.kind };
      if (parsed.kind === 'unsupported') {
        const hint = parsed.reason === 'write' ? (told === 'read' ? ' Turn on “Allow changes” to let it write one.' : ' Turn on “Allow deleting” to let it delete.') : '';
        say('declined', h('b', '', `The model declined (UNSUPPORTED ${parsed.reason}): `), `${REFUSALS[/** @type {keyof typeof REFUSALS} */ (parsed.reason)]}.${hint} `, h('span', 'dim', sourceLine(source)));
        return (last = { ...last, outcome: 'declined', reason: parsed.reason });
      }
      if (told !== 'read' && isChange(parsed.cypher)) {
        const check = await dryRun(t, parsed.cypher, told === 'read-write-delete');
        say(check.ok ? 'preview' : 'preview-refused', h('span', 'dim', sourceLine(source)));
        return (last = { ...last, outcome: check.ok ? 'preview' : 'preview-refused', check });
      }
      // a read: checked on a copy, then run by the console itself
      const { check } = await rpc('nlRead', { cypher: parsed.cypher });
      if (!check.ok) {
        showRefused(parsed.cypher, check);
        say('read-refused', h('b', '', 'Not run. '), isChange(parsed.cypher) ? 'The model wrote a change, and changes are not allowed. ' : 'The statement does not pass the checks a read must pass. ',
          h('span', 'dim', sourceLine(source)));
        return (last = { ...last, outcome: 'read-refused', check });
      }
      const res = await hooks.run(parsed.cypher);
      say('read-ran', 'A read: it passed the screen, the planner and a run on a copy, and is in the box below, with what it returned. ', h('span', 'dim', sourceLine(source)));
      return (last = { ...last, outcome: 'read-ran', check, rows: res?.rows?.length ?? 0, error: res?.error ?? null });
    });
  }

  /** The switches: what the model is told the visitor allows. @param {{changes: boolean, deleting?: boolean}} to */
  function setAllow(to) {
    allow.changes = !!to.changes;
    allow.deleting = allow.changes && !!to.deleting;
    el.changes.checked = allow.changes;
    el.deleting.checked = allow.deleting;
    clearPreview();
    say('', '');
    refresh();
  }

  // ---- the model in the tab ----------------------------------------------------------------------

  /** Whether the model can be loaded here at all. Fetches nothing. */
  async function initLive() {
    if (mode !== 'live') return;
    if (!modelUrl) live.status = 'unpublished';
    else {
      const gpu = await webgpuStatus(navigator);
      if (!gpu.ok) { live.status = 'unavailable'; live.why = gpu.reason; } else live.adapter = gpu.adapter;
    }
    el.liveNote.textContent = live.status === 'idle' ? `WebGPU is available${live.adapter ? ` (${live.adapter})` : ''}. The weights and the model's WebGPU library are fetched once and cached by the browser.` : '';
    renderAbout();
    refresh();
  }

  /** Load the model: the visitor asked for it. */
  async function load() {
    if (live.status !== 'idle') return live.status;
    live.status = 'loading';
    el.liveNote.textContent = 'Starting…';
    renderAbout();
    refresh();
    try {
      const webllm = await import('@mlc-ai/web-llm');
      live.engine = await webllm.CreateWebWorkerMLCEngine(
        new Worker(new URL('./llm.worker.js', import.meta.url), { type: 'module' }),
        MODEL.id,
        { appConfig: appConfig(modelUrl), initProgressCallback: (/** @type {any} */ p) => { el.liveNote.textContent = String(p?.text ?? '').split('\n')[0]; } },
      );
      live.status = 'ready';
      el.liveNote.textContent = `Loaded${modelUrl === PUBLISHED_MODEL.url ? '' : `, from ${modelUrl}`}. It runs in this tab.`;
    } catch (err) {
      live.status = 'failed';
      live.why = String(/** @type {any} */ (err)?.message ?? err).split('\n')[0];
      el.liveNote.textContent = '';
    }
    renderAbout();
    refresh();
    return live.status;
  }

  renderAbout();
  refresh();
  const ready = initLive();

  return {
    /** A conversation has started on an empty store. */
    opened() {
      if (mode === 'off') return;
      applied = [];
      last = null;
      // what the visitor allowed, they allowed on the store that was: a new one starts read-only
      allow.changes = false;
      allow.deleting = false;
      el.changes.checked = false;
      el.deleting.checked = false;
      clearPreview();
      say('', '');
      renderChips();
      refresh();
    },
    /** Every engine answer comes by here: the log's state decides what Undo and a preview may do. @param {any} res */
    storeChanged(res) {
      if (!res?.nl) return;
      const was = stale();
      log = res.nl;
      if (pending && stale() !== was) renderPreview(); else refresh();
    },
    refresh,
    ready,
    ask, setAllow, apply: applyPending, discard: () => { clearPreview(); refresh(); }, undo, load, generate,
    /** What a script needs to see. */
    state: () => ({
      mode, source: usingModel() ? 'model' : 'recorded', live: { status: live.status, why: live.why }, told: modeOf(allow), allow: { ...allow },
      samples: samplesOf(canned, hooks.scenario()).map((s) => ({ id: s.id, kind: s.kind, text: s.text })),
      pending: pending ? { text: pending.text, cypher: pending.cypher, params: pending.params, check: pending.check, stale: stale() } : null,
      log: { logged: log.logged, writes: log.writes, undo: { ...log.undo } },
      shown: el.preview.hidden ? null : { ok: el.preview.dataset.ok, head: el.preview.querySelector('.ask-preview-head')?.textContent ?? '', statement: el.preview.querySelector('.stmt pre')?.textContent ?? '' },
      last,
    }),
  };
}
