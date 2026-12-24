# Rapid Carbon Calculator

A browser app for early-stage building design: massing, embodied carbon and thermal
demand. You place the site with a built-in place search and map, then model its
buildings parametrically. Each building gets walls, windows, roofs and floors from an
assembly library with kgCO2e/m² and U-values. As you change the scheme, the app reports
its areas, its embodied carbon (A1–A3), its heating and cooling demand, using degree
days from the site's climate, the energy its heating and cooling systems use, and the carbon
of that energy from the site's grid and fuels. It runs entirely in the browser, with no account and no
install. The site's climate comes from the free Open-Meteo weather service; everything
else works offline.

**Try it:** https://victorbunster.github.io/rapid_carbon_calculator/

![The app with a Melbourne city block: a 15-storey office tower on a two-storey retail podium beside an L-shaped, seven-storey apartment block over ground-floor shops. On the left, the Site tab with the place search and a map of Melbourne; on the right, the results panel.](docs/images/hero.png)

*Part of a city block in Melbourne: an office tower on a retail podium, and apartments over shops in CLT. The project is
[`docs/example-project.json`](docs/example-project.json); to load it, click **Open…** in the app.*

- **Parametric massing.** Six footprint types, five roof types, podiums with
  setbacks, and windows: one window-to-wall ratio, a ratio per orientation, or windows sized
  and placed per façade, drawn in the 3D view. Six uses, each with its own colour.
  The model regenerates live on the
  [Chili3D](https://github.com/xiangechen/chili3d) geometry kernel (OpenCascade
  compiled to WebAssembly), shown with three.js.
- **Quantities from the solid model.** GFA by use, volume, façade and window
  area by orientation, roof area, plot ratio and site coverage.
- **Site location.** Search about 172,000 cities, towns and suburbs worldwide
  (GeoNames), or click a map (MapLibre over Natural Earth). Search and map are
  self-hosted: no geocoding API or tile service. The site records the place's
  coordinates, elevation, region and country.
- **Site climate.** Once the location is set, the Site tab shows its climate from the
  [Open-Meteo](https://open-meteo.com/) historical weather API (ERA5-Land and ERA5
  reanalysis, free plan, no key): heating and cooling degree days (HDD, CDD) with
  adjustable base temperatures, monthly temperatures, design temperatures, rain, solar
  radiation, humidity, wind and the Köppen–Geiger class. The result is saved with the
  project for the thermal-demand estimate.
- **Sun and orientation.** Set the site location and true north. The shadows
  show the noon sun at the equinox.
- **Embodied carbon factors.** All 122 factors of the NABERS National material
  emission factors database 2026.3 (A1–A3). 62 of them also have density and
  thermal conductivity from NCC 2025 Specification 36. Your own factors can be
  added in the app or in JSON.
- **Assemblies.** Walls, roofs, floors, windows and partitions built from layers of
  those materials, with kgCO2e/m², U-value and a section diagram drawn to scale (labels,
  dimensions, framing at its spacing, a temperature profile; SVG and PNG export). Starts
  with 24 example Australian constructions; build your own in the app.
- **Embodied carbon of the model.** Each building gets an assembly for its walls,
  windows, roof, ground floor and upper floors. The app multiplies each
  assembly's kgCO2e/m² by the matching area from the model and reports tCO2e and
  kgCO2e/m² GFA per building and for the site.
- **Thermal demand.** Heating and cooling demand by a monthly method with solar gains through
  the windows (by orientation, g-value, frame share and overshading) and internal gains, from
  the site's monthly temperatures and solar radiation and each building's heat loss (U-values
  of its assemblies plus ventilation). Degree days, without gains, remain an option.
- **Heating and cooling systems.** Each building gets a heating and a cooling system (heat
  pumps, boilers, chillers, district heating and more). The app divides its demand by the
  system's seasonal efficiency (SCOP, SEER, boiler efficiency) and reports delivered energy by
  energy carrier, per year and per month. Defaults are the EU ecodesign minimums; enter a
  product's own value.
- **Operational carbon.** Delivered energy × the emission factor of each energy carrier at the
  site, chosen from its location: Australian states from the NGA Factors, other countries'
  grids from Ember. Scope 1 and 2 and scope 3 are reported apart; any factor can be overridden.
- **Roof PV.** Turn PV on per building: the app finds the roof's planes, their tilt and
  orientation, and estimates the panels' monthly output from the site's solar radiation. PV used
  in the building comes off its grid electricity; exported PV and the grid carbon it may avoid
  are shown apart. The panels, mounting and inverters add their embodied carbon to the
  building's, with an indicative carbon payback.
- **Whole-life carbon.** Embodied and operational carbon over a 60-year study period by EN 15978
  stage: A1–A3, transport (A4), construction (A5), replacements (B4), operational energy (B6) and
  end of life (C1–C4), with the PV export credit (D) shown apart. Each stage can be turned off;
  charts show it by stage and over time.
- **Exports.** Project JSON, a STEP file of every solid, and a metrics CSV.
- **Reset.** One click starts the project again from scratch.

## Run

