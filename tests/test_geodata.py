"""Natural Earth processing (tools/geodata.py) and the committed map layers in data/geo/map/."""

import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tools"))

import geodata  # noqa: E402


def feature(geom, **props):
    return {"type": "Feature", "properties": props, "geometry": geom}


class TestSimplify(unittest.TestCase):
    def test_rounds_and_keeps_only_listed_properties(self):
        f = feature({"type": "Point", "coordinates": [144.963321, -37.814011]}, NAME="Melbourne", POP=5, X=-99)
        out = geodata.simplify_feature(f, {"name": "NAME", "x": "X"}, 3)
        self.assertEqual(out["geometry"]["coordinates"], [144.963, -37.814])
        self.assertEqual(out["properties"], {"name": "Melbourne"})  # -99 is Natural Earth's "no value"

    def test_drops_repeated_points_and_keeps_rings_closed(self):
        ring = [[0, 0], [1.0001, 0], [1.0002, 0], [1, 1], [0, 1], [0, 0]]
        out = geodata.simplify_feature(feature({"type": "Polygon", "coordinates": [ring]}), {}, 2)
        r = out["geometry"]["coordinates"][0]
        self.assertEqual(r, [[0, 0], [1.0, 0], [1, 1], [0, 1], [0, 0]])

    def test_drops_degenerate_geometry(self):
        tiny = [[0, 0], [0.0001, 0], [0.0001, 0.0001], [0, 0]]
        self.assertIsNone(geodata.simplify_feature(feature({"type": "Polygon", "coordinates": [tiny]}), {}, 2))
        self.assertIsNone(geodata.simplify_feature(feature({"type": "LineString", "coordinates": []}), {}, 2))
        self.assertIsNone(geodata.simplify_feature({"type": "Feature", "properties": {}, "geometry": None}, {}, 2))
        multi = {"type": "MultiLineString", "coordinates": [[[0, 0], [0.0001, 0]], [[0, 0], [1, 1]]]}
        self.assertEqual(geodata.simplify_feature(feature(multi), {}, 2)["geometry"]["coordinates"], [[[0, 0], [1, 1]]])


class TestMapLayers(unittest.TestCase):
    """The layers the map style uses exist, parse, and carry the properties the style reads."""

    MAP = HERE.parent / "data" / "geo" / "map"

    def load(self, name):
        doc = json.loads((self.MAP / f"{name}.geojson").read_text(encoding="utf-8"))
        self.assertEqual(doc["type"], "FeatureCollection")
        self.assertTrue(doc["features"], name)
        return doc["features"]

    def test_layers(self):
        for name in list(geodata.map_layers("50m")) + ["country_labels"]:
            with self.subTest(name):
                self.load(name)

    def test_properties_used_by_the_style(self):
        places = self.load("places")
        self.assertTrue(all("name" in f["properties"] for f in places))
        self.assertTrue(any("minzoom" in f["properties"] for f in places))
        labels = self.load("country_labels")
        self.assertTrue(all(f["geometry"]["type"] == "Point" and "name" in f["properties"] for f in labels))
        names = {f["properties"].get("name") for f in self.load("countries")}
        self.assertIn("Australia", names)

    def test_coordinates_in_range(self):
        def walk(c):
            if isinstance(c[0], (int, float)):
                yield c
            else:
                for x in c:
                    yield from walk(x)

        for name in ("places", "country_labels", "countries"):
            for f in self.load(name):
                for lon, lat in walk(f["geometry"]["coordinates"]):
                    self.assertTrue(-180 <= lon <= 180 and -90 <= lat <= 90, (name, lon, lat))

    def test_glyphs(self):
        for rng in geodata.FONT_RANGES:
            self.assertTrue((self.MAP / "fonts" / geodata.FONT_STACK / f"{rng}.pbf").is_file(), rng)


if __name__ == "__main__":
    unittest.main()
