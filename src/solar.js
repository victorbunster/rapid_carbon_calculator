// Solar radiation on a tilted plane from monthly horizontal irradiation: pure functions, no requests.
//
// The climate summary gives monthly global horizontal irradiation H (kWh/m²). For a plane of any
// tilt and orientation this module estimates its monthly irradiation HT, the monthly-mean way of
// Duffie and Beckman (Solar Engineering of Thermal Processes, chapters 1 and 2):
//
//   1. H0: mean daily extraterrestrial irradiation on a horizontal plane, on the month's average
//      day (Klein 1977), with Cooper's declination and a solar constant of 1367 W/m².
//   2. KT = H / H0, and the diffuse fraction Hd / H from the monthly correlation of Erbs, Klein
//      and Duffie (1982).
//   3. Rb, the ratio of beam on the plane to beam on the horizontal, as the ratio of their daily
//      extraterrestrial irradiation on the average day, integrated over the hours the sun is up
//      and in front of the plane (the integral Klein and Theilacker 1981 solve in closed form).
//   4. HT = beam + diffuse + ground-reflected, with an isotropic sky (Liu and Jordan) and a ground
//      albedo (default 0.2). Against PVWatts (hourly, Perez sky) for Melbourne, Madrid and Oslo it
//      is within 4 % a year; the HDKR sky overstated steep planes by up to 8 %, so it isn't used.
//
// Monthly means of daily values, not an hourly simulation. Orientation is the true bearing the
// plane faces, clockwise from north: 180 faces south, 0 north, 90 east. Polar months with no
// sunrise give no beam and no NaN; months where the sun stays low (above about 65° latitude) are
// less reliable.
//
//   import { planeIrradiation } from "./solar.js";
//   planeIrradiation(climate.radiation.monthly, -37.8, 30, 0).annual   // kWh/m²·yr, Melbourne, 30° north

const DEG = Math.PI / 180;

/** Solar constant, W/m² (Duffie and Beckman). */
export const SOLAR_CONSTANT = 1367;

/** The recommended average day of each month, day of the year (Klein 1977). */
export const AVERAGE_DAYS = [17, 47, 75, 105, 135, 162, 198, 228, 258, 288, 318, 344];

export const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Default ground reflectance. */
export const DEFAULT_ALBEDO = 0.2;

/** Most of the extraterrestrial irradiation that can arrive as beam: a clear-sky transmittance. */
const BEAM_CAP = 0.7;

/** Sine of the lowest sun elevation (5°) used to turn beam onto a plane. */
const MIN_SUN = Math.sin(5 * DEG);

/** Solar declination on day n of the year, degrees (Cooper 1969). */
export function declination(n) {
    return 23.45 * Math.sin((2 * Math.PI * (284 + n)) / 365);
}

/** Sunset hour angle, degrees: 0 in polar night, 180 in polar day. */
export function sunsetHourAngle(latitude, decl) {
    const x = -Math.tan(latitude * DEG) * Math.tan(decl * DEG);
    if (x >= 1) return 0;
    if (x <= -1) return 180;
    return Math.acos(x) / DEG;
}

/** Daily extraterrestrial irradiation on a horizontal plane on day n, kWh/m²·day (Duffie and Beckman eq. 1.10.3). */
export function extraterrestrialDaily(latitude, n) {
    const d = declination(n) * DEG;
    const phi = latitude * DEG;
    const ws = sunsetHourAngle(latitude, declination(n)) * DEG;
    const e0 = 1 + 0.033 * Math.cos((2 * Math.PI * n) / 365);
    const h = ((24 * 3600 * SOLAR_CONSTANT) / Math.PI) * e0 * (Math.cos(phi) * Math.cos(d) * Math.sin(ws) + ws * Math.sin(phi) * Math.sin(d));
    return Math.max(0, h) / 3.6e6;
}

/**
 * Monthly diffuse fraction Hd/H from the monthly clearness index KT (Erbs, Klein and Duffie 1982),
 * for sunset hour angle ws in degrees. KT is held to the correlation's range, 0.3–0.8.
 */
export function diffuseFraction(KT, ws) {
    const k = Math.min(0.8, Math.max(0.3, KT));
    const f = ws <= 81.4 ? 1.391 - 3.56 * k + 4.189 * k ** 2 - 2.137 * k ** 3 : 1.311 - 3.022 * k + 3.427 * k ** 2 - 1.821 * k ** 3;
    return Math.min(1, Math.max(0, f));
}

/** The sun's direction (east, north, up) at hour angle w (degrees, negative in the morning). */
function sunVector(latitude, decl, w) {
    const phi = latitude * DEG, d = decl * DEG, h = w * DEG;
    return [-Math.cos(d) * Math.sin(h), Math.cos(phi) * Math.sin(d) - Math.sin(phi) * Math.cos(d) * Math.cos(h), Math.sin(phi) * Math.sin(d) + Math.cos(phi) * Math.cos(d) * Math.cos(h)];
}

