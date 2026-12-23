# Step 7: Better assembly diagrams

> Clearer, more detailed section diagrams in the Assemblies window.

Read [the conventions](README.md#conventions-for-every-step) first. Independent of the other
steps.

## What exists

- `src/sectionDiagram.js`: `sectionSvg(assembly, calcAssembly(assembly, fdb), { title })` returns
  an SVG 600 × 300. One band per layer, to scale with a minimum of 4 px, air spaces deeper than
  120 mm drawn shortened; `family(layer, factor)` picks a hatch and colour (`FAMILY_FILL`) from the
  layer and its factor; framing drawn across the insulation layer; numbered markers placed by a
  small label-spreading routine; walls and windows outside → inside left to right, roofs top-down,
  floors with the walking surface on top.
- `src/assemblyPanel.js` shows the diagram above a layer table (thickness, λ, R, kgCO2e/m²) and
  in the editor with a live preview.
- The assembly data (`data/assemblies/schema.json`) has layers with `thickness`, `kind`
  (`material`, `air`, `gas`), optional `bridge` (framing with a `fraction`), `items`, and for
  windows a frame.

## Goal

A section diagram a designer could put in a report: readable at a glance, correct in what it
shows, and consistent across walls, roofs, floors and windows.

## Before you start

Open the Assemblies window in the running app (preview server `rapid-carbon-calculator`) and
screenshot the diagram of at least one wall, roof, floor and window, including a framed wall, a
roof with a deep roof space and a glazed unit. List the problems you see, propose the changes
below or others, and agree the list with the user before redrawing.

## Candidate improvements

Pick with the user; implement in this order of value:

1. **Labels in place of numbered markers**: leader lines from each layer to its name and
   thickness, placed outside the section on one side, without overlaps (extend the existing
   label-spreading routine). Keep the numbers as an option for small sizes.
2. **Dimensions**: an overall thickness dimension line and per-layer ticks; the shortened air
   spaces drawn with a break symbol and their real depth in the label.
3. **Framing drawn as it is built**: studs, joists or rafters at their spacing (derive from the
   bridge fraction and a nominal width, or add optional `spacing` and `width` to `bridge` in the
   schema), in section, with the insulation between them. A roof shows rafters and a ceiling
   joist zone; a suspended floor shows joists or a slab.
4. **Material hatches** closer to drawing conventions (e.g. AS 1100 / ISO 128 practice): concrete
   stipple, brick diagonal hatch, insulation as the wavy batt line or crossed rigid board, timber
   end grain, glass as thin lines. Readable in greyscale, and the colours from `FAMILY_FILL` kept
   as a tint.
5. **Windows**: a frame profile and the glazing unit (panes, gaps, gas named, low-e coating
   marked on the right face) rather than plain bands.
6. **Temperature profile** (optional, valuable): a line across the section of the steady-state
   temperature at a chosen inside/outside temperature (default the site's heating design
   temperature, if known, and 20 °C), from each layer's R. It shows where the insulation does the
   work; `calcAssembly` has the R-values.
7. **Export**: download the diagram as SVG and PNG from the Assemblies window.

Keep it responsive: the window is narrow on small screens; the SVG scales with its viewBox, and
text stays at least 10 px when shown at its usual size. Keep `sectionSvg`'s signature so callers
don't change (add options).

## Acceptance criteria

- Every assembly in `data/assemblies/library.json` draws without overlapping labels or text
  cut off (check them all; a test can list the label boxes).
- Layers keep their order and scale; the overall dimension equals the assembly's thickness.
- The editor's live preview stays fast while typing (no visible lag with 10 layers).
- The diagram reads well printed in greyscale (the app has no dark theme today).

## Tests

- `tests/browser/section.test.js`: for every library assembly, `sectionSvg` returns an SVG with
  one band per layer, labels inside the viewBox and not overlapping, the dimension text equal to
  the thickness, and the temperature profile monotonic between surfaces (if built).
- Screenshots of the four kinds of assembly, before and after, in the PR description.

## Out of scope

Plan details, junctions and thermal-bridge drawings, and 3D views of the assembly.
