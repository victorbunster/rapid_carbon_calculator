// Windows by façade (src/windows.js): each level of detail on a rectangle and an L footprint,
// the fitting and clamping rules, orientation binning with north rotated, the podium, gable
// walls, and the carbon slots that read the result.

import { SLOTS } from "../../src/carbon.js";
import { Arena, initKernel } from "../../src/kernel.js";
import { byOrientation, generateBuilding, newBuilding } from "../../src/massing.js";
import { applyWindows, EDGE_MARGIN, facadeEdges, normaliseWindows, orientationOf, seedWindows, windowLayout } from "../../src/windows.js";
import { assert, describe, test } from "./harness.js";

let ready = null;
/** Metrics of a building with the given settings (the kernel loads once). */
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
const slot = (key, m) => SLOTS.find((s) => s.key === key).area(m);

// 15 × 30 m rectangle, 2 storeys of 3 m (540 m² of façade): edges 1 S (15 m), 2 E (30 m), 3 N (15 m), 4 W (30 m).
const RECT = { footprint: "rect", width: 15, depth: 30, towerFloors: 2, towerF2F: 3, wwr: 30 };

describe("windows: levels of detail", () => {
    test("one ratio: window = façade × ratio, as before this step", async () => {
        const { b, m } = await metricsOf(RECT);
        const before = { wall: slot("wall", m), window: slot("window", m) };
        applyWindows(b, m, 0);
        assert.close(m.windowArea, 540 * 0.3, 1e-9);
        assert.close(slot("window", m), before.window, 1e-9);
        assert.close(slot("wall", m), before.wall, 1e-9);
        assert.close(m.wwr, 0.3, 1e-12);
    });

    test("by orientation: N 60 %, the rest 20 %", async () => {
        const { b, m } = await metricsOf({ ...RECT, windowMode: "orientation", wwrByOrientation: { N: 60, E: 20, S: 20, W: 20 } });
        const L = applyWindows(b, m, 0);
        assert.close(L.byOrientation.N.window, 15 * 6 * 0.6, 1e-9);
        assert.close(L.byOrientation.S.window, 15 * 6 * 0.2, 1e-9);
        assert.close(L.byOrientation.E.window, 30 * 6 * 0.2, 1e-9);
        assert.close(m.windowArea, 54 + 18 + 36 + 36, 1e-9);
        assert.close(slot("wall", m) + slot("window", m), m.facadeArea, 1e-9);
    });

    test("orientation follows true north: turned 90°, the long walls face N and S", async () => {
        const { b, m } = await metricsOf({ ...RECT, windowMode: "orientation", wwrByOrientation: { N: 60, E: 20, S: 20, W: 20 } });
        const L = applyWindows(b, m, 90);
        assert.close(L.byOrientation.N.facade, 30 * 6, 1e-9);
        assert.close(L.byOrientation.N.window, 30 * 6 * 0.6, 1e-9);
        assert.deepEqual(byOrientation(m.facadeElements, 90), { N: 180, E: 90, S: 180, W: 90 });
        assert.equal(orientationOf(0, 90), "W", "north along +X: +Y faces west");
        assert.equal(orientationOf(44.9, 0), "N");
        assert.equal(orientationOf(45, 0), "E");
    });

    test("by façade: count × width × height per storey, on the named edge", async () => {
        const { b, m } = await metricsOf({ ...RECT, windowMode: "facade", windows: [{ edge: 3, width: 1.5, height: 1.6, count: 4, sill: 0.8, from: 1, to: 2 }] });
        const L = applyWindows(b, m, 0);
        assert.close(m.windowArea, 2 * 4 * 1.5 * 1.6, 1e-9);
        assert.close(L.byOrientation.N.window, m.windowArea, 1e-9);
        assert.equal(L.rects.length, 8);
        assert.ok(L.rects.every((r) => r.z0 === 0.8 || r.z0 === 3.8), "sills on each storey");
        assert.deepEqual(L.warnings, []);
    });

    test("edges are numbered in outline order and labelled by facing", async () => {
        const { m } = await metricsOf(RECT);
        assert.deepEqual(facadeEdges(m, 0).map((e) => `${e.edge} ${e.facing} ${e.length}`), ["1 S 15", "2 E 30", "3 N 15", "4 W 30"]);
        const L = await metricsOf({ footprint: "L", width: 20, depth: 20, wing: 8, towerFloors: 1 });
        assert.equal(facadeEdges(L.m, 0).length, 6);
        assert.deepEqual(facadeEdges(L.m, 0).map((e) => e.facing), ["S", "E", "N", "E", "N", "W"]);
    });
});

