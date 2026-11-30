# Example 03 offers its published model by default, and the recordings answer until the visitor loads it

Status: accepted · Decided: 2026-11-30 (03's D12) · Scope: example 03 · Amends ADR-0024 (its default mode)

ADR-0024 made the recorded replies the default "until it is published", and left the default after
that as a decision to take then. The weights are now published: a repository on the Hugging Face
Hub, pinned in `web/nl-model.js` `PUBLISHED_MODEL` at a commit, with the hashes of the chat config
and the tokenizer that WebLLM checks on every load (L2).

**`live` is the default.** The block offers the model with a button that states what it costs,
about 295 MB once: 290 MB of weights from the Hub and the 6 MB WebGPU library. Nothing is fetched
until the visitor presses it, which is the rule ADR-0017 set for the embedding model.

**Until it is loaded, the recordings answer.** The sample requests are answered from
`data/nl-canned.json` while the model is only offered, while it cannot run (no WebGPU with 16-bit
shaders: L3) and after a load that failed. The block therefore works at once in any browser, as it
did under ADR-0024. Asking waits only while the model is loading. A request that is no sample says
that the model is not loaded yet and points to the button.

**`?test=1` means `canned`,** as before: the regression run's page fetches nothing and offers no
download. `?nl=canned` replays the recordings and offers nothing else, and `?nl=off` removes the
block.

**The recordings are made from the published weights** (`node harness/nl-record.mjs --published`).
That run is also the check that a visitor's browser can load them: the Hub's URL under the page's
CSP, the two hashes, and the base model's library (L4). It is by hand, online and on a GPU.

## Considered options

- **`canned` stays the default, with the model behind `?nl=live`.** A visitor would not find the
  model, which is what the example is there to show.
- **`live` with asking blocked until the model is loaded,** which is how ADR-0024 built `live`. A
  visitor who cannot run the model, or will not fetch 295 MB, would get nothing where the page
  used to answer.
- **Loading the model without being asked.** 295 MB on a page whose scripted conversations need
  9 MB.
- **Serving the weights from the Pages site.** They may be redistributed (Apache-2.0), but 290 MB
  is over a quarter of the 1 GB a published site may hold, and every retrained model would add
  as much to the repository or to its build. The Hub serves files of this size with the
  cross-origin headers a browser needs.

## Consequences

- The deployed page reaches `huggingface.co` and `*.hf.co` for the weights and
  `raw.githubusercontent.com` for the library, and only after Load. All three were already in
  `site.json` `connect`, for the embedding model and for development.
- What a visitor loads cannot change under the page: the URL names a commit. A new model means a
  new commit, `PUBLISHED_MODEL`'s size and hashes, and the samples recorded again.
- If the repository on the Hub is moved or deleted, Load fails, the page says so, and the
  recordings go on answering.
- The regression run cannot load a model. `browser.txt` covers the offer, with a stand-in adapter
  and nothing loaded, and both fallbacks. A real load is
  `node harness/nl-record.mjs --published --smoke`.
