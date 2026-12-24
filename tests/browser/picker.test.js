// The location picker component on its own (fake service and map), the real map module,
// and the picker inside the app (the app loaded in an iframe, using the real server).

import { createLocationMap } from "../../src/location/locationMap.js";
import { createLocationPicker } from "../../src/location/locationPicker.js";
import { regionScope, SUPPORTED_COUNTRIES } from "../../src/location/region.js";
import { assert, describe, test, until } from "./harness.js";

const sandbox = () => document.getElementById("sandbox");

const PLACES = [
    { id: "geonames:2151649", geonameId: 2151649, name: "Richmond", countryCode: "AU", country: "Australia", admin1: "Victoria", admin2: "Yarra", latitude: -37.81819, longitude: 145.00176, elevation: 20, elevationSource: "dem", population: 28587, source: "geonames" },
    { id: "geonames:4781708", geonameId: 4781708, name: "Richmond", countryCode: "US", country: "United States", admin1: "Virginia", latitude: 37.55376, longitude: -77.46026, elevation: 64, elevationSource: "geonames", population: 226610, source: "geonames" },
];

function fakeService({ available = true } = {}) {
    const calls = { search: [], nearest: [] };
    return {
        calls,
        status: async () => (available ? { available: true } : { available: false, message: "Place search needs the app's server: run python tools/serve.py" }),
        search: async (q) => {
            calls.search.push(q);
            return /^rich/i.test(q) ? PLACES.map((p) => ({ ...p, label: `${p.name}, ${p.admin1}, ${p.country}` })) : [];
        },
        nearest: async (lat, lon) => {
            calls.nearest.push([lat, lon]);
            return { ...PLACES[0], distanceKm: 3.2 };
        },
    };
}

function fakeMap() {
    const m = { created: 0, located: [], onPick: null };
    m.create = async (el, opts) => {
        m.created++;
        m.onPick = opts.onPick;
        m.initial = opts.location;
        return { setLocation: (l) => m.located.push(l), resize() {}, destroy() {}, loaded: Promise.resolve() };
    };
    return m;
}

function mount(opts) {
    const el = document.createElement("div");
    el.style.width = "300px";
    sandbox().append(el);
    const changes = [];
    const picker = createLocationPicker(el, { debounceMs: 0, onChange: (l) => changes.push(l), ...opts });
    return { el, picker, changes, $: (s) => el.querySelector(s), $$: (s) => [...el.querySelectorAll(s)] };
}

const type = (input, text) => {
    input.value = text;
    input.dispatchEvent(new Event("input"));
};
const key = (input, k) => input.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));

