"""The whole-life carbon defaults (data/lifecycle/) and their checker (tools/lifecycle_db.py)."""

import copy
import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))

import lifecycle_db  # noqa: E402

DATA = ROOT / "data" / "lifecycle"


class CommittedDefaults(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = lifecycle_db.load(DATA)

    def test_validates(self):
        self.assertEqual(lifecycle_db.validate(json.loads((DATA / "defaults.json").read_text(encoding="utf-8"))), [])

    def test_transport_matches_istructe_table_2_5(self):
        for scenario, expected in (("local", 0.005), ("national", 0.032), ("european", 0.161), ("global", 0.183)):
            self.assertAlmostEqual(lifecycle_db.transport_per_kg(self.db, scenario), expected, delta=0.0005, msg=scenario)
        self.assertEqual(self.db["transport"]["by_type"]["Solar PV"], "global")
        self.assertEqual(self.db["transport"]["by_type"]["Concrete in-situ"], "local")
        c2 = lifecycle_db.per_kg(self.db["transport"]["modes"], self.db["end_of_life"]["c2_km"])
        self.assertAlmostEqual(c2, 0.005, delta=0.0005)

    def test_end_of_life_and_period(self):
        self.assertEqual(self.db["study_period"]["default"], 60)
        self.assertEqual(self.db["end_of_life"]["c1_kgco2e_per_m2"], 3.4)
        self.assertEqual(self.db["end_of_life"]["c34_kgco2e_per_kg"], 0.013)
        self.assertEqual(self.db["site_activities"]["default_kgco2e_per_m2"], 0)

    def test_waste_factors(self):
        self.assertAlmostEqual(lifecycle_db.waste_factor(0.05), 0.053, places=3)
        self.assertAlmostEqual(lifecycle_db.waste_factor(0.2), 0.25, places=3)
        self.assertAlmostEqual(lifecycle_db.waste_factor(0.225), 0.290, places=3)
        self.assertEqual(self.db["waste"]["default"]["reference"], "assumption")

    def test_service_lives_follow_rics_table_9(self):
        rows = {r["row"].split(":")[0]: r["life"] for r in self.db["service_lives"]["rules"]}
        self.assertEqual(rows["Roof coverings"], 30)
        self.assertEqual(rows["Windows and external doors"], 30)
        self.assertEqual(rows["Floor finishes, finish layers"], 10)
        self.assertEqual(rows["Ceiling finishes, substrate"], 20)

    def test_replacement_rule(self):
        r = lifecycle_db.replacements
        self.assertEqual([r(60, 30), r(61, 30), r(59, 30), r(60, 15), r(60, 60), r(60, None)], [1, 2, 1, 3, 0, 0])


class BrokenDefaults(unittest.TestCase):
    def setUp(self):
        self.doc = json.loads((DATA / "defaults.json").read_text(encoding="utf-8"))

    def errors(self, change):
        doc = copy.deepcopy(self.doc)
        change(doc)
        return lifecycle_db.validate(doc)

    def test_unknown_reference(self):
        e = self.errors(lambda d: d["waste"].update(reference="nowhere"))
        self.assertTrue(any("nowhere" in x for x in e), e)

    def test_unknown_scenario_and_mode(self):
        self.assertTrue(self.errors(lambda d: d["transport"].update(default_scenario="moon")))
        self.assertTrue(self.errors(lambda d: d["transport"]["scenarios"]["local"]["km"].update(air=10)))

    def test_waste_rule_needs_one_selector_and_a_valid_regex(self):
        self.assertTrue(self.errors(lambda d: d["waste"]["rules"].append({"rate": 0.1, "row": "x"})))
        self.assertTrue(self.errors(lambda d: d["waste"]["rules"].append({"match": "(", "rate": 0.1, "row": "x"})))
        self.assertTrue(self.errors(lambda d: d["waste"]["rules"].append({"family": "plastic", "rate": 0.1, "row": "x"})))

    def test_life_rule(self):
        self.assertTrue(self.errors(lambda d: d["service_lives"]["rules"].append({"life": 80, "row": "x"})))
        self.assertTrue(self.errors(lambda d: d["service_lives"]["rules"].append({"life": 0, "row": "x"})))
        self.assertTrue(self.errors(lambda d: d["service_lives"]["rules"].append({"assembly": "door", "life": 20, "row": "x"})))

    def test_waste_rate_range(self):
        self.assertTrue(self.errors(lambda d: d["waste"]["default"].update(rate=1.0)))


if __name__ == "__main__":
    unittest.main()
