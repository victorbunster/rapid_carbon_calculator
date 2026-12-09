"""Download, build and check the self-hosted geographic data (data/geo/).

Three datasets, all fetched once by this script and then served by this app; nothing is
requested from these hosts while the app runs.

- GeoNames `cities1000` plus its country and admin-region tables -> data/geo/places.sqlite,
  the place search index used by tools/locations.py and tools/serve.py. Not committed (≈55 MB).
- Natural Earth countries, coastline, lakes, rivers, state/province lines and populated
  places -> data/geo/map/*.geojson, trimmed and rounded for the location map. Committed.
- Open Sans glyphs (SDF .pbf) for the map labels -> data/geo/map/fonts/. Committed.
- A static copy of the place index -> data/geo/search/ (`--only static`, built from places.sqlite):
  JSON files the browser searches itself, for hosts without the Python server such as GitHub
  Pages. Not committed; .github/workflows/pages.yml builds it when deploying.

Usage (standard library only):

    python tools/geodata.py update --only geonames   # after cloning: build the place index
    python tools/geodata.py update               # download everything that is missing, then build
    python tools/geodata.py update --refresh     # download again even if a copy exists (to update)
    python tools/geodata.py download [--only geonames,naturalearth,fonts] [--refresh]
    python tools/geodata.py build [--only geonames,naturalearth,static] [--scale 50m|10m]
    python tools/geodata.py check                # what is installed, with counts and dates
    python tools/geodata.py maplibre [VERSION]   # vendor MapLibre GL JS into vendor/maplibre/

Raw downloads go to data/geo/raw/ (not committed). data/geo/manifest.json records the
source URL, retrieval date, size and SHA-256 of each download and what was built from it.
See data/geo/README.md for the licences and attribution these datasets require.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import math
import os
import shutil
import sqlite3
import sys
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import locations  # noqa: E402
from locations import KIND_ALT, KIND_ASCII, KIND_NAME, KIND_WORD, fold, variants  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
GEO = ROOT / "data" / "geo"
RAW = GEO / "raw"
MAP = GEO / "map"
FONTS = MAP / "fonts"
DB = GEO / "places.sqlite"
SEARCH = GEO / "search"
MANIFEST = GEO / "manifest.json"
USER_AGENT = "rapid-carbon-calculator-geodata/1.0 (+https://www.geonames.org/export/)"

GEONAMES = "https://download.geonames.org/export/dump/"
GEONAMES_FILES = ["cities1000.zip", "admin1CodesASCII.txt", "admin2Codes.txt", "countryInfo.txt"]

# The natural-earth-vector repository is Natural Earth's own GeoJSON release. Pin a tag so a
# rebuild is reproducible; bump it to update.
NATURAL_EARTH_TAG = "v5.1.2"
NATURAL_EARTH = f"https://raw.githubusercontent.com/nvkelso/natural-earth-vector/{NATURAL_EARTH_TAG}/geojson/"

FONT_STACK = "Open Sans Regular"
FONT_BASE = "https://raw.githubusercontent.com/openmaptiles/fonts/"
# Basic Latin to Cyrillic: enough for Natural Earth's (Latin-script) names.
FONT_RANGES = [f"{i * 256}-{i * 256 + 255}" for i in range(5)]

# name in data/geo/map -> (Natural Earth layer, properties kept {out: in}, coordinate decimals)
def map_layers(scale: str) -> dict:
    d = 4 if scale == "10m" else 3  # 1:50m data is accurate to ~1 km; 3 decimals is ~110 m
    return {
        "countries": (f"ne_{scale}_admin_0_countries", {"name": "NAME", "iso": "ISO_A2_EH"}, d),
        "coastline": (f"ne_{scale}_coastline", {}, d),
        "lakes": (f"ne_{scale}_lakes", {"name": "name", "rank": "scalerank"}, d),
        "rivers": (f"ne_{scale}_rivers_lake_centerlines", {"name": "name", "rank": "scalerank"}, d),
        "states": (f"ne_{scale}_admin_1_states_provinces_lines", {}, d),
        # Populated places come only at 1:10m and 1:110m; 1:10m has ~7,300 places.
        "places": ("ne_10m_populated_places_simple",
                   {"name": "name", "rank": "scalerank", "pop": "pop_max", "capital": "adm0cap", "minzoom": "min_zoom"}, 4),
    }


# ---------- download ----------

def fetch(url: str, dest: Path, refresh: bool, manifest: dict) -> Path:
    """Download `url` to `dest` unless it is already there; record it in the manifest."""
    if dest.exists() and not refresh:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"  downloading {url}")
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    tmp = dest.with_suffix(dest.suffix + ".part")
    h = hashlib.sha256()
    with urllib.request.urlopen(req, timeout=120) as r, open(tmp, "wb") as f:
        while chunk := r.read(1 << 20):
            h.update(chunk)
            f.write(chunk)
    os.replace(tmp, dest)
    manifest.setdefault("downloads", {})[dest.relative_to(GEO).as_posix()] = {
        "url": url,
        "retrieved": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "bytes": dest.stat().st_size,
        "sha256": h.hexdigest(),
    }
    return dest


def download(only: set, refresh: bool, scale: str, manifest: dict):
    if "geonames" in only:
        print("GeoNames:")
        for name in GEONAMES_FILES:
            fetch(GEONAMES + name, RAW / "geonames" / name, refresh, manifest)
    if "naturalearth" in only:
        print(f"Natural Earth ({NATURAL_EARTH_TAG}):")
        for layer, *_ in map_layers(scale).values():
            fetch(f"{NATURAL_EARTH}{layer}.geojson", RAW / "naturalearth" / f"{layer}.geojson", refresh, manifest)
    if "fonts" in only:
        print(f"Glyphs ({FONT_STACK}):")
        for rng in FONT_RANGES:
            url = f"{FONT_BASE}gh-pages/{FONT_STACK.replace(' ', '%20')}/{rng}.pbf"
            fetch(url, FONTS / FONT_STACK / f"{rng}.pbf", refresh, manifest)
        fetch(f"{FONT_BASE}master/open-sans/Apache%20License.txt", FONTS / "LICENSE-OpenSans.txt", refresh, manifest)


# ---------- GeoNames -> SQLite ----------

def read_tsv(path: Path):
    """Rows of a GeoNames tab-separated file, skipping comments. GeoNames does not quote fields."""
    with open(path, encoding="utf-8", newline="") as f:
        for line in f:
            if line.startswith("#") or not line.strip():
                continue
            yield line.rstrip("\r\n").split("\t")  # CRLF too: Git on Windows may check the fixtures out with it


def _int(v):
    return int(v) if v not in ("", None) else None


def name_keys(name: str, ascii_name: str, alternates: list[str]) -> dict[str, int]:
    """Folded search keys of one place with their kind; the best (lowest) kind wins for a key."""
    keys: dict[str, int] = {}

    def add(text, kind):
        for k in variants(fold(text)) if text else []:
            if k and kind < keys.get(k, 99):
                keys[k] = kind

    add(name, KIND_NAME)
    add(ascii_name, KIND_ASCII)
    for alt in alternates:
        if alt and not alt.isdigit():  # skip postcodes; keep short forms such as NYC
            add(alt, KIND_ALT)
    # Later words of the name, so "kilda" finds St Kilda and "york" finds New York.
    for primary in {fold(name), fold(ascii_name or "")}:
        words = primary.split(" ")
        for i in range(1, len(words)):
            rest = " ".join(words[i:])
            if len(rest) >= 3 and KIND_WORD < keys.get(rest, 99):
                keys[rest] = KIND_WORD
    return keys


def build_geonames(raw_dir: Path = RAW / "geonames", out: Path = DB, cities_file: Path | None = None, quiet=False) -> dict:
    """Build the place database from GeoNames dump files. Returns counts.

    `cities_file` may be a .txt in cities1000 format (the tests use a small sample);
    by default cities1000.zip in `raw_dir` is read.
    """
    t0 = time.perf_counter()
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".sqlite.tmp")
    tmp.unlink(missing_ok=True)
    db = sqlite3.connect(tmp)
    db.executescript("PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF; PRAGMA page_size=4096;")
    db.executescript(locations.SCHEMA)

    countries = []
    for r in read_tsv(raw_dir / "countryInfo.txt"):
        countries.append((r[0], r[1], r[4], r[5], r[8], _int(r[7]), _int(r[16])))
    db.executemany("INSERT INTO countries VALUES (?,?,?,?,?,?,?)", countries)
    db.executemany("INSERT INTO admin1 VALUES (?,?,?,?)", ((r[0], r[1], r[2], _int(r[3])) for r in read_tsv(raw_dir / "admin1CodesASCII.txt")))
    if (raw_dir / "admin2Codes.txt").exists():
        db.executemany("INSERT INTO admin2 VALUES (?,?,?,?)", ((r[0], r[1], r[2], _int(r[3])) for r in read_tsv(raw_dir / "admin2Codes.txt")))

    if cities_file is None:
        zf = zipfile.ZipFile(raw_dir / "cities1000.zip")
        stream = io.TextIOWrapper(zf.open("cities1000.txt"), encoding="utf-8", newline="")
    else:
        stream = open(cities_file, encoding="utf-8", newline="")
    places = names = 0
    batch_p, batch_n = [], []
    with stream:
        for line in stream:
            r = line.rstrip("\r\n").split("\t")
            if len(r) < 19:
                continue
            pid, name, ascii_name, alts = int(r[0]), r[1], r[2], r[3]
            pop = _int(r[14]) or 0
            batch_p.append((pid, name, ascii_name, float(r[4]), float(r[5]), r[6], r[7], r[8], r[10], r[11], pop, _int(r[15]), _int(r[16]), r[17], r[18]))
            for key, kind in name_keys(name, ascii_name, alts.split(",") if alts else []).items():
                batch_n.append((key, pid, kind, pop))
            if len(batch_p) >= 20000:
                places, names = _flush(db, batch_p, batch_n, places, names)
    places, names = _flush(db, batch_p, batch_n, places, names)

    db.executescript(locations.INDEXES)
    meta = {
        "schema_version": str(locations.SCHEMA_VERSION),
        "dataset": "GeoNames cities1000" if cities_file is None else f"GeoNames sample ({Path(cities_file).name})",
        "built": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "places": str(places),
        "names": str(names),
        "attribution": "GeoNames (https://www.geonames.org/), CC BY 4.0",
    }
    db.executemany("INSERT INTO meta VALUES (?, ?)", meta.items())
    db.commit()
    db.execute("ANALYZE")
    db.commit()
    db.execute("VACUUM")
    db.close()
    try:
        os.replace(tmp, out)
    except PermissionError:
        raise SystemExit(f"{out} is in use by another program, so it was not replaced. The new database is {tmp}: "
                         "close the program holding it (e.g. a Python shell with it open) and run the build again.") from None
    if not quiet:
        print(f"  {places:,} places, {names:,} search keys -> {out.relative_to(ROOT) if out.is_relative_to(ROOT) else out} "
              f"({out.stat().st_size / 1e6:.0f} MB, {time.perf_counter() - t0:.0f} s)")
    return {"places": places, "names": names}


def _flush(db, batch_p, batch_n, places, names):
    db.executemany("INSERT INTO places VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", batch_p)
    db.executemany("INSERT OR IGNORE INTO names VALUES (?,?,?,?)", batch_n)
    places, names = places + len(batch_p), names + len(batch_n)
    batch_p.clear()
    batch_n.clear()
    return places, names


# ---------- Natural Earth -> map GeoJSON ----------

def _round(coords, d):
    """Round a GeoJSON coordinate array, dropping points that become repeats."""
    if not coords:
        return []
    if isinstance(coords[0], (int, float)):
        return [round(coords[0], d), round(coords[1], d)]
    out = [_round(c, d) for c in coords]
    if out and isinstance(out[0][0], (int, float)):  # a ring or line: drop consecutive duplicates
        dedup = [out[0]]
        for p in out[1:]:
            if p != dedup[-1]:
                dedup.append(p)
        if len(out) > 1 and out[0] == out[-1] and dedup[-1] != dedup[0]:
            dedup.append(dedup[0])
        out = dedup
    return out


def _valid(geom) -> bool:
    t, c = geom["type"], geom["coordinates"]
    if not c:
        return False
    if t == "LineString":
        return len(c) >= 2
    if t == "MultiLineString":
        return any(len(l) >= 2 for l in c)
    if t == "Polygon":
        return len(c[0]) >= 4
    if t == "MultiPolygon":
        return any(len(p[0]) >= 4 for p in c)
    return True


def simplify_feature(f: dict, keep: dict, d: int) -> dict | None:
    geom = f.get("geometry")
    if not geom:
        return None
    coords = _round(geom["coordinates"], d)
    if geom["type"] == "MultiLineString":
        coords = [l for l in coords if len(l) >= 2]
    elif geom["type"] == "MultiPolygon":
        coords = [p for p in coords if len(p[0]) >= 4]
    g = {"type": geom["type"], "coordinates": coords}
    if not _valid(g):
        return None
    props = {}
    for out_key, in_key in keep.items():
        v = f["properties"].get(in_key)
        if v not in (None, "", -99, "-99"):
            props[out_key] = v
    return {"type": "Feature", "properties": props, "geometry": g}


def build_naturalearth(scale: str, manifest: dict):
    MAP.mkdir(parents=True, exist_ok=True)
    built = {}
    for name, (layer, keep, d) in map_layers(scale).items():
        src = RAW / "naturalearth" / f"{layer}.geojson"
        if not src.exists():
            raise SystemExit(f"{src} missing: run `python tools/geodata.py download --only naturalearth`")
        doc = json.loads(src.read_text(encoding="utf-8"))
        feats = [g for f in doc["features"] if (g := simplify_feature(f, keep, d))]
        write_geojson(MAP / f"{name}.geojson", feats)
        built[name] = {"from": layer, "features": len(feats)}
        if name == "countries":
            # Label points: Natural Earth's own label positions, better placed than a centroid.
            labels = []
            for f in doc["features"]:
                p = f["properties"]
                if p.get("LABEL_X") is None:
                    continue
                labels.append({"type": "Feature", "properties": {"name": p["NAME"], "rank": p.get("LABELRANK", 5), "minzoom": p.get("MIN_LABEL", 3)},
                               "geometry": {"type": "Point", "coordinates": [round(p["LABEL_X"], 3), round(p["LABEL_Y"], 3)]}})
            write_geojson(MAP / "country_labels.geojson", labels)
            built["country_labels"] = {"from": layer, "features": len(labels)}
        print(f"  {name:<15} {len(feats):>6} features  {(MAP / f'{name}.geojson').stat().st_size / 1e6:5.2f} MB")
    manifest["map"] = {"naturalearth": NATURAL_EARTH_TAG, "scale": scale, "built": dt.date.today().isoformat(), "layers": built,
                       "fonts": {"stack": FONT_STACK, "ranges": FONT_RANGES}}


def write_geojson(path: Path, features: list):
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"type": "FeatureCollection", "features": features}, f, separators=(",", ":"), ensure_ascii=False)


# ---------- static index (data/geo/search/) for hosts without the server ----------
#
# The browser's search (src/location/staticSearch.js) reads:
#
#   index.json            metadata, country and region names, the qualifier table, and the list of
#                         split name prefixes (see below)
#   names/<prefix>.json   search keys starting with <prefix>: {"prefix", "partial", "places": {id: [cc, admin1,
#                         population, rank bonus]}, "keys": [[rest of key, kind, id], ...]}. A prefix with more
#                         than MAX_LEAF keys is split one character further; its own file is then "partial":
#                         keys equal to the prefix plus the PARTIAL_TOP most populous places under it.
#   places/<id % N>.json  full records for get(id) and for the search results: {id: [name, asciiName, lat, lon,
#                         featureCode, cc, admin1, admin2 name, population, elevation, elevationSource, timezone]}
#   grid/<lat>_<lon>.json places in each GRID° cell (south-west corner), [[id, lat, lon], ...], for nearest()
#
# File names encode a prefix: a-z and 0-9 as they are, a space as "_", any other character as
# "~" + 5 hex digits of its code point. So "new y" -> "new_y", "мос" -> "~0043c~0043e~00441".

STATIC_VERSION = 1
MAX_LEAF = 3000
PARTIAL_TOP = 100
BUCKETS = 2048
GRID = 5
RANK_BONUS = {"PPLC": 12, "PPLA": 6, "PPLA2": 3}  # as locations._score


def shard_name(prefix: str) -> str:
    out = []
    for ch in prefix:
        if "a" <= ch <= "z" or "0" <= ch <= "9":
            out.append(ch)
        elif ch == " ":
            out.append("_")
        else:
            out.append(f"~{ord(ch):05x}")
    return "".join(out)


def build_static(db: Path = DB, out: Path = SEARCH, max_leaf: int = MAX_LEAF, buckets: int = BUCKETS, quiet=False) -> dict:
    """Export the place database as static JSON files (see the comment above). Returns counts."""
    t0 = time.perf_counter()
    with locations.LocationIndex(db) as idx:
        con = idx.db
        info = {}
        records = {}
        cells: dict[str, list] = {}
        for r in con.execute("SELECT p.*, a2.name AS admin2_name FROM places p LEFT JOIN admin2 a2 "
                             "ON a2.code = p.country_code || '.' || p.admin1_code || '.' || p.admin2_code ORDER BY p.id"):
            info[r["id"]] = [r["country_code"], r["admin1_code"] or None, r["population"], RANK_BONUS.get(r["feature_code"], 0)]
            elev, src = locations.place_elevation(r["elevation"], r["dem"])
            records[r["id"]] = [r["name"], r["ascii_name"], r["latitude"], r["longitude"], r["feature_code"], r["country_code"],
                                r["admin1_code"] or None, r["admin2_name"], r["population"], elev, src, r["timezone"]]
            lon = ((r["longitude"] + 180) % 360) - 180  # 180° E belongs to the -180 cell
            cell = f"{math.floor(r['latitude'] / GRID) * GRID}_{math.floor(lon / GRID) * GRID}"
            cells.setdefault(cell, []).append([r["id"], r["latitude"], r["longitude"]])
        rows = con.execute("SELECT key, kind, place_id FROM names ORDER BY key, place_id").fetchall()
        meta = idx.status()
        index = {
            "version": STATIC_VERSION,
            "dataset": meta.get("dataset"),
            "built": meta.get("built"),
            "attribution": meta.get("attribution"),
            "places": meta["places"],
            "names": meta["names"],
            "maxLeaf": max_leaf,
            "buckets": buckets,
            "grid": GRID,
            "countries": {c: v["name"] for c, v in sorted(idx.countries.items())},
            "admin1": dict(sorted(idx.admin1.items())),
            "qualifiers": [[code, 1 if kind == "name" else 0, key] for code, kind, key in idx._qualifiers],
            "split": [],
        }

    tmp = out.with_name(out.name + ".tmp")
    if tmp.exists():
        shutil.rmtree(tmp)
    for d in ("names", "places", "grid"):
        (tmp / d).mkdir(parents=True)

    def write(path: Path, doc):
        with open(path, "w", encoding="utf-8", newline="\n") as f:
            json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))

    files = 0

    def node(prefix: str, lo: int, hi: int):
        nonlocal files
        depth = len(prefix)
        split = hi - lo > max_leaf and any(len(rows[i][0]) > depth for i in range(lo, hi))
        if split:
            index["split"].append(prefix)
            chosen = [i for i in range(lo, hi) if len(rows[i][0]) == depth]
            best: dict[int, int] = {}  # place -> row of its best key (lowest kind, then shortest)
            for i in range(lo, hi):
                k, kind, pid = rows[i]
                j = best.get(pid)
                if j is None or (kind, len(k)) < (rows[j][1], len(rows[j][0])):
                    best[pid] = i
            top = sorted(best, key=lambda pid: (-info[pid][2], pid))[:PARTIAL_TOP]
            chosen = sorted(set(chosen) | {best[p] for p in top})
        else:
            chosen = range(lo, hi)
        places, keys = {}, []
        for i in chosen:
            k, kind, pid = rows[i]
            places.setdefault(str(pid), info[pid])
            keys.append([k[depth:], kind, pid])
        write(tmp / "names" / f"{shard_name(prefix)}.json", {"prefix": prefix, "partial": split, "places": places, "keys": keys})
        files += 1
        if split:
            children(prefix, lo, hi)

    def children(prefix: str, lo: int, hi: int):
        d = len(prefix) + 1
        i = lo
        while i < hi and len(rows[i][0]) < d:
            i += 1
        while i < hi:
            head = rows[i][0][:d]
            j = i
            while j < hi and rows[j][0][:d] == head:
                j += 1
            node(head, i, j)
            i = j

    children("", 0, len(rows))

    by_bucket: dict[int, dict] = {}
    for pid, rec in records.items():
        by_bucket.setdefault(pid % buckets, {})[str(pid)] = rec
    for b, recs in by_bucket.items():
        write(tmp / "places" / f"{b}.json", recs)
    for cell, pts in cells.items():
        write(tmp / "grid" / f"{cell}.json", pts)
    write(tmp / "index.json", index)

    old = out.with_name(out.name + ".old")
    if old.exists():
        shutil.rmtree(old)
    if out.exists():
        os.replace(out, old)  # move aside first, so a reader never sees a half-written index
    os.replace(tmp, out)
    shutil.rmtree(old, ignore_errors=True)
    size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
    counts = {"nameFiles": files, "placeFiles": len(by_bucket), "gridFiles": len(cells), "bytes": size}
    if not quiet:
        print(f"  {files:,} name files, {len(by_bucket):,} place files, {len(cells):,} grid cells -> "
              f"{out.relative_to(ROOT) if out.is_relative_to(ROOT) else out} ({size / 1e6:.0f} MB, {time.perf_counter() - t0:.0f} s)")
    return counts


# ---------- MapLibre ----------

def vendor_maplibre(version: str | None):
    """Copy MapLibre GL JS's ESM build, worker and CSS from the npm registry into vendor/maplibre/."""
    meta_url = f"https://registry.npmjs.org/maplibre-gl/{version or 'latest'}"
    with urllib.request.urlopen(urllib.request.Request(meta_url, headers={"User-Agent": USER_AGENT}), timeout=60) as r:
        meta = json.load(r)
    out = ROOT / "vendor" / "maplibre"
    with tempfile.TemporaryDirectory() as tmp:
        tgz = Path(tmp) / "maplibre.tgz"
        with urllib.request.urlopen(meta["dist"]["tarball"], timeout=120) as r, open(tgz, "wb") as f:
            shutil.copyfileobj(r, f)
        if hashlib.sha1(tgz.read_bytes()).hexdigest() != meta["dist"]["shasum"]:
            raise SystemExit("MapLibre download does not match the registry checksum")
        out.mkdir(parents=True, exist_ok=True)
        with tarfile.open(tgz) as t:
            for name in ["dist/maplibre-gl.mjs", "dist/maplibre-gl-worker.mjs", "dist/maplibre-gl.css", "LICENSE.txt"]:
                member = t.getmember(f"package/{name}")
                with t.extractfile(member) as src, open(out / Path(name).name, "wb") as dst:
                    shutil.copyfileobj(src, dst)
    (out / "VERSION").write_text(f"maplibre-gl {meta['version']} ({meta['dist']['tarball']})\n", encoding="utf-8")
    print(f"vendor/maplibre/: maplibre-gl {meta['version']}")