describe("picker", () => {
    test("typing shows suggestions as a listbox; Enter picks the active one", async () => {
        const svc = fakeService();
        const map = fakeMap();
        const { picker, changes, $, $$ } = mount({ service: svc, createMap: map.create });
        const input = $(".loc-search input");
        type(input, "rich");
        await until(() => $$("[role=option]").length === 2, { what: "suggestions" });
        assert.equal(input.getAttribute("aria-expanded"), "true");
        assert.equal($$("[role=option]")[0].getAttribute("aria-selected"), "true");
        assert.ok($$("[role=option]")[1].textContent.includes("Virginia"));
        key(input, "ArrowDown");
        assert.equal(input.getAttribute("aria-activedescendant"), $$("[role=option]")[1].id);
        key(input, "Enter");
        assert.equal(changes.length, 1);
        assert.equal(changes[0].admin1, "Virginia");
        assert.equal(picker.getValue().geonameId, 4781708);
        assert.ok($(".loc-results").hidden);
        assert.equal(input.value, "");
        assert.ok($(".loc-sub").textContent.includes("Virginia, United States"));
        assert.equal($(".loc-coords [data-k=latitude]").value, "37.55376");
        assert.equal($(".loc-coords [data-k=elevation]").value, "64");
        picker.destroy();
    });

    test("clicking a suggestion selects it and dispatches locationchange", async () => {
        const { el, changes, $, $$, picker } = mount({ service: fakeService() });
        let event = null;
        el.addEventListener("locationchange", (e) => (event = e.detail));
        type($(".loc-search input"), "richmond");
        await until(() => $$("[role=option]").length === 2);
        $$("[role=option]")[0].click();
        assert.equal(changes[0].geonameId, 2151649);
        assert.equal(event.geonameId, 2151649);
        picker.destroy();
    });

    test("typed coordinates are offered first and become a manual location named after the nearest place", async () => {
        const svc = fakeService();
        const { changes, $, $$, picker } = mount({ service: svc });
        type($(".loc-search input"), "-37.82, 145.0");
        await until(() => $$("[role=option]").length >= 1);
        assert.ok($$("[role=option]")[0].textContent.includes("Use coordinates"));
        key($(".loc-search input"), "Enter");
        await until(() => changes.length === 2, { what: "nearest place" });
        assert.equal(changes[0].source, "manual");
        assert.equal(changes[0].latitude, -37.82);
        assert.equal(changes[1].name, "Richmond");
        assert.equal(changes[1].near.distanceKm, 3.2);
        assert.equal(changes[1].elevation, null, "a typed position has no known elevation");
        picker.destroy();
    });

    test("a map pick becomes a pin; editing the coordinates keeps the name", async () => {
        const svc = fakeService();
        const map = fakeMap();
        const { changes, $, picker } = mount({ service: svc, createMap: map.create });
        await until(() => map.created === 1, { what: "map creation" });
        await map.onPick({ latitude: -37.8, longitude: 145.01 });
        await until(() => changes.length === 2);
        assert.equal(changes[1].source, "map");
        assert.equal(changes[1].name, "Richmond");
        $(".loc-name").value = "Our site";
        $(".loc-name").dispatchEvent(new Event("change"));
        assert.equal(picker.getValue().name, "Our site");
        const lat = $(".loc-coords [data-k=latitude]");
        lat.value = "-37.9";
        lat.dispatchEvent(new Event("change"));
        await until(() => svc.calls.nearest.length === 2);
        await until(() => picker.getValue().near && picker.getValue().latitude === -37.9);
        assert.equal(picker.getValue().name, "Our site");
        assert.equal(picker.getValue().source, "manual");
        picker.destroy();
    });

    test("an entered elevation is kept and marked as entered", async () => {
        const { $, picker, changes } = mount({ service: fakeService(), value: PLACES[0] });
        const el = $(".loc-coords [data-k=elevation]");
        el.value = "35";
        el.dispatchEvent(new Event("change"));
        assert.equal(changes.at(-1).elevation, 35);
        assert.equal(changes.at(-1).elevationSource, "manual");
        assert.equal(changes.at(-1).geonameId, 2151649);
        picker.destroy();
    });

    test("invalid coordinates are refused with a message", async () => {
        const { $, picker, changes } = mount({ service: fakeService() });
        $(".loc-coords [data-k=latitude]").value = "123";
        $(".loc-coords [data-k=longitude]").value = "10";
        $(".loc-coords [data-k=longitude]").dispatchEvent(new Event("change"));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(changes.length, 0);
        assert.ok(!$(".loc-note").hidden && /outside/.test($(".loc-note").textContent));
        picker.destroy();
    });

    test("without the search service the picker explains why and still takes coordinates", async () => {
        const { $, $$, picker, changes } = mount({ service: fakeService({ available: false }) });
        await until(() => !$(".loc-note").hidden, { what: "note" });
        assert.ok($(".loc-note").textContent.includes("tools/serve.py"));
        type($(".loc-search input"), "51.5, -0.12");
        await until(() => $$("[role=option]").length === 1);
        key($(".loc-search input"), "Enter");
        await until(() => changes.length === 1);
        assert.equal(changes[0].longitude, -0.12);
        picker.destroy();
    });

    test("setValue shows a location without reporting a change", () => {
        const { $, picker, changes } = mount({ service: fakeService() });
        picker.setValue(PLACES[0]);
        assert.equal($(".loc-name").value, "Richmond");
        assert.equal(changes.length, 0);
        picker.setValue(null);
        assert.equal($(".loc-sub").textContent, "No location set");
        picker.destroy();
    });

    test("the map is created only once the picker is visible", async () => {
        const map = fakeMap();
        const holder = document.createElement("div");
        holder.style.display = "none";
        sandbox().append(holder);
        const picker = createLocationPicker(holder, { service: fakeService(), createMap: map.create, value: PLACES[0] });
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(map.created, 0);
        holder.style.display = "";
        await until(() => map.created === 1, { what: "map creation after showing" });
        assert.equal(map.initial.geonameId, 2151649);
        picker.destroy();
        holder.remove();
    });
});

