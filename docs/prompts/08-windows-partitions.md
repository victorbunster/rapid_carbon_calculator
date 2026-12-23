# Step 8: Custom windows and internal partitions

> Windows placed and sized by façade rather than only a window-to-wall ratio; internal walls
> and their carbon.

Read [the conventions](README.md#conventions-for-every-step) first. Independent, but if step 1
added solar gains, windows by orientation feed them directly.

## What exists

- One window-to-wall ratio per building: `wwr` in `BUILDING_PARAMS` (`src/massing.js`, group
  "Envelope", shown on the Constructions tab), applied to the whole façade, gable walls
  included, and to the podium too. `generateBuilding` returns `wwr`, `windowArea`, and
  `facadeElements` (`[area, bearing]` per wall piece, from `wallElements(geom, height)`), which
  `byOrientation(elements, north)` bins into N, E, S, W.
- `src/carbon.js` `SLOTS`: `wall` and `window` areas are façade × (1 − wwr) and façade × wwr;
  the podium has its own slots. `src/thermal.js` uses the same slots.
- The viewer (`src/viewer.js`) draws storeys as solids with no windows.
- No internal walls anywhere.

## Goal

Two features, in two commits or two pull requests (ask the user which):

1. **Windows by façade.** The user can set the window share per orientation (N, E, S, W), and
   per façade of a building if they want, instead of one ratio; optionally as explicit window
   sizes (width × height × count, sill height) per façade. Window and wall areas follow, in
   carbon, thermal and the CSV, and the viewer shows the windows.
2. **Internal partitions.** Internal walls counted by area, with an assembly, so their embodied
   carbon (and their life cycle replacements, if step 5 is done) is included.

## Recommended design: windows

### Levels of detail

Keep the single ratio as the default; each level overrides the one before:

1. `wwr` (today).
2. `wwrByOrientation: { N, E, S, W } | null`: a ratio per orientation band.
3. `windows: [{ facade, width, height, count, sill, storeys }] | null`: explicit windows on a
   named façade. Façades need stable ids: number the footprint's edges in outline order
   (`outline(b)` in `src/massing.js`) and label them by bearing in the UI ("Edge 3 · faces NE").
   Explicit windows must fit: total window width per storey ≤ the edge length minus margins, and
   height ≤ floor-to-floor minus sill; clamp and warn as roofs do.

Compute windows per façade piece in `generateBuilding`, so `facadeElements` carries `[area,
bearing, windowArea]` and `windowArea` sums them. Gable walls: no windows unless the user adds
them (today they get the ratio; keep that for level 1 so old results don't change, and state the
rule for levels 2 and 3).

### Downstream

- `SLOTS` wall and window areas use the computed window area, not façade × wwr. The podium gets
  its own value per level, or "same as above".
- The Area tab's façade-by-orientation table shows the real window area per orientation.
- If step 1 added solar gains, use the window area per orientation.

### Viewer

Draw windows as thin inset panels on the façade (three.js only, not kernel geometry), grouped
into bands per storey for ratio-based levels and as rectangles for explicit windows. Keep the
STEP export as it is unless the user asks for windows in it (it would need booleans; see the
kernel notes in the root README).

### UI

On the Constructions tab, the **Envelope** group gets a mode selector (one ratio / by
orientation / by façade), the fields for that mode, and the resulting window area per
orientation.

## Recommended design: partitions

- A new assembly type `partition` (add to `TYPES` in `src/assemblies.js`, `HEAT_FLOW` horizontal,
  internal surface resistances on both sides, the schema and `tools/assembly_db.py`), with a few
  example assemblies (timber stud and plasterboard, steel stud, blockwork, CLT), each citing its
  build-up as the existing library does.
- Partition area per building = partition **density** (m of wall per m² of GFA) × GFA × the
  storey height (less the slab), by use. Defaults per use (residential, office, retail, hotel,
  education, car park) from a cited source or labelled assumptions, editable per building.
  Optionally, an explicit total length per storey instead.
- A new slot `partition` in `SLOTS` (type `partition`, area as above), shown on the Constructions
  tab and in the Embodied tab. It is internal: not part of the thermal envelope.

## Acceptance criteria

- With level 1, results are exactly as before (open the example project and compare the CSV).
- Setting the north windows to 60 % and the others to 20 % changes window area per orientation,
  the window and wall carbon, and the heat loss accordingly.
- Explicit windows that don't fit are clamped with a warning.
- Partitions appear with area, carbon and the `+` marker if no assembly is chosen; projects saved
  earlier open with no partition assembly and the same totals, the partition marked as not set
  (decide with the user whether an unset partition makes the total incomplete).

## Tests

- `tests/browser/windows.test.js`: window area per level on a rectangle and an L footprint, the
  fitting and clamping rules, orientation binning with north rotated.
- Partition area for each use; `tools/assembly_db.py check` on the new type.

## Out of scope

Doors, shading devices (NABERS has an External shading type, a possible later step), skylights,
and windows on roofs.
