# Embodied carbon factor database

Plain JSON files: no server, no database engine, no build step. The browser
reads them with `fetch`, and Python reads them with the standard library. Any
static host serves them as they are: GitHub Pages, Netlify, or the local
`python -m http.server`.

```
index.json                manifest: the source files in load order, then the properties files
schema.json               JSON Schema for every source file (VS Code uses it to check edits and autocomplete)
nabers-2026.3.json        generated from the NABERS workbook; do not edit by hand
estimates.json            estimated factors for what NABERS doesn't cover (insulation, membrane, mortar, roof PV)
custom.json               your own factors: edit this one
properties-ncc2025.json   density and thermal conductivity for NABERS factors, from NCC 2025
properties.schema.json    JSON Schema for properties files
```

## How sources combine

The files listed in `index.json` load in order. If a factor `id` appears again in
a later file, the later one replaces the earlier one. So to override a NABERS
value (for example with a product EPD), add an entry to `custom.json` with the
same id. To add a new material, use a new id. The convention is `custom/<type>/<name>`.

To add a whole dataset (for example a second database), drop in another file
with the same shape and list it in `index.json`.

## Estimated factors

NABERS 2026.3 has no factors for insulation, waterproofing membranes or mortar,
which the assemblies need, nor for PV modules, PV mounting or inverters. `estimates.json` fills those gaps. It loads after NABERS
and before `custom.json`. Each factor has `data_quality.rating` set to `"Estimate"`,
and the app marks it with an **estimate** badge wherever it is used. These are not
NABERS values: each is derived from one published EPD or life cycle inventory, cited
in the factor's `reference`, and carries no uncertainty uplift.

| Id | kgCO2e | Basis |
| --- | --- | --- |
| `estimate/insulation/glasswool-wall-batts` | 2.92 /kg | Fletcher Pink Batts wall and floor, EPD-IES-0023072 (AU) |
| `estimate/insulation/glasswool-ceiling-batts` | 2.92 /kg | Fletcher Pink Batts ceiling, EPD-IES-0023073 (AU) |
| `estimate/insulation/glasswool-roofing-blanket` | 2.94 /kg | Fletcher Pink Building Blanket, EPD-IES-0023075 (AU) |
| `estimate/insulation/eps-board` | 57.5 /m³ | IVAS CONVERTO 31 BW, EPD-IES-0028546 (Italy) |
| `estimate/insulation/pir-board` | 291 /m³ | MetecnoTherm 100 mm, EPD-IES-0008465 (AU) |
| `estimate/membranes/bituminous-membrane` | 2.86 /m² | IZOBUD bituminous membranes, EPD-IES-0026169 (Poland) |
| `estimate/mortar/masonry-mortar` | 133 /t | Marshalls M12 Mortars, EPD HUB-0550 (UK) |
| `estimate/pv/module-mono-topcon-double-glass` | 89.7 /m² | JA Solar mono-Si TOPCon double-glass modules, EPD NEPD-4908-4258-EN (China) |
| `estimate/pv/mounting-pitched-roof` | 91.8 /m² | 2.84 kg aluminium + 1.50 kg steel per m² of panel (IEA PVPS T12-19:2020, Table 35) × NABERS extruded aluminium and cold-rolled steel |
| `estimate/pv/mounting-flat-roof` | 77.2 /m² | 2.52 kg aluminium + 0.267 kg steel per m² of panel (same table) × the same NABERS factors; its recycled HDPE is left out |
| `estimate/pv/inverter-string` | 91.9 /kW | 358 kgCO2e for a 2.5 kW inverter (Tschümperlin et al. 2016, IEA PVPS Task 12), scaled by mass (P^0.68) to 10 kW |

The EPS, membrane, mortar and PV values come from overseas sources, because no Australian
one was found. The PV mounting factors multiply European inventory masses by Australian
NABERS factors. Some densities and λ values are assumptions, and each factor's
`properties_reference` says which. To replace an estimate, override its id in
`custom.json` with a product EPD value.

## A factor

```json
{
  "id": "custom/concrete/supplier-x-32mpa-low-carbon",
  "name": "Supplier X 32 MPa low-carbon mix",
  "type": "Concrete in-situ",
  "category": ">25 MPa to ≤32 MPa",
  "declared_unit": "m3",
  "gwp": {
    "per_unit": { "default": 250 }
  },
  "mass_per_unit": 2390,
  "data_quality": { "rating": "EPD" },
  "reference": "EPD S-P-00000, valid to 2029-01-01",
  "added": "2026-12-09",
  "added_by": "initials"
}
```

Only `id`, `name`, `declared_unit` and `gwp.per_unit.default` are required.

| Field | Meaning |
|---|---|
| `declared_unit` | `kg`, `t`, `m`, `m2`, `m3`, `kW` or `unit`. `gwp.per_unit` is per one of these. `kW` is rated power: kW AC for inverters, kWp for PV modules. |
| `gwp.per_unit` / `gwp.per_kg` | kgCO2e. `default` is the value calculations use. `average`, `min` and `max` are optional context. |
| `carbon_storage` | Biogenic carbon stored in the product, in kgCO2e, as a positive number. It is reported separately and is **not** subtracted from `gwp`. |
| `mass_per_unit` | kg per declared unit (density, or mass per m²). It lets a quantity in kg or t use a per-m³ or per-m² factor, and gives the mass the Life cycle tab uses for transport, waste and end of life (the PV estimates carry it per m² or per kW). |
| `data_quality.rating` | NABERS `Tier 1`–`Tier 4` / `Untiered`, or e.g. `EPD`. |
| `stages` | Life-cycle modules if they differ from the source's (NABERS: `A1-A3`). |
| `density` | kg/m³. Optional. Leave it out for factors declared per m³, where `mass_per_unit` is the density. |
| `conductivity` | Thermal conductivity λ, W/m·K, of the homogeneous material. Optional. |
| `properties_reference` | Where `density` and `conductivity` come from. |

