"""Load and validate the whole-life carbon defaults (data/lifecycle/).

Standard library only. As a module:

    from lifecycle_db import load, transport_per_kg
    db = load()                                   # validated defaults.json
    transport_per_kg(db, "global")                # 0.183 kgCO2e per kg (IStructE Table 2.5)

From the command line:

    python tools/lifecycle_db.py check            # validate the data against its schema and rules
"""

from __future__ import annotations

import math
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from carbon_db import _check, read_json  # noqa: E402  (the same JSON Schema subset)

DATA = Path(__file__).resolve().parent.parent / "data" / "lifecycle"
FAMILIES = {"insulation", "glass", "metal", "aac", "block", "masonry", "concrete", "timber", "board", "finish", "membrane", "other"}


def per_kg(modes: dict, km: dict) -> float:
    """kgCO2e per kg over the given km per mode."""
    return sum(modes[m]["kgco2e_per_kg_km"] * d for m, d in km.items())


def transport_per_kg(db: dict, scenario: str) -> float:
    t = db["transport"]
    return per_kg(t["modes"], t["scenarios"][scenario]["km"])


def waste_factor(rate: float) -> float:
    """WF = 1 / (1 - WR) - 1 (IStructE 2022, Eq. 2.4)."""
    return 1 / (1 - rate) - 1


def replacements(period: int, life: float | None) -> int:
    """ceil(period / life) - 1 (IStructE 2022, Eq. 2.6); none if the part lasts the period."""
    if not life or life >= period:
        return 0
    return math.ceil(period / life - 1e-9) - 1


def validate(doc: dict, schema_path: Path = DATA / "schema.json") -> list[str]:
    errors: list[str] = []
    schema = read_json(schema_path)
    _check(doc, schema, schema, "$", errors, schema_path.parent)
    if errors:
        return errors
    refs = doc["references"]

    def ref(path, key):
        if key not in refs:
            errors.append(f"{path}: reference {key!r} is not in 'references'")

    def regex(path, pattern):
        try:
            re.compile(pattern)
        except re.error as e:
            errors.append(f"{path}: bad regular expression {pattern!r}: {e}")

    for name in ("study_period", "transport", "waste", "site_activities", "end_of_life", "service_lives"):
        ref(f"$.{name}.reference", doc[name]["reference"])
    t = doc["transport"]
    for name, s in t["scenarios"].items():
        for mode in s["km"]:
            if mode not in t["modes"]:
                errors.append(f"$.transport.scenarios.{name}: unknown mode {mode!r}")
    if t["default_scenario"] not in t["scenarios"]:
        errors.append(f"$.transport.default_scenario: {t['default_scenario']!r} is not a scenario")
    for typ, s in t.get("by_type", {}).items():
        if s not in t["scenarios"]:
            errors.append(f"$.transport.by_type.{typ}: {s!r} is not a scenario")
    for mode in doc["end_of_life"]["c2_km"]:
        if mode not in t["modes"]:
            errors.append(f"$.end_of_life.c2_km: unknown mode {mode!r}")
    for i, r in enumerate(doc["waste"]["rules"]):
        p = f"$.waste.rules[{i}]"
        if sum(k in r for k in ("match", "family", "type")) != 1:
            errors.append(f"{p}: needs exactly one of match, family or type")
        if "match" in r:
            regex(p, r["match"])
        if r.get("family") and r["family"] not in FAMILIES:
            errors.append(f"{p}: unknown family {r['family']!r}")
        if "reference" in r:
            ref(p, r["reference"])
    if "reference" in doc["waste"]["default"]:
        ref("$.waste.default", doc["waste"]["default"]["reference"])
    for i, r in enumerate(doc["service_lives"]["rules"]):
        p = f"$.service_lives.rules[{i}]"
        for fam in r.get("family", []):
            if fam not in FAMILIES:
                errors.append(f"{p}: unknown family {fam!r}")
        if "exclude" in r:
            regex(p, r["exclude"])
        if r["life"] >= doc["study_period"]["default"]:
            errors.append(f"{p}: a life of {r['life']} years doesn't shorten the default study period; leave the rule out")
    return errors


def load(data_dir: Path | str = DATA) -> dict:
    data_dir = Path(data_dir)
    doc = read_json(data_dir / "defaults.json")
    errors = validate(doc, data_dir / "schema.json")
    if errors:
        raise ValueError("defaults.json:\n  " + "\n  ".join(errors))
    return doc


def _check_cmd() -> int:
    doc = read_json(DATA / "defaults.json")
    errors = validate(doc)
    if errors:
        print("FAIL defaults.json")
        for e in errors:
            print("  " + e)
        return 1
    print("OK  defaults.json")
    scen = ", ".join(f"{k} {transport_per_kg(doc, k):.3f}" for k in doc["transport"]["scenarios"])
    print(f"A4 kgCO2e/kg: {scen}; {len(doc['waste']['rules'])} waste rules; {len(doc['service_lives']['rules'])} service life rules")
    return 0


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "check"
    if cmd != "check":
        print(__doc__)
        sys.exit(2)
    sys.exit(_check_cmd())
