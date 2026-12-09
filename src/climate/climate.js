// Interface of the climate-data module (the data side is not implemented yet).
//
// A climate provider takes a site's coordinates and elevation and returns climate parameters
// (heating and cooling degree days, temperatures) from a self-hosted ERA5-Land dataset. The
// server side is tools/climate.py, behind GET /api/climate (see tools/serve.py). Until it is
// implemented every request ends in ClimateUnavailableError, which callers should show as
// "no climate data yet" rather than as a failure.
//
//   import { climateQuery, createClimateService } from "./climate/climate.js";
//   const climate = createClimateService();
//   const summary = await climate.summary(climateQuery(siteLocation(project.site)));

import { validateCoordinates } from "../location/location.js";

export const DEFAULT_PERIOD = Object.freeze({ start: 1991, end: 2020 });
export const DEFAULT_BASE_C = 18;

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
 * The provider's answer (also tools/climate.py's docstring). Degree days are K·day.
 * @typedef {Object} ClimateSummary
 * @property {"ERA5-Land"} source
 * @property {{latitude: number, longitude: number, elevation: number|null}} query
 * @property {{latitude: number, longitude: number, elevation: number, distanceKm: number}} grid  the cell used
 * @property {{start: number, end: number}} period
 * @property {{base: number, annual: number, monthly: number[]}} hdd
 * @property {{base: number, annual: number, monthly: number[]}} cdd
 * @property {{annualMean: number, monthlyMean: number[], designHeating: number, designCooling: number}} temperature
 * @property {string[]} notes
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
