// Whole-life carbon (src/lifecycle.js): the replacement rule at its edges, each module against a
// hand calculation, the timeline, module D kept apart, service lives and waste rates from the
// committed defaults, and the library assemblies.

import { assemblyCalculator } from "../../src/carbon.js";
import { loadFactorDb } from "../../src/factors.js";
import { loadAssemblyDb } from "../../src/assemblies.js";
import { assemblyParts, componentStages, crossover, emptyLifecycle, layerLife, lifeCycle, loadLifecycleDb, normaliseLifecycle, perKg, replacements, stageTotal, transportFactor, wasteFactor, wasteRule } from "../../src/lifecycle.js";
import { assert, describe, test } from "./harness.js";

const ALL = { A4: true, A5: true, B4: true, B6: true, C: true, D: true };
const NONE = { A4: false, A5: false, B4: false, B6: false, C: false, D: false };
const only = (...keys) => ({ ...NONE, ...Object.fromEntries(keys.map((k) => [k, true])) });

/** A minimal defaults file with round numbers. */
const DB = {
    transport: { modes: { road: { kgco2e_per_kg_km: 0.0001 }, sea: { kgco2e_per_kg_km: 0.00001 } }, scenarios: { national: { km: { road: 300 } }, global: { km: { road: 200, sea: 10000 } } }, default_scenario: "national", by_type: { "Solar PV": "global" } },
    waste: { rules: [{ family: "concrete", rate: 0.05, row: "Concrete" }, { match: "plasterboard", rate: 0.225, row: "Plasterboard" }], default: { rate: 0.05, row: "Other" } },
    end_of_life: { c1_kgco2e_per_m2: 3.4, c2_km: { road: 50 }, c34_kgco2e_per_kg: 0.013 },
    service_lives: { rules: [] },
};

/** A part: 1000 kgCO2e, 2000 kg, 30-year life, 5 % waste, 0.03 kgCO2e/kg transport. */
const PART = { group: "Walls", name: "Cladding", kg: 1000, mass: 2000, life: 30, wasteRate: 0.05, a4: 0.03, complete: true };

describe("life cycle: rules", () => {
    test("replacements = ceil(period / life) − 1", () => {
        assert.equal(replacements(60, 30), 1);
        assert.equal(replacements(61, 30), 2);
        assert.equal(replacements(59, 30), 1);
        assert.equal(replacements(60, 15), 3);
        assert.equal(replacements(60, 20), 2);
        assert.equal(replacements(60, 60), 0);
        assert.equal(replacements(60, 80), 0);
        assert.equal(replacements(60, null), 0);
    });

    test("waste factor = 1 / (1 − rate) − 1", () => {
        assert.close(wasteFactor(0.05), 0.0526316, 1e-6);
        assert.close(wasteFactor(0.225), 0.2903226, 1e-6);
        assert.equal(wasteFactor(0), 0);
    });

    test("each module of one part against a hand calculation", () => {
        const { stages, events, complete } = componentStages(PART, 60, ALL, DB);
        const a4 = 2000 * 0.03; // 60
        const c2 = 2000 * 50 * 0.0001; // 10
        const c34 = 2000 * 0.013; // 26
        const a5 = (1 / 0.95 - 1) * (1000 + a4 + c2 + c34);
        assert.equal(stages.A1A3, 1000);
        assert.close(stages.A4, a4, 1e-9);
        assert.close(stages.A5, a5, 1e-9);
        assert.close(stages.C, c2 + c34, 1e-9);
        assert.close(stages.B4, 1000 + a4 + a5 + c2 + c34, 1e-9, "one replacement in 60 years");
        assert.deepEqual(events.map((e) => e.year), [30]);
        assert.ok(complete);
    });

    test("a part without a mass is incomplete once a mass-based module is on", () => {
        const noMass = { ...PART, mass: null };
        assert.ok(!componentStages(noMass, 60, ALL, DB).complete);
        assert.ok(componentStages(noMass, 60, only("B6"), DB).complete, "A1–A3 needs no mass");
        assert.equal(componentStages({ ...PART, kg: null }, 60, NONE, DB).complete, false);
    });
});