describe("map", () => {
    test("MapLibre renders the self-hosted Natural Earth style and places the marker", async () => {
        const el = document.createElement("div");
        el.style.cssText = "width:320px;height:220px";
        sandbox().append(el);
        const picks = [];
        const ctl = await createLocationMap(el, { location: PLACES[0], onPick: (c) => picks.push(c) });
        await ctl.loaded;
        const style = ctl.map.getStyle();
        assert.ok(style.layers.some((l) => l.id === "land"));
        await until(() => ctl.map.isSourceLoaded("countries") && ctl.map.isSourceLoaded("places"), { what: "sources" });
        // Self-hosted: the page's own requests stay on this server, the glyphs come from it, and the
        // features come from data/geo/map/ (fetched in MapLibre's worker, so not in the page's resource list).
        const external = performance.getEntriesByType("resource").map((e) => e.name).filter((u) => !u.startsWith(location.origin) && !u.startsWith("blob:") && !u.startsWith("data:"));
        assert.deepEqual(external, [], "requests to other hosts");
        assert.ok(style.glyphs.startsWith(`${location.origin}/data/geo/map/fonts/`), style.glyphs);
        assert.ok(ctl.map.querySourceFeatures("countries").some((f) => f.properties.name === "Australia"), "Australia in the countries layer");
        const c = ctl.map.getCenter();
        assert.close(c.lat, -37.81819, 1e-3);
        assert.close(c.lng, 145.00176, 1e-3);
        assert.ok(el.querySelector(".maplibregl-marker"), "marker");
        ctl.map.fire("click", { lngLat: { lat: -33.87, lng: 511.21 }, originalEvent: new MouseEvent("click") });
        assert.deepEqual(picks, [{ latitude: -33.87, longitude: 151.21 }]);
        ctl.destroy();
        el.remove();
    });
});

