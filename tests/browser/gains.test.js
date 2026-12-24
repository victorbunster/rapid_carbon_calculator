// Windows in the energy demand (src/gains.js, thermal.js buildingDemand): the utilisation factors
// of SAP 10.2 Tables 9a and 10a, the monthly method against hand sums, solar gains by orientation
// and overshading, the glazing g-value (declared or by SAP Table 6b), the window elements the
// layout records, and the settings older projects open with.

import { Arena, initKernel } from "../../src/kernel.js";
import { generateBuilding, newBuilding } from "../../src/massing.js";
import { normaliseProject } from "../../src/project.js";
import { defaultProject } from "../../src/massing.js";
import { DAYS_IN_MONTH } from "../../src/solar.js";
import { buildingDemand, demand } from "../../src/thermal.js";
import { applyWindows } from "../../src/windows.js";
import {
    coolingUtilisation, DEFAULT_GAINS, GLAZING_G, heatingUtilisation, internalGains, monthlyDemand, normaliseGains, OVERSHADING, solarGains, sumDemands, THERMAL_MASS, windowSolar,
} from "../../src/gains.js";
import { assert, describe, test } from "./harness.js";

/** Melbourne: PVWatts' horizontal irradiation (as pv.test.js) and rounded monthly mean temperatures. */
const LAT = -37.8;
const RAD = [214.7, 172.5, 153.0, 103.3, 63.1, 54.7, 61.9, 85.8, 110.9, 165.7, 177.6, 196.5];
const TEMPS = [21, 21, 19, 16, 13.5, 11, 10.5, 11.5, 13, 15, 17, 19.5];
const CLIMATE = {
    hdd: { base: 18, annual: 1200, monthly: [10, 10, 40, 80, 140, 210, 230, 200, 150, 90, 40, 0] },
    cdd: { base: 18, annual: 150, monthly: [50, 45, 25, 5, 0, 0, 0, 0, 0, 5, 10, 10] },
    temperature: { annualMean: 15.6, monthlyMean: TEMPS },
    radiation: { annual: 1560, monthly: RAD },
};
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const settings = (over = {}) => normaliseGains({ ...DEFAULT_GAINS, ...over });

describe("gains: utilisation factors (SAP 10.2 Tables 9a and 10a)", () => {
    test("heating: (1 − γ^a) / (1 − γ^(a+1)), a/(a+1) at γ = 1, 1 for no gains", () => {
        assert.close(heatingUtilisation(2, 2), 3 / 7, 1e-12, "γ 2, a 2");
        assert.close(heatingUtilisation(0.5, 2), (1 - 0.25) / (1 - 0.125), 1e-12, "γ 0.5, a 2");
        assert.close(heatingUtilisation(1, 3), 0.75, 1e-12, "γ 1");
        assert.close(heatingUtilisation(1 + 1e-10, 3), 0.75, 1e-9, "near 1 is stable");
        assert.equal(heatingUtilisation(0, 2), 1);
        assert.ok(heatingUtilisation(0.01, 2) > 0.99, "small gains are all useful");
    });

    test("cooling: (1 − γ^−a) / (1 − γ^−(a+1)), 1 when the loss is negative", () => {
        assert.close(coolingUtilisation(0.5, 2), 3 / 7, 1e-12, "γ 0.5, a 2");
        assert.close(coolingUtilisation(1, 3), 0.75, 1e-12, "γ 1");
        assert.equal(coolingUtilisation(-2, 2), 1);
        assert.ok(coolingUtilisation(100, 2) > 0.99, "large gains use all the losses");
    });

    test("utilisation falls as gains grow and rises with thermal mass (a)", () => {
        assert.ok(heatingUtilisation(1.5, 2) < heatingUtilisation(0.5, 2));
        assert.ok(heatingUtilisation(1.5, 4) > heatingUtilisation(1.5, 2));
    });
});