describe("life cycle: buildings and the site", () => {
    const building = (over = {}) => ({ name: "A", gfa: 1000, components: [PART, { ...PART, name: "Slab", life: null }], operational: { kgPerYear: 5000, complete: true }, exportCredit: 800, ...over });

    test("A1–A3 and B6 only: total = A1–A3 + period × annual operational", () => {
        const r = lifeCycle({ buildings: [building()], period: 60, modules: only("B6"), db: DB });
        assert.equal(r.total, 2000 + 60 * 5000);
        assert.deepEqual(Object.keys(r.stages), ["A1A3", "A4", "A5", "B4", "B6", "C", "D"]);
        assert.equal(r.stages.D, 0);
        assert.ok(r.complete);
    });

    test("C1 per m² GFA and A5 site activities per m² GFA", () => {
        const r = lifeCycle({ buildings: [building()], period: 60, modules: only("C", "A5"), siteActivities: 20, db: DB });
        const perPart = (1 / 0.95 - 1) * (1000 + 60 + 10 + 26);
        assert.close(r.stages.C, 3.4 * 1000 + 2 * (10 + 26), 1e-9);
        assert.close(r.stages.A5, 20 * 1000 + 2 * perPart, 1e-9);
    });

    test("module D is the export credit over the period, below zero and never in the total", () => {
        const on = lifeCycle({ buildings: [building()], period: 60, modules: ALL, db: DB });
        const off = lifeCycle({ buildings: [building()], period: 60, modules: { ...ALL, D: false }, db: DB });
        assert.equal(on.stages.D, -800 * 60);
        assert.equal(on.total, off.total);
        assert.equal(on.total, stageTotal(on.stages));
        assert.equal(on.timeline.at(-1).total, on.total, "D is not in the timeline total either");
    });

    test("the timeline: upfront at year 0, a step at each replacement, the last value = the stage sum", () => {
        const r = lifeCycle({ buildings: [building(), building({ name: "B", gfa: 500 })], period: 60, modules: ALL, db: DB });
        const t = r.timeline;
        assert.equal(t.length, 61);
        assert.close(t[0].total, r.stages.A1A3 + r.stages.A4 + r.stages.A5, 1e-9);
        assert.close(t[30].byStage.B4 - t[29].byStage.B4, r.stages.B4, 1e-9, "both buildings' replacements at year 30");
        assert.close(t[1].byStage.B6, 2 * 5000, 1e-9);
        assert.close(t.at(-1).total, r.total, 1e-6);
        for (const k of ["A1A3", "A4", "A5", "B4", "B6", "C"]) assert.close(t.at(-1).byStage[k], r.stages[k], 1e-6, k);
        assert.close(r.byBuilding[0].total + r.byBuilding[1].total, r.total, 1e-6);
    });

    test("crossover: the first year operational reaches the embodied carbon to date", () => {
        const r = lifeCycle({ buildings: [building({ components: [{ ...PART, life: null }] })], period: 60, modules: only("B6"), db: DB });
        assert.equal(r.crossover, 1, "5000 a year passes 1000 in the first year");
        const t = [0, 1, 2, 3].map((year) => ({ year, byStage: { A1A3: 100, A4: 0, A5: 0, B4: year >= 2 ? 50 : 0, B6: 60 * year } }));
        assert.equal(crossover(t), 3);
        assert.equal(crossover(t.slice(0, 3)), null);
    });

    test("missing operational carbon makes B6 incomplete; with B6 off it doesn't matter", () => {
        assert.ok(!lifeCycle({ buildings: [building({ operational: null })], period: 60, modules: ALL, db: DB }).complete);
        assert.ok(lifeCycle({ buildings: [building({ operational: null })], period: 60, modules: { ...ALL, B6: false }, db: DB }).complete);
    });

    test("the inverter (15 years) is replaced three times in 60 years", () => {
        const inv = { group: "Roof PV", name: "Inverters", kg: 919, mass: 28.9, life: 15, wasteRate: 0.01, a4: 0.183, complete: true };
        const r = componentStages(inv, 60, ALL, DB);
        assert.deepEqual(r.events.map((e) => e.year), [15, 30, 45]);
    });

    test("settings: defaults and old projects", () => {
        assert.deepEqual(normaliseLifecycle(undefined), emptyLifecycle());
        const n = normaliseLifecycle({ period: 50, modules: { D: false, A4: "yes" }, siteActivities: -3 });
        assert.equal(n.period, 50);
        assert.equal(n.modules.D, false);
        assert.equal(n.modules.A4, true);
        assert.equal(n.siteActivities, 0);
        assert.equal(normaliseLifecycle({ period: 0 }).period, 60);
    });
});

