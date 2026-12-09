# Geographic data

Data for the site location picker on the **Site** tab. Everything is downloaded once by
`tools/geodata.py` and then served by this app. While the app runs, nothing is requested from
GeoNames, Natural Earth, a tile service or a geocoding API.

```
places.sqlite        place search index built from GeoNames cities1000 (≈55 MB; not committed, build it)
map/*.geojson        Natural Earth layers for the map, trimmed and rounded (≈5 MB; committed)
map/country_labels.geojson   country label points, from Natural Earth's own label positions
map/fonts/           Open Sans glyphs (SDF .pbf) for the map labels, + its licence (committed)
search/              static copy of places.sqlite for hosts without the server, e.g. GitHub Pages (≈70 MB, ≈10,600 files;
                     not committed, build it or let .github/workflows/pages.yml build it)
manifest.json        provenance: URL, retrieval time, size and SHA-256 of every download, and what was built
raw/                 the downloads themselves (not committed)
```

## Install and update

```powershell
python tools/geodata.py update --only geonames   # after cloning: build places.sqlite (the map layers are committed)
python tools/geodata.py check                    # what is installed
python tools/serve.py                            # the app with place search, http://127.0.0.1:8173
```

`update` without `--only` also downloads and rebuilds the map layers and glyphs. It reuses files
already in `raw/`. To update the data:

- **GeoNames** publishes a new dump every day. `python tools/geodata.py update --only geonames --refresh`
  downloads it again and rebuilds `places.sqlite` (about 15 seconds). A running `tools/serve.py`
  picks up the new file on its next request; it doesn't need restarting.
- **Natural Earth** releases are tagged. Set `NATURAL_EARTH_TAG` in `tools/geodata.py` to the new
  tag, then run `python tools/geodata.py update --only naturalearth --refresh` and commit `map/`
  and `manifest.json`.
- **Map detail.** The map uses the 1:50m layers. For more detail near the coast use
  `--scale 10m` (about 4× larger files, slower to load).
- **MapLibre GL JS** is vendored in `vendor/maplibre/`. `python tools/geodata.py maplibre [VERSION]`
  replaces it with a release from the npm registry, checking the registry's checksum.

The scripts use only the Python standard library.

## GeoNames: `places.sqlite`

Sources (https://download.geonames.org/export/dump/):

| File | Contents |
| --- | --- |
| `cities1000.zip` | every populated place with a population of 1,000 or more, and seats of administrative divisions (≈172,000 places), with alternate names |
| `admin1CodesASCII.txt` | names of first-level divisions (states, provinces, regions) |
| `admin2Codes.txt` | names of second-level divisions (counties, districts, local government areas) |
| `countryInfo.txt` | country names and ISO codes |

GeoNames' suburb-level coverage comes from `cities1000`: a suburb appears when GeoNames lists it as a
populated place section (`PPLX`) with 1,000 people or more, as many large cities' suburbs are.

Tables:

| Table | Contents |
| --- | --- |
| `places` | id (GeoNames id), name, ASCII name, latitude, longitude, feature code, country, admin1/admin2 codes, population, elevation, DEM elevation, time zone |
| `names` | one row per search key and place: the name, ASCII name, every alternate name, later words of the name ("kilda" for St Kilda), and St/Saint, Mt/Mount, Ft/Fort, Pt/Port forms. Keys are folded: accents removed, lower case, punctuation as spaces |
| `countries`, `admin1`, `admin2` | names for codes |
| `meta` | schema version, build time, attribution |

**Search** (`tools/locations.py`) is a prefix range scan of the `names` primary key, so it stays at a few
milliseconds per query on the full dataset. Words that name a country or region narrow the search:
`Richmond, Victoria`, `Richmond VIC`, `Paris Texas`, `Springfield, IL, USA`. After a comma a region may be
abbreviated (`Richmond, Vic`). Ranking: exact name before prefix, the place's own name before an
alternate name, a matching region before none, then population.

**Elevation** is GeoNames' `elevation` (surveyed) where it is given, else its `dem` value from SRTM3
or GTOPO30 (`elevationSource: "dem"`), else unknown. A pin dropped on the map has no elevation of its own.

## Static index: `search/`

`python tools/geodata.py build --only static` exports `places.sqlite` as JSON files that the browser
searches itself (`src/location/staticSearch.js`). The app uses it when `tools/serve.py` isn't
running, for example on GitHub Pages:

| Path | Contents |
| --- | --- |
| `index.json` | metadata, country and region names, the qualifier table (names, codes and abbreviations of countries and regions), and the list of split prefixes |
| `names/<prefix>.json` | every search key that starts with the prefix, with what ranking needs per place (country, region, population). A prefix with more than 3,000 keys is split one character further. Its own file then keeps only the keys equal to it and the 100 most populous places under it, which is enough for one- and two-letter queries |
| `places/<id mod 2048>.json` | full place records, read for the search results and for `get(id)` |
| `grid/<lat>_<lon>.json` | place positions in 5° cells, read for nearest-place lookups when a pin is dropped |

File names spell a prefix with a–z and 0–9 as they are, a space as `_`, and any other character as `~`
plus five hex digits. The browser's search is a port of `tools/locations.py`: the same folding and the
same ranking. The browser tests check that it returns the same results as the server.

## Natural Earth: `map/`

From the [natural-earth-vector](https://github.com/nvkelso/natural-earth-vector) repository, Natural Earth's
GeoJSON release, at the tag in `manifest.json`:

| File | Natural Earth layer |
| --- | --- |
| `countries.geojson` | `ne_50m_admin_0_countries` (land fill and borders; properties `name`, `iso`) |
| `country_labels.geojson` | label points from `LABEL_X`/`LABEL_Y` of the same layer |
| `coastline.geojson` | `ne_50m_coastline` |
| `lakes.geojson` | `ne_50m_lakes` (major water bodies) |
| `rivers.geojson` | `ne_50m_rivers_lake_centerlines` |
| `states.geojson` | `ne_50m_admin_1_states_provinces_lines` |
| `places.geojson` | `ne_10m_populated_places_simple` (≈7,300 populated places; `min_zoom` controls when each appears) |

Processing keeps only the properties the map style uses, rounds coordinates to 3 decimals (≈110 m;
the 1:50m data is accurate to about 1 km), and drops points and parts that rounding makes redundant.
The oceans are the map's background colour.

## Licences and attribution

| Data | Licence | What it requires |
| --- | --- | --- |
| GeoNames (`places.sqlite`, search results) | [Creative Commons Attribution 4.0](https://creativecommons.org/licenses/by/4.0/) | Credit GeoNames with a link to https://www.geonames.org/ wherever the data is shown or redistributed, and say if it was changed. The data is provided "as is" without warranty. |
| Natural Earth (`map/*.geojson`) | Public domain | Nothing. Natural Earth asks for, but does not require, the credit "Made with Natural Earth". |
| Open Sans (`map/fonts/`) | Apache License 2.0 (`map/fonts/LICENSE-OpenSans.txt`) | Keep the licence with the glyph files. Glyphs from [openmaptiles/fonts](https://github.com/openmaptiles/fonts). |
| MapLibre GL JS (`vendor/maplibre/`) | BSD 3-Clause (`vendor/maplibre/LICENSE.txt`) | Keep the copyright notice and licence. |

The map's attribution control credits Natural Earth and GeoNames, and each picked place links to its
GeoNames page. Keep both if you change the map. `places.sqlite` changes GeoNames' data only by building
search keys and joining the region names; the place records are as published.
