// The location API client, the climate interface and the map style, with a fake fetch.

import { climateParams, climateQuery, ClimateUnavailableError, createClimateService, DEFAULT_PERIOD } from "../../src/climate/climate.js";
import { createLocationService, LocationServiceError } from "../../src/location/locationService.js";
import { FONT, LAYERS, naturalEarthStyle } from "../../src/location/mapStyle.js";
import { assert, describe, test } from "./harness.js";

const BASE = "http://example.test/app/api/location/";

/** A fetch that answers from `routes` (pathname + search → [status, body, contentType]) and records calls. */
function fakeFetch(routes) {
    const calls = [];
    const fn = async (url, init) => {
        calls.push(url);
        if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
        const u = new URL(url);
        const hit = routes[u.pathname + u.search] ?? routes[u.pathname] ?? [404, "<html>Not found</html>", "text/html"];
        const [status, body, type = "application/json; charset=utf-8"] = typeof hit === "function" ? hit(u) : hit;
        return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "Content-Type": type } });
    };
    fn.calls = calls;
    return fn;
}

const PLACE = { id: "geonames:1", geonameId: 1, name: "Richmond", countryCode: "AU", country: "Australia", admin1: "Victoria", latitude: -37.8182, longitude: 145.0018, elevation: 20, elevationSource: "dem", source: "geonames" };

describe("location service", () => {
    test("search sends the query and returns Locations", async () => {
        const f = fakeFetch({ "/app/api/location/search": (u) => [200, { query: u.searchParams.get("q"), results: [{ ...PLACE, matchedName: "Ричмонд" }] }] });
        const svc = createLocationService({ baseUrl: BASE, fetchFn: f });
        const res = await svc.search("  richmond, vic ", { limit: 5, country: "AU" });
        const u = new URL(f.calls[0]);
        assert.equal(u.searchParams.get("q"), "richmond, vic");
        assert.equal(u.searchParams.get("limit"), "5");
        assert.equal(u.searchParams.get("country"), "AU");
        assert.equal(res.length, 1);
        assert.equal(res[0].label, "Richmond, Victoria, Australia");
        assert.equal(res[0].matchedName, "Ричмонд");
    });

    test("search skips queries shorter than two characters", async () => {
        const f = fakeFetch({});
        const svc = createLocationService({ baseUrl: BASE, fetchFn: f });
        assert.deepEqual(await svc.search("r"), []);
        assert.deepEqual(await svc.search("  "), []);
        assert.equal(f.calls.length, 0);
    });

    test("a static server (HTML 404) means no service", async () => {
        const svc = createLocationService({ baseUrl: BASE, fetchFn: fakeFetch({}) });
        const e = await assert.rejects(svc.search("paris"), LocationServiceError);
        assert.equal(e.code, "no_service");
        const s = await svc.status();
        assert.equal(s.available, false);
    });

    test("API errors carry their code", async () => {
        const svc = createLocationService({ baseUrl: BASE, fetchFn: fakeFetch({ "/app/api/location/search": [503, { error: "no_place_database", message: "not installed" }] }) });
        const e = await assert.rejects(svc.search("paris"), LocationServiceError);
        assert.equal(e.code, "no_place_database");
        assert.equal(e.status, 503);
    });

    test("a network failure is reported as unreachable; an abort stays an abort", async () => {
        const svc = createLocationService({ baseUrl: BASE, fetchFn: async () => { throw new TypeError("Failed to fetch"); } });
        assert.equal((await assert.rejects(svc.search("paris"), LocationServiceError)).code, "unreachable");
        const ok = createLocationService({ baseUrl: BASE, fetchFn: fakeFetch({}) });
        const ctl = new AbortController();
        ctl.abort();
        const e = await assert.rejects(ok.search("paris", { signal: ctl.signal }));
        assert.equal(e.name, "AbortError");
    });

    test("nearest validates, wraps and returns the distance, or null", async () => {
        const f = fakeFetch({
            "/app/api/location/nearest": (u) => (u.searchParams.get("lat") === "0" ? [404, { error: "not_found", message: "none" }] : [200, { ...PLACE, distanceKm: 1.25 }]),
        });
        const svc = createLocationService({ baseUrl: BASE, fetchFn: f });
        const near = await svc.nearest(-37.8, 505);
        assert.equal(new URL(f.calls[0]).searchParams.get("lon"), "145");
        assert.equal(near.name, "Richmond");
        assert.equal(near.distanceKm, 1.25);
        assert.equal(await svc.nearest(0, 0), null);
        await assert.rejects(svc.nearest(99, 0), RangeError);
    });

    test("get accepts both id forms; status is fetched once", async () => {
        const f = fakeFetch({ "/app/api/location/place/1": [200, PLACE], "/app/api/location/status": [200, { available: true, places: 3 }] });
        const svc = createLocationService({ baseUrl: BASE, fetchFn: f });
        assert.equal((await svc.get("geonames:1")).name, "Richmond");
        assert.equal((await svc.get(1)).name, "Richmond");
        await svc.status();
        await svc.status();
        assert.equal(f.calls.filter((c) => c.endsWith("/status")).length, 1);
    });
});

