// Monthly heating and cooling demand with solar and internal gains: pure functions, no requests.
//
// A quasi-steady-state monthly method, as in SAP 10.2 (sections 6 and 8, Tables 9a and 10a) and
// EN ISO 13790 (the monthly method that ISO 52016-1 replaced, kept here for its simplicity):
//
//   heating  Q_H = 0.024 × n × max(0, L − η_G·G),   L = H × (T_heat − T_e)
//   cooling  Q_C = 0.024 × n × max(0, G − η_L·L),   L = H × (T_cool − T_e)
//
// per month, kWh, with n days, H the heat loss coefficient (W/K, thermal.js), T_e the month's mean
// outdoor temperature and G the mean gains (W): internal gains plus solar gains through windows,
//
//   G_solar = Σ 0.9 × A_w × g⊥ × (1 − frame fraction) × Z × I     (SAP 10.2 equation 5)
//
// with I the month's mean solar irradiance on the window's plane (solar.js, vertical, by its true
// bearing), g⊥ the glazing's total solar energy transmittance at normal incidence (0.9 turns it into
// a typical average over the day's angles of incidence) and Z the overshading factor (SAP Table 6d;
// one for heating, a higher one for cooling).
//
// The utilisation factors share γ = G / L and a = 1 + τ/15, where τ = C_m / (3.6 × H) hours is the
// building's time constant from its internal heat capacity C_m (kJ/K, the thermal mass parameter ×
// floor area). Heating: η_G = (1 − γ^a) / (1 − γ^(a+1)); cooling: η_L = (1 − γ^−a) / (1 − γ^−(a+1));
// both a/(a+1) at γ = 1 (SAP Tables 9a and 10a; ISO 13790 a0 = 1, τ0 = 15 h).
//
// Simplifications: one zone at one set point all day and every day (no setback, no intermittent
// cooling), no thermal bridges, no shading devices beyond the overshading factor, no gains from
// pumps and fans. The internal gains by use are estimates (see INTERNAL_GAINS).

import { DAYS_IN_MONTH, planeIrradiation } from "./solar.js";

/** Ratio of the average solar transmittance over the day to that at normal incidence (SAP 10.2 equation 5). */
export const ANGLE_FACTOR = 0.9;

/**
 * Total solar energy transmittance at normal incidence, g⊥, by glazing (SAP 10.2 Table 6b).
 * Used when a window assembly declares no `glazing_g`.
 */
export const GLAZING_G = {
    single: 0.85,
    double: 0.76,
    doubleLowE: 0.63, // soft coat; hard coat 0.72
    triple: 0.68,
    tripleLowE: 0.57, // soft coat; hard coat 0.64
};

/** Overshading of the windows by nearby obstacles: solar access factor Z for heating and cooling (SAP 10.2 Table 6d). */
export const OVERSHADING = {
    heavy: { label: "Heavy: more than 80 % of the sky blocked", heating: 0.3, cooling: 0.5 },
    more: { label: "More than average: 60–80 % blocked", heating: 0.54, cooling: 0.7 },
    average: { label: "Average or unknown: 20–60 % blocked", heating: 0.77, cooling: 0.9 },
    little: { label: "Very little: under 20 % blocked", heating: 1, cooling: 1 },
};

/**
 * Thermal mass parameter, kJ/m²K of floor area: internal heat capacity C_m per m² GFA. Medium is
 * SAP's indicative value for a typical dwelling (250); light and heavy are the indicative values
 * for lightweight (timber or steel frame, plasterboard linings) and heavyweight (exposed masonry or
 * concrete) construction, estimates.
 */
export const THERMAL_MASS = {
    light: { label: "Light: frame construction, plasterboard linings", tmp: 100 },
    medium: { label: "Medium: masonry walls, lightweight floors", tmp: 250 },
    heavy: { label: "Heavy: exposed masonry and concrete floors", tmp: 450 },
};

