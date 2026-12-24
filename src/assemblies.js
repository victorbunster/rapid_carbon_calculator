// Building assemblies (data/assemblies/): walls, roofs, floors and windows made of
// layers whose materials link to the carbon factor database. No dependencies.
//
//   import { loadAssemblyDb, calcAssembly } from "./assemblies.js";
//   const adb = await loadAssemblyDb();
//   const r = calcAssembly(adb.get("library/wall/brick-veneer-timber-frame-r2-5"), factorDb);
//   r.gwp;   // kgCO2e per m² of assembly (A1–A3)
//   r.U;     // W/m²K
//
// Layers are listed from outside to inside. tools/assembly_db.py does the same
// calculation in Python; keep the two in step.

import { ID_PATTERN, MASS_UNITS, UNITS } from "./factors.js";

const DATA_URL = new URL("../data/assemblies/", import.meta.url);

export const TYPES = ["wall", "roof", "floor", "window", "partition"];
export const TYPE_LABELS = { wall: "Wall", roof: "Roof", floor: "Floor", window: "Window", partition: "Partition" };
export const KINDS = ["material", "air", "gas"];
export const GASES = ["air", "argon", "krypton"];

/** Heat flow direction of each type: walls, windows and partitions horizontal, roofs up, floors down. */
export const HEAT_FLOW = { wall: "horizontal", window: "horizontal", roof: "up", floor: "down", partition: "horizontal" };

/** ISO 6946 surface resistances, m²K/W, by heat flow direction. */
export const SURFACE_R = {
    horizontal: { rsi: 0.13, rse: 0.04 },
    up: { rsi: 0.1, rse: 0.04 },
    down: { rsi: 0.17, rse: 0.04 },
};

// ISO 6946 Table 8: unventilated air layers with high-emissivity surfaces, m²K/W.
const AIR_TABLE = [
    // mm, up, horizontal, down
    [0, 0, 0, 0],
    [5, 0.11, 0.11, 0.11],
    [7, 0.13, 0.13, 0.13],
    [10, 0.15, 0.15, 0.15],
    [15, 0.16, 0.17, 0.17],
    [25, 0.16, 0.18, 0.19],
    [50, 0.16, 0.18, 0.21],
    [100, 0.16, 0.18, 0.22],
    [300, 0.16, 0.18, 0.23],
];

/** Thermal resistance of an unventilated air space (ISO 6946 Table 8, interpolated; constant above 300 mm). */
export function airSpaceR(thickness, flow = "horizontal") {
    const col = { up: 1, horizontal: 2, down: 3 }[flow];
    for (let i = 1; i < AIR_TABLE.length; i++) {
        const [t0, ...r0] = AIR_TABLE[i - 1];
        const [t1, ...r1] = AIR_TABLE[i];
        if (thickness <= t1) return r0[col - 1] + ((r1[col - 1] - r0[col - 1]) * (thickness - t0)) / (t1 - t0);
    }
    return AIR_TABLE.at(-1)[col];
}

// EN 673: gas conductivity at 10 °C (W/m·K) and the uncoated glass emissivity.
export const GAS_CONDUCTIVITY = { air: 0.02496, argon: 0.01684, krypton: 0.009 };
export const GLASS_EMISSIVITY = 0.837;
const SIGMA = 5.67e-8;
const T_MEAN = 283; // K

/**
 * Thermal resistance of the gap between two panes (EN 673, conduction and radiation;
 * convection is ignored, i.e. Nusselt number 1, which holds for gaps up to about 15 mm).
 */
export function gasGapR(thickness, gas = "air", emissivity = [GLASS_EMISSIVITY, GLASS_EMISSIVITY]) {
    if (!(thickness > 0)) return 0;
    const [e1, e2] = emissivity;
    const hr = (4 * SIGMA * T_MEAN ** 3) / (1 / e1 + 1 / e2 - 1);
    const hg = GAS_CONDUCTIVITY[gas] / (thickness / 1000);
    return 1 / (hr + hg);
}

