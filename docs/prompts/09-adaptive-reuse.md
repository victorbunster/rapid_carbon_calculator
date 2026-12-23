# Step 9: Adaptive reuse features

> Model existing buildings, the parts kept and the parts added, and count the carbon saved by
> keeping structure and envelope.

Read [the conventions](README.md#conventions-for-every-step) first. Needs step 5 (life cycle) for
demolition and whole-life comparison; the A1–A3 part can be done without it.

## What exists

- Buildings are parametric (`BUILDING_PARAMS` in `src/massing.js`): footprint, storeys, roof,
  podium with its own storeys and use. A building with a podium already has two parts with their
  own construction slots (`part: "podium"` in `SLOTS`, `src/carbon.js`).
- Each slot takes one assembly; carbon = area × kgCO2e/m² (A1–A3). Thermal uses the same slots'
  U-values. Step 5 adds A4–C and replacements by layer service life.

## Goal

The user marks what already exists and what is kept, refurbished, demolished or added. The app
counts carbon only for new work, shows the carbon **avoided** by keeping existing elements
compared with a new-build baseline, and uses the existing elements' (often poorer) U-values in
the thermal and energy results, unless they are upgraded.

## Before you start

Agree the reporting rules with the user, and cite them. Common practice (e.g. RICS *Whole life
carbon assessment*, 2nd edition, 2023, on retained elements; EN 15978) counts no A1–A3 for
retained elements, counts the new materials of refurbishment, counts demolition (C1) and disposal
of removed parts, and compares against a demolish-and-rebuild baseline that the user defines.
Settle: what the baseline is (the same massing rebuilt with the chosen new assemblies, by
default), whether demolition of removed parts sits in the reuse scheme's C1–C4 or in its A5, and
how the remaining life of retained elements affects B4.

## Recommended design

### Status per building and per element

- `b.status: "new" | "existing"` (default `"new"`, so old projects are unchanged).
- For an existing building, each slot gets an action: `retain`, `retain + upgrade`, `replace`,
  or `demolish` (the element is removed and not replaced, e.g. a roof taken off for new storeys).
  Store as `b.reuse = { <slotKey>: { action, existingAssembly, upgradeAssembly, retainedFraction } }`.
  - `existingAssembly`: what is there (for U-value and for the baseline's demolition mass);
    any library assembly, plus a few typical existing constructions to add to the library (e.g.
    uninsulated cavity brick, single glazing in timber or aluminium frames, uninsulated concrete
    roof), each cited or labelled as typical.
  - `upgradeAssembly`: the layers added (e.g. internal insulation and lining, secondary glazing);
    its carbon counts, and the element's U-value combines both (sum of R-values for opaque
    elements; for windows, the replacement or secondary-glazing assembly's U).
  - `retainedFraction` (default 1): for partly kept elements, e.g. 70 % of a façade kept.
- **Extensions**: new storeys on top of an existing building. The simplest model that fits the
  current massing: treat the podium as the existing part and the storeys above as new (an
  existing building with a "podium" of N storeys and a new tower above). Discuss with the user
  whether that is enough or whether a building needs a general stack of parts; the second is a
  larger change to `generateBuilding` and should be its own step if chosen.

### Calculation: `src/reuse.js`

```js
reuseCarbon(b, metrics, calc, lifecycleOpts)
// → { scheme: { rows, kg, byStage }, baseline: { rows, kg, byStage }, avoided: { kg, byStage }, complete }
```

- Scheme: retained elements 0 for A1–A3; upgrades and replacements at their assemblies' carbon;
  demolished and replaced parts' end-of-life from step 5's C1–C4 rates and the existing
  assembly's mass.
- Baseline: the same massing with new assemblies for every element (the building's chosen new
  assemblies, or the "replace" assembly), plus demolition of the whole existing building.
- Avoided = baseline − scheme, by stage, over step 5's study period (B6 differs too: the retained
  envelope may lose more heat; show it, as it can offset part of the saving).
- Thermal (`src/thermal.js`): a slot's U-value comes from its existing + upgrade layers when
  retained, so the Thermal, Energy and Life cycle tabs reflect the real envelope.

### UI

- **Massing tab**: a status switch per building (New / Existing). The viewer shows existing parts
  in a muted or hatched style, new parts in their use colours, and demolished parts as ghosted
  outlines if simple.
- **Constructions tab**, for an existing building: per element, the action, the existing
  assembly, and the upgrade or replacement assembly, with area, carbon and U as today.
- **Embodied** and **Life cycle** tabs: scheme versus baseline (a pair of bars, and a KPI tile
  "carbon avoided by reuse"), with a short note of the rules used.

## Acceptance criteria

- A project with only new buildings gives exactly the same results as before.
- An existing building with every element retained has zero A1–A3 and an avoided carbon equal to
  the baseline's A1–A3 plus its demolition, less the scheme's.
- Upgrading a retained wall lowers its U-value and the heating demand, and adds the upgrade's
  carbon.
- Saved and reopened projects keep statuses and actions; **Reset** clears them.

## Tests

- `tests/browser/reuse.test.js`: each action on a single slot against a hand calculation;
  retained fraction; combined U of existing + upgrade; baseline and avoided totals; a new-only
  project unchanged.

## Out of scope

Surveying existing buildings from drawings or scans, structural assessment, and carbon of the
existing building's past (its original construction is sunk and not counted).