# ---------- check ----------

def check() -> int:
    ok = True
    print("data/geo/")
    if DB.exists():
        try:
            with locations.LocationIndex(DB) as idx:
                s = idx.status()
                print(f"  places.sqlite   {s['places']:,} places, {s['names']:,} keys, {s['dataset']}, built {s['built']}")
                hit = idx.search("melbourne", limit=1)
                print(f"  search check    'melbourne' -> {hit[0]['label'] if hit else 'nothing'}")
        except Exception as e:  # noqa: BLE001
            ok = False
            print(f"  places.sqlite   unusable: {e}")
    else:
        ok = False
        print("  places.sqlite   missing: run `python tools/geodata.py update` (location search is off until then)")
    idx_file = SEARCH / "index.json"
    if idx_file.exists():
        meta = json.loads(idx_file.read_text(encoding="utf-8"))
        print(f"  search/         static index of {meta['places']:,} places, built {meta['built']}")
    else:
        print("  search/         no static index (only needed without tools/serve.py, e.g. GitHub Pages): "
              "python tools/geodata.py build --only static")
    for name in list(map_layers("50m")) + ["country_labels"]:
        p = MAP / f"{name}.geojson"
        if p.exists():
            n = len(json.loads(p.read_text(encoding="utf-8"))["features"])
            print(f"  map/{name + '.geojson':<20} {n:>6} features")
        else:
            ok = False
            print(f"  map/{name}.geojson missing")
    glyphs = [r for r in FONT_RANGES if (FONTS / FONT_STACK / f"{r}.pbf").exists()]
    print(f"  map/fonts       {len(glyphs)}/{len(FONT_RANGES)} glyph ranges of {FONT_STACK}")
    ok &= len(glyphs) == len(FONT_RANGES)
    v = ROOT / "vendor" / "maplibre" / "VERSION"
    print(f"vendor/maplibre/  {v.read_text().strip() if v.exists() else 'missing: run `python tools/geodata.py maplibre`'}")
    return 0 if ok and v.exists() else 1