/**
 * Internal heat gains by use, W/m² GFA averaged over all 24 hours of every day: people, lighting
 * and equipment together, less losses. ESTIMATES, to be replaced with the project's own values:
 * - residential 4: SAP 10.2 Table 5 for a typical 90 m² dwelling (about 2.5 occupants: metabolic
 *   60 W each, lighting, appliances, cooking, less 40 W each for evaporation and cold water) comes
 *   to roughly 3.5–5 W/m²;
 * - office 7, education 6: about 20–25 W/m² while occupied (people, lighting and IT) for 10 hours
 *   on 5 days a week (about 30 % of the hours);
 * - retail 9: higher lighting, longer opening hours; hotel 5: rooms occupied overnight;
 * - car park 1: lighting only.
 */
export const INTERNAL_GAINS = { residential: 4, office: 7, retail: 9, hotel: 5, education: 6, parking: 1 };

/** Thermal settings this module adds (project.thermal, next to the air change rate). */
export const DEFAULT_GAINS = Object.freeze({
    method: "monthly", // "monthly": this module; "degreeDays": degree days alone, no gains (thermal.js)
    heatingSetpoint: 20, // °C
    coolingSetpoint: 24, // °C, SAP 10.2 Table 10a
    mass: "medium",
    overshading: "average",
    internalGains: { ...INTERNAL_GAINS },
});

const num = (v, d, lo = -Infinity, hi = Infinity) => (v !== null && v !== "" && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);

/** The thermal settings of a project with defaults: older projects get the monthly method. */
export function normaliseGains(t = {}) {
    const ig = t.internalGains && typeof t.internalGains === "object" ? t.internalGains : {};
    const heatingSetpoint = num(t.heatingSetpoint, DEFAULT_GAINS.heatingSetpoint, 5, 30);
    return {
        method: t.method === "degreeDays" ? "degreeDays" : "monthly",
        heatingSetpoint,
        coolingSetpoint: Math.max(heatingSetpoint, num(t.coolingSetpoint, DEFAULT_GAINS.coolingSetpoint, 15, 35)),
        mass: t.mass in THERMAL_MASS ? t.mass : DEFAULT_GAINS.mass,
        overshading: t.overshading in OVERSHADING ? t.overshading : DEFAULT_GAINS.overshading,
        internalGains: Object.fromEntries(Object.entries(INTERNAL_GAINS).map(([k, v]) => [k, num(ig[k], v, 0, 100)])),
    };
}

/**
 * g⊥ and frame fraction of a window assembly: its declared `glazing_g`, else SAP Table 6b from its
 * panes (glass layers counted; low-E when a gap has a low emissivity or the name says so).
 * Returns { g, frame, source: "declared" | "estimated", basis } or null for no assembly.
 */
export function windowSolar(a) {
    if (!a) return null;
    const frame = a.frame?.fraction ?? 0;
    if (a.glazing_g != null) return { g: a.glazing_g, frame, source: "declared", basis: "declared g" };
    const layers = a.layers ?? [];
    const panes = layers.filter((l) => /glass|glazing|pane|polycarbonate/i.test(`${l.material ?? ""} ${l.name ?? ""}`) && !/gap|air space|cavity/i.test(l.name ?? "")).length || 1;
    const lowE = layers.some((l) => Array.isArray(l.emissivity) && Math.min(...l.emissivity) < 0.3) || /low-?e\b/i.test(`${a.name ?? ""} ${a.description ?? ""}`);
    const kind = panes === 1 ? "single" : panes === 2 ? (lowE ? "doubleLowE" : "double") : lowE ? "tripleLowE" : "triple";
    const basis = { single: "single glazed", double: "double glazed", doubleLowE: "double glazed, low-E", triple: "triple glazed", tripleLowE: "triple glazed, low-E" }[kind];
    return { g: GLAZING_G[kind], frame, source: "estimated", basis: `${basis} (SAP Table 6b)` };
}

