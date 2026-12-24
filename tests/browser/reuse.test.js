// Adaptive reuse (src/reuse.js and the retained parts in src/lifecycle.js): each action against a
// hand calculation, the share kept, the combined U-value, demolition, the new-build baseline and
// the carbon avoided, an existing podium under new storeys, and that a new building is unchanged.

import { calcAssembly, loadAssemblyDb } from "../../src/assemblies.js";
import { buildingCarbon, SLOTS } from "../../src/carbon.js";
import { loadFactorDb } from "../../src/factors.js";
import { componentStages, lifeCycle, loadLifecycleDb, perKg, replacementYears } from "../../src/lifecycle.js";
import { newBuilding } from "../../src/massing.js";
import { combinedU, demolitionCarbon, existingKeys, normaliseReuse, removedRoofArea, reuseCarbon, upgradeR } from "../../src/reuse.js";
import { buildingHeatLoss } from "../../src/thermal.js";
import { assert, describe, test } from "./harness.js";

let dbs;
async function load() {
    if (!dbs) {
        const [fdb, adb, ldb] = await Promise.all([loadFactorDb(), loadAssemblyDb(), loadLifecycleDb()]);
        const cache = new Map();
        const calc = (id) => {
            if (!id) return null;
            if (!cache.has(id)) cache.set(id, adb.get(id) ? { assembly: adb.get(id), result: calcAssembly(adb.get(id), fdb) } : { missing: true });
            return cache.get(id);
        };
        dbs = { fdb, adb, ldb, calc, r: (id) => calc(id).result };
    }
    return dbs;
}

const NEW = {
    wall: "library/wall/brick-veneer-timber-frame-r2-5",
    window: "library/window/timber-double-6-12-6-air",
    roof: "library/roof/concrete-tile-ventilated-r4-0",
    groundFloor: "library/floor/slab-on-ground-100-vinyl",
    upperFloor: "library/floor/timber-joists-r2-0-ventilated",
};
const EX = {
    wall: "library/existing/wall-brick-veneer-uninsulated",
    window: "library/existing/window-timber-single-4",
    roof: "library/existing/roof-tile-uninsulated",
    groundFloor: "library/existing/floor-timber-joists-uninsulated",
    upperFloor: "library/existing/floor-timber-joists-uninsulated",
};
// A two-storey building: 500 m² façade, 30 % windows, 200 m² roof and footprint, 400 m² GFA.
const M = { facadeArea: 500, wwr: 0.3, roofArea: 200, footprintArea: 200, gfa: 400, partitionArea: 0 };
const existing = (elements = {}, extra = {}) => {
    const els = {};
    for (const k of Object.keys(EX)) els[k] = { action: "retain", existing: EX[k], retained: 1, ...elements[k] };
    return newBuilding({ assemblies: { ...NEW }, reuse: { existing: true, elements: els, ...extra } });
};
const row = (rc, key) => rc.rows.find((r) => r.slot.key === key);

describe("reuse: settings", () => {
    test("new build unless marked existing; defaults and bad values", () => {
        assert.deepEqual(normaliseReuse(undefined), { existing: false, extent: "all", age: 0, elements: {} });
        const r = normaliseReuse({ existing: true, extent: "podium", age: -4, elements: { wall: { action: "nonsense", retained: 3 }, nope: { action: "retain" } } });
        assert.equal(r.existing, true);
        assert.equal(r.extent, "podium");
        assert.equal(r.age, 0);
        assert.deepEqual(Object.keys(r.elements), ["wall"]);
        assert.deepEqual(r.elements.wall, { action: "retain", existing: null, upgrade: null, retained: 1 });
        assert.equal(normaliseReuse({ elements: { wall: { retained: 0.25 } } }).elements.wall.retained, 0.25);
        assert.deepEqual(newBuilding({}).reuse, { existing: false, extent: "all", age: 0, elements: {} }, "old projects stay new build");
    });

    test("a new building is unchanged: carbonOf still uses buildingCarbon, no existing slots", async () => {
        const { calc } = await load();
        const b = newBuilding({ assemblies: { ...NEW } });
        assert.equal(existingKeys(b, M).size, 0);
        assert.equal(removedRoofArea(b, M), 0);
        // Elements set but the building not marked existing: ignored.
        b.reuse = normaliseReuse({ existing: false, elements: { wall: { action: "retain", existing: EX.wall } } });
        assert.equal(existingKeys(b, M).size, 0);
        assert.close(buildingCarbon(b, M, calc).kg, buildingCarbon(newBuilding({ assemblies: { ...NEW } }), M, calc).kg, 1e-9);
    });
});

