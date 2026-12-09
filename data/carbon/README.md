# Embodied carbon factor database

Plain JSON files: no server, no database engine, no build step. The browser
reads them with `fetch`, and Python reads them with the standard library. Any
static host serves them as they are: GitHub Pages, Netlify, or the local
`python -m http.server`.

```
index.json            manifest: the source files, in load order
schema.json           JSON Schema for every source file (VS Code uses it to check edits and autocomplete)
nabers-2026.3.json    generated from the NABERS workbook; do not edit by hand
custom.json           your own factors: edit this one
```

## How sources combine

The files listed in `index.json` load in order. If a factor `id` appears again in
a later file, the later one replaces the earlier one. So to override a NABERS
value (for example with a product EPD), add an entry to `custom.json` with the
same id. To add a new material, use a new id. The convention is `custom/<type>/<name>`.

To add a whole dataset (for example a second database), drop in another file
with the same shape and list it in `index.json`.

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
| `declared_unit` | `kg`, `t`, `m`, `m2`, `m3` or `unit`. `gwp.per_unit` is per one of these. |
| `gwp.per_unit` / `gwp.per_kg` | kgCO2e. `default` is the value calculations use. `average`, `min` and `max` are optional context. |
| `carbon_storage` | Biogenic carbon stored in the product, in kgCO2e, as a positive number. It is reported separately and is **not** subtracted from `gwp`. |
| `mass_per_unit` | kg per declared unit (density, or mass per m²). It lets a quantity in kg or t use a per-m³ or per-m² factor. |
| `data_quality.rating` | NABERS `Tier 1`–`Tier 4` / `Untiered`, or e.g. `EPD`. |
| `stages` | Life-cycle modules if they differ from the source's (NABERS: `A1-A3`). |

### NABERS values

For the NABERS factors, `default` is NABERS's "Default (uncertainty adjusted)"
value: the maximum in the category multiplied by the uncertainty factor of the
data quality tier. It is deliberately conservative. `average` is the market-weighted
average where `data_quality.weighted_average` is true, and an arithmetic mean
otherwise. NABERS advises against using `min` and `max` directly.

The importer cleans the source data in two ways:

- It converts declared units to ASCII (`m³` → `m3`, `tonne` → `t`, `Unit` → `unit`).
- The escalator row has `0` as its conversion unit. The importer reads it as kg/unit and prints a warning.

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
```

**Python** (`tools/carbon_db.py`, standard library only; put `tools/` on `sys.path` or copy the file):

```python
from carbon_db import load
db = load()
db.carbon(db["nabers/timber/softwood"], 35, "m3")
list(db.search("plasterboard"))
```

**Check after editing** (validates every file against `schema.json` and lists overrides):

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
