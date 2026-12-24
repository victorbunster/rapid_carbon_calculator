// Internal partitions (src/partitions.js, the partition slot and assembly type): area for each
// use, the overrides, a podium of another use, the optional slot that leaves the total complete,
// the internal surfaces of a partition, and the service lives of the library partitions.

import { loadAssemblyDb, calcAssembly } from "../../src/assemblies.js";
import { buildingCarbon, SLOTS } from "../../src/carbon.js";
import { loadFactorDb } from "../../src/factors.js";
import { Arena, initKernel } from "../../src/kernel.js";
import { layerLife, loadLifecycleDb } from "../../src/lifecycle.js";
import { generateBuilding, newBuilding, USES } from "../../src/massing.js";
import { normalisePartitions, PARTITION_DENSITY, partitionArea, SLAB_ZONE } from "../../src/partitions.js";
import { ENVELOPE_SLOTS } from "../../src/thermal.js";
import { assert, describe, test } from "./harness.js";

const storey = (use, floorArea = 100, floors = 2, f2f = 3.3) => ({ use, floorArea, floors, f2f });

describe("partitions: area", () => {
    test("each use: density × floor area × (floor to floor − slab zone)", () => {
        for (const use of Object.keys(USES)) {
            const r = partitionArea({}, [storey(use)]);
            assert.close(r.area, PARTITION_DENSITY[use].value * 100 * 2 * (3.3 - SLAB_ZONE), 1e-9, use);
            assert.close(r.length, PARTITION_DENSITY[use].value * 200, 1e-9, use);
            assert.equal(r.source, "defaults");
        }
    });

    test("every use has a default with its reasoning", () => {
        assert.deepEqual(Object.keys(PARTITION_DENSITY).sort(), Object.keys(USES).sort());
        for (const d of Object.values(PARTITION_DENSITY)) assert.ok(d.value >= 0 && d.value < 1 && d.note.length > 10);
    });

    test("a building's density overrides every use; a length per storey overrides both", () => {
        const st = [storey("residential"), storey("retail", 200, 1, 4.3)];
        assert.close(partitionArea({ density: 0.3 }, st).area, 0.3 * 200 * 3 + 0.3 * 200 * 4, 1e-9);
        const byLength = partitionArea({ density: 0.3, length: 40 }, st);
        assert.close(byLength.area, 40 * 2 * 3 + 40 * 1 * 4, 1e-9);
        assert.equal(byLength.source, "length");
        assert.close(byLength.rows[1].density, 40 / 200, 1e-12);
    });

    test("settings: empty and negative values fall back to the defaults", () => {
        assert.deepEqual(normalisePartitions(undefined), { density: null, length: null });
        assert.deepEqual(normalisePartitions({ density: -1, length: "" }), { density: null, length: null });
        assert.deepEqual(normalisePartitions({ density: "0.25", length: 12 }), { density: 0.25, length: 12 });
    });

    test("a podium of another use takes its own density", async () => {
        await initKernel();
        const b = newBuilding({ footprint: "rect", width: 20, depth: 20, towerFloors: 3, towerF2F: 3, towerUse: "residential", podiumFloors: 1, podiumF2F: 4.3, podiumUse: "retail", towerSetback: 0 });
        const arena = new Arena();
        const m = generateBuilding(b, arena).metrics;
        arena.dispose();
        assert.close(m.partitionArea, 0.5 * 400 * 3 * 2.7 + 0.1 * 400 * 1 * 4, 1e-6);
        assert.deepEqual(b.partitions, { density: null, length: null }, "old projects get the defaults");
    });
});

describe("partitions: slot and assemblies", () => {
    test("an unset partition is not counted and leaves the total complete; off the thermal envelope", async () => {
        const [fdb, adb] = await Promise.all([loadFactorDb(), loadAssemblyDb()]);
        const calc = (id) => (id ? { assembly: adb.get(id), result: calcAssembly(adb.get(id), fdb) } : null);
        const b = newBuilding({ assemblies: { wall: "library/wall/concrete-block-190", window: "library/window/aluminium-single-6", roof: "library/roof/concrete-slab-200-pir", groundFloor: "library/floor/slab-on-ground-100-vinyl", upperFloor: "library/floor/suspended-slab-200-carpet" } });
        const m = { facadeArea: 500, wwr: 0.3, roofArea: 200, footprintArea: 200, gfa: 400, partitionArea: 540 };
        const unset = buildingCarbon(b, m, calc);
        assert.ok(unset.complete);
        assert.equal(unset.rows.find((r) => r.slot.key === "partition").kg, undefined);
        b.assemblies.partition = "library/partition/timber-stud-plasterboard";
        const set = buildingCarbon(b, m, calc);
        const row = set.rows.find((r) => r.slot.key === "partition");
        assert.close(set.kg - unset.kg, 540 * row.perM2, 1e-6);
        assert.ok(!ENVELOPE_SLOTS.some((s) => s.key === "partition"));
        assert.ok(SLOTS.find((s) => s.key === "partition").optional);
    });

    test("a partition has the internal surface resistance on both faces", async () => {
        const [fdb, adb] = await Promise.all([loadFactorDb(), loadAssemblyDb()]);
        const r = calcAssembly(adb.get("library/partition/timber-stud-plasterboard"), fdb);
        assert.equal(r.rsi, 0.13);
        assert.equal(r.rse, 0.13);
        assert.ok(r.carbonComplete);
    });

    test("the library partitions come close to NABERS's partition systems", async () => {
        const [fdb, adb] = await Promise.all([loadFactorDb(), loadAssemblyDb()]);
        const gwp = (id) => calcAssembly(adb.get(id), fdb).gwp;
        const sys = (id) => fdb.get(id).gwp.per_unit.default;
        assert.close(gwp("library/partition/timber-stud-plasterboard"), sys("nabers/ceilings-and-walls/wall-system-timber-frame-2-sides-plasterboard"), 5);
        assert.close(gwp("library/partition/steel-stud-plasterboard"), sys("nabers/ceilings-and-walls/wall-system-steel-frame-2-sides-plasterboard-92mm-stud"), 5);
    });

    test("partition linings last 30 years (RICS Table 9); blockwork and CLT the study period", async () => {
        const [db, fdb, adb] = await Promise.all([loadLifecycleDb(), loadFactorDb(), loadAssemblyDb()]);
        const lives = (id) => adb.get(id).layers.map((_, i) => layerLife(db, adb.get(id), i, fdb).life);
        assert.deepEqual(lives("library/partition/steel-stud-plasterboard"), [30, null, 30]);
        assert.deepEqual(lives("library/partition/concrete-block-140"), [null]);
        assert.deepEqual(lives("library/partition/clt-100"), [null]);
    });
});
