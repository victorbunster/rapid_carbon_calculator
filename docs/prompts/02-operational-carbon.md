# Step 2: Carbon from energy use and the local energy mix

> Operational carbon from delivered energy and the emission factors of the site's grid and
> fuels, chosen from the site location.

Read [the conventions](README.md#conventions-for-every-step) first. Needs step 1.

## What exists

- Step 1's `src/hvac.js`: delivered energy per building and for the site, by carrier
  (`byCarrier.electricity`, `byCarrier.gas`, …), annual and monthly, in kWh.
- The site's location in `project.site`: `latitude`, `longitude`, and `place` with the GeoNames
  country code and region (admin1). See `src/location/location.js` (`siteLocation(site)`) and the
  `sitelocationchange` event on `window`.
- The Energy tab (step 1) on the right panel.

## Goal

Operational carbon (stage B6 in EN 15978) in kgCO2e/yr per building and for the site, from
delivered energy × the emission factor of each carrier at the site. Electricity uses the grid of
the site's country, or of its state or region where the grid differs within a country (Australia's
NEM regions and WA's SWIS, for example). The factors are chosen automatically from the location,
and the user can override them.

## Recommended design

### Data: `data/energy/`

- `electricity.json`: grid emission factors by country (ISO 3166-1 alpha-2) and, where useful,
  by region (ISO 3166-2 or the GeoNames admin1 code, mapped explicitly). Each entry: kgCO2e/kWh,
  the year, the scope it covers (scope 2 only, or scope 2 + 3, i.e. including transmission and
  upstream losses), and the source.
  - Australia, by state and territory: the National Greenhouse Accounts (NGA) Factors from the
    Department of Climate Change, Energy, the Environment and Water, latest edition, scope 2 and
    scope 3 factors for electricity.
  - Other countries: a dataset whose licence allows redistribution, for example Ember's
    electricity data (CC BY 4.0), also published by Our World in Data. Don't use IEA emission
    factors unless their licence is checked and allows it.
  - Record which basis each source uses (generation-based or consumption-based, location-based)
    and keep it consistent where you can; the README says where it isn't.
- `fuels.json`: factors per kWh of delivered fuel for natural gas, LPG, heating oil, biomass
  (state how biogenic CO2 is treated) and district heat/cooling (a placeholder the user must set,
  since it depends on the network), with scope 1 and scope 3 parts. NGA for Australia; for other
  countries a cited source (e.g. the UK government's GHG conversion factors, or IPCC 2006
  default emission factors converted to kWh, stated on which calorific basis). Match the
  calorific basis of the efficiencies in `data/hvac/` (step 1); convert if needed and say so.
- Optional, for step 5: projected future grid factors (a decarbonisation trajectory) by country
  or region, with source and scenario named, for example AEMO's Integrated System Plan for
  Australia. Store them now if a good source is found; step 5 uses them.
- `schema.json`, `README.md` with licence and attribution text, `tools/energy_db.py check`, and
  a test. Credit Ember / NGA in the UI wherever the factors are shown, as GeoNames and Open-Meteo
  are credited.

### Calculation: `src/operational.js`

```js
/** The factor set for a site: { electricity: {value, year, scope, source, region}, gas: {...}, ... }. */
factorsForSite(site, energyDb)          // region match first, then country, then a world average flagged as fallback
/** kgCO2e by carrier and end use, annual and monthly, for a deliveredEnergy() result. */
operationalCarbon(delivered, factors)   // { byCarrier, byEndUse, kg, monthly[12], complete }
```

Report scope 2 (or 1) and scope 3 parts separately and in total, so users can match the
reporting rule they follow. Let the project choose which total is the headline (default: scope
2 + 3, ask the user).

### Project model

`project.energy = { factors: { <carrier>: { value, note } | null } }`: overrides only. `null`
means "use the site's default", so changing the location updates the factors unless overridden.
Defaults in `normalise()`, cleared by **Reset**.

### UI

- On the Energy tab: KPI tiles for operational carbon (tCO2e/yr and kgCO2e/m² GFA·yr), the factor
  used for each carrier with its region, year and source (and a "change" control that opens a
  small form to override it), carbon by carrier and by end use, and per month.
- On the Site tab: a short line under the climate saying which grid the site is on and its
  factor, linking to the Energy tab.
- When the location has no regional or national factor, show the fallback clearly and ask the
  user to enter one.

## Acceptance criteria

- Moving the Melbourne example to Sydney, Hobart or Perth changes the electricity factor to that
  state's NGA value, and the operational carbon with it. A site in another country uses that
  country's factor.
- An override survives saving and reopening the project; clearing it brings back the default.
- A building with gas heating shows gas carbon; switching to a heat pump moves it to electricity.
- CSV has operational carbon per building by carrier, and the factors used.

## Tests

- `tests/browser/operational.test.js`: region and country matching (including a region code that
  isn't in the data, and a country that isn't), the fallback, overrides, scope split, a hand
  calculation for a two-carrier building.
- `tests/test_energy_db.py`: the checker on the committed data and on broken examples; every
  Australian state and territory has an electricity factor.

## Hand-off to later steps

Step 3 subtracts PV from electricity before this calculation, by month. Step 5 needs annual
operational carbon and, if stored, the future grid factors. Keep `operationalCarbon` usable with
a different factor set per year.

## Out of scope

Market-based factors (green power contracts, RECs), hourly or marginal factors, and
refrigerant leakage (B1), which may be a later step; say so in the method notes.
