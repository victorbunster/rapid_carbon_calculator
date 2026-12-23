// Operational carbon: factor matching by site location, overrides, scope split and hand
// calculations (src/operational.js), and the committed factors (data/energy/).

import { deliveredEnergy, emptySystems, SystemDb } from "../../src/hvac.js";
import { EnergyDb, factorsForSite, headlineRate, loadEnergyDb, normaliseEnergy, operationalCarbon, siteArea, sumOperational, validateFactor } from "../../src/operational.js";
import { assert, describe, test } from "./harness.js";

/** A small factor database: a region, two countries and world defaults. */
function testDb() {
    const db = new EnergyDb();
    db.add({ id: "custom", name: "Custom" }, []);
    db.add({ id: "nga", name: "NGA" }, [
        { id: "electricity/AU", carrier: "electricity", country: "AU", area: "Australia", scope1_2: 0.59, scope3: 0.1, total: 0.69, year: 2026 },
        { id: "electricity/AU-07", carrier: "electricity", country: "AU", region: "07", area: "Victoria", scope1_2: 0.74, scope3: 0.11, total: 0.85, year: 2026 },
        { id: "gas/AU-07", carrier: "gas", country: "AU", region: "07", area: "Victoria", scope1_2: 0.2, scope3: 0.02, total: 0.22, year: 2026 },
        { id: "gas/AU-06", carrier: "gas", country: "AU", region: "06", area: "Tasmania", scope1_2: 0.2, total: 0.2, year: 2026, note: "Scope 3 not published." },
    ]);
    db.add({ id: "ember", name: "Ember" }, [
        { id: "electricity/world", carrier: "electricity", area: "World", total: 0.46, year: 2025, basis: "Life-cycle" },
        { id: "electricity/AU", carrier: "electricity", country: "AU", area: "Australia", total: 0.52, year: 2025, basis: "Life-cycle" },
        { id: "electricity/FR", carrier: "electricity", country: "FR", area: "France", total: 0.04, year: 2025, basis: "Life-cycle" },
    ]);
    db.add({ id: "uk", name: "UK" }, [{ id: "gas/world", carrier: "gas", area: "World (UK factors)", scope1_2: 0.18, scope3: 0.03, total: 0.21, year: 2026 }]);
    return db;
}

const site = (countryCode, admin1Code) => ({ name: "Test", latitude: 0, longitude: 0, place: { countryCode, admin1Code } });

/** A gas-heated, electrically cooled building: 9000 kWh heating at 0.9, 1200 kWh cooling at SEER 4. */
function delivered() {
    const db = new SystemDb();
    const base = { rating: "Definition", reference: "test" };
    db.add({ id: "t", name: "T" }, [
        { ...base, id: "heating/boiler", name: "Boiler", service: "heating", carrier: "gas", efficiency: 0.9, metric: "Seasonal efficiency" },
        { ...base, id: "heating/hp", name: "Heat pump", service: "heating", carrier: "electricity", efficiency: 3.6, metric: "SCOP" },
        { ...base, id: "cooling/split", name: "Split", service: "cooling", carrier: "electricity", efficiency: 4, metric: "SEER" },
        { ...base, id: "heating/district", name: "District", service: "heating", carrier: "district_heat", efficiency: 1, metric: "Seasonal efficiency" },
    ]);
    const demand = {
        heating: 9000,
        cooling: 1200,
        heatingMonthly: [1500, 1400, 1000, 600, 300, 0, 0, 0, 300, 900, 1400, 1600],
        coolingMonthly: [0, 0, 0, 0, 100, 200, 300, 300, 200, 100, 0, 0],
    };
    return (heating = "heating/boiler") => deliveredEnergy(demand, { ...emptySystems(), heating, cooling: "cooling/split" }, db);
}
const sum = (a) => a.reduce((s, v) => s + v, 0);

