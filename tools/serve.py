"""Serve the app, plus a small JSON API for location search and (later) climate data.

    python tools/serve.py                      # http://127.0.0.1:8173
    python tools/serve.py --port 8080 --bind 0.0.0.0

Static files are served from the repository root, as `python -m http.server` does. The app
still runs under a plain static server; it then has no place search (coordinates can still be
typed in, and the map still works).

API (GET, JSON, UTF-8). Errors are {"error": code, "message": text} with a 4xx/5xx status.

    /api/location/status                       {"available": bool, "places": n, "dataset", "built", ...}
    /api/location/search?q=TEXT[&limit=10][&country=AU]
                                               {"query", "results": [Location], "tookMs"}
    /api/location/place/ID                     Location (ID is the GeoNames id, with or without "geonames:")
    /api/location/nearest?lat=LAT&lon=LON[&maxKm=200]
                                               Location with distanceKm, or 404
    /api/climate?lat=LAT&lon=LON[&elevation=M][&start=1991&end=2020][&base=18]
                                               ClimateSummary (see tools/climate.py); 501 until implemented

Location is documented in tools/locations.py. Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parent))
import climate  # noqa: E402
import locations  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
MAX_QUERY = 200


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message


class Places:
    """The place index, opened on first use and reopened when the database file is rebuilt."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self.lock = threading.Lock()
        self.index: locations.LocationIndex | None = None
        self.stamp = None

    def get(self) -> locations.LocationIndex:
        try:
            st = self.path.stat()
        except FileNotFoundError:
            raise ApiError(503, "no_place_database", "The place database is not installed: run `python tools/geodata.py update`.") from None
        stamp = (st.st_mtime_ns, st.st_size)
        if self.index is None or stamp != self.stamp:
            try:
                self.index = locations.LocationIndex(self.path)
            except locations.DatabaseMissing as e:
                raise ApiError(503, "no_place_database", str(e)) from None
            self.stamp = stamp
        return self.index

    def close(self):
        with self.lock:
            if self.index:
                self.index.close()
            self.index = self.stamp = None

    def call(self, fn):
        # One request at a time; searches take a few milliseconds. The file is released after each
        # request so `geodata.py build` can replace it while the server runs.
        with self.lock:
            index = self.get()
            try:
                return fn(index)
            finally:
                index.release()


def _param(qs: dict, name: str, default=None):
    v = qs.get(name)
    return v[0] if v else default


def _float(qs: dict, name: str, required=True, default=None):
    v = _param(qs, name)
    if v is None or v == "":
        if required:
            raise ApiError(400, "missing_parameter", f"`{name}` is required")
        return default
    try:
        return float(v)
    except ValueError:
        raise ApiError(400, "bad_parameter", f"`{name}` must be a number") from None


def _coords(qs: dict) -> tuple[float, float]:
    try:
        return locations.validate_coordinates(_float(qs, "lat"), _float(qs, "lon"))
    except ValueError as e:
        raise ApiError(400, "bad_coordinates", str(e)) from None


