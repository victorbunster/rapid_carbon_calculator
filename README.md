# Rapid Carbon Calculator

A minimal browser app for parametric building massing. It uses the
[Chili3D](https://github.com/xiangechen/chili3d) geometry kernel (OpenCascade
compiled to WebAssembly) for the solids and three.js for the 3D view.

You describe the site (location, orientation of north, extent) and add
buildings. Each new building starts as a 15 × 30 m, two-storey block with a
flat roof, and every parameter can be changed from there. The massing
regenerates live. Areas, volumes, façade and window quantities come straight
from the BRep model. They are the inputs a later embodied-carbon calculation needs.

## Run

The app has no build step and no Node.js dependency. Serve the folder over HTTP,
because ES modules and the `.wasm` file cannot load from `file://`:

```powershell
python -m http.server 8173
```

Then open http://localhost:8173.

## What you can model

**Workflow.** Click **＋ Add building**. The app places a 15 × 30 m (width ×
depth), two-storey, flat-roofed building in the first free spot on the site,
keeping 2 m from other buildings. Then select it and change any parameter:

| Group             | Parameters                                                        |
|-------------------|-------------------------------------------------------------------|
| Placement         | X, Y, rotation                                                    |
| Footprint         | rectangle, L, U, T, courtyard or round; width, depth, wing depth  |
| Storeys           | number of storeys, floor-to-floor height, use                     |
| Roof              | flat, gabled, hipped, skillion, vaulted; angle, height, overhang, direction (ridge or slope, where relevant) |
| Envelope          | window-to-wall ratio (%)                                          |
| Podium (optional) | podium storeys, floor-to-floor height, use, setback of the storeys above |

**Site.** The site panel holds:

- the location (a name, plus latitude and longitude in decimal degrees)
- **North:** the bearing of true north, clockwise from the model's +Y axis
  (0° means +Y is north)
- the site width and depth, which drive plot ratio and site coverage

North does three things:
- rotates the north arrow beside the site
- sets which façades count as N, E, S or W
- with the latitude, places the sun

The shadows show the sun at solar noon on an equinox: elevation 90° − |latitude|,
coming from the equator side. The longitude is stored for later analysis but
doesn't affect the model yet.

The site defaults to latitude 45°, longitude 0°, so set your own location.

**Roof angle and height.** Both can be edited. They describe the same roof,
so whichever one you change last drives it (it is highlighted with a •), and
the other is recalculated from the roof's span. For example, if height drives
and you widen the house, the height stays fixed and the angle flattens.

- **Angle** is the slope of a gabled, hipped or skillion roof. For a vault it is
  the springing angle at the eave: 90° gives a semicircle.
- **Height** is the rise from the wall top to the ridge. For a skillion it is
  the rise from the low edge to the high edge.
- Maximum angles: 75° for gabled and hipped, 60° for skillion, 90° for vaulted.
  If the requested height needs a steeper angle, the roof is capped at the
  maximum and the app shows a warning.

**Direction.** On rectangular footprints you choose the ridge direction for
gabled and vaulted roofs (along the longer side, the default, or along width
or depth), and which way a skillion
falls (front, back, left or right). A hipped roof always runs its ridge along
the longer side. On L, U, T and courtyard footprints the wings fix the ridges,
so the direction control is hidden.

**Roofs on every footprint.** L, U, T and courtyard footprints get cross roofs
with proper valleys. Round footprints get a cone (gabled or hipped) or a dome
(vaulted). Skillion roofs are built on rectangles only; other footprints fall
back to gabled (conical on round footprints) and the app shows a warning.
Projects saved with an earlier version are converted on load: shed becomes
skillion, gambrel becomes gabled, and mansard becomes hipped.

Uses: residential, office, retail, hotel, education, car park. Each use has its
own colour, and GFA is reported per use.

**Interaction:** click a building in the view, or in the list, to edit it. You
can add, duplicate and delete buildings. The project is saved automatically in
your browser's `localStorage`.

**Outputs:**

- Project file: save and open as `.json`.
- STEP export of every floor and roof solid, built by the OCCT STEP writer. It opens in
  Rhino, Revit, FreeCAD, or Chili3D itself.
- Metrics CSV with one row per building, including façade and window area per
  orientation.

## Carbon factors

**Carbon factors** in the top bar opens the embodied carbon factor library: the
NABERS 2026.3 factors (A1–A3) plus any you add. The data lives in
[`data/carbon/`](data/carbon/README.md). In the library you can:

- **Search and filter** by name, type or source, and see each factor's values per
  declared unit and per kg, its data quality and its reference. Its density and
  thermal conductivity λ are shown too, each with where it comes from (NABERS, NCC 2025
  Specification 36, or your own reference).
