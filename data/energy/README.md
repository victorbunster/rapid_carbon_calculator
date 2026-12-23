# Energy emission factor database

Plain JSON, read by the browser with `fetch` and by Python with the standard library, like
`data/carbon/` and `data/hvac/`. The app's **Energy** tab multiplies each building's delivered
energy by carrier (electricity, natural gas, LPG, heating oil, biomass, district heat and
cooling) by the factor for the site, to get operational carbon (EN 15978 stage B6).

```
index.json        manifest: the source files in load order
schema.json       JSON Schema for every source file (VS Code uses it to check edits and autocomplete)
custom.json       your own factors: edit this one (it loads first, so it wins)
nga-2026.json     Australia: NGA Factors 2026, electricity by state and territory, fuels
ember.json        electricity for 209 countries and the world average: Ember (generated)
uk-ghg-2026.json  world defaults for fuels: UK government conversion factors 2026
```

Check the files with:

```powershell
python tools/energy_db.py check
python tools/energy_db.py list AU
```

## How the app picks a factor

The site's location gives its country (ISO 3166-1 alpha-2) and region (the GeoNames admin1
code, e.g. `07` for Victoria). For each carrier the app takes the first match of:

1. a factor for the region (`country` and `region`),
2. a factor for the country (`country`, no `region`),
3. a world default (neither).

Within each step, the file listed first in `index.json` wins. So `custom.json` overrides
everything for the same area, and NGA's Australia-wide factor wins over Ember's for Australia.
A project can override any carrier on the Energy tab. That value is stored in the project and
counted in full, whatever scopes it covers.

Electricity at the world level is a fallback: the app warns and asks for the local grid's
factor. Fuels at the world level use the UK factors below as a reasonable default. There is no
factor for district heat or cooling: they depend on the network, so the user enters one.

## Sources

| File | Covers | Basis | Licence |
| --- | --- | --- | --- |
| `nga-2026.json` | Grid electricity in each Australian state and territory, and nationally; natural gas by state; LPG, heating oil and wood | Location-based; scope 2 (or 1) and scope 3 apart | CC BY 4.0 |
| `ember.json` | Grid electricity in 209 countries and the world, latest year with data (2022–2025) | Life-cycle intensity of generation; one combined value | CC BY 4.0 |
| `uk-ghg-2026.json` | Natural gas, LPG, heating oil and wood pellets anywhere without a national factor | Scope 1 and well-to-tank scope 3 apart | Open Government Licence v3.0 |