describe("reuse: elements", () => {
    test("retain: no A1–A3; U of the existing assembly", async () => {
        const { calc, ldb, r } = await load();
        const rc = reuseCarbon(existing(), M, calc, ldb);
        for (const k of Object.keys(EX)) {
            assert.equal(row(rc, k).kg, 0, k);
            assert.close(row(rc, k).U, r(EX[k]).U, 1e-12, k);
        }
        assert.equal(rc.kg, 0);
        assert.ok(rc.complete);
        assert.equal(rc.demolition.mass, 0, "nothing removed");
        assert.equal(rc.demolition.kg, 0);
    });

    test("upgrade: the upgrade's carbon over the area; R added in series", async () => {
        const { calc, ldb, r } = await load();
        const up = "library/upgrade/wall-internal-batts-r1-5";
        const rc = reuseCarbon(existing({ wall: { action: "upgrade", upgrade: up } }), M, calc, ldb);
        const w = row(rc, "wall");
        const area = 500 * 0.7;
        assert.close(w.kg, area * r(up).gwp, 1e-9);
        const added = r(up).R - r(up).rsi - r(up).rse;
        assert.close(upgradeR(r(up)), added, 1e-12);
        assert.close(w.U, 1 / (1 / r(EX.wall).U + added), 1e-12);
        assert.ok(w.U < r(EX.wall).U);
    });

    test("upgrade of a window: secondary glazing adds its layers' R", async () => {
        const { calc, ldb, r } = await load();
        const up = "library/upgrade/window-secondary-glazing-4";
        const rc = reuseCarbon(existing({ window: { action: "upgrade", upgrade: up } }), M, calc, ldb);
        const sum = r(up).layers.filter((l) => !l.excluded).reduce((t, l) => t + l.R, 0);
        assert.close(row(rc, "window").U, 1 / (1 / r(EX.window).U + sum), 1e-12);
        assert.close(row(rc, "window").kg, 150 * r(up).gwp, 1e-9);
    });

    test("replace: the new assembly over the area, and the existing element's demolition", async () => {
        const { calc, ldb, r } = await load();
        const rc = reuseCarbon(existing({ window: { action: "replace" } }), M, calc, ldb);
        const w = row(rc, "window");
        assert.close(w.kg, 150 * r(NEW.window).gwp, 1e-9);
        assert.close(w.U, r(NEW.window).U, 1e-12);
        const removed = 150 * r(EX.window).mass;
        assert.close(rc.demolition.mass, removed, 1e-9);
        const eol = ldb.end_of_life;
        const total = rc.existingMass;
        const want = removed * (perKg(ldb, eol.c2_km) + eol.c34_kgco2e_per_kg) + eol.c1_kgco2e_per_m2 * 400 * (removed / total);
        assert.close(rc.demolition.kg, want, 1e-9);
        assert.close(demolitionCarbon(ldb, removed, total, 400), want, 1e-12);
    });

    test("partly kept: the rest replaced with the new assembly; U area-weighted", async () => {
        const { calc, ldb, r } = await load();
        const up = "library/upgrade/roof-ceiling-batts-r4-0";
        const rc = reuseCarbon(existing({ roof: { action: "upgrade", upgrade: up, retained: 0.6 } }), M, calc, ldb);
        const x = row(rc, "roof");
        assert.close(x.reuse.retained, 120, 1e-9);
        assert.close(x.reuse.replaced, 80, 1e-9);
        assert.close(x.kg, 120 * r(up).gwp + 80 * r(NEW.roof).gwp, 1e-9);
        assert.close(x.U, (120 * combinedU(r(EX.roof), r(up)) + 80 * r(NEW.roof).U) / 200, 1e-12);
        assert.close(rc.demolition.mass, 80 * r(EX.roof).mass, 1e-9);
    });

    test("an element with no existing assembly is incomplete", async () => {
        const { calc, ldb } = await load();
        const rc = reuseCarbon(existing({ wall: { existing: null } }), M, calc, ldb);
        assert.ok(!rc.complete);
        assert.ok(row(rc, "wall").reuse.problems.length > 0);
        assert.equal(row(rc, "wall").U, null);
    });
});

