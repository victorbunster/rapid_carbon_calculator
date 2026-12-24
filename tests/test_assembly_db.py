"""The assembly library (data/assemblies/) and its checker (tools/assembly_db.py): the partition type."""

import copy
import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import assembly_db  # noqa: E402

DATA = ROOT / "data" / "assemblies"


class Library(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cdb, cls.adb = assembly_db.load()

    def test_every_type_has_examples(self):
        types = {a["type"] for a in self.adb.values()}
        self.assertEqual(types, set(assembly_db.TYPES))

    def test_partitions_are_complete_and_internal_on_both_faces(self):
        parts = [a for a in self.adb.values() if a["type"] == "partition"]
        self.assertEqual(len(parts), 4)
        for a in parts:
            r = assembly_db.calc(a, self.cdb)
            self.assertTrue(r["carbon_complete"], a["id"])
            self.assertEqual((r["rsi"], r["rse"]), (0.13, 0.13), a["id"])

    def test_stud_partitions_come_close_to_nabers_systems(self):
        def gwp(i):
            return assembly_db.calc(self.adb[i], self.cdb)["gwp"]

        def system(i):
            return self.cdb[i]["gwp"]["per_unit"]["default"]

        self.assertAlmostEqual(gwp("library/partition/timber-stud-plasterboard"), system("nabers/ceilings-and-walls/wall-system-timber-frame-2-sides-plasterboard"), delta=5)
        self.assertAlmostEqual(gwp("library/partition/steel-stud-plasterboard"), system("nabers/ceilings-and-walls/wall-system-steel-frame-2-sides-plasterboard-92mm-stud"), delta=5)

    def test_existing_and_upgrade_roles(self):
        """Typical existing constructions (uninsulated) and upgrades (adding R) for the Reuse tab."""
        existing = [a for a in self.adb.values() if a.get("role") == "existing"]
        upgrades = [a for a in self.adb.values() if a.get("role") == "upgrade"]
        self.assertEqual({a["type"] for a in existing}, {"wall", "window", "roof", "floor"})
        self.assertEqual({a["type"] for a in upgrades}, {"wall", "window", "roof", "floor"})
        for a in existing + upgrades:
            r = assembly_db.calc(a, self.cdb)
            self.assertTrue(r["carbon_complete"] and r["mass_complete"], a["id"])
        for a in existing:
            self.assertGreater(assembly_db.calc(a, self.cdb)["U"], 1.0, a["id"])

    def test_unknown_role_fails(self):
        doc = json.loads((DATA / "library.json").read_text(encoding="utf-8"))
        bad = copy.deepcopy(doc)
        bad["assemblies"][0]["role"] = "demolished"
        self.assertTrue(assembly_db.validate_doc(bad, self.cdb))

    def test_unknown_type_fails(self):
        doc = json.loads((DATA / "library.json").read_text(encoding="utf-8"))
        bad = copy.deepcopy(doc)
        bad["assemblies"][0]["type"] = "door"
        self.assertTrue(assembly_db.validate_doc(bad, self.cdb))
        self.assertEqual(assembly_db.validate_doc(doc, self.cdb), [])


if __name__ == "__main__":
    unittest.main()