The app is published on [GitHub Pages](https://victorbunster.github.io/rapid_carbon_calculator/)
(see [Host on GitHub Pages](#host-on-github-pages)).

To run it locally you need only Python 3.10+ and its standard library: the app has no
build step and no Node.js dependency. Once, build the place search index (downloads about 14 MB
from GeoNames and takes about 15 seconds; see [`data/geo/`](data/geo/README.md)):

```powershell
python tools/geodata.py update --only geonames
```

(The map layers are in the repository already.) Then start the app's server, which serves the folder plus the place search API:

```powershell
python tools/serve.py
```

Then open http://localhost:8173. To start from the scene in the image above, click
**Open…** and choose `docs/example-project.json`.

A plain static server (`python -m http.server 8173`) also runs the app. Place search then
uses the static index in `data/geo/search/` if you have built it (see below); without it you
can still type coordinates or click the map.

## Host on GitHub Pages

GitHub Pages serves only files, so place search there runs in the browser. The app searches a
static copy of the place index: JSON files split by name prefix, with the same ranking and the
same results as the server. The app uses the server when it runs, and the static index otherwise.

`.github/workflows/pages.yml` publishes the site on every push to `main`. It runs the tests,
downloads GeoNames and builds the static index (about 70 MB, so it is not committed), assembles
the site with `tools/build_site.py`, and deploys it. Nothing is requested from GeoNames while
the site is used. To set it up once: in the repository, open **Settings → Pages**, and under
**Build and deployment** set **Source** to **GitHub Actions**. To refresh the GeoNames data, run
the workflow again from the **Actions** tab.

To try the Pages build locally:

```powershell
python tools/geodata.py build --only static
```

```powershell
python tools/build_site.py _site
```

```powershell
python -m http.server 8180 --directory _site
```

Then open http://localhost:8180. A typical search downloads one name file (under 1 KB to
140 KB) and the place files of its results (about 10 KB each). The first search also loads a
216 KB index.

## What you can model

**Layout.** The left panel has four tabs: **Site** (north and site size at the top,
then location and climate), **Massing** (the selected building's shape),
**Constructions** (its windows and assemblies, see [Windows](#windows) and
[Embodied carbon of the model](#embodied-carbon-of-the-model)) and **Systems** (its heating
and cooling systems, see [Delivered energy](#delivered-energy)). The building list stays at
the top of every tab but Site.

Two optional tools that most projects won't need open in their own windows from the top bar:
**Reuse** (an existing building kept and adapted, see [Adaptive reuse](#adaptive-reuse)) and
**Compare** (design options side by side, see [Design options](#design-options)). Once an
option is saved, the **Option** bar above the left tabs shows which one is open.

The right panel has five tabs for the results:

| Tab          | Shows                                                                                   |
|--------------|-----------------------------------------------------------------------------------------|
| **Area**     | site summary (GFA, plot ratio, coverage, height, volume, façade and window area), GFA by use, the selected building's metrics, façade by orientation |
| **Embodied** | embodied carbon (A1–A3) of the site, a bar per building, and the selected building's carbon per element, with roof PV (see [Embodied carbon of roof PV](#embodied-carbon-of-roof-pv)) |
| **Thermal**  | heating and cooling demand, the heat loss coefficient and monthly demand (see [Thermal demand](#thermal-demand)) |
| **Energy**   | delivered energy by end use and energy carrier, roof PV generation, self-use and export, operational carbon and the emission factors used, the selected building's systems, and delivered energy, PV and carbon per month (see [Delivered energy](#delivered-energy), [Roof PV](#roof-pv) and [Operational carbon](#operational-carbon)) |
| **Life cycle** | whole-life carbon over the study period by stage, cumulative over time, and the selected building by element and stage (see [Whole-life carbon](#whole-life-carbon)) |

Parameter groups and the right panel's sections fold away: click their heading. The
app remembers the tabs and which groups are open.

**Reset.** **Reset** in the top bar starts again from scratch: after you confirm, the
buildings, site, climate, thermal settings, emission factor overrides and design options return to the defaults (one 15 × 30 m
building with a reverse-cycle split system on a 60 × 40 m site) and both panels return to their first tabs. It cannot be
undone, so **Save** first to keep the project. Your own carbon factors and assemblies
are kept.

**Workflow.** Click **＋ Add building**. The app places a 15 × 30 m (width ×
depth), two-storey, flat-roofed building in the first free spot on the site,
keeping 2 m from other buildings. Then select it and change any parameter:

| Group             | Parameters                                                        |
|-------------------|-------------------------------------------------------------------|
| Placement         | X, Y, rotation                                                    |
| Footprint         | rectangle, L, U, T, courtyard or round; width, depth, wing depth  |
| Storeys           | number of storeys, floor-to-floor height, use                     |
| Roof              | flat, gabled, hipped, skillion, vaulted; angle, height, overhang, direction (ridge or slope, where relevant) |
| Envelope          | windows: one ratio, by orientation or by façade, on the Constructions tab (see [Windows](#windows)) |
| Podium (optional) | podium storeys, floor-to-floor height, use, setback of the storeys above |

**Site.** The Site tab holds, from the top:

- **North:** the bearing of true north, clockwise from the model's +Y axis
  (0° means +Y is north)
- **Site width** (along X) and **site length** (along Y), which drive plot ratio and
  site coverage
- the location, set with the location picker (see [Site location](#site-location))
- the climate of that location (Open-Meteo)

North does three things:
- rotates the north arrow beside the site
- sets which façades count as N, E, S or W
- with the latitude, places the sun

The shadows show the sun at solar noon on an equinox: elevation 90° − |latitude|,
coming from the equator side. The longitude and elevation are stored for later
analysis but don't affect the model yet.

The site defaults to latitude 45°, longitude 0°, so set your own location.

## Site location

The **Location** group on the Site tab sets where the site is.

**Australia only, for now.** The embodied carbon factors (NABERS) are Australian, so sites are
limited to Australia until factors for other countries are in. The search offers only
Australian places, typed coordinates outside Australia are not offered, and a map pick outside
Australia is refused: first by a box around the mainland, Tasmania and the Torres Strait, then,
inside the box, by the country of the nearest place (which rules out southern Papua New Guinea
and Timor). A project saved earlier with a site elsewhere keeps it, with a warning. To open the
whole world again, set `SUPPORTED_COUNTRIES` in [`src/location/region.js`](src/location/region.js)
to `null`; add a country's code (and a box in `COUNTRY_BOUNDS`) to allow it.

The ways to set it:

- **Search** for a city, town or suburb by name, in any spelling GeoNames knows
  (`São Paulo`, `Sao Paulo`, `Москва`, `Muenchen`). Add a region or country to narrow it
  down: `Richmond, Victoria`, `Richmond VIC`, `Paris Texas`, `Springfield, IL, USA`.
  Use ↑ ↓ and Enter, or click a suggestion.
- **Type coordinates** in the search box (`-37.81, 144.96`, `37.81 S 144.96 E`,
  `37°48′49″S 144°57′47″E`) or in the latitude and longitude fields.
- **Click the map**, or drag the marker. The pin is named after the nearest place within
  10 km, and takes that place's region and country.

The panel then shows the place's region and country, its coordinates, its elevation and a
link to its GeoNames record. A searched place's elevation comes from GeoNames: surveyed where
known, else from a terrain model (SRTM). A pin or typed coordinates have no elevation until
you enter one. You can rename the location; the name is only a label.

The location is saved with the project in `site`: `name`, `latitude`, `longitude` and
`elevation`, plus a `place` object with the GeoNames id, country, region, time zone and how
the location was chosen. Projects saved earlier keep their name and coordinates.

### For other modules

Location search, the map and climate data are separate modules with small interfaces, so
other parts of the app can reuse them:

| Module | Interface |
| --- | --- |
| `src/location/location.js` | the `Location` object (JSDoc typedef) and coordinate handling: validate, wrap, parse and format coordinates; `siteLocation(site)`, `applyLocationToSite(site, location)` |
| `src/location/locationService.js` | `createLocationService()` → `search(text)`, `get(id)`, `nearest(lat, lon)`, `status()`: the client of `/api/location/*` |
| `src/location/staticSearch.js` | `createStaticLocationService()`: the same interface over the static index in `data/geo/search/`, for static hosts |
| `src/location/autoService.js` | `createAutoLocationService()`: the server's search when it runs, else the static one; what the app uses |
| `src/location/locationMap.js` | `createLocationMap(element, { onPick })` → `setLocation(location)`, `destroy()`: MapLibre over the Natural Earth layers |
| `src/location/locationPicker.js` | `createLocationPicker(element, { service, createMap, onChange, scope })`: the whole picker; knows nothing about projects. `scope` limits it to some countries |
| `src/location/region.js` | `SUPPORTED_COUNTRIES` (now `["AU"]`, `null` for anywhere) and `regionScope(countries)`: the countries a site may be in, for the picker |
| `src/climate/climate.js` | `climateQuery(location, { period, heatingBase, coolingBase })`, `recentPeriod(years)`, the `ClimateSummary` typedef; `createClimateService()` is the client of the server's `/api/climate` stub |
| `src/climate/openMeteo.js` | `createOpenMeteoClimateService()` → `dataset(query)` (daily series, cached), `summary(query)`, `cached(query)`: the Open-Meteo provider the app uses |
| `src/climate/climateStats.js` | `degreeDays(dataset, { base, kind })`, `climateSummary(dataset, bases)`, `koppen(T, P, lat)`: pure statistics on a daily series |
| `src/climate/climatePanel.js` | `createClimatePanel(element, { service, onChange })` → `set(location, stored)`: the Site tab's Climate group |
| `tools/locations.py`, `tools/climate.py` | the same search and climate interfaces in Python, behind `tools/serve.py` |

When the site's location changes, the app sends a `sitelocationchange` event on `window` with the
`Location` as `detail`. When its climate summary changes, it sends `siteclimatechange` with the
`ClimateSummary`, and stores `{ settings, summary }` in `project.site.climate` (so it is in a saved
project's `.json`):

```js
window.addEventListener("siteclimatechange", (e) => {
    const { hdd, cdd } = e.detail; // { base, annual, monthly[12], byYear } in K·day
});
// Degree days at another balance point, from the same daily data (no new request once cached):
import { climateQuery, recentPeriod } from "./climate/climate.js";
import { degreeDays } from "./climate/climateStats.js";
import { createOpenMeteoClimateService } from "./climate/openMeteo.js";
const ds = await createOpenMeteoClimateService().dataset(climateQuery(location, { period: recentPeriod(10) }));
const hdd15 = degreeDays(ds, { base: 15.5, kind: "heating" });
```

#### Climate data: Open-Meteo

The browser calls `https://archive-api.open-meteo.com/v1/archive` directly, so it works on the
static site too. Two requests run in parallel: daily mean, maximum and minimum temperature from
**ERA5-Land** (0.1°, ≈9 km), and precipitation, shortwave radiation, relative humidity and wind
from **ERA5** (0.25°), which Open-Meteo's ERA5-Land archive does not carry. Where ERA5-Land has no
data (sea, small islands) the temperatures come from ERA5 as well, with a note. The site's
elevation, when known, is passed on so Open-Meteo corrects the temperature for it. Daily values
are aggregated in the site's time zone.

- **Degree days** use the daily-mean method (as in EN ISO 15927-6): HDD = Σ max(0, base − Tmean),
  CDD = Σ max(0, Tmean − base), in K·day. Bases default to 18 °C and can be set separately.
  Monthly values are averages over the period's years; the tiles also show the range of the
  yearly totals.
- **Design temperatures** are approximated from daily extremes: 0.4 % of days have a minimum
  below the heating design value, and 0.4 % a maximum above the cooling one. For final design,
  use hourly-based data (ASHRAE, or the national standard).
- **Periods**: the last 10 whole years (default), the last 20, or the 1991–2020 normal.
- **Free-plan limits** are per IP address, so everyone on one network shares them: 600 calls a
  minute, 5,000 an hour, 10,000 a day, where a request costs days/14 × variables/10 calls.
  Ten years cost ≈183 calls, twenty ≈365, 1991–2020 ≈548. To stay well inside them the daily
  data of the last five locations is cached in `localStorage` (about 110 kB for ten years), so
  changing a base temperature or reopening a project makes no request. A 429 answer is shown as
  "limit reached, try again in a minute". The free plan is for **non-commercial use**; commercial
  use needs an Open-Meteo subscription (and its `customer-` API host and key).
- **Attribution**: Open-Meteo data is CC BY 4.0, and the panel credits it and the Copernicus
  ERA5 reanalysis.

The server's `GET /api/climate?lat=&lon=&elevation=` is still a stub that answers
`501 climate_not_available`. It is where a self-hosted ERA5-Land reader (`tools/climate.py`,
`Era5LandProvider`, data in `data/climate/era5-land/`) would go, behind the same `ClimateSummary`.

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
  per element, façade and window area per orientation, the window mode (`ratio`,
  `orientation` or `facade`) and the effective window-to-wall ratio, the partition area and
  length and where the quantity came from (`defaults`, `density` or `length`), the heating and cooling
  systems, delivered energy by end use and by carrier, roof PV (kWp, generation, self-use,
  export and its credit, embodied carbon per item with the factor used, and its payback), the
  embodied carbon with PV, whole-life carbon by stage (`lc_*`: the study period, each stage,
  the total per m² GFA, module D apart and the crossover year), and operational carbon by carrier
  and by scope with the emission factors used.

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
  declared unit and the default kgCO2e per unit are required. Declared units are kg, t,
  m, m², m³, kW (rated power: kW AC for inverters, kWp for PV modules) and unit. The id is generated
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
floor, window or internal partition made of layers, listed from outside to inside (a partition from one face to the other). Each layer links to a
material in the carbon factor library. The data lives in
[`data/assemblies/`](data/assemblies/README.md), which also explains the calculations.

For each assembly the window shows:

- **a section diagram** drawn to scale (see [Section diagrams](#section-diagrams)), with
  **SVG** and **PNG** buttons to download it for a report.
- **kgCO2e/m²** (A1–A3), **U-value**, total R, thickness, mass and stored biogenic
  carbon. A **+** marks a total that is incomplete because a layer has no carbon
  factor yet. Insulation, membranes and mortar, which NABERS doesn't cover, use estimated
  factors (`data/carbon/estimates.json`), marked **estimate** in the window.
- **a layer table:** thickness, λ, R and kgCO2e/m² for each layer, plus the surface
  resistances, framing, and items such as reinforcement.

U-values follow ISO 6946, using the combined method for framed layers and the rules for
ventilated air spaces. Windows follow ISO 10077-1, with the glazing from EN 673.

### Section diagrams

Each diagram is a true-scale section: one scale, in px per mm, along and across the layers,
shown by a scale bar.

- **Layers** keep their order and their thickness. A layer thinner than a pixel, such as steel
  sheeting or a membrane, is drawn as a line at its place. Walls, windows and partitions run
  outside → inside from left to right, roofs have the outside on top, and floors have the
  walking surface on top.
- **Deep air spaces**, such as a roof space or a subfloor, are the one exception. An air
  space deeper than 150 mm, and deeper than 0.6 × the rest of the assembly together, is drawn
  shortened between break lines. Its label says "drawn shortened" and gives its real depth,
  and the overall dimension stays the real total.
- **Framing** (studs, rafters, joists, battens) is cut in section at its member `width` and
  centre-to-centre `spacing`, with any insulation between. The members are drawn as timber end
  grain, or as steel C sections. Without a width and spacing, a member is drawn 45 mm wide (50 mm
  for steel) at the spacing that gives its framing fraction, and the label says "equivalent". The
  heat flow and carbon always use the fraction.
- **Windows** are a vertical section through the head and the sill. The frame is drawn at its
  `depth` and `sightline`, with the glazing unit's panes, gaps (gas named), 8 mm spacer bars and
  low-E coatings (marked on their face, numbered from outside). The glass height is broken. A
  frame with no depth or sightline is drawn at 100 × 50 mm for aluminium, 70 × 65 mm for timber
  or 80 × 60 mm otherwise. These are indicative, and the drawing says so.
- **Labels** with leader lines give each layer's name and thickness, and its framing. The
  editor's live preview uses numbered markers instead.
- **Dimensions:** a tick at every face, each layer's thickness where it fits, and the overall
  thickness. The section's cut edges are drawn with break lines.
- **Hatches** follow drawing practice (AS 1100.301, ISO 128-50): concrete stipple and aggregate,
  45° hatch for brick and block, timber grain, the batt wave for blanket insulation, crossed
  diagonals for rigid boards, and stipple for plasterboard. They are drawn over light tints, so
  the diagram reads in greyscale and in print.
- **Temperature profile:** the steady-state temperature through the assembly, from each
  layer's R and the surface resistances, at 20 °C inside and the site's heating design
  temperature outside (0 °C until the site has a climate). Layers outside a ventilated cavity
  sit at the outside temperature. Through framed layers it follows the insulation between the
  members. Partitions and slabs on ground have no profile.
- Hollow-core planks show a row of cores. These are symbolic: the core size and spacing are not
  in the data.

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
| Windows      | window        | window area (see [Windows](#windows))                     |
| Roof         | roof          | roof over the top storey                                  |
| Ground floor | floor         | footprint area (on-ground floors are listed first)        |
| Upper floors | floor         | GFA − footprint area (on-ground floors are not offered)   |
| Internal partitions | partition | density × floor area × height, by use (see [Internal partitions](#internal-partitions)) |

**Podiums.** A building with a podium gets a second group, **Podium**, with its own
walls, windows, terrace (the podium roof outside the storeys above) and floors above
the ground floor. Each starts on **Same as above** and uses the assembly chosen for the
storeys above until you pick another. The elements above then count only the storeys
above the podium, and the ground floor belongs to the podium.

Carbon = area × the assembly's kgCO2e/m² (A1–A3, default factor values). The right
panel's **Embodied** tab shows the site total and kgCO2e/m² GFA, a bar per building
(tCO2e and kgCO2e/m² GFA), and a table per element for the selected building. A **+**
marks an incomplete
total: an element with area has no assembly, or an assembly has a layer without a
carbon factor. Internal partitions are the exception: with no assembly they are not set and
not counted, and the total stays complete, so projects saved before partitions keep their totals.

- **Apply to all buildings** gives every building the selected building's assemblies.
- **＋ Add building** and **Duplicate** copy the selected building's assemblies.
- Totals update when you edit assemblies or factors in their windows.
- Structure, services and stages beyond A1–A3 are not counted.

## Windows

The **Envelope** group of the Constructions tab sets the selected building's windows at one of
three levels of detail. The window area feeds the window and wall elements, so the embodied
carbon, the heat loss, the life cycle and the CSV follow it.

| Level | Settings | Window area |
|-------|----------|-------------|
| **One ratio** (default) | window-to-wall ratio, %; a podium can have its own | façade × ratio, gable walls included: as before this feature |
| **By orientation** | a ratio for the façades facing N, E, S and W (true bearings 315–45°, 45–135°, 135–225°, 225–315°, from the site's north); a podium can have its own, per orientation | Σ wall × the ratio of the way it faces; gable walls get none |
| **By façade** | rows of windows on a footprint edge: width × height × count per storey, sill height, storeys from–to | Σ count × width × height; gable walls get none |

- Edges are numbered round the footprint in outline order (holes after the outer edge) and
  labelled by the way they face, e.g. "Edge 3 · faces N · 15.0 m". A round footprint has no
  edges: it takes windows by orientation instead.
- Windows that don't fit are clamped, with a warning in the Envelope group: rows on one edge
  and storey share its length less 0.2 m at each end (an assumption, for the wall's return), so
  they are narrowed; a window taller than the storey above its sill is lowered.
- Switching to **By façade** fills in a row per edge of 1.2 × 1.5 m windows that comes close to
  the current ratio.
- The 3D view draws the windows as panels on the walls: a band per storey for the ratios, the
  actual windows by façade. They are not in the STEP export, and gable windows (one ratio) are
  counted but not drawn.

## Thermal demand

The right panel's **Thermal** tab estimates each building's heating and cooling demand. The
**monthly method** (the default) counts the gains, so window size, orientation and glazing
change the demand, not only the heat loss:

- **Heat loss, H = Σ U·A·f + 0.33 × n × V** W/K: fabric plus ventilation. A and U come from the
  same elements and assemblies as the embodied carbon. The ground floor counts with f = 0.5;
  upper and podium floors are internal. V is 0.8 × the built volume. **n**, the air change rate
  (infiltration plus ventilation), is set at the top of the tab.
- **Each month**, with its mean outdoor temperature T<sub>e</sub> and n days (a quasi-steady-state
  method as in SAP 10.2, sections 6 and 8 and Tables 9a and 10a, and the monthly method of
  EN ISO 13790):
  - heating = 0.024 × n × (L − η·G), with L = H × (heating set point − T<sub>e</sub>);
  - cooling = 0.024 × n × (G − η·L), with L = H × (cooling set point − T<sub>e</sub>);
  - η, the utilisation factor, from γ = G/L and a = 1 + τ/15, where τ = C<sub>m</sub> / (3.6 × H)
    hours and C<sub>m</sub> is the thermal mass parameter × GFA. Heating
    η = (1 − γ<sup>a</sup>) / (1 − γ<sup>a+1</sup>); cooling η = (1 − γ<sup>−a</sup>) / (1 − γ<sup>−(a+1)</sup>).
- **Solar gains** through the windows = Σ 0.9 × A<sub>w</sub> × g⊥ × (1 − frame share) × Z × I
  (SAP 10.2 equation 5):
  - each façade's windows count at their true bearing (the site's north applies), whether set
    by one ratio, by orientation or by façade (see [Windows](#windows));
  - I is the month's irradiation on the vertical plane, from the site's horizontal radiation by
    the same method as the roof PV (see [Roof PV](#roof-pv));
  - g⊥, the glazing's total solar energy transmittance at normal incidence, and the frame share
    come from the window assembly. The library's windows declare g⊥ (`glazing_g`); otherwise it
    is estimated from the panes by SAP 10.2 Table 6b: single 0.85, double 0.76, low-E double
    0.63, triple 0.68, low-E triple 0.57;
  - 0.9 turns g⊥ into a typical average over the day's angles of incidence;
  - Z is the overshading factor of SAP 10.2 Table 6d (heavy, more than average, average or
    unknown, very little): 0.77 for heating and 0.9 for cooling at the default "average".
- **Internal gains**: W/m² by use × GFA by use, averaged over all hours of the year. The
  defaults are **estimates** (residential 4, office 7, retail 9, hotel 5, education 6, car park
  1 W/m²; see [`src/gains.js`](src/gains.js) for their basis) and can be changed on the tab.
- **Settings**, at the top of the tab: the method, the air change rate, the heating and cooling
  set points (default 20 °C and 24 °C), the thermal mass (light 100, medium 250 or heavy
  450 kJ/m²K: medium is SAP's indicative value, light and heavy are estimates), the overshading
  and the internal gains by use.

The tab shows the site's demand and gains (kWh or MWh/yr and kWh/m² GFA), the heat loss of each
element of the selected building, its windows by orientation with their solar gains, the share of
its heat need the gains cover, and the demand per month. For an existing building (see
[Adaptive reuse](#adaptive-reuse)) the kept windows use their own glazing; an upgrade's glazing
multiplies its g⊥.

The **degree-day method** remains a choice: Q = 24 × DD × H / 1000 kWh/yr, with the site's heating
and cooling degree days. It has no gains, so heating is overstated and cooling understated. It is
also used when the climate data has no monthly temperatures.

Not included in either: thermal bridges, shading devices (blinds, overhangs, fins) beyond the
overshading factor, set-back periods and intermittent cooling (the set points hold all day), and
gains from pumps and fans. Cooling is for the whole building, cooled all day. A **+** marks an
element with no U-value, or windows with no glazing.

## Delivered energy

On the **Systems** tab, choose a heating and a cooling system for the selected building. The
right panel's **Energy** tab turns the Thermal tab's demand into the energy delivered to the
buildings:

- **Delivered = demand ÷ (seasonal efficiency × distribution efficiency)** kWh/yr, for heating
  and cooling separately, and month by month from the monthly demand.
- The seasonal efficiency is a heat pump's **SCOP**, an air conditioner's or chiller's
  **SEER**, or a boiler's seasonal efficiency **ηs** (fuel on its gross calorific value).
  Electric resistance heating and district heating or cooling count 1.
- Each system takes one **energy carrier**: electricity, natural gas, LPG, heating oil,
  biomass, district heat or district cooling. **No heating** or **No cooling** leaves the
  demand unmet and delivers nothing.

The systems and their defaults are in [`data/hvac/`](data/hvac/README.md). Each default is the
lowest seasonal efficiency the EU ecodesign regulations allow for that kind of product, so most
products do better. Type a product's declared SCOP, SEER or efficiency in the field under the
system to use it for that building; leave the field empty for the default. Heat pump and chiller
values are given in the regulations as primary energy efficiency ηs, so SCOP or SEER = ηs × 2.5.

| Default | Value | Regulation |
| --- | --- | --- |
| Reverse-cycle split heat pump and air conditioner, under 6 kW | SCOP 3.80, SEER 4.60 | (EU) No 206/2012 |
| Air-to-air heat pump and air conditioner, over 12 kW (VRF, packaged) | SCOP 3.43, SEER 4.73 | (EU) 2016/2281 |
| Air-to-water heat pump, low / medium temperature; ground-source heat pump | SCOP 3.13 / 2.75; 3.13 | (EU) No 813/2013 |
| Gas, LPG or oil boiler; non-condensing gas boiler (type B1) | 86 %; 75 % | (EU) No 813/2013 |
| Biomass boiler, over 20 kW | 77 % | (EU) 2015/1189 |
| Air-cooled chiller under / over 400 kW | SEER 4.03 / 4.48 | (EU) 2016/2281 |
| Water-cooled chiller under 400 kW, 400–1500 kW, over 1500 kW | SEER 5.0, 6.3, 6.8 | (EU) 2016/2281 |

The tab shows delivered energy for the site (MWh/yr and kWh/m² GFA) by end use, a table by
energy carrier, the selected building's systems with their demand, efficiency and delivered
energy (or each building, when none is selected), and delivered energy per month. A **+** marks
an incomplete total: a building with heating or cooling demand has no system, or the demand
itself is incomplete.

- New buildings get a reverse-cycle split system for heating and cooling. **＋ Add building**
  and **Duplicate** copy the selected building's systems, and **Apply to all buildings** gives
  every building the selected building's systems.
- Projects saved before systems existed open with no systems, so their results don't change
  until you choose them.
- Not included: everything the Thermal tab leaves out, hot water, lighting and appliances, and
  the effect of part load and of the climate on heat pump efficiency. Fans and pumps count only
  where a system's data gives them; none do by default.

## Operational carbon

The **Energy** tab also turns delivered energy into operational carbon (EN 15978 stage B6):

- **kgCO2e/yr = Σ delivered kWh/yr × kgCO2e/kWh** of each carrier, month by month.
- The factors follow the site's location (Site tab): its state or region first, then its
  country, then a world default. A line under the Site tab's climate names the grid and its
  factor.
- Scope 1 (fuel burnt on site) or scope 2 (electricity bought) and scope 3 (upstream: fuel
  supply and grid losses) are shown apart. **Headline total** chooses what the headline counts:
  scopes 1, 2 and 3 (the default) or scopes 1 and 2.
- **change** next to a factor enters a factor of the project's own, with a note. It is saved
  with the project and counted in full. **Use the default** goes back to the site's factor.

| Where | Electricity | Fuels |
| --- | --- | --- |
| Australia | NGA Factors 2026 by state and territory (location-based scope 2 + scope 3) | NGA Factors 2026 (scope 1 + scope 3; gas scope 3 by state) |
| Other countries | Ember: emissions intensity of generation, latest year (life-cycle, not split by scope) | UK government conversion factors 2026 |
| Nowhere in the data | world average from Ember, with a warning to enter the local grid's factor | as above |

District heat and cooling depend on the network: enter the network's factor. Fuels are per kWh
of gross calorific value, as the boiler efficiencies. The biogenic CO2 of burning wood counts as
zero. The factors, their sources and their limits are in [`data/energy/`](data/energy/README.md).

A **+** marks an incomplete total: a carrier in use has no factor, a factor's scope 3 isn't
published (Tasmania's and the Northern Territory's gas), or delivered energy is incomplete. Not
included: market-based factors (green power, certificates), hourly or marginal factors, future
changes to the grid, and refrigerant leakage (stage B1).

## Roof PV

PV is off for each building until it is turned on in the **Roof PV** group of the **Systems**
tab, so projects saved before PV open unchanged. The **Energy** tab shows the PV and its
effect.

- **Roof planes.** The app groups the roof's faces into planes by tilt and orientation: two
  for a gable, four for a hip, up to eight sectors and a flat part for a vault or dome. A flat
  roof, and the podium terrace around a pitched one, are one flat plane.
- **Panels.** On a pitched plane they lie on the roof over its usable share (80 % by default).
  On a flat plane they stand in rows facing the equator at the panel tilt (10°), covering the
  row coverage (70 %) of the usable share (60 %). Planes facing away from the equator (south in
  the southern hemisphere, north in the northern) are left out unless **All roof planes** is
  chosen; east and west planes count. The usable shares are assumptions: enter the building's
  own.
- **kWp = panel area × module efficiency** (20 % by default). The inverter is sized at
  kWp ÷ 1.2.
- **kWh = irradiation on the panels × kWp × (1 − system losses) × inverter efficiency ×
  temperature factor**, month by month. Losses are PVWatts' default of 14 %, the inverter
  96 %, and the temperature factor −0.37 %/K of cell temperature above 25 °C.
- **Irradiation on each plane** from the site's monthly horizontal irradiation (the climate on
  the Site tab): the diffuse share from Erbs et al. (1982), the beam turned onto the plane over
  the month's average day, an isotropic sky and a ground albedo of 0.2 (Duffie and Beckman).
  For Melbourne, Madrid and Oslo it is within 4 % a year of PVWatts, which models every hour.
  The Site tab shows the site's horizontal irradiation and the best tilt facing the equator.
- **Self-use = the smaller of PV and the building's electricity each month**, and the rest is
  exported. Balancing by month overstates self-use, since PV made at noon can't run a heat pump
  at night. Operational carbon counts only the electricity imported.
- **Export credit = exported kWh × the grid factor**: the grid carbon the export may avoid.
  Like EN 15978 module D, it lies beyond the building's life cycle, so it is shown apart and
  never subtracted.

Not included: shading by other buildings and the site, snow, panel degradation and batteries.
The PV's embodied carbon is in the next section.

## Embodied carbon of roof PV

For each building with PV, the **Embodied** tab counts three items, with quantities from the
PV above:

| Item | Quantity | Default factor (estimate, A1–A3) | Service life |
|------|----------|----------------------------------|--------------|
| PV modules | panel area, m² (or kWp for a factor per kW) | 89.7 kgCO2e/m²: JA Solar mono-Si TOPCon double-glass modules, EPD NEPD-4908-4258-EN | 30 years (the EPD) |
| PV mounting, pitched roof | panel area on pitched planes, m² | 91.8 kgCO2e/m²: 2.84 kg aluminium + 1.50 kg steel per m² (IEA PVPS T12-19:2020, Table 35) × NABERS factors | 30 years (IEA PVPS) |
| PV mounting, flat roof | panel area on flat planes, m² | 77.2 kgCO2e/m²: 2.52 kg aluminium + 0.267 kg steel per m² (same table) × NABERS factors | 30 years (IEA PVPS) |
| Inverters | inverter size, kW AC | 91.9 kgCO2e/kW: 358 kgCO2e for a 2.5 kW inverter (Tschümperlin et al. 2016, IEA PVPS), scaled by mass to 10 kW | 15 years (the same study) |

The factors are in `data/carbon/estimates.json` with their full references, and the library
marks them **estimate**. Module footprints vary a lot by maker and year: add the EPD of the
actual product as a factor of type *Solar PV*, then choose it in the **Embodied carbon
factors** list of the PV group on the **Systems** tab. A module factor can be per m² or per kW
(kWp). The choice is saved with the project.

- **Include PV in the totals** (Embodied tab, on by default) adds the PV to the site and
  building totals and bars. The tab shows tCO2e and kgCO2e/m² GFA with and without PV; with the
  box off, the totals are exactly those of the building elements alone.
- The element table has a **Roof PV** group with a subtotal. Each building's bar shows the PV
  as its own segment.
- **Carbon payback ≈ embodied carbon ÷ (yearly generation × the site's grid factor)**, shown
  on the Systems tab. It is indicative: the grid gets cleaner over time, and replacements are not
  counted. For a 38 kWp flat roof in Melbourne it is under a year.
- The service lives set the PV's replacements on the **Life cycle** tab (stage B4). The
  flat-roof mounting leaves out its 1.92 kg/m² of recycled HDPE, which NABERS has no factor
  for, and ballast.

## Whole-life carbon

The **Life cycle** tab adds up each building's carbon over a study period (60 years by
default, as RICS 2017 and IStructE 2022 recommend) by EN 15978 module. The settings are saved
with the project; Reset restores the defaults.

| Module | How it is counted | Source |
|--------|-------------------|--------|
| A1–A3 product | the Embodied tab's carbon, part by part (each layer, its framing and items, window frames, PV items) | NABERS factors and the estimates |
| A4 transport | mass × transport factor: 0.005 kgCO2e/kg for in-situ concrete and aggregate (50 km by road), 0.032 for other materials made in the country (300 km), 0.183 for PV (200 km by road + 10,000 km by sea) | RICS 2017 Table 7 distances; IStructE 2022 Tables 2.4, 2.5 |
| A5 construction | site waste: waste factor 1 ÷ (1 − rate) − 1 × (A1–A3 + A4 + C2 + C3–C4) of the part; plus site activities, kgCO2e/m² GFA, 0 unless entered | IStructE 2022 Eq. 2.3, Table 2.6 (WRAP waste rates) |
| B4 replacement | (ceil(period ÷ service life) − 1) × (A1–A3 + A4 + A5 waste + C2 + C3–C4) of the part | IStructE 2022 Eq. 2.6; lives from RICS 2017 Table 9 |
| B6 operational energy | the Energy tab's operational carbon of a year (after self-used PV, with its headline scope) × the period, at today's factors | step 2 |
| C1–C4 end of life | C1 3.4 kgCO2e/m² GFA; C2 50 km by road (0.005 kgCO2e/kg); C3–C4 0.013 kgCO2e/kg | IStructE 2022 Eqs. 2.7, 2.8, Table 2.7 |
| D (apart) | the PV export credit of a year × the period; never added to the total | step 3 |

- **Waste rates** (IStructE Table 2.6): plasterboard 22.5 %, brick and block 20 %, timber 10 %,
  concrete and glass 5 %, metals, precast and engineered timber panels 1 %; other materials 5 %
  (an assumption).
- **Service lives** (RICS 2017 Table 9) by element and layer position: roof coverings 30 years,
  ceiling boards 20, outer wall cladding and internal wall linings 30, floor finishes 10, windows
  30; PV modules and mounting 30, inverters 15. Structure, insulation and other layers last the
  study period. Set a layer's own **Service life** in the Assemblies window to override the rule.
- **Charts:** a stacked bar by stage for all buildings and each building, with D hatched left of
  zero; the cumulative carbon over time, stacked by stage, with the year operational carbon
  passes embodied carbon (A1–A5 + replacements to date). Hover for values. A table gives the
  selected building by element and stage.
- **Limits:** the grid factors stay at today's values (the data has no projections, so B6 is
  likely overstated); B1–B3, B5, B7 and HVAC equipment are not counted; UK default transport
  distances are used for every site. Biogenic carbon is left out of A1–A3 and C3–C4 alike. A
  part whose factor has no density or mass per unit leaves A4, A5, B4 and C incomplete (+).

The defaults, their sources and their checker are in [`data/lifecycle/`](data/lifecycle/README.md).

## Internal partitions

The **Internal partitions** group of the Constructions tab counts the walls inside the
building. Choose a partition assembly to count them; until then the row reads "not set" and they
are left out of the totals, the life cycle and the Embodied table's carbon.

Area = density × floor area × partition height, storey by storey and by use, where the height is
the floor-to-floor height less 0.3 m for the slab and ceiling zone (an assumption). The density
is metres of partition per m² of floor:

| Use | Default, m/m² | Reasoning |
|-----|---------------|-----------|
| Residential | 0.50 | rooms about 3.5–4 m wide: 2 ÷ 3.75 ≈ 0.53, a little less for open living areas |
| Office | 0.20 | open plan with cores and meeting rooms; cellular offices on a 6.4 m grid reach about 0.3 |
| Retail | 0.10 | large sales floors; back-of-house rooms and tenancy walls |
| Hotel | 0.45 | guest rooms about 4 × 8 m with a bathroom, plus corridor walls |
| Education | 0.30 | classrooms about 8 × 8 m (2 ÷ 8 = 0.25), plus corridors, stores and toilets |
| Car park | 0.02 | stair, lift and plant enclosures |

**These defaults are assumptions.** No published table of partition density by building use
was found to cite. Each comes from a typical room width *a*: in a grid of rooms every wall is
shared by two, so the length per floor area is about 2 ÷ *a*. For comparison, a
[Carbon Leadership Forum discussion](https://community.carbonleadershipforum.org/t/team-carbon-advisor-kl-a/5754)
of office fit-outs reports partitions equivalent to a 21 ft (6.4 m) grid, about 0.3 m/m² by the
same rule. Replace them with the project's own:

- **Density** sets one density for all the building's uses;
- **Or length per storey** gives the total length of partitions on each storey instead.

The library has four example partitions: timber and steel stud with plasterboard both sides
(close to NABERS's 15.8 and 21.2 kgCO2e/m² partition systems), 140 mm hollow blockwork and
100 mm CLT. Partitions are inside the thermal envelope: they add no heat loss. Their
plasterboard linings are replaced every 30 years in the life cycle (RICS whole life carbon
assessment, Table 9, "Internal partitioning and dry lining").

## Adaptive reuse

Adaptive reuse is **optional**: every building is new build unless you say otherwise, and a new
building's results are exactly as before. To model a building that already stands, select it,
click **Reuse** in the top bar and tick **is an existing building**. The window shows the
inputs on the left and the results on the right; its **Building** list picks the building. The 3D view then
draws it in muted colours.

- **Existing part:** the whole building, or, with a podium, the podium only. With the podium
  only, the storeys above are a new extension and the existing roof under them is taken off.
- **Age of the kept elements:** the years they have served. A kept layer is replaced at the end
  of its remaining life (its service life less its age), then every service life.
- **Each existing element** (walls, windows, roof, floors, partitions): what is there now, from
  the library's typical existing constructions or any other assembly, and an action:
  - **Retain:** kept as it is;
  - **Retain and upgrade:** kept, with layers added (internal or external insulation, ceiling
    batts, a warm-roof overlay, underfloor insulation, secondary glazing);
  - **Replace:** removed and replaced with the new assembly chosen on the Constructions tab.

  **Kept %** keeps part of an element and replaces the rest. Elements start as kept, with the
  first typical existing construction of their type.

The Embodied, Thermal, Energy and Life cycle tabs then show the reuse scheme. The right side of
the Reuse window compares it with **new build**: the same massing with the Constructions tab's
assemblies, after demolishing the whole existing part. It shows the carbon avoided upfront and
over the study period, and the two schemes by stage and by element.

| What | How it is counted | Source |
|------|-------------------|--------|
| Kept elements | no A1–A3 (the original construction is sunk); B4 replacements at the new carbon, from the end of their remaining life; C1–C4 end of life | RICS whole life carbon assessment, 2nd edition (2023), on retained elements |
| Upgrades and replaced parts | their new materials, as new work, in every stage | same |
| Demolition and strip-out of what is removed | A5, as RICS's A5.1 pre-construction demolition: C1 3.4 kgCO2e/m² of the existing GFA × the share of its mass removed, plus C2 (50 km by road) and C3–C4 (0.013 kgCO2e/kg) of the mass removed | RICS 2023; rates from IStructE 2022, as on the Life cycle tab |
| New build | all elements new, plus the demolition of the whole existing part | |
| U-value of a kept element | 1 ÷ U = 1 ÷ U existing + R of the upgrade's layers; a partly kept element is area-weighted with the new assembly. The thermal demand, energy and B6 use it; new build uses the new assemblies' U-values | ISO 6946 (layers in series) |

- The library's existing constructions are **typical, not measured**: uninsulated brick veneer and
  weatherboard walls, tiled and concrete slab roofs, a timber floor on joists and a
  single-glazed timber window. Replace them with what a survey finds.
- An uninsulated envelope kept as it is can lose so much more heat than new build that its
  operational carbon outweighs the embodied saving over the study period. The Reuse window says so,
  and upgrades close the gap.
- **Limits:** the structure (frame, columns, foundations) is not modelled apart from the
  elements' layers, so the saving from keeping it is not counted. Surveys, temporary works and
  structural strengthening are left out unless entered as an upgrade.
- The settings are saved with each building; Reset returns every building to new build. The
  metrics CSV adds the reuse settings, demolition, new build's carbon and the carbon avoided.

## Design options

Save the working design as a named **option**, keep changing it, save more options, and compare
them in the **Compare** window (top bar). Older projects open with no options: the design you
edit is the working design.

- **Save as option…** (in the Compare window, or on the Option bar once there are options) asks for a name and a note.
  **Update** saves the working design over the open option; the Option bar says "changed" when
  the working design no longer matches it.
- **Open** (or pick it on the Option bar) loads an option into the working design and rebuilds
  it. If the working design has unsaved changes, the app asks first.
- **Duplicate**, **Rename**, **Delete** (after a confirmation) and **Reference**: the other
  options are compared with the reference.

**What an option owns and what is shared.** Each option has its own buildings (massing, windows,
assemblies, systems, PV, partitions, reuse) and its own result settings: the air change rate, the
emission factor overrides and headline, and the life cycle settings. The site (location,
climate, north, size) and the carbon factor and assembly libraries are shared by all options.
The list is in [`src/options.js`](src/options.js).

**The comparison.** Each option's results are saved with it, so the Compare window shows every
option without rebuilding its geometry. The table has one column per option, plus the working
design while it has unsaved changes. Its rows are GFA, plot ratio and height; embodied carbon
(A1–A3, total and per m² GFA); heating, cooling and delivered energy per m² GFA; PV generation;
operational carbon per year; upfront (A1–A5) and whole-life carbon, total and per m². Under each
value is its difference from the reference: green where better, red where worse, with the
absolute difference in the tooltip. GFA, plot ratio and height are sizes, so they are neither.
Bold marks the best of the up-to-date, complete values. The charts give whole-life carbon by
EN 15978 stage, and per m² GFA split into upfront and the rest, for each option.

**Out of date.** An option's saved results go out of date when the site or its climate, an
assembly or carbon factor it uses, the Embodied tab's PV setting, or the app's calculations
change. Its tooltip says why. **Recalculate all** rebuilds each out-of-date option in turn,
freeing each option's geometry before the next. The open option's results update themselves
while the working design matches it.

**Storage.** Options travel in the saved project `.json`. Ten options of ten buildings come to
about 200 KB in the browser (400 KB as formatted JSON), well within the browser's storage, but
that storage (about 5 MB) is shared with the climate cache and other GitHub Pages projects. If it
fills up, the app says so: use **Save** to keep the project as a file.

**Export.** **Export CSV** in the Compare window writes one row per option, with the table's
metrics, whole-life carbon by stage and the completeness of each result.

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
| Window area   | From the building's windows: façade area × window-to-wall ratio (gable walls included), a ratio per orientation, or windows by façade (see [Windows](#windows)) |
| Partition area | Σ density × floor area × (floor to floor − 0.3 m) by use, or a length per storey (see [Internal partitions](#internal-partitions)) |
| Façade / windows by orientation | Each wall's area binned by the true bearing it faces: N 315–45°, E 45–135°, S 135–225°, W 225–315° |
| Wall-to-floor | Façade area ÷ GFA                                              |
| Plot ratio    | Total GFA ÷ site area                                          |
| Site coverage | Total footprint ÷ site area                                    |

Pitched-roof quantities come from a copy of the roof built without the eave
overhang, so they describe the building envelope. The overhang is drawn and
exported, but it is not counted in the metrics.

## Tests

```powershell
python -m unittest discover -s tests
```

These Python tests build a place database from a 30-place GeoNames sample in `tests/fixtures/`.
They cover search ranking, qualifiers, alternate names, coordinates, elevation and
nearest-place lookup across the antimeridian. They also check every API endpoint, its input
validation and the climate stub, rebuilding the database while the server runs, and the
committed map layers.

`test_hvac_db.py` runs the heating and cooling system checker on `data/hvac/` and on broken
examples, and checks that the app's default systems exist. `test_energy_db.py` does the same for
the emission factors in `data/energy/`: every Australian state and territory has its own
electricity factor, matching falls back from region to country to world, and the Ember import
works. `test_lifecycle_db.py` checks the whole-life carbon defaults in `data/lifecycle/` against
IStructE's tables, the replacement rule at its edges, and broken examples.
`test_assembly_db.py` checks the assembly library: every type has examples, the partitions are
complete with internal surfaces on both faces and come close to NABERS's partition systems, the
existing and upgrade assemblies of the Reuse window are complete and marked with their role, and
an unknown type fails. `test_carbon_db.py` checks the embodied carbon factor files: each validates, every estimate is
rated and cited, the kW unit is accepted, and the PV estimates match the arithmetic their
references state.

`test_static.py` checks the static index: every key can be found where the browser looks for
it, and the committed fixture index and fold test vectors in `tests/fixtures/static/` are up to
date. After changing the exporter or `fold()`, regenerate them with `python tests/test_static.py --write`.

The browser modules have their own tests. With `python tools/serve.py` running, open
http://localhost:8173/tests/browser/. They cover coordinate parsing and the `Location` model,
the API and climate clients, degree days, the climate statistics and Köppen classes, the
Open-Meteo connector (with a fake fetch: no network), the map style, the picker component, and
delivered energy from the heating and cooling systems and operational carbon (against hand
calculations) with the committed system and emission factor data, and roof PV: solar geometry
against Duffie and Beckman's tables, irradiation on tilted planes against PVWatts for three
cities, roof planes from a hand-built mesh, the PV balance and its effect on operational
carbon, and the PV's embodied carbon: quantities, factor units, missing factors and the payback;
and whole-life carbon: each module against a hand calculation, replacements, the timeline, module
D kept apart, and the service lives and waste rates of the library assemblies; and windows at each
level of detail on a rectangle and an L footprint (with the geometry kernel), fitting and
clamping, orientation with north turned, the podium and gable walls; and internal partitions:
the area for each use, the overrides, the optional slot that leaves the total complete, the
surfaces of a partition and the service lives of its linings; and the section diagrams of every
library assembly: each layer, framing member, window frame and the scale bar at the drawing's
scale, the overall dimension equal to the thickness, no text outside the drawing or overlapping,
and a temperature profile that rises from outside to inside and matches the U-value's heat flow;
and adaptive reuse: each action against a hand calculation, the share kept, the combined U-value,
demolition, the new-build baseline, an existing podium, and retained parts in the life cycle;
and design options: snapshot and apply, what is shared and owned, a project with options
through `normaliseProject()`, the comparison with a reference and out-of-date detection;
and the monthly method: the utilisation factors of SAP 10.2, the demand against hand sums,
solar gains by orientation, north and overshading, the glazing g-value and the window elements.
They also load the
map with the real data, and run the app in a frame to set the site from a search. The page
title ends in PASS or FAIL. The app test restores your saved project afterwards.

The static search gets the same checks as the Python search, on the fixture index. Its
`fold()` must give the same key as Python's for over a thousand names in many scripts. When
`data/geo/search/` has been built, it must also return exactly what the server returns for
about 70 queries and 15 map points.

## Code layout

```
index.html          page shell + import map
src/kernel.js       thin wrapper over the Chili3D WASM kernel (memory handling, typed casts)
src/massing.js      parametric definition: footprints, storeys and podium, site, window and orientation metrics
src/roofs.js        roof generation (gabled, hipped, skillion, vaulted, cone, dome), roof quantities and planes
src/viewer.js       three.js viewport (Z-up), shared per-storey meshes, picking
src/main.js         app state, panel tabs, auto-generated parameter UI, reset/save/open, STEP/CSV export
src/windows.js      windows: one ratio, by orientation or by façade; window areas, fitting, the 3D window panels
src/partitions.js   internal partitions: default densities by use, overrides, partition area
src/carbon.js       construction slots of a building and its embodied carbon (area × assembly kgCO2e/m²)
src/thermal.js      heat loss coefficient and heating / cooling demand, by the monthly method or degree days
src/gains.js        the monthly method: solar gains through the windows, internal gains, utilisation factors
src/hvac.js         heating and cooling systems: system database, delivered energy by carrier and end use
src/operational.js  emission factors for the site and operational carbon by carrier, end use and scope
src/solar.js        solar geometry and monthly irradiation on tilted planes from horizontal irradiation
src/pv.js           roof PV: panels per roof plane, monthly generation, self-use and export
src/pvCarbon.js     embodied carbon of roof PV: modules, mounting and inverters, and the carbon payback
src/lifecycle.js    whole-life carbon: EN 15978 modules A–C (and D apart), service lives, waste, the timeline
src/reuse.js        adaptive reuse: existing elements kept, upgraded or replaced, demolition, the new-build baseline
src/options.js      design options: what an option owns, snapshot and apply, out-of-date results, the comparison
src/project.js      a project with every field's default filled in (older projects, Reset)
src/factors.js      loads and queries the embodied carbon factor database
src/factorPanel.js  carbon factor library dialog: browse, add, override, import/export
src/assemblies.js   assembly database and calculation: kgCO2e/m², U-value (ISO 6946, ISO 10077-1, EN 673)
src/assemblyPanel.js assembly library dialog: browse, layer editor, import/export
src/sectionDiagram.js SVG section of an assembly, to scale: labels, dimensions, framing, temperature profile, SVG/PNG export
src/location/       site location: Location model and coordinates, API client, static-index search (staticSearch.js),
                    choice between the two (autoService.js), MapLibre map, map style, picker UI
src/climate/        site climate: interface and ClimateSummary (climate.js), Open-Meteo provider (openMeteo.js),
                    degree days and statistics (climateStats.js), the Site tab's Climate group (climatePanel.js)
data/carbon/        factor database as JSON: NABERS 2026.3 (generated), estimates.json (EPD-based estimates, PV included), custom.json (hand-edited),
                    NCC 2025 density / conductivity; see its README
data/assemblies/    assemblies as JSON: example library + custom.json, linked to the factors; see its README
data/hvac/          heating and cooling systems with seasonal efficiencies (EU ecodesign minimums) + custom.json; see its README
data/energy/        emission factors of energy carriers: NGA (Australia), Ember (electricity), UK (fuels) + custom.json; see its README
data/lifecycle/     whole-life carbon defaults: study period, transport, waste rates, end of life, service lives; see its README
tools/              import_nabers.py (workbook → JSON), carbon_db.py, assembly_db.py, hvac_db.py, energy_db.py and lifecycle_db.py (Python loaders and `check` validators),
                    serve.py (app server + location/climate API), geodata.py (download and build data/geo/),
                    locations.py (place search), climate.py (climate interface), build_site.py (static site for Pages)
data/geo/           place search index and its static copy (both built), Natural Earth map layers and glyphs; see its README
.github/workflows/  pages.yml: test, build the static index, deploy to GitHub Pages
tests/              Python tests (unittest) and browser tests (tests/browser/)
docs/               example project and README images
vendor/chili3d/     prebuilt chili-wasm.js/.wasm from Chili3D (commit a7a176b)
vendor/three/       three.js r187 (module build + OrbitControls)
vendor/maplibre/    MapLibre GL JS 6.21.0 (ES module build, worker and CSS)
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

## Roadmap

The steps in the order they were planned. Most have an implementation prompt in
[`docs/prompts/`](docs/prompts/README.md). The step numbers match the prompts.

**Done**

- **1. HVAC calculations linked to thermal demand.** See [Delivered energy](#delivered-energy).
- **2. Carbon from energy use and the local energy mix.** See
  [Operational carbon](#operational-carbon).
- **3. On-site PV generation from the site's solar conditions.** See [Roof PV](#roof-pv).
- **4. Embodied carbon of PV panels.** See
  [Embodied carbon of roof PV](#embodied-carbon-of-roof-pv).
- **5. Life cycle carbon visualisations.** See [Whole-life carbon](#whole-life-carbon).
- **7. Better assembly diagrams.** True-scale sections with labels, dimensions, framing, window
  frames, a temperature profile and export (see [Section diagrams](#section-diagrams)).
- **8. Custom windows and internal partitions.** Windows by orientation or by façade, and
  internal partitions by use (see [Windows](#windows) and
  [Internal partitions](#internal-partitions)).
- **9. Adaptive reuse features.** Existing buildings kept, upgraded or partly replaced, compared
  with demolition and new build (see [Adaptive reuse](#adaptive-reuse)).
- **10. Comparative analysis.** Design options saved with the project and compared side by side
  (see [Design options](#design-options)).
- **11. Windows in the energy demand.** A monthly method with solar gains through the windows by
  orientation (g-value, frame share, overshading) and internal gains by use, with gain
  utilisation (see [Thermal demand](#thermal-demand)).

**Still to do**

- **6. Global carbon data.** Carbon factors for sites beyond Australia, both **embodied**
  (materials, beyond the Australian NABERS database) and **operational** (the emission factors of
  each country's or region's electricity, gas and other energy carriers). They may need to load
  in real time from an external API, or a tool may need to be built to fetch and update them.
  Until then sites are limited to Australia (see [Site location](#site-location)). The prompt,
  [`06-global-carbon-data.md`](docs/prompts/06-global-carbon-data.md), covers the embodied
  factors only so far.
- **12. A simpler version of the tool.** Another version that runs alongside the full tool, not a
  replacement for it. It gives access to the basic functionality only, for fast analysis, with a
  cleaner and simpler interface. The full tool stays for detailed work. No prompt yet.

## Licence

The Chili3D kernel files in `vendor/chili3d/` are **AGPL-3.0**. Their licence
text is in `vendor/chili3d/LICENSE`. If you distribute this app, or let others
use it over a network, AGPL obligations apply to the combined work, including
publishing its source. three.js is MIT-licensed. MapLibre GL JS is BSD-3-Clause
(`vendor/maplibre/LICENSE.txt`).

Geographic data in `data/geo/` (details in [its README](data/geo/README.md)):

- **Places:** from [GeoNames](https://www.geonames.org/), licensed
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Credit GeoNames wherever its data
  is shown or redistributed; the map's attribution and each place's GeoNames link do this in the app.
- **Map layers:** [Natural Earth](https://www.naturalearthdata.com/), public domain.
- **Map label glyphs:** Open Sans, Apache License 2.0 (`data/geo/map/fonts/LICENSE-OpenSans.txt`).

Data in `data/hvac/`: seasonal efficiencies cited from EU ecodesign regulations
(EUR-Lex), each with its regulation, annex and point.

Data in `data/energy/` (details in [its README](data/energy/README.md)):

- **Australia:** DCCEEW 2026, Australian National Greenhouse Accounts Factors,
  [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
- **Electricity elsewhere:** Ember (2026), Yearly Electricity Data, CC BY 4.0.
- **Fuels elsewhere:** UK government GHG conversion factors 2026, © Crown copyright,
  Open Government Licence v3.0.

The app credits each source next to the factors it uses.

Data in `data/carbon/`:

- **Emission factors:** from the NABERS National material emission factors
  database (NSW Government). Check NABERS's terms before redistributing them.
- **Density and thermal conductivity:** cited from the National Construction
  Code 2025, © Commonwealth of Australia and the States and Territories,
  published by the Australian Building Codes Board, licensed CC BY-ND 4.0.

Data in `data/lifecycle/`: scenario values cited from RICS, Whole life carbon assessment for the
built environment (1st edition, 2017), and IStructE, How to calculate embodied carbon (2nd
edition, 2022), each with its table or equation.