describe("reuse: baseline and avoided", () => {
    test("baseline: everything new plus demolition of the whole existing part", async () => {
        const { calc, ldb, r } = await load();
        const b = existing({ window: { action: "replace" } });
        const rc = reuseCarbon(b, M, calc, ldb);
        const nb = buildingCarbon(b, M, calc);
        assert.close(rc.baseline.kg, nb.kg, 1e-9);
        const mass = SLOTS.filter((s) => s.key in EX).reduce((t, s) => t + s.area(M) * r(EX[s.key]).mass, 0);
        assert.close(rc.existingMass, mass, 1e-9);
        assert.close(rc.baseline.demolition.kg, demolitionCarbon(ldb, mass, mass, 400), 1e-9);
        assert.close(rc.avoided.A1A3, nb.kg - rc.kg, 1e-9);
        assert.close(rc.avoided.upfront, nb.kg + rc.baseline.demolition.kg - rc.kg - rc.demolition.kg, 1e-9);
        assert.ok(rc.avoided.upfront > 0);
        assert.ok(rc.avoided.complete);
    });

    test("an existing podium: only its elements and the ground floor are existing; the roof under the new storeys comes off", async () => {
        const { calc, ldb, r } = await load();
        const m = { facadeArea: 900, wwr: 0.3, roofArea: 300, footprintArea: 300, gfa: 1100, partitionArea: 0, podium: { facade: 300, roof: 100, floors: 300 } };
        const els = { podiumWall: { existing: EX.wall }, podiumWindow: { existing: EX.window }, podiumRoof: { existing: "library/existing/roof-slab-uninsulated" }, podiumFloor: { existing: EX.upperFloor }, groundFloor: { existing: EX.groundFloor } };
        for (const e of Object.values(els)) Object.assign(e, { action: "retain", retained: 1 });
        const b = newBuilding({ podiumFloors: 2, assemblies: { ...NEW }, reuse: { existing: true, extent: "podium", elements: els } });
        assert.deepEqual([...existingKeys(b, m)].sort(), ["groundFloor", "podiumFloor", "podiumRoof", "podiumWall", "podiumWindow"]);
        assert.close(removedRoofArea(b, m), 200, 1e-9);
        const rc = reuseCarbon(b, m, calc, ldb);
        assert.close(rc.existingGfa, 600, 1e-9);
        // The storeys above are new.
        assert.close(row(rc, "wall").kg, row(rc, "wall").area * r(NEW.wall).gwp, 1e-9);
        assert.equal(row(rc, "wall").reuse, undefined);
        const roofOff = 200 * r("library/existing/roof-slab-uninsulated").mass;
        assert.close(rc.demolition.mass, roofOff, 1e-6);
        assert.ok(rc.demolition.removals.some((x) => x.label.includes("roof")));
    });
});

