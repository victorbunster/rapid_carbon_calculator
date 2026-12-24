# Assembly database

Walls, roofs, floors and windows built from layers. Each layer's material links by
id to a factor in the [carbon factor database](../carbon/README.md). From the layers, the
app and the Python tool work out, per m² of assembly:

- **embodied carbon:** kgCO2e/m², A1–A3, using the factors' default (or average) values
- **U-value:** W/m²K, plus the total R
- **mass**, **biogenic carbon storage** and **total thickness**

The files are plain JSON, so you can read them in a browser, in Python's standard
library or in any static host, with no configuration.

| File | What it is |
|---|---|
| `index.json` | Manifest: the source files in load order, and where the factor database is. |
| `schema.json` | JSON Schema for an assembly file. Point your editor at it for autocomplete. |
| `library.json` | 20 example Australian constructions: 8 walls, 3 roofs, 5 floors, 4 windows. |
| `custom.json` | Your own assemblies (empty to start). |

An assembly id that appears in a later file replaces the earlier one, as for factors.

## An assembly

Layers are listed **from outside to inside**:
- walls: exterior → interior
- roofs: top → ceiling
- floors: underside → walking surface
- windows: outer pane → inner pane
- partitions: one face → the other

```json
{
  "id": "library/wall/brick-veneer-timber-frame-r2-5",
  "name": "Brick veneer, timber frame, R2.5 batts",
  "type": "wall",
  "layers": [
    { "material": "nabers/brick/clay-brick", "name": "Clay brick", "thickness": 110 },
    { "kind": "air", "name": "Cavity", "thickness": 40 },
    {
      "name": "Glasswool batts R2.5", "thickness": 90, "r_value": 2.5,
      "bridge": { "name": "Timber studs", "material": "nabers/ceilings-and-walls/timber-frame", "fraction": 0.1 }
    },
    { "material": "nabers/ceilings-and-walls/plasterboard", "name": "Plasterboard", "thickness": 10 }
  ]
}
```

Layer fields (thickness in mm):

| Field | Meaning |
|---|---|
| `kind` | `material` (default), `air` (an air space, ISO 6946) or `gas` (the gap in a glazing unit, EN 673). |
| `material` | Carbon factor id. A layer without one is flagged and not counted for carbon. |
| `thickness` | mm. Required; drives the diagram, the R-value (thickness ÷ λ) and the amount of material. |
| `conductivity` | λ in W/m·K, replacing the factor's. |
| `r_value` | The layer's R in m²K/W, e.g. a product's declared R. Replaces thickness ÷ λ or the air table. |
| `ventilated` | Air spaces only: well ventilated to outside (see below). |
| `gas`, `emissivity` | Gas gaps only: `air`, `argon` or `krypton`, and the emissivity of the two glass faces at the gap: outer first, then inner. Uncoated glass is 0.837; low-E is about 0.02–0.2. |
| `bridge` | Framing that takes part of the layer: `material`, `fraction` (0–1 of the area), optional `conductivity`. Optional `width` and `spacing` (mm, one member and centre to centre) set how the section diagram draws it; the heat flow and carbon use the fraction. |
| `items` | Things that count for carbon only, e.g. reinforcement: `{ "material", "quantity", "unit" }` per m². |
| `quantity`, `unit` | Amount per m² of assembly, replacing the amount worked out from thickness. |
| `service_life` | Years before the layer (with its framing and items) is replaced, a whole number. Overrides the RICS 2017 rule of the Life cycle tab (see [`data/lifecycle/`](../lifecycle/README.md)); leave it out to use the rule. |

Assembly fields:

| Field | Meaning |
|---|---|
| `on_ground` | Floors only. |
| `role` | `existing`: a typical existing construction; `upgrade`: layers added to a kept existing element. Both are offered in the Reuse window and left out of the Constructions tab's choices. Leave it out for a new-build assembly. |
| `surfaces` | `{ "rsi", "rse" }` overrides. |
| `u_value` | A declared value, e.g. a tested or rated U, which replaces the calculated one; the calculated value is still shown. Cite it in `u_value_reference`. |
| `frame` | Windows only (see below). |
| `glazing_u` | Windows only: a declared Ug. |
| `glazing_g` | Windows only: the glazing's total solar energy transmittance at normal incidence, g⊥ (EN 410), 0–1, for solar gains. Left out, it is estimated from the panes (SAP 10.2 Table 6b). For an upgrade, the added glazing's g, which multiplies the kept window's. |
| `reference`, `notes`, `added`, `added_by` | Provenance. |

## How the numbers are worked out

**Amount of material per m².** It depends on the factor's declared unit:

| Declared unit | Amount per m² |
|---|---|
| m³ | thickness × area share |
| kg or t | thickness × area share × density |
| m² | the area share |
| m or unit | needs an explicit `quantity` |

The area share is 1, less the framing fraction for the infill, or the framing fraction for
the framing itself. In windows it is also reduced by the frame fraction. Density comes from
the factor database (NABERS mass per m³, or NCC 2025 Specification 36).

kgCO2e is the amount × the factor's value per declared unit. Carbon storage and mass are
worked out the same way.

**U-value, walls, roofs and floors (ISO 6946).**

Surface resistances depend on the direction of heat flow:

