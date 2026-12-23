// Heating and cooling systems: delivered energy by carrier and end use (src/hvac.js), and the
// committed system data (data/hvac/).

import { CARRIERS, DEFAULT_SYSTEMS, deliveredEnergy, emptySystems, loadSystemDb, seasonalEfficiency, SystemDb, sumDelivered, validateSystem } from "../../src/hvac.js";
import { demand } from "../../src/thermal.js";
import { assert, describe, test } from "./harness.js";

/** A small system database for hand calculations. */
function testDb() {
    const db = new SystemDb();
    const base = { metric: "Seasonal efficiency", rating: "Definition", reference: "test" };
    db.add({ id: "test", name: "Test" }, [
        { ...base, id: "heating/boiler", name: "Boiler", service: "heating", carrier: "gas", efficiency: 0.9 },
        { ...base, id: "heating/hp", name: "Heat pump", service: "heating", carrier: "electricity", efficiency: 3.5, metric: "SCOP" },
        { ...base, id: "heating/ducted-hp", name: "Ducted heat pump", service: "heating", carrier: "electricity", efficiency: 4, metric: "SCOP", distribution_efficiency: 0.8, auxiliary_fraction: 0.05 },
        { ...base, id: "heating/none", name: "No heating", service: "heating", carrier: "none", efficiency: 1, metric: "None" },
        { ...base, id: "cooling/split", name: "Split", service: "cooling", carrier: "electricity", efficiency: 4, metric: "SEER" },
        { ...base, id: "cooling/district", name: "District", service: "cooling", carrier: "district_cooling", efficiency: 1 },
    ]);
    return db;
}

/** A demand whose months sum to the annual: heating in the cool months, cooling in the warm ones. */
const DEMAND = {
    heating: 9000,
    cooling: 1200,
    heatingMonthly: [1500, 1400, 1000, 600, 300, 0, 0, 0, 300, 900, 1400, 1600],
    coolingMonthly: [0, 0, 0, 0, 100, 200, 300, 300, 200, 100, 0, 0],
};
const sum = (a) => a.reduce((s, v) => s + v, 0);

describe("delivered energy", () => {
    test("a gas boiler divides the heating demand by its efficiency", () => {
        const d = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/boiler", cooling: "cooling/split" }, testDb());
        assert.close(d.byCarrier.gas.annual, 9000 / 0.9, 1e-9);
        assert.close(d.byCarrier.electricity.annual, 1200 / 4, 1e-9);
        assert.close(d.annual, 10000 + 300, 1e-9);
        assert.equal(d.byEndUse.heating.carrier, "gas");
        assert.equal(d.byEndUse.cooling.carrier, "electricity");
        assert.ok(d.complete);
        assert.deepEqual(Object.keys(d.byCarrier), ["electricity", "gas"], "keys follow CARRIERS order");
    });

    test("switching to a heat pump moves heating to electricity, divided by SCOP", () => {
        const db = testDb();
        const gas = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/boiler" }, db);
        const hp = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/hp" }, db);
        assert.equal(hp.byCarrier.gas, undefined);
        assert.close(hp.byEndUse.heating.annual, 9000 / 3.5, 1e-9);
        assert.close(gas.byEndUse.heating.annual / hp.byEndUse.heating.annual, 3.5 / 0.9, 1e-12);
    });

    test("monthly values sum to the annual, per carrier and in total", () => {
        const d = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/ducted-hp", cooling: "cooling/split" }, testDb());
        for (const c of Object.values(d.byCarrier)) assert.close(sum(c.monthly), c.annual, 1e-9);
        assert.close(sum(d.monthly), d.annual, 1e-9);
        assert.close(d.monthly[0], 1500 / (4 * 0.8) + 1500 * 0.05, 1e-9);
    });

    test("distribution efficiency and auxiliary electricity", () => {
        const d = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/ducted-hp" }, testDb());
        assert.close(d.byEndUse.heating.overall, 3.2, 1e-12);
        assert.close(d.byEndUse.heating.annual, 9000 / 3.2, 1e-9);
        assert.close(d.byEndUse.auxiliary.annual, 450, 1e-9);
        assert.close(d.byCarrier.electricity.annual, 9000 / 3.2 + 450, 1e-9);
    });

    test("a building's own efficiency overrides the system's", () => {
        const db = testDb();
        const d = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/hp", heatingEfficiency: 4.5 }, db);
        assert.close(d.byEndUse.heating.annual, 2000, 1e-9);
        assert.ok(d.byEndUse.heating.overridden);
        for (const bad of [null, 0, -1, "3"]) {
            const e = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/hp", heatingEfficiency: bad }, db);
            assert.close(e.byEndUse.heating.annual, 9000 / 3.5, 1e-9, `override ${bad}`);
            assert.ok(!e.byEndUse.heating.overridden);
        }
        assert.equal(seasonalEfficiency({ efficiency: 3 }, 2.5), 2.5);
    });

    test("no system with demand is incomplete; 'none' is complete with no energy", () => {
        const db = testDb();
        const unset = deliveredEnergy(DEMAND, emptySystems(), db);
        assert.ok(!unset.complete);
        assert.equal(unset.annual, 0);
        assert.ok(unset.byEndUse.heating.unset);
        const none = deliveredEnergy({ ...DEMAND, cooling: 0, coolingMonthly: Array(12).fill(0) }, { ...emptySystems(), heating: "heating/none" }, db);
        assert.ok(none.complete, "no cooling demand needs no cooling system");
        assert.equal(none.annual, 0);
        assert.deepEqual(none.byCarrier, {});
    });

    test("a system that no longer exists is missing and incomplete", () => {
        const d = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/gone", cooling: "cooling/split" }, testDb());
        assert.ok(d.byEndUse.heating.missing);
        assert.ok(!d.complete);
    });

    test("without a climate there is no result", () => {
        assert.equal(deliveredEnergy(null, { ...emptySystems(), heating: "heating/hp" }, testDb()), null);
    });

    test("it takes thermal.js demand() directly", () => {
        const climate = { hdd: { annual: 2000, monthly: [400, 300, 200, 100, 0, 0, 0, 0, 100, 200, 300, 400] }, cdd: { annual: 100, monthly: [0, 0, 0, 0, 0, 20, 30, 30, 20, 0, 0, 0] } };
        const q = demand(250, climate); // H = 250 W/K
        const d = deliveredEnergy(q, { ...emptySystems(), heating: "heating/hp", cooling: "cooling/district" }, testDb());
        assert.close(d.byEndUse.heating.annual, (24 * 250 * 2000) / 1000 / 3.5, 1e-9);
        assert.close(d.byCarrier.district_cooling.annual, (24 * 250 * 100) / 1000, 1e-9);
    });
});

