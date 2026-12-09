"""Search the GeoNames place database (data/geo/places.sqlite) by name, and look up places.

The database is built by `python tools/geodata.py build` from GeoNames `cities1000`
(every populated place with 1,000 people or more, plus seats of administrative regions).
Standard library only; no network access at runtime. As a module:

    from locations import LocationIndex
    idx = LocationIndex()                       # data/geo/places.sqlite, opened read-only
    idx.search("richmond, victoria")            # best matches first, as Location dicts
    idx.search("São Paulo", country="BR")
    idx.get(2158177)                            # one place by GeoNames id
    idx.nearest(-37.81, 144.96)                 # nearest place to a coordinate

From the command line:

    python tools/locations.py search "st kilda"
    python tools/locations.py nearest -37.81 144.96

A Location is a plain dict, the same shape the browser receives from tools/serve.py:

    id, geonameId, name, asciiName, countryCode, country, admin1Code, admin1, admin2,
    latitude, longitude, elevation, elevationSource, population, featureCode,
    timezone, label, source, [matchedName], [distanceKm]

Coordinates are WGS84 decimal degrees. `elevation` is metres above sea level: the GeoNames
`elevation` field when given, else its `dem` value (SRTM3 or GTOPO30), else None.
"""

from __future__ import annotations

import math
import re
import sqlite3
import sys
import unicodedata
from pathlib import Path