def handle_api(path: str, qs: dict, places: Places, provider=None) -> tuple[int, object]:
    """Route one API request: (HTTP status, JSON body). Kept free of HTTP plumbing for the tests."""
    parts = [p for p in path.split("/") if p][1:]  # drop "api"
    if parts[:1] == ["location"]:
        sub = parts[1:]
        if sub == ["status"]:
            try:
                return 200, places.call(lambda i: i.status())
            except ApiError as e:
                return 200, {"available": False, "message": e.message}
        if sub == ["search"]:
            q = (_param(qs, "q") or "").strip()
            if len(q) > MAX_QUERY:
                raise ApiError(400, "query_too_long", f"queries are limited to {MAX_QUERY} characters")
            try:
                limit = int(_param(qs, "limit", 10))
            except ValueError:
                raise ApiError(400, "bad_parameter", "`limit` must be an integer") from None
            country = _param(qs, "country")
            if country is not None and not (len(country) == 2 and country.isalpha()):
                raise ApiError(400, "bad_parameter", "`country` must be an ISO 3166-1 alpha-2 code")
            t0 = time.perf_counter()
            results = places.call(lambda i: i.search(q, limit=limit, country=country)) if q else []
            return 200, {"query": q, "results": results, "tookMs": round((time.perf_counter() - t0) * 1000, 1)}
        if len(sub) == 2 and sub[0] == "place":
            raw = sub[1].removeprefix("geonames:")
            if not raw.isdigit():
                raise ApiError(400, "bad_id", "place ids are GeoNames ids (digits)")
            loc = places.call(lambda i: i.get(int(raw)))
            if not loc:
                raise ApiError(404, "not_found", f"no place with id {raw}")
            return 200, loc
        if sub == ["nearest"]:
            lat, lon = _coords(qs)
            max_km = min(max(_float(qs, "maxKm", required=False, default=200.0), 0.1), 2000.0)
            loc = places.call(lambda i: i.nearest(lat, lon, max_km=max_km))
            if not loc:
                raise ApiError(404, "not_found", f"no place within {max_km:g} km")
            return 200, loc
    if parts == ["climate"]:
        lat, lon = _coords(qs)
        opts = {}
        if (s := _param(qs, "start")) and (e := _param(qs, "end")):
            opts["period"] = (int(s), int(e))
        if (b := _float(qs, "base", required=False)) is not None:
            opts["heating_base"] = opts["cooling_base"] = b
        try:
            query = climate.ClimateQuery(latitude=lat, longitude=lon, elevation=_float(qs, "elevation", required=False), **opts)
        except ValueError as e:
            raise ApiError(400, "bad_parameter", str(e)) from None
        try:
            return 200, (provider or climate.get_provider()).summary(query)
        except climate.ClimateNotAvailable as e:
            raise ApiError(501, "climate_not_available", str(e)) from None
    raise ApiError(404, "not_found", f"no API endpoint {path}")


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".mjs": "text/javascript",
        ".js": "text/javascript",
        ".wasm": "application/wasm",
        ".json": "application/json",
        ".geojson": "application/geo+json",
        ".pbf": "application/x-protobuf",
    }

    def __init__(self, *args, places: Places, **kwargs):
        self.places = places
        super().__init__(*args, **kwargs)

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/api" or url.path.startswith("/api/"):
            return self.api(url)
        if self.hidden(url.path):
            return self.send_json(404, {"error": "not_found", "message": "not served"})
        return super().do_GET()

    def do_HEAD(self):
        url = urlsplit(self.path)
        if url.path.startswith("/api/") or self.hidden(url.path):
            self.send_response(404 if self.hidden(url.path) else 405)
            self.send_header("Content-Length", "0")
            return self.end_headers()
        return super().do_HEAD()

    @staticmethod
    def hidden(path: str) -> bool:
        """The place database and raw downloads are used by the API, not served as files."""
        p = path.lower()
        return p.startswith("/data/geo/raw/") or p.endswith((".sqlite", ".sqlite.tmp", ".part")) or "/.git/" in p or p.startswith("/.git")

    def api(self, url):
        try:
            status, body = handle_api(url.path, parse_qs(url.query), self.places)
        except ApiError as e:
            status, body = e.status, {"error": e.code, "message": e.message}
        except Exception as e:  # noqa: BLE001 - report, don't kill the thread
            self.log_error("API error: %r", e)
            status, body = 500, {"error": "internal", "message": str(e)}
        self.send_json(status, body)

    def send_json(self, status: int, body):
        data = json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        if os.environ.get("RCC_QUIET"):
            return
        super().log_message(fmt, *args)


def make_server(bind="127.0.0.1", port=8173, db=locations.DB_PATH, root=ROOT) -> ThreadingHTTPServer:
    places = Places(db)
    server = ThreadingHTTPServer((bind, port), partial(Handler, directory=str(root), places=places))
    server.places = places  # closed with server.places.close()
    return server


def main(argv=None):
    ap = argparse.ArgumentParser(description="Serve the Rapid Carbon Calculator with its location API")
    ap.add_argument("--bind", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8173)
    ap.add_argument("--db", default=str(locations.DB_PATH), help="place database (default data/geo/places.sqlite)")
    a = ap.parse_args(argv)
    server = make_server(a.bind, a.port, Path(a.db))
    status = "place search on" if Path(a.db).exists() else "no place database: run `python tools/geodata.py update` for place search"
    print(f"Serving {ROOT} at http://{a.bind}:{a.port}/ ({status})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
