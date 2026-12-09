"""Place database build, search ranking and coordinate handling (tools/geodata.py, tools/locations.py).

Runs on a 30-place sample of GeoNames cities1000 in tests/fixtures/geonames/, so it needs no download:

    python -m unittest discover -s tests
"""

import math
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tools"))

import geodata  # noqa: E402
import locations  # noqa: E402
from locations import LocationIndex, fold, haversine_km, place_elevation, validate_coordinates, variants  # noqa: E402

FIXTURES = HERE / "fixtures" / "geonames"


def build_sample(directory: Path) -> Path:
    db = Path(directory) / "places.sqlite"
    geodata.build_geonames(FIXTURES, db, cities_file=FIXTURES / "cities_sample.txt", quiet=True)
    return db


class SampleDb(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.db = build_sample(cls.tmp.name)
        cls.idx = LocationIndex(cls.db)

    @classmethod
    def tearDownClass(cls):
        cls.idx.close()
        cls.tmp.cleanup()

    def first(self, query, **kw):
        res = self.idx.search(query, **kw)
        self.assertTrue(res, f"no result for {query!r}")
        return res[0]


class TestFold(unittest.TestCase):
    def test_accents_case_and_punctuation(self):
        self.assertEqual(fold("São Paulo"), "sao paulo")
        self.assertEqual(fold("Saint-Étienne"), "saint etienne")
        self.assertEqual(fold("  St. Kilda  "), "st kilda")
        self.assertEqual(fold("ZÜRICH"), "zurich")

    def test_apostrophes_are_dropped_not_spaced(self):
        self.assertEqual(fold("L'Aquila"), "laquila")
        self.assertEqual(fold("Côte d’Ivoire"), "cote divoire")

    def test_letters_without_decomposition(self):
        self.assertEqual(fold("Tromsø"), "tromso")
        self.assertEqual(fold("Łódź"), "lodz")
        self.assertEqual(fold("Straße"), "strasse")

    def test_other_scripts_are_kept(self):
        self.assertEqual(fold("Москва"), "москва")
        self.assertEqual(fold("東京"), "東京")

    def test_leading_abbreviations(self):
        self.assertEqual(variants("st kilda"), ["st kilda", "saint kilda"])
        self.assertEqual(variants("mount isa"), ["mount isa", "mt isa"])
        self.assertEqual(variants("melbourne"), ["melbourne"])
        self.assertEqual(variants("st"), ["st"])  # a single word is not expanded

    def test_name_keys(self):
        keys = geodata.name_keys("St Kilda East", "St Kilda East", ["Saint Kilda East", "3183", ""])
        self.assertEqual(keys["st kilda east"], locations.KIND_NAME)
        self.assertEqual(keys["saint kilda east"], locations.KIND_NAME)  # expansion of the name itself
        self.assertEqual(keys["kilda east"], locations.KIND_WORD)
        self.assertEqual(keys["east"], locations.KIND_WORD)
        self.assertNotIn("3183", keys)  # postcodes are not names


class TestBuild(SampleDb):
    def test_counts_and_metadata(self):
        s = self.idx.status()
        self.assertTrue(s["available"])
        self.assertEqual(s["places"], 30)
        self.assertGreater(s["names"], 30)
        self.assertIn("CC BY 4.0", s["attribution"])
        self.assertEqual(self.idx.meta["schema_version"], str(locations.SCHEMA_VERSION))

    def test_lookup_tables(self):
        self.assertEqual(self.idx.countries["AU"]["name"], "Australia")
        self.assertEqual(self.idx.admin1["AU.07"], "Victoria")

    def test_missing_database(self):
        with self.assertRaises(locations.DatabaseMissing):
            LocationIndex(Path(self.tmp.name) / "nope.sqlite")


class TestSearch(SampleDb):
    def test_largest_place_of_a_name_first(self):
        res = self.idx.search("melbourne")
        self.assertEqual([r["countryCode"] for r in res[:3]], ["AU", "US", "GB"])
        self.assertEqual(res[0]["label"], "Melbourne, Victoria, Australia")

    def test_qualifier_after_comma(self):
        self.assertEqual(self.first("Melbourne, Florida")["admin1Code"], "FL")
        self.assertEqual(self.first("Richmond, Victoria")["geonameId"], 2151649)
        self.assertEqual(self.first("Richmond, Vic")["geonameId"], 2151649)  # prefix of a region name
        self.assertEqual(self.first("perth, scotland")["countryCode"], "GB")

    def test_qualifier_words_without_comma(self):
        self.assertEqual(self.first("richmond vic")["geonameId"], 2151649)  # AU state abbreviation
        self.assertEqual(self.first("Richmond VA")["admin1"], "Virginia")  # US postal code = admin1 code
        self.assertEqual(self.first("paris texas")["countryCode"], "US")
        self.assertEqual(self.first("Paris France")["countryCode"], "FR")

    def test_all_qualifiers_must_match(self):
        res = self.idx.search("springfield, il, usa")
        self.assertEqual([r["admin1Code"] for r in res], ["IL"])
        self.assertEqual(self.first("springfield, missouri")["admin1Code"], "MO")

    def test_ambiguous_abbreviation_ranks_by_population(self):
        # WA is both Western Australia and Washington: Perth exists only in the first.
        self.assertEqual(self.first("perth wa")["countryCode"], "AU")

    def test_country_filter(self):
        self.assertEqual(self.first("perth", country="GB")["countryCode"], "GB")
        self.assertEqual(self.first("perth", country="gb")["countryCode"], "GB")
        self.assertEqual(self.idx.search("perth", country="NZ"), [])

    def test_accents_and_ascii_spellings(self):
        self.assertEqual(self.first("sao paulo")["geonameId"], 3448439)
        self.assertEqual(self.first("SÃO PAULO")["geonameId"], 3448439)
        self.assertEqual(self.first("zurich")["name"], "Zürich")
        self.assertEqual(self.first("st etienne")["name"], "Saint-Étienne")

    def test_alternate_names(self):
        moscow = self.first("Москва")
        self.assertEqual(moscow["geonameId"], 524901)
        self.assertIn("matchedName", moscow)
        self.assertEqual(self.first("muenchen")["name"], "Munich")

    def test_matched_name_only_for_alternate_spellings(self):
        self.assertNotIn("matchedName", self.first("melbourne"))

    def test_saint_and_st_and_later_words(self):
        self.assertEqual(self.first("st kilda")["geonameId"], 2150660)
        self.assertEqual(self.first("saint kilda")["geonameId"], 2150660)
        self.assertEqual(self.first("kilda")["geonameId"], 2150660)
        self.assertIn(7303250, [r["geonameId"] for r in self.idx.search("st kilda")])  # St Kilda East too

    def test_short_prefix_prefers_large_places(self):
        # "Lo" (pop. 1,179) is an exact match, but a user typing "lo" most likely wants London.
        res = self.idx.search("lo")
        self.assertEqual(res[0]["name"], "London")
        self.assertIn("Lo", [r["name"] for r in res])
        # Once the query is longer, an exact name wins.
        self.assertEqual(self.first("paris")["countryCode"], "FR")

    def test_exact_beats_prefix(self):
        names = [r["name"] for r in self.idx.search("melbourne")]
        self.assertNotIn("South Melbourne", names[:3])

    def test_empty_short_and_unknown(self):
        self.assertEqual(self.idx.search(""), [])
        self.assertEqual(self.idx.search("   "), [])
        self.assertEqual(self.idx.search("m"), [])
        self.assertEqual(self.idx.search("qwertyuiop"), [])

    def test_limit(self):
        self.assertEqual(len(self.idx.search("m", limit=2)), 0)
        self.assertLessEqual(len(self.idx.search("melbourne", limit=2)), 2)
        self.assertEqual(len(self.idx.search("melbourne", limit=0)), 1)  # clamped to at least 1

    def test_unresolved_comma_qualifier_is_ignored(self):
        self.assertEqual(self.first("Melbourne, Atlantis")["countryCode"], "AU")


class TestLocationShape(SampleDb):
    KEYS = {"id", "geonameId", "name", "asciiName", "countryCode", "country", "admin1Code", "admin1", "admin2",
            "latitude", "longitude", "elevation", "elevationSource", "population", "featureCode", "timezone", "label", "source"}

    def test_fields(self):
        loc = self.idx.get(2158177)
        self.assertEqual(set(loc), self.KEYS)
        self.assertEqual(loc["id"], "geonames:2158177")
        self.assertEqual(loc["source"], "geonames")
        self.assertEqual(loc["timezone"], "Australia/Melbourne")
        self.assertAlmostEqual(loc["latitude"], -37.814, places=3)
        self.assertAlmostEqual(loc["longitude"], 144.96332, places=4)

    def test_elevation_sources(self):
        self.assertEqual((self.idx.get(4250542)["elevation"], self.idx.get(4250542)["elevationSource"]), (182, "geonames"))
        self.assertEqual((self.idx.get(2158177)["elevation"], self.idx.get(2158177)["elevationSource"]), (25, "dem"))
        suva = self.idx.get(2198148)  # no surveyed elevation, DEM -9999 (no data)
        self.assertIsNone(suva["elevation"])
        self.assertIsNone(suva["elevationSource"])

    def test_label_skips_repeats(self):
        # Moscow's region is Moscow: the label names it once.
        self.assertEqual(self.idx.get(524901)["label"], "Moscow, Russia")

    def test_get_missing(self):
        self.assertIsNone(self.idx.get(1))


class TestNearest(SampleDb):
    def test_nearest_suburb(self):
        loc = self.idx.nearest(-37.85, 144.99)
        self.assertEqual(loc["name"], "Prahran")
        self.assertLess(loc["distanceKm"], 1)

    def test_across_the_antimeridian(self):
        # 179.9° E and -179.9° (= 180.1° E) both lie just east of Labasa (179.39° E).
        self.assertEqual(self.idx.nearest(-16.4, 179.9)["name"], "Labasa")
        self.assertEqual(self.idx.nearest(-16.4, -179.9)["name"], "Labasa")
        self.assertEqual(self.idx.nearest(-13.9, -171.5)["name"], "Apia")

    def test_wrapped_longitude(self):
        self.assertEqual(self.idx.nearest(-37.85, 144.99 - 360)["name"], "Prahran")

    def test_nothing_within_range(self):
        self.assertIsNone(self.idx.nearest(0, -140))
        self.assertIsNone(self.idx.nearest(-37.85, 140.0, max_km=10))

    def test_invalid(self):
        with self.assertRaises(ValueError):
            self.idx.nearest(95, 0)


class TestCoordinates(unittest.TestCase):
    def test_validate(self):
        self.assertEqual(validate_coordinates("-37.8", "144.9"), (-37.8, 144.9))
        self.assertEqual(validate_coordinates(10, 190), (10.0, -170.0))
        self.assertEqual(validate_coordinates(10, 180), (10.0, -180.0))
        self.assertEqual(validate_coordinates(-90, -180), (-90.0, -180.0))
        for bad in [(91, 0), (-90.1, 0), ("x", 0), (None, 0), (math.nan, 0), (0, math.inf)]:
            with self.assertRaises(ValueError, msg=bad):
                validate_coordinates(*bad)

    def test_haversine(self):
        self.assertAlmostEqual(haversine_km(-37.814, 144.963, -33.868, 151.207), 713.4, delta=1.0)  # Melbourne–Sydney
        self.assertEqual(haversine_km(10, 20, 10, 20), 0)
        self.assertAlmostEqual(haversine_km(0, 179.5, 0, -179.5), 111.2, delta=0.2)  # across 180°
        self.assertAlmostEqual(haversine_km(90, 0, -90, 0), math.pi * 6371.0088, delta=0.01)

    def test_place_elevation(self):
        self.assertEqual(place_elevation(120, 118), (120, "geonames"))
        self.assertEqual(place_elevation(None, 118), (118, "dem"))
        self.assertEqual(place_elevation("", "-9999"), (None, None))
        self.assertEqual(place_elevation(0, -9999), (0, "geonames"))  # sea level is a value, not missing


if __name__ == "__main__":
    unittest.main()
