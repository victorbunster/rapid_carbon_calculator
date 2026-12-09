"""Convert the NABERS "National material emission factors database" workbook to JSON.

Usage:
    python tools/import_nabers.py "path/to/National material emission factors database - v2026.3.xlsx"

Writes data/carbon/nabers-<version>.json and points data/carbon/index.json at it
(replacing the previous NABERS version in the manifest). Factor ids do not contain
the version, so projects that reference them keep working after an update.

Needs openpyxl (pip install openpyxl). Everything else in the database is stdlib-only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path

import openpyxl

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "carbon"

DB_SHEET = "Emission Factors database"
INTRO_SHEET = "Introduction"

# Header labels in the machine-readable header row of the database sheet.
COLUMNS = {
    "type": "EF material type",
    "category": "EF material category",
    "tab": "EXCLUDE",  # "Relevant tab in Technical Workbook" (first EXCLUDE column)
    "description": "Description",
    "unit": "Declared unit",
    "rating": "Data qualitative rating",
    "uncertainty": "Uncertainty adjustment (%)",
    "u_default": "Upfront carbon emission - Default (uncertainty adjusted) (kgCO2e/declared unit)",
    "u_max": "Upfront carbon emission - Max (kgCO2e/declared unit)",
    "u_min": "Upfront carbon emission - Min (kgCO2e/declared unit)",
    "u_avg": "Upfront carbon emission - Average (kg CO2e/declared unit)",
    "k_default": "Upfront carbon emission - Default (uncertainty adjusted) (kgCO2e/kg)",
    "k_max": "Upfront carbon emission - Max (kgCO2e/kg)",
    "k_min": "Upfront carbon emission - Min (kgCO2e/kg)",
    "k_avg": "Upfront carbon emission - Average (kg CO2e/kg)",
    "s_unit": "Upfront carbon storage- Average (kg CO2e/declared unit)",
    "s_kg": "Upfront carbon storage - Average (kg CO2e/kg)",
    "conversion": "Conversion",
    "conversion_unit": "Conversion unit",
    "weighted": "Weighted averaged used?",
}
# Notes sit in the second "EXCLUDE" column; its display header (one row up) is "Notes".
NOTES_HEADER = "Notes"

UNITS = {"m³": "m3", "m²": "m2", "tonne": "t", "kg": "kg", "unit": "unit", "m": "m"}


def clean(value):
    """Strip strings, scrub float noise, keep ints as ints."""
    if isinstance(value, str):
        value = value.strip()
        return value or None
    if isinstance(value, float):
        value = float(f"{value:.6g}")
        return int(value) if value.is_integer() else value
    return value


def slug(text: str) -> str:
    text = text.lower()
    for a, b in (("≤", " max "), ("≥", " min "), (">", " over "), ("<", " under "),
                 ("+", " plus "), ("&", " and "), ("%", " pct "), ("³", "3"), ("²", "2"),
                 ("é", "e"), ("ç", "c")):
        text = text.replace(a, b)
    text = re.sub(r"(\d)\.(\d)", r"\1-\2", text)
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def find_header(ws):
    """Return (row index, {label: column index}) of the machine-readable header row."""
    for r, row in enumerate(ws.iter_rows(values_only=True), 1):
        if row and row[0] == COLUMNS["type"]:
            cols = {}
            for c, label in enumerate(row):
                if isinstance(label, str) and label not in cols:
                    cols[label] = c
            display = next(ws.iter_rows(min_row=r - 1, max_row=r - 1, values_only=True))
            notes = [c for c, label in enumerate(display) if label == NOTES_HEADER]
            missing = [label for label in COLUMNS.values() if label not in cols]
            if missing or not notes:
                sys.exit(f"Header row {r} is missing columns: {missing or [NOTES_HEADER]}. "
                         "The workbook layout has changed; update COLUMNS in this script.")
            cols[NOTES_HEADER] = notes[0]
            return r, cols
    sys.exit(f"No header row starting with {COLUMNS['type']!r} in sheet {DB_SHEET!r}.")


def read_intro(wb):
    """Version and publication date from the Introduction sheet."""
    version = published = None
    for row in wb[INTRO_SHEET].iter_rows(values_only=True):
        cells = [c for c in row if c is not None]
        if len(cells) >= 2 and cells[0] == "Version":
            version = str(cells[1])
        elif len(cells) >= 2 and cells[0] == "Published" and isinstance(cells[1], dt.datetime):
            published = cells[1].date().isoformat()
    if not version:
        sys.exit("Could not find the version on the Introduction sheet.")
    return version, published


def stats(get, prefix):
    out = {"default": get(f"{prefix}_default"), "average": get(f"{prefix}_avg"),
           "min": get(f"{prefix}_min"), "max": get(f"{prefix}_max")}
    return {k: v for k, v in out.items() if v is not None}


def convert(xlsx: Path):
    wb = openpyxl.load_workbook(xlsx, data_only=True, read_only=False)
    version, published = read_intro(wb)
    ws = wb[DB_SHEET]
    header_row, cols = find_header(ws)

    factors, seen, warnings = [], set(), []
    for r, row in enumerate(ws.iter_rows(min_row=header_row + 1, values_only=True), header_row + 1):
        if row[0] is None:
            break  # the table ends at the first blank row; helper rows below are ignored

        def get(key):
            return clean(row[cols[COLUMNS[key]]])

        typ, cat, unit_raw = get("type"), get("category"), get("unit")
        unit = UNITS.get(str(unit_raw).lower()) or UNITS.get(unit_raw)
        if unit is None:
            sys.exit(f"Row {r}: unknown declared unit {unit_raw!r}; add it to UNITS.")

        fid = f"nabers/{slug(typ)}/{slug(cat)}"
        if fid in seen:
            sys.exit(f"Row {r}: duplicate id {fid}")
        seen.add(fid)

        # Conversion = kg per declared unit. Its unit should read kg/<declared unit>.
        mass = get("conversion")
        conv_unit = get("conversion_unit")
        if not isinstance(conv_unit, str):
            warnings.append(f"row {r} ({typ} / {cat}): conversion unit is {conv_unit!r}, "
                            f"taken as kg/{unit_raw}")
        elif conv_unit.split("/")[0] != "kg" or UNITS.get(conv_unit.split("/")[1].lower(),
                                                           UNITS.get(conv_unit.split("/")[1])) != unit:
            sys.exit(f"Row {r}: conversion unit {conv_unit!r} does not match declared unit {unit_raw!r}")

        factor = {
            "id": fid,
            "name": f"{typ} – {cat}" if cat != typ else typ,
            "type": typ,
            "category": cat,
            "description": get("description"),
            "declared_unit": unit,
            "gwp": {"per_unit": stats(get, "u"), "per_kg": stats(get, "k")},
            "carbon_storage": {"per_unit": get("s_unit") or 0, "per_kg": get("s_kg") or 0},
            "mass_per_unit": mass,
            "data_quality": {
                "rating": get("rating"),
                "uncertainty_factor": get("uncertainty"),
                "weighted_average": str(get("weighted")).lower() == "yes",
            },
            "notes": clean(row[cols[NOTES_HEADER]]),
            "reference": f"NABERS technical workbook tab: {get('tab')}",
        }
        factors.append({k: v for k, v in factor.items() if v is not None})

    source = {
        "id": f"nabers-{version}",
        "name": "National material emission factors database",
        "publisher": "NABERS (NSW Government)",
        "version": version,
        "published": published,
        "url": "https://www.nabers.gov.au",
        "region": "AU",
        "stages": "A1-A3",
        "notes": ("Cradle-to-gate upfront emission factors used by NABERS Embodied Carbon. "
                  "gwp 'default' is the max in category × the uncertainty adjustment for the "
                  "data quality tier; NABERS advises against using min and max directly."),
        "generated_by": "tools/import_nabers.py",
    }
    return {"source": {k: v for k, v in source.items() if v}, "factors": factors}, warnings


def update_manifest(filename: str):
    path = DATA / "index.json"
    manifest = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {
        "description": "Embodied carbon factor database. Sources load in this order; "
                       "a factor id that appears again in a later source replaces the earlier one.",
        "schema": "schema.json",
        "sources": [],
    }
    sources = [s for s in manifest["sources"] if not s.startswith("nabers-")]
    manifest["sources"] = [filename] + sources
    if "custom.json" not in manifest["sources"]:
        manifest["sources"].append("custom.json")
    write_json(path, manifest)


def write_json(path: Path, data):
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("xlsx", type=Path, help="NABERS emission factors workbook (.xlsx)")
    args = ap.parse_args()

    data, warnings = convert(args.xlsx)
    DATA.mkdir(parents=True, exist_ok=True)
    filename = f"{data['source']['id']}.json"
    write_json(DATA / filename, data)
    update_manifest(filename)

    for w in warnings:
        print(f"warning: {w}")
    print(f"Wrote {len(data['factors'])} factors to data/carbon/{filename}")


if __name__ == "__main__":
    main()
