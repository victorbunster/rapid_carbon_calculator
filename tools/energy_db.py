"""Load and validate the energy emission factor database (data/energy/).

Standard library only. As a module:

    from energy_db import load
    db = load()                                   # every source in index.json
    f = db.match("electricity", "AU", "07")       # Victoria: region, then country, then world
    f["total"], f["scope1_2"], f["scope3"]        # kgCO2e per kWh delivered

From the command line:

    python tools/energy_db.py check               # validate every data file against its schema
    python tools/energy_db.py list [text]         # list factors, optionally filtered
    python tools/energy_db.py ember CSV           # rebuild ember.json from Ember's yearly CSV

`ember` needs GeoNames' countryInfo.txt (Ember uses ISO alpha-3 codes, GeoNames alpha-2), which
`python tools/geodata.py update` downloads to data/geo/raw/geonames/.
"""

from __future__ import annotations

import csv
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from carbon_db import _check, read_json  # noqa: E402  (the same JSON Schema subset)

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data" / "energy"
COUNTRY_INFO = ROOT / "data" / "geo" / "raw" / "geonames" / "countryInfo.txt"

CARRIERS = ["electricity", "gas", "lpg", "oil", "biomass", "district_heat", "district_cooling"]
KWH_PER_GJ = 1e9 / 3.6e6  # 277.78
# Published units, and the factor that turns a value in them into kgCO2e per kWh.
TO_KG_PER_KWH = {"kg CO2-e/kWh": 1, "kg CO2-e/GJ": 1 / KWH_PER_GJ, "g CO2-e/kWh": 1 / 1000}
TOLERANCE = 6e-6  # values are rounded to 5 decimals

# Australia's states and territories by GeoNames admin1 code: every one needs an electricity factor.
AU_REGIONS = {"01": "Australian Capital Territory", "02": "New South Wales", "03": "Northern Territory", "04": "Queensland",
              "05": "South Australia", "06": "Tasmania", "07": "Victoria", "08": "Western Australia"}


def source_files(data_dir: Path = DATA) -> list[Path]:
    return [data_dir / name for name in read_json(data_dir / "index.json")["sources"]]


def area_code(f: dict) -> str:
    if "country" not in f:
        return "world"
    return f"{f['country']}-{f['region']}" if "region" in f else f["country"]


class EnergyDb:
    """Factors from every source, in index.json order, plus the source records."""

    def __init__(self):
        self.factors: list[dict] = []
        self.sources: dict[str, dict] = {}

    def match(self, carrier: str, country: str | None = None, region: str | None = None) -> dict | None:
        """The factor for an area: its region, else its country, else the world. An earlier source wins a tie."""
        mine = [f for f in self.factors if f["carrier"] == carrier]
        for want in ([f"{country}-{region}"] if country and region else []) + ([country] if country else []) + ["world"]:
            for f in mine:
                if area_code(f) == want:
                    return f
        return None


def load(data_dir: Path | str = DATA, validate: bool = True) -> EnergyDb:
    data_dir = Path(data_dir)
    db = EnergyDb()
    for path in source_files(data_dir):
        doc = read_json(path)
        if validate:
            errors = validate_doc(doc, data_dir / "schema.json")
            if errors:
                raise ValueError(f"{path.name}:\n  " + "\n  ".join(errors))
        sid = doc["source"]["id"]
        db.sources[sid] = doc["source"]
        db.factors += [{**f, "source": sid} for f in doc["factors"]]
    return db


def validate_factor(f: dict, where: str) -> list[str]:
    """Rules the schema can't express."""
    errors = []
    if "region" in f and "country" not in f:
        errors.append(f"{where}: a region needs its country")
    fid = f.get("id")
    if isinstance(fid, str) and isinstance(f.get("carrier"), str) and fid != f"{f['carrier']}/{area_code(f)}":
        errors.append(f"{where}: id {fid!r} should be {f['carrier']}/{area_code(f)}")
    a, b, total = f.get("scope1_2"), f.get("scope3"), f.get("total")
    num = lambda v: isinstance(v, (int, float)) and not isinstance(v, bool)  # noqa: E731
    if num(total):
        if num(a) and num(b) and abs(total - (a + b)) > TOLERANCE:
            errors.append(f"{where}: total {total:g} is not scope1_2 + scope3 = {a + b:.5f}")
        if num(a) and b is None:
            if abs(total - a) > TOLERANCE:
                errors.append(f"{where}: with no scope3, total must equal scope1_2")
            if not f.get("note"):
                errors.append(f"{where}: say in note why scope3 is missing")
        if a is None and b is not None:
            errors.append(f"{where}: scope3 without scope1_2")
        if a is None and b is None and not f.get("basis"):
            errors.append(f"{where}: a combined value (no scope split) needs its basis")
    pub = f.get("published")
    if isinstance(pub, dict) and pub.get("unit") in TO_KG_PER_KWH:
        k = TO_KG_PER_KWH[pub["unit"]]
        for key in ("scope1_2", "scope3", "total"):
            if num(pub.get(key)) and num(f.get(key)) and abs(pub[key] * k - f[key]) > TOLERANCE:
                errors.append(f"{where}: {key} {f[key]:g} does not follow from {pub[key]:g} {pub['unit']} "
                              f"(expected {pub[key] * k:.5f})")
            elif num(pub.get(key)) and not num(f.get(key)):
                errors.append(f"{where}: published {key} has no converted value")
    return errors


