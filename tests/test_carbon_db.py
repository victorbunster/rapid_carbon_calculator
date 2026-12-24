"""The embodied carbon factor database (data/carbon/) and its checker (tools/carbon_db.py)."""

import json
import re
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))

import carbon_db  # noqa: E402

DATA = ROOT / "data" / "carbon"


class CommittedFiles(unittest.TestCase):
    """The committed files pass the checker, and the estimates say where they come from."""

    @classmethod
    def setUpClass(cls):
        cls.db = carbon_db.load(DATA)  # validates every source and properties file
        cls.estimates = json.loads((DATA / "estimates.json").read_text(encoding="utf-8"))["factors"]

    def test_every_file_validates(self):
        for path in carbon_db.source_files(DATA):
            doc = carbon_db.read_json(path)
            self.assertEqual(carbon_db.validate_doc(doc), [], path.name)

    def test_estimates_are_rated_and_cited(self):
        for f in self.estimates:
            with self.subTest(f["id"]):
                self.assertTrue(f["id"].startswith("estimate/"))
                self.assertEqual(f["data_quality"]["rating"], "Estimate")
                self.assertGreater(len(f.get("reference", "")), 40, "a reference that names the source")
                self.assertIn("(estimate)", f["name"])
                self.assertIn(f["id"], self.db)

    def test_kw_is_a_declared_unit(self):
        schema = json.loads((DATA / "schema.json").read_text(encoding="utf-8"))
        self.assertIn("kW", schema["$defs"]["factor"]["properties"]["declared_unit"]["enum"])
        f = {"id": "test/kw", "name": "Per kW", "declared_unit": "kW", "gwp": {"per_unit": {"default": 90}}}
        self.assertEqual(carbon_db.validate_doc({"source": {"id": "test", "name": "Test"}, "factors": [f]}), [])
        self.assertEqual(carbon_db.CarbonDb.carbon(f, 10), 900)


class PvFactors(unittest.TestCase):
    """The PV estimates: units, and the arithmetic their references state."""

    @classmethod
    def setUpClass(cls):
        cls.db = carbon_db.load(DATA)

    def per_kg(self, factor_id):
        f = self.db[factor_id]
        return f["gwp"]["per_unit"]["default"] / f["mass_per_unit"]

    def test_units(self):
        units = {k: self.db[f"estimate/pv/{k}"]["declared_unit"] for k in ("module-mono-topcon-double-glass", "mounting-pitched-roof", "mounting-flat-roof", "inverter-string")}
        self.assertEqual(units, {"module-mono-topcon-double-glass": "m2", "mounting-pitched-roof": "m2", "mounting-flat-roof": "m2", "inverter-string": "kW"})
        for k in units:
            self.assertEqual(self.db[f"estimate/pv/{k}"]["type"], "Solar PV")

    def test_mounting_is_masses_times_nabers(self):
        al = self.per_kg("nabers/extruded-aluminium/aluminium-extruded-uncoated")
        steel = self.per_kg("nabers/structural-steel/structural-framing-steel-cold-rolled-lightweight")
        self.assertAlmostEqual(al, 30.2)
        self.assertAlmostEqual(steel, 4.05)
        # IEA PVPS T12-19:2020 Table 35, kg per m² of panel.
        for key, al_kg, steel_kg in (("pitched-roof", 2.84, 1.50), ("flat-roof", 2.52, 0.267)):
            f = self.db[f"estimate/pv/mounting-{key}"]
            self.assertAlmostEqual(f["gwp"]["per_unit"]["default"], al_kg * al + steel_kg * steel, delta=0.05, msg=key)
            self.assertIn(f"aluminium {al_kg:g} kg", f["reference"])
            self.assertIn("Table 35", f["reference"])

    def test_inverter_scales_the_cited_2_5_kw_result(self):
        f = self.db["estimate/pv/inverter-string"]
        self.assertAlmostEqual(f["gwp"]["per_unit"]["default"], 358 * (10 / 2.5) ** 0.68 / 10, delta=0.05)
        self.assertIn("358 kgCO2e", f["reference"])

    def test_module_is_the_epd_value(self):
        f = self.db["estimate/pv/module-mono-topcon-double-glass"]
        self.assertEqual(f["gwp"]["per_unit"]["default"], 89.7)
        self.assertRegex(f["reference"], re.escape("NEPD-4908-4258-EN"))
        self.assertIn("8.97E+01", f["reference"])


if __name__ == "__main__":
    unittest.main()