describe("picker: Australia only (region.js)", () => {
    const PORT_MORESBY = { ...PLACES[0], id: "geonames:2088122", geonameId: 2088122, name: "Port Moresby", countryCode: "PG", country: "Papua New Guinea", admin1: "National Capital", latitude: -9.44, longitude: 147.18 };
    /** A service that records the country searched for; nearest() returns `near` (a function of lat, lon). */
    function scopedService(near = () => ({ ...PLACES[0], distanceKm: 3.2 })) {
        const calls = { search: [], nearest: [] };
        return {
            calls,
            status: async () => ({ available: true }),
            search: async (q, opts = {}) => {
                calls.search.push({ q, country: opts.country ?? null });
                return PLACES.map((p) => ({ ...p, label: p.name }));
            },
            nearest: async (lat, lon) => (calls.nearest.push([lat, lon]), near(lat, lon)),
        };
    }

    test("the app supports Australia only for now; the scope is null for anywhere", () => {
        assert.deepEqual(SUPPORTED_COUNTRIES, ["AU"]);
        assert.equal(regionScope(null), null);
        const s = regionScope(["AU"]);
        assert.ok(s.contains(-37.8, 145) && s.contains(-42.9, 147.3) && s.contains(-12.46, 130.84), "Melbourne, Hobart, Darwin");
        assert.ok(!s.contains(51.5, -0.1) && !s.contains(-36.85, 174.76), "not London or Auckland");
        assert.ok(s.accepts(PLACES[0]) && !s.accepts(PLACES[1]) && !s.accepts(PORT_MORESBY), "Port Moresby is in the box but not in Australia");
        assert.ok(/Australian/.test(s.placeholder) && /Australia/.test(s.note));
        assert.deepEqual(s.home.center, [134, -28]);
    });

    test("search asks for Australian places only and drops any others", async () => {
        const svc = scopedService();
        const { $, $$, picker } = mount({ service: svc, scope: regionScope(["AU"]) });
        assert.ok(/Australian/.test($(".loc-search input").placeholder));
        assert.ok(!$(".loc-scope").hidden && /Australia/.test($(".loc-scope").textContent));
        type($(".loc-search input"), "richmond");
        await until(() => $$("[role=option]").length >= 1);
        assert.equal(svc.calls.search[0].country, "AU");
        assert.deepEqual(picker.options().map((l) => l.countryCode), ["AU"], "the US Richmond is left out");
        picker.destroy();
    });

    test("typed coordinates outside Australia are not offered", async () => {
        const { $, $$, picker } = mount({ service: scopedService(), scope: regionScope(["AU"]) });
        type($(".loc-search input"), "51.5, -0.12");
        await until(() => $(".loc-results").textContent.includes("Outside Australia"));
        assert.equal($$("[role=option]").length, 0);
        picker.destroy();
    });

    test("a map pick outside Australia, or in the box but nearest a place elsewhere, is refused; the site stays", async () => {
        const svc = scopedService((lat) => (lat > -10 ? { ...PORT_MORESBY, distanceKm: 2 } : { ...PLACES[0], distanceKm: 3.2 }));
        const map = fakeMap();
        const { changes, $, picker } = mount({ service: svc, createMap: map.create, scope: regionScope(["AU"]), value: PLACES[0] });
        await until(() => map.created === 1, { what: "map creation" });
        assert.deepEqual(map.initial?.name, "Richmond");
        await map.onPick({ latitude: 48.85, longitude: 2.35 }); // Paris: outside the box, no lookup
        assert.equal(changes.length, 0);
        assert.equal(svc.calls.nearest.length, 0);
        assert.ok($(".loc-scope").classList.contains("warn") && /outside Australia/.test($(".loc-scope").textContent));
        assert.equal(map.located.at(-1)?.name, "Richmond", "the marker goes back to the site");
        await map.onPick({ latitude: -9.45, longitude: 147.2 }); // Port Moresby: in the box
        assert.equal(changes.length, 0);
        assert.equal(picker.getValue().name, "Richmond");
        await map.onPick({ latitude: -37.8, longitude: 145.01 }); // Melbourne: accepted, named in one step
        assert.equal(changes.length, 1);
        assert.equal(changes[0].name, "Richmond");
        assert.equal(changes[0].countryCode, "AU");
        assert.ok(!$(".loc-scope").classList.contains("warn"));
        picker.destroy();
    });

    test("a site saved outside Australia is kept, with a warning", () => {
        const { $, picker } = mount({ service: scopedService(), scope: regionScope(["AU"]), value: PLACES[1] });
        assert.equal(picker.getValue().countryCode, "US");
        assert.ok($(".loc-scope").classList.contains("warn") && /outside Australia/.test($(".loc-scope").textContent));
        picker.destroy();
    });

    test("with no scope the picker accepts anywhere, as before", async () => {
        const svc = scopedService(() => ({ ...PLACES[1], distanceKm: 4 }));
        const map = fakeMap();
        const { changes, $, picker } = mount({ service: svc, createMap: map.create });
        assert.ok($(".loc-scope").hidden);
        await until(() => map.created === 1, { what: "map creation" });
        await map.onPick({ latitude: 37.55, longitude: -77.46 });
        await until(() => changes.length === 2);
        assert.equal(changes[1].countryCode, "US");
        picker.destroy();
    });
});