describe("gains: monthly method", () => {
    test("with no gains: heating = Σ 0.024 n H (Ti − Te)+, cooling = Σ 0.024 n H (Te − Tc)+", () => {
        const H = 300;
        const temps = [...TEMPS.slice(0, 11), 27]; // a December above the cooling set point
        const d = monthlyDemand(H, 500, temps, 0, null, settings());
        const heat = sum(temps.map((t, m) => 0.024 * DAYS_IN_MONTH[m] * H * Math.max(0, 20 - t)));
        const cool = sum(temps.map((t, m) => 0.024 * DAYS_IN_MONTH[m] * H * Math.max(0, t - 24)));
        assert.close(d.heating, heat, 1e-6);
        assert.close(d.cooling, cool, 1e-6);
        assert.ok(cool > 0, "the hot month needs cooling");
        assert.close(sum(d.heatingMonthly), d.heating, 1e-9);
    });

    test("gains cut heating and add cooling; demand never goes negative", () => {
        const none = monthlyDemand(300, 500, TEMPS, 0, null, settings());
        const some = monthlyDemand(300, 500, TEMPS, 2000, null, settings());
        const lots = monthlyDemand(300, 500, TEMPS, 50000, null, settings());
        assert.ok(some.heating < none.heating && some.cooling > none.cooling);
        assert.ok(lots.heatingMonthly.every((q) => q >= 0) && lots.coolingMonthly.every((q) => q >= 0));
        assert.close(lots.heating, 0, 1, "gains far above the losses leave no heating");
        assert.close(some.internal, sum(DAYS_IN_MONTH) * 24 * 2, 1e-6, "2 kW all year, kWh");
    });

    test("heavier thermal mass uses more of the gains: less heating and cooling", () => {
        const light = monthlyDemand(300, 500, TEMPS, 3000, null, settings({ mass: "light" }));
        const heavy = monthlyDemand(300, 500, TEMPS, 3000, null, settings({ mass: "heavy" }));
        assert.close(light.tau, (THERMAL_MASS.light.tmp * 500) / (3.6 * 300), 1e-9, "τ = TMP × GFA / (3.6 H)");
        assert.ok(heavy.heating < light.heating && heavy.cooling < light.cooling);
    });

    test("set points: a warmer heating set point needs more heat, a warmer cooling one less cooling", () => {
        const base = monthlyDemand(300, 500, TEMPS, 3000, null, settings());
        assert.ok(monthlyDemand(300, 500, TEMPS, 3000, null, settings({ heatingSetpoint: 22 })).heating > base.heating);
        assert.ok(monthlyDemand(300, 500, TEMPS, 3000, null, settings({ coolingSetpoint: 26 })).cooling < base.cooling);
    });

    test("internal gains by use, W: GFA by use × W/m²; an unknown use counts as residential", () => {
        assert.close(internalGains({ office: 100, residential: 50 }, { office: 7, residential: 4 }), 900, 1e-12);
        assert.close(internalGains({ other: 10 }, { residential: 4 }), 40, 1e-12);
    });

    test("sumDemands adds buildings, annual and monthly", () => {
        const a = monthlyDemand(300, 500, TEMPS, 2000, null, settings());
        const b = monthlyDemand(100, 200, TEMPS, 800, null, settings());
        const s = sumDemands([a, null, b]);
        assert.close(s.heating, a.heating + b.heating, 1e-9);
        assert.close(s.coolingMonthly[0], a.coolingMonthly[0] + b.coolingMonthly[0], 1e-9);
        assert.equal(s.method, "monthly");
        assert.equal(sumDemands([]), null);
    });
});

describe("gains: windows", () => {
    const glazing = { g: 0.76, frame: 0.2 };
    const one = (bearing, north = 0, over = {}) => solarGains([{ area: 10, bearing, slot: "window" }], () => glazing, RAD, LAT, north, over);

    test("solar gain = 0.9 × A × g × (1 − frame) × Z × I, by month, in W", () => {
        const s = one(0);
        const annualK = sum(s.heating.map((w, m) => (w * 24 * DAYS_IN_MONTH[m]) / 1000)); // kWh with Z heating
        const glass = s.byOrientation.N.annual; // kWh before Z
        assert.close(annualK, glass * OVERSHADING.average.heating, 1e-6);
        assert.close(s.cooling[0] / s.heating[0], OVERSHADING.average.cooling / OVERSHADING.average.heating, 1e-12);
        assert.equal(s.byOrientation.N.area, 10);
    });

    test("in the southern hemisphere a north window gains more than a south one; turning north swaps them", () => {
        const north = one(0).byOrientation.N.annual;
        const south = one(180).byOrientation.S.annual;
        assert.ok(north > 1.5 * south, `north ${north.toFixed(0)} vs south ${south.toFixed(0)} kWh`);
        // The site turned 180°: the façade at model bearing 0 now faces south.
        assert.close(one(0, 180).byOrientation.S.annual, south, 1e-9);
    });

    test("overshading: heavy cuts gains to 0.3 for heating; very little leaves them", () => {
        const avg = sum(one(0).heating);
        assert.close(sum(one(0, 0, { overshading: "heavy" }).heating), (avg * 0.3) / 0.77, 1e-6);
        assert.close(sum(one(0, 0, { overshading: "little" }).heating), avg / 0.77, 1e-6);
    });

    test("windows with no glazing are left out and mark the gains incomplete", () => {
        const s = solarGains([{ area: 10, bearing: 0, slot: "window" }], () => null, RAD, LAT, 0);
        assert.equal(s.complete, false);
        assert.equal(sum(s.heating), 0);
    });

    test("windowSolar: declared g, else SAP Table 6b by panes and low-E; the frame share from the frame", () => {
        const glass = { material: "nabers/glazing/glass-treated-or-untreated", thickness: 6 };
        const gap = (e) => ({ name: "Argon gap", kind: "gas", thickness: 12, ...(e ? { emissivity: [0.84, 0.04] } : {}) });
        assert.deepEqual(windowSolar({ glazing_g: 0.4, frame: { fraction: 0.25 }, layers: [glass] }), { g: 0.4, frame: 0.25, source: "declared", basis: "declared g" });
        assert.equal(windowSolar({ layers: [glass], frame: { fraction: 0.3 } }).g, GLAZING_G.single);
        assert.equal(windowSolar({ layers: [glass, gap(false), glass] }).g, GLAZING_G.double);
        assert.equal(windowSolar({ layers: [glass, gap(true), glass] }).g, GLAZING_G.doubleLowE);
        assert.equal(windowSolar({ name: "Low-E triple", layers: [glass, gap(false), glass, gap(false), glass] }).g, GLAZING_G.tripleLowE);
        assert.equal(windowSolar({ layers: [glass] }).source, "estimated");
        assert.equal(windowSolar(null), null);
    });
});

