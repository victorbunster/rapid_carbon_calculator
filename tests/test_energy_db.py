"""The energy emission factor database (data/energy/) and its checker (tools/energy_db.py)."""

import copy
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))

import energy_db  # noqa: E402


def doc_with(*factors):
    return {"source": {"id": "test", "name": "Test"}, "factors": list(factors)}


GOOD = {
    "id": "gas/AU-07",
    "carrier": "gas",
    "country": "AU",
    "region": "07",
    "area": "Victoria",
    "scope1_2": 0.18551,
    "scope3": 0.0144,
    "total": 0.19991,
    "year": 2026,
    "published": {"unit": "kg CO2-e/GJ", "scope1_2": 51.53, "scope3": 4.0, "table": "Tables 5 and 6"},
}


class TestCommittedData(unittest.TestCase):
    def test_every_source_is_valid(self):
        for path in energy_db.source_files():
            with self.subTest(path.name):
                self.assertEqual(energy_db.validate_doc(energy_db.read_json(path)), [])

    def test_every_australian_state_and_territory_has_its_own_electricity_factor(self):
        db = energy_db.load()
        for code, name in energy_db.AU_REGIONS.items():
            with self.subTest(name):
                f = db.match("electricity", "AU", code)
                self.assertEqual(f["id"], f"electricity/AU-{code}")
                self.assertEqual(f["source"], "nga-2026")
                self.assertIn("scope3", f)

    def test_nga_state_values(self):
        db = energy_db.load()
        self.assertAlmostEqual(db.match("electricity", "AU", "07")["scope1_2"], 0.74)  # Victoria
        self.assertAlmostEqual(db.match("electricity", "AU", "06")["total"], 0.24)  # Tasmania
        self.assertAlmostEqual(db.match("gas", "AU", "07")["scope1_2"], 51.53 / 277.7778, places=5)

    def test_nga_wins_over_ember_for_australia(self):
        self.assertEqual(energy_db.load().match("electricity", "AU")["source"], "nga-2026")

    def test_matching_falls_back_from_region_to_country_to_world(self):
        db = energy_db.load()
        self.assertEqual(db.match("electricity", "AU", "99")["id"], "electricity/AU")
        self.assertEqual(db.match("electricity", "FR", "11")["id"], "electricity/FR")
        self.assertEqual(db.match("electricity", "ZZ")["id"], "electricity/world")
        self.assertEqual(db.match("gas", "FR")["id"], "gas/world")
        self.assertIsNone(db.match("district_heat", "AU", "07"))

    def test_every_fuel_has_a_world_default(self):
        db = energy_db.load()
        for carrier in ("electricity", "gas", "lpg", "oil", "biomass"):
            with self.subTest(carrier):
                self.assertIsNotNone(db.match(carrier))

    def test_ember_covers_large_countries(self):
        db = energy_db.load()
        for country in ("US", "CN", "IN", "GB", "DE", "FR", "BR", "CL", "NZ"):
            with self.subTest(country):
                f = db.match("electricity", country)
                self.assertEqual(f["id"], f"electricity/{country}")
                self.assertGreater(f["total"], 0)


class TestValidation(unittest.TestCase):
    def errors(self, **changes):
        f = {**copy.deepcopy(GOOD), **changes}
        for k in [k for k, v in changes.items() if v is None]:
            del f[k]
        return energy_db.validate_doc(doc_with(f))

    def test_good_entry(self):
        self.assertEqual(self.errors(), [])

    def test_total_must_be_the_sum_of_the_scopes(self):
        self.assertTrue(any("not scope1_2 + scope3" in e for e in self.errors(total=0.25)))

    def test_conversion_from_the_published_value_is_checked(self):
        self.assertTrue(any("does not follow from" in e for e in self.errors(scope1_2=0.2, total=0.2144)))

    def test_id_must_match_carrier_and_area(self):
        self.assertTrue(any("should be gas/AU-07" in e for e in self.errors(id="gas/AU-08")))
        self.assertTrue(any("should be gas/AU" in e for e in self.errors(id="gas/AU-07", region=None)))

    def test_region_needs_a_country(self):
        self.assertTrue(any("needs its country" in e for e in self.errors(country=None, id="gas/world")))

    def test_missing_scope3_needs_a_note(self):
        e = self.errors(scope3=None, total=0.18551, published={"unit": "kg CO2-e/GJ", "scope1_2": 51.53, "table": "Table 5"})
        self.assertTrue(any("why scope3 is missing" in x for x in e))
        e = self.errors(scope3=None, total=0.18551, note="Not published.", published={"unit": "kg CO2-e/GJ", "scope1_2": 51.53, "table": "Table 5"})
        self.assertEqual(e, [])

    def test_combined_value_needs_its_basis(self):
        e = self.errors(scope1_2=None, scope3=None, total=0.5, published=None)
        self.assertTrue(any("needs its basis" in x for x in e))
        self.assertEqual(self.errors(scope1_2=None, scope3=None, total=0.5, published=None, basis="Life-cycle"), [])

    def test_scope3_alone_is_an_error(self):
        self.assertTrue(any("scope3 without scope1_2" in e for e in self.errors(scope1_2=None, total=0.0144, published=None, basis="x")))

    def test_schema_rules(self):
        self.assertTrue(any("is not one of" in e for e in self.errors(carrier="steam")))
        self.assertTrue(any("below 0" in e for e in self.errors(scope3=-0.1)))
        self.assertTrue(any("expected an integer" in e for e in self.errors(year=2026.5)))
        self.assertTrue(any("unknown field" in e for e in self.errors(colour="red")))

    def test_duplicate_ids(self):
        self.assertTrue(any("duplicate id" in e for e in energy_db.validate_doc(doc_with(GOOD, GOOD))))


class TestEmberBuild(unittest.TestCase):
    def test_latest_year_per_country_and_the_world(self):
        head = "Area,ISO 3 code,Year,Area type,Electricity source,Emissions intensity (gCO2e/kWh)\n"
        rows = [
            "France,FRA,2024,Country or economy,Total generation,30.5",
            "France,FRA,2025,Country or economy,Total generation,41.224",
            "France,FRA,2025,Country or economy,Solar,47.5",
            "Nowhere,ZZZ,2025,Country or economy,Total generation,100",
            "Europe,,2025,Region,Total generation,250",
            "World,,2025,Region,Total generation,459.0",
            "World,,2024,Region,Total generation,470.0",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / "ember.csv"
            csv_path.write_text(head + "\n".join(rows) + "\n", encoding="utf-8")
            info = Path(tmp) / "countryInfo.txt"
            info.write_text("#ISO\tISO3\nFR\tFRA\t250\n", encoding="utf-8")
            doc = energy_db.ember_doc(csv_path, info)
        self.assertEqual(energy_db.validate_doc(doc), [])
        by_id = {f["id"]: f for f in doc["factors"]}
        self.assertEqual(sorted(by_id), ["electricity/FR", "electricity/world"])
        self.assertEqual(by_id["electricity/FR"]["year"], 2025)
        self.assertAlmostEqual(by_id["electricity/FR"]["total"], 0.04122)
        self.assertAlmostEqual(by_id["electricity/world"]["total"], 0.459)
        self.assertNotIn("scope1_2", by_id["electricity/FR"])


if __name__ == "__main__":
    unittest.main()