**NGA Factors 2026.** DCCEEW 2026, *Australian National Greenhouse Accounts Factors*,
Department of Climate Change, Energy, the Environment and Water, Canberra, August. CC BY 4.0.
[dcceew.gov.au](https://www.dcceew.gov.au/climate-change/publications/national-greenhouse-accounts-factors-2026).
Values are from the XLSX workbook:

- Electricity: Table 1, location-based scope 2 and scope 3 by state, territory or grid.
  Scope 3 covers transmission and distribution losses and the upstream emissions of the fuels
  burnt to generate it. The ACT shares the NSW grid. Western Australia uses the South West
  Interconnected System (Perth), and the Northern Territory uses the Darwin–Katherine system.
  The Pilbara's North Western system (0.56 + 0.09 kgCO2e/kWh) and other off-grid systems need
  an override.
- Natural gas: scope 1 from Table 5 (pipeline gas, 51.53 kgCO2e/GJ). Scope 3 by state from
  Table 6, using the metro column, since metro networks serve households and commercial users.
  Tasmania and the Northern Territory have no published scope 3 (confidential), so their gas
  factor is scope 1 only. The app counts the missing scope 3 as 0 and marks the total incomplete.
- LPG and heating oil: Table 8, scope 1 and scope 3.
- Wood: Table 4, dry wood. Scope 1 is methane and nitrous oxide only; scope 3 is not estimated.
- kgCO2e/GJ ÷ 277.78 = kgCO2e/kWh. The NGA's energy content is gross calorific value.

**Ember.** Ember (2026), *Yearly Electricity Data*, ember-energy.org. CC BY 4.0.
[ember-energy.org](https://ember-energy.org/data/yearly-electricity-data/).
`ember.json` holds each country's emissions intensity of total generation (gCO2e/kWh ÷ 1000)
in its latest year with data, from `release_generation_yearly_global.csv`.

- **Life-cycle.** Each source's intensity includes the emissions of building the plant and
  supplying its fuel, so wind, solar and hydro are not zero (about 12, 48 and 24 gCO2e/kWh). The
  value covers roughly what scopes 2 and 3 cover together but isn't split between them. The app
  counts it in full under either headline and reports it as "in neither scope part".
- **Generation-based.** Imports are not counted, and grid losses are not added. A country that
  imports much of its power, or loses a lot in its grid, may be understated.
- This is a different basis from the NGA's, so compare Australian and other sites with care.

Rebuild it after Ember's next release. The command needs GeoNames' `countryInfo.txt`, which
`python tools/geodata.py update` downloads, to turn Ember's alpha-3 codes into alpha-2:

```powershell
python tools/energy_db.py ember path\to\release_generation_yearly_global.csv
```

**UK government conversion factors 2026.** *Greenhouse gas reporting: conversion factors
2026*, full set. © Crown copyright 2026, Open Government Licence v3.0.
[gov.uk](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026).
Scope 1 is from the Fuels and Bioenergy sheets, and scope 3 (well-to-tank) from WTT- fuels and
WTT- bioenergy, per kWh of gross calorific value. Natural gas uses the "100% mineral blend" row,
without the UK grid's biomethane share. Heating oil is burning oil (kerosene). Biomass is wood
pellets. The scope 3 values reflect UK supply chains.

## Calorific basis

Fuel factors are per kWh of **gross** calorific value (higher heating value), the same basis as
the boiler efficiencies in `data/hvac/` (EU ecodesign seasonal efficiency is on gross calorific
value). Delivered fuel × factor therefore needs no conversion.

## Biogenic carbon

The CO2 released by burning wood counts as zero, as in the NGA Factors, the UK factors and the
GHG Protocol. Its methane and nitrous oxide count, and so does the scope 3 of processing and
transporting pellets. The UK factors give the biogenic CO2 of wood pellets as 0.35 kg/kWh,
"outside of scopes".

## Not included

Market-based factors (green power contracts, renewable energy certificates), hourly or marginal
factors, projected future grid factors (a later step may add them, with source and scenario),
and refrigerant leakage (stage B1).

## Adding a factor

Add an entry to `custom.json`. The `id` is `<carrier>/world`, `<carrier>/<country>` or
`<carrier>/<country>-<region>`, and must match the `carrier`, `country` and `region` fields:

```json
{
  "id": "district_heat/AT-09",
  "carrier": "district_heat",
  "country": "AT",
  "region": "09",
  "area": "Vienna",
  "scope1_2": 0.12,
  "scope3": 0.02,
  "total": 0.14,
  "year": 2025,
  "basis": "Location-based",
  "note": "The network operator's published factor"
}
```

| Field | Meaning |
| --- | --- |
| `scope1_2` | kgCO2e/kWh delivered: scope 1 for a fuel burnt on site, scope 2 for electricity or heat bought. Leave it out when the source gives only a combined value. |
| `scope3` | kgCO2e/kWh delivered, upstream. Leave it out when it isn't published, and say so in `note`. |
| `total` | What the headline counts: `scope1_2` + `scope3`, or `scope1_2` alone, or the combined value (then `basis` says what it covers). |
| `published` | The values as the source gives them (`unit`: kg CO2-e/kWh, kg CO2-e/GJ or g CO2-e/kWh), and where (`table`). The checker verifies the conversion. |
