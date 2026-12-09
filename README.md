# Rapid Carbon Calculator

A browser app for early-stage building massing and embodied carbon. You model
the buildings on a site parametrically, and the app reports the quantities an
embodied-carbon estimate needs. Next to the model is a database of embodied
carbon factors that you can extend.

![The app with an example project: an office tower on a retail podium, a courtyard housing block, a round hotel, an L-shaped school and three gabled houses on a Melbourne site. Site, building list and parameters are on the left; site summary, GFA by use and the selected building's quantities are on the right.](docs/images/hero.png)

*The example project in [`docs/example-project.json`](docs/example-project.json). To load it, click **Open…** in the app.*

- **Parametric massing.** Six footprint types, five roof types, podiums with
  setbacks, and a window-to-wall ratio. Six uses, each with its own colour.
  The model regenerates live on the
  [Chili3D](https://github.com/xiangechen/chili3d) geometry kernel (OpenCascade
  compiled to WebAssembly), shown with three.js.
- **Quantities from the solid model.** GFA by use, volume, façade and window
  area by orientation, roof area, plot ratio and site coverage.
- **Sun and orientation.** Set the site location and true north. The shadows
  show the noon sun at the equinox.
- **Embodied carbon factors.** All 122 factors of the NABERS National material
  emission factors database 2026.3 (A1–A3). 62 of them also have density and
  thermal conductivity from NCC 2025 Specification 36. Your own factors can be
  added in the app or in JSON.
- **Assemblies.** Walls, roofs, floors and windows built from layers of those
  materials, with a scaled section diagram, kgCO2e/m² and U-value. Starts with
  20 example Australian constructions; build your own in the app.
- **Embodied carbon of the model.** Each building gets an assembly for its walls,
  windows, roof, ground floor and upper floors. The app multiplies each
  assembly's kgCO2e/m² by the matching area from the model and reports tCO2e and
  kgCO2e/m² GFA per building and for the site.
- **Exports.** Project JSON, a STEP file of every solid, and a metrics CSV.

## Run

The app has no build step and no Node.js dependency. Serve the folder over HTTP,
because ES modules and the `.wasm` file cannot load from `file://`:

```powershell
python -m http.server 8173
```

Then open http://localhost:8173. To start from the scene in the image above, click
**Open…** and choose `docs/example-project.json`.

## What you can model

**Layout.** The left panel has three tabs: **Site** (location, north, site size),
**Massing** (the selected building's shape) and **Constructions** (its window-to-wall
ratio and assemblies, see [Embodied carbon of the model](#embodied-carbon-of-the-model)).
The building list stays at the top of the Massing and Constructions tabs. Parameter
groups and the right panel's sections fold away: click their heading. The app
remembers the tab and which groups are open.

**Workflow.** Click **＋ Add building**. The app places a 15 × 30 m (width ×
depth), two-storey, flat-roofed building in the first free spot on the site,
keeping 2 m from other buildings. Then select it and change any parameter:

| Group             | Parameters                                                        |
|-------------------|-------------------------------------------------------------------|
| Placement         | X, Y, rotation                                                    |
| Footprint         | rectangle, L, U, T, courtyard or round; width, depth, wing depth  |
| Storeys           | number of storeys, floor-to-floor height, use                     |
| Roof              | flat, gabled, hipped, skillion, vaulted; angle, height, overhang, direction (ridge or slope, where relevant) |
| Envelope          | window-to-wall ratio (%), on the Constructions tab                 |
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
- Metrics CSV with one row per building, including the assembly ids and carbon
  per element, and façade and window area per
  orientation.

## Carbon factors

**Carbon factors** in the top bar opens the embodied carbon factor library: the
NABERS 2026.3 factors (A1–A3) plus any you add. 62 of the NABERS factors also have
density and thermal conductivity λ from NCC 2025 Specification 36, each value
citing its table and row. The data lives in [`data/carbon/`](data/carbon/README.md),
which explains the sources and how values are matched. In the library you can:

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

## Assemblies

**Assemblies** in the top bar opens the assembly library. An assembly is a wall, roof,
floor or window made of layers, listed from outside to inside. Each layer links to a
material in the carbon factor library. The data lives in
[`data/assemblies/`](data/assemblies/README.md), which also explains the calculations.

For each assembly the window shows:

- **a section diagram:** the layers to scale, with framing, hatches by material and
  numbered markers. Deep air spaces, such as a roof space, are drawn shortened.
- **kgCO2e/m²** (A1–A3), **U-value**, total R, thickness, mass and stored biogenic
  carbon. A **+** marks a total that is incomplete because a layer has no carbon
  factor yet. Insulation, membranes and mortar, which NABERS doesn't cover, use estimated
  factors (`data/carbon/estimates.json`), marked **estimate** in the window.
- **a layer table:** thickness, λ, R and kgCO2e/m² for each layer, plus the surface
  resistances, framing, and items such as reinforcement.

U-values follow ISO 6946, using the combined method for framed layers and the rules for
ventilated air spaces. Windows follow ISO 10077-1, with the glazing from EN 673.

**＋ New assembly**, **Copy as new…** and **Override…** open an editor with a live
section and totals. In the editor you can:

- add material layers, air spaces or gas gaps, and reorder them;
- add framing, extra items (e.g. reinforcement) or an explicit quantity per m² to a layer;
- for windows, set the frame.

Assemblies you add stay in this browser until you export `custom.json`, as for factors.
Check the files with `python tools/assembly_db.py check`.

## Embodied carbon of the model

On the **Constructions** tab, choose an assembly from the library for each element of
the selected building. Each dropdown lists the assemblies of the matching type with
their kgCO2e/m²; **ⓘ** opens the chosen one in the Assemblies window. Under each
dropdown the app shows the area, the carbon and the U-value.

| Element      | Assembly type | Area                                                     |
|--------------|---------------|----------------------------------------------------------|
| External walls | wall        | façade area − window area (gable walls included)          |
| Windows      | window        | façade area × window-to-wall ratio                        |
| Roof         | roof          | roof over the top storey                                  |
| Ground floor | floor         | footprint area (on-ground floors are listed first)        |
| Upper floors | floor         | GFA − footprint area (on-ground floors are not offered)   |

**Podiums.** A building with a podium gets a second group, **Podium**, with its own
walls, windows, terrace (the podium roof outside the storeys above) and floors above
the ground floor. Each starts on **Same as above** and uses the assembly chosen for the
storeys above until you pick another. The elements above then count only the storeys
above the podium, and the ground floor belongs to the podium.

Carbon = area × the assembly's kgCO2e/m² (A1–A3, default factor values). The right
panel shows the site total, kgCO2e/m² GFA, and a table per element for the selected
building (or a bar per building when nothing is selected). A **+** marks an incomplete
total: an element with area has no assembly, or an assembly has a layer without a
carbon factor.

- **Apply to all buildings** gives every building the selected building's assemblies.
- **＋ Add building** and **Duplicate** copy the selected building's assemblies.
- Totals update when you edit assemblies or factors in their windows.
- The window-to-wall ratio is the same for the podium and the storeys above.
- Structure, services and stages beyond A1–A3 are not counted.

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
src/main.js         app state, left-panel tabs, auto-generated parameter UI, save/open, STEP/CSV export
src/carbon.js       construction slots of a building and its embodied carbon (area × assembly kgCO2e/m²)
src/factors.js      loads and queries the embodied carbon factor database
src/factorPanel.js  carbon factor library dialog: browse, add, override, import/export
src/assemblies.js   assembly database and calculation: kgCO2e/m², U-value (ISO 6946, ISO 10077-1, EN 673)
src/assemblyPanel.js assembly library dialog: browse, layer editor, import/export
src/sectionDiagram.js SVG section of an assembly
data/carbon/        factor database as JSON: NABERS 2026.3 (generated), estimates.json (EPD-based estimates), custom.json (hand-edited),
                    NCC 2025 density / conductivity; see its README
data/assemblies/    assemblies as JSON: example library + custom.json, linked to the factors; see its README
tools/              import_nabers.py (workbook → JSON), carbon_db.py and assembly_db.py (Python loaders and `check` validators)
docs/               example project and README images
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

Data in `data/carbon/`:

- **Emission factors:** from the NABERS National material emission factors
  database (NSW Government). Check NABERS's terms before redistributing them.
- **Density and thermal conductivity:** cited from the National Construction
  Code 2025, © Commonwealth of Australia and the States and Territories,
  published by the Australian Building Codes Board, licensed CC BY-ND 4.0.