DB_PATH = Path(__file__).resolve().parent.parent / "data" / "geo" / "places.sqlite"

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE countries (
    code TEXT PRIMARY KEY, iso3 TEXT, name TEXT NOT NULL, capital TEXT, continent TEXT,
    population INTEGER, geoname_id INTEGER
);
CREATE TABLE admin1 (code TEXT PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT, geoname_id INTEGER);
CREATE TABLE admin2 (code TEXT PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT, geoname_id INTEGER);
CREATE TABLE places (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, ascii_name TEXT,
    latitude REAL NOT NULL, longitude REAL NOT NULL,
    feature_class TEXT, feature_code TEXT, country_code TEXT, admin1_code TEXT, admin2_code TEXT,
    population INTEGER NOT NULL DEFAULT 0, elevation INTEGER, dem INTEGER, timezone TEXT, modified TEXT
);
-- Every searchable spelling of a place, folded by fold(). A prefix search is a range scan of the key.
-- kind: 0 = name, 1 = ASCII name, 2 = alternate name, 3 = later word of the name ("kilda" for St Kilda)
CREATE TABLE names (
    key TEXT NOT NULL, place_id INTEGER NOT NULL, kind INTEGER NOT NULL, population INTEGER NOT NULL,
    PRIMARY KEY (key, place_id)
) WITHOUT ROWID;
"""

# Built after the bulk insert, which is faster than maintaining them during it.
INDEXES = """
CREATE INDEX places_lat ON places (latitude);
CREATE INDEX places_country ON places (country_code, admin1_code);
"""

KIND_NAME, KIND_ASCII, KIND_ALT, KIND_WORD = 0, 1, 2, 3

# Letters NFKD does not split into a base letter and a mark.
_LETTERS = str.maketrans({"ø": "o", "Ø": "o", "æ": "ae", "Æ": "ae", "œ": "oe", "Œ": "oe", "đ": "d", "Đ": "d",
                          "ł": "l", "Ł": "l", "ı": "i", "þ": "th", "Þ": "th", "ð": "d", "Ð": "d", "ħ": "h"})
_APOSTROPHES = re.compile(r"[’'`ʼ‘´]")
_SEPARATORS = re.compile(r"[\W_]+", re.UNICODE)


def fold(text: str) -> str:
    """Search key of a name: no accents, case-folded, apostrophes dropped, punctuation as single spaces.

    "São Paulo" -> "sao paulo", "Saint-Étienne" -> "saint etienne", "L'Aquila" -> "laquila",
    "St. Kilda" -> "st kilda". Scripts without a Latin form (e.g. Москва) are kept, case-folded.
    The browser's copy in src/location/staticSearch.js must give the same result; the browser tests
    check it against tests/fixtures/static/fold_vectors.json.
    """
    text = unicodedata.normalize("NFKD", text.translate(_LETTERS))
    # Nonspacing marks (category Mn): a rule src/location/staticSearch.js can apply identically.
    text = "".join(c for c in text if unicodedata.category(c) != "Mn")
    text = _APOSTROPHES.sub("", text.casefold())
    return _SEPARATORS.sub(" ", text).strip()


# Abbreviated and full forms of a leading word; both spellings are indexed.
_LEADING = {"st": "saint", "ste": "sainte", "mt": "mount", "ft": "fort", "pt": "port"}
_LEADING.update({v: k for k, v in list(_LEADING.items())})


def variants(key: str) -> list[str]:
    """`key` plus the same name with its leading word abbreviated or expanded (St Kilda <-> Saint Kilda)."""
    first, _, rest = key.partition(" ")
    if rest and first in _LEADING:
        return [key, f"{_LEADING[first]} {rest}"]
    return [key]


# Common country names that GeoNames does not use as the country's name.
COUNTRY_ALIASES = {
    "usa": "US", "us": "US", "united states of america": "US", "america": "US",
    "uk": "GB", "britain": "GB", "great britain": "GB", "england": "GB", "scotland": "GB", "wales": "GB",
    "northern ireland": "GB", "holland": "NL", "uae": "AE", "south korea": "KR", "korea": "KR",
    "north korea": "KP", "russia": "RU", "czech republic": "CZ", "ivory coast": "CI", "vietnam": "VN",
    "laos": "LA", "syria": "SY", "iran": "IR", "turkey": "TR", "burma": "MM", "macedonia": "MK",
}

# Postal abbreviations of states and provinces whose GeoNames admin1 codes are numeric.
# US states need none: their admin1 codes already are the postal abbreviations (US.CA, US.TX).
ADMIN1_ABBREVIATIONS = {
    "AU": {"nsw": "02", "act": "01", "nt": "03", "qld": "04", "sa": "05", "tas": "06", "vic": "07", "wa": "08"},
    "CA": {"ab": "01", "bc": "02", "mb": "03", "nb": "04", "nl": "05", "ns": "07", "on": "08", "pe": "09",
           "pei": "09", "qc": "10", "sk": "11", "yt": "12", "nt": "13", "nu": "14"},
}

ELEVATION_NO_DATA = -9999


class DatabaseMissing(RuntimeError):
    """The place database has not been built: run `python tools/geodata.py update`."""


class LocationIndex:
    """Read-only access to a place database built by tools/geodata.py."""

    def __init__(self, path: Path | str = DB_PATH):
        self.path = Path(path)
        if not self.path.is_file():
            raise DatabaseMissing(f"{self.path} not found: run `python tools/geodata.py update` to build it")
        self._db = None
        self.meta = dict(self.db.execute("SELECT key, value FROM meta"))
        if int(self.meta.get("schema_version", 0)) != SCHEMA_VERSION:
            raise DatabaseMissing(f"{self.path} has schema {self.meta.get('schema_version')}, expected {SCHEMA_VERSION}: rebuild it")
        self.countries = {r["code"]: dict(r) for r in self.db.execute("SELECT * FROM countries")}
        self.admin1 = {r["code"]: r["name"] for r in self.db.execute("SELECT code, name FROM admin1")}
        self._qualifiers = self._qualifier_table()

    @property
    def db(self) -> sqlite3.Connection:
        """The connection, reopened on demand after release()."""
        if self._db is None:
            self._db = sqlite3.connect(f"{self.path.resolve().as_uri()}?mode=ro", uri=True, check_same_thread=False)
            self._db.row_factory = sqlite3.Row
        return self._db

    def release(self):
        """Closes the file but keeps the lookup tables; the next query reopens it.

        A server calls this after each request so the database can be rebuilt while it runs
        (Windows cannot replace a file another process has open).
        """
        if self._db is not None:
            self._db.close()
            self._db = None

    def close(self):
        self.release()

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        self.close()

    # ---------- public API ----------

    def status(self) -> dict:
        n = self.db.execute("SELECT count(*) FROM places").fetchone()[0]
        meta = {k: v for k, v in self.meta.items() if k not in ("schema_version", "places", "names")}
        return {"available": True, **meta, "places": n, "names": int(self.meta.get("names", 0))}

    def get(self, place_id: int) -> dict | None:
        row = self.db.execute("SELECT * FROM places WHERE id = ?", (int(place_id),)).fetchone()
        return self._location(row) if row else None

    def search(self, query: str, limit: int = 10, country: str | None = None) -> list[dict]:
        """Places whose name, ASCII name or an alternate name starts with the query, best first.

        Text after a comma, or trailing words that name a country or region, narrow the search:
        "Richmond, Victoria", "Richmond VIC", "Paris Texas", "Springfield, IL, USA".
        Ranking: an exact name beats a prefix; the place's own name beats an alternate name;
        a matched country or region beats none; then larger population first.
        """
        limit = max(1, min(int(limit), 50))
        country = country.upper() if country else None
        best: dict[int, tuple[float, tuple]] = {}
        for name, quals, strict in self._interpretations(query):
            if len(fold(name)) < 2 and not (name and quals):
                continue
            for row, kind, exact, matched in self._candidates(name, quals, country, limit * 8):
                score = _score(row, kind, exact, bool(quals), strict, len(fold(name)))
                prev = best.get(row["id"])
                if prev is None or score > prev[0]:
                    best[row["id"]] = (score, (row, matched))
        ranked = sorted(best.values(), key=lambda x: (-x[0], -x[1][0]["population"], x[1][0]["id"]))
        out = []
        for _, (row, matched) in ranked[:limit]:
            loc = self._location(row)
            if matched:
                loc["matchedName"] = matched
            out.append(loc)
        return out

    def nearest(self, latitude: float, longitude: float, max_km: float = 200.0) -> dict | None:
        """The place nearest to a coordinate within `max_km`, with its distance in `distanceKm`."""
        lat, lon = validate_coordinates(latitude, longitude)
        radius = 0.25  # degrees of latitude; doubled until something is found
        while True:
            rows = self._box(lat, lon, radius)
            if rows:
                dist, row = min(((haversine_km(lat, lon, r["latitude"], r["longitude"]), r) for r in rows), key=lambda x: x[0])
                # A place outside the box's inscribed circle could be nearer: search once more with that radius.
                if dist <= radius * 110.0 or radius >= 180:
                    break
                rows = self._box(lat, lon, dist / 110.0 + 0.01)
                dist, row = min(((haversine_km(lat, lon, r["latitude"], r["longitude"]), r) for r in rows), key=lambda x: x[0])
                break
            if radius * 110.0 > max_km * 2:
                return None
            radius *= 2
        if dist > max_km:
            return None
        loc = self._location(row)
        loc["distanceKm"] = round(dist, 2)
        return loc

    # ---------- internals ----------

    def _candidates(self, name: str, quals: list, country: str | None, cap: int):
        """(row, best kind, exact?, matched alternate spelling) for places with a name starting with `name`.

        Each qualifier must match: the place is in one of its countries or one of its admin1 regions.
        """
        key = fold(name)
        if not key:
            return []
        where, args = ["n.key >= ? AND n.key < ?"], [key, key + "􏿿"]
        for countries, admins in quals:
            ors = []
            if countries:
                ors.append(f"p.country_code IN ({','.join('?' * len(countries))})")
                args += sorted(countries)
            if admins:
                ors.append(f"(p.country_code || '.' || p.admin1_code) IN ({','.join('?' * len(admins))})")
                args += sorted(admins)
            where.append(f"({' OR '.join(ors)})")
        if country:
            where.append("p.country_code = ?")
            args.append(country)
        sql = f"""
            SELECT p.*, min(n.kind) AS kind, max(n.key = ?) AS exact,
                   (SELECT n2.key FROM names n2 WHERE n2.place_id = p.id AND n2.key >= ? AND n2.key < ?
                    ORDER BY n2.kind, length(n2.key) LIMIT 1) AS mkey
            FROM names n JOIN places p ON p.id = n.place_id
            WHERE {' AND '.join(where)}
            GROUP BY p.id
            ORDER BY exact DESC, n.population DESC
            LIMIT ?"""
        rows = self.db.execute(sql, [key, key, key + "􏿿", *args, cap]).fetchall()
        # Only an alternate-name match is worth showing: the query matched a spelling other than the name.
        return [(r, r["kind"], bool(r["exact"]), _display(r["mkey"]) if r["kind"] == KIND_ALT else None) for r in rows]

    def _interpretations(self, query: str):
        """(name, qualifiers, strict) readings of a query; qualifiers are ({country codes}, {CC.admin1 codes}).

        "Richmond, Victoria" -> name "Richmond", qualifier Victoria (prefix matches allowed after a comma).
        "Paris Texas" -> the whole text as a name, and name "Paris" with qualifier Texas (exact matches only).
        """
        query = (query or "").strip()
        if "," in query:
            head, *rest = [p.strip() for p in query.split(",")]
            quals = []
            for part in rest:
                if part:
                    q = self._resolve(part, prefix=True)
                    if q:
                        quals.append(q)
            yield head, quals, bool(quals)
            return
        yield query, [], False
        words = query.split()
        quals = []
        while len(words) > 1:
            for n in range(min(4, len(words) - 1), 0, -1):
                q = self._resolve(" ".join(words[-n:]), prefix=False)
                if q:
                    quals.append(q)
                    words = words[:-n]
                    break
            else:
                break
        if quals:
            yield " ".join(words), quals, True

    def _resolve(self, text: str, prefix: bool):
        """Countries and admin1 regions a qualifier names, or None. Codes and abbreviations match exactly."""
        key = fold(text)
        if not key:
            return None
        countries, admins = set(), set()
        for code, kind, k in self._qualifiers:
            if k == key or (prefix and len(key) >= 3 and kind == "name" and k.startswith(key)):
                (countries if "." not in code else admins).add(code)
        if not countries and not admins:
            return None
        return countries, admins

    def _qualifier_table(self):
        """(code, kind, folded text) for every country and admin1 region: names, ISO codes and abbreviations."""
        out = []
        for c in self.countries.values():
            out += [(c["code"], "code", c["code"].lower()), (c["code"], "name", fold(c["name"]))]
            if c["iso3"]:
                out.append((c["code"], "code", c["iso3"].lower()))
        out += [(code, "name", alias) for alias, code in COUNTRY_ALIASES.items() if code in self.countries]
        for code, name, ascii_name in self.db.execute("SELECT code, name, ascii_name FROM admin1"):
            cc, _, sub = code.partition(".")
            out.append((code, "name", fold(name)))
            if ascii_name and fold(ascii_name) != fold(name):
                out.append((code, "name", fold(ascii_name)))
            if sub.isalpha() and len(sub) <= 3:
                out.append((code, "code", sub.lower()))  # US.TX, also e.g. GB.ENG
        for cc, table in ADMIN1_ABBREVIATIONS.items():
            out += [(f"{cc}.{sub}", "code", abbr) for abbr, sub in table.items() if f"{cc}.{sub}" in self.admin1]
        return out

    def _box(self, lat: float, lon: float, radius: float):
        # Longitude span at the box's poleward edge, where a degree is shortest, so the box holds the whole circle.
        dlon = radius / max(math.cos(math.radians(min(abs(lat) + radius, 89.0))), 0.01)
        lat_lo, lat_hi = lat - radius, lat + radius
        if dlon >= 180:
            return self.db.execute("SELECT * FROM places WHERE latitude BETWEEN ? AND ?", (lat_lo, lat_hi)).fetchall()
        lo, hi = lon - dlon, lon + dlon
        ranges = [(lo, hi)]
        if lo < -180:  # the box crosses the antimeridian: search both sides
            ranges = [(lo + 360, 180), (-180, hi)]
        elif hi > 180:
            ranges = [(lo, 180), (-180, hi - 360)]
        rows = []
        for a, b in ranges:
            rows += self.db.execute(
                "SELECT * FROM places WHERE latitude BETWEEN ? AND ? AND longitude BETWEEN ? AND ?", (lat_lo, lat_hi, a, b)
            ).fetchall()
        return rows

    def _location(self, row) -> dict:
        country = self.countries.get(row["country_code"], {})
        admin1 = self.admin1.get(f"{row['country_code']}.{row['admin1_code']}") if row["admin1_code"] else None
        admin2 = None
        if row["admin2_code"]:
            r = self.db.execute("SELECT name FROM admin2 WHERE code = ?", (f"{row['country_code']}.{row['admin1_code']}.{row['admin2_code']}",)).fetchone()
            admin2 = r[0] if r else None
        elevation, source = place_elevation(row["elevation"], row["dem"])
        name = row["name"]
        parts = [name] + [p for p in (admin1, country.get("name")) if p and p != name]
        return {
            "id": f"geonames:{row['id']}",
            "geonameId": row["id"],
            "name": name,
            "asciiName": row["ascii_name"],
            "countryCode": row["country_code"],
            "country": country.get("name"),
            "admin1Code": row["admin1_code"] or None,
            "admin1": admin1,
            "admin2": admin2,
            "latitude": row["latitude"],
            "longitude": row["longitude"],
            "elevation": elevation,
            "elevationSource": source,
            "population": row["population"],
            "featureCode": row["feature_code"],
            "timezone": row["timezone"],
            "label": ", ".join(parts),
            "source": "geonames",
        }


def _display(key: str | None) -> str | None:
    """A folded key in title case for display: "muenchen" -> "Muenchen"."""
    return key.title() if key else None


def _score(row, kind: int, exact: bool, qualified: bool, strict: bool, key_len: int) -> float:
    s = 10.0 * math.log10(row["population"] + 1)  # 0 .. ~75
    # While the user is still typing ("lo"), a large city that starts with it beats a village named it.
    s += (100 if key_len > 3 else 25) if exact else 0
    s += {KIND_NAME: 30, KIND_ASCII: 30, KIND_ALT: 12, KIND_WORD: 0}[kind]
    s += 60 if qualified and strict else 0
    s += {"PPLC": 12, "PPLA": 6, "PPLA2": 3}.get(row["feature_code"], 0)
    return s


def place_elevation(elevation, dem) -> tuple[int | None, str | None]:
    """Elevation in metres and where it comes from: "geonames" (surveyed), "dem" (SRTM3/GTOPO30) or none."""
    if elevation is not None and elevation != "":
        return int(elevation), "geonames"
    if dem is not None and dem != "" and int(dem) != ELEVATION_NO_DATA:
        return int(dem), "dem"
    return None, None


def validate_coordinates(latitude, longitude) -> tuple[float, float]:
    """WGS84 (lat, lon) as floats; longitude wrapped into [-180, 180). Raises ValueError when out of range."""
    try:
        lat, lon = float(latitude), float(longitude)
    except (TypeError, ValueError):
        raise ValueError("latitude and longitude must be numbers") from None
    if not (math.isfinite(lat) and math.isfinite(lon)):
        raise ValueError("latitude and longitude must be finite")
    if not -90 <= lat <= 90:
        raise ValueError(f"latitude {lat} is outside -90..90")
    if not -180 <= lon < 180:
        lon = round(((lon + 180) % 360) - 180, 9)  # rounded: the modulo leaves float noise (144.96000000000004)
    return lat, lon


def haversine_km(lat1, lon1, lat2, lon2) -> float:
    """Great-circle distance in km on a sphere of radius 6371.0088 km (the mean Earth radius)."""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6371.0088 * math.asin(min(1.0, math.sqrt(a)))


if __name__ == "__main__":
    import json
    import time

    sys.stdout.reconfigure(encoding="utf-8")
    cmd, *rest = sys.argv[1:] or ["status"]
    with LocationIndex() as idx:
        t0 = time.perf_counter()
        if cmd == "search":
            out = idx.search(" ".join(rest), limit=10)
            for loc in out:
                extra = f"  [{loc['matchedName']}]" if "matchedName" in loc else ""
                print(f"{loc['label']:<60} {loc['latitude']:9.4f} {loc['longitude']:10.4f}  pop {loc['population']:>9,}{extra}")
        elif cmd == "nearest":
            print(json.dumps(idx.nearest(float(rest[0]), float(rest[1])), indent=2, ensure_ascii=False))
        elif cmd == "get":
            print(json.dumps(idx.get(int(rest[0])), indent=2, ensure_ascii=False))
        else:
            print(json.dumps(idx.status(), indent=2))
        print(f"({(time.perf_counter() - t0) * 1000:.1f} ms)", file=sys.stderr)