describe("climate interface", () => {
    test("climateQuery takes coordinates and elevation from a Location", () => {
        const q = climateQuery({ ...PLACE, longitude: 505.0018 });
        assert.deepEqual(q, { latitude: -37.8182, longitude: 145.0018, elevation: 20, period: { ...DEFAULT_PERIOD }, heatingBase: 18, coolingBase: 18 });
        assert.equal(climateQuery({ latitude: 1, longitude: 2 }).elevation, null);
        assert.equal(climateQuery({ latitude: 1, longitude: 2, elevation: "x" }).elevation, null);
        assert.equal(climateQuery({ latitude: 1, longitude: 2, elevation: 0 }).elevation, 0);
    });

    test("climateQuery validates", () => {
        assert.throws(() => climateQuery(null), TypeError);
        assert.throws(() => climateQuery({ latitude: 95, longitude: 0 }), RangeError);
        assert.throws(() => climateQuery({ latitude: 0, longitude: 0 }, { period: { start: 1940, end: 2000 } }), RangeError);
        assert.throws(() => climateQuery({ latitude: 0, longitude: 0 }, { period: { start: 2020, end: 1991 } }), RangeError);
    });

    test("climateParams match GET /api/climate", () => {
        const p = climateParams(climateQuery(PLACE, { heatingBase: 15.5, coolingBase: 15.5 }));
        assert.equal(p.toString(), "lat=-37.8182&lon=145.0018&start=1991&end=2020&elevation=20&base=15.5");
    });

    test("until the module exists, the service reports climate data as unavailable", async () => {
        const f = fakeFetch({ "/app/api/climate": [501, { error: "climate_not_available", message: "not yet" }] });
        const svc = createClimateService({ baseUrl: "http://example.test/app/api/climate", fetchFn: f });
        const e = await assert.rejects(svc.summary(climateQuery(PLACE)), ClimateUnavailableError);
        assert.equal(e.code, "climate_not_available");
        assert.equal(e.status, 501);
        const s = await assert.rejects(createClimateService({ baseUrl: "http://example.test/x", fetchFn: fakeFetch({}) }).summary(climateQuery(PLACE)), ClimateUnavailableError);
        assert.equal(s.code, "no_service");
    });

    test("a provider's summary is passed through", async () => {
        const summary = { source: "ERA5-Land", hdd: { base: 18, annual: 1500, monthly: [] } };
        const svc = createClimateService({ baseUrl: "http://example.test/app/api/climate", fetchFn: fakeFetch({ "/app/api/climate": [200, summary] }) });
        assert.deepEqual(await svc.summary(climateQuery(PLACE)), summary);
    });
});

describe("map style", () => {
    test("every layer points at a self-hosted source", () => {
        const s = naturalEarthStyle("http://example.test/app/data/geo/map/");
        assert.equal(s.version, 8);
        assert.equal(s.glyphs, "http://example.test/app/data/geo/map/fonts/{fontstack}/{range}.pbf");
        assert.deepEqual(Object.keys(s.sources).sort(), [...LAYERS].sort());
        for (const src of Object.values(s.sources)) assert.ok(src.data.startsWith("http://example.test/app/data/geo/map/"), src.data);
        for (const l of s.layers) if (l.source) assert.ok(l.source in s.sources, l.id);
        for (const l of s.layers) if (l.type === "symbol") assert.deepEqual(l.layout["text-font"], [FONT], l.id);
        assert.ok(s.sources.countries.attribution.includes("Natural Earth"));
    });

    test("the style needs an absolute URL", () => {
        assert.throws(() => naturalEarthStyle("data/geo/map/"));
    });
});
