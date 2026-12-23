"""Load and validate the heating and cooling system database (data/hvac/).

Standard library only. As a module:

    from hvac_db import load
    db = load()                                   # merges every source in index.json
    s = db["heating/split-heat-pump"]
    s["efficiency"], s["carrier"]                 # 3.8, "electricity"

From the command line:

    python tools/hvac_db.py check                 # validate every data file against its schema
    python tools/hvac_db.py list [text]           # list systems, optionally filtered
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from carbon_db import _check, read_json  # noqa: E402  (the same JSON Schema subset)

DATA = Path(__file__).resolve().parent.parent / "data" / "hvac"

# The regulations' conversion coefficient: SCOP or SEER = ηs (in %) / 100 × CC.
CC = 2.5


def source_files(data_dir: Path = DATA) -> list[Path]:
    return [data_dir / name for name in read_json(data_dir / "index.json")["sources"]]


class SystemDb(dict):
    """Systems by id (later sources override earlier ones), plus the source records."""

    def __init__(self):
        super().__init__()
        self.sources: dict[str, dict] = {}
        self.overrides: list[tuple[str, str, str]] = []  # (id, old source, new source)

    def for_service(self, service: str):
        return [s for s in self.values() if s["service"] == service]


def load(data_dir: Path | str = DATA, validate: bool = True) -> SystemDb:
    data_dir = Path(data_dir)
    db = SystemDb()
    for path in source_files(data_dir):
        doc = read_json(path)
        if validate:
            errors = validate_doc(doc, data_dir / "schema.json")
            if errors:
                raise ValueError(f"{path.name}:\n  " + "\n  ".join(errors))
        sid = doc["source"]["id"]
        db.sources[sid] = doc["source"]
        for s in doc["systems"]:
            s = {**s, "source": sid}
            if s["id"] in db:
                db.overrides.append((s["id"], db[s["id"]]["source"], sid))
            db[s["id"]] = s
    return db


def validate_system(s: dict, where: str) -> list[str]:
    """Rules the schema can't express."""
    errors = []
    sid = s.get("id", "")
    if isinstance(sid, str) and "/" in sid and sid.split("/", 1)[0] != s.get("service"):
        errors.append(f"{where}: id {sid!r} does not start with its service {s.get('service')!r}")
    none = s.get("carrier") == "none"
    if none != (s.get("metric") == "None"):
        errors.append(f"{where}: carrier 'none' and metric 'None' go together")
    eff = s.get("efficiency")
    if not none and isinstance(eff, (int, float)) and eff <= 0:
        errors.append(f"{where}: efficiency must be greater than 0")
    if s.get("metric") in ("SCOP", "SEER") and s.get("carrier") != "electricity":
        errors.append(f"{where}: a {s['metric']} applies to electricity")
    if s.get("rating") == "Regulatory minimum" and "regulatory_value" not in s:
        errors.append(f"{where}: a regulatory minimum needs its regulatory_value")
    rv = s.get("regulatory_value")
    if isinstance(rv, dict) and isinstance(eff, (int, float)) and isinstance(rv.get("value"), (int, float)):
        if rv.get("unit") == "%":
            expected = rv["value"] / 100 * (CC if s.get("metric") in ("SCOP", "SEER") else 1)
        else:
            expected = rv["value"]
        if abs(eff - expected) > 0.006:
            errors.append(f"{where}: efficiency {eff:g} does not follow from {rv.get('quantity')} {rv['value']:g} "
                          f"{rv.get('unit')} (expected {expected:.3f})")
    return errors


def validate_doc(doc, schema_path: Path = DATA / "schema.json") -> list[str]:
    """Problems with a system source file."""
    schema = read_json(schema_path)
    errors: list[str] = []
    _check(doc, schema, schema, "$", errors, schema_path.parent)
    systems = [s for s in doc.get("systems", []) if isinstance(s, dict)] if isinstance(doc, dict) else []
    ids = [s.get("id") for s in systems]
    errors += [f"duplicate id {i!r}" for i in sorted({i for i in ids if ids.count(i) > 1})]
    for i, s in enumerate(systems):
        errors += validate_system(s, f"$.systems[{i}]")
    return errors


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
        for service in ("heating", "cooling"):
            print(f"{len(db.for_service(service))} {service} systems")
        for sid, old, new in db.overrides:
            print(f"  note: {new} overrides {sid} from {old}")
    return 0 if ok else 1


def _list_cmd(text):
    words = text.lower().split()
    for s in load().values():
        hay = f"{s['id']} {s['name']} {s['carrier']}".lower()
        if all(w in hay for w in words):
            print(f"{s['id']:<52} {s['metric']:<20} {s['efficiency']:>5g}  {s['carrier']}")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    cmd, *rest = sys.argv[1:] or ["check"]
    if cmd == "check":
        sys.exit(_check_cmd())
    if cmd == "list":
        sys.exit(_list_cmd(" ".join(rest)))
    sys.exit(__doc__)
