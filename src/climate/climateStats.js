// Climate statistics from a daily weather series: heating and cooling degree days, monthly
// climatology, design temperatures and the Köppen–Geiger class. Pure functions, no DOM, no network.
//
// A DailyDataset is what a provider (src/climate/openMeteo.js) returns: one entry per day, any
// value may be null (missing).
//
//   import { climateSummary, degreeDays } from "./climate/climateStats.js";
//   const summary = climateSummary(dataset, { heatingBase: 18, coolingBase: 18 });
//   const hdd15 = degreeDays(dataset, { base: 15.5, kind: "heating" }); // another balance point

/**
 * @typedef {Object} DailyDataset
 * @property {string[]} time            local dates, "YYYY-MM-DD"
 * @property {(number|null)[]} tmean    daily mean 2 m air temperature, °C (mean of the 24 hourly values)
 * @property {(number|null)[]} tmax     °C
 * @property {(number|null)[]} tmin     °C
 * @property {(number|null)[]} [precipitation]  mm/day
 * @property {(number|null)[]} [radiation]      global horizontal shortwave, MJ/m²/day
 * @property {(number|null)[]} [humidity]       daily mean relative humidity, %
 * @property {(number|null)[]} [wind]           daily mean 10 m wind speed, m/s
 * @property {Object} meta              provider details, copied into the summary (source, grid, period…)
 */

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const num = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, d = 1) => (num(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
const monthIndex = (date) => Number(date.slice(5, 7)) - 1;
const yearOf = (date) => Number(date.slice(0, 4));

/**
 * Per-month totals of `valueOf(day)` averaged over the years, scaled up for missing days:
 * month m gets  Σ value / valid days × calendar days of m in the period / years.
 * Returns { monthly: [12], years, validDays, missingDays }. With mean: true, the monthly mean instead of the total.
 */
function monthlyClimatology(time, values, { mean = false } = {}) {
    const sum = new Array(12).fill(0);
    const valid = new Array(12).fill(0);
    const calendar = new Array(12).fill(0);
    const years = new Set();
    for (let i = 0; i < time.length; i++) {
        const m = monthIndex(time[i]);
        calendar[m]++;
        years.add(yearOf(time[i]));
        if (num(values[i])) {
            sum[m] += values[i];
            valid[m]++;
        }
    }
    const nYears = years.size || 1;
    const monthly = sum.map((s, m) => {
        if (!valid[m]) return null;
        return mean ? s / valid[m] : (s / valid[m]) * (calendar[m] / nYears);
    });
    const validDays = valid.reduce((a, b) => a + b, 0);
    return { monthly, years: nYears, validDays, missingDays: time.length - validDays };
}

/** Daily degree-day values: heating max(0, base − T), cooling max(0, T − base). */
function dailyDegreeDays(tmean, base, kind) {
    return tmean.map((t) => (num(t) ? Math.max(0, kind === "heating" ? base - t : t - base) : null));
}

/**
 * Heating or cooling degree days (K·day) by the daily-mean method (as in EN ISO 15927-6):
 * each day contributes max(0, base − Tmean) for heating, max(0, Tmean − base) for cooling.
 * @returns {{base: number, annual: number, monthly: number[], byYear: Object<string, number>}}
 */
export function degreeDays(dataset, { base, kind = "heating" }) {
    if (!num(base)) throw new RangeError("The degree-day base temperature must be a number");
    if (kind !== "heating" && kind !== "cooling") throw new RangeError(`Unknown degree-day kind ${kind}`);
    const dd = dailyDegreeDays(dataset.tmean, base, kind);
    const { monthly } = monthlyClimatology(dataset.time, dd);
    // Whole years only: a year with more than 5 % of its days missing is left out of byYear.
    const perYear = new Map();
    dataset.time.forEach((date, i) => {
        const y = yearOf(date);
        const e = perYear.get(y) ?? { sum: 0, valid: 0, days: 0 };
        e.days++;
        if (dd[i] != null) {
            e.sum += dd[i];
            e.valid++;
        }
        perYear.set(y, e);
    });
    const byYear = {};
    for (const [y, e] of perYear) if (e.days >= 365 && e.valid >= 0.95 * e.days) byYear[y] = round((e.sum / e.valid) * e.days, 0);
    return { base, annual: round(monthly.reduce((a, b) => a + (b ?? 0), 0), 0), monthly: monthly.map((v) => round(v, 0)), byYear };
}

/** The p-th percentile (0–100) of the finite values, by linear interpolation. */
export function percentile(values, p) {
    const v = values.filter(num).sort((a, b) => a - b);
    if (!v.length) return null;
    const k = ((v.length - 1) * p) / 100;
    const lo = Math.floor(k);
    const hi = Math.ceil(k);
    return v[lo] + (v[hi] - v[lo]) * (k - lo);
}

const KOPPEN_NAMES = {
    Af: "Tropical rainforest",
    Am: "Tropical monsoon",
    Aw: "Tropical savanna",
    BWh: "Hot desert",
    BWk: "Cold desert",
    BSh: "Hot semi-arid",
    BSk: "Cold semi-arid",
    Csa: "Hot-summer Mediterranean",
    Csb: "Warm-summer Mediterranean",
    Csc: "Cold-summer Mediterranean",
    Cwa: "Monsoon-influenced humid subtropical",
    Cwb: "Subtropical highland",
    Cwc: "Cold subtropical highland",
    Cfa: "Humid subtropical",
    Cfb: "Temperate oceanic",
    Cfc: "Subpolar oceanic",
    Dsa: "Hot-summer continental, dry summer",
    Dsb: "Warm-summer continental, dry summer",
    Dsc: "Subarctic, dry summer",
    Dsd: "Extremely cold subarctic, dry summer",
    Dwa: "Monsoon-influenced hot-summer continental",
    Dwb: "Monsoon-influenced warm-summer continental",
    Dwc: "Monsoon-influenced subarctic",
    Dwd: "Monsoon-influenced extremely cold subarctic",
    Dfa: "Hot-summer humid continental",
    Dfb: "Warm-summer humid continental",
    Dfc: "Subarctic",
    Dfd: "Extremely cold subarctic",
    ET: "Tundra",
    EF: "Ice cap",
};

/**
 * Köppen–Geiger class from monthly mean temperature (°C) and precipitation (mm), with the
 * thresholds of Peel et al. (2007) and Beck et al. (2018): C/D split at 0 °C, E checked first.
 * Summer is April–September in the northern hemisphere, October–March in the southern.
 * @returns {{code: string, name: string}|null}
 */
export function koppen(monthlyTemp, monthlyPrecip, latitude) {
    if (monthlyTemp?.length !== 12 || monthlyPrecip?.length !== 12 || !monthlyTemp.every(num) || !monthlyPrecip.every(num)) return null;
    const T = monthlyTemp;
    const P = monthlyPrecip;
    const MAT = T.reduce((a, b) => a + b, 0) / 12;
    const MAP = P.reduce((a, b) => a + b, 0);
    const Thot = Math.max(...T);
    const Tcold = Math.min(...T);
    const Pdry = Math.min(...P);
    const summerMonths = latitude >= 0 ? [3, 4, 5, 6, 7, 8] : [9, 10, 11, 0, 1, 2];
    const isSummer = (m) => summerMonths.includes(m);
    const Ps = P.filter((_, m) => isSummer(m));
    const Pw = P.filter((_, m) => !isSummer(m));
    const Psum = Ps.reduce((a, b) => a + b, 0);
    const Pwin = Pw.reduce((a, b) => a + b, 0);
    const [Psdry, Pswet, Pwdry, Pwwet] = [Math.min(...Ps), Math.max(...Ps), Math.min(...Pw), Math.max(...Pw)];

    let code;
    const Pth = Pwin >= 0.7 * MAP ? 2 * MAT : Psum >= 0.7 * MAP ? 2 * MAT + 28 : 2 * MAT + 14;
    if (Thot <= 10) code = Thot > 0 ? "ET" : "EF";
    else if (MAP < 10 * Pth) code = (MAP < 5 * Pth ? "BW" : "BS") + (MAT >= 18 ? "h" : "k");
    else if (Tcold >= 18) code = Pdry >= 60 ? "Af" : Pdry >= 100 - MAP / 25 ? "Am" : "Aw";
    else {
        const group = Tcold > 0 ? "C" : "D";
        const season = Psdry < 40 && Psdry < Pwwet / 3 ? "s" : Pwdry < Pswet / 10 ? "w" : "f";
        const warmMonths = T.filter((t) => t >= 10).length;
        const heat = Thot >= 22 ? "a" : warmMonths >= 4 ? "b" : group === "D" && Tcold <= -38 ? "d" : "c";
        code = group + season + heat;
    }
    return { code, name: KOPPEN_NAMES[code] ?? code };
}

/**
 * Everything the climate panel shows, from a DailyDataset. Temperatures °C, degree days K·day,
 * precipitation mm, radiation kWh/m², humidity %, wind m/s.
 * @returns {import("./climate.js").ClimateSummary}
 */
export function climateSummary(dataset, { heatingBase = 18, coolingBase = 18 } = {}) {
    const { time } = dataset;
    if (!time?.length) throw new RangeError("The dataset has no days");
    const mean = (k) => monthlyClimatology(time, dataset[k] ?? [], { mean: true });
    const total = (k, scale = 1) => monthlyClimatology(time, (dataset[k] ?? []).map((v) => (num(v) ? v * scale : null)));
    const tmean = mean("tmean");
    const tmax = mean("tmax");
    const tmin = mean("tmin");
    const precip = total("precipitation");
    const rad = total("radiation", 1 / 3.6); // MJ/m² → kWh/m²
    const rh = mean("humidity");
    const wind = mean("wind");

    const avg = (arr) => (arr.every(num) ? arr.reduce((a, b) => a + b, 0) / arr.length : null);
    const sum = (arr) => (arr.every(num) ? arr.reduce((a, b) => a + b, 0) : null);
    const monthly = (arr, d = 1) => arr.map((v) => round(v, d));
    const meta = dataset.meta ?? {};
    const notes = [...(meta.notes ?? [])];
    if (tmean.missingDays > 0) notes.push(`${tmean.missingDays} of ${time.length} days have no temperature; monthly values are scaled to full months.`);

    const finiteMin = (arr) => arr.reduce((m, v) => (num(v) && v < m ? v : m), Infinity);
    const finiteMax = (arr) => arr.reduce((m, v) => (num(v) && v > m ? v : m), -Infinity);
    const monthlyT = monthly(tmean.monthly);
    const monthlyP = monthly(precip.monthly, 0);

    return {
        source: meta.source ?? "unknown",
        models: meta.models ?? null,
        query: meta.query ?? null,
        grid: meta.grid ?? null,
        timezone: meta.timezone ?? null,
        period: meta.period ?? { start: yearOf(time[0]), end: yearOf(time[time.length - 1]) },
        days: time.length,
        hdd: degreeDays(dataset, { base: heatingBase, kind: "heating" }),
        cdd: degreeDays(dataset, { base: coolingBase, kind: "cooling" }),
        temperature: {
            annualMean: round(avg(tmean.monthly)),
            monthlyMean: monthlyT,
            monthlyMeanMax: monthly(tmax.monthly),
            monthlyMeanMin: monthly(tmin.monthly),
            // From daily extremes: 0.4 % of days have a minimum below designHeating, 0.4 % a maximum above designCooling.
            designHeating: round(percentile(dataset.tmin, 0.4)),
            designCooling: round(percentile(dataset.tmax, 99.6)),
            recordMin: round(finiteMin(dataset.tmin)),
            recordMax: round(finiteMax(dataset.tmax)),
        },
        precipitation: { annual: round(sum(precip.monthly), 0), monthly: monthlyP },
        radiation: { annual: round(sum(rad.monthly), 0), monthly: monthly(rad.monthly, 0) },
        humidity: { annualMean: round(avg(rh.monthly), 0), monthlyMean: monthly(rh.monthly, 0) },
        wind: { annualMean: round(avg(wind.monthly)), monthlyMean: monthly(wind.monthly) },
        climateZone: koppen(tmean.monthly, precip.monthly, meta.grid?.latitude ?? meta.query?.latitude ?? 0),
        notes,
        retrieved: meta.retrieved ?? null,
    };
}
