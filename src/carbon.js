// Embodied carbon of the massing: each building names an assembly for its walls,
// windows, roof, ground floor and upper floors, and each assembly's kgCO2e/m²
// (A1–A3) is multiplied by the matching area from the solid model. A podium can
// take its own walls, windows, terrace and floors; left unset, it uses the
// assemblies of the storeys above.

import { calcAssembly } from "./assemblies.js";

const pod = (m) => m.podium ?? { facade: 0, roof: 0, floors: 0 };
/** Window areas from the building's windows (windows.js), or the façade × one ratio. */
const windows = (m) => m.windowArea ?? m.facadeArea * m.wwr;
const podWindows = (m) => pod(m).window ?? pod(m).facade * m.wwr;

/**
 * The construction slots of a building, the assembly type each takes, and its area.
 * Podium slots (`part: "podium"`) fall back to the slot named by `inherit`.
 */
export const SLOTS = [
    { key: "wall", label: "External walls", type: "wall", area: (m) => m.facadeArea - pod(m).facade - (windows(m) - podWindows(m)), note: "Façade area less windows, gable walls included" },
    { key: "window", label: "Windows", type: "window", area: (m) => windows(m) - podWindows(m), note: "Window area of the façade (Constructions tab: one ratio, by orientation or by façade)" },
    { key: "roof", label: "Roof", type: "roof", area: (m) => m.roofArea - pod(m).roof, note: "Roof over the top storey" },
    { key: "groundFloor", label: "Ground floor", type: "floor", area: (m) => m.footprintArea, note: "Footprint area" },
    { key: "upperFloor", label: "Upper floors", type: "floor", area: (m) => Math.max(0, m.gfa - m.footprintArea - pod(m).floors), note: "GFA less the ground floor" },
    { key: "podiumWall", part: "podium", inherit: "wall", label: "Podium walls", type: "wall", area: (m) => pod(m).facade - podWindows(m), note: "Podium façade area less windows" },
    { key: "podiumWindow", part: "podium", inherit: "window", label: "Podium windows", type: "window", area: (m) => podWindows(m), note: "Window area of the podium façade" },
    { key: "podiumRoof", part: "podium", inherit: "roof", label: "Podium terrace", type: "roof", area: (m) => pod(m).roof, note: "Podium roof outside the storeys above" },
    // Internal: optional (no assembly leaves the total complete, just not counted) and off the thermal envelope.
    { key: "partition", label: "Internal partitions", type: "partition", optional: true, area: (m) => m.partitionArea ?? 0, note: "Partition density by use × floor area × height (floor to floor less the slab zone)" },
    { key: "podiumFloor", part: "podium", inherit: "upperFloor", label: "Podium floors", type: "floor", area: (m) => pod(m).floors, note: "Podium floors above the ground floor" },
];

export const emptyAssemblies = () => Object.fromEntries(SLOTS.map((s) => [s.key, null]));

/** Caches calcAssembly per assembly id; make a new one when the databases change. */
export function assemblyCalculator(adb, fdb) {
    const cache = new Map();
    return (id) => {
        if (!id) return null;
        if (!cache.has(id)) {
            const a = adb.get(id);
            cache.set(id, a ? { assembly: a, result: calcAssembly(a, fdb) } : { missing: true });
        }
        return cache.get(id);
    };
}

/** The assembly id a slot uses: its own, or for an unset podium slot the one it inherits. */
export function slotAssembly(b, slot) {
    const own = b.assemblies?.[slot.key] ?? null;
    return own ?? (slot.inherit ? (b.assemblies?.[slot.inherit] ?? null) : null);
}

/**
 * Carbon of one building: a row per slot, plus totals.
 * `complete` is false when a slot has no assembly or an assembly lacks a factor.
 */
export function buildingCarbon(b, metrics, calc) {
    const rows = SLOTS.map((slot) => {
        const area = slot.area(metrics);
        const id = slotAssembly(b, slot);
        const c = calc(id);
        const row = { slot, area, id, inherited: !!slot.inherit && !b.assemblies?.[slot.key], assembly: c?.assembly ?? null, missing: !!c?.missing };
        if (c?.result) {
            row.perM2 = c.result.gwp;
            row.kg = area * c.result.gwp;
            row.complete = c.result.carbonComplete;
            row.U = c.result.U;
        }
        return row;
    });
    const kg = rows.reduce((s, r) => s + (r.kg ?? 0), 0);
    // A slot with no area (e.g. no windows, no podium) doesn't need an assembly; nor does an optional one (partitions).
    const complete = rows.every((r) => r.area < 0.01 || (r.slot.optional && !r.id) || (r.kg != null && r.complete));
    return { rows, kg, complete, perGfa: metrics.gfa ? kg / metrics.gfa : 0 };
}
