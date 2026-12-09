"""Load, validate and query the embodied carbon factor database (data/carbon/).

Standard library only. As a module:

    from carbon_db import load
    db = load()                                   # merges every source in index.json
    f = db["nabers/concrete-in-situ/over-25-mpa-to-max-32-mpa"]
    db.carbon(f, 120, "m3")                       # kgCO2e for 120 m³, using the default factor
    db.search("plasterboard")

From the command line:

    python tools/carbon_db.py check               # validate every source file against schema.json
    python tools/carbon_db.py list [text]         # list factors, optionally filtered
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "data" / "carbon"

# kg in one of each mass unit; quantities in these units can use gwp.per_kg.
MASS_UNITS = {"kg": 1.0, "t": 1000.0}


class CarbonDb(dict):
    """Factors by id (later sources override earlier ones), plus the source records."""

    def __init__(self):
        super().__init__()
        self.sources: dict[str, dict] = {}
        self.overrides: list[tuple[str, str, str]] = []  # (id, old source, new source)

    def search(self, text: str = "", unit: str | None = None):
        words = text.lower().split()
        for f in self.values():
            hay = " ".join(str(f.get(k, "")) for k in ("id", "name", "type", "category", "description")).lower()
            if all(w in hay for w in words) and (unit is None or f["declared_unit"] == unit):
                yield f

    def types(self):
        return sorted({f.get("type", "") for f in self.values()})

    @staticmethod
    def carbon(factor: dict, quantity: float, unit: str | None = None, stat: str = "default") -> float:
        """kgCO2e for `quantity` of `factor`, given in its declared unit or in kg / t."""
        unit = unit or factor["declared_unit"]
        if unit == factor["declared_unit"]:
            return quantity * factor["gwp"]["per_unit"][stat]
        if unit in MASS_UNITS:
            kg = quantity * MASS_UNITS[unit]
            per_kg = factor["gwp"].get("per_kg", {}).get(stat)
            if per_kg is not None:
                return kg * per_kg
            if factor.get("mass_per_unit"):
                return kg / factor["mass_per_unit"] * factor["gwp"]["per_unit"][stat]
        raise ValueError(f"{factor['id']}: cannot use {unit!r}; declared unit is {factor['declared_unit']!r}")


def read_json(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def source_files(data_dir: Path = DATA) -> list[Path]:
    return [data_dir / name for name in read_json(data_dir / "index.json")["sources"]]


def load(data_dir: Path | str = DATA, validate: bool = True) -> CarbonDb:
    data_dir = Path(data_dir)
    schema = read_json(data_dir / "schema.json") if validate else None
    db = CarbonDb()
    for path in source_files(data_dir):
        doc = read_json(path)
        if schema:
            errors = validate_doc(doc, schema)
            if errors:
                raise ValueError(f"{path.name}:\n  " + "\n  ".join(errors))
        sid = doc["source"]["id"]
        db.sources[sid] = doc["source"]
        for f in doc["factors"]:
            f = {**f, "source": sid}
            if f["id"] in db:
                db.overrides.append((f["id"], db[f["id"]]["source"], sid))
            db[f["id"]] = f
    return db


# ---------- validation: the subset of JSON Schema that schema.json uses ----------

_TYPES = {"object": dict, "array": list, "string": str, "boolean": bool}


def _check(value, schema, root, path, errors):
    if "$ref" in schema:
        node = root
        for part in schema["$ref"].lstrip("#/").split("/"):
            node = node[part]
        schema = {**node, **{k: v for k, v in schema.items() if k != "$ref"}}
    t = schema.get("type")
    if t == "number":
        if not isinstance(value, (int, float)) or isinstance(value, bool):
            errors.append(f"{path}: expected a number, got {value!r}")
            return
    elif t and not isinstance(value, _TYPES[t]):
        errors.append(f"{path}: expected {t}, got {type(value).__name__}")
        return
    if "enum" in schema and value not in schema["enum"]:
        errors.append(f"{path}: {value!r} is not one of {schema['enum']}")
    if "pattern" in schema and isinstance(value, str) and not re.search(schema["pattern"], value):
        errors.append(f"{path}: {value!r} does not match {schema['pattern']}")
    if "minimum" in schema and isinstance(value, (int, float)) and value < schema["minimum"]:
        errors.append(f"{path}: {value} is below {schema['minimum']}")
    if "exclusiveMinimum" in schema and isinstance(value, (int, float)) and value <= schema["exclusiveMinimum"]:
        errors.append(f"{path}: {value} must be greater than {schema['exclusiveMinimum']}")
    if isinstance(value, dict):
        props = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}: missing '{key}'")
        for key, v in value.items():
            if key in props:
                _check(v, props[key], root, f"{path}.{key}", errors)
            elif schema.get("additionalProperties") is False:
                errors.append(f"{path}: unknown field '{key}'")
    if isinstance(value, list) and "items" in schema:
        for i, v in enumerate(value):
            _check(v, schema["items"], root, f"{path}[{i}]", errors)


def validate_doc(doc, schema) -> list[str]:
    errors: list[str] = []
    _check(doc, schema, schema, "$", errors)
    ids = [f.get("id") for f in doc.get("factors", []) if isinstance(f, dict)]
    errors += [f"duplicate id {i!r}" for i in sorted({i for i in ids if ids.count(i) > 1})]
    for i, f in enumerate(doc.get("factors", [])):
        for basis, s in (f.get("gwp", {}) if isinstance(f, dict) else {}).items():
            if isinstance(s, dict) and isinstance(s.get("min"), (int, float)) and isinstance(s.get("max"), (int, float)) \
                    and s["min"] > s["max"]:
                errors.append(f"$.factors[{i}].gwp.{basis}: min is greater than max")
        if isinstance(f, dict) and f.get("declared_unit") in MASS_UNITS and f.get("mass_per_unit") not in (
                None, MASS_UNITS[f["declared_unit"]]):
            errors.append(f"$.factors[{i}]: mass_per_unit must be {MASS_UNITS[f['declared_unit']]:g} "
                          f"for declared unit {f['declared_unit']!r}")
    return errors


# ---------- command line ----------

def _check_cmd():
    schema = read_json(DATA / "schema.json")
    ok = True
    for path in source_files():
        try:
            errors = validate_doc(read_json(path), schema)
        except json.JSONDecodeError as e:
            errors = [f"invalid JSON: {e}"]
        print(f"{'OK ' if not errors else 'ERR'} {path.name}" + "".join(f"\n    {e}" for e in errors))
        ok &= not errors
    if ok:
        db = load()
        print(f"{len(db)} factors from {len(db.sources)} sources")
        for fid, old, new in db.overrides:
            print(f"  note: {new} overrides {fid} from {old}")
    return 0 if ok else 1


def _list_cmd(text):
    for f in load().search(text):
        g = f["gwp"]["per_unit"]["default"]
        print(f"{f['id']:<70} {g:>10g} kgCO2e/{f['declared_unit']}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    cmd, *rest = sys.argv[1:] or ["check"]
    if cmd == "check":
        sys.exit(_check_cmd())
    if cmd == "list":
        sys.exit(_list_cmd(" ".join(rest)))
    sys.exit(__doc__)
