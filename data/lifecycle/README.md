# Whole-life carbon defaults

`defaults.json` holds the scenario values the **Life cycle** tab uses for the EN 15978 modules
beyond A1–A3: the study period, transport (A4), site waste and site activities (A5), service
lives for replacements (B4) and end of life (C1–C4). `schema.json` describes the file.
`src/lifecycle.js` uses it in the app, and `tools/lifecycle_db.py` loads and checks it.

## Sources

- **RICS 2017**: RICS professional statement, *Whole life carbon assessment for the built
  environment*, 1st edition (November 2017). It gives the study period (3.2.3), the transport
  distances (Table 7), site activities (3.5.2.2), component lifespans (Table 9) and demolition
  (C1).
- **IStructE 2022**: The Institution of Structural Engineers, *How to calculate embodied carbon*,
  2nd edition (March 2022). It turns the RICS scenarios into per-kg factors (Tables 2.4, 2.5,
  2.7, Eqs. 2.7, 2.8) and gives the waste rates (Table 2.6, from WRAP) and the A5 and B4
  equations (Eqs. 2.3, 2.4, 2.6).

Values the sources don't give are marked `"reference": "assumption"`. These are UK defaults and
are used for every site until local scenarios are added.

## Values

| Item | Value | Source |
|------|-------|--------|
| Study period | 60 years | IStructE 2.2.5.1, from RICS 3.2.3 |
| Road transport | 0.10749 gCO2e/kg/km | IStructE Table 2.4 |
| Sea transport | 0.01614 gCO2e/kg/km | IStructE Table 2.4 |
| A4 local (in-situ concrete, aggregate) | 50 km road = 0.005 kgCO2e/kg | RICS Table 7, IStructE Table 2.5 |
| A4 national (default) | 300 km road = 0.032 kgCO2e/kg | same |
| A4 European | 1,500 km road = 0.161 kgCO2e/kg | same |
| A4 global (Solar PV) | 200 km road + 10,000 km sea = 0.183 kgCO2e/kg | same |
| A5 waste rates | plasterboard 22.5 %, brick and block 20 %, stone and timber 10 %, concrete, reinforcement and glass 5 %, metals, precast and engineered timber 1 %, PV 1 % | IStructE Table 2.6 and 2.2.4.1 |
| A5 waste, other materials | 5 % | assumption (the most common rate in Table 2.6) |
| A5 site activities | 0 kgCO2e/m² GFA, entered by the user | RICS 3.5.2.2 gives 1,400 kgCO2e per £100,000 of project value |
| C1 demolition | 3.4 kgCO2e/m² (of GIA; applied per m² GFA) | IStructE Eq. 2.7, from RICS |
| C2 transport away | 50 km road = 0.005 kgCO2e/kg | IStructE Table 2.7 |
| C3–C4 | 0.013 kgCO2e/kg | IStructE Eq. 2.8 |

Service lives (RICS Table 9), by assembly type and layer position. The first rule that fits is
used. Layers no rule fits, such as structure and insulation, last the study period.

| Rule | Life |
|------|------|
| Windows and external doors | 30 years |
| Roof: outermost layer (not a slab or CLT) | 30 years |
| Roof: innermost board (ceiling) | 20 years |
| Wall: outermost timber, board or metal cladding | 30 years |
| Wall: innermost board (dry lining) | 30 years |
| Floor: innermost finish or timber layer (not CLT or joists) | 10 years |

A layer's own `service_life` (see [`data/assemblies/`](../assemblies/README.md)) overrides the
rules. The PV items carry theirs in `src/pvCarbon.js`: modules and mounting 30 years, inverters
15.

## Equations

- Waste factor WF = 1 ÷ (1 − WR) − 1. A5 waste = WF × (A1–A3 + A4 + C2 + C3–C4) of each part.
- Replacements = ceil(period ÷ life) − 1: a 30-year part is replaced once in 60 years and twice in
  61. B4 = replacements × (A1–A3 + A4 + A5 waste + C2 + C3–C4) of the part.
- A4 and C2 = mass × Σ distance × factor of each mode; C3–C4 = mass × 0.013.

Mass comes from the factor's `mass_per_unit` or `density` with the layer's thickness. A part
without one leaves A4, A5, B4 and C incomplete.

## Rules in the file

- `transport.by_type` maps a carbon factor type to a scenario; other factors use
  `default_scenario`.
- `waste.rules`: each rule has exactly one of `match` (a regular expression on the layer and
  factor names), `family` (the material family of `src/sectionDiagram.js`) or `type` (the factor
  type), a `rate` from 0 to under 1 and the `row` of the source table.
- `service_lives.rules`: `assembly` (type), optional `position` (`outermost` / `innermost`
  material layer), `family` (a list), `exclude` (a regular expression), `life` in years and `row`.

## Check

```powershell
python tools/lifecycle_db.py check
```

It validates the file against the schema and checks that the references exist, scenarios use
known modes, each waste rule has one selector, families are known, the regular expressions
compile and every service life is shorter than the default study period. It prints the A4 factor
of each scenario, which should match IStructE Table 2.5.
