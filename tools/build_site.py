"""Assemble the static site for GitHub Pages (or any static host) in one folder.

    python tools/build_site.py _site

Copies what the browser loads: index.html, src/, vendor/, docs/ and data/, including the static
place index data/geo/search/ (build it first: `python tools/geodata.py build --only static`).
Leaves out what only the Python tools use: data/geo/raw/ and places.sqlite. Adds .nojekyll so
GitHub Pages serves every file as it is. .github/workflows/pages.yml runs this.

src/ is published as src-<hash>/, named after a hash of its contents, and index.html is pointed at
it. Pages lets browsers keep files for 10 minutes, so without this a reload just after a deploy can
pair the new index.html with an old cached main.js (buttons that do nothing). Every module in src/
reaches data/ and vendor/ through ../, which a sibling folder keeps working.

To try the result locally as Pages would serve it:

    python -m http.server 8180 --directory _site      # then open http://localhost:8180/
"""

from __future__ import annotations

import hashlib
import re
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
    version_src(out)
    (out / ".nojekyll").write_text("")
    files = [f for f in out.rglob("*") if f.is_file()]
    print(f"{out}: {len(files):,} files, {sum(f.stat().st_size for f in files) / 1e6:.0f} MB")
    return 0


def version_src(out: Path) -> str:
    """Rename out/src to out/src-<hash of its files> and point out/index.html at it. Returns the new name."""
    digest = hashlib.sha256()
    for f in sorted(p for p in (out / "src").rglob("*") if p.is_file()):
        digest.update(f.relative_to(out / "src").as_posix().encode() + b"\0" + f.read_bytes() + b"\0")
    name = f"src-{digest.hexdigest()[:10]}"
    (out / "src").rename(out / name)
    index = out / "index.html"
    html, n = re.subn(r'((?:href|src)=")src/', rf"\g<1>{name}/", index.read_text(encoding="utf-8"))
    if n == 0:
        raise SystemExit("index.html loads nothing from src/: nothing to version")
    index.write_text(html, encoding="utf-8")
    return name


if __name__ == "__main__":
    sys.exit(build(Path(sys.argv[1] if len(sys.argv) > 1 else "_site")))
