// Climate statistics (degree days, climatology, Köppen) and the Open-Meteo connector, with a fake fetch.

import { ClimateUnavailableError, climateQuery, lastCompleteYear, periodOptions, recentPeriod } from "../../src/climate/climate.js";
import { normaliseSettings, summaryMatches } from "../../src/climate/climatePanel.js";
import { climateSummary, degreeDays, koppen, percentile } from "../../src/climate/climateStats.js";
import { archiveParams, cacheKey, createOpenMeteoClimateService, distanceKm, requestCost } from "../../src/climate/openMeteo.js";
import { assert, describe, test } from "./harness.js";

/** Daily dates from start to end (inclusive), "YYYY-MM-DD". */
function dates(start, end) {
    const out = [];
    for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10));
    return out;
}

/** A dataset whose daily mean is `tOf(date)`. */
function synthetic(start, end, tOf, extra = {}) {
    const time = dates(start, end);
    const tmean = time.map(tOf);
    return { time, tmean, tmax: tmean.map((t) => t + 5), tmin: tmean.map((t) => t - 5), precipitation: time.map(() => 2), radiation: time.map(() => 18), humidity: time.map(() => 70), wind: time.map(() => 3), meta: { source: "test", ...extra } };
}

describe("degree days", () => {
    test("a constant temperature gives base − T per day", () => {
        const ds = synthetic("2019-01-01", "2020-12-31", () => 10);
        const h = degreeDays(ds, { base: 18, kind: "heating" });
        // 731 days over 2 years: 8 K × 365.5 days a year.
        assert.equal(h.annual, 2924);
        assert.equal(h.monthly[0], 248); // 31 days × 8
        assert.equal(h.monthly[1], 228); // (28 + 29) / 2 × 8
        assert.deepEqual(h.byYear, { 2019: 2920, 2020: 2928 });
        assert.equal(degreeDays(ds, { base: 18, kind: "cooling" }).annual, 0);
        assert.equal(degreeDays(ds, { base: 6, kind: "cooling" }).annual, 1462);
    });

    test("heating and cooling split at the base, per day", () => {
        // Alternating 16 and 22 °C: base 18 → 2 K heating on half the days, 4 K cooling on the other half.
        const ds = synthetic("2021-01-01", "2021-12-31", (d) => (Number(d.slice(8, 10)) % 2 ? 16 : 22));
        const h = degreeDays(ds, { base: 18, kind: "heating" });
        const c = degreeDays(ds, { base: 18, kind: "cooling" });
        const odd = ds.tmean.filter((t) => t === 16).length;
        assert.equal(h.annual, odd * 2);
        assert.equal(c.annual, (365 - odd) * 4);
    });

    test("missing days are scaled to full months, and a gappy year leaves byYear", () => {
        const ds = synthetic("2019-01-01", "2020-12-31", () => 8);
        for (let i = 0; i < 40; i++) ds.tmean[i] = null; // most of January 2019 and some of February
        const h = degreeDays(ds, { base: 18, kind: "heating" });
        assert.equal(h.annual, 3655);
        assert.deepEqual(Object.keys(h.byYear), ["2020"]);
        const s = climateSummary(ds);
        assert.ok(s.notes.some((n) => n.includes("40 of 731 days")));
    });

    test("bases are validated", () => {
        assert.throws(() => degreeDays(synthetic("2020-01-01", "2020-01-31", () => 0), { base: "x" }), RangeError);
        assert.throws(() => degreeDays(synthetic("2020-01-01", "2020-01-31", () => 0), { base: 18, kind: "x" }), RangeError);
    });
});