- **＋ New factor:** add your own, for example from an EPD. Only the name, the
  declared unit and the default kgCO2e per unit are required. The id is generated
  from the type and name. Density, λ and their reference are optional.
- **Override…** a factor from the files. Your value replaces it under the same id,
  and the factor shows an *override* badge and the value it replaced. **Copy as
  new…** starts a new factor from an existing one.
- **Edit** or **Delete** the factors you added. Deleting an override brings the
  original value back.
- **Import…** a JSON file in `custom.json` format. **Export custom.json** downloads
  `data/carbon/custom.json` merged with the factors added in this browser.

Factors you add are kept in this browser's `localStorage`, shared by every project
opened in it. To make them permanent and available to everyone, export
`custom.json`, replace `data/carbon/custom.json` with it, run
`python tools/carbon_db.py check`, and then clear the browser factors.

## Metrics

| Metric        | Definition                                                     |
|---------------|----------------------------------------------------------------|
| Footprint     | Area of the base footprint face                                |
| GFA           | Σ floor-plate area × floors (gross, to the external face). Roof space is not counted |
| Eave / ridge height | Wall-top height / highest point of the roof              |
| Volume        | Σ solid volume of every storey + roof volume                   |
| Roof volume   | Volume enclosed by a pitched roof above the wall top           |
| Façade area   | Σ footprint perimeter × storey height (courtyard walls included) + gable / shed end walls |
| Roof area     | Flat: exposed horizontal area (top roof + podium terrace). Pitched: sloped roof surface + podium terrace |
| Window area   | Façade area × window-to-wall ratio (applied to the whole façade, gable walls included) |
| Façade / windows by orientation | Each wall's area binned by the true bearing it faces: N 315–45°, E 45–135°, S 135–225°, W 225–315° |
| Wall-to-floor | Façade area ÷ GFA                                              |
| Plot ratio    | Total GFA ÷ site area                                          |
| Site coverage | Total footprint ÷ site area                                    |

Pitched-roof quantities come from a copy of the roof built without the eave
overhang, so they describe the building envelope. The overhang is drawn and
exported, but it is not counted in the metrics.

## Code layout

```
index.html          page shell + import map
src/kernel.js       thin wrapper over the Chili3D WASM kernel (memory handling, typed casts)
src/massing.js      parametric definition: footprints, storeys and podium, site, window and orientation metrics
src/roofs.js        roof generation (gabled, hipped, skillion, vaulted, cone, dome) and roof quantities
src/viewer.js       three.js viewport (Z-up), shared per-storey meshes, picking
src/main.js         app state, auto-generated parameter UI, save/open, STEP/CSV export
src/factors.js      loads and queries the embodied carbon factor database
src/factorPanel.js  carbon factor library dialog: browse, add, override, import/export
data/carbon/        factor database as JSON: NABERS 2026.3 (generated) + custom.json (hand-edited); see its README
tools/              import_nabers.py (workbook → JSON), carbon_db.py (Python loader and `check` validator)
vendor/chili3d/     prebuilt chili-wasm.js/.wasm from Chili3D (commit a7a176b)
vendor/three/       three.js r187 (module build + OrbitControls)
```

To add a parameter, add an entry to `BUILDING_PARAMS` in `src/massing.js`. The
panel builds itself from that list. Then use the new value in `generateBuilding`.

### Notes on the Chili3D kernel

- Every kernel object must be freed with `.delete()`. Each building rebuild puts
  its objects in an `Arena` and frees them all at once.
- A `ShapeResult`'s `.shape` lives inside the result object. The
  `TopoDS.face(...)`-style casts *move* the shape into a new owned handle and
  leave the source empty. So cast exactly once, and never cast a shape you still
  need.
- This WASM build has C++ exceptions turned off. If an OpenCascade call fails,
  the whole kernel instance aborts. For that reason the app avoids fragile
  operations: tower setbacks are computed as 2D polygon offsets in JS, not with
  OCCT's offset.
- Roofs use only safe operations: prisms of convex profiles, boolean
  intersection, and fuse (booleans report failure through a status flag instead
  of throwing). A hipped roof is the intersection of two perpendicular gable
  prisms. A vault is an exact circular-arc profile swept along the ridge, and a
  dome is a sphere cut at the eave plane. Arguments to the cone and sphere
  constructors, which can throw, are validated first.

## Licence

The Chili3D kernel files in `vendor/chili3d/` are **AGPL-3.0**. Their licence
text is in `vendor/chili3d/LICENSE`. If you distribute this app, or let others
use it over a network, AGPL obligations apply to the combined work, including
publishing its source. three.js is MIT-licensed.