describe("operational carbon: factors for the site", () => {
    test("a region's factor wins over its country's", () => {
        const f = factorsForSite(site("AU", "07"), testDb());
        assert.equal(f.electricity.area, "Victoria");
        assert.equal(f.electricity.level, "region");
        assert.equal(f.electricity.value, 0.85);
        assert.equal(f.electricity.source.id, "nga");
        assert.equal(f.gas.value, 0.22);
    });

    test("a region not in the data falls back to the country; an earlier source wins a tie", () => {
        const f = factorsForSite(site("AU", "99"), testDb());
        assert.equal(f.electricity.level, "country");
        assert.equal(f.electricity.value, 0.69, "NGA's Australia, not Ember's");
        assert.equal(f.gas.level, "world", "no Australian gas factor without a state");
    });

    test("another country uses its own factor", () => {
        const f = factorsForSite(site("FR", "11"), testDb());
        assert.equal(f.electricity.value, 0.04);
        assert.equal(f.electricity.level, "country");
        assert.ok(f.electricity.combined, "Ember gives no scope split");
        assert.ok(!f.electricity.fallback);
    });

    test("a country not in the data gets the world average, flagged as a fallback", () => {
        const f = factorsForSite(site("ZZ", "01"), testDb());
        assert.equal(f.electricity.level, "world");
        assert.ok(f.electricity.fallback);
        assert.ok(!f.gas.fallback, "a world fuel default is not a fallback warning");
    });

    test("a site with no place gets the world defaults; district heat has no factor", () => {
        const f = factorsForSite({}, testDb());
        assert.equal(f.electricity.level, "world");
        assert.equal(f.district_heat, null);
        assert.deepEqual(siteArea({}), { country: null, region: null, countryName: null, regionName: null });
    });

    test("an override replaces the default and keeps it for display; clearing it brings the default back", () => {
        const db = testDb();
        const f = factorsForSite(site("AU", "07"), db, { electricity: { value: 0.3, note: "Supplier's mix" }, district_heat: { value: 0.15, note: "" } });
        assert.equal(f.electricity.value, 0.3);
        assert.ok(f.electricity.overridden);
        assert.equal(f.electricity.level, "project");
        assert.equal(f.electricity.default.value, 0.85);
        assert.equal(f.district_heat.value, 0.15);
        const back = factorsForSite(site("AU", "07"), db, {});
        assert.equal(back.electricity.value, 0.85);
        assert.ok(!back.electricity.overridden);
    });

    test("normaliseEnergy keeps valid overrides and the headline, drops the rest", () => {
        const e = normaliseEnergy({ headline: "direct", factors: { electricity: { value: 0.5, note: "x" }, gas: { value: -1 }, steam: { value: 1 }, lpg: null } });
        assert.equal(e.headline, "direct");
        assert.deepEqual(Object.keys(e.factors), ["electricity"]);
        assert.deepEqual(normaliseEnergy(undefined), { headline: "all", factors: {} });
        assert.equal(normaliseEnergy({ headline: "nonsense" }).headline, "all");
    });
});

