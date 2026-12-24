// Embodied carbon of roof PV (src/pvCarbon.js): quantities from a PV result, factor units,
// missing factors, user factors, and the payback; plus the committed PV estimates.

import { FactorDb, loadFactorDb } from "../../src/factors.js";
import { emptyPv, normalisePv, pvGeneration } from "../../src/pv.js";
import { PV_ITEMS, pvCarbon, pvPayback } from "../../src/pvCarbon.js";
import { assert, describe, test } from "./harness.js";

const byKey = (c) => Object.fromEntries(c.rows.map((r) => [r.item.key, r]));

/** A PV result by hand: 60 m² of panels on a pitched plane, 40 m² on a flat one. */
const PV = {
    planes: [
        { used: true, flat: false, panelArea: 60 },
        { used: true, flat: true, panelArea: 40 },
        { used: false, flat: false, panelArea: 0 },
    ],
    panelArea: 100,
    kWp: 20,
    inverterKw: 20 / 1.2,
    annual: 26000,
};

/** The default factors with round numbers. */
function testDb(extra = []) {
    const f = (id, unit, v) => ({ id, name: id, type: "Solar PV", declared_unit: unit, gwp: { per_unit: { default: v } } });
    return new FactorDb().add({ id: "test", name: "Test" }, [
        f("estimate/pv/module-mono-topcon-double-glass", "m2", 90),
        f("estimate/pv/mounting-pitched-roof", "m2", 92),
        f("estimate/pv/mounting-flat-roof", "m2", 77),
        f("estimate/pv/inverter-string", "kW", 92),
        ...extra,
    ]);
}

describe("PV embodied carbon", () => {
    test("four items with quantities from the PV result: modules and mounting m², inverters kW", () => {
        const c = pvCarbon(PV, null, testDb());
        const r = byKey(c);
        assert.deepEqual(Object.keys(r), ["modules", "mountingPitched", "mountingFlat", "inverter"]);
        assert.equal(r.modules.quantity, 100);
        assert.equal(r.mountingPitched.quantity, 60);
        assert.equal(r.mountingFlat.quantity, 40);
        assert.close(r.inverter.quantity, 20 / 1.2, 1e-12);
        assert.equal(r.modules.unit, "m2");
        assert.equal(r.inverter.unit, "kW");
        assert.close(c.kg, 100 * 90 + 60 * 92 + 40 * 77 + (20 / 1.2) * 92, 1e-9);
        assert.ok(c.complete);
    });

    test("a module factor per kW uses kWp", () => {
        const db = testDb([{ id: "custom/pv/module-per-kwp", name: "Module EPD per kWp", type: "Solar PV", declared_unit: "kW", gwp: { per_unit: { default: 400 } } }]);
        const r = byKey(pvCarbon(PV, { modules: "custom/pv/module-per-kwp" }, db));
        assert.equal(r.modules.quantity, 20);
        assert.equal(r.modules.kg, 8000);
        assert.ok(r.modules.overridden);
    });

    test("a factor whose unit doesn't fit, or a missing factor, leaves the total incomplete", () => {
        const db = testDb([{ id: "custom/pv/inverter-each", name: "Inverter each", type: "Solar PV", declared_unit: "unit", gwp: { per_unit: { default: 900 } } }]);
        const bad = pvCarbon(PV, { inverter: "custom/pv/inverter-each" }, db);
        assert.equal(byKey(bad).inverter.kg, null);
        assert.ok(/per unit/.test(byKey(bad).inverter.problem));
        assert.ok(!bad.complete);
        const gone = pvCarbon(PV, { modules: "custom/pv/deleted" }, testDb());
        assert.equal(byKey(gone).modules.problem, "factor not found");
        assert.ok(!gone.complete);
        assert.close(gone.kg, 60 * 92 + 40 * 77 + (20 / 1.2) * 92, 1e-9, "the other items still count");
    });

    test("an item with nothing to count needs no factor", () => {
        const pitchedOnly = { ...PV, planes: [{ used: true, flat: false, panelArea: 100 }] };
        const c = pvCarbon(pitchedOnly, { mountingFlat: "custom/pv/deleted" }, testDb());
        assert.equal(byKey(c).mountingFlat.kg, 0);
        assert.ok(c.complete);
    });

    test("no PV: no rows and no carbon", () => {
        assert.deepEqual(pvCarbon(null, null, testDb()), { rows: [], kg: 0, complete: true });
    });

    test("payback = embodied ÷ (generation × grid factor)", () => {
        assert.close(pvPayback(20000, 26000, 0.85), 20000 / (26000 * 0.85), 1e-12);
        assert.equal(pvPayback(20000, 0, 0.85), null);
        assert.equal(pvPayback(20000, 26000, null), null);
    });

    test("service lives are stated with their sources", () => {
        for (const item of PV_ITEMS) {
            assert.ok(item.serviceLife > 0, item.key);
            assert.ok(item.serviceLifeSource.length > 20, item.key);
        }
        assert.equal(PV_ITEMS.find((i) => i.key === "inverter").serviceLife, 15);
    });

    test("factor choices survive normalisePv; old projects get the defaults", () => {
        assert.deepEqual(normalisePv(undefined).factors, emptyPv().factors);
        const n = normalisePv({ enabled: true, factors: { modules: "custom/pv/module-per-kwp", inverter: 3 } });
        assert.equal(n.factors.modules, "custom/pv/module-per-kwp");
        assert.equal(n.factors.inverter, null);
        assert.equal(n.factors.mountingFlat, null);
    });
});

describe("PV embodied carbon with the committed factors", () => {
    test("the defaults exist and give a complete result for a real PV system", async () => {
        const fdb = await loadFactorDb();
        for (const item of PV_ITEMS) {
            const f = fdb.get(item.defaultFactor);
            assert.ok(f, item.defaultFactor);
            assert.equal(f.data_quality.rating, "Estimate");
        }
        const climate = { radiation: { monthly: [214.7, 172.5, 153.0, 103.3, 63.1, 54.7, 61.9, 85.8, 110.9, 165.7, 177.6, 196.5] } };
        const pv = pvGeneration({ ...emptyPv(), enabled: true }, [{ area: 450, tilt: 0, bearing: 0 }], climate, -37.67, 0);
        const c = pvCarbon(pv, null, fdb);
        assert.ok(c.complete);
        const r = byKey(c);
        assert.close(r.modules.quantity, pv.panelArea, 1e-9);
        assert.close(r.mountingFlat.quantity, pv.panelArea, 1e-9);
        assert.equal(r.mountingPitched.quantity, 0);
        assert.close(r.inverter.quantity, pv.inverterKw, 1e-9);
        // 189 m² of panels: about 170 kgCO2e per m² of panel in all.
        assert.close(c.kg / pv.panelArea, 89.7 + 77.2 + (pv.inverterKw / pv.panelArea) * 91.9, 1e-6);
    });
});
