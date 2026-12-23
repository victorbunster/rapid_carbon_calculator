# Implementation prompts for the roadmap

One prompt per item of the [roadmap](../../README.md#roadmap). Each is written for a coding
agent (or a person) starting cold: it says what exists, what to build, where it goes, how to
check it and what the next steps will need from it. Run them roughly in order. Steps 1–5 build
on each other, and steps 6–10 can run in any order once step 5 is done.

| # | Prompt | Depends on | Adds |
|---|--------|------------|------|
| 1 | [HVAC and delivered energy](01-hvac-delivered-energy.md) | Thermal tab | `src/hvac.js`, `data/hvac/`, Systems tab (left), Energy tab (right) |
| 2 | [Operational carbon from the local energy mix](02-operational-carbon.md) | 1 | `src/operational.js`, `data/energy/` |
| 3 | [On-site PV generation](03-pv-generation.md) | 1, 2 | `src/solar.js`, `src/pv.js`, per-plane roof areas |
| 4 | [Embodied carbon of PV](04-pv-embodied-carbon.md) | 3 | PV factors, PV rows in the Embodied tab |
| 5 | [Life cycle carbon visualisations](05-life-cycle-carbon.md) | 1–4 | `src/lifecycle.js`, Life cycle tab |
| 6 | [Global embodied carbon data](06-global-carbon-data.md) | — (5 helps) | regional factor sets, material equivalences |
| 7 | [Better assembly diagrams](07-assembly-diagrams.md) | — | a reworked `src/sectionDiagram.js` |
| 8 | [Custom windows and internal partitions](08-windows-partitions.md) | 1 helps | windows per façade, partitions |
| 9 | [Adaptive reuse](09-adaptive-reuse.md) | 5 | existing / retained / new elements, carbon saved |
| 10 | [Comparative analysis](10-comparative-analysis.md) | 5 | design options, Compare tab |

To use one, start a session on a new branch from `main` and give it the prompt, for example:

> Read `docs/prompts/README.md` and `docs/prompts/01-hvac-delivered-energy.md`, then implement step 1.

## Conventions for every step

Read these before any prompt; the prompts don't repeat them.

**Read first.** The root [README.md](../../README.md) (what the app does and how it calculates),
then the modules the prompt names. Follow the patterns already there rather than inventing new
ones.

**No build step, no Node.js.** The app is plain ES modules loaded by `index.html` through an
import map, served as static files. Don't add npm, bundlers, TypeScript or frameworks. Vendor a
library only if there is no reasonable way without it, and ask first.

**Must run on GitHub Pages.** The published app is static files under
`victorbunster.github.io/rapid_carbon_calculator/`, built by `tools/build_site.py`. No server,
no backend, no secrets: everything runs in the browser, and `tools/serve.py` is only a local
convenience. So:
- load data relative to the module (`new URL("../data/…", import.meta.url)`), never from a
  root-absolute path like `/data/…`;
- call an external service from the browser only if it allows cross-origin requests (Open-Meteo
  does; PVGIS does not) and needs no secret key; a key can't be hidden in a static site;
- everything in `data/` is published, so commit only data whose licence allows public
  redistribution;
- large datasets are pre-processed at build time into split JSON files, as the place index is;
- browser storage is small: `localStorage` holds about 5 MB per origin, and every Pages project
  under `victorbunster.github.io` shares that origin. Keep big things in the saved project
  `.json` or in IndexedDB.

Check a feature with `python tools/build_site.py _site` and the `static-site` preview server, not
only with `tools/serve.py`.

**Pure calculations apart from the UI.** As in `src/thermal.js` and `src/carbon.js`: a module of
pure functions (no DOM, no globals) holds the method and its constants, with JSDoc and a header
comment that states the formulas. `src/main.js` (or a panel module) renders it. This keeps the
method testable in the browser test harness.

**Data as JSON with a schema and a checker.** Follow `data/carbon/` and `data/assemblies/`: an
`index.json` manifest, a `schema.json`, a `README.md` that explains sources, units and licence,
and a `custom.json` for user additions where it makes sense. Add a Python loader with a `check`
command in `tools/` (like `tools/carbon_db.py` and `tools/assembly_db.py`) and a unit test that
runs it on the committed files.

**Cite every number.** Default values (efficiencies, emission factors, service lives, densities)
come from a named public source, cited in the data file next to the value (document, table,
edition, year). Where no source exists, mark the value as an estimate, as `estimates.json` does,
and say so in the UI. Never make up a value to fill a gap. Check that a dataset's licence allows
it to be committed to a public repository before adding it; if unsure, ask the user.

**Projects stay compatible.** New project fields get defaults in `normalise()` in `src/main.js`, so
projects saved earlier (and `docs/example-project.json`) open unchanged. **Reset** must restore
the new fields to their defaults. Saved JSON stays readable: no derived results in it, only inputs
(the climate summary is the one cached exception).

**UI patterns.** Folding groups (`foldGroup`), the left tabs (Site, Massing, Constructions) and
right tabs (`RIGHT_TABS` in `src/main.js`; the remembered tab falls back to `area` if unknown).
KPI tiles (`kpi(...)`), `table.metrics`, the `+` marker for an incomplete total, notes that state
what is and isn't included, and hand-drawn SVG charts like `monthlyChart`. Use the CSS variables
in `src/style.css`. If you add a chart, read the `dataviz` skill first. Every new result says its
method in one short list, as the Thermal tab does.

**Exports.** Add the new results to the metrics CSV (`metricsCsv()`), one column per quantity
with its unit in the header.

**Tests.**
- Python: `python -m unittest discover -s tests` must pass (the Pages workflow runs it).
- Browser: add a `tests/browser/<topic>.test.js` for each new pure module, register it in
  `tests/browser/index.html`, and run it at http://localhost:8173/tests/browser/ (title ends in
  PASS). Check formulas against a hand calculation written in the test.
- Run the app with the `rapid-carbon-calculator` preview server (`.claude/launch.json`), open
  `docs/example-project.json`, and check the new feature with the Melbourne example and with a
  site in another hemisphere. Check the console has no errors. Take a screenshot of the result.

**Documentation.** Update the root README in the same change: the feature list at the top, the
section that explains the method (formulas, defaults, what's not included), the layout tables,
**Code layout**, **Tests**, **Licence** (for new data), and remove or reword the roadmap item.
Write as the README does: short sentences, plain words, units given.

**Git.** One branch per step, named `feature/<short-name>`. Commit in coherent pieces with
imperative messages like the history (`Add degree-day thermal demand on a new Thermal tab in the
right panel`). Don't push or open a pull request unless the user asks.

**When to stop and ask.** If a prompt's recommended design doesn't fit what you find in the code,
or a choice would change saved projects, the method or which data is redistributed, say what you
found and ask before going on.
