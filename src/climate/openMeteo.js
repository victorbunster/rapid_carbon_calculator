// Climate provider on the Open-Meteo Historical Weather API (free plan, no key; runs in the browser,
// so it also works on the static GitHub Pages site). https://open-meteo.com/en/docs/historical-weather-api
//
//   import { climateQuery } from "./climate/climate.js";
//   import { createOpenMeteoClimateService } from "./climate/openMeteo.js";
//   const climate = createOpenMeteoClimateService();
//   const q = climateQuery(location, { period: { start: 2016, end: 2025 } });
//   const dataset = await climate.dataset(q);                 // daily series (cached), see climateStats.js
//   const summary = await climate.summary(q);                 // HDD, CDD, temperatures, rain, sun…
//
// Two requests run in parallel: the daily temperatures from ERA5-Land (0.1°, ≈9 km), and rain,
// radiation, humidity and wind from ERA5 (0.25°), which ERA5-Land's Open-Meteo archive does not
// carry. Where ERA5-Land has no data (small islands, sea) temperatures come from ERA5 too.
// Open-Meteo downscales temperatures to the given elevation (else to its 90 m elevation model).
//
// Free-plan limits are per IP address and weighted: a request costs days/14 × variables/10 calls,
// out of 600 a minute, 5,000 an hour and 10,000 a day. Ten years of the seven variables cost ≈183,
// 1991–2020 ≈550. Datasets are therefore cached in localStorage (a few locations) and in memory.

import { ClimateUnavailableError } from "./climate.js";
import { climateSummary } from "./climateStats.js";

export const ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive";

export const ATTRIBUTION = Object.freeze({
    text: "Weather data by Open-Meteo.com",
    url: "https://open-meteo.com/",
    license: "CC BY 4.0",
    licenseUrl: "https://creativecommons.org/licenses/by/4.0/",
    reanalysis: "ERA5 and ERA5-Land reanalysis, Copernicus Climate Change Service (C3S)",
});

const TEMPERATURE_VARS = { tmean: "temperature_2m_mean", tmax: "temperature_2m_max", tmin: "temperature_2m_min" };
const OTHER_VARS = { precipitation: "precipitation_sum", radiation: "shortwave_radiation_sum", humidity: "relative_humidity_2m_mean", wind: "wind_speed_10m_mean" };
const MODEL_NAMES = { era5_land: "ERA5-Land", era5: "ERA5" };
/** Above this share of missing days ERA5-Land is treated as not covering the site. */
const MAX_MISSING = 0.05;

const CACHE_PREFIX = "rcc.climate.v1:";
const CACHE_ENTRIES = 5;

/** Weighted cost of a request on Open-Meteo's free plan, in API calls. */
export function requestCost(days, variables) {
    return Math.max(1, (days / 14) * (variables / 10));
}

