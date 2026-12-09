# Rapid Carbon Calculator — Massing

A minimal browser app for parametric building massing. It uses the
[Chili3D](https://github.com/xiangechen/chili3d) geometry kernel (OpenCascade
compiled to WebAssembly) for the solids and three.js for the 3D view.

You set a site and a few buildings, change parameters with sliders, and the
massing regenerates live. Areas, volumes and the façade quantities come straight
from the BRep model. They are the inputs a later embodied-carbon calculation needs.

## Run

The app has no build step and no Node.js dependency. Serve the folder over HTTP,
because ES modules and the `.wasm` file cannot load from `file://`:

```powershell
python -m http.server 8173
```

Then open http://localhost:8173.

## What you can model

Each building is a **podium** plus an optional **tower** set back from the podium
edge, stacked floor by floor.

| Group     | Parameters                                                        |
|-----------|-------------------------------------------------------------------|
| Placement | X, Y, rotation                                                    |
| Footprint | Rectangle, L, U, T, courtyard or round; width, depth, wing depth  |
| Podium    | floors, floor-to-floor height, use                                |
| Tower     | floors, floor-to-floor height, setback, use                       |
| Site      | width, depth (used for plot ratio and site coverage)              |

Uses: residential, office, retail, hotel, education, car park. Each use has its
own colour, and GFA is reported per use.

**Interaction:** click a building in the view, or in the list, to edit it. You
can add, duplicate and delete buildings. The project is saved automatically in
your browser's `localStorage`.

**Outputs:**

- Project file: save and open as `.json`.
- STEP export of every floor solid, built by the OCCT STEP writer. It opens in
  Rhino, Revit, FreeCAD, or Chili3D itself.
- Metrics CSV with one row per building.

## Metrics

| Metric        | Definition                                                     |
|---------------|----------------------------------------------------------------|
| Footprint     | Area of the base footprint face                                |
| GFA           | Σ floor-plate area × floors (gross, to the external face)      |
| Volume        | Σ solid volume of every storey                                 |
| Façade area   | Σ footprint perimeter × storey height (courtyard walls included) |
| Roof area     | Exposed horizontal area (tower roof + podium terrace)          |
| Wall-to-floor | Façade area ÷ GFA                                              |
| Plot ratio    | Total GFA ÷ site area                                          |
| Site coverage | Total footprint ÷ site area                                    |

## Code layout

```
index.html          page shell + import map
src/kernel.js       thin wrapper over the Chili3D WASM kernel (memory handling, typed casts)
src/massing.js      parametric definition: footprints, setbacks, podium/tower stacking, metrics
src/viewer.js       three.js viewport (Z-up), shared per-storey meshes, picking
src/main.js         app state, auto-generated parameter UI, save/open, STEP/CSV export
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

## Licence

The Chili3D kernel files in `vendor/chili3d/` are **AGPL-3.0**. Their licence
text is in `vendor/chili3d/LICENSE`. If you distribute this app, or let others
use it over a network, AGPL obligations apply to the combined work, including
publishing its source. three.js is MIT-licensed.
