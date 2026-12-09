"""The HTTP server: location API, climate interface stub and static files (tools/serve.py)."""

import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tools"))
sys.path.insert(0, str(HERE))
os.environ["RCC_QUIET"] = "1"

import climate  # noqa: E402
import serve  # noqa: E402
from test_locations import build_sample  # noqa: E402


class Server:
    def __init__(self, db: Path):
        self.httpd = serve.make_server("127.0.0.1", 0, db)
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.httpd.places.close()

    def get(self, path, method="GET"):
        req = urllib.request.Request(self.base + path, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, r.headers, r.read()
        except urllib.error.HTTPError as e:
            with e:
                return e.code, e.headers, e.read()

    def json(self, path):
        status, headers, body = self.get(path)
        return status, json.loads(body.decode("utf-8")) if body else None


class TestApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.srv = Server(build_sample(cls.tmp.name))

    @classmethod
    def tearDownClass(cls):
        cls.srv.close()
        cls.tmp.cleanup()

    def test_status(self):
        status, body = self.srv.json("/api/location/status")
        self.assertEqual(status, 200)
        self.assertTrue(body["available"])
        self.assertEqual(body["places"], 30)

    def test_search(self):
        status, headers, raw = self.srv.get("/api/location/search?q=s%C3%A3o%20paulo&limit=3")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/json; charset=utf-8")
        body = json.loads(raw.decode("utf-8"))
        self.assertEqual(body["query"], "são paulo")
        self.assertEqual(body["results"][0]["name"], "São Paulo")
        self.assertLessEqual(len(body["results"]), 3)
        self.assertIn("tookMs", body)

    def test_search_with_country_and_qualifiers(self):
        _, body = self.srv.json("/api/location/search?q=perth&country=GB")
        self.assertEqual([r["countryCode"] for r in body["results"]], ["GB"])
        _, body = self.srv.json("/api/location/search?q=Richmond%2C+Victoria")
        self.assertEqual(body["results"][0]["geonameId"], 2151649)

    def test_search_empty_query(self):
        status, body = self.srv.json("/api/location/search?q=")
        self.assertEqual((status, body["results"]), (200, []))

    def test_search_validation(self):
        self.assertEqual(self.srv.json("/api/location/search?q=paris&limit=ten")[0], 400)
        self.assertEqual(self.srv.json("/api/location/search?q=paris&country=FRA")[0], 400)
        status, body = self.srv.json("/api/location/search?q=" + "a" * 201)
        self.assertEqual((status, body["error"]), (400, "query_too_long"))

    def test_place(self):
        status, body = self.srv.json("/api/location/place/geonames:2158177")
        self.assertEqual((status, body["name"]), (200, "Melbourne"))
        self.assertEqual(self.srv.json("/api/location/place/2158177")[1]["countryCode"], "AU")
        self.assertEqual(self.srv.json("/api/location/place/1")[0], 404)
        self.assertEqual(self.srv.json("/api/location/place/abc")[0], 400)

    def test_nearest(self):
        status, body = self.srv.json("/api/location/nearest?lat=-37.85&lon=144.99")
        self.assertEqual((status, body["name"]), (200, "Prahran"))
        self.assertIn("distanceKm", body)
        self.assertEqual(self.srv.json("/api/location/nearest?lat=0&lon=-140")[0], 404)
        self.assertEqual(self.srv.json("/api/location/nearest?lat=-37.85&lon=140&maxKm=5")[0], 404)

    def test_nearest_validation(self):
        status, body = self.srv.json("/api/location/nearest?lat=-37.85")
        self.assertEqual((status, body["error"]), (400, "missing_parameter"))
        self.assertEqual(self.srv.json("/api/location/nearest?lat=100&lon=0")[1]["error"], "bad_coordinates")
        self.assertEqual(self.srv.json("/api/location/nearest?lat=abc&lon=0")[1]["error"], "bad_parameter")

    def test_unknown_endpoint(self):
        status, body = self.srv.json("/api/nope")
        self.assertEqual((status, body["error"]), (404, "not_found"))


class TestRebuildWhileServing(unittest.TestCase):
    """geodata.py can replace the database under a running server (Windows refuses to replace open files)."""

    def test_rebuild(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = build_sample(tmp)
            srv = Server(db)
            try:
                before = srv.json("/api/location/status")[1]["built"]
                self.assertEqual(srv.json("/api/location/search?q=perth")[0], 200)
                import time
                time.sleep(1.1)  # `built` has one-second resolution
                build_sample(tmp)  # raises if the server still holds the file
                status, body = srv.json("/api/location/status")
                self.assertEqual(status, 200)
                self.assertNotEqual(body["built"], before)
                self.assertEqual(srv.json("/api/location/search?q=perth")[1]["results"][0]["countryCode"], "AU")
            finally:
                srv.close()


class TestClimateEndpoint(unittest.TestCase):
    """The climate module is not implemented: the endpoint validates input and answers 501."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.srv = Server(Path(cls.tmp.name) / "missing.sqlite")

    @classmethod
    def tearDownClass(cls):
        cls.srv.close()
        cls.tmp.cleanup()

    def test_not_implemented(self):
        status, body = self.srv.json("/api/climate?lat=-37.81&lon=144.96&elevation=31")
        self.assertEqual((status, body["error"]), (501, "climate_not_available"))

    def test_validation(self):
        self.assertEqual(self.srv.json("/api/climate?lat=-137&lon=144")[0], 400)
        self.assertEqual(self.srv.json("/api/climate?lat=-37&lon=144&start=1900&end=2000")[0], 400)

    def test_provider_is_pluggable(self):
        """A provider that returns a summary is passed the validated query."""
        seen = {}

        class Fake:
            name = "fake"

            def summary(self, q):
                seen["q"] = q
                return {"source": "fake", "query": {"latitude": q.latitude, "longitude": q.longitude, "elevation": q.elevation}}

        status, body = serve.handle_api("/api/climate", {"lat": ["-37.8"], "lon": ["504.96"], "elevation": ["31"], "base": ["15.5"]},
                                        serve.Places(Path(self.tmp.name) / "x"), provider=Fake())
        self.assertEqual(status, 200)
        self.assertEqual(body["query"], {"latitude": -37.8, "longitude": 144.96, "elevation": 31.0})
        self.assertEqual(seen["q"].heating_base, 15.5)

    def test_search_without_database(self):
        status, body = self.srv.json("/api/location/status")
        self.assertEqual(status, 200)
        self.assertFalse(body["available"])
        status, body = self.srv.json("/api/location/search?q=paris")
        self.assertEqual((status, body["error"]), (503, "no_place_database"))


class TestStatic(unittest.TestCase):
    """The app itself is served, with the location picker wired in."""

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.srv = Server(build_sample(cls.tmp.name))

    @classmethod
    def tearDownClass(cls):
        cls.srv.close()
        cls.tmp.cleanup()

    def test_index_has_site_location_and_maplibre(self):
        status, _, body = self.srv.get("/")
        html = body.decode("utf-8")
        self.assertEqual(status, 200)
        self.assertIn('id="site-location"', html)
        self.assertIn('"maplibre-gl": "./vendor/maplibre/maplibre-gl.mjs"', html)

    def test_module_types(self):
        for path, ctype in [("/vendor/maplibre/maplibre-gl.mjs", "text/javascript"), ("/vendor/maplibre/maplibre-gl-worker.mjs", "text/javascript"),
                            ("/src/location/locationPicker.js", "text/javascript"), ("/data/geo/map/countries.geojson", "application/geo+json"),
                            ("/data/geo/map/fonts/Open%20Sans%20Regular/0-255.pbf", "application/x-protobuf")]:
            status, headers, _ = self.srv.get(path, method="HEAD")
            self.assertEqual(status, 200, path)
            self.assertEqual(headers["Content-Type"].split(";")[0], ctype, path)

    def test_database_and_raw_files_are_not_served(self):
        for method in ("GET", "HEAD"):
            self.assertEqual(self.srv.get("/data/geo/places.sqlite", method)[0], 404)
            self.assertEqual(self.srv.get("/data/geo/raw/geonames/cities1000.zip", method)[0], 404)


class TestClimateInterface(unittest.TestCase):
    def test_query_from_location(self):
        q = climate.ClimateQuery.from_location({"latitude": -37.81, "longitude": 324.96, "elevation": "31", "name": "x"})
        self.assertEqual((q.latitude, q.longitude, q.elevation), (-37.81, -35.04, 31.0))
        self.assertEqual(q.period, (1991, 2020))
        self.assertEqual(q.to_dict()["period"], [1991, 2020])

    def test_query_validation(self):
        with self.assertRaises(ValueError):
            climate.ClimateQuery(latitude=91, longitude=0)
        with self.assertRaises(ValueError):
            climate.ClimateQuery(latitude=0, longitude=0, period=(2020, 1991))

    def test_era5_land_placeholder(self):
        p = climate.get_provider()
        self.assertEqual(p.name, "ERA5-Land")
        with self.assertRaises(climate.ClimateNotAvailable):
            p.summary(climate.ClimateQuery(latitude=0, longitude=0))


if __name__ == "__main__":
    unittest.main()
