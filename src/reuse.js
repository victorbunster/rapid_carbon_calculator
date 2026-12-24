// Adaptive reuse: an existing building, the elements kept, upgraded or replaced, and the carbon
// avoided against demolishing it and building the same massing new. Optional: a building is new
// unless it is marked existing, and a new building's results are exactly as before.
//
//   b.reuse = { existing: false, extent: "all" | "podium", age: 0,
//               elements: { <slot key>: { action: "retain" | "upgrade" | "replace", existing, upgrade, retained } } }
//
//   reuseCarbon(b, metrics, calc, db)
//   // → { rows (as buildingCarbon's, for the scheme), kg, complete, perGfa,
//   //     demolition, baseline: { kg, demolition, complete }, avoided, existingKeys, ... }
//
// Reporting rules (RICS, Whole life carbon assessment for the built environment, 2nd edition,
// 2023; EN 15978):
// - Retained existing elements: no A1–A3 (their original construction is sunk); their
//   replacements (B4) and end of life (C) are counted.
// - Upgrades (layers added to a kept element) and replacements: their new materials, as new work.
// - Demolition and strip-out of existing parts before the works: A5, as RICS's A5.1
//   pre-construction demolition. Rates: C1 3.4 kgCO2e/m² GFA, scaled by the share of the existing
//   building's mass removed, plus transport (C2) and waste processing (C3–C4) of the removed mass
//   (IStructE 2022, the Life cycle tab's end-of-life rates).
// - Baseline: the same massing built new with the building's chosen assemblies (Constructions
//   tab), plus the demolition of the whole existing part.
// - U-value of a kept element: the existing assembly's, with the upgrade's layers added in series
//   (1/U = 1/U existing + R added); a partly kept element is area-weighted with the new assembly.

import { buildingCarbon, SLOTS, slotAssembly } from "./carbon.js";
import { perKg } from "./lifecycle.js";

export const ACTIONS = { retain: "Retain", upgrade: "Retain and upgrade", replace: "Replace" };
export const EXTENTS = { all: "The whole building", podium: "The podium; the storeys above are new" };
/** Slots of the existing part when only the podium is existing (the ground floor belongs to the podium). */
const PODIUM_KEYS = ["podiumWall", "podiumWindow", "podiumRoof", "podiumFloor", "groundFloor"];

export const defaultElement = () => ({ action: "retain", existing: null, upgrade: null, retained: 1 });

const clamp01 = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.min(1, Math.max(0, Number(v))) : d);

/** A building's reuse settings with defaults: new build unless marked existing. */
export function normaliseReuse(r) {
    const elements = {};
    for (const [key, e] of Object.entries(r?.elements ?? {})) {
        if (!SLOTS.some((s) => s.key === key) || !e) continue;
        elements[key] = {
            action: e.action in ACTIONS ? e.action : "retain",
            existing: typeof e.existing === "string" && e.existing ? e.existing : null,
            upgrade: typeof e.upgrade === "string" && e.upgrade ? e.upgrade : null,
            retained: clamp01(e.retained, 1),
        };
    }
    const age = Number(r?.age);
    return {
        existing: r?.existing === true,
        extent: r?.extent === "podium" ? "podium" : "all",
        age: Number.isFinite(age) && age > 0 ? Math.round(age) : 0,
        elements,
    };
}

export const isExisting = (b) => b?.reuse?.existing === true;
export const element = (b, key) => b.reuse?.elements?.[key] ?? defaultElement();

const pod = (m) => m.podium ?? { facade: 0, roof: 0, floors: 0 };
const hasPodium = (m) => pod(m).facade > 0.01 || pod(m).floors > 0.01;

/** Keys of the existing slots: all of them, or the podium's when only the podium is existing. */
export function existingKeys(b, m) {
    if (!isExisting(b)) return new Set();
    return new Set(b.reuse.extent === "podium" && hasPodium(m) ? PODIUM_KEYS : SLOTS.map((s) => s.key));
}

/** GFA of the existing part, m². */
export const existingGfa = (b, m) => (b.reuse.extent === "podium" && hasPodium(m) ? m.footprintArea + pod(m).floors : m.gfa);

/** Roof of the existing podium taken off under the new storeys, m² (an extension on top). */
export const removedRoofArea = (b, m) => (isExisting(b) && b.reuse.extent === "podium" && hasPodium(m) ? Math.max(0, m.footprintArea - pod(m).roof) : 0);

/** Thermal resistance an upgrade adds, m²K/W: its layers, without surface resistances. */
export function upgradeR(r) {
    if (!r) return null;
    if (r.type === "window") {
        const layers = r.layers.filter((l) => !l.excluded);
        return layers.every((l) => l.R != null) ? layers.reduce((t, l) => t + l.R, 0) : null;
    }
    return r.R != null ? r.R - r.rsi - r.rse : null;
}

/** U-value of a kept element: existing, with the upgrade in series. */
export function combinedU(existing, upgrade) {
    if (existing?.U == null) return null;
    if (!upgrade) return existing.U;
    const add = upgradeR(upgrade);
    return add == null ? null : 1 / (1 / existing.U + add);
}

/** Demolition (A5.1) of `mass` kg removed, out of an existing building of `totalMass` kg and `gfa` m². */
export function demolitionCarbon(db, mass, totalMass, gfa) {
    if (!db) return null;
    const eol = db.end_of_life;
    const share = totalMass > 0 ? mass / totalMass : 0;
    return mass * (perKg(db, eol.c2_km) + eol.c34_kgco2e_per_kg) + eol.c1_kgco2e_per_m2 * gfa * share;
}