/** Utilisation factor of gains for heating (SAP Table 9a), from γ = G/L and a. */
export function heatingUtilisation(gamma, a) {
    if (gamma <= 0) return 1;
    const g = Math.round(gamma * 1e8) / 1e8;
    return g === 1 ? a / (a + 1) : (1 - g ** a) / (1 - g ** (a + 1));
}

/** Utilisation factor of losses for cooling (SAP Table 10a), from γ = G/L and a. */
export function coolingUtilisation(gamma, a) {
    if (gamma <= 0) return 1;
    const g = Math.round(gamma * 1e8) / 1e8;
    return g === 1 ? a / (a + 1) : (1 - g ** -a) / (1 - g ** -(a + 1));
}

/** Internal gains of a building, W: its GFA by use × the gains of each use (W/m²). */
export function internalGains(gfaByUse, perUse = INTERNAL_GAINS) {
    return Object.entries(gfaByUse ?? {}).reduce((s, [use, area]) => s + area * (perUse[use] ?? perUse.residential ?? 0), 0);
}

const trueBearing = (bearing, north) => (((bearing - north) % 360) + 360) % 360;

// Vertical-plane irradiation is the same for every building on the site: kept per radiation array.
const vertical = new WeakMap();
function verticalCache(radiation, latitude, albedo) {
    if (!vertical.has(radiation)) vertical.set(radiation, new Map());
    const byPlace = vertical.get(radiation);
    const k = `${latitude}|${albedo ?? ""}`;
    if (!byPlace.has(k)) byPlace.set(k, new Map());
    return byPlace.get(k);
}

/**
 * Monthly solar gains through a building's windows, W (mean over each month), for heating and cooling.
 * `windows`: [{ area, bearing (model degrees, outward), slot: "window" | "podiumWindow" }]
 * `solarOf(slot)`: { g, frame } of that slot's glazing, or null (no gains counted, incomplete).
 * `radiation`: the climate's monthly global horizontal irradiation, kWh/m².
 * Returns { heating[12], cooling[12], byOrientation: { N|E|S|W: { area, annual kWh (no Z) } }, complete }.
 */
export function solarGains(windows, solarOf, radiation, latitude, north = 0, { overshading = "average", albedo } = {}) {
    const Z = OVERSHADING[overshading] ?? OVERSHADING.average;
    const heating = new Array(12).fill(0);
    const cooling = new Array(12).fill(0);
    const byOrientation = { N: { area: 0, annual: 0 }, E: { area: 0, annual: 0 }, S: { area: 0, annual: 0 }, W: { area: 0, annual: 0 } };
    let complete = true;
    const cache = verticalCache(radiation, latitude, albedo); // irradiation on a vertical plane, by bearing rounded to 5°
    for (const w of windows ?? []) {
        if (!(w.area > 0)) continue;
        const s = solarOf(w.slot);
        if (!s) {
            complete = false;
            continue;
        }
        const tb = trueBearing(w.bearing, north);
        const key = (Math.round(tb / 5) * 5) % 360;
        if (!cache.has(key)) cache.set(key, planeIrradiation(radiation, latitude, 90, key, albedo == null ? {} : { albedo }).monthly);
        const I = cache.get(key); // kWh/m² per month
        const k = ANGLE_FACTOR * w.area * s.g * (1 - s.frame);
        const o = byOrientation[["N", "E", "S", "W"][Math.floor(((tb + 45) % 360) / 90)]];
        o.area += w.area;
        for (let m = 0; m < 12; m++) {
            const watts = (k * I[m] * 1000) / (24 * DAYS_IN_MONTH[m]);
            heating[m] += watts * Z.heating;
            cooling[m] += watts * Z.cooling;
            o.annual += k * I[m];
        }
    }
    return { heating, cooling, byOrientation, complete };
}

/**
 * Monthly heating and cooling demand, kWh, of one building.
 * H: heat loss coefficient, W/K; gfa: m²; temperatures: the 12 monthly mean outdoor temperatures, °C;
 * internal: W; solar: solarGains() (or null for none); settings: normaliseGains().
 * Returns the shape of thermal.js demand() (heating, cooling, heatingMonthly, coolingMonthly) plus
 * the monthly gains and utilisation factors, the time constant τ (h) and the method.
 */
