# Step 1: HVAC calculations linked to thermal demand

> Turn the Thermal tab's heating and cooling demand into delivered energy, with system types
> and their efficiencies (COP, EER, boiler efficiency).

Read [the conventions](README.md#conventions-for-every-step) first.

## What exists

- `src/thermal.js`: `buildingHeatLoss(b, metrics, calc, { ach })` gives the heat loss
  coefficient H (W/K) of a building; `demand(H, climate)` gives heating and cooling demand in
  kWh/yr and per month from the site's degree days (`project.site.climate.summary`).
- `src/main.js`: `renderThermal()` draws the right panel's **Thermal** tab; `project.thermal`
  holds `{ ach }` (defaults in `DEFAULT_THERMAL`, merged in `normalise()`).
- The demand has no internal or solar gains, so heating is overstated and cooling understated.
  The Thermal tab says so.

## Goal

For each building, the user picks a heating system and a cooling system. The app converts
each building's heating and cooling demand into **delivered energy by energy carrier**
(electricity, natural gas, LPG, heating oil, biomass, district heat), annual and monthly, and
shows it on a new **Energy** tab. Step 2 multiplies these carriers by emission factors, and
step 3 offsets the electricity with PV, so the shape of the result matters as much as the UI.

## Before you start

Ask the user one question: should this step also add **internal and solar gains** to the
demand (a monthly gain-utilisation method, as in ISO 52016-1's monthly method or the earlier
ISO 13790), or leave the degree-day demand as it is? Gains change the delivered energy a lot,
especially cooling in offices. If yes, do it as a separate first commit in `src/thermal.js`, with
internal gains per use (W/m², cited) and solar gains through windows by orientation (window area
by orientation from `byOrientation`, monthly radiation from the climate summary, a g-value per
window assembly). Keep the degree-day path for comparison. If no, carry on and keep the
Thermal tab's note.

## Recommended design

### Data: `data/hvac/`

`systems.json` lists system types, each with an id, label, service (`heating`, `cooling` or
both), energy carrier, a seasonal efficiency and its source:

- heating: gas condensing boiler, gas non-condensing boiler, oil boiler, LPG boiler, biomass
  boiler, electric resistance (efficiency 1), air-source heat pump (SCOP), ground-source heat pump
  (SCOP), reverse-cycle split / VRF (SCOP), district heating (with a distribution factor);
- cooling: split / VRF (SEER), air-cooled chiller (SEER or IPLV-based seasonal EER),
  water-cooled chiller, evaporative cooler, district cooling, and "none".

Use seasonal values (SCOP, SEER, seasonal boiler efficiency on net or gross calorific value,
stated), not rated ones. Cite them: for example EN 14825 seasonal performance and the EU
ecodesign minimums, Australian MEPS (GEMS determinations) and NCC 2025 Section J for minimum
chiller and unitary efficiencies, or national calculation methods (NatHERS, SAP 10.2). Each value
must carry its reference. Add `schema.json`, `README.md`, and `tools/hvac_db.py check` with a test.

Also add per-system **distribution and emission efficiency** (or one combined "system
efficiency" factor, default 1) so ducted versus local systems can differ, and an optional
**auxiliary electricity** (fans and pumps) as a share of delivered heating or cooling or as
kWh/m²·yr, cited or left at 0 with a note.

### Calculation: `src/hvac.js`

Pure functions:

```js
/** Delivered energy of one building, kWh, by carrier and end use. */
deliveredEnergy(demand, systems, systemDb)
// demand: the result of thermal.js demand(H, climate) (heating, cooling, *Monthly)
// systems: { heating: "<id>", cooling: "<id>", overrides?: { heating?: {efficiency}, cooling?: {efficiency} } }
// returns {
//   byCarrier: { electricity: { annual, monthly[12] }, gas: {...}, ... },
//   byEndUse:  { heating: { carrier, annual, monthly[12], efficiency }, cooling: {...}, auxiliary: {...} },
//   complete: boolean   // false when a building has demand but no system
// }
sumDelivered(list)      // site total of several results, same shape
```

Delivered = demand / (seasonal efficiency × distribution efficiency). Keep monthly values,
because steps 2 and 3 work by month. Carriers are a fixed list exported from the module
(`CARRIERS`), with labels and units (kWh of delivered energy, on the calorific basis stated in the
data).

Consider, and list in the method notes if you include it, a simple climate correction of heat
pump SCOP from the site's design temperature or monthly mean temperature (e.g. a Carnot-fraction
model per month). Only include it with a cited method; otherwise use the seasonal value as is.

### Project model

Each building gets `systems: { heating: null, cooling: null }` (ids into `systems.json`),
defaulted in `newBuilding()` / `normalise()`. **＋ Add building** and **Duplicate** copy the
selected building's systems, as they copy assemblies. Add **Apply to all buildings**, as on the
Constructions tab. Pick sensible defaults for new projects (ask the user: for Australia an
air-source heat pump for heating and a split system for cooling is typical), but keep old
projects at `null` until the user chooses, so their results don't change silently.

Allow an efficiency override per building (the user types a SCOP or a boiler efficiency from a
product data sheet); show that it overrides the default.

### UI

- **Left panel, new Systems tab** after Constructions, with the building list at the top as on
  the Massing and Constructions tabs. Groups **Heating** and **Cooling**: a dropdown of system
  types (with their efficiency), the efficiency field, and under each the delivered energy of the
  selected building. Step 3 adds a PV group here.
- **Right panel, new Energy tab** after Thermal (add `"energy"` to `RIGHT_TABS`): KPI tiles for
  site delivered energy (MWh/yr and kWh/m² GFA) by end use, a table by carrier, the selected
  building's breakdown, and a monthly stacked chart of delivered energy by carrier. Method notes
  as on the Thermal tab, including that it inherits the Thermal tab's exclusions.
- The Thermal tab stays as it is (demand). Link the two: a line on the Thermal tab pointing to
  the Energy tab.

## Acceptance criteria

- Changing a building's heating system from a gas boiler (efficiency 0.9) to a heat pump
  (SCOP 3.5) moves its heating energy from gas to electricity and divides it by 3.5/0.9.
- With no climate, the Energy tab says what is missing, like the Thermal tab.
- A building with demand but no system is marked `+` (incomplete), and the site total too.
- Old projects open with no systems and the same Thermal results as before.
- CSV has delivered energy per building by end use and by carrier.

## Tests

- `tests/browser/hvac.test.js`: delivered energy for each kind of system against a hand
  calculation; monthly values sum to the annual; overrides; missing systems; `sumDelivered`.
- `tests/test_hvac_db.py`: `tools/hvac_db.py check` passes on the committed data and fails on a
  broken example (missing source, efficiency out of range).

## Hand-off to later steps

Step 2 needs `byCarrier` per building and for the site, monthly. Step 3 needs monthly electricity.
Step 5 needs the annual delivered energy by carrier. Document the result shape in the module's
JSDoc and keep it stable.

## Out of scope

Domestic hot water, lighting and plug loads (mention them as not included; they may be a later
step), hourly simulation, plant sizing.
