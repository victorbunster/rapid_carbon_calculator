// The browser's own place search over a static index (src/location/staticSearch.js).
//
// 1. fold() gives exactly the keys Python's fold() gives (tests/fixtures/static/fold_vectors.json).
// 2. On the fixture index (the 30-place sample) it meets the same expectations as tests/test_locations.py.
// 3. On the full data, when both the server and data/geo/search/ are there, it returns the same
//    results as the server for a list of queries and coordinates.

import { createAutoLocationService } from "../../src/location/autoService.js";
import { createLocationService } from "../../src/location/locationService.js";
import { createStaticLocationService, fold, haversineKm, shardName } from "../../src/location/staticSearch.js";
import { assert, describe, test } from "./harness.js";

const FIXTURE = new URL("../fixtures/static/index/", import.meta.url).href;
const svc = createStaticLocationService({ baseUrl: FIXTURE });
const first = async (q, opts) => {
    const r = await svc.search(q, opts);
    assert.ok(r.length, `no result for ${q}`);
    return r[0];
};
const ids = (rs) => rs.map((r) => r.geonameId);

describe("static: fold", () => {
    test("matches Python's fold() for every name and alternate name of the sample", async () => {
        const vectors = await (await fetch(new URL("../fixtures/static/fold_vectors.json", import.meta.url))).json();
        assert.ok(vectors.length > 500, "vectors");
        const wrong = vectors.filter(([text, key]) => fold(text) !== key).map(([text, key]) => `${text} → ${fold(text)} (Python: ${key})`);
        assert.deepEqual(wrong.slice(0, 10), [], `${wrong.length} of ${vectors.length} differ`);
    });

    test("shardName", () => {
        assert.equal(shardName("new y"), "new_y");
        assert.equal(shardName("мос"), "~0043c~0043e~00441");
        assert.equal(shardName("𠀋"), "~2000b");
    });

    test("haversineKm", () => {
        assert.close(haversineKm(-37.814, 144.963, -33.868, 151.207), 713.4, 1);
        assert.close(haversineKm(0, 179.5, 0, -179.5), 111.2, 0.2);
    });
});

describe("static: search (as tests/test_locations.py)", () => {
    test("status", async () => {
        const s = await svc.status();
        assert.equal(s.available, true);
        assert.equal(s.mode, "static");
        assert.equal(s.places, 30);
    });

    test("largest place of a name first; full Location records", async () => {
        const res = await svc.search("melbourne");
        assert.deepEqual(res.slice(0, 3).map((r) => r.countryCode), ["AU", "US", "GB"]);
        const m = res[0];
        assert.equal(m.label, "Melbourne, Victoria, Australia");
        assert.equal(m.id, "geonames:2158177");
        assert.equal(m.admin2, "Melbourne");
        assert.equal(m.timezone, "Australia/Melbourne");
        assert.deepEqual([m.elevation, m.elevationSource], [25, "dem"]);
        assert.close(m.longitude, 144.96332, 1e-6);
        assert.equal(m.matchedName, undefined);
    });

    test("qualifiers after a comma", async () => {
        assert.equal((await first("Melbourne, Florida")).admin1Code, "FL");
        assert.equal((await first("Richmond, Victoria")).geonameId, 2151649);
        assert.equal((await first("Richmond, Vic")).geonameId, 2151649);
        assert.equal((await first("perth, scotland")).countryCode, "GB");
    });

    test("qualifier words without a comma", async () => {
        assert.equal((await first("richmond vic")).geonameId, 2151649);
        assert.equal((await first("Richmond VA")).admin1, "Virginia");
        assert.equal((await first("paris texas")).countryCode, "US");
        assert.equal((await first("Paris France")).countryCode, "FR");
        assert.equal((await first("perth wa")).countryCode, "AU");
    });

    test("every qualifier must match", async () => {
        assert.deepEqual((await svc.search("springfield, il, usa")).map((r) => r.admin1Code), ["IL"]);
        assert.equal((await first("springfield, missouri")).admin1Code, "MO");
    });

    test("country filter", async () => {
        assert.equal((await first("perth", { country: "gb" })).countryCode, "GB");
        assert.deepEqual(await svc.search("perth", { country: "NZ" }), []);
    });

    test("accents, alternate names, St/Saint and later words", async () => {
        assert.equal((await first("SÃO PAULO")).geonameId, 3448439);
        assert.equal((await first("zurich")).name, "Zürich");
        assert.equal((await first("st etienne")).name, "Saint-Étienne");
        const moscow = await first("Москва");
        assert.equal(moscow.geonameId, 524901);
        assert.ok(moscow.matchedName, "matchedName");
        assert.equal((await first("muenchen")).name, "Munich");
        for (const q of ["st kilda", "saint kilda", "kilda"]) assert.equal((await first(q)).geonameId, 2150660, q);
        assert.ok(ids(await svc.search("st kilda")).includes(7303250));
    });

    test("short prefix prefers large places; exact wins once longer", async () => {
        const res = await svc.search("lo");
        assert.equal(res[0].name, "London");
        assert.ok(res.some((r) => r.name === "Lo"));
        assert.equal((await first("paris")).countryCode, "FR");
    });

    test("empty, short, unknown, limits", async () => {
        for (const q of ["", "  ", "m", "qwertyuiop"]) assert.deepEqual(await svc.search(q), [], q);
        assert.ok((await svc.search("melbourne", { limit: 2 })).length <= 2);
        assert.equal((await svc.search("melbourne", { limit: 0 })).length, 1);
        assert.equal((await first("Melbourne, Atlantis")).countryCode, "AU");
    });

    test("get", async () => {
        assert.equal((await svc.get("geonames:2158177")).name, "Melbourne");
        assert.equal((await svc.get(524901)).label, "Moscow, Russia");
        const suva = await svc.get(2198148);
        assert.deepEqual([suva.elevation, suva.elevationSource], [null, null]);
        assert.deepEqual([(await svc.get(4250542)).elevation, (await svc.get(4250542)).elevationSource], [182, "geonames"]);
        const e = await assert.rejects(svc.get(1));
        assert.equal(e.code, "not_found");
    });

    test("nearest, across the antimeridian and out of range", async () => {
        const p = await svc.nearest(-37.85, 144.99, { maxKm: 200 });
        assert.equal(p.name, "Prahran");
        assert.ok(p.distanceKm < 1);
        assert.equal((await svc.nearest(-16.4, 179.9, { maxKm: 200 })).name, "Labasa");
        assert.equal((await svc.nearest(-16.4, -179.9, { maxKm: 200 })).name, "Labasa");
        assert.equal((await svc.nearest(-13.9, -171.5, { maxKm: 200 })).name, "Apia");
        assert.equal((await svc.nearest(-37.85, 144.99 - 360, { maxKm: 200 })).name, "Prahran");
        assert.equal(await svc.nearest(0, -140, { maxKm: 200 }), null);
        assert.equal(await svc.nearest(-37.85, 140, { maxKm: 10 }), null);
        await assert.rejects(svc.nearest(95, 0), RangeError);
    });

    test("a missing index reports itself unavailable", async () => {
        const none = createStaticLocationService({ baseUrl: new URL("../fixtures/static/nope/", import.meta.url).href });
        const s = await none.status();
        assert.equal(s.available, false);
        assert.equal(s.code, "no_static_index");
    });
});

