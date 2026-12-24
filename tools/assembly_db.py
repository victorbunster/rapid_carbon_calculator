"""Load, validate and calculate building assemblies (data/assemblies/).

Assemblies are walls, roofs, floors and windows made of layers whose materials link to
the carbon factor database (data/carbon/). Standard library only. As a module:

    from assembly_db import load, calc
    cdb, adb = load()                             # factor database + assemblies
    r = calc(adb["library/wall/brick-veneer-timber-frame-r2-5"], cdb)
    r["gwp"], r["U"]                              # kgCO2e/m² (A1-A3), W/m²K

From the command line:

    python tools/assembly_db.py check             # validate files, factor links and calculations
    python tools/assembly_db.py list [text]       # assemblies with thickness, U and kgCO2e/m²

src/assemblies.js does the same calculation in the browser; keep the two in step.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import carbon_db  # noqa: E402
from carbon_db import MASS_UNITS, CarbonDb, read_json, _check  # noqa: E402

DATA = Path(__file__).resolve().parent.parent / "data" / "assemblies"

TYPES = ("wall", "roof", "floor", "window", "partition")
HEAT_FLOW = {"wall": "horizontal", "window": "horizontal", "roof": "up", "floor": "down", "partition": "horizontal"}
# ISO 6946 surface resistances, m²K/W.
SURFACE_R = {"horizontal": (0.13, 0.04), "up": (0.10, 0.04), "down": (0.17, 0.04)}
# ISO 6946 Table 8: unventilated air layers, high-emissivity surfaces. mm, up, horizontal, down.
AIR_TABLE = [(0, 0, 0, 0), (5, .11, .11, .11), (7, .13, .13, .13), (10, .15, .15, .15), (15, .16, .17, .17),
             (25, .16, .18, .19), (50, .16, .18, .21), (100, .16, .18, .22), (300, .16, .18, .23)]
# EN 673: gas conductivity at 10 °C, W/m·K.
GAS_CONDUCTIVITY = {"air": 0.02496, "argon": 0.01684, "krypton": 0.009}
GLASS_EMISSIVITY = 0.837
SIGMA = 5.67e-8
T_MEAN = 283.0


def air_space_r(thickness: float, flow: str = "horizontal") -> float:
    """Unventilated air space, ISO 6946 Table 8, interpolated; constant above 300 mm."""
    col = {"up": 1, "horizontal": 2, "down": 3}[flow]
    for prev, row in zip(AIR_TABLE, AIR_TABLE[1:]):
        if thickness <= row[0]:
            return prev[col] + (row[col] - prev[col]) * (thickness - prev[0]) / (row[0] - prev[0])
    return AIR_TABLE[-1][col]


def gas_gap_r(thickness: float, gas: str = "air", emissivity=(GLASS_EMISSIVITY, GLASS_EMISSIVITY)) -> float:
    """Gap between panes, EN 673 conduction and radiation (Nusselt number 1)."""
    if not thickness > 0:
        return 0.0
    e1, e2 = emissivity
    hr = 4 * SIGMA * T_MEAN ** 3 / (1 / e1 + 1 / e2 - 1)
    hg = GAS_CONDUCTIVITY[gas] / (thickness / 1000)
    return 1 / (hr + hg)


def to_declared(f: dict, quantity: float, unit: str | None):
    d = f["declared_unit"]
    if not unit or unit == d:
        return quantity
    if unit in MASS_UNITS:
        kg = quantity * MASS_UNITS[unit]
        if d in MASS_UNITS:
            return kg / MASS_UNITS[d]
        if f.get("mass_per_unit"):
            return kg / f["mass_per_unit"]
    return None


def material_amount(cdb: CarbonDb, fid: str, stat: str, thickness=0.0, share=1.0, quantity=None, unit=None, depth=None):
    """Carbon, stored carbon and mass of one material per m² of assembly, or {'problem': ...}."""
    f = cdb.get(fid)
    if f is None:
        return {"problem": f"no carbon factor with id {fid}"}
    if quantity is not None:
        q = to_declared(f, quantity, unit)
        if q is None:
            return {"problem": f"{f['name']}: can't convert {unit} to its declared unit ({f['declared_unit']})"}
    else:
        t = (depth if depth is not None else thickness) / 1000
        d = f["declared_unit"]
        if d == "m3":
            q = t * share
        elif d == "m2":
            q = share
        elif d in MASS_UNITS:
            density = f["physical"].get("density", {}).get("value")
            if density is None:
                return {"problem": f"{f['name']}: no density, so enter a quantity"}
            q = t * share * density / MASS_UNITS[d]
        else:
            return {"problem": f"{f['name']} is declared per {d}: enter a quantity per m²"}
    per = f["gwp"]["per_unit"].get(stat, f["gwp"]["per_unit"]["default"])
    return {"gwp": q * per, "storage": q * f.get("carbon_storage", {}).get("per_unit", 0),
            "mass": q * f["mass_per_unit"] if f.get("mass_per_unit") else None,
            "quantity": q, "unit": f["declared_unit"], "factor": f}


def calc(a: dict, cdb: CarbonDb, stat: str = "default") -> dict:
    """Embodied carbon (kgCO2e/m²) and U-value (W/m²K) of an assembly. Mirrors calcAssembly in src/assemblies.js."""
    issues, warnings = [], []
    is_window = a["type"] == "window"
    flow = HEAT_FLOW[a["type"]]
    frame = a.get("frame") if is_window else None
    glass_share = 1 - (frame or {}).get("fraction", 0) if is_window else 1
    rsi, rse = SURFACE_R[flow]
    if a["type"] == "floor" and a.get("on_ground"):
        rse = 0.0
        warnings.append("Slab on ground: the U-value covers the construction only. "
                        "Heat loss through the ground (ISO 13370) is not included.")
    if a["type"] == "partition":  # inside on both faces (ISO 6946)
        rse = rsi
    surfaces = a.get("surfaces", {})
    rsi = surfaces.get("rsi", rsi)
    rse = surfaces.get("rse", rse)
    vents = [i for i, l in enumerate(a["layers"]) if l.get("kind") == "air" and l.get("ventilated")]
    last_vent = -1 if is_window or not vents else vents[-1]
    if last_vent >= 0:
        rse = surfaces.get("rse", rsi)

    layers = []
    for i, l in enumerate(a["layers"]):
        kind = l.get("kind", "material")
        t = l.get("thickness", 0)
        f = cdb.get(l["material"]) if l.get("material") else None
        out = {"index": i, "kind": kind, "thickness": t, "problems": [], "excluded": i <= last_vent, "items": [],
               "name": l.get("name") or (f and f["name"]) or {"air": "Air space", "gas": "Gas gap"}.get(kind, "Layer"),
               "carbon_complete": True, "mass_complete": True}
        bf = l.get("bridge", {}).get("fraction", 0)
        # heat flow
        if l.get("r_value") is not None:
            out["R"] = l["r_value"]
        elif kind == "air":
            out["R"] = air_space_r(t, flow)
        elif kind == "gas":
            out["R"] = gas_gap_r(t, l.get("gas", "air"), l.get("emissivity", (GLASS_EMISSIVITY, GLASS_EMISSIVITY)))
            if t > 16:
                warnings.append(f"{out['name']}: gaps wider than about 15 mm also lose heat by convection, "
                                "which this calculation leaves out.")
        else:
            lam = l.get("conductivity") or (f and f["physical"].get("conductivity", {}).get("value"))
            out["lambda"] = lam
            if lam:
                out["R"] = t / 1000 / lam
            elif not out["excluded"]:
                out["problems"].append("no thermal conductivity λ or R-value")
        if "bridge" in l:
            b = l["bridge"]
            bfac = cdb.get(b["material"]) if b.get("material") else None
            lam = b.get("conductivity") or (bfac and bfac["physical"].get("conductivity", {}).get("value"))
            out["bridge"] = {"name": b.get("name") or (bfac and bfac["name"]) or "Framing", "fraction": bf, "lambda": lam}
            if lam:
                out["bridge"]["R"] = t / 1000 / lam
            elif not out["excluded"]:
                out["problems"].append("framing has no thermal conductivity λ")
            if lam and lam > 10 and not out["excluded"]:
                warnings.append(f"{out['bridge']['name']}: ISO 6946 does not cover metal framing that bridges "
                                "insulation; the U-value is optimistic.")

        # carbon
        def count(target, m):
            if "problem" in m:
                out["problems"].append(m["problem"])
                out["carbon_complete"] = out["mass_complete"] = False
                return
            target.update({k: m[k] for k in ("gwp", "storage", "mass", "quantity", "unit")})
            if m["mass"] is None:
                out["mass_complete"] = False

        if kind != "material":
            out.update(gwp=0, storage=0, mass=0)
        elif l.get("material"):
            count(out, material_amount(cdb, l["material"], stat, t, (1 - bf) * glass_share, l.get("quantity"), l.get("unit")))
        else:
            count(out, {"problem": "no carbon factor linked"})
        if "bridge" in l:
            b = l["bridge"]
            if b.get("material"):
                count(out["bridge"], material_amount(cdb, b["material"], stat, t, bf * glass_share, b.get("quantity"), b.get("unit")))
            else:
                count(out["bridge"], {"problem": "framing has no carbon factor"})
        for it in l.get("items", []):
            m = material_amount(cdb, it["material"], stat, quantity=it["quantity"], unit=it.get("unit"))
            item = {"name": it.get("name") or (m.get("factor") or {}).get("name") or it["material"]}
            count(item, m)
            if "problem" not in m:
                out["items"].append(item)
        parts = [out] + ([out["bridge"]] if "bridge" in out else []) + out["items"]
        out["gwp_total"] = sum(p.get("gwp") or 0 for p in parts)
        out["storage_total"] = sum(p.get("storage") or 0 for p in parts)
        out["mass_total"] = sum(p.get("mass") or 0 for p in parts)
        layers.append(out)

    frame_out = None
    if is_window:
        if not frame:
            issues.append("Window has no frame.")
        else:
            frame_out = {"name": frame.get("name", "Frame"), "fraction": frame["fraction"], "problems": [],
                         "carbon_complete": False, "mass_complete": False}
            if not frame.get("material"):
                frame_out["problems"].append("no carbon factor linked")
            elif frame.get("quantity") is None and frame.get("depth") is None:
                frame_out["problems"].append("needs a depth or a quantity per m²")
            else:
                m = material_amount(cdb, frame["material"], stat, share=frame["fraction"], depth=frame.get("depth"),
                                    quantity=frame.get("quantity"), unit=frame.get("unit"))
                if "problem" in m:
                    frame_out["problems"].append(m["problem"])
                else:
                    frame_out.update({k: m[k] for k in ("gwp", "storage", "mass", "quantity", "unit")},
                                     carbon_complete=True, mass_complete=m["mass"] is not None)

    for l in layers:
        issues += [f"{l['name']}: {p}" for p in l["problems"]]
    if frame_out:
        issues += [f"{frame_out['name']}: {p}" for p in frame_out["problems"]]

    parts = layers + ([frame_out] if frame_out else [])
    gwp = sum(l["gwp_total"] for l in layers) + ((frame_out or {}).get("gwp") or 0)
    storage = sum(l["storage_total"] for l in layers) + ((frame_out or {}).get("storage") or 0)
    mass = sum(l["mass_total"] for l in layers) + ((frame_out or {}).get("mass") or 0)
    carbon_complete = all(p["carbon_complete"] for p in parts) and not (is_window and not frame)
    mass_complete = all(p["mass_complete"] for p in parts) and not (is_window and not frame)

    thermal = [l for l in layers if not l["excluded"]]
    thermal_ok = all(l.get("R") is not None and ("bridge" not in l or l["bridge"].get("R") is not None) for l in thermal)
    R = u_calc = ug = None
    bounds = None
    method = None
    if is_window:
        method = "ISO 10077-1: Uw = (1 − ff)·Ug + ff·Uf + ψ·lg; Ug from EN 673"
        if a.get("glazing_u") is not None:
            ug = a["glazing_u"]
        elif thermal_ok:
            ug = 1 / (sum(SURFACE_R["horizontal"]) + sum(l["R"] for l in thermal))
        ff = (frame or {}).get("fraction", 0)
        if ug is not None and frame and (frame.get("u_value") is not None or ff == 0):
            u_calc = (1 - ff) * ug + ff * frame.get("u_value", 0) + frame.get("psi", 0) * frame.get("edge_length", 3)
            R = 1 / u_calc
        elif frame and frame.get("u_value") is None and ff > 0:
            issues.append(f"{frame.get('name', 'Frame')}: no frame U-value (Uf)")
    elif thermal_ok:
        bridged = [l for l in thermal if "bridge" in l]
        plain = rsi + rse + sum(l["R"] for l in thermal if "bridge" not in l)
        if not bridged:
            method = "ISO 6946, layers in series"
            R = plain
        else:
            method = "ISO 6946 combined method (average of upper and lower limits)"
            conductance = 0.0
            for mask in range(1 << len(bridged)):
                share, r = 1.0, plain
                for j, l in enumerate(bridged):
                    on = mask >> j & 1
                    share *= l["bridge"]["fraction"] if on else 1 - l["bridge"]["fraction"]
                    r += l["bridge"]["R"] if on else l["R"]
                if share > 0:
                    conductance += share / r
            upper = 1 / conductance
            lower = plain + sum(1 / ((1 - l["bridge"]["fraction"]) / l["R"] + l["bridge"]["fraction"] / l["bridge"]["R"])
                                for l in bridged)
            R = (upper + lower) / 2
            bounds = {"upper": upper, "lower": lower}
            if upper / lower > 1.5:
                warnings.append("The upper and lower limits differ by more than 50 %: "
                                "ISO 6946's combined method is not reliable here.")
        u_calc = 1 / R
    U = a.get("u_value", u_calc)
    if U is None and not any(k in s for s in issues for k in ("λ", "R-value", "Uf")):
        issues.append("U-value can't be calculated.")
    if is_window:
        rsi, rse = SURFACE_R["horizontal"]
    return {"type": a["type"], "layers": layers, "frame": frame_out, "thickness": sum(l["thickness"] for l in layers),
            "gwp": gwp, "carbon_complete": carbon_complete, "storage": storage, "mass": mass,
            "mass_complete": mass_complete, "R": R, "U": U, "U_calc": u_calc, "U_declared": a.get("u_value"),
            "Ug": ug, "rsi": rsi, "rse": rse, "bounds": bounds, "method": method, "flow": flow, "stat": stat,
            "issues": issues, "warnings": warnings}


# ---------- loading and validation ----------

class AssemblyDb(dict):
    def __init__(self):
        super().__init__()
        self.sources: dict[str, dict] = {}
        self.overrides: list[tuple[str, str, str]] = []

    def search(self, text: str = ""):
        words = text.lower().split()
        for a in self.values():
            hay = " ".join([a["id"], a["name"], a["type"], a.get("description", "")]
                           + [f"{l.get('name', '')} {l.get('material', '')}" for l in a["layers"]]).lower()
            if all(w in hay for w in words):
                yield a


def source_files(data_dir: Path = DATA) -> list[Path]:
    return [data_dir / name for name in read_json(data_dir / "index.json")["sources"]]


def factor_dir(data_dir: Path = DATA) -> Path:
    return (data_dir / read_json(data_dir / "index.json").get("factors", "../carbon/")).resolve()


def validate_doc(doc, cdb: CarbonDb | None = None, schema_path: Path = DATA / "schema.json") -> list[str]:
    """Problems with an assembly file; with `cdb`, also material ids that match no factor."""
    schema = read_json(schema_path)
    errors: list[str] = []
    _check(doc, schema, schema, "$", errors, schema_path.parent)
    items = [a for a in doc.get("assemblies", []) if isinstance(a, dict)]
    ids = [a.get("id") for a in items]
    errors += [f"duplicate id {i!r}" for i in sorted({i for i in ids if ids.count(i) > 1})]
    for a in items:
        where = a.get("id", "?")
        for j, l in enumerate(a.get("layers", [])):
            e = l.get("emissivity")
            if e is not None and len(e) != 2:
                errors.append(f"{where} layer {j + 1}: emissivity needs two values (outer, inner)")
            if l.get("kind", "material") != "material" and (l.get("material") or l.get("bridge", {}).get("material") and l.get("kind") == "gas"):
                errors.append(f"{where} layer {j + 1}: {l['kind']} layers don't take a material")
        if a.get("type") == "window" and "frame" not in a:
            errors.append(f"{where}: windows need a frame")
        if a.get("type") != "window" and ("frame" in a or "glazing_u" in a or "glazing_g" in a):
            errors.append(f"{where}: frame, glazing_u and glazing_g are for windows only")
        g = a.get("glazing_g")
        if g is not None and not (isinstance(g, (int, float)) and 0 < g <= 1):
            errors.append(f"{where}: glazing_g must be a number above 0 and at most 1")
        if cdb is not None:
            refs = [l.get("material") for l in a.get("layers", [])]
            refs += [l.get("bridge", {}).get("material") for l in a.get("layers", [])]
            refs += [it.get("material") for l in a.get("layers", []) for it in l.get("items", [])]
            refs.append(a.get("frame", {}).get("material"))
            errors += [f"{where}: no carbon factor with id {r!r}" for r in refs if r and r not in cdb]
    return errors


def load(data_dir: Path | str = DATA, validate: bool = True, cdb: CarbonDb | None = None):
    """(factor database, assembly database). Later sources override earlier ones by id."""
    data_dir = Path(data_dir)
    cdb = cdb or carbon_db.load(factor_dir(data_dir), validate=validate)
    adb = AssemblyDb()
    for path in source_files(data_dir):
        doc = read_json(path)
        if validate:
            carbon_db._raise(path, validate_doc(doc, cdb, data_dir / "schema.json"))
        sid = doc["source"]["id"]
        adb.sources[sid] = doc["source"]
        for a in doc["assemblies"]:
            a = {**a, "source": sid}
            if a["id"] in adb:
                adb.overrides.append((a["id"], adb[a["id"]]["source"], sid))
            adb[a["id"]] = a
    return cdb, adb


# ---------- command line ----------

def _fmt(x, digits=3):
    return "–" if x is None else f"{x:.{digits}g}"


def _check_cmd():
    cdb = carbon_db.load(factor_dir())
    ok = True
    for path in source_files():
        try:
            errors = validate_doc(read_json(path), cdb)
        except ValueError as e:
            errors = [f"invalid JSON: {e}"]
        print(f"{'OK ' if not errors else 'ERR'} {path.name}" + "".join(f"\n    {e}" for e in errors))
        ok &= not errors
    if not ok:
        return 1
    _, adb = load(cdb=cdb)
    incomplete = 0
    for a in adb.values():
        r = calc(a, cdb)
        if r["issues"]:
            incomplete += 1
            print(f"  note: {a['id']}: " + "; ".join(r["issues"]))
    print(f"{len(adb)} assemblies; {len(adb) - incomplete} complete, {incomplete} with gaps (see notes)")
    for aid, old, new in adb.overrides:
        print(f"  note: {new} overrides {aid} from {old}")
    return 0


def _list_cmd(text):
    cdb, adb = load()
    print(f"{'id':<58} {'mm':>6} {'U W/m²K':>8} {'kgCO2e/m²':>10}")
    for a in adb.search(text):
        r = calc(a, cdb)
        g = f"{r['gwp']:.1f}{'' if r['carbon_complete'] else '+'}"
        print(f"{a['id']:<58} {r['thickness']:>6g} {_fmt(r['U']):>8} {g:>10}")
    print("+ = some layers have no carbon factor yet")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    cmd, *rest = sys.argv[1:] or ["check"]
    if cmd == "check":
        sys.exit(_check_cmd())
    if cmd == "list":
        sys.exit(_list_cmd(" ".join(rest)))
    sys.exit(__doc__)