describe("windows: fitting and clamping", () => {
    test("too wide for the edge: narrowed to its length less the margins, with a warning", async () => {
        const { b, m } = await metricsOf({ ...RECT, windowMode: "facade", windows: [{ edge: 1, width: 2, height: 1, count: 10, sill: 1, from: 1, to: 1 }] });
        const L = windowLayout(b, m, 0);
        assert.close(L.windowArea, (15 - 2 * EDGE_MARGIN) * 1, 1e-9);
        assert.ok(L.warnings.some((w) => w.includes("narrowed")));
    });

    test("too tall above the sill: lowered to the storey, with a warning", async () => {
        const { b, m } = await metricsOf({ ...RECT, windowMode: "facade", windows: [{ edge: 1, width: 1, height: 3, count: 1, sill: 1, from: 1, to: 1 }] });
        const L = windowLayout(b, m, 0);
        assert.close(L.windowArea, 1 * 2, 1e-9);
        assert.ok(L.warnings.some((w) => w.includes("lowered")));
    });

    test("rows on the same edge and storey share its length", async () => {
        const rows = [{ edge: 2, width: 10, height: 1, count: 2, sill: 1, from: 1, to: 1 }, { edge: 2, width: 10, height: 1, count: 1, sill: 1, from: 1, to: 1 }];
        const { b, m } = await metricsOf({ ...RECT, windowMode: "facade", windows: rows });
        assert.close(windowLayout(b, m, 0).windowArea, 30 - 2 * EDGE_MARGIN, 1e-9);
    });

    test("missing edges and storeys are skipped with a warning", async () => {
        const { b, m } = await metricsOf({ ...RECT, windowMode: "facade", windows: [{ edge: 9, from: 1, to: 1 }, { edge: 1, from: 5, to: 6 }] });
        const L = windowLayout(b, m, 0);
        assert.equal(L.windowArea, 0);
        assert.equal(L.warnings.length, 2);
    });

    test("a round footprint can't take windows by façade: it uses the ratios by orientation", async () => {
        const { b, m } = await metricsOf({ footprint: "round", width: 20, towerFloors: 1, windowMode: "facade", wwr: 40 });
        const L = windowLayout(b, m, 0);
        assert.equal(L.mode, "orientation");
        assert.close(L.windowArea, m.facadeArea * 0.4, 1e-6);
        assert.deepEqual(facadeEdges(m, 0), []);
    });
});

describe("windows: podium, gables and old projects", () => {
    test("a podium with its own ratio splits into the podium slots", async () => {
        const { b, m } = await metricsOf({ ...RECT, podiumFloors: 1, podiumF2F: 4, towerSetback: 0, podiumWwr: 80 });
        applyWindows(b, m, 0);
        assert.close(slot("podiumWindow", m), 90 * 4 * 0.8, 1e-9);
        assert.close(slot("window", m), 90 * 6 * 0.3, 1e-9);
        assert.close(slot("podiumWall", m), 90 * 4 * 0.2, 1e-9);
    });

    test("podium by orientation: empty means the same as above", async () => {
        const { b, m } = await metricsOf({ ...RECT, podiumFloors: 1, podiumF2F: 4, towerSetback: 0, windowMode: "orientation", wwrByOrientation: { N: 50, E: 10, S: 10, W: 10 }, podiumWwrByOrientation: { N: null, E: 90, S: null, W: null } });
        const L = applyWindows(b, m, 0);
        assert.close(L.podiumWindow, 15 * 4 * 0.5 + 30 * 4 * 0.9 + 15 * 4 * 0.1 + 30 * 4 * 0.1, 1e-9);
    });

    test("gable walls take the single ratio, and no windows at the other levels", async () => {
        const gable = { ...RECT, roofType: "gable", ridgeAxis: "long" };
        const one = await metricsOf(gable);
        const gables = one.m.gableElements.reduce((s, [a]) => s + a, 0);
        assert.ok(gables > 1);
        assert.close(applyWindows(one.b, one.m, 0).windowArea, (540 + gables) * 0.3, 1e-6);
        const two = await metricsOf({ ...gable, windowMode: "orientation", wwrByOrientation: { N: 30, E: 30, S: 30, W: 30 } });
        assert.close(applyWindows(two.b, two.m, 0).windowArea, 540 * 0.3, 1e-6);
    });

    test("old projects open with one ratio", () => {
        const s = normaliseWindows({ wwr: 35 });
        assert.deepEqual(s, { windowMode: "ratio", wwrByOrientation: null, podiumWwr: null, podiumWwrByOrientation: null, windows: [] });
        assert.equal(normaliseWindows({ windowMode: "skylight" }).windowMode, "ratio");
        assert.deepEqual(normaliseWindows({ wwr: 30, wwrByOrientation: { N: 120, E: "x" } }).wwrByOrientation, { N: 95, E: 30, S: 30, W: 30 });
    });

    test("seeded windows by façade come close to the ratio and fit", async () => {
        const { b, m } = await metricsOf(RECT);
        const rows = seedWindows(m, 30);
        assert.equal(rows.length, 4);
        const L = windowLayout({ ...b, windowMode: "facade", windows: rows }, m, 0);
        assert.deepEqual(L.warnings, []);
        assert.close(L.windowArea / 540, 0.3, 0.05);
    });
});