/** Great-circle distance in km. */
export function distanceKm(a, b) {
    const r = Math.PI / 180;
    const dLat = (b.latitude - a.latitude) * r;
    const dLon = (b.longitude - a.longitude) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin(dLon / 2) ** 2;
    return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Query parameters of one archive request. */
export function archiveParams(query, variables, model) {
    const p = new URLSearchParams({
        latitude: query.latitude.toFixed(4),
        longitude: query.longitude.toFixed(4),
        start_date: `${query.period.start}-01-01`,
        end_date: `${query.period.end}-12-31`,
        daily: variables.join(","),
        models: model,
        timezone: "auto",
        wind_speed_unit: "ms",
    });
    if (query.elevation != null) p.set("elevation", String(Math.round(query.elevation)));
    return p;
}

/** The cache key of a query: coordinates to ≈100 m, elevation to the metre, the period. */
export function cacheKey(query) {
    const e = query.elevation == null ? "dem" : Math.round(query.elevation);
    return `${CACHE_PREFIX}${query.latitude.toFixed(3)},${query.longitude.toFixed(3)},${e},${query.period.start}-${query.period.end}`;
}

/** "2016-01-01" plus n days, as "YYYY-MM-DD" (UTC arithmetic: local dates have no time). */
function addDays(date, n) {
    const d = new Date(`${date}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
}

/** A dataset as stored: the dates become the first date (the series is daily and contiguous). */
function pack(dataset) {
    const { time, ...rest } = dataset;
    return JSON.stringify({ ...rest, firstDate: time[0], days: time.length });
}

function unpack(text) {
    const { firstDate, days, ...rest } = JSON.parse(text);
    return { ...rest, time: Array.from({ length: days }, (_, i) => addDays(firstDate, i)) };
}

function missingShare(values) {
    return values.length ? values.filter((v) => v == null).length / values.length : 1;
}

export function createOpenMeteoClimateService({
    baseUrl = ARCHIVE_URL,
    fetchFn = (...a) => globalThis.fetch(...a),
    storage = globalThis.localStorage ?? null,
    now = () => new Date(),
} = {}) {
    const memory = new Map(); // key -> Promise<DailyDataset>

    async function request(query, vars, model, signal) {
        const url = `${baseUrl}?${archiveParams(query, Object.values(vars), model)}`;
        let res;
        try {
            res = await fetchFn(url, { signal, headers: { Accept: "application/json" } });
        } catch (e) {
            if (e.name === "AbortError") throw e;
            throw new ClimateUnavailableError("Open-Meteo could not be reached: check the internet connection", { code: "unreachable" });
        }
        let json = null;
        try {
            json = await res.json();
        } catch (e) {
            if (e.name === "AbortError") throw e;
        }
        if (res.status === 429) {
            throw new ClimateUnavailableError(
                "Open-Meteo's free limit for this network was reached (600 calls a minute, 5,000 an hour, 10,000 a day). Try again in a minute, or choose a shorter period.",
                { code: "rate_limited", status: 429 },
            );
        }
        if (!res.ok || !json || json.error || !json.daily) {
            throw new ClimateUnavailableError(`Open-Meteo: ${json?.reason ?? `HTTP ${res.status}`}`, { code: "provider_error", status: res.status });
        }
        const out = { json, time: json.daily.time, values: {} };
        for (const [k, v] of Object.entries(vars)) out.values[k] = json.daily[v] ?? out.time.map(() => null);
        return out;
    }

    async function fetchDataset(query, signal) {
        const [land, other] = await Promise.all([request(query, TEMPERATURE_VARS, "era5_land", signal), request(query, OTHER_VARS, "era5", signal)]);
        let temps = land;
        let tModel = "era5_land";
        const notes = [];
        if (missingShare(land.values.tmean) > MAX_MISSING) {
            temps = await request(query, TEMPERATURE_VARS, "era5", signal);
            tModel = "era5";
            notes.push("ERA5-Land has no data at this site (sea or a small island): temperatures are from ERA5 (0.25°).");
        }
        // Align the second series on the temperature dates (both use the site's time zone; normally identical).
        const index = new Map(other.time.map((d, i) => [d, i]));
        const aligned = Object.fromEntries(Object.keys(OTHER_VARS).map((k) => [k, temps.time.map((d) => (index.has(d) ? other.values[k][index.get(d)] : null))]));
        const grid = { latitude: temps.json.latitude, longitude: temps.json.longitude, elevation: temps.json.elevation };
        grid.distanceKm = Math.round(distanceKm(query, grid) * 10) / 10;
        return {
            time: temps.time,
            ...temps.values,
            ...aligned,
            meta: {
                source: "Open-Meteo",
                models: { temperature: MODEL_NAMES[tModel], other: MODEL_NAMES.era5 },
                query: { latitude: query.latitude, longitude: query.longitude, elevation: query.elevation },
                grid,
                timezone: temps.json.timezone ?? null,
                period: { ...query.period },
                retrieved: now().toISOString(),
                notes,
            },
        };
    }

    function readCache(key) {
        try {
            const text = storage?.getItem(key);
            return text ? unpack(text) : null;
        } catch {
            return null;
        }
    }

    function writeCache(key, dataset) {
        if (!storage) return;
        const text = pack(dataset);
        const index = (() => {
            try {
                return JSON.parse(storage.getItem(`${CACHE_PREFIX}index`)) ?? [];
            } catch {
                return [];
            }
        })().filter((k) => k !== key);
        index.push(key);
        // Least recently fetched first out, also when the browser's quota is reached.
        while (index.length) {
            while (index.length > CACHE_ENTRIES) storage.removeItem(index.shift());
            try {
                storage.setItem(key, text);
                storage.setItem(`${CACHE_PREFIX}index`, JSON.stringify(index));
                return;
            } catch {
                if (index.length <= 1) return;
                storage.removeItem(index.shift());
            }
        }
    }

    return {
        name: "Open-Meteo",
        attribution: ATTRIBUTION,

        /** The cached dataset of a query, or null; never fetches. */
        cached(query) {
            const key = cacheKey(query);
            return readCache(key);
        },

        /** @returns {Promise<import("./climateStats.js").DailyDataset>} */
        dataset(query, { signal } = {}) {
            const key = cacheKey(query);
            if (memory.has(key)) return memory.get(key);
            const hit = readCache(key);
            if (hit) {
                memory.set(key, Promise.resolve(hit));
                return memory.get(key);
            }
            const p = fetchDataset(query, signal).then((ds) => {
                writeCache(key, ds);
                return ds;
            });
            memory.set(key, p);
            p.catch(() => memory.delete(key));
            return p;
        },

        /** @returns {Promise<import("./climate.js").ClimateSummary>} */
        async summary(query, { signal } = {}) {
            const ds = await this.dataset(query, { signal });
            return climateSummary(ds, { heatingBase: query.heatingBase, coolingBase: query.coolingBase });
        },
    };
}