let ready = null;
async function metricsOf(over) {
    ready ??= initKernel();
    await ready;
    const b = newBuilding(over);
    const arena = new Arena();
    try {
        return { b, m: generateBuilding(b, arena).metrics };
    } finally {
        arena.dispose();
    }
}
// 15 × 30 m rectangle, 2 storeys of 3 m: edges 1 S (15 m), 2 E (30 m), 3 N (15 m), 4 W (30 m).
const RECT = { footprint: "rect", width: 15, depth: 30, towerFloors: 2, towerF2F: 3, wwr: 30 };

describe("gains: buildings", () => {
    test("the window layout records each façade's windows with its bearing; they add up to the window area", async () => {
        const { b, m } = await metricsOf({ ...RECT, windowMode: "orientation", wwrByOrientation: { N: 60, E: 20, S: 10, W: 20 } });
        applyWindows(b, m, 0);
        assert.close(sum(m.windowElements.map((w) => w.area)), m.windowArea, 1e-9);
        assert.ok(m.windowElements.every((w) => w.slot === "window"));
    });

    test("more north glass in Melbourne: less heating, more cooling", async () => {
        const demandOf = async (wwr) => {
            const { b, m } = await metricsOf({ ...RECT, windowMode: "orientation", wwrByOrientation: { N: wwr, E: 20, S: 20, W: 20 } });
            applyWindows(b, m, 0);
            const h = { H: 1500, gfa: m.gfa }; // H held fixed: only the gains change
            return buildingDemand(h, m, CLIMATE, DEFAULT_GAINS, { solarOf: () => ({ g: 0.76, frame: 0.2 }), latitude: LAT, north: 0 });
        };
        const small = await demandOf(10);
        const large = await demandOf(60);
        assert.ok(large.heating < small.heating, "north glass offsets heating");
        assert.ok(large.cooling > small.cooling, "and adds cooling");
        assert.ok(large.solarHeating > small.solarHeating);
    });

    test("degree days when chosen, or when the climate has no monthly temperatures", async () => {
        const { b, m } = await metricsOf(RECT);
        applyWindows(b, m, 0);
        const h = { H: 1500, gfa: m.gfa };
        const dd = buildingDemand(h, m, CLIMATE, { ...DEFAULT_GAINS, method: "degreeDays" });
        assert.deepEqual(dd, demand(1500, CLIMATE));
        const noTemps = buildingDemand(h, m, { ...CLIMATE, temperature: { annualMean: 15 } }, DEFAULT_GAINS);
        assert.equal(noTemps.method, "degreeDays");
        assert.ok(noTemps.fallback);
        const noSun = buildingDemand(h, m, { ...CLIMATE, radiation: undefined }, DEFAULT_GAINS);
        assert.equal(noSun.method, "monthly");
        assert.ok(noSun.noRadiation && noSun.solarHeating === 0);
        assert.equal(buildingDemand(h, m, null, DEFAULT_GAINS), null);
    });
});

describe("gains: settings", () => {
    test("older projects open with the monthly method and the default gains; values are clamped", () => {
        const p = normaliseProject({ ...defaultProject(), thermal: { ach: 0.8 } });
        assert.equal(p.thermal.ach, 0.8);
        assert.equal(p.thermal.method, "monthly");
        assert.deepEqual(p.thermal.internalGains, DEFAULT_GAINS.internalGains);
        const s = normaliseGains({ heatingSetpoint: 99, coolingSetpoint: 10, mass: "bogus", overshading: "heavy", internalGains: { office: -3 } });
        assert.equal(s.heatingSetpoint, 30);
        assert.equal(s.coolingSetpoint, 30, "never below the heating set point");
        assert.equal(s.mass, "medium");
        assert.equal(s.overshading, "heavy");
        assert.equal(s.internalGains.office, 0);
        assert.equal(normaliseGains({ method: "degreeDays" }).method, "degreeDays");
    });
});
