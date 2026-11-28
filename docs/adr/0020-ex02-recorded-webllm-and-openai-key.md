# Example 02's models: recorded answers by default, WebLLM with a focused prompt, OpenAI with the visitor's key

Status: accepted · Decided: 2026-11-26 (02's D5, D17, D21, D26, D33; O1–O6, W1–W5) · Scope: example 02 · Supersedes ADR-0012

ADR-0012 gave example 02 one model, WebLLM (Qwen3.5 2B or 4B) on WebGPU. Without WebGPU the page
fell back to the source app's canned queries. That fallback is gone with the port (ADR-0019). The
companies ontology's grounded prompt is about 21,000 tokens, far past the 8k context the in-browser
models get (D16). And a canned query is not something a model wrote, so it showed nothing about
grounding. Three providers replace that design. They sit behind one request shape
(`web/providers.js`), and each answers both prompts.

- **Recorded, the default, and the mode of every offline run and of CI.** gpt-6.2-sol's real
  replies to the schema-only and full grounded prompts for each of the 43 questions
  (`data/recorded/gpt-6.2-sol.json`, D21). They were made by `harness/llm-eval.mjs --record` with
  strict Structured Outputs (O1, O2). The recording is keyed by the sha256 of each prompt and each
  question's text, so a changed prompt or wording fails the run instead of replaying a stale answer.
  **It answers known questions only.** A typed question that is not one of the 43 disables Ask, and
  the page says why. Inventing an answer the model never gave would defeat the point.
- **In your browser: WebLLM 0.2.89, Qwen3.5 2B or 4B on WebGPU** (D5, as ADR-0012 chose them: both
  Apache-2.0, weights and model libraries fetched at pinned revisions and checked against SRI hashes,
  W3). These models get the **focused** prompt, the structure plus the meaning of the elements
  retrieval selects (D17, ADR-0021), at about 5,000 to 6,000 tokens. Without WebGPU with 16-bit
  shaders, and under `?test=1`, the provider shows as unavailable with the reason. The recorded
  answers stay available. They were evaluated on the 43 questions on 2026-11-27: 2B got 6 and 4B got
  24 with the focused prompt, measured again after that day's revision of retrieval (5 and 25
  before it; README, "What the evaluation showed").
- **OpenAI, called from the page with a key the visitor pastes** (built: D33). A plain `fetch` to
  `https://api.openai.com/v1/chat/completions`, with the full grounded prompt by default and the
  focused one by a switch. The key:
  - goes in a password field (`autocomplete="off"`) and is held in one variable in
    `web/page-providers.js`'s closure. A browser's password manager may still offer to save a
    password field, whatever `autocomplete` says, and the page cannot stop that: the limits dialog
    and the README tell the visitor to decline. (A text field masked with CSS would avoid the
    offer, but not every browser masks it, and showing a key is worse.);
  - is never written to `localStorage`, `sessionStorage`, IndexedDB, the Cache API, a URL or a log;
  - is gone on reload, and has a **Forget key** button;
  - is checked against `/v1/models` before the first request, because a wrong key on the chat
    endpoint fails like a network error (O4);
  - is never echoed: every provider error message passes through `redactKey`, which removes the key
    itself first, and a bad-key message is replaced by fixed text (O5);
  - goes to `api.openai.com` only: the requests follow no redirect (`redirect: 'error'`).

  `https://api.openai.com` is the only new origin in the CSP's `connect-src` and in `site.json`
  `connect`. `harness/openai.mjs` checks all of this offline in `run.sh`, against a local stand-in for
  the API with a fake key (`openai.txt`), and once by hand against the real API (`--live`, O6).

**What the page can and cannot protect.** OpenAI's own guidance is never to deploy an API key in
client-side code such as a browser. Its keys are meant for servers. The page cannot protect the key
from:
- anything else running in its origin: the origin `johnymontana.github.io` is shared with every
  other Pages site of the account (01's NOTES);
- browser extensions;
- a compromised script shipped with the page;
- the visitor's own devtools.

The key travels in an `Authorization` header from the visitor's browser straight to OpenAI. The page
can only keep it out of storage and logs, send it nowhere else, and say so beside the field: what
is sent (the question and the prompt, never data from the store), that calls are billed to the key,
and to use a project key with a spend limit and revoke it afterwards. A visitor who does not accept
that uses the recorded answers.

**No backend of ours, so ADR-0002 stands.** A proxy would hold the key properly, but it would be the
server ADR-0002 rules out. The page talks only to public hosts named in `site.json` `connect`.

## Considered options

- **Keep a canned fallback.** Rejected: it shows a query nobody wrote for the question.
- **Record the in-browser model instead.** Its output depends on the GPU and driver (W4), so a
  recording would claim more than it shows. A hosted model's recording is one real run, dated, with
  its usage.
- **A proxy for the key.** Rejected by ADR-0002.
- **Store the key "for convenience".** Rejected: the shared origin makes any storage readable by
  other sites of the account.
- **The full grounded prompt for the in-browser models.** It does not fit an 8k context (D16).

## Consequences

- `run.sh` and CI never call a model. The browser section asks all 43 questions with
  `?test=1` and the recorded provider, and compares every answer with the Node harness's
  (`browser.txt`).
- After the ontology document, `web/prompts.js`, `data/companies.schema.json` or a question changes,
  the recording is re-made by hand (AGENTS.md, "Example 02's vectors and recorded answers"). This
  needs `OPENAI_API_KEY`, and answers already in `.cache/ex02/llm/` cost nothing.
- The evaluation's numbers (`data/eval/`) are evidence of four hosted models and, from the page's own
  harness, of the two in-browser ones. The two kinds are not the same task: the in-browser models get
  the focused prompt only. The README says so.
- WebLLM's cache names remain the documented exception to ADR-0003 (W1).