// ---------- quantities ----------

/** `quantity` in `unit` expressed in the factor's declared unit, or null if they don't convert. */
export function toDeclared(f, quantity, unit) {
    const d = f.declared_unit;
    if (!unit || unit === d) return quantity;
    if (unit in MASS_UNITS) {
        const kg = quantity * MASS_UNITS[unit];
        if (d in MASS_UNITS) return kg / MASS_UNITS[d];
        if (f.mass_per_unit) return kg / f.mass_per_unit;
    }
    return null;
}

/**
 * Carbon, stored carbon and mass of one material per m² of assembly.
 * `share` is the part of the m² the material covers; `thickness` in mm.
 * Returns { gwp, storage, mass, quantity, unit } or { problem }.
 */
function materialAmount(fdb, id, { thickness, share = 1, quantity, unit, depth }, stat) {
    const f = fdb.get(id);
    if (!f) return { problem: `no carbon factor with id ${id}` };
    let q; // in the declared unit
    if (quantity != null) {
        q = toDeclared(f, quantity, unit);
        if (q == null) return { problem: `${f.name}: can't convert ${unit} to its declared unit (${f.declared_unit})` };
    } else {
        const t = (depth ?? thickness) / 1000; // m
        const d = f.declared_unit;
        if (d === "m3") q = t * share;
        else if (d === "m2") q = share;
        else if (d in MASS_UNITS) {
            const density = fdb.physical(f).density?.value;
            if (density == null) return { problem: `${f.name}: no density, so enter a quantity` };
            q = (t * share * density) / MASS_UNITS[d];
        } else return { problem: `${f.name} is declared per ${d}: enter a quantity per m²` };
    }
    const per = f.gwp.per_unit[stat] ?? f.gwp.per_unit.default;
    return {
        gwp: q * per,
        storage: q * (f.carbon_storage?.per_unit ?? 0),
        mass: f.mass_per_unit ? q * f.mass_per_unit : null,
        quantity: q,
        unit: f.declared_unit,
        factor: f,
    };
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

/**
 * Embodied carbon (kgCO2e/m²) and U-value (W/m²K) of an assembly.
 * @param {object} a assembly
 * @param {import("./factors.js").FactorDb} fdb carbon factor database
 * @param {{ stat?: "default" | "average" | "min" | "max" }} [opts]
 */
export function calcAssembly(a, fdb, { stat = "default" } = {}) {
    const issues = []; // something is missing: a total is incomplete
    const warnings = []; // the result is there but has a caveat
    const isWindow = a.type === "window";
    const flow = HEAT_FLOW[a.type] ?? "horizontal";
    const frame = isWindow ? a.frame : null;
    const glassShare = isWindow ? 1 - (frame?.fraction ?? 0) : 1;
    let { rsi, rse } = SURFACE_R[flow];
    if (a.type === "floor" && a.on_ground) {
        rse = 0;
        warnings.push("Slab on ground: the U-value covers the construction only. Heat loss through the ground (ISO 13370) is not included.");
    }
    // A partition is inside on both faces: the internal surface resistance on each side (ISO 6946).
    if (a.type === "partition") rse = rsi;
    if (a.surfaces?.rsi != null) rsi = a.surfaces.rsi;
    if (a.surfaces?.rse != null) rse = a.surfaces.rse;

    // Everything outside the innermost ventilated air space is left out of the U-value.
    const lastVent = isWindow ? -1 : a.layers.findLastIndex((l) => l.kind === "air" && l.ventilated);
    if (lastVent >= 0) rse = a.surfaces?.rse ?? rsi;

    const layers = a.layers.map((l, i) => {
        const kind = l.kind ?? "material";
        const t = l.thickness ?? 0;
        const out = { index: i, kind, name: l.name, thickness: t, problems: [], excluded: i <= lastVent, items: [] };
        const f = l.material ? fdb.get(l.material) : null;
        out.name ??= f?.name ?? (kind === "air" ? "Air space" : kind === "gas" ? "Gas gap" : "Layer");
        out.factor = f ?? null;
        const bf = l.bridge?.fraction ?? 0;

        // --- heat flow ---
        if (l.r_value != null) {
            out.R = l.r_value;
            out.rSource = "declared R";
        } else if (kind === "air") {
            out.R = airSpaceR(t, flow);
            out.rSource = "ISO 6946 air space";
        } else if (kind === "gas") {
            const e = l.emissivity ?? [GLASS_EMISSIVITY, GLASS_EMISSIVITY];
            out.R = gasGapR(t, l.gas ?? "air", e);
            out.rSource = `EN 673 ${l.gas ?? "air"} gap`;
            if (t > 16) warnings.push(`${out.name}: gaps wider than about 15 mm also lose heat by convection, which this calculation leaves out.`);
        } else {
            out.lambda = l.conductivity ?? (f ? fdb.physical(f).conductivity?.value : undefined);
            if (out.lambda != null) {
                out.R = t / 1000 / out.lambda;
                out.rSource = l.conductivity != null ? "λ entered" : "λ from factor";
            } else if (!out.excluded) out.problems.push("no thermal conductivity λ or R-value");
        }
        if (l.bridge) {
            const bfac = l.bridge.material ? fdb.get(l.bridge.material) : null;
            const lambda = l.bridge.conductivity ?? (bfac ? fdb.physical(bfac).conductivity?.value : undefined);
            out.bridge = { name: l.bridge.name ?? bfac?.name ?? "Framing", fraction: bf, lambda, factor: bfac };
            if (lambda != null) out.bridge.R = t / 1000 / lambda;
            else if (!out.excluded) out.problems.push("framing has no thermal conductivity λ");
            if (lambda > 10 && !out.excluded)
                warnings.push(`${out.bridge.name}: ISO 6946 does not cover metal framing that bridges insulation; the U-value is optimistic.`);
        }

        // --- carbon ---
        // Totals add up what is known; carbonComplete / massComplete say whether anything is missing.
        out.carbonComplete = true;
        out.massComplete = true;
        const count = (target, m) => {
            if (m.problem) {
                out.problems.push(m.problem);
                out.carbonComplete = out.massComplete = false;
                return;
            }
            Object.assign(target, { gwp: m.gwp, storage: m.storage, mass: m.mass, quantity: m.quantity, unit: m.unit });
            if (m.mass == null) out.massComplete = false;
        };
        if (kind !== "material") out.gwp = out.storage = out.mass = 0; // air and gas
        else if (l.material) count(out, materialAmount(fdb, l.material, { thickness: t, share: (1 - bf) * glassShare, quantity: l.quantity, unit: l.unit }, stat));
        else count(out, { problem: "no carbon factor linked" });
        if (l.bridge) {
            if (l.bridge.material) count(out.bridge, materialAmount(fdb, l.bridge.material, { thickness: t, share: bf * glassShare, quantity: l.bridge.quantity, unit: l.bridge.unit }, stat));
            else count(out.bridge, { problem: "framing has no carbon factor" });
        }
        for (const it of l.items ?? []) {
            const m = materialAmount(fdb, it.material, { quantity: it.quantity, unit: it.unit }, stat);
            const item = { name: it.name ?? m.factor?.name ?? it.material, factor: m.factor ?? null };
            count(item, m);
            if (!m.problem) out.items.push(item);
        }
        const parts = [out, out.bridge, ...out.items].filter(Boolean);
        out.gwpTotal = sum(parts.map((p) => p.gwp ?? 0));
        out.storageTotal = sum(parts.map((p) => p.storage ?? 0));
        out.massTotal = sum(parts.map((p) => p.mass ?? 0));
        return out;
    });

    // Frame carbon (windows)
    let frameOut = null;
    if (isWindow) {
        if (!frame) issues.push("Window has no frame.");
        else {
            frameOut = { name: frame.name ?? "Frame", fraction: frame.fraction, problems: [], carbonComplete: false, massComplete: false };
            if (!frame.material) frameOut.problems.push("no carbon factor linked");
            else if (frame.quantity == null && frame.depth == null) frameOut.problems.push("needs a depth or a quantity per m²");
            else {
                const m = materialAmount(fdb, frame.material, { share: frame.fraction, depth: frame.depth, quantity: frame.quantity, unit: frame.unit }, stat);
                if (m.problem) frameOut.problems.push(m.problem);
                else Object.assign(frameOut, m, { carbonComplete: true, massComplete: m.mass != null });
            }
        }
    }

    for (const l of layers) for (const p of l.problems) issues.push(`${l.name}: ${p}`);
    for (const p of frameOut?.problems ?? []) issues.push(`${frameOut.name}: ${p}`);

    // --- totals: carbon ---
    const all = [...layers, ...(frameOut ? [frameOut] : [])];
    const gwp = sum(layers.map((l) => l.gwpTotal)) + (frameOut?.gwp ?? 0);
    const storage = sum(layers.map((l) => l.storageTotal)) + (frameOut?.storage ?? 0);
    const mass = sum(layers.map((l) => l.massTotal)) + (frameOut?.mass ?? 0);
    const carbonComplete = all.every((p) => p.carbonComplete) && !(isWindow && !frame);
    const massComplete = all.every((p) => p.massComplete) && !(isWindow && !frame);

    // --- totals: heat flow ---
    const thermal = layers.filter((l) => !l.excluded);
    let R = null;
    let Ucalc = null;
    let Ug = null;
    let method;
    let bounds = null;
    const thermalOk = thermal.every((l) => l.R != null && (!l.bridge || l.bridge.R != null));
    if (isWindow) {
        method = "ISO 10077-1: Uw = (1 − ff)·Ug + ff·Uf + ψ·lg; Ug from EN 673";
        if (a.glazing_u != null) Ug = a.glazing_u;
        else if (thermalOk) Ug = 1 / (SURFACE_R.horizontal.rsi + SURFACE_R.horizontal.rse + sum(thermal.map((l) => l.R)));
        const ff = frame?.fraction ?? 0;
        if (Ug != null && frame && (frame.u_value != null || ff === 0)) {
            Ucalc = (1 - ff) * Ug + ff * (frame.u_value ?? 0) + (frame.psi ?? 0) * (frame.edge_length ?? 3);
            R = 1 / Ucalc;
        } else if (frame && frame.u_value == null && ff > 0) issues.push(`${frame.name ?? "Frame"}: no frame U-value (Uf)`);
    } else if (thermalOk) {
        const bridged = thermal.filter((l) => l.bridge);
        if (!bridged.length) {
            method = "ISO 6946, layers in series";
            R = rsi + rse + sum(thermal.map((l) => l.R));
        } else {
            method = "ISO 6946 combined method (average of upper and lower limits)";
            // Upper limit: parallel paths through every combination of framing / infill.
            const plain = rsi + rse + sum(thermal.filter((l) => !l.bridge).map((l) => l.R));
            let conductance = 0;
            for (let mask = 0; mask < 1 << bridged.length; mask++) {
                let share = 1;
                let r = plain;
                bridged.forEach((l, j) => {
                    const onFrame = (mask >> j) & 1;
                    share *= onFrame ? l.bridge.fraction : 1 - l.bridge.fraction;
                    r += onFrame ? l.bridge.R : l.R;
                });
                if (share > 0) conductance += share / r;
            }
            const upper = 1 / conductance;
            // Lower limit: each layer's resistance from its area-weighted conductance.
            const lower = plain + sum(bridged.map((l) => 1 / ((1 - l.bridge.fraction) / l.R + l.bridge.fraction / l.bridge.R)));
            R = (upper + lower) / 2;
            if (upper / lower > 1.5) warnings.push("The upper and lower limits differ by more than 50 %: ISO 6946's combined method is not reliable here.");
            bounds = { upper, lower };
        }
        Ucalc = 1 / R;
    }
    const U = a.u_value ?? Ucalc;
    if (U == null && !issues.some((s) => /λ|R-value|Uf/.test(s))) issues.push("U-value can't be calculated.");

    return {
        type: a.type,
        layers,
        frame: frameOut,
        thickness: sum(layers.map((l) => l.thickness)),
        gwp,
        carbonComplete,
        storage,
        mass,
        massComplete,
        R,
        U,
        Ucalc,
        Udeclared: a.u_value ?? null,
        Ug,
        rsi: isWindow ? SURFACE_R.horizontal.rsi : rsi,
        rse: isWindow ? SURFACE_R.horizontal.rse : rse,
        bounds,
        method,
        flow,
        stat,
        issues,
        warnings,
    };
}

// ---------- validation ----------

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/** Problems with an assembly, as readable messages (empty if it is fine). */
/** Roles of library assemblies offered in the Reuse window instead of the Constructions tab. */
export const ROLES = ["existing", "upgrade"];

export function validateAssembly(a) {
    if (!a || typeof a !== "object") return ["Not an assembly object."];
    const e = [];
    if (typeof a.id !== "string" || !a.id) e.push("Id is required.");
    else if (!ID_PATTERN.test(a.id)) e.push("Id must start with a lower-case letter or digit and use only a–z, 0–9 and . _ / -");
    if (typeof a.name !== "string" || !a.name.trim()) e.push("Name is required.");
    if (!TYPES.includes(a.type)) e.push(`Type must be one of ${TYPES.join(", ")}.`);
    if (!Array.isArray(a.layers) || !a.layers.length) e.push("At least one layer is required.");
    // existing: a typical existing construction; upgrade: layers added to a kept element (Reuse window).
    if (a.role != null && !ROLES.includes(a.role)) e.push(`Role must be one of ${ROLES.join(", ")}, or left out.`);
    const unitOk = (u) => u == null || UNITS.includes(u);
    const nonNeg = (v) => v == null || (isNum(v) && v >= 0);
    const pos = (v) => v == null || (isNum(v) && v > 0);
    (a.layers ?? []).forEach((l, i) => {
        const n = `Layer ${i + 1}`;
        if (!l || typeof l !== "object") return e.push(`${n}: not an object.`);
        if (l.kind != null && !KINDS.includes(l.kind)) e.push(`${n}: kind must be one of ${KINDS.join(", ")}.`);
        if (!isNum(l.thickness) || l.thickness < 0) e.push(`${n}: thickness (mm) is required and must be ≥ 0.`);
        if (!pos(l.conductivity)) e.push(`${n}: λ must be a positive number.`);
        if (!nonNeg(l.r_value)) e.push(`${n}: R-value must be ≥ 0.`);
        if (!nonNeg(l.quantity) || !unitOk(l.unit)) e.push(`${n}: quantity must be ≥ 0 with a valid unit.`);
        if (l.gas != null && !GASES.includes(l.gas)) e.push(`${n}: gas must be one of ${GASES.join(", ")}.`);
        if (l.emissivity != null && !(Array.isArray(l.emissivity) && l.emissivity.length === 2 && l.emissivity.every((x) => isNum(x) && x > 0 && x <= 1)))
            e.push(`${n}: emissivity must be two numbers between 0 and 1.`);
        if (l.material != null && !ID_PATTERN.test(l.material)) e.push(`${n}: material must be a factor id.`);
        if (l.service_life != null && !(Number.isInteger(l.service_life) && l.service_life >= 1)) e.push(`${n}: service life must be a whole number of years ≥ 1.`);
        if (l.bridge) {
            const b = l.bridge;
            if (!isNum(b.fraction) || b.fraction <= 0 || b.fraction > 1) e.push(`${n}: framing fraction must be between 0 and 1.`);
            if (!pos(b.conductivity)) e.push(`${n}: framing λ must be a positive number.`);
            if (!nonNeg(b.quantity) || !unitOk(b.unit)) e.push(`${n}: framing quantity must be ≥ 0 with a valid unit.`);
            if (!pos(b.width) || !pos(b.spacing)) e.push(`${n}: framing width and spacing must be positive numbers (mm).`);
            else if (b.width != null && b.spacing != null && b.width > b.spacing) e.push(`${n}: framing members can't be wider than their spacing.`);
        }
        for (const it of l.items ?? []) {
            if (!it?.material || !isNum(it.quantity) || it.quantity < 0 || !unitOk(it.unit)) e.push(`${n}: each item needs a material and a quantity ≥ 0.`);
        }
    });
    if (a.frame) {
        const f = a.frame;
        if (!isNum(f.fraction) || f.fraction < 0 || f.fraction > 1) e.push("Frame fraction must be between 0 and 1.");
        if (!pos(f.u_value) || !nonNeg(f.psi) || !nonNeg(f.edge_length) || !pos(f.depth)) e.push("Frame Uf, depth, ψ and edge length must be numbers ≥ 0.");
        if (!nonNeg(f.quantity) || !unitOk(f.unit)) e.push("Frame quantity must be ≥ 0 with a valid unit.");
        if (!pos(f.sightline)) e.push("Frame sightline must be a positive number (mm).");
    }
    if (!pos(a.u_value) || !pos(a.glazing_u)) e.push("Declared U-values must be positive numbers.");
    if (a.glazing_g != null && !(isNum(a.glazing_g) && a.glazing_g > 0 && a.glazing_g <= 1)) e.push("Glazing g-value must be above 0 and at most 1.");
    return e;
}

export function checkAssembly(a) {
    const problems = validateAssembly(a);
    return problems.length ? `${a?.id ?? "(no id)"}: ${problems[0]}` : null;
}

// ---------- database ----------

export class AssemblyDb {
    constructor() {
        this.assemblies = new Map(); // id -> assembly (with .source)
        this.sources = new Map();
        this.overrides = []; // { id, from, to, replaced }
    }

    add(sourceRecord, list) {
        this.sources.set(sourceRecord.id, sourceRecord);
        for (const a of list) {
            const problem = checkAssembly(a);
            if (problem) {
                console.warn(`assembly skipped (${sourceRecord.id}): ${problem}`, a);
                continue;
            }
            const prev = this.assemblies.get(a.id);
            if (prev) this.overrides.push({ id: a.id, from: prev.source, to: sourceRecord.id, replaced: prev });
            this.assemblies.set(a.id, { ...a, source: sourceRecord.id });
        }
        return this;
    }

    extend(sourceRecord, list) {
        const db = new AssemblyDb();
        db.sources = new Map(this.sources);
        db.assemblies = new Map(this.assemblies);
        db.overrides = [...this.overrides];
        return db.add(sourceRecord, list);
    }

    get(id) {
        return this.assemblies.get(id);
    }

    all() {
        return [...this.assemblies.values()];
    }

    search(text = "") {
        const words = text.toLowerCase().split(/\s+/).filter(Boolean);
        return this.all().filter((a) => {
            const hay = [a.id, a.name, a.type, a.description, ...a.layers.map((l) => [l.name, l.material].join(" "))].join(" ").toLowerCase();
            return words.every((w) => hay.includes(w));
        });
    }
}

async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
}

/** Load every source in data/assemblies/index.json; `extra` is applied last as source "browser". */
export async function loadAssemblyDb({ baseUrl = DATA_URL, extra = [], read = fetchJson } = {}) {
    const base = new URL(baseUrl, globalThis.location?.href);
    const index = await read(new URL("index.json", base));
    const docs = await Promise.all(index.sources.map((name) => read(new URL(name, base))));
    const db = new AssemblyDb();
    for (const doc of docs) db.add(doc.source, doc.assemblies);
    if (extra.length) db.add({ id: "browser", name: "Added in this browser" }, extra);
    return db;
}
