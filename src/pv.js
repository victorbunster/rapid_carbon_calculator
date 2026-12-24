// Roof PV: generation from the building's roof planes and the site's monthly radiation, and its
// monthly balance against the building's electricity.
//
//   kWp           = panel area × module efficiency × 1 kW/m² (standard test conditions)
//   kWh (month)   = plane irradiation (solar.js) × kWp × (1 − system losses) × inverter efficiency
//                   × temperature factor
//
// Panels follow a pitched roof plane; on a flat roof (and a podium terrace) they stand in rows,
// tilted towards the equator, covering a share of the usable area (the ground coverage ratio).
// Planes facing away from the equator are left out unless the building takes all planes.
//
//   import { pvGeneration, pvBalance } from "./pv.js";
//   const pv = pvGeneration(building.pv, metrics.roofPlanes, climate, latitude, north);
//   const b = pvBalance(pv.monthly, delivered.byCarrier.electricity?.monthly);
//
// A monthly balance overstates self-use: PV made at noon can't run a heat pump at night. Shading
// by neighbouring buildings and the site isn't modelled.

import { DAYS_IN_MONTH, equatorBearing, planeIrradiation, sunsetHourAngle, declination, AVERAGE_DAYS } from "./solar.js";
import { FLAT_TILT } from "./roofs.js";
import { emptyPvFactors, normalisePvFactors } from "./pvCarbon.js";

/** Which roof planes carry panels. */
export const PV_PLANES = {
    equatorFacing: "Flat roofs and planes not facing away from the equator",
    all: "All roof planes",
};

/** Usable share of a roof plane when the building doesn't set one (setbacks, plant, access): an assumption. */
export const USABLE_FRACTION = { flat: 0.6, pitched: 0.8 };

/** Inverter efficiency, PVWatts' default nominal value. */
export const INVERTER_EFFICIENCY = 0.96;

/** DC-to-AC ratio for sizing the inverter, PVWatts' default. */
export const DC_AC_RATIO = 1.2;

/** Nominal operating cell temperature, °C, for the temperature loss (Ross model, Duffie and Beckman 23.3). */
export const NOCT = 45;

/**
 * A building's PV settings. losses: PVWatts' default 14 % (soiling 2, shading 3, mismatch 2,
 * wiring 2, connections 0.5, light-induced degradation 1.5, nameplate 1, availability 3).
 * tempCoefficient: power per K above 25 °C, typical of crystalline silicon.
 */
export const emptyPv = () => ({
    enabled: false,
    planes: "equatorFacing",
    usableFraction: null,
    flatTilt: 10,
    gcr: 0.7,
    efficiency: 0.2,
    losses: 0.14,
    tempCoefficient: -0.0037,
    // Carbon factor id per PV item for its embodied carbon (pvCarbon.js); null uses the default.
    factors: emptyPvFactors(),
});

const num = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;

/** b.pv with defaults filled in and out-of-range values replaced. */
export function normalisePv(pv) {
    const d = emptyPv();
    if (!pv || typeof pv !== "object") return d;
    return {
        enabled: pv.enabled === true,
        planes: pv.planes in PV_PLANES ? pv.planes : d.planes,
        usableFraction: num(pv.usableFraction, 0, 1) ? pv.usableFraction : null,
        flatTilt: num(pv.flatTilt, 0, 60) ? pv.flatTilt : d.flatTilt,
        gcr: num(pv.gcr, 0.1, 1) ? pv.gcr : d.gcr,
        efficiency: num(pv.efficiency, 0.05, 0.5) ? pv.efficiency : d.efficiency,
        losses: num(pv.losses, 0, 0.5) ? pv.losses : d.losses,
        tempCoefficient: num(pv.tempCoefficient, -0.01, 0) ? pv.tempCoefficient : d.tempCoefficient,
        factors: normalisePvFactors(pv.factors),
    };
}

/** Angle between two bearings, degrees, 0–180. */
const bearingGap = (a, b) => {
    const d = Math.abs((((a - b) % 360) + 360) % 360);
    return d > 180 ? 360 - d : d;
};

/** Whether a tilted plane faces away from the equator (more than 95° from it, so east and west count as facing it). */
export function facesAway(tilt, trueBearing, latitude) {
    return tilt >= FLAT_TILT && bearingGap(trueBearing, equatorBearing(latitude)) > 95;
}

/**
 * Monthly temperature factor, 1 + γ (Tc − 25), with the cell temperature Tc from the daytime air
 * temperature (the month's mean daily maximum, else its mean) plus (NOCT − 20)/800 × the mean
 * irradiance while the sun is up. 1 without temperatures.
 */
export function temperatureFactors(poaMonthly, latitude, temperature, gamma) {
    const air = temperature?.monthlyMeanMax ?? temperature?.monthlyMean;
    return poaMonthly.map((poa, m) => {
        if (!air || air[m] == null) return 1;
        const daylight = (2 * sunsetHourAngle(latitude, declination(AVERAGE_DAYS[m]))) / 15; // hours
        if (daylight <= 0 || poa <= 0) return 1;
        const irradiance = ((poa / DAYS_IN_MONTH[m]) * 1000) / daylight; // W/m², mean while the sun is up
        const cell = air[m] + ((NOCT - 20) / 800) * irradiance;
        return 1 + gamma * (cell - 25);
    });
}

