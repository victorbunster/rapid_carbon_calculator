// Thermal energy demand by the degree-day method: the building's heat loss coefficient H
// (fabric U·A plus ventilation) times the site's heating or cooling degree days.
//
//   Q (kWh/yr) = 24 h/day × DD (K·day/yr) × H (W/K) / 1000
//   H = Σ U·A·f  +  0.33 Wh/m³K × n (1/h) × V (m³)
//
// Areas come from the massing (the same slots as the embodied carbon), U-values from each
// slot's assembly, degree days from the site's climate summary. No HVAC efficiency: this is the
// building's demand, not delivered energy.
//
// The degree-day method has no gains. buildingDemand() uses instead the monthly method with solar
// gains through the windows and internal gains (gains.js), unless the project chooses degree days.

import { SLOTS, slotAssembly } from "./carbon.js";
import { internalGains, monthlyDemand, normaliseGains, solarGains } from "./gains.js";

/** Volumetric heat capacity of air, Wh/m³K (ρ·c = 1.2 kg/m³ × 1005 J/kgK / 3600). */
export const AIR_HEAT_CAPACITY = 0.33;

/** Air volume as a share of the external (gross) volume: walls, floors and roof take the rest (ISO 13789 practice). */
export const NET_VOLUME_FACTOR = 0.8;

/**
 * Temperature correction for the ground floor: the ground is warmer than the outside air in
 * winter, and the assembly's U-value leaves out the soil (ISO 13370). A simplified b-factor.
 */
export const GROUND_FACTOR = 0.5;

/** Slots on the thermal envelope and their temperature correction; upper and podium floors are internal. */
const ENVELOPE = { wall: 1, window: 1, roof: 1, groundFloor: GROUND_FACTOR, podiumWall: 1, podiumWindow: 1, podiumRoof: 1 };
export const ENVELOPE_SLOTS = SLOTS.filter((s) => s.key in ENVELOPE);

/** Air change rates to choose from (infiltration and ventilation together, without heat recovery unless stated). */
export const ACH_PRESETS = [
    { ach: 0.3, label: "0.3 · airtight, heat-recovery ventilation" },
    { ach: 0.5, label: "0.5 · airtight new build" },
    { ach: 0.8, label: "0.8 · typical new build" },
    { ach: 1.2, label: "1.2 · older, leaky building" },
    { ach: 2.0, label: "2.0 · high ventilation, no recovery" },
];

/** Proposed default: about the minimum fresh-air rate for dwellings and offices, with a tight envelope. */
export const DEFAULT_THERMAL = Object.freeze({ ach: 0.5 });

/**
 * Heat loss coefficient of one building.
 * `calc` is assemblyCalculator(adb, fdb), or null while the assemblies load. `uOf(slot)`, if
 * given, returns an element's U-value (null: unknown) or undefined to use its assembly's.
 * Returns a row per envelope element with area, U and its W/K, plus fabric (Ht),
 * ventilation (Hv) and total (H) in W/K. `complete` is false when an element with
 * area has no U-value (no assembly, a missing one, or one whose U can't be calculated).
 */
export function buildingHeatLoss(b, metrics, calc, { ach = DEFAULT_THERMAL.ach } = {}, uOf = null) {
    const rows = ENVELOPE_SLOTS.map((slot) => {
        const area = slot.area(metrics);
        const id = slotAssembly(b, slot);
        const c = calc ? calc(id) : null;
        // uOf: an element's U-value from elsewhere (an existing element kept, reuse.js), or undefined.
        const over = uOf ? uOf(slot) : undefined;
        const U = over !== undefined ? over : (c?.result?.U ?? null);
        const f = ENVELOPE[slot.key];
        return { slot, area, id, f, U, override: over !== undefined, assembly: c?.assembly ?? null, missing: !!c?.missing && over === undefined, H: U == null ? null : U * area * f };
    }).filter((r) => r.area >= 0.01);
    const Ht = rows.reduce((s, r) => s + (r.H ?? 0), 0);
    const airVolume = metrics.volume * NET_VOLUME_FACTOR;
    const Hv = AIR_HEAT_CAPACITY * ach * airVolume;
    return { rows, Ht, Hv, H: Ht + Hv, ach, airVolume, gfa: metrics.gfa, complete: rows.every((r) => r.H != null) };
}

/** kWh for a heat loss coefficient H (W/K) over `dd` degree days (K·day). */
export const degreeDayEnergy = (H, dd) => (24 * H * dd) / 1000;

/**
 * Heating and cooling demand, kWh/yr and by month, of a heat loss coefficient H (W/K)
 * for a ClimateSummary (see climate/climate.js). Null without a climate.
 */
export function demand(H, climate) {
    if (!climate?.hdd || !climate?.cdd) return null;
    return {
        method: "degreeDays",
        heating: degreeDayEnergy(H, climate.hdd.annual),
        cooling: degreeDayEnergy(H, climate.cdd.annual),
        heatingMonthly: climate.hdd.monthly.map((dd) => degreeDayEnergy(H, dd)),
        coolingMonthly: climate.cdd.monthly.map((dd) => degreeDayEnergy(H, dd)),
    };
}

/**
 * Heating and cooling demand of one building, kWh/yr and by month: the monthly method with gains
 * (gains.js), or degree days when the settings choose them or the climate has no monthly
 * temperatures. Null without a climate or heat loss.
 * `h`: buildingHeatLoss(); `metrics`: the building's (windowElements from windows.js applyWindows);
 * `settings`: project.thermal; `solarOf(slot)`: { g, frame } of a window slot's glazing, or null.
 */
export function buildingDemand(h, metrics, climate, settings, { solarOf = () => null, latitude = 0, north = 0 } = {}) {
    if (!h || !climate) return null;
    const s = normaliseGains(settings);
    const temps = climate.temperature?.monthlyMean;
    if (s.method === "degreeDays" || !Array.isArray(temps) || temps.length !== 12 || temps.some((t) => !Number.isFinite(t))) {
        const d = demand(h.H, climate);
        return d && s.method !== "degreeDays" ? { ...d, fallback: "no monthly temperatures in the climate data" } : d;
    }
    const radiation = climate.radiation?.monthly;
    const windows = metrics.windowElements ?? (metrics.facadeElements ?? []).map(([area, bearing]) => ({ area: area * (metrics.wwr ?? 0), bearing, slot: "window" }));
    const solar = Array.isArray(radiation) && radiation.length === 12 ? solarGains(windows, solarOf, radiation, latitude, north, { overshading: s.overshading }) : null;
    const internal = internalGains(metrics.gfaByUse, s.internalGains);
    return { ...monthlyDemand(h.H, h.gfa, temps, internal, solar, s), solar, internalW: internal, noRadiation: !solar };
}