def validate_doc(doc, schema_path: Path = DATA / "schema.json") -> list[str]:
    """Problems with a factor source file."""
    schema = read_json(schema_path)
    errors: list[str] = []
    _check(doc, schema, schema, "$", errors, schema_path.parent)
    factors = [f for f in doc.get("factors", []) if isinstance(f, dict)] if isinstance(doc, dict) else []
    ids = [f.get("id") for f in factors]
    errors += [f"duplicate id {i!r}" for i in sorted({i for i in ids if ids.count(i) > 1})]
    for i, f in enumerate(factors):
        errors += validate_factor(f, f"$.factors[{i}]")
    return errors


# ---------- Ember's yearly electricity data -> ember.json ----------

def alpha3_to_alpha2(path: Path = COUNTRY_INFO) -> dict[str, str]:
    codes = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#"):
            cols = line.split("\t")
            codes[cols[1]] = cols[0]
    return codes


def ember_doc(csv_path: Path, country_info: Path = COUNTRY_INFO) -> dict:
    """Each country's latest emissions intensity of its total generation, and the world's as the fallback."""
    to2 = alpha3_to_alpha2(country_info)
    latest: dict[str, dict] = {}
    with open(csv_path, encoding="utf-8", newline="") as fh:
        for r in csv.DictReader(fh):
            if r["Electricity source"] != "Total generation" or not r["Emissions intensity (gCO2e/kWh)"]:
                continue
            if r["Area type"] == "Country or economy":
                key = to2.get(r["ISO 3 code"])
                if not key:
                    print(f"  skipped {r['Area']} ({r['ISO 3 code'] or 'no code'}): not in countryInfo.txt", file=sys.stderr)
                    continue
            elif r["Area"] == "World":
                key = "world"
            else:
                continue
            if int(r["Year"]) > latest.get(key, {}).get("year", 0):
                latest[key] = {"year": int(r["Year"]), "area": r["Area"], "g": float(r["Emissions intensity (gCO2e/kWh)"])}
    factors = []
    for key in ["world"] + sorted(k for k in latest if k != "world"):
        v = latest[key]
        f = {"id": f"electricity/{key}", "carrier": "electricity"}
        if key != "world":
            f["country"] = key
        f |= {
            "area": v["area"],
            "total": round(v["g"] / 1000, 5),
            "year": v["year"],
            "basis": "Life-cycle, generation-based",
            "published": {"unit": "g CO2-e/kWh", "total": v["g"], "table": f"release_generation_yearly_global.csv: {v['area']}, {v['year']}, Total generation"},
        }
        if key == "world":
            f["note"] = "World average: a fallback for a site whose country has no factor. Enter the local grid's factor instead."
        factors.append(f)
    return {
        "$schema": "schema.json",
        "source": {
            "id": "ember",
            "name": "Ember yearly electricity data",
            "publisher": "Ember",
            "year": 2026,
            "licence": "CC BY 4.0",
            "attribution": "Ember (2026), Yearly Electricity Data, ember-energy.org. CC BY 4.0.",
            "url": "https://ember-energy.org/data/yearly-electricity-data/",
            "notes": "Emissions intensity of each country's total electricity generation in its latest year with data, "
                     "from release_generation_yearly_global.csv. Life-cycle: each source's intensity includes its "
                     "upstream and infrastructure emissions (solar about 48, wind about 12, hydro about 24 gCO2e/kWh), "
                     "so the value covers what scopes 2 and 3 cover but is not split between them. Generation-based: "
                     "imports are not counted, and transmission and distribution losses are not included. "
                     "Rebuilt with python tools/energy_db.py ember <csv>.",
        },
        "factors": factors,
    }


# ---------- command line ----------

def _check_cmd():
    ok = True
    for path in source_files():
        try:
            errors = validate_doc(read_json(path))
        except json.JSONDecodeError as e:
            errors = [f"invalid JSON: {e}"]
        print(f"{'OK ' if not errors else 'ERR'} {path.name}" + "".join(f"\n    {e}" for e in errors))
        ok &= not errors
    if ok:
        db = load()
        for carrier in CARRIERS:
            n = sum(f["carrier"] == carrier for f in db.factors)
            print(f"{n:4} {carrier} factors" + ("" if n else " (the user enters one in the app)"))
        missing = [name for code, name in AU_REGIONS.items() if db.match("electricity", "AU", code)["id"] != f"electricity/AU-{code}"]
        if missing:
            print("ERR no electricity factor for " + ", ".join(missing))
            ok = False
    return 0 if ok else 1


def _list_cmd(text):
    words = text.lower().split()
    for f in load().factors:
        hay = f"{f['id']} {f['area']} {f['source']}".lower()
        if all(w in hay for w in words):
            split = f"{f['scope1_2']:.4f} + {f['scope3']:.4f}" if "scope3" in f else f"{f.get('scope1_2', f['total']):.4f}" + ("" if "scope1_2" in f else " combined")
            print(f"{f['id']:<28} {f['total']:.4f}  ({split}) {f['year']}  {f['source']}")
    return 0


def _ember_cmd(csv_path):
    doc = ember_doc(Path(csv_path))
    errors = validate_doc(doc)
    if errors:
        print("\n".join(errors))
        return 1
    out = DATA / "ember.json"
    out.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    years = sorted({f["year"] for f in doc["factors"]})
    print(f"wrote {out.relative_to(ROOT)}: {len(doc['factors']) - 1} countries and the world, years {years[0]}–{years[-1]}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    cmd, *rest = sys.argv[1:] or ["check"]
    if cmd == "check":
        sys.exit(_check_cmd())
    if cmd == "list":
        sys.exit(_list_cmd(" ".join(rest)))
    if cmd == "ember" and rest:
        sys.exit(_ember_cmd(rest[0]))
    sys.exit(__doc__)