/**
 * PV on a building's roof; null when it's off or there is no radiation data.
 * `roofPlanes`: metrics.roofPlanes ({ area, tilt, bearing } in model degrees); `climate`: the
 * site's ClimateSummary (radiation.monthly, temperature); `north`: true north's model bearing.
 *
 * Returns {
 *   planes: [{ area, tilt, bearing (true), flat, used, reason, panelArea, panelTilt, panelBearing, kWp, poaMonthly[12], kWhMonthly[12], annual }],
 *   kWp, panelArea, inverterKw, annual, monthly[12], specificYield (kWh/kWp·yr), poaAnnual (mean over the panels, kWh/m²)
 * }
 */
export function pvGeneration(pv, roofPlanes, climate, latitude, north = 0) {
    const s = normalisePv(pv);
    const rad = climate?.radiation?.monthly;
    if (!s.enabled || !rad || latitude == null) return null;
    const monthly = Array(12).fill(0);
    let kWp = 0, panelArea = 0, poaWeighted = 0;
    const planes = (roofPlanes ?? []).map((p) => {
        const bearing = ((((p.bearing ?? 0) - north) % 360) + 360) % 360;
        const flat = p.tilt < FLAT_TILT;
        const away = !flat && s.planes === "equatorFacing" && facesAway(p.tilt, bearing, latitude);
        const plane = { area: p.area, tilt: p.tilt, bearing, flat, used: !away, reason: away ? "faces away from the equator" : null, panelArea: 0, panelTilt: null, panelBearing: null, kWp: 0, poaMonthly: Array(12).fill(0), kWhMonthly: Array(12).fill(0), annual: 0 };
        if (away || !(p.area > 0)) return plane;
        const usable = s.usableFraction ?? (flat ? USABLE_FRACTION.flat : USABLE_FRACTION.pitched);
        plane.panelTilt = flat ? s.flatTilt : p.tilt;
        plane.panelBearing = flat ? equatorBearing(latitude) : bearing;
        // Racked rows on a flat roof cover the ground coverage ratio of the usable area; flat-laid panels cover all of it.
        plane.panelArea = p.area * usable * (flat && s.flatTilt > 0 ? s.gcr : 1);
        plane.kWp = plane.panelArea * s.efficiency;
        plane.poaMonthly = planeIrradiation(rad, latitude, plane.panelTilt, plane.panelBearing).monthly;
        const tf = temperatureFactors(plane.poaMonthly, latitude, climate.temperature, s.tempCoefficient);
        plane.kWhMonthly = plane.poaMonthly.map((poa, m) => poa * plane.kWp * (1 - s.losses) * INVERTER_EFFICIENCY * tf[m]);
        plane.annual = plane.kWhMonthly.reduce((a, b) => a + b, 0);
        plane.kWhMonthly.forEach((v, m) => (monthly[m] += v));
        kWp += plane.kWp;
        panelArea += plane.panelArea;
        poaWeighted += plane.poaMonthly.reduce((a, b) => a + b, 0) * plane.panelArea;
        return plane;
    });
    const annual = monthly.reduce((a, b) => a + b, 0);
    return {
        planes,
        kWp,
        panelArea,
        inverterKw: kWp / DC_AC_RATIO,
        annual,
        monthly,
        specificYield: kWp > 0 ? annual / kWp : 0,
        poaAnnual: panelArea > 0 ? poaWeighted / panelArea : 0,
    };
}

/**
 * Monthly balance of PV against electricity use (kWh): self-use is the smaller of the two each
 * month, the rest of the PV is exported and the rest of the use imported.
 * Returns { selfUse[12], export[12], import[12], selfUseAnnual, exportAnnual, importAnnual }.
 */
export function pvBalance(pvMonthly, electricityMonthly) {
    const pv = pvMonthly ?? Array(12).fill(0);
    const use = electricityMonthly ?? Array(12).fill(0);
    const selfUse = pv.map((g, m) => Math.min(g, use[m] ?? 0));
    const exp = pv.map((g, m) => g - selfUse[m]);
    const imp = use.map((u, m) => u - selfUse[m]);
    const sum = (a) => a.reduce((s, v) => s + v, 0);
    return { selfUse, export: exp, import: imp, selfUseAnnual: sum(selfUse), exportAnnual: sum(exp), importAnnual: sum(imp) };
}

/**
 * A deliveredEnergy() result with self-used PV taken off its electricity, month by month, in the
 * same shape (for operational carbon). Each electric end use is scaled by that month's share
 * imported, so end uses still add up to the carriers. `pv` is attached: { generation, ...balance }.
 */
export function netOfPv(delivered, pvMonthly) {
    if (!delivered) return null;
    const elec = delivered.byCarrier.electricity;
    const balance = pvBalance(pvMonthly, elec?.monthly);
    const pv = { generation: pvMonthly ?? Array(12).fill(0), ...balance };
    if (!elec) return { ...delivered, pv };
    const share = elec.monthly.map((u, m) => (u > 0 ? balance.import[m] / u : 1));
    const scale = (row) => {
        const monthly = row.monthly.map((v, m) => v * share[m]);
        return { ...row, monthly, annual: monthly.reduce((a, b) => a + b, 0) };
    };
    const byCarrier = { ...delivered.byCarrier, electricity: scale(elec) };
    const byEndUse = Object.fromEntries(Object.entries(delivered.byEndUse).map(([k, u]) => [k, u.carrier === "electricity" ? scale(u) : u]));
    const monthly = Array(12).fill(0);
    for (const c of Object.values(byCarrier)) c.monthly.forEach((v, m) => (monthly[m] += v));
    return { ...delivered, byCarrier, byEndUse, monthly, annual: monthly.reduce((a, b) => a + b, 0), pv };
}
