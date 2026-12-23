# Step 10: Comparative analysis

> Save design options and compare their areas, embodied carbon, thermal demand and life cycle
> carbon side by side.

Read [the conventions](README.md#conventions-for-every-step) first. Best after step 5, so the
comparison includes whole-life carbon; it works with whatever results exist.

## What exists

- One project in `state.project` (`src/main.js`): `{ version, site, thermal, buildings }` plus
  whatever steps 1–9 added (`energy`, `lifecycle`, per-building `systems`, `pv`, `reuse`, …). It
  is saved in `localStorage` (`rcc.project.v1`) and as a `.json` file.
- Results need the geometry: `generateBuilding` runs the Chili3D kernel for each building
  (`rebuild`, `rebuildAll`; objects freed per `Arena`). Metrics, carbon, thermal and later results
  derive from those metrics. Rebuilding every building of an option takes time and kernel memory.
- Results tabs: Area, Embodied, Thermal, and from earlier steps Energy and Life cycle.

## Goal

The user saves the current scheme as a named **option**, keeps changing the design, saves more
options, switches between them, and sees them compared side by side: key metrics in a table,
and charts of embodied, operational and whole-life carbon, with the differences from a chosen
reference option.

## Recommended design

### Project model

```js
project.options = [
  { id, name, note, created, design: { buildings, thermal, energy, lifecycle, ... }, summary: { ...results at save time } },
];
project.activeOption = "<id>" | null;
```

- `design` is a deep copy of everything that defines the scheme. Decide with the user what is
  shared by all options and what each option owns. Recommended: the **site** (location, climate,
  north, size) and the factor and assembly libraries are shared; buildings and the settings of
  steps 1–9 belong to the option. Write the list down in `src/options.js`.
- `summary` caches the comparison numbers at save time (GFA, plot ratio, A1–A3, heating and
  cooling demand, delivered energy, operational carbon, whole-life carbon, completeness), so the
  Compare tab can show every option without rebuilding geometry. Mark a summary **stale** when
  something shared changes (site climate, a factor or assembly an option uses, the code's
  calculation version), and offer "Recalculate all", which rebuilds options one at a time,
  freeing each option's kernel objects before the next.
- Old projects open with no options: the current scheme is the working design.
- File format: options travel in the saved `.json`; check the size stays reasonable with ten
  options of ten buildings.
- Browser storage: the project is autosaved in `localStorage`, which holds about 5 MB per origin,
  and on GitHub Pages every project under `victorbunster.github.io` shares it (the climate cache
  already uses about 0.5 MB). Measure the saved size with ten options; if it can come near the
  limit, keep options in IndexedDB, catch the quota error, and tell the user to save the `.json`.

### Behaviour

- **Save as option…** (top bar or Compare tab): name and note. **Update option** overwrites the
  active option with the working design; switching options with unsaved changes asks first.
- **Switch** loads an option's design into the working state and rebuilds.
- **Duplicate**, **Rename**, **Delete** (with confirmation), and **Set as reference**.

### Calculation: `src/options.js`

Pure functions: `snapshot(project)` → design, `apply(project, design)` → project,
`summarise(project, results)` → summary, `compare(options, referenceId)` → rows with absolute
values and differences (absolute and %) from the reference, and the "best" per metric where
lower is better.

### UI

- **Right panel, new Compare tab** (add to `RIGHT_TABS`): a table with one column per option and
  one row per metric, the reference column marked, differences shown under each value and
  coloured better or worse; stale and incomplete values marked (`+` for incomplete, a stale icon
  with "Recalculate").
- Charts: grouped bars of A1–A3, B6 over the study period and whole-life carbon per option
  (stacked by stage if step 5 is done), and kgCO2e/m² GFA per option. Read the `dataviz` skill
  first; one colour per stage, consistent with the other tabs; options on the category axis.
- A small option switcher at the top of the left panel, showing which option is active.
- Export: a comparison CSV (one row per option, the same metric columns as the table).

## Acceptance criteria

- Save the example project as "Option A", change the office tower to CLT and lower it, save as
  "Option B": the Compare tab shows both with the right differences, without rebuilding A.
- Switching to A restores its buildings exactly; switching back to B too.
- Changing the site location marks both summaries stale; "Recalculate all" refreshes them and
  the kernel memory doesn't grow across repeated recalculations (check with the browser's
  memory tools or by repeating it twenty times).
- Old projects and the example project open unchanged with no options.

## Tests

- `tests/browser/options.test.js`: snapshot and apply round-trip, shared versus owned fields,
  compare with a reference (differences and best), stale detection.
- A test that a project with options saves and loads through `normalise()`.

## Out of scope

Automatic option generation or optimisation (parametric sweeps), comparing projects on different
sites, and cost.