| Type | Heat flow | Rsi | Rse |
|---|---|---|---|
| Wall | horizontal | 0.13 | 0.04 |
| Roof | up | 0.10 | 0.04 |
| Floor | down | 0.17 | 0.04 |
| Partition | horizontal | 0.13 | 0.13 (inside on both faces) |

Layer resistances:
- **Solid layers:** R = thickness ÷ λ, with λ from the factor database (NCC 2025 Spec 36) unless the layer gives its own λ or R.
- **Unventilated air spaces:** from ISO 6946 Table 8, interpolated by thickness and heat flow direction.
- **Ventilated air spaces:** this layer and everything outside it are left out, and Rse takes the value of Rsi (ISO 6946). Examples: a rainscreen cavity, a ventilated roof space, a ventilated subfloor.
- **Layers with framing:** the ISO 6946 combined method, which averages two limits:
  - the upper limit, from parallel heat-flow paths through every framing / infill combination;
  - the lower limit, from layers whose conductance is area-weighted.

  The app warns when the two limits differ by more than 50 %, and when the framing is metal. ISO 6946 does not cover metal framing that bridges insulation, so steel stud results are optimistic.
- **Slab on ground:** Rse is 0, and the U covers the construction only. Heat loss through the ground (ISO 13370) is not included.

**U-value, windows (ISO 10077-1).** Uw = (1 − ff)·Ug + ff·Uf + ψ·lg, where:
- **ff** is the frame fraction.
- **Uf** is the frame U-value.
- **ψ** is the linear thermal transmittance of the glass edge.
- **lg** is the glass edge length per m² of window (`edge_length`, default 3 m/m²).
- **Ug** comes from the panes and gaps with EN 673 surface resistances (0.13 and 0.04). Each gap's resistance comes from gas conduction and radiation between the two faces. Convection is ignored (Nusselt number 1), which holds for gaps up to about 15 mm; wider gaps get a warning. A declared `glazing_u` replaces Ug.

Window carbon counts:
- the glass, over the glazed share of the area;
- the frame, from `quantity` (e.g. kg of aluminium per m² of window) or, for solid timber or uPVC frames, from frame fraction × `depth`. The frame's `depth` and optional `sightline` (mm, its visible height at the head and sill) also set how the section diagram draws it.

`src/assemblies.js` (browser) and `tools/assembly_db.py` (Python) implement the same
calculation and give identical results.

## About the example library

- **Materials:** NABERS 2026.3 factors. Density and λ come through the factor database from NCC 2025 Specification 36.
- **Insulation, membrane and mortar:** NABERS has no factors for these, so they link to estimated factors in `data/carbon/estimates.json`, each derived from one EPD. The app marks them **estimate** in the layer table and lists them under the KPIs. Insulation layers keep a typical product R-value (R2.5 wall batts, R4.0 ceiling batts, …) for the U-value; the factor's density gives the mass, except where the layer states a quantity in kg/m² from the EPD's product table.
- **Mortar:** an item on each brick and block layer: about 31 kg/m² per 110 mm brick leaf and 8 kg/m² for face-shell bedded 190 mm block.
- **Window frames:** Uf, ψ, frame fraction and aluminium mass per m² are indicative values, not cited data. Replace them with the manufacturer's or AFRC data, or set a declared `u_value`.
- **Framing fractions:** 10 % for studs, plates and noggings, and 6–10 % for joists and battens.
- **Not included:** fixings, wraps, block core fill and roof framing, unless listed as a layer or item.
- **Existing constructions** (`library/existing/…`, `role: existing`): uninsulated versions of the library's brick veneer and weatherboard walls, tiled and concrete slab roofs and timber floor, and a single-glazed timber window. They are typical constructions, not measured ones: replace them with what a survey finds.
- **Upgrades** (`library/upgrade/…`, `role: upgrade`): only the layers added. Internal R1.5 batts on battens with new plasterboard, or external EPS R2.6 with fibre cement for walls; R4.0 ceiling batts, or a PIR R3.0 warm-roof overlay with a new membrane, for roofs; EPS R1.5 under a suspended floor; secondary glazing for windows. Their R-value is added to the existing element's in series.

## Adding assemblies

In the app: **Assemblies** → **＋ New assembly**, or **Copy as new…** / **Override…** on
an existing one. The section diagram and totals update as you edit. Assemblies you
add are kept in your browser. **Export custom.json** downloads `custom.json` merged with
yours; save it over `data/assemblies/custom.json` and run the check.

## Use and check

```powershell
python tools/assembly_db.py check
```

```powershell
python tools/assembly_db.py list wall
```

`check` validates every file against `schema.json` and checks that each material id
exists in the factor database. It then runs every calculation and lists the gaps.

```python
from assembly_db import load, calc        # with tools/ on sys.path
cdb, adb = load()
r = calc(adb["library/wall/double-brick-cavity"], cdb)
print(r["gwp"], r["U"])                   # kgCO2e/m², W/m²K
```

```js
import { loadFactorDb } from "./src/factors.js";
import { loadAssemblyDb, calcAssembly } from "./src/assemblies.js";
const r = calcAssembly((await loadAssemblyDb()).get("library/wall/double-brick-cavity"), await loadFactorDb());
```

Assemblies are not linked to the 3D model yet.
