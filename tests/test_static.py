"""The static place index for hosts without the server (tools/geodata.py build_static).

The browser tests (tests/browser/static.test.js) search the committed fixture index in
tests/fixtures/static/ with the same expectations as test_locations.py, and check the browser's
fold() against fold_vectors.json. This file keeps those fixtures in step with the exporter.
After changing the exporter or fold(), regenerate them with:

    python tests/test_static.py --write
"""

import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tools"))
sys.path.insert(0, str(HERE))

import geodata  # noqa: E402
import locations  # noqa: E402
from test_locations import FIXTURES, build_sample  # noqa: E402

STATIC = HERE / "fixtures" / "static"
# Small limits, so that a 30-place sample still splits prefixes and spreads places over buckets.
MAX_LEAF = 40
BUCKETS = 16

EDGE_CASES = ["São Paulo", "Saint-Étienne", "L'Aquila", "Côte d’Ivoire", "STRASSE", "Straße", "ẞ", "ΟΔΥΣΣΕΥΣ", "Tromsø", "Łódź",
              "İstanbul", "Ærøskøbing", "  St.  Kilda  ", "東京", "서울", "हिन्दी", "ﬁnland", "Ｔｏｋｙｏ", "𠀋𡈽", "a_b-c", "١٢٣",
              # Where Python's casefold() differs from JavaScript's toLowerCase() (see staticSearch.js fold):
              "ᏣᎳᎩ", "ꮳꮃꭹ", "ᏸᏹᏺ", "ᲀᲁᲂᲃᲄᲅᲆᲇᲈ", "ϐϑϕϖϰϱϵ", "և", "ſ", "ﬅ", "ŉ"]


def fold_vectors() -> list:
    texts = list(EDGE_CASES)
    for line in (FIXTURES / "cities_sample.txt").read_text(encoding="utf-8").splitlines():
        r = line.split("\t")
        texts += [r[1], r[2], *[a for a in r[3].split(",") if a]]
    seen, out = set(), []
    for t in texts:
        if t not in seen:
            seen.add(t)
            out.append([t, locations.fold(t)])
    return out


def build_fixture_index(out: Path):
    with tempfile.TemporaryDirectory() as tmp:
        geodata.build_static(build_sample(tmp), out, max_leaf=MAX_LEAF, buckets=BUCKETS, quiet=True)


def read_tree(root: Path) -> dict:
    files = {}
    for f in sorted(root.rglob("*.json")):
        doc = json.loads(f.read_text(encoding="utf-8"))
        if f.name == "index.json" and f.parent == root:
            doc.pop("built", None)  # the time the sample database was built
        files[f.relative_to(root).as_posix()] = doc
    return files


def write_fixtures():
    if (STATIC / "index").exists():
        shutil.rmtree(STATIC / "index")
    STATIC.mkdir(parents=True, exist_ok=True)
    build_fixture_index(STATIC / "index")
    (STATIC / "fold_vectors.json").write_text(json.dumps(fold_vectors(), ensure_ascii=False, indent=0) + "\n", encoding="utf-8")
    print(f"wrote {STATIC}")


class TestFixturesCurrent(unittest.TestCase):
    def test_fold_vectors(self):
        committed = json.loads((STATIC / "fold_vectors.json").read_text(encoding="utf-8"))
        self.assertEqual(committed, fold_vectors(), "run python tests/test_static.py --write")

    def test_fixture_index(self):
        with tempfile.TemporaryDirectory() as tmp:
            build_fixture_index(Path(tmp) / "index")
            self.assertEqual(read_tree(STATIC / "index"), read_tree(Path(tmp) / "index"), "run python tests/test_static.py --write")


