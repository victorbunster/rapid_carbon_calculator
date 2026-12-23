# Step 4: Embodied carbon of PV panels

> Count the panels, mounting and inverters in the embodied carbon, alongside the building
> elements.

Read [the conventions](README.md#conventions-for-every-step) first. Needs step 3.

## What exists

- Step 3's `pvGeneration(...)` gives, per building, the panel area per plane, kWp, and (add it
  if missing) the inverter size in kW AC (from kWp and a DC/AC ratio, default e.g. 1.2, stated
  as an assumption).
- `src/carbon.js`: `SLOTS` (the building elements), `buildingCarbon(b, metrics, calc)` → rows
  of `{ slot, area, perM2, kg, complete }` and totals. The **Embodied** tab in `src/main.js`
  (`renderCarbon()`) shows the site total, a bar per building and a table per element.
- The factor database (`data/carbon/`, `src/factors.js`, `tools/carbon_db.py`): declared units
  are `kg, t, m, m2, m3, unit` (enum in `data/carbon/schema.json`, `UNITS` in `src/factors.js`,
  and the Python checker). NABERS 2026.3 has **no** PV, mounting or inverter factors (its
  `Mechanical, electrical, and plumbing (MEP)` type doesn't cover them; check again in case a
  newer edition is loaded). `data/carbon/estimates.json` is where cited estimates for materials
  NABERS lacks go, rated `"Estimate"` and badged in the UI.

## Goal

The PV system from step 3 appears in each building's embodied carbon (A1–A3) as its own rows,
**PV modules**, **PV mounting** and **Inverters**, with their quantity, factor and kgCO2e. They
are included in the building and site totals, and can be shown with or without PV so users see
the building on its own too.

## Recommended design

### Factors

Add PV factors to `estimates.json`, each from a cited public source, with `data_quality.rating`
`"Estimate"` unless it is a product EPD:

- **Modules**, per m² of module (fits the existing `m2` unit) or per kWp. Look for: manufacturer
  EPDs registered with EPD International / EPD Australasia (several crystalline-silicon module
  makers publish them), IEA PVPS Task 12 life cycle inventories and their published GWP results,
  and peer-reviewed LCA reviews. State the technology (mono c-Si, PERC/TOPCon, thin film), the
  country of manufacture (it dominates the result, through the grid that made the silicon) and
  the year; these numbers fall quickly over time, so prefer recent ones.
- **Mounting**: aluminium rail and steel or aluminium frames, per m² of module for pitched-roof
  rails and for flat-roof ballasted or tilted frames. Could also be built bottom-up from the
  NABERS extruded aluminium and steel factors with a mass per m² (cite the mass).
- **Inverters**: per kW AC (a string inverter EPD, or the IEA PVPS inventory).

If you need a `kWp` or `kW` declared unit, add it in all three places (`schema.json`,
`src/factors.js` `UNITS`/`UNIT_LABELS`, `tools/carbon_db.py`) and to the factor library's unit
dropdown, and ask the user first. Per m² for modules and mounting plus `unit` for inverters with a
stated rating is the alternative that needs no new unit.

Let users choose the factor for each PV item from the library, like an assembly per slot: store
the factor ids in `b.pv.factors = { modules, mounting, inverter }`, defaulting to the estimates.
Users can then add an EPD for their actual product in the factor library and pick it.

### Calculation

Keep `buildingCarbon` focused on assemblies. Add `pvCarbon(pvResult, pvSettings, fdb)` (in
`src/pv.js` or a new `src/pvCarbon.js`) → rows `{ item, quantity, unit, factorId, perUnit, kg,
complete }`, and combine the two in the Embodied tab and the site totals. `complete` follows the
same `+` rule as assemblies.

Also record the replacement assumptions step 5 needs: service life of modules (e.g. 25–30 years)
and of inverters (e.g. 10–15 years), cited, stored with the PV item definitions.

### UI

- **Embodied tab**: a **PV** group in the selected building's element table (after the building
  elements, with a subtotal), PV in the per-building bar as a separate segment, and a toggle
  "Include PV" for the site and building totals (default on when PV is on). kgCO2e/m² GFA is
  shown both ways.
- **Systems tab, PV group**: under the inputs, the PV's embodied carbon and, using step 3's
  generation, a simple **carbon payback** (years to offset the PV's embodied carbon with the
  operational carbon it avoids at the site's grid factor). Label it as indicative.
- The factor library shows the new factors with the **estimate** badge.

## Acceptance criteria

- Turning PV on adds three rows with quantities equal to step 3's module area, mounting area and
  inverter kW, and adds their carbon to the building and site totals.
- "Include PV" off gives exactly the totals the app gave before this step.
- Replacing the module factor with a user-added EPD factor changes the result and survives
  save and reopen.
- `python tools/carbon_db.py check` passes with the new factors; CSV has PV carbon per building.

## Tests

- `tests/browser/pvcarbon.test.js`: quantities from a known PV result, unit conversions (per m²,
  per kWp, per unit), missing factor gives `complete: false`, the payback calculation.
- Extend the carbon factor test (or add one) so the new estimate entries are checked, including
  their references.

## Hand-off to later steps

Step 5 needs PV embodied carbon split by item and the service lives, for replacements (B4).

## Out of scope

Batteries, end-of-life recycling credits for panels (note them for step 5's module D), and
transport (A4).
