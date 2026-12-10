"""The static site build (tools/build_site.py): src/ is published under a content-hashed name."""

import shutil
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT / "tools"))

import build_site  # noqa: E402


class TestVersionSrc(unittest.TestCase):
    def setUp(self):
        self.out = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.out)
        shutil.copy2(ROOT / "index.html", self.out / "index.html")
        shutil.copytree(ROOT / "src", self.out / "src")

    def test_index_loads_the_renamed_folder(self):
        name = build_site.version_src(self.out)
        self.assertRegex(name, r"^src-[0-9a-f]{10}$")
        self.assertFalse((self.out / "src").exists())
        self.assertTrue((self.out / name / "main.js").is_file())
        html = (self.out / "index.html").read_text(encoding="utf-8")
        self.assertIn(f'src="{name}/main.js"', html)
        self.assertIn(f'href="{name}/style.css"', html)
        self.assertNotIn('"src/', html)

    def test_name_follows_the_contents(self):
        other = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, other)
        shutil.copy2(ROOT / "index.html", other / "index.html")
        shutil.copytree(ROOT / "src", other / "src")
        (other / "src" / "main.js").write_text((other / "src" / "main.js").read_text(encoding="utf-8") + "\n// changed\n", encoding="utf-8")
        self.assertNotEqual(build_site.version_src(self.out), build_site.version_src(other))

    def test_modules_reach_data_and_vendor_from_a_sibling_folder(self):
        # Every module's own path to data/ and vendor/ climbs out of src/; a sibling keeps the depth.
        name = build_site.version_src(self.out)
        for f in (self.out / name).rglob("*.js"):
            text = f.read_text(encoding="utf-8")
            self.assertNotIn("/src/", text, f"{f.name} names src/ directly")


if __name__ == "__main__":
    unittest.main()