describe("life cycle: the committed defaults", () => {
    test("transport per kg matches IStructE Table 2.5", async () => {
        const db = await loadLifecycleDb();
        const t = db.transport.scenarios;
        assert.close(perKg(db, t.local.km), 0.005, 0.0005);
        assert.close(perKg(db, t.national.km), 0.032, 0.0005);
        assert.close(perKg(db, t.european.km), 0.161, 0.0005);
        assert.close(perKg(db, t.global.km), 0.183, 0.0005);
        assert.equal(transportFactor(db, { type: "Solar PV" }).scenario, "global");
        assert.equal(transportFactor(db, { type: "Concrete in-situ" }).scenario, "local");
        assert.equal(transportFactor(db, { type: "Insulation" }).scenario, "national");
        assert.close(perKg(db, db.end_of_life.c2_km), 0.005, 0.0005);
    });

    test("waste rates follow IStructE Table 2.6", async () => {
        const db = await loadLifecycleDb();
        assert.equal(wasteRule(db, { names: ["Plasterboard"], fam: "board" }).rate, 0.225);
        assert.equal(wasteRule(db, { names: ["Hollow core planks"], fam: "concrete" }).rate, 0.01);
        assert.equal(wasteRule(db, { names: ["Concrete slab 32 MPa"], fam: "concrete" }).rate, 0.05);
        assert.equal(wasteRule(db, { names: ["Clay brick"], fam: "masonry" }).rate, 0.2);
        assert.equal(wasteRule(db, { names: ["CLT panel"], fam: "timber" }).rate, 0.01);
        assert.equal(wasteRule(db, { names: ["Glasswool batts"], fam: "insulation" }).rate, 0.05);
        assert.equal(wasteRule(db, { names: ["PV module"], fam: "other", type: "Solar PV" }).rate, 0.01);
    });

    test("service lives of the library assemblies follow RICS Table 9", async () => {
        const [db, fdb] = await Promise.all([loadLifecycleDb(), loadFactorDb()]);
        const adb = await loadAssemblyDb();
        const lives = (id) => {
            const a = adb.get(id);
            return Object.fromEntries(a.layers.map((l, i) => [l.name ?? l.material, layerLife(db, a, i, fdb).life]));
        };
        const roof = lives("library/roof/metal-deck-raked-r4-0");
        assert.equal(roof["Steel roof sheeting"], 30);
        assert.equal(roof["Plasterboard ceiling"], 20);
        assert.equal(roof["Glasswool batts R4.0"], null);
        assert.equal(lives("library/roof/concrete-slab-200-pir")["Concrete slab 32 MPa"], null);
        const wall = lives("library/wall/brick-veneer-timber-frame-r2-5");
        assert.equal(wall["Clay brick"], null);
        assert.equal(wall["Plasterboard"], 30);
        assert.equal(lives("library/wall/weatherboard-timber-frame-r2-5")["Timber weatherboards"], 30);
        assert.equal(lives("library/wall/clt-100-eps-rainscreen")["CLT panel"], null);
        const floor = lives("library/floor/clt-160-screed-timber");
        assert.equal(floor["Timber flooring"], 10);
        assert.equal(floor["CLT panel"], null);
        assert.equal(lives("library/floor/slab-on-ground-100-vinyl")["Vinyl"], 10);
        assert.equal(lives("library/window/aluminium-double-6-12-6-air")["Clear glass"], 30);
        // A layer's own service life wins.
        const a = structuredClone(adb.get("library/wall/brick-veneer-timber-frame-r2-5"));
        a.layers[0].service_life = 90;
        assert.deepEqual(layerLife(db, a, 0, fdb), { life: 90, row: "Set on the layer", source: "layer" });
    });

    test("an assembly's parts add up to its A1–A3 per m², with the window frame lasting 30 years", async () => {
        const [db, fdb] = await Promise.all([loadLifecycleDb(), loadFactorDb()]);
        const adb = await loadAssemblyDb();
        const calc = assemblyCalculator(adb, fdb);
        for (const a of adb.all()) {
            const { result } = calc(a.id);
            const parts = assemblyParts(a, result, db, fdb);
            assert.close(parts.reduce((s, p) => s + (p.kg ?? 0), 0), result.gwp, 1e-9, a.id);
            if (a.type === "window") assert.ok(parts.every((p) => p.life === 30), a.id);
        }
    });
});