describe("climate summary", () => {
    test("monthly climatology, totals, design temperatures", () => {
        // Southern-hemisphere style seasonal cycle: warm January, cold July.
        const ds = synthetic("2016-01-01", "2025-12-31", (d) => 15 + 6 * Math.cos(((Number(d.slice(5, 7)) - 1) / 12) * 2 * Math.PI), { grid: { latitude: -37.8, longitude: 145 } });
        const s = climateSummary(ds, { heatingBase: 18, coolingBase: 18 });
        assert.equal(s.temperature.monthlyMean[0], 21);
        assert.equal(s.temperature.monthlyMean[6], 9);
        assert.equal(s.temperature.monthlyMeanMax[0], 26);
        assert.equal(s.temperature.annualMean, 15);
        assert.equal(s.precipitation.annual, 731); // 2 mm × 365.25 days
        assert.equal(s.radiation.monthly[0], 155); // 18 MJ/m² ÷ 3.6 × 31
        assert.equal(s.humidity.annualMean, 70);
        assert.equal(s.wind.annualMean, 3);
        assert.equal(s.temperature.designHeating, 4);
        assert.equal(s.temperature.designCooling, 26);
        assert.equal(s.hdd.base, 18);
        assert.equal(s.cdd.annual, s.cdd.monthly.reduce((a, b) => a + b, 0));
        assert.deepEqual(s.period, { start: 2016, end: 2025 });
        assert.equal(Object.keys(s.hdd.byYear).length, 10);
    });

    test("percentile interpolates", () => {
        assert.equal(percentile([4, 1, 3, 2, null], 50), 2.5);
        assert.equal(percentile([1, 2, 3], 0), 1);
        assert.equal(percentile([1, 2, 3], 100), 3);
        assert.equal(percentile([null], 50), null);
    });
});

describe("Köppen–Geiger", () => {
    const cases = [
        // [place, latitude, monthly T, monthly P, expected]
        ["Melbourne", -37.8, [20.6, 20.8, 19.1, 16.4, 13.7, 11.3, 10.7, 11.6, 13.1, 14.8, 16.9, 18.8], [44, 49, 41, 56, 54, 49, 47, 50, 58, 60, 63, 58], "Cfb"],
        ["Singapore", 1.3, [26.5, 27.1, 27.5, 27.9, 28.3, 28.3, 27.9, 27.9, 27.6, 27.6, 27.0, 26.4], [234, 115, 170, 166, 171, 132, 159, 177, 165, 159, 252, 314], "Af"],
        ["Phoenix", 33.4, [13.6, 15.4, 18.6, 22.6, 27.6, 32.7, 34.8, 34.3, 31.7, 25.4, 18.3, 13.1], [23, 23, 25, 7, 3, 1, 27, 25, 17, 15, 17, 23], "BWh"],
        ["Rome", 41.9, [8.0, 8.6, 11.0, 13.6, 17.9, 21.9, 24.8, 25.0, 21.3, 17.0, 12.3, 8.8], [67, 73, 58, 81, 53, 34, 19, 37, 73, 113, 115, 81], "Csa"],
        ["Moscow", 55.8, [-6.5, -6.7, -1.0, 6.7, 13.2, 17.0, 19.2, 17.0, 11.3, 5.6, -0.5, -4.4], [53, 44, 39, 37, 61, 78, 84, 78, 66, 70, 52, 51], "Dfb"],
        ["Ny-Ålesund", 78.9, [-14, -15, -15, -11, -3, 2, 5, 4, 0, -5, -9, -12], [30, 30, 30, 20, 15, 15, 25, 30, 30, 25, 25, 30], "ET"],
    ];
    for (const [place, lat, T, P, code] of cases) {
        test(`${place} is ${code}`, () => assert.equal(koppen(T, P, lat).code, code));
    }
    test("needs twelve finite months", () => {
        assert.equal(koppen([1, 2], [1, 2], 0), null);
        assert.equal(koppen(new Array(12).fill(null), new Array(12).fill(1), 0), null);
    });
});

