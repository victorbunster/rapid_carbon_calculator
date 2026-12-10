// Interface of the climate-data module: the query a provider takes and the summary it returns.
//
// A climate provider takes a site's coordinates and elevation and returns climate parameters
// (heating and cooling degree days, temperatures, rain, sun) for a period of whole years.
// Providers:
//   - src/climate/openMeteo.js: the Open-Meteo Historical Weather API (ERA5 / ERA5-Land), called
//     from the browser. This is the one the app uses (the Site tab's Climate group).
//   - createClimateService() below: a client of GET /api/climate on tools/serve.py, for a future
//     self-hosted ERA5-Land reader (tools/climate.py). Until that exists every request ends in
//     ClimateUnavailableError.
//
//   import { climateQuery, recentPeriod } from "./climate/climate.js";
//   import { createOpenMeteoClimateService } from "./climate/openMeteo.js";
//   const climate = createOpenMeteoClimateService();
//   const summary = await climate.summary(climateQuery(siteLocation(project.site), { period: recentPeriod(10) }));

import { validateCoordinates } from "../location/location.js";

export const DEFAULT_PERIOD = Object.freeze({ start: 1991, end: 2020 });
export const DEFAULT_BASE_C = 18;

/**
 * The last whole year a reanalysis covers on `today`: ERA5 runs about five days behind, so
 * December's data is complete by mid-January.
 */
export function lastCompleteYear(today = new Date()) {
    const y = today.getUTCFullYear();
    return today.getUTCMonth() === 0 && today.getUTCDate() < 15 ? y - 2 : y - 1;
}

/** The last `years` whole years, e.g. { start: 2016, end: 2025 } for 10 years in 2026. */
export function recentPeriod(years = 10, today = new Date()) {
    const end = lastCompleteYear(today);
    return { start: end - years + 1, end };
}

/** The periods the climate panel offers, by id. */
export function periodOptions(today = new Date()) {
    const r10 = recentPeriod(10, today);
    const r20 = recentPeriod(20, today);
    return [
        { id: "recent10", label: `Last 10 years (${r10.start}–${r10.end})`, period: r10 },
        { id: "recent20", label: `Last 20 years (${r20.start}–${r20.end})`, period: r20 },
        { id: "normal1991", label: "1991–2020 climate normal", period: { start: 1991, end: 2020 } },
    ];
}

/**
 * What the climate module needs from a location: coordinates and, when known, elevation.
 * @typedef {Object} ClimateQuery
 * @property {number} latitude           WGS84 decimal degrees
 * @property {number} longitude
 * @property {number|null} elevation     m above sea level, for a lapse-rate correction against the grid cell
 * @property {{start: number, end: number}} period   whole years
 * @property {number} heatingBase        °C, base temperature of HDD
 * @property {number} coolingBase        °C, base temperature of CDD
 */

/**
 * The provider's answer (also tools/climate.py's docstring). Temperatures °C, degree days K·day,
 * precipitation mm, radiation kWh/m² (global horizontal), humidity %, wind m/s. Monthly values are
 * averages over the period's years: a month's total for degree days, rain and radiation, its mean
 * for the others. Fields after `temperature` may be missing from a provider that lacks them.
 * @typedef {Object} ClimateSummary
 * @property {string} source             "Open-Meteo" or "ERA5-Land"
 * @property {{temperature: string, other: string}|null} [models]   reanalysis behind each group of variables
 * @property {{latitude: number, longitude: number, elevation: number|null}} query
 * @property {{latitude: number, longitude: number, elevation: number, distanceKm: number}} grid  the cell used
 * @property {string|null} [timezone]    IANA zone the daily values are aggregated in
 * @property {{start: number, end: number}} period
 * @property {number} [days]
 * @property {{base: number, annual: number, monthly: number[], byYear?: Object<string, number>}} hdd
 * @property {{base: number, annual: number, monthly: number[], byYear?: Object<string, number>}} cdd
 * @property {{annualMean: number, monthlyMean: number[], monthlyMeanMax?: number[], monthlyMeanMin?: number[],
 *             designHeating: number, designCooling: number, recordMin?: number, recordMax?: number}} temperature
 * @property {{annual: number, monthly: number[]}} [precipitation]
 * @property {{annual: number, monthly: number[]}} [radiation]
 * @property {{annualMean: number, monthlyMean: number[]}} [humidity]
 * @property {{annualMean: number, monthlyMean: number[]}} [wind]
 * @property {{code: string, name: string}|null} [climateZone]   Köppen–Geiger
 * @property {string[]} notes
 * @property {string|null} [retrieved]   ISO time the data was fetched
 */

export class ClimateUnavailableError extends Error {
    constructor(message, { code = "climate_not_available", status = 0 } = {}) {
        super(message);
        this.name = "ClimateUnavailableError";
        this.code = code;
        this.status = status;
    }
}

/** A ClimateQuery from a Location (or anything with latitude, longitude and optional elevation). */
export function climateQuery(location, { period = DEFAULT_PERIOD, heatingBase = DEFAULT_BASE_C, coolingBase = DEFAULT_BASE_C } = {}) {
    if (!location) throw new TypeError("climateQuery needs a location");
    const { latitude, longitude } = validateCoordinates(location.latitude, location.longitude);
    const elevation = location.elevation == null || !Number.isFinite(Number(location.elevation)) ? null : Number(location.elevation);
    if (!(Number.isInteger(period.start) && Number.isInteger(period.end) && period.start >= 1950 && period.start <= period.end)) {
        throw new RangeError("The period must be whole years from 1950 (ERA5-Land starts in 1950)");
    }
    return { latitude, longitude, elevation, period: { ...period }, heatingBase, coolingBase };
}

/** Query parameters of GET /api/climate for a ClimateQuery. */
export function climateParams(query) {
    const p = new URLSearchParams({ lat: String(query.latitude), lon: String(query.longitude), start: String(query.period.start), end: String(query.period.end) });
    if (query.elevation != null) p.set("elevation", String(query.elevation));
    if (query.heatingBase === query.coolingBase) p.set("base", String(query.heatingBase));
    return p;
}

/** Client of GET /api/climate. */
export function createClimateService({ baseUrl = "api/climate", fetchFn = (...a) => globalThis.fetch(...a) } = {}) {
    const base = new URL(baseUrl, globalThis.document?.baseURI ?? globalThis.location?.href);
    return {
        /** @param {ClimateQuery} query @returns {Promise<ClimateSummary>} */
        async summary(query, { signal } = {}) {
            const url = new URL(base);
            url.search = climateParams(query).toString();
            let res;
            try {
                res = await fetchFn(url.href, { signal, headers: { Accept: "application/json" } });
            } catch (e) {
                if (e.name === "AbortError") throw e;
                throw new ClimateUnavailableError("The climate service could not be reached", { code: "unreachable" });
            }
            const json = (res.headers.get("Content-Type") ?? "").includes("json") ? await res.json() : null;
            if (res.ok && json) return json;
            if (!json) throw new ClimateUnavailableError("Climate data needs the app's server: run python tools/serve.py", { code: "no_service", status: res.status });
            throw new ClimateUnavailableError(json.message ?? `HTTP ${res.status}`, { code: json.error, status: res.status });
        },
    };
}
