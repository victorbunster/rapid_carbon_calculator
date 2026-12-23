# Step 5: Life cycle carbon visualisations

> Embodied and operational carbon over the building's life, by stage (A1–A3 and beyond) and
> over time.

Read [the conventions](README.md#conventions-for-every-step) first. Needs steps 1–4.

## What exists

- Embodied A1–A3 per building and element (`src/carbon.js`, the Embodied tab), plus PV items
  (step 4) with service lives.
- Operational carbon B6 per building per year (step 2), after PV (step 3), and possibly future
  grid factors in `data/energy/` (step 2).
- Assemblies (`data/assemblies/`, `src/assemblies.js`): layers linked to factors, with mass per
  m² per layer from `calcAssembly`. There is no service life on assemblies or layers yet
  (`data/assemblies/schema.json`).
- Charts are hand-drawn SVG in `src/main.js` (`monthlyChart`, the per-building bars).

## Goal

A whole-life carbon view, following the EN 15978 modules: product A1–A3, transport A4,
construction A5, replacement B4 (and optionally B1–B5 others), operational energy B6, end of life
C1–C4, and benefits beyond the system boundary D (reported separately, never added to the total).
Two main charts: carbon **by stage** (stacked bars per building and for the site) and carbon
**over time** (cumulative, with the upfront embodied carbon at year 0, replacements as steps, and
operational carbon as a slope), over a reference study period the user sets.

## Before you start

Read the `dataviz` skill. Then confirm with the user which modules to include beyond A1–A3, B4
and B6, and the default reference study period (60 years is common in Australian and UK
practice, 50 in EN 15978 examples). Say which defaults you propose for A4, A5 and C1–C4 and where
they come from.

## Recommended design

### Data and defaults

- **Service lives**: add an optional `service_life` (years) to assembly layers, or a table of
  service lives by material family (keyed like `family()` in `src/sectionDiagram.js`) in a new
  `data/lifecycle/` file, with sources (e.g. RICS *Whole life carbon assessment for the built
  environment*, 2nd edition, 2023, its component life tables; BS 7543; or manufacturer data).
  A layer's own value overrides the family default. Structure lasts the study period.
- **A4, A5, C1–C4**: default rates from a cited source (RICS 2nd edition gives default transport
  distances by material origin and A5 and end-of-life defaults; or NABERS / Green Star guidance
  in Australia). Keep them simple: kgCO2e per kg of material, or a percentage of A1–A3 where the
  source does that. Store them in `data/lifecycle/` with `schema.json`, `README.md` and a
  `tools/lifecycle_db.py check`.
- **D**: optional, from recycling rates by material family; report apart.
- **Grid decarbonisation**: if step 2 stored a trajectory, offer "constant today's factor"
  (default) or the trajectory, for B6 over time.

### Calculation: `src/lifecycle.js`

```js
lifeCycle({ buildings: [{ carbon, pvCarbon, operational, ... }], period, options, lifecycleDb })
// → { stages: { A1A3, A4, A5, B4, B6, C1C4, D }, byBuilding: [...], timeline: [{ year, cumulative, byStage }], perGfa, complete }
```

- B4 replacements: for each layer (and PV item) with a service life shorter than the period,
  the number of replacements = ceil(period / life) − 1, each costing its A1–A3 (plus A4, A5 and
  C for the replaced part, as the source says). Don't count a replacement in the last years if
  the source says to skip partial lives; state the rule.
- B6 per year: operational carbon of that year's factor.
- Mass per element comes from `calcAssembly` (per m²) × the element's area; keep it from the
  existing carbon rows so the numbers match the Embodied tab.
- `complete` follows the `+` rule: missing factors, missing service lives (use the default and
  flag it), missing systems.

### Project model

`project.lifecycle = { period: 60, modules: { A4: true, A5: true, B4: true, B6: true, C: true, D: false }, grid: "constant" }`,
defaults in `normalise()`, cleared by **Reset**.

### UI

- **Right panel, new Life cycle tab** (add to `RIGHT_TABS`): settings at the top (study period,
  modules, grid), KPI tiles (whole-life tCO2e, kgCO2e/m² GFA, the share that is upfront A1–A5,
  and the year operational carbon overtakes embodied), the stacked chart by stage (site, and per
  building), and the cumulative chart over time. Use one colour per stage, consistent with the
  Embodied and Energy tabs; module D in a hatched or outlined style below zero.
- Hover gives values; each chart has a short note of what it includes.
- The selected building's table by stage and element.
- CSV export: a second file, or extra columns, with carbon by stage per building, and the
  timeline.

## Acceptance criteria

- With only A1–A3 and B6 on and a constant grid, the whole-life total equals A1–A3 + period × the
  annual operational carbon, matching the Embodied and Energy tabs.
- A layer with a 30-year life over 60 years gives one replacement; over 61 years, two (or the
  rule you documented).
- The PV's inverter is replaced at its service life.
- Old projects open with the default settings and correct results.

## Tests

- `tests/browser/lifecycle.test.js`: the replacement rule at the edges, each module against a
  hand calculation, the timeline's last cumulative value equals the stage sum, module D kept out
  of the total, constant versus trajectory grid.
- `tests/test_lifecycle_db.py` for the new data.

## Hand-off to later steps

Step 9 (adaptive reuse) and step 10 (comparison) use `lifeCycle(...)` as the single source of
whole-life results. Keep its inputs plain data so it can run for a saved design option without
the UI.

## Out of scope

Refrigerant leakage (B1), maintenance (B2), water (B7), carbon of HVAC equipment (unless the
user asks; NABERS has some MEP factors), and dynamic or biogenic carbon accounting methods beyond
reporting stored biogenic carbon, which `calcAssembly` already gives.