describe("periods", () => {
    test("the last whole year allows for ERA5's lag", () => {
        assert.equal(lastCompleteYear(new Date("2026-12-10T00:00:00Z")), 2025);
        assert.equal(lastCompleteYear(new Date("2026-01-05T00:00:00Z")), 2024);
        assert.equal(lastCompleteYear(new Date("2026-01-20T00:00:00Z")), 2025);
        assert.deepEqual(recentPeriod(10, new Date("2026-12-10T00:00:00Z")), { start: 2016, end: 2025 });
        assert.deepEqual(periodOptions(new Date("2026-12-10T00:00:00Z")).map((o) => o.id), ["recent10", "recent20", "normal1991"]);
    });

    test("panel settings are normalised and stored summaries matched", () => {
        assert.deepEqual(normaliseSettings({ periodId: "nope", heatingBase: "15.5", coolingBase: 99 }), { periodId: "recent10", heatingBase: 15.5, coolingBase: 35 });
        assert.deepEqual(normaliseSettings(null), { periodId: "recent10", heatingBase: 18, coolingBase: 18 });
        const q = climateQuery({ latitude: -37.8, longitude: 145, elevation: 20 }, { period: { start: 2016, end: 2025 }, heatingBase: 18, coolingBase: 22 });
        const s = { query: { latitude: -37.8, longitude: 145, elevation: 20 }, period: { start: 2016, end: 2025 }, hdd: { base: 18 }, cdd: { base: 22 } };
        assert.ok(summaryMatches(s, q));
        assert.ok(!summaryMatches({ ...s, cdd: { base: 18 } }, q));
        assert.ok(!summaryMatches({ ...s, query: { ...s.query, elevation: null } }, q));
        assert.ok(!summaryMatches(null, q));
    });
});

// ---------- Open-Meteo connector ----------

const SITE = { latitude: -37.8136, longitude: 144.9631, elevation: 31 };
const Q = climateQuery(SITE, { period: { start: 2020, end: 2021 } });

/** An Open-Meteo archive answer for the requested variables and model. */
function archiveAnswer(url, { nullTemps = false } = {}) {
    const u = new URL(url);
    const time = dates(u.searchParams.get("start_date"), u.searchParams.get("end_date"));
    const daily = { time };
    const model = u.searchParams.get("models");
    for (const v of u.searchParams.get("daily").split(",")) {
        daily[v] = time.map((d, i) => {
            if (nullTemps && model === "era5_land" && v.startsWith("temperature")) return null;
            if (v === "temperature_2m_mean") return model === "era5" ? 11 : 10;
            if (v === "temperature_2m_max") return 15;
            if (v === "temperature_2m_min") return 5;
            if (v === "precipitation_sum") return i % 2 ? 0 : 3;
            if (v === "shortwave_radiation_sum") return 14.4;
            if (v === "relative_humidity_2m_mean") return 65;
            return 4;
        });
    }
    return { latitude: -37.8, longitude: 145.0, elevation: 19, timezone: "Australia/Sydney", daily };
}

function fakeArchive(options = {}) {
    const calls = [];
    const fn = async (url, init) => {
        calls.push(url);
        if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
        if (options.status) return new Response(JSON.stringify({ error: true, reason: options.reason ?? "nope" }), { status: options.status, headers: { "Content-Type": "application/json" } });
        return new Response(JSON.stringify(archiveAnswer(url, options)), { status: 200, headers: { "Content-Type": "application/json" } });
    };
    fn.calls = calls;
    return fn;
}

function memoryStorage() {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), map: m };
}

