"""Assemble the static site for GitHub Pages (or any static host) in one folder.

    python tools/build_site.py _site

Copies what the browser loads: index.html, src/, vendor/, docs/ and data/, including the static
place index data/geo/search/ (build it first: `python tools/geodata.py build --only static`).
Leaves out what only the Python tools use: data/geo/raw/ and places.sqlite. Adds .nojekyll so
GitHub Pages serves every file as it is. .github/workflows/pages.yml runs this.

To try the result locally as Pages would serve it:

    python -m http.server 8180 --directory _site      # then open http://localhost:8180/
"""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INCLUDE = ["index.html", "src", "vendor", "docs", "data"]
EXCLUDE = shutil.ignore_patterns("raw", "*.sqlite", "*.tmp", "*.old", "*.part", "__pycache__", "*.pyc", "*.py")


def build(out: Path) -> int:
    if not (ROOT / "data" / "geo" / "search" / "index.json").exists():
        raise SystemExit("data/geo/search/ is missing: run `python tools/geodata.py build --only static` first "
                         "(place search on a static host needs it)")
    out = out.resolve()
    if out == ROOT or ROOT.is_relative_to(out):
        raise SystemExit(f"refusing to write the site into {out}")
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    for name in INCLUDE:
        src = ROOT / name
        if src.is_dir():
            shutil.copytree(src, out / name, ignore=EXCLUDE)
        else:
            shutil.copy2(src, out / name)
    (out / ".nojekyll").write_text("")
    files = [f for f in out.rglob("*") if f.is_file()]
    print(f"{out}: {len(files):,} files, {sum(f.stat().st_size for f in files) / 1e6:.0f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(build(Path(sys.argv[1] if len(sys.argv) > 1 else "_site")))
