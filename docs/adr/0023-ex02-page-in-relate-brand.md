# Example 02's page follows Relate's brand

Status: accepted · Decided: 2026-11-26 (02's D28, D29) · Scope: example 02 · Extends ADR-0015

ADR-0015 put example 03 in the Relate brand kit v1.0 and drew its graph with NVL. Example 02's page
was the port's plain console, but it is a Relate example on the same site, beside 03 and the site
index, which already use the kit. The repository owner asked for 02 to follow it too.

**Example 02 now follows the kit as 03 does** (03's D9):
- the colours navy, cyan, lime, blue and forest, declared in `web/style.css` (`build.mjs` checks
  them against the kit's `relate-colors.json`);
- Public Sans and IBM Plex Mono, shipped from their fontsource packages with the SIL OFL 1.1;
- the logo, favicon and mascot, copied unmodified into `data/brand/` and shipped under
  `assets/relate-brand-1.0/`;
- dark and light themes that follow the system, with a toggle (`ex02.theme`).

**NVL still draws the graph** (ADR-0015's other half), now the ontology in the Ontology view
(D28). There is one difference from 03. Here NVL draws the document's model, so each node type takes
its colour and position from the document's own `extensions.display`, not from the brand palette.
Those colours include navy, which would vanish on a navy background, so the picture sits on a light
stage in both themes.

## Consequences

- The logo, favicon and mascot are Relate's trademarks, not under this repository's licence. They
  are used as `data/brand/README.txt` says: never retyped or recoloured. `THIRD_PARTY.md` and
  `site.json` `credits` record them and the typefaces.
- A change to the kit is copied into both examples' `data/brand/` with a new
  `assets/relate-brand-<version>/`.