describe("Open-Meteo connector", () => {
    test("request parameters and cost", () => {
        const p = archiveParams(Q, ["temperature_2m_mean"], "era5_land");
        assert.equal(p.get("latitude"), "-37.8136");
        assert.equal(p.get("start_date"), "2020-01-01");
        assert.equal(p.get("end_date"), "2021-12-31");
        assert.equal(p.get("models"), "era5_land");
        assert.equal(p.get("elevation"), "31");
        assert.equal(p.get("wind_speed_unit"), "ms");
        assert.equal(archiveParams(climateQuery({ latitude: 1, longitude: 2 }), ["x"], "era5").has("elevation"), false);
        assert.equal(Math.round(requestCost(3653, 7)), 183);
        assert.equal(requestCost(3, 1), 1);
        assert.equal(cacheKey(Q), "rcc.climate.v1:-37.814,144.963,31,2020-2021");
        assert.ok(Math.abs(distanceKm({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 }) - 111.2) < 0.1);
    });

    test("two requests, merged into one dataset and summary", async () => {
        const f = fakeArchive();
        const svc = createOpenMeteoClimateService({ fetchFn: f, storage: memoryStorage(), now: () => new Date("2026-12-10T00:00:00Z") });
        const s = await svc.summary(Q);
        assert.equal(f.calls.length, 2);
        assert.ok(f.calls.some((u) => u.includes("models=era5_land") && u.includes("temperature_2m_mean")));
        assert.ok(f.calls.some((u) => u.includes("models=era5&") && u.includes("precipitation_sum")));
        assert.equal(s.source, "Open-Meteo");
        assert.deepEqual(s.models, { temperature: "ERA5-Land", other: "ERA5" });
        assert.equal(s.hdd.annual, 2924); // 8 K × 365.5
        assert.equal(s.temperature.annualMean, 10);
        assert.equal(s.precipitation.annual, 549); // 3 mm on 366 of 731 days, over 2 years
        assert.equal(s.radiation.annual, 1462); // 4 kWh/m² × 365.5
        assert.equal(s.grid.elevation, 19);
        assert.ok(s.grid.distanceKm > 0 && s.grid.distanceKm < 5);
        assert.equal(s.timezone, "Australia/Sydney");
        assert.equal(s.retrieved, "2026-12-10T00:00:00.000Z");
    });

    test("falls back to ERA5 temperatures where ERA5-Land has none", async () => {
        const f = fakeArchive({ nullTemps: true });
        const svc = createOpenMeteoClimateService({ fetchFn: f, storage: null });
        const s = await svc.summary(Q);
        assert.equal(f.calls.length, 3);
        assert.equal(s.models.temperature, "ERA5");
        assert.equal(s.temperature.annualMean, 11);
        assert.ok(s.notes[0].includes("ERA5-Land has no data"));
    });

    test("datasets are cached: other bases and a new session need no request", async () => {
        const storage = memoryStorage();
        const f = fakeArchive();
        const svc = createOpenMeteoClimateService({ fetchFn: f, storage });
        await svc.summary(Q);
        const s2 = await svc.summary({ ...Q, heatingBase: 16 });
        assert.equal(s2.hdd.annual, 2193);
        assert.equal(f.calls.length, 2);
        const again = createOpenMeteoClimateService({ fetchFn: f, storage });
        assert.equal(again.cached(Q).time.length, 731);
        assert.equal(again.cached(Q).time[730], "2021-12-31");
        assert.equal((await again.summary(Q)).hdd.annual, 2924);
        assert.equal(f.calls.length, 2);
    });

    test("the cache keeps the five most recent locations", async () => {
        const storage = memoryStorage();
        const svc = createOpenMeteoClimateService({ fetchFn: fakeArchive(), storage });
        for (let i = 0; i < 7; i++) await svc.dataset(climateQuery({ latitude: i, longitude: i }, { period: { start: 2020, end: 2020 } }));
        const index = JSON.parse(storage.getItem("rcc.climate.v1:index"));
        assert.equal(index.length, 5);
        assert.ok(index[0].includes("2.000,2.000"));
        assert.equal([...storage.map.keys()].filter((k) => k !== "rcc.climate.v1:index").length, 5);
    });

    test("rate limits and errors become ClimateUnavailableError", async () => {
        const limited = createOpenMeteoClimateService({ fetchFn: fakeArchive({ status: 429, reason: "Minutely API request limit exceeded" }), storage: null });
        const e = await assert.rejects(limited.summary(Q), ClimateUnavailableError);
        assert.equal(e.code, "rate_limited");
        const bad = createOpenMeteoClimateService({ fetchFn: fakeArchive({ status: 400, reason: "Parameter 'end_date' is out of allowed range" }), storage: null });
        const b = await assert.rejects(bad.summary(Q), ClimateUnavailableError);
        assert.equal(b.code, "provider_error");
        assert.ok(b.message.includes("end_date"));
        const offline = createOpenMeteoClimateService({ fetchFn: async () => { throw new TypeError("Failed to fetch"); }, storage: null });
        assert.equal((await assert.rejects(offline.summary(Q), ClimateUnavailableError)).code, "unreachable");
    });

    test("a failed request is not cached", async () => {
        let fail = true;
        const ok = fakeArchive();
        const svc = createOpenMeteoClimateService({ fetchFn: (u, i) => (fail ? Promise.reject(new TypeError("offline")) : ok(u, i)), storage: null });
        await assert.rejects(svc.summary(Q), ClimateUnavailableError);
        fail = false;
        assert.equal((await svc.summary(Q)).hdd.annual, 2924);
    });
});
