"""The heating and cooling system database (data/hvac/) and its checker (tools/hvac_db.py)."""

import copy
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))

import hvac_db  # noqa: E402


def doc_with(system):
    return {"source": {"id": "test", "name": "Test"}, "systems": [system]}


GOOD = {
    "id": "heating/test-heat-pump",
    "name": "Test heat pump",
    "service": "heating",
    "carrier": "electricity",
    "efficiency": 3.13,
    "metric": "SCOP",
    "regulatory_value": {"quantity": "ηs", "value": 125, "unit": "%"},
    "rating": "Regulatory minimum",
    "reference": "Test regulation, Annex II",
}


class TestCommittedData(unittest.TestCase):
    def test_every_source_is_valid(self):
        for path in hvac_db.source_files():
            with self.subTest(path.name):
                self.assertEqual(hvac_db.validate_doc(hvac_db.read_json(path)), [])

    def test_both_services_are_covered(self):
        db = hvac_db.load()
        for service in ("heating", "cooling"):
            systems = db.for_service(service)
            self.assertGreater(len(systems), 3, service)
            self.assertIn(f"{service}/none", db)
            for s in systems:
                self.assertTrue(s["reference"].strip(), s["id"])

    def test_app_defaults_exist(self):
        # DEFAULT_SYSTEMS in src/hvac.js
        js = (ROOT / "src" / "hvac.js").read_text(encoding="utf-8")
        db = hvac_db.load()
        for sid in ("heating/split-heat-pump", "cooling/split-air-conditioner"):
            self.assertIn(f'"{sid}"', js)
            self.assertIn(sid, db)


class TestValidation(unittest.TestCase):
    def test_good_system(self):
        self.assertEqual(hvac_db.validate_doc(doc_with(GOOD)), [])

    def errors(self, **changes):
        s = copy.deepcopy(GOOD)
        for k, v in changes.items():
            if v is None:
                s.pop(k, None)
            else:
                s[k] = v
        return hvac_db.validate_doc(doc_with(s))

    def test_missing_reference(self):
        self.assertTrue(any("missing 'reference'" in e for e in self.errors(reference=None)))

    def test_efficiency_out_of_range(self):
        self.assertTrue(any("above" in e for e in self.errors(efficiency=40, regulatory_value=None, rating="Product")))

    def test_efficiency_must_follow_the_regulation(self):
        self.assertTrue(any("does not follow" in e for e in self.errors(efficiency=3.5)))

    def test_boiler_percentage_is_not_multiplied(self):
        boiler = dict(carrier="gas", metric="Seasonal efficiency", efficiency=0.86,
                      regulatory_value={"quantity": "ηs", "value": 86, "unit": "%"})
        self.assertEqual(self.errors(**boiler), [])

    def test_id_matches_service(self):
        self.assertTrue(any("does not start with its service" in e for e in self.errors(service="cooling")))

    def test_scop_needs_electricity(self):
        self.assertTrue(any("applies to electricity" in e for e in self.errors(carrier="gas")))

    def test_none_carrier_and_metric_go_together(self):
        self.assertTrue(any("go together" in e for e in self.errors(carrier="none")))

    def test_unknown_field(self):
        self.assertTrue(any("unknown field" in e for e in self.errors(cop=3)))

    def test_duplicate_ids(self):
        doc = doc_with(GOOD)
        doc["systems"].append(copy.deepcopy(GOOD))
        self.assertTrue(any("duplicate id" in e for e in hvac_db.validate_doc(doc)))


if __name__ == "__main__":
    unittest.main()