describe("operational carbon: calculation", () => {
    test("hand calculation for a two-carrier building, scopes 1–3", () => {
        const d = delivered()();
        const c = operationalCarbon(d, factorsForSite(site("AU", "07"), testDb()));
        // gas 9000 / 0.9 = 10 000 kWh × 0.22; electricity 1200 / 4 = 300 kWh × 0.85
        assert.close(c.byCarrier.gas.kg, 10000 * 0.22, 1e-9);
        assert.close(c.byCarrier.electricity.kg, 300 * 0.85, 1e-9);
        assert.close(c.kg, 2200 + 255, 1e-9);
        assert.close(c.scope1_2, 10000 * 0.2 + 300 * 0.74, 1e-9);
        assert.close(c.scope3, 10000 * 0.02 + 300 * 0.11, 1e-9);
        assert.close(c.scope1_2 + c.scope3, c.kg, 1e-9);
        assert.close(c.byEndUse.heating.kg, 2200, 1e-9);
        assert.close(c.byEndUse.cooling.kg, 255, 1e-9);
        assert.ok(c.complete);
    });

    test("the scopes 1–2 headline leaves out scope 3", () => {
        const c = operationalCarbon(delivered()(), factorsForSite(site("AU", "07"), testDb()), { headline: "direct" });
        assert.close(c.kg, 10000 * 0.2 + 300 * 0.74, 1e-9);
        assert.close(c.scope3, 10000 * 0.02 + 300 * 0.11, 1e-9, "still reported apart");
    });

    test("switching to a heat pump moves the carbon from gas to electricity", () => {
        const f = factorsForSite(site("AU", "07"), testDb());
        const c = operationalCarbon(delivered()("heating/hp"), f);
        assert.equal(c.byCarrier.gas, undefined);
        assert.close(c.byCarrier.electricity.kg, (9000 / 3.6 + 300) * 0.85, 1e-9);
    });

    test("monthly values sum to the annual", () => {
        const c = operationalCarbon(delivered()(), factorsForSite(site("AU", "07"), testDb()));
        assert.close(sum(c.monthly), c.kg, 1e-9);
        for (const v of Object.values(c.byCarrier)) assert.close(sum(v.monthly), v.kg, 1e-9);
        for (const u of Object.values(c.byEndUse)) assert.close(sum(u.monthly), u.kg, 1e-9);
        assert.close(c.monthly[0], (1500 / 0.9) * 0.22, 1e-9);
    });

    test("a combined life-cycle factor counts in full and sits in neither scope", () => {
        const c = operationalCarbon(delivered()("heating/hp"), factorsForSite(site("FR"), testDb()), { headline: "direct" });
        assert.close(c.kg, (2500 + 300) * 0.04, 1e-9);
        assert.close(c.unsplit, c.kg, 1e-9);
        assert.equal(c.scope1_2, 0);
        assert.deepEqual(c.combined, ["electricity"]);
        assert.equal(c.byCarrier.electricity.scope1_2, null);
    });

    test("an unpublished scope 3 counts as 0 and makes scopes 1–3 incomplete", () => {
        const f = factorsForSite(site("AU", "06"), testDb());
        const all = operationalCarbon(delivered()(), f);
        assert.deepEqual(all.partial, ["gas"]);
        assert.ok(!all.complete);
        assert.close(all.byCarrier.gas.kg, 10000 * 0.2, 1e-9);
        assert.ok(operationalCarbon(delivered()(), f, { headline: "direct" }).complete);
    });

    test("a carrier with no factor is missing, not counted, and the result incomplete", () => {
        const c = operationalCarbon(delivered()("heating/district"), factorsForSite(site("AU", "07"), testDb()));
        assert.deepEqual(c.missing, ["district_heat"]);
        assert.ok(!c.complete);
        assert.close(c.kg, 300 * 0.85, 1e-9);
        assert.equal(c.byEndUse.heating.kg, 0);
        const set = operationalCarbon(delivered()("heating/district"), factorsForSite(site("AU", "07"), testDb(), { district_heat: { value: 0.1, note: "" } }));
        assert.close(set.byCarrier.district_heat.kg, 9000 * 0.1, 1e-9);
        assert.ok(set.complete);
    });

    test("headlineRate, sumOperational and null input", () => {
        assert.equal(headlineRate(null), null);
        assert.equal(headlineRate({ value: 0.85, scope1_2: 0.74 }, "direct"), 0.74);
        assert.equal(headlineRate({ value: 0.46, scope1_2: null }, "direct"), 0.46);
        assert.equal(operationalCarbon(null, {}), null);
        const f = factorsForSite(site("AU", "07"), testDb());
        const a = operationalCarbon(delivered()(), f);
        const b = operationalCarbon(delivered()("heating/hp"), f);
        const s = sumOperational([a, null, b]);
        assert.close(s.kg, a.kg + b.kg, 1e-9);
        assert.close(s.byCarrier.electricity.kg, a.byCarrier.electricity.kg + b.byCarrier.electricity.kg, 1e-9);
        assert.close(sum(s.monthly), s.kg, 1e-9);
        assert.equal(s.byEndUse.heating.carrier, null, "gas in one building, electricity in the other");
        assert.equal(sumOperational([null]), null);
    });

    test("validateFactor", () => {
        assert.deepEqual(validateFactor({ carrier: "gas", area: "X", total: 0.2, scope1_2: 0.2 }), []);
        assert.ok(validateFactor({ carrier: "steam", area: "X", total: 0.2 }).length);
        assert.ok(validateFactor({ carrier: "gas", area: "X", total: 0.2, region: "07" }).length);
        assert.ok(validateFactor({ carrier: "gas", area: "X", total: 0.2, scope3: 0.1 }).length);
    });
});

describe("operational carbon: committed data", () => {
    test("every Australian state and territory has its own NGA electricity factor", async () => {
        const db = await loadEnergyDb();
        for (const code of ["01", "02", "03", "04", "05", "06", "07", "08"]) {
            const f = factorsForSite(site("AU", code), db).electricity;
            assert.equal(f.level, "region", `AU-${code}`);
            assert.equal(f.source.id, "nga-2026");
        }
    });

    test("Melbourne, Sydney, Hobart and Perth get their states' factors", async () => {
        const db = await loadEnergyDb();
        const value = (code) => factorsForSite(site("AU", code), db).electricity.value;
        assert.close(value("07"), 0.85, 1e-9);
        assert.close(value("02"), 0.67, 1e-9);
        assert.close(value("06"), 0.24, 1e-9);
        assert.close(value("08"), 0.55, 1e-9);
    });

    test("other countries use Ember, fuels a world default, district heat nothing", async () => {
        const db = await loadEnergyDb();
        const f = factorsForSite(site("CL", "12"), db);
        assert.equal(f.electricity.source.id, "ember");
        assert.equal(f.electricity.level, "country");
        assert.equal(f.gas.level, "world");
        assert.equal(f.district_heat, null);
        assert.equal(f.district_cooling, null);
        assert.ok(factorsForSite(site("ZZ"), db).electricity.fallback);
    });
});