/** A plane's outward normal (east, north, up) from its tilt and the true bearing it faces. */
function planeNormal(tilt, bearing) {
    const b = tilt * DEG, a = bearing * DEG;
    return [Math.sin(b) * Math.sin(a), Math.sin(b) * Math.cos(a), Math.cos(b)];
}

/**
 * Monthly beam ratio Rb: beam on the plane ÷ beam on the horizontal over the month's average day n,
 * for diffuse fraction fd. The day's beam is spread over the hours as global minus diffuse, with
 * the hourly profiles of Collares-Pereira and Rabl (1979, global) and Liu and Jordan (1960,
 * diffuse), as in Klein and Theilacker (1981); each hour's beam is turned onto the plane by
 * cos θ / cos θz, counting only hours the sun is up and in front of the plane. 0 with no sunrise.
 */
export function beamRatio(latitude, n, tilt, bearing, fd = 0.3, steps = 240) {
    const decl = declination(n);
    const ws = sunsetHourAngle(latitude, decl);
    if (ws <= 0) return 0;
    const a = 0.409 + 0.5016 * Math.sin((ws - 60) * DEG);
    const b = 0.6609 - 0.4767 * Math.sin((ws - 60) * DEG);
    const cws = Math.cos(ws * DEG);
    const nrm = planeNormal(tilt, bearing);
    let onPlane = 0, onHorizontal = 0;
    for (let i = 0; i < steps; i++) {
        const w = -ws + ((i + 0.5) * 2 * ws) / steps;
        const s = sunVector(latitude, decl, w);
        if (s[2] <= 1e-6) continue;
        const cw = Math.cos(w * DEG);
        // Hourly beam ∝ (cos ω − cos ωs) × ((a + b cos ω) − Hd/H): rt·H − rd·Hd, with their common denominator dropped.
        const beam = Math.max(0, (cw - cws) * (a + b * cw - fd));
        onHorizontal += beam;
        // cos θ / cos θz held to 1 / sin 5°: with the sun near the horizon it would otherwise run away.
        onPlane += beam * Math.min(Math.max(0, s[0] * nrm[0] + s[1] * nrm[1] + s[2] * nrm[2]) / s[2], 1 / MIN_SUN);
    }
    return onHorizontal > 0 ? onPlane / onHorizontal : 0;
}

/**
 * Monthly irradiation on a plane, kWh/m², from monthly global horizontal irradiation (kWh/m², the
 * month's total), with an isotropic sky. Returns { monthly[12], annual, beam[12], diffuse[12], ground[12] }.
 */
export function planeIrradiation(horizontalMonthly, latitude, tilt, bearing, { albedo = DEFAULT_ALBEDO } = {}) {
    const cb = Math.cos(tilt * DEG);
    const skyView = (1 + cb) / 2;
    const groundView = (1 - cb) / 2;
    const out = { monthly: [], beam: [], diffuse: [], ground: [], annual: 0 };
    for (let m = 0; m < 12; m++) {
        const H = Math.max(0, horizontalMonthly?.[m] ?? 0);
        const n = AVERAGE_DAYS[m];
        const days = DAYS_IN_MONTH[m];
        const H0 = extraterrestrialDaily(latitude, n) * days;
        const ws = sunsetHourAngle(latitude, declination(n));
        // No sunrise on the average day: whatever arrives is diffuse.
        let fd = H0 > 0 && H > 0 ? diffuseFraction(H / H0, ws) : 1;
        // Beam can't exceed BEAM_CAP of the extraterrestrial. Where the sun barely rises on the
        // average day, H0 is far below what the month's other days receive; the rest counts as diffuse.
        if (H * (1 - fd) > BEAM_CAP * H0) fd = 1 - (BEAM_CAP * H0) / H;
        const Hd = H * fd;
        const Hb = H - Hd;
        const beam = Hb * beamRatio(latitude, n, tilt, bearing, fd);
        const diffuse = Hd * skyView;
        const ground = H * albedo * groundView;
        const total = beam + diffuse + ground;
        out.beam.push(beam);
        out.diffuse.push(diffuse);
        out.ground.push(ground);
        out.monthly.push(total);
        out.annual += total;
    }
    return out;
}

/** The true bearing an equator-facing plane faces: south (180) in the northern hemisphere, north (0) in the southern. */
export function equatorBearing(latitude) {
    return latitude >= 0 ? 180 : 0;
}

/** The equator-facing tilt (whole degrees, 0–90) with the most annual irradiation: { tilt, annual }. */
export function optimalTilt(horizontalMonthly, latitude, options = {}) {
    const bearing = equatorBearing(latitude);
    let best = { tilt: 0, annual: -1 };
    for (let tilt = 0; tilt <= 90; tilt++) {
        const annual = planeIrradiation(horizontalMonthly, latitude, tilt, bearing, options).annual;
        if (annual > best.annual + 1e-9) best = { tilt, annual };
    }
    return best;
}
