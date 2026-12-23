# Step 3: On-site PV generation from the site's solar conditions

> PV output from the roof area, orientation and tilt, and the solar radiation of the site's
> climate.

Read [the conventions](README.md#conventions-for-every-step) first. Needs steps 1 and 2.

## What exists

- The climate summary (`project.site.climate.summary`, typedef `ClimateSummary` in
  `src/climate/climate.js`) has `radiation.monthly[12]` and `radiation.annual`: global horizontal
  irradiation in kWh/m², averaged over the period's years. The daily series behind it
  (`createOpenMeteoClimateService().dataset(query)`, cached in `localStorage`) has daily
  shortwave radiation in MJ/m²·day (`src/climate/climateStats.js`), plus daily temperatures.
- Roof quantities: `src/roofs.js` `roofSurfaces(mesh)` sums the upward-facing (sloped) area of
  a pitched roof into one number, and bins only *vertical* faces by bearing. `src/massing.js`
  reports `roofArea` (flat: top roof + podium terrace; pitched: sloped surface + terrace),
  `roofType`, and the site's `north`.
- Step 1 gives monthly electricity demand per building; step 2 converts electricity to carbon.

## Goal

The user puts PV on a building's roof (and optionally façades). The app estimates its annual and
monthly generation from the site's radiation, the panel planes' tilt and azimuth, and the system's
efficiency and losses. Generation offsets the building's electricity, month by month, in delivered
energy (step 1) and operational carbon (step 2), with the export to the grid shown separately.

## Recommended design

### Irradiance on a tilted plane: `src/solar.js`

Pure functions, no new requests: transpose the monthly horizontal irradiation already in the
climate summary to any tilt and azimuth.

1. Monthly mean daily extraterrestrial irradiation H0 on a horizontal plane at the site's
   latitude (standard solar geometry: declination, sunset hour angle; use the recommended
   average day of each month, e.g. Klein 1977).
2. Clearness index KT = H / H0; monthly diffuse fraction from a cited correlation (Erbs, Klein
   and Duffie 1982 monthly, or Collares-Pereira and Rabl 1979).
3. Beam ratio Rb for the tilted, oriented surface (Klein and Theilacker 1981 for any azimuth, or
   the Liu-Jordan form for equator-facing surfaces), and an isotropic sky (Liu and Jordan) or
   HDKR model for diffuse, plus ground-reflected radiation with an albedo (default 0.2).
4. Return monthly kWh/m² on the plane. Handle the southern hemisphere (equator-facing is north)
   and polar months (no sunrise) without NaN.

Don't call PVGIS from the app: the JRC refuses browser (AJAX) requests to its API, so it can't
work on GitHub Pages. Use it only offline, for reference numbers in the tests.

Check it against a reference: PVGIS or NREL PVWatts monthly plane-of-array values for two or
three sites (e.g. Melbourne, Madrid, Oslo) at a couple of tilts; put those reference numbers in
the test with their source and date, and allow a stated tolerance (say ±5 % annual, ±10 % monthly).
Note in the README that the method uses monthly means of daily data, not hourly.

### Roof planes: extend `roofSurfaces`

Bin the upward-facing triangles by plane: (tilt rounded to 1°, outward bearing rounded to 1°)
→ area, like `verticalElements`. Expose it in the metrics as `roofPlanes: [{ area, tilt, bearing }]`
(bearings in model degrees, turned into true bearings with the site's `north`, as
`byOrientation` does). Flat roofs and the podium terrace are one plane with tilt 0. Curved roofs
(vaults, domes) give many small planes; group them into a few bins by bearing so the UI stays
readable. Mind the kernel rules in the root README: this uses the mesh already built, so no new
OCCT operations are needed.

### PV system: `src/pv.js`

```js
pvGeneration(building pv settings, metrics.roofPlanes, climate, north)
// → { planes: [{ area, tilt, azimuth, kWp, poaMonthly[12], kWhMonthly[12] }], kWp, annual, monthly[12], specificYield }
pvBalance(pvMonthly, electricityMonthly)   // monthly self-use and export: { selfUse[12], export[12], import[12] }
```

- Inputs per building: on or off; which roof planes (all, or by orientation, skipping planes
  that face away from the equator by default); usable fraction of each plane (setbacks, plant,
  access; default e.g. 0.6 for flat roofs, 0.8 for pitched, cited or labelled as an assumption);
  for flat roofs, the tilt and azimuth of racked panels and a ground coverage ratio for row
  spacing; module efficiency or W/m² (default about 20 %, giving kWp = area × efficiency × 1
  kW/m²); system losses or performance ratio (cite PVWatts' default loss breakdown, or IEC 61724
  performance-ratio ranges); optional temperature loss from the monthly mean temperature and a
  temperature coefficient.
- Generation = Σ planes POA × kWp × PR (or the explicit loss chain).
- Self-use and export by month: a monthly balance overstates self-use (it ignores day and night).
  Say so; optionally apply a cited self-consumption ratio.

### Linking to steps 1 and 2

Net electricity import = electricity demand − self-used PV, by month. Operational carbon uses net
import; exported electricity is shown separately and is **not** subtracted by default (ask the
user whether to show a credit for export, and if so report it apart, as EN 15978 module D does).

### Project model and UI

- `b.pv = { enabled: false, planes: "equatorFacing", usableFraction: null, flatTilt: 10, flatAzimuth: "equator", gcr: 0.5, efficiency: 0.2, performanceRatio: 0.8 }`
  or similar, defaulted in `newBuilding()` / `normalise()`; copied by **Add building**,
  **Duplicate** and **Apply to all**.
- **Systems tab** (from step 1): a **PV** group with these inputs and, under them, kWp, the
  generation and the specific yield (kWh/kWp·yr).
- **Energy tab**: PV generation, self-use and export tiles; the monthly chart shows PV against
  electricity demand; operational carbon after PV.
- **Viewer** (optional, if simple): tint the roof faces that carry PV. Don't block the step on it.
- **Site tab**: under the climate, the annual irradiation on an optimally tilted equator-facing
  plane, as a quick indicator.

## Acceptance criteria

- A flat-roofed building in Melbourne with PV on gives a specific yield in the range PVGIS gives
  for Melbourne (state the PVGIS value you compared with in the PR description).
- A gabled roof with its ridge east–west puts PV on the north plane only by default (southern
  hemisphere), and on the south plane in the northern hemisphere.
- Turning PV on lowers the net electricity and the operational carbon; export is shown when
  generation exceeds demand in a month.
- Old projects open with PV off and unchanged results.

## Tests

- `tests/browser/solar.test.js`: declination and H0 against tabulated values (Duffie and Beckman
  tables), diffuse fraction limits, tilt 0 returns the horizontal value, both hemispheres,
  polar night, the reference POA values.
- `tests/browser/pv.test.js`: kWp from area and efficiency, the balance (self-use + export = PV;
  self-use + import = demand), planes facing away excluded.
- If `roofSurfaces` changes, a test on a known mesh (e.g. a gable roof's two planes with exact
  areas and tilts). This needs the kernel; if it can't run in the harness, test the binning on
  a hand-built mesh object instead.

## Hand-off to later steps

Step 4 needs kWp, panel area and inverter size per building. Step 5 needs annual generation,
self-use and export. Keep these on the `pvGeneration` result.

## Out of scope

Shading from neighbouring buildings and the site (say so; a later step could use the three.js
scene), hourly simulation, batteries, façade PV beyond a simple vertical-plane option.