describe("site totals", () => {
    test("sumDelivered adds carriers, end uses and months", () => {
        const db = testDb();
        const a = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/boiler", cooling: "cooling/split" }, db);
        const b = deliveredEnergy(DEMAND, { ...emptySystems(), heating: "heating/hp", cooling: "cooling/split" }, db);
        const s = sumDelivered([a, null, b]);
        assert.close(s.annual, a.annual + b.annual, 1e-9);
        assert.close(s.byCarrier.electricity.annual, a.byCarrier.electricity.annual + b.byCarrier.electricity.annual, 1e-9);
        assert.close(s.byCarrier.gas.annual, 10000, 1e-9);
        assert.close(s.byEndUse.heating.demand, 18000, 1e-9);
        assert.equal(s.byEndUse.heating.carrier, null, "mixed carriers");
        assert.equal(s.byEndUse.cooling.carrier, "electricity");
        assert.close(sum(s.monthly), s.annual, 1e-9);
        assert.ok(s.complete);
        assert.ok(!sumDelivered([a, deliveredEnergy(DEMAND, emptySystems(), db)]).complete);
        assert.equal(sumDelivered([null]), null);
    });
});

describe("system data", () => {
    test("validateSystem catches the usual mistakes", () => {
        const good = { id: "heating/x", name: "X", service: "heating", carrier: "gas", efficiency: 0.9, metric: "Seasonal efficiency", rating: "Product", reference: "EPD" };
        assert.deepEqual(validateSystem(good), []);
        assert.ok(validateSystem({ ...good, service: "cooling" }).length, "id and service");
        assert.ok(validateSystem({ ...good, carrier: "coal" }).length, "carrier");
        assert.ok(validateSystem({ ...good, efficiency: 0 }).length, "efficiency");
        assert.ok(validateSystem({ ...good, reference: "" }).length, "reference");
        assert.ok(validateSystem({ ...good, distribution_efficiency: 1.2 }).length, "distribution");
    });

    test("the committed data loads, validates and has the defaults", async () => {
        const db = await loadSystemDb();
        const heating = db.all("heating");
        const cooling = db.all("cooling");
        assert.ok(heating.length > 3 && cooling.length > 3);
        for (const s of db.all()) {
            assert.deepEqual(validateSystem(s), [], s.id);
            assert.ok(s.carrier === "none" || s.carrier in CARRIERS, s.id);
        }
        assert.equal(heating.at(-1).carrier, "none", "'no system' is listed last");
        for (const id of Object.values(DEFAULT_SYSTEMS)) assert.ok(db.get(id), id);
        assert.equal(db.get(DEFAULT_SYSTEMS.heating).carrier, "electricity");
    });

    test("a later source replaces an entry with the same id", () => {
        const db = testDb();
        db.add({ id: "custom", name: "Custom" }, [{ ...db.get("heating/hp"), efficiency: 4.2, rating: "Product" }]);
        assert.equal(db.get("heating/hp").efficiency, 4.2);
        assert.equal(db.get("heating/hp").source, "custom");
        assert.equal(db.all("heating").length, 4);
    });
});