### NABERS values

For the NABERS factors, `default` is NABERS's "Default (uncertainty adjusted)"
value: the maximum in the category multiplied by the uncertainty factor of the
data quality tier. It is deliberately conservative. `average` is the market-weighted
average where `data_quality.weighted_average` is true, and an arithmetic mean
otherwise. NABERS advises against using `min` and `max` directly.

The importer cleans the source data in two ways:

- It converts declared units to ASCII (`m³` → `m3`, `tonne` → `t`, `Unit` → `unit`).
- The escalator row has `0` as its conversion unit. The importer reads it as kg/unit and prints a warning.

## Density and thermal conductivity

Each factor can carry a density (kg/m³) and a thermal conductivity λ (W/m·K).
They are for heat-loss and mass calculations: a layer's R-value is thickness (m) ÷ λ.
U-values of assemblies are not stored here. They are worked out from these λ values
in the [assembly database](../assemblies/README.md), which links its layers to
factors by id.

A factor's density and λ are resolved in this order:

1. The values the factor sets itself (`density`, `conductivity`, with
   `properties_reference`). This is how custom factors and overrides provide them.
2. For density only: a factor declared per m³ uses its `mass_per_unit`. For NABERS
   factors that is NABERS's own market density.
3. An entry for the factor's id in a properties file listed under `properties` in
   `index.json`.

**NCC 2025 values** (`properties-ncc2025.json`). 62 NABERS factors are mapped to rows of
[NCC 2025 Volume One, Specification 36](https://ncc.abcb.gov.au/editions/ncc-2025/adopted/volume-one/j-energy-efficiency/36-material-properties),
Tables S36C2a–S36C2e. The values are the same in NCC 2022. Every entry cites its
table and row. Where the match is a judgement call, the entry also has a `note`:

- **Clay brick:** the 3.25 kg brick row, from NCC's three brick masses.
- **Concrete block:** the 190 mm dense hollow block row.
- **AAC:** the 510 kg/m³ row.
- **Engineered timber:** GLT, CLT and LVL use the radiata pine or hardwood row.
- **Extruded aluminium:** uses the aluminium sheeting row.

For cored products (hollow core, blocks) NCC gives gross density. For factors
declared per m³, the density shown is NABERS's, and λ keeps the NCC density it
was measured at (`at_density`).

NCC has no value for these materials, so they are left empty rather than estimated:

- stainless steel
- OSB and MDF
- stone
- quarried and recycled fill
- asphalt
- GRC
- ceramic tiles
- ceiling tiles
- rubber, linoleum, laminate, hybrid and epoxy flooring

Assemblies and services have no single material value, so they are left empty too.
Add any of these in `custom.json` or in the app, with a reference.

The NCC is © Commonwealth of Australia and the States and Territories, published
by the Australian Building Codes Board, under CC BY-ND 4.0. The file cites
individual values with their table and row. It does not copy the tables.

## Adding factors in the app

Open **Carbon factors** in the app to add, override, import and export factors
without editing JSON (see the main README). Those factors stay in the browser until you
**Export custom.json** and save the file over `data/carbon/custom.json`.

## Use

**JavaScript** (`src/factors.js`):

```js
import { loadFactorDb } from "./factors.js";
const db = await loadFactorDb();          // optionally { extra: [...factors] }, which wins over the files
db.carbon("nabers/concrete-in-situ/over-25-mpa-to-max-32-mpa", 120, "m3");   // 56 160 kgCO2e
db.carbon("nabers/reinforcing-steel/bar-and-mesh-reinforcing-steel", 8, "t");
db.search("clt");
db.physical("nabers/brick/clay-brick");   // { density: { value: 1690, ... }, conductivity: { value: 0.65, reference, note, ... } }
```

**Python** (`tools/carbon_db.py`, standard library only; put `tools/` on `sys.path` or copy the file):

```python
from carbon_db import load
db = load()
db.carbon(db["nabers/timber/softwood"], 35, "m3")
list(db.search("plasterboard"))
db["nabers/brick/clay-brick"]["physical"]   # same shape as db.physical() in JS
```

**Check after editing** (validates every file against its schema, checks that properties entries name real factor ids, and lists overrides):

```powershell
python tools/carbon_db.py check
```

```powershell
python tools/carbon_db.py list concrete
```

## Updating NABERS

Download the new workbook from nabers.gov.au, then run the importer (it needs
`pip install openpyxl`):

```powershell
python tools/import_nabers.py "National material emission factors database - v2027.1.xlsx"
```

It writes `nabers-<version>.json` and switches `index.json` to it. Factor ids
do not include the version, so `custom.json` overrides and saved projects keep
working. Delete the old file once you have checked the update with `git diff --no-index`.