describe("app", () => {
    test("the Site tab's picker sets the project's site location", async () => {
        // The app saves to localStorage: keep the user's own project and restore it afterwards.
        // Likewise the climate cache, which must not keep the stubbed data below.
        const keys = ["rcc.project.v1", "rcc.ui.v1", ...Object.keys(localStorage).filter((k) => k.startsWith("rcc.climate."))];
        const saved = Object.fromEntries(keys.map((k) => [k, localStorage.getItem(k)]));
        for (const k of keys) localStorage.removeItem(k);
        localStorage.setItem("rcc.ui.v1", JSON.stringify({ tab: "site", folds: {} }));
        const frame = document.createElement("iframe");
        frame.style.cssText = "width:1200px;height:800px";
        try {
            frame.src = "../../index.html";
            sandbox().append(frame);
            const doc = await until(() => frame.contentDocument?.querySelector(".loc-picker") && frame.contentDocument, { timeout: 15000, what: "app" });
            const w = frame.contentWindow;
            let event = null;
            w.addEventListener("sitelocationchange", (e) => (event = e.detail));
            // Answer the climate panel's Open-Meteo requests here: tests must not spend the free plan's quota.
            const realFetch = w.fetch.bind(w);
            const climateCalls = [];
            w.fetch = async (url, init) => {
                if (!String(url).includes("open-meteo.com")) return realFetch(url, init);
                climateCalls.push(String(url));
                const u = new URL(url);
                const time = [];
                for (let d = new Date(`${u.searchParams.get("start_date")}T00:00:00Z`); d <= new Date(`${u.searchParams.get("end_date")}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) time.push(d.toISOString().slice(0, 10));
                const daily = { time };
                for (const v of u.searchParams.get("daily").split(",")) daily[v] = time.map(() => (v === "temperature_2m_mean" ? 12 : 5));
                return new w.Response(JSON.stringify({ latitude: -37.8, longitude: 145, elevation: 20, timezone: "Australia/Sydney", daily }), { headers: { "Content-Type": "application/json" } });
            };
            const input = doc.querySelector(".loc-search input");
            input.value = "richmond, victoria";
            input.dispatchEvent(new w.Event("input"));
            await until(() => doc.querySelectorAll(".loc-results [role=option]").length > 0, { timeout: 5000, what: "server search results" });
            input.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter" }));
            const site = JSON.parse(localStorage.getItem("rcc.project.v1")).site;
            assert.equal(site.name, "Richmond");
            assert.equal(site.place.geonameId, 2151649);
            assert.equal(site.place.admin1, "Victoria");
            assert.close(site.latitude, -37.81819, 1e-4);
            assert.equal(typeof site.elevation, "number");
            assert.equal(event?.geonameId, 2151649);
            assert.ok(doc.getElementById("status").textContent.includes("Richmond, Victoria, Australia"));
            await until(() => doc.querySelector(".loc-map .maplibregl-canvas"), { timeout: 10000, what: "map canvas" });
            // The Climate group fills in from (stubbed) Open-Meteo and is saved with the site.
            await until(() => doc.querySelector(".climate .cl-kpis"), { timeout: 5000, what: "climate summary" });
            assert.equal(climateCalls.length, 2);
            const climate = JSON.parse(localStorage.getItem("rcc.project.v1")).site.climate;
            assert.equal(climate.summary.hdd.base, 18);
            assert.equal(climate.summary.hdd.annual, 2192); // 6 K × 365.3 days a year
            assert.equal(climate.summary.cdd.annual, 0);
        } finally {
            frame.remove();
            for (const k of Object.keys(localStorage)) if (k.startsWith("rcc.climate.")) localStorage.removeItem(k);
            for (const [k, v] of Object.entries(saved)) (v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v));
        }
    });
});