# ---------- CLI ----------

def load_manifest() -> dict:
    return json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.exists() else {}


def save_manifest(m: dict):
    MANIFEST.parent.mkdir(parents=True, exist_ok=True)
    MANIFEST.write_text(json.dumps(m, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("download", "build", "update"):
        p = sub.add_parser(name)
        p.add_argument("--only", default="geonames,naturalearth,fonts,static", help="comma-separated: geonames, naturalearth, fonts, static")
        p.add_argument("--scale", default="50m", choices=["110m", "50m", "10m"], help="Natural Earth scale for the map (default 50m)")
        p.add_argument("--refresh", action="store_true", help="download again even if a copy exists")
    sub.add_parser("check")
    p = sub.add_parser("maplibre")
    p.add_argument("version", nargs="?")
    a = ap.parse_args(argv)

    if a.cmd == "check":
        return check()
    if a.cmd == "maplibre":
        vendor_maplibre(a.version)
        return 0
    only = {s.strip() for s in a.only.split(",") if s.strip()}
    manifest = load_manifest()
    try:
        if a.cmd in ("download", "update"):
            download(only, a.refresh, a.scale, manifest)
        if a.cmd in ("build", "update"):
            if "geonames" in only:
                print("Building data/geo/places.sqlite:")
                counts = build_geonames()
                manifest["places"] = {"built": dt.date.today().isoformat(), **counts}
            if "naturalearth" in only:
                print(f"Building data/geo/map/ (1:{a.scale}):")
                build_naturalearth(a.scale, manifest)
            if "static" in only:
                print("Building data/geo/search/ (static place index):")
                build_static()
    finally:
        save_manifest(manifest)
    return 0


if __name__ == "__main__":
    sys.exit(main())