describe("static: choosing the search", () => {
    const fake = (available, mode) => ({
        status: async () => (available ? { available: true } : { available: false, message: "off" }),
        search: async () => [mode],
        get: async () => mode,
        nearest: async () => mode,
    });

    test("the server when it runs, else the static index, else unavailable", async () => {
        assert.deepEqual(await createAutoLocationService({ server: fake(true, "server"), local: fake(true, "static") }).search("x"), ["server"]);
        const s = createAutoLocationService({ server: fake(false, "server"), local: fake(true, "static") });
        assert.deepEqual(await s.search("x"), ["static"]);
        assert.equal(await s.nearest(0, 0), "static");
        const none = await createAutoLocationService({ server: fake(false, "server"), local: fake(false, "static") }).status();
        assert.equal(none.available, false);
        assert.ok(none.message.includes("--only static"));
    });
});

// ---------- the full dataset: static and server must agree ----------

const PARITY_QUERIES = [
    "melbourne", "melb", "me", "lo", "lon", "london", "paris", "paris texas", "Paris, TX", "richmond", "richmond vic", "Richmond, Victoria",
    "richmond va", "springfield", "springfield, il, usa", "springfield mo", "perth", "perth wa", "perth, scotland", "sao paulo", "São Paulo",
    "zurich", "Zürich", "st kilda", "saint kilda", "kilda", "st etienne", "Москва", "москва", "muenchen", "münchen", "东京", "東京", "서울",
    "new york", "nyc", "new y", "brunswick east", "fitzroy", "carlton north", "south melbourne", "georgia", "victoria", "san", "santa", "san jose",
    "san jose, costa rica", "kyiv", "kiev", "wellington", "auckland", "cape town", "rio de janeiro", "frankfurt am main", "la paz", "lagos",
    "x", "zz", "qwertyuiop", "mt isa", "mount isa", "fort william", "ft lauderdale", "port moresby", "pt hedland", "l'aquila", "laquila",
];

const PARITY_POINTS = [
    [-37.85, 144.99], [51.5, -0.12], [40.7, -74.0], [-16.4, 179.9], [-16.4, -179.9], [64.15, -21.94], [-54.8, -68.3], [78.22, 15.65],
    [0, -140], [35.68, 139.69], [-33.92, 18.42], [1.29, 103.85], [-41.29, 174.78], [60.17, 24.94], [-89, 0],
];

describe("static vs server (full data)", () => {
    const server = createLocationService();
    const local = createStaticLocationService();
    const both = async () => (await server.status()).available && (await local.status()).available;

    test("same results for every query", async () => {
        if (!(await both())) return console.warn("skipped: needs tools/serve.py and data/geo/search/");
        const diffs = [];
        for (const q of PARITY_QUERIES) {
            const [a, b] = await Promise.all([server.search(q, { limit: 8 }), local.search(q, { limit: 8 })]);
            const sa = a.map((r) => `${r.geonameId}${r.matchedName ? `:${r.matchedName}` : ""}`).join(" ");
            const sb = b.map((r) => `${r.geonameId}${r.matchedName ? `:${r.matchedName}` : ""}`).join(" ");
            if (sa !== sb) diffs.push(`${q}: server ${sa} | static ${sb}`);
            else if (a.length && JSON.stringify(a[0]) !== JSON.stringify(b[0])) diffs.push(`${q}: records differ ${JSON.stringify(a[0])} | ${JSON.stringify(b[0])}`);
        }
        assert.deepEqual(diffs, []);
    });

    test("same nearest place for every point", async () => {
        if (!(await both())) return;
        const diffs = [];
        for (const [lat, lon] of PARITY_POINTS) {
            const [a, b] = await Promise.all([server.nearest(lat, lon, { maxKm: 100 }), local.nearest(lat, lon, { maxKm: 100 })]);
            if (a?.geonameId !== b?.geonameId || a?.distanceKm !== b?.distanceKm) diffs.push(`${lat},${lon}: ${a?.name} ${a?.distanceKm} | ${b?.name} ${b?.distanceKm}`);
        }
        assert.deepEqual(diffs, []);
    });
});