class TestStaticIndex(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.db = build_sample(cls.tmp.name)
        cls.out = Path(cls.tmp.name) / "search"
        cls.counts = geodata.build_static(cls.db, cls.out, max_leaf=MAX_LEAF, buckets=BUCKETS, quiet=True)
        cls.index = json.loads((cls.out / "index.json").read_text(encoding="utf-8"))
        with locations.LocationIndex(cls.db) as idx:
            cls.rows = idx.db.execute("SELECT key, kind, place_id FROM names").fetchall()
            cls.places = {r[0] for r in idx.db.execute("SELECT id FROM places")}

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def shard(self, key: str):
        """The file the browser reads for `key` (staticSearch.js shardFor)."""
        split = set(self.index["split"])
        n, p = 1, key[0]
        while p in split and len(key) > n:
            n += 1
            p = key[:n]
        path = self.out / "names" / f"{geodata.shard_name(p)}.json"
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None

    def test_prefixes_are_split(self):
        self.assertTrue(self.index["split"], "the sample should exercise split prefixes")
        self.assertEqual(self.index["maxLeaf"], MAX_LEAF)

    def test_every_key_is_found_where_the_browser_looks(self):
        for key, kind, pid in self.rows:
            doc = self.shard(key)
            self.assertIsNotNone(doc, key)
            self.assertIn([key[len(doc["prefix"]):], kind, pid], doc["keys"], key)
            self.assertIn(str(pid), doc["places"])

    def test_leaves_hold_every_key_of_their_prefix(self):
        for f in (self.out / "names").glob("*.json"):
            doc = json.loads(f.read_text(encoding="utf-8"))
            if doc["partial"]:
                continue
            p = doc["prefix"]
            expected = sorted([k[len(p):], kind, pid] for k, kind, pid in self.rows if k.startswith(p))
            self.assertEqual(sorted(doc["keys"]), expected, p)

    def test_partial_files_hold_exact_keys_and_largest_places(self):
        pop = {int(i): v[2] for f in (self.out / "names").glob("*.json") for i, v in json.loads(f.read_text(encoding="utf-8"))["places"].items()}
        for p in self.index["split"]:
            doc = json.loads((self.out / "names" / f"{geodata.shard_name(p)}.json").read_text(encoding="utf-8"))
            self.assertTrue(doc["partial"])
            self.assertTrue(all([k[len(p):], kind, pid] in doc["keys"] for k, kind, pid in self.rows if k == p), p)
            under = {pid for k, _, pid in self.rows if k.startswith(p)}
            biggest = max(under, key=lambda i: (pop[i], -i))
            self.assertIn(str(biggest), doc["places"], p)

    def test_place_buckets_and_grid_cover_every_place(self):
        found = {int(i) for f in (self.out / "places").glob("*.json") for i in json.loads(f.read_text(encoding="utf-8"))}
        self.assertEqual(found, self.places)
        for f in (self.out / "places").glob("*.json"):
            self.assertTrue(all(int(i) % BUCKETS == int(f.stem) for i in json.loads(f.read_text(encoding="utf-8"))))
        cells = {}
        for f in (self.out / "grid").glob("*.json"):
            for pid, lat, lon in json.loads(f.read_text(encoding="utf-8")):
                cells[pid] = f.stem
                a, b = map(int, f.stem.split("_"))
                self.assertTrue(a <= lat < a + 5 and b <= lon < b + 5, (pid, f.stem))
        self.assertEqual(set(cells), self.places)

    def test_index_tables(self):
        self.assertEqual(self.index["countries"]["AU"], "Australia")
        self.assertEqual(self.index["admin1"]["AU.07"], "Victoria")
        self.assertIn(["AU.07", 0, "vic"], self.index["qualifiers"])
        self.assertIn(["US", 1, "usa"], self.index["qualifiers"])
        self.assertEqual(self.index["places"], 30)

    def test_shard_names(self):
        self.assertEqual(geodata.shard_name("new y"), "new_y")
        self.assertEqual(geodata.shard_name("мос"), "~0043c~0043e~00441")
        self.assertEqual(geodata.shard_name("𠀋"), "~2000b")
        names = [geodata.shard_name(p) for p in ["a b", "a_b", "a~b", "ab", "a", "~", "_"]]
        self.assertEqual(len(set(names)), len(names), "file names must be distinct")


if __name__ == "__main__":
    if "--write" in sys.argv:
        write_fixtures()
    else:
        unittest.main()