export function monthlyDemand(H, gfa, temperatures, internal, solar, settings) {
    const s = settings ?? normaliseGains();
    const tau = H > 0 ? (THERMAL_MASS[s.mass].tmp * gfa) / (3.6 * H) : 0;
    const a = 1 + tau / 15;
    const out = { method: "monthly", tau, a, heating: 0, cooling: 0, heatingMonthly: [], coolingMonthly: [], gainsHeating: [], gainsCooling: [], internalMonthly: [], solarHeatingMonthly: [], solarCoolingMonthly: [], utilisationHeating: [], utilisationCooling: [], lossHeating: [], lossCooling: [] };
    for (let m = 0; m < 12; m++) {
        const n = DAYS_IN_MONTH[m];
        const Te = temperatures[m];
        const kWh = (w) => 0.024 * n * w;
        const sh = solar?.heating[m] ?? 0;
        const sc = solar?.cooling[m] ?? 0;
        // Heating
        const Lh = H * (s.heatingSetpoint - Te);
        const Gh = internal + sh;
        const etaH = Lh > 0 ? heatingUtilisation(Gh / Lh, a) : 0;
        const qh = Lh > 0 ? Math.max(0, kWh(Lh - etaH * Gh)) : 0;
        // Cooling: γ for a loss L ≤ 0 (outdoors warmer than the set point) is ≤ 0, and η = 1.
        const Lc = H * (s.coolingSetpoint - Te);
        const Gc = internal + sc;
        const etaC = Lc === 0 ? coolingUtilisation(1e6, a) : coolingUtilisation(Gc / Lc, a);
        const qc = Math.max(0, kWh(Gc - etaC * Lc));
        out.heatingMonthly.push(qh);
        out.coolingMonthly.push(qc);
        out.heating += qh;
        out.cooling += qc;
        out.internalMonthly.push(kWh(internal));
        out.solarHeatingMonthly.push(kWh(sh));
        out.solarCoolingMonthly.push(kWh(sc));
        out.gainsHeating.push(kWh(Gh));
        out.gainsCooling.push(kWh(Gc));
        out.utilisationHeating.push(etaH);
        out.utilisationCooling.push(etaC);
        out.lossHeating.push(Math.max(0, kWh(Lh)));
        out.lossCooling.push(kWh(Lc));
    }
    const sum = (xs) => xs.reduce((t, x) => t + x, 0);
    out.internal = sum(out.internalMonthly);
    out.solarHeating = sum(out.solarHeatingMonthly);
    out.solarCooling = sum(out.solarCoolingMonthly);
    // Gains that offset heating: Σ η_G·G over the heating months.
    out.usefulGains = sum(out.gainsHeating.map((g, m) => g * out.utilisationHeating[m]));
    return out;
}

/** Sum of demand results (degree-day or monthly): annual and monthly heating and cooling, and the monthly gains where all have them. */
export function sumDemands(list) {
    const ds = list.filter(Boolean);
    if (!ds.length) return null;
    const add = (k) => Array.from({ length: 12 }, (_, m) => ds.reduce((t, d) => t + (d[k]?.[m] ?? 0), 0));
    const total = (k) => ds.reduce((t, d) => t + (d[k] ?? 0), 0);
    const out = { method: ds.every((d) => d.method === "monthly") ? "monthly" : "degreeDays", heating: total("heating"), cooling: total("cooling"), heatingMonthly: add("heatingMonthly"), coolingMonthly: add("coolingMonthly") };
    if (out.method === "monthly") {
        for (const k of ["internalMonthly", "solarHeatingMonthly", "solarCoolingMonthly"]) out[k] = add(k);
        for (const k of ["internal", "solarHeating", "solarCooling", "usefulGains"]) out[k] = total(k);
    }
    return out;
}
