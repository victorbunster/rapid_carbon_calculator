# Heating and cooling system database

Plain JSON, read by the browser with `fetch` and by Python with the standard library, like
`data/carbon/` and `data/assemblies/`. The app's **Systems** tab lists these systems for each
building, and the **Energy** tab divides each building's heating and cooling demand by the chosen
system's seasonal efficiency to get delivered energy.

```
index.json      manifest: the source files in load order
schema.json     JSON Schema for every source file (VS Code uses it to check edits and autocomplete)
systems.json    system types with EU ecodesign minimum seasonal efficiencies
custom.json     your own systems: edit this one
```

The files in `index.json` load in order. A system `id` that appears again in a later file
replaces the earlier one. Check the files with:

```powershell
python tools/hvac_db.py check
```

## Where the defaults come from

Every default in `systems.json` is the **lowest seasonal efficiency the EU ecodesign
regulations allow** for that kind of product, so the defaults are conservative: most products
on the market do better. Enter a product's declared SCOP, SEER or seasonal efficiency for the
building on the **Systems** tab, or add the product to `custom.json`.

| Systems | Regulation | Value |
| --- | --- | --- |
| Reverse-cycle split heat pumps and air conditioners under 6 kW | (EU) No 206/2012, Annex I, point 2(c), from 1 January 2014 (refrigerant GWP > 150) | SCOP 3.80, SEER 4.60 |
| Air-to-air heat pumps and air conditioners over 12 kW | (EU) 2016/2281, Annex II, Tables 2 and 4, second tier (from 1 January 2021) | ηs,h 137 %, ηs,c 189 % |
| Air-to-water and ground-source heat pumps | (EU) No 813/2013, Annex II, point 1(b), from 26 September 2017 | ηs 125 % low temperature, 110 % otherwise |
| Gas, LPG and oil boilers up to 70 kW | (EU) No 813/2013, Annex II, point 1(a), from 26 September 2015 | ηs 86 % (75 % for type B1 non-condensing boilers) |
| Biomass boilers over 20 kW | (EU) 2015/1189, Annex II, point 1(a), from 1 January 2020 | ηs 77 % |
| Air- and water-cooled chillers | (EU) 2016/2281, Annex II, Table 4, second tier (from 1 January 2021) | ηs,c 161–272 % by type and size |

The regulations give heat pumps and chillers a seasonal *primary energy* efficiency (ηs, ηs,h,
ηs,c, in %). Their Annex III multiplies electricity by a conversion coefficient CC = 2.5, so the
seasonal coefficient of performance is **SCOP (or SEER) = ηs × 2.5**. The regulations then add
small corrections for temperature controls, which have no fixed values in the regulations' text
and are left out here, so the derived SCOP and SEER are a little below what the regulations
strictly require. Boiler ηs is on the gross calorific value of the fuel, and the app treats fuels
on that basis throughout.

Electric resistance heating, district heating and district cooling have an efficiency of 1 by
definition (rating `Definition`): the energy delivered to the building equals the heat or cooling
it supplies. Losses in generation and in the network belong to the emission factor of the
district heat or cooling, not to the building. "No heating" and "No cooling" (carrier `none`)
mean the building is not heated or cooled: its demand is left unmet and nothing is delivered.

## A system

```json
{
  "id": "heating/supplier-x-air-to-water-12kw",
  "name": "Supplier X air-to-water heat pump, 12 kW",
  "service": "heating",
  "carrier": "electricity",
  "efficiency": 4.4,
  "metric": "SCOP",
  "rating": "Product",
  "reference": "Supplier X product fiche, SCOP at 35 °C, average climate (EN 14825)",
  "distribution_efficiency": 0.95,
  "note": "Underfloor heating"
}
```

| Field | Meaning |
| --- | --- |
| `id` | `heating/<name>` or `cooling/<name>`; stable, as projects store it |
| `service` | `heating` or `cooling`; a reverse-cycle unit has one entry for each |
| `carrier` | `electricity`, `gas`, `lpg`, `oil`, `biomass`, `district_heat`, `district_cooling`, or `none` |
| `efficiency` | seasonal efficiency: heat or cooling supplied per unit of the carrier delivered (SCOP, SEER, or a fraction for boilers) |
| `metric` | `SCOP`, `SEER`, `Seasonal efficiency` or `None` |
| `distribution_efficiency` | optional, default 1: losses in pipes, ducts, emitters and controls inside the building |
| `auxiliary_fraction` | optional, default 0: fan and pump electricity per unit of demand |
| `regulatory_value` | for a regulatory minimum: the value as the regulation states it; the checker confirms `efficiency` follows from it |
| `rating` | `Regulatory minimum`, `Definition`, `Product` or `Estimate` |
| `reference` | where the value comes from |

No system has a distribution efficiency or auxiliary electricity by default, because no single
cited value fits every building. Chiller SEER leaves out chilled-water pumps, cooling tower fans
and condenser pumps; add them as `auxiliary_fraction` for a project where they are known.