describe("reuse: life cycle and heat loss", () => {
    test("replacement years of a part that has served: at the end of its remaining life, then every life", () => {
        assert.deepEqual(replacementYears(60, 25, 0), [25, 50]);
        assert.deepEqual(replacementYears(60, 25, 10), [15, 40]);
        assert.deepEqual(replacementYears(60, 25, 25), [25, 50], "a whole life served: as new");
        assert.deepEqual(replacementYears(60, 30, 50), [10, 40]);
        assert.deepEqual(replacementYears(60, null, 10), []);
    });

    test("a retained part: no A1–A3, A4 or A5; end of life and replacements counted", async () => {
        const { ldb } = await load();
        const modules = { A4: true, A5: true, B4: true, C: true };
        const c = { kg: 0, kgNew: 1000, mass: 2000, life: 25, wasteRate: 0.1, a4: 0.01, retained: true, age: 10 };
        const s = componentStages(c, 60, modules, ldb);
        const eol = ldb.end_of_life;
        const c2 = 2000 * perKg(ldb, eol.c2_km);
        const c34 = 2000 * eol.c34_kgco2e_per_kg;
        assert.equal(s.stages.A1A3, 0);
        assert.equal(s.stages.A4, 0);
        assert.equal(s.stages.A5, 0);
        assert.close(s.stages.C, c2 + c34, 1e-9);
        const wf = 0.1 / 0.9;
        const each = 1000 + 20 + wf * (1000 + 20 + c2 + c34) + c2 + c34;
        assert.close(s.stages.B4, 2 * each, 1e-9);
        assert.deepEqual(s.events.map((e) => e.year), [15, 40]);
        assert.ok(s.complete);
    });

    test("demolition is added to A5, and only with A5 on", async () => {
        const { ldb } = await load();
        const b = { name: "x", id: "x", gfa: 100, components: [], operational: null, exportCredit: null, demolition: { kg: 5000, complete: true } };
        const on = lifeCycle({ buildings: [b], period: 60, modules: { A4: true, A5: true, B4: true, B6: true, C: true, D: true }, db: ldb });
        const off = lifeCycle({ buildings: [b], period: 60, modules: { A4: true, A5: false, B4: true, B6: true, C: true, D: true }, db: ldb });
        assert.close(on.stages.A5 - off.stages.A5, 5000, 1e-9);
        assert.close(on.byBuilding[0].demolition, 5000, 1e-9);
        assert.equal(off.byBuilding[0].demolition, 0);
    });

    test("heat loss takes a kept element's U-value", async () => {
        const { calc, ldb } = await load();
        const b = existing({ wall: { action: "upgrade", upgrade: "library/upgrade/wall-external-eps-r2-6" } });
        const rc = reuseCarbon(b, M, calc, ldb);
        const kept = new Map(rc.rows.filter((x) => x.reuse).map((x) => [x.slot.key, x.U]));
        const h = buildingHeatLoss(b, M, calc, {}, (slot) => (kept.has(slot.key) ? kept.get(slot.key) : undefined));
        const nb = buildingHeatLoss(b, M, calc, {});
        const wall = h.rows.find((x) => x.slot.key === "wall");
        assert.close(wall.U, row(rc, "wall").U, 1e-12);
        assert.ok(wall.override);
        assert.ok(!nb.rows.find((x) => x.slot.key === "wall").override);
        // Fabric heat loss differs from new build's by each kept element's U difference × area × its factor.
        const diff = h.rows.reduce((t, x, i) => (x.area < 0.01 ? t : t + (x.U - nb.rows[i].U) * x.area * x.f), 0);
        assert.close(h.Ht - nb.Ht, diff, 1e-6);
        assert.close(h.rows.find((x) => x.slot.key === "window").U, row(rc, "window").U, 1e-12);
    });
});

describe("reuse: library", () => {
    test("existing and upgrade assemblies are complete and marked with their role", async () => {
        const { adb, r } = await load();
        const byRole = (role) => adb.all().filter((a) => a.role === role);
        assert.ok(byRole("existing").length >= 6);
        assert.ok(byRole("upgrade").length >= 6);
        for (const a of [...byRole("existing"), ...byRole("upgrade")]) {
            assert.ok(r(a.id).carbonComplete, a.id);
            assert.ok(r(a.id).massComplete, a.id);
        }
        for (const a of byRole("existing")) assert.ok(r(a.id).U > 1, `${a.id}: uninsulated, U ${r(a.id).U}`);
        for (const a of byRole("upgrade")) assert.ok(upgradeR(r(a.id)) > 0.1, a.id);
    });
});