/**
 * The reuse scheme of an existing building and its new-build baseline.
 * `calc`: assemblyCalculator; `db`: the life cycle defaults (for the demolition rates), or null.
 */
export function reuseCarbon(b, m, calc, db) {
    const keys = existingKeys(b, m);
    let existingMass = 0;
    let massKnown = true;
    let removedMass = 0;
    const removals = [];
    const rows = SLOTS.map((slot) => {
        const area = slot.area(m);
        const newId = slotAssembly(b, slot);
        const nw = calc(newId);
        const base = { slot, area, id: newId, inherited: !!slot.inherit && !b.assemblies?.[slot.key], assembly: nw?.assembly ?? null, missing: !!nw?.missing };
        if (!keys.has(slot.key)) {
            if (nw?.result) Object.assign(base, { perM2: nw.result.gwp, kg: area * nw.result.gwp, complete: nw.result.carbonComplete, U: nw.result.U });
            return base;
        }
        const e = element(b, slot.key);
        const ex = calc(e.existing);
        const up = e.action === "upgrade" ? calc(e.upgrade) : null;
        const f = e.action === "replace" ? 0 : e.retained;
        const retained = f * area;
        const replaced = area - retained;
        // An optional element (partitions) with nothing set is left out, as for a new building.
        if (slot.optional && !e.existing && !newId) return { ...base, reuse: { ...e, retained: 0, replaced: 0, skipped: true } };
        const problems = [];
        if (area >= 0.01 && !ex?.result) problems.push("no existing assembly");
        if (replaced >= 0.01 && !nw?.result) problems.push("no new assembly for the part replaced");
        if (e.action === "upgrade" && retained >= 0.01 && !up?.result) problems.push("no upgrade assembly");
        const kgNew = replaced >= 0.01 ? (nw?.result ? replaced * nw.result.gwp : null) : 0;
        const kgUp = e.action === "upgrade" && retained >= 0.01 ? (up?.result ? retained * up.result.gwp : null) : 0;
        const kg = kgNew == null || kgUp == null ? null : kgNew + kgUp;
        const exMass = ex?.result?.mass ?? null;
        if (area >= 0.01) {
            if (exMass == null || !ex.result.massComplete) massKnown = false;
            existingMass += area * (exMass ?? 0);
            removedMass += replaced * (exMass ?? 0);
            if (replaced >= 0.01) removals.push({ label: slot.label, area: replaced, mass: replaced * (exMass ?? 0) });
        }
        const uKept = combinedU(ex?.result, up?.result);
        const uNew = nw?.result?.U ?? null;
        const U = area < 0.01 ? null : retained >= 0.01 && uKept == null ? null : replaced >= 0.01 && uNew == null ? null : ((uKept ?? 0) * retained + (uNew ?? 0) * replaced) / area;
        const complete = !problems.length && (replaced < 0.01 || nw.result.carbonComplete) && (kgUp === 0 || up.result.carbonComplete);
        return {
            ...base,
            kg: kg ?? undefined,
            perM2: kg != null && area ? kg / area : undefined,
            complete: area < 0.01 ? true : complete,
            U,
            reuse: { ...e, retained, replaced, kgNew, kgUp, uKept, uNew, uExisting: ex?.result?.U ?? null, existingMass: area * (exMass ?? 0), problems, existingAssembly: ex?.assembly ?? null, upgradeAssembly: up?.assembly ?? null },
        };
    });
    // An extension on top: the existing roof under the new storeys comes off (the terrace's existing assembly).
    const roofOff = removedRoofArea(b, m);
    if (roofOff >= 0.01) {
        const ex = calc(element(b, "podiumRoof").existing);
        const mass = roofOff * (ex?.result?.mass ?? 0);
        if (ex?.result?.mass == null) massKnown = false;
        existingMass += mass;
        removedMass += mass;
        removals.push({ label: "Existing roof under the new storeys", area: roofOff, mass });
    }
    const gfa = existingGfa(b, m);
    const kg = rows.reduce((s, r) => s + (r.kg ?? 0), 0);
    const complete = rows.every((r) => r.area < 0.01 || (r.slot.optional && !r.id && !r.reuse?.existing) || r.reuse?.skipped || (r.kg != null && r.complete));
    const demolitionKg = demolitionCarbon(db, removedMass, existingMass, gfa);
    const demolition = { mass: removedMass, kg: demolitionKg, complete: demolitionKg != null && massKnown, removals };
    // Baseline: everything new, and the whole existing part demolished first.
    const newBuild = buildingCarbon(b, m, calc);
    const baseDemolitionKg = demolitionCarbon(db, existingMass, existingMass, gfa);
    const baseline = { ...newBuild, demolition: { mass: existingMass, kg: baseDemolitionKg, complete: baseDemolitionKg != null && massKnown } };
    const upfront = (c, d) => c.kg + (d.kg ?? 0);
    return {
        rows,
        kg,
        complete,
        perGfa: m.gfa ? kg / m.gfa : 0,
        existingKeys: keys,
        existingGfa: gfa,
        existingMass,
        demolition,
        baseline,
        avoided: {
            A1A3: newBuild.kg - kg,
            demolition: (baseDemolitionKg ?? 0) - (demolitionKg ?? 0),
            upfront: upfront(newBuild, baseline.demolition) - upfront({ kg }, demolition),
            complete: complete && newBuild.complete && demolition.complete && baseline.demolition.complete,
        },
    };
}
