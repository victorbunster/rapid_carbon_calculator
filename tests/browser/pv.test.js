// Roof PV (src/pv.js): kWp, plane selection, generation against PVWatts, the monthly balance,
// and delivered energy net of PV for operational carbon.

import { deliveredEnergy, emptySystems, SystemDb } from "../../src/hvac.js";
import { EnergyDb, factorsForSite, operationalCarbon } from "../../src/operational.js";
import { emptyPv, facesAway, INVERTER_EFFICIENCY, netOfPv, normalisePv, pvBalance, pvGeneration, temperatureFactors } from "../../src/pv.js";
import { planeIrradiation } from "../../src/solar.js";
import { assert, describe, test } from "./harness.js";

const sum = (a) => a.reduce((s, v) => s + v, 0);

/** Melbourne: PVWatts' horizontal irradiation (see solar.test.js) and typical mean daily maxima. */
const MELBOURNE = {
    radiation: { monthly: [214.7, 172.5, 153.0, 103.3, 63.1, 54.7, 61.9, 85.8, 110.9, 165.7, 177.6, 196.5] },
    temperature: { monthlyMeanMax: [26, 26, 24, 20, 17, 14, 13.5, 15, 17, 20, 22, 24] },
};
const LAT = -37.67;
const on = (more = {}) => ({ ...emptyPv(), enabled: true, ...more });

describe("PV generation", () => {
    test("kWp = panel area × efficiency; a pitched plane uses its usable share", () => {
        const g = pvGeneration(on({ efficiency: 0.2 }), [{ area: 100, tilt: 30, bearing: 0 }], MELBOURNE, LAT, 0);
        assert.close(g.panelArea, 100 * 0.8, 1e-9);
        assert.close(g.kWp, 100 * 0.8 * 0.2, 1e-9);
        assert.close(g.inverterKw, g.kWp / 1.2, 1e-9);
    });

    test("a flat roof takes racked rows: usable share × ground coverage ratio, tilted to the equator", () => {
        const g = pvGeneration(on({ flatTilt: 10, gcr: 0.7 }), [{ area: 1000, tilt: 0, bearing: 0 }], MELBOURNE, LAT, 0);
        assert.close(g.panelArea, 1000 * 0.6 * 0.7, 1e-9);
        assert.equal(g.planes[0].panelTilt, 10);
        assert.equal(g.planes[0].panelBearing, 0, "north in the southern hemisphere");
        const laid = pvGeneration(on({ flatTilt: 0 }), [{ area: 1000, tilt: 0, bearing: 0 }], MELBOURNE, LAT, 0);
        assert.close(laid.panelArea, 600, 1e-9, "flat-laid panels need no row spacing");
    });

    test("generation = POA × kWp × (1 − losses) × inverter × temperature factor", () => {
        const g = pvGeneration(on({ planes: "all", usableFraction: 1, efficiency: 0.2 }), [{ area: 5, tilt: 30, bearing: 0 }], MELBOURNE, LAT, 0);
        const poa = planeIrradiation(MELBOURNE.radiation.monthly, LAT, 30, 0).monthly;
        const tf = temperatureFactors(poa, LAT, MELBOURNE.temperature, -0.0037);
        g.monthly.forEach((v, m) => assert.close(v, poa[m] * 1 * 0.86 * INVERTER_EFFICIENCY * tf[m], 1e-9));
        assert.close(sum(g.monthly), g.annual, 1e-9);
    });

    test("Melbourne, 30° north: within 5 % of PVWatts' 1374 kWh/kWp·yr (14 % losses, 24 Dec 2026)", () => {
        const g = pvGeneration(on({ planes: "all", usableFraction: 1 }), [{ area: 5, tilt: 30, bearing: 0 }], MELBOURNE, LAT, 0);
        assert.close(g.specificYield / 1374, 1, 0.05, `${g.specificYield.toFixed(0)} kWh/kWp`);
    });

    test("a gable with its ridge east–west: north plane only in the south, south plane only in the north", () => {
        const gable = [{ area: 50, tilt: 30, bearing: 0 }, { area: 50, tilt: 30, bearing: 180 }];
        const south = pvGeneration(on(), gable, MELBOURNE, LAT, 0);
        assert.deepEqual(south.planes.map((p) => [p.bearing, p.used]), [[0, true], [180, false]]);
        const north = pvGeneration(on(), gable, MELBOURNE, 51.5, 0);
        assert.deepEqual(north.planes.map((p) => [p.bearing, p.used]), [[0, false], [180, true]]);
        const all = pvGeneration(on({ planes: "all" }), gable, MELBOURNE, LAT, 0);
        assert.ok(all.planes.every((p) => p.used));
    });

    test("true bearings use the site's north; east and west planes count as facing the equator", () => {
        const g = pvGeneration(on(), [{ area: 50, tilt: 30, bearing: 90 }], MELBOURNE, LAT, 90);
        assert.equal(g.planes[0].bearing, 0, "model 90° with north at 90° faces true north");
        assert.ok(!facesAway(30, 90, LAT) && !facesAway(30, 270, LAT));
        assert.ok(facesAway(30, 180, LAT) && !facesAway(3, 180, LAT), "a nearly flat plane never faces away");
    });

    test("hotter months lose more to temperature", () => {
        const tf = temperatureFactors([150, 150], LAT, { monthlyMeanMax: [35, 10] }, -0.0037);
        assert.ok(tf[0] < tf[1]);
        assert.deepEqual(temperatureFactors([150], LAT, null, -0.0037), [1]);
    });

    test("off, or no radiation: null; normalisePv fills defaults and drops bad values", () => {
        assert.equal(pvGeneration(emptyPv(), [{ area: 10, tilt: 0, bearing: 0 }], MELBOURNE, LAT), null);
        assert.equal(pvGeneration(on(), [{ area: 10, tilt: 0, bearing: 0 }], {}, LAT), null);
        assert.deepEqual(normalisePv(undefined), emptyPv());
        const n = normalisePv({ enabled: true, efficiency: 3, planes: "x", usableFraction: 0.5 });
        assert.equal(n.enabled, true);
        assert.equal(n.efficiency, 0.2);
        assert.equal(n.planes, "equatorFacing");
        assert.equal(n.usableFraction, 0.5);
    });
});

describe("PV balance and operational carbon", () => {
    test("self-use + export = PV; self-use + import = use", () => {
        const pv = [100, 80, 60, 40, 20, 10, 10, 20, 40, 60, 80, 100];
        const use = [50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50, 50];
        const b = pvBalance(pv, use);
        pv.forEach((g, m) => {
            assert.close(b.selfUse[m] + b.export[m], g, 1e-12);
            assert.close(b.selfUse[m] + b.import[m], use[m], 1e-12);
        });
        assert.equal(b.export[0], 50);
        assert.equal(b.import[5], 40);
        assert.close(b.exportAnnual, sum(b.export), 1e-12);
    });

    test("PV lowers net electricity and the operational carbon; export is reported, not subtracted", () => {
        const db = new SystemDb();
        db.add({ id: "t", name: "T" }, [
            { id: "heating/hp", name: "HP", service: "heating", carrier: "electricity", efficiency: 3, metric: "SCOP", rating: "Definition", reference: "t" },
            { id: "cooling/split", name: "Split", service: "cooling", carrier: "electricity", efficiency: 4, metric: "SEER", rating: "Definition", reference: "t" },
        ]);
        const demand = { heating: 6000, cooling: 1200, heatingMonthly: [0, 0, 300, 600, 900, 1200, 1200, 900, 600, 300, 0, 0], coolingMonthly: [300, 300, 150, 0, 0, 0, 0, 0, 0, 150, 0, 300] };
        const d = deliveredEnergy(demand, { ...emptySystems(), heating: "heating/hp", cooling: "cooling/split" }, db);
        const pv = Array(12).fill(150);
        const net = netOfPv(d, pv);
        const b = pvBalance(pv, d.byCarrier.electricity.monthly);
        assert.close(net.byCarrier.electricity.annual, b.importAnnual, 1e-9);
        assert.close(net.byEndUse.heating.annual + net.byEndUse.cooling.annual, b.importAnnual, 1e-9, "end uses still add up");
        assert.ok(b.exportAnnual > 0, "summer months export");
        const edb = new EnergyDb();
        edb.add({ id: "x", name: "X" }, [{ id: "electricity/world", carrier: "electricity", area: "World", scope1_2: 0.5, scope3: 0.1, total: 0.6, year: 2026 }]);
        const f = factorsForSite({}, edb);
        const before = operationalCarbon(d, f);
        const after = operationalCarbon(net, f);
        assert.close(after.kg, b.importAnnual * 0.6, 1e-9);
        assert.ok(after.kg < before.kg);
        assert.close(before.kg - after.kg, b.selfUseAnnual * 0.6, 1e-9, "only self-used PV comes off");
    });

    test("no PV leaves delivered energy unchanged; no electricity exports it all", () => {
        const d = { byCarrier: { gas: { annual: 120, monthly: Array(12).fill(10) } }, byEndUse: { heating: { annual: 120, monthly: Array(12).fill(10), carrier: "gas" } }, annual: 120, monthly: Array(12).fill(10), complete: true };
        const net = netOfPv(d, Array(12).fill(5));
        assert.equal(net.byCarrier.gas.annual, 120);
        assert.equal(net.pv.exportAnnual, 60);
        assert.equal(netOfPv(null, []), null);
    });
});
