// Design options (src/options.js, src/project.js): snapshot and apply, what is shared and what
// each option owns, comparison with a reference (differences, better or worse, best), stale
// detection, and a project with options through normaliseProject() and back.

import { defaultProject } from "../../src/massing.js";
import { apply, basisOf, CALC_VERSION, compare, hash, METRICS, nextName, normaliseOptions, OWNED, sameDesign, SHARED, snapshot, stableJson, staleReasons } from "../../src/options.js";
import { normaliseProject } from "../../src/project.js";
import { assert, describe, test } from "./harness.js";

const project = () => normaliseProject(defaultProject());

describe("options: design", () => {
    test("snapshot holds the owned parts as deep copies; apply puts them back", () => {
        const p = project();
        const d = snapshot(p);
        assert.deepEqual(Object.keys(d).sort(), [...OWNED].sort());
        assert.ok(!("site" in d), "the site is shared");
        d.buildings[0].towerFloors = 9;
        assert.ok(p.buildings[0].towerFloors !== 9, "a deep copy");
        const q = apply(p, d);
        assert.equal(q.buildings[0].towerFloors, 9);
        assert.equal(q.site, p.site, "shared parts are kept");
        assert.ok(q.buildings !== d.buildings, "apply copies too");
        assert.ok(sameDesign(q, d));
        assert.ok(!sameDesign(p, d));
    });

    test("round trip: a project's design, changed and restored, is the same", () => {
        const p = project();
        const a = snapshot(p);
        const changed = apply(p, { ...a, buildings: a.buildings.map((b) => ({ ...b, assemblies: { ...b.assemblies, wall: "library/wall/clt-100-eps-rainscreen" } })) });
        assert.ok(!sameDesign(changed, a));
        const back = apply(changed, a);
        assert.equal(stableJson(snapshot(back)), stableJson(a));
        assert.deepEqual(back.buildings, p.buildings);
    });

    test("owned and shared are disjoint and cover the project's parts", () => {
        const p = project();
        assert.ok(OWNED.every((k) => !SHARED.includes(k)));
        const parts = Object.keys(p).filter((k) => !["version", "options", "activeOption", "referenceOption"].includes(k));
        assert.deepEqual(parts.sort(), [...OWNED, ...SHARED].sort());
    });

    test("stableJson ignores key order; hash is stable", () => {
        assert.equal(stableJson({ b: 1, a: [2, { d: 3, c: 4 }] }), stableJson({ a: [2, { c: 4, d: 3 }], b: 1 }));
        assert.equal(hash("abc"), hash("abc"));
        assert.ok(hash("abc") !== hash("abd"));
        assert.equal(hash("").length, 8);
    });

    test("names: Option A, B, … skipping those in use", () => {
        assert.equal(nextName([]), "Option A");
        assert.equal(nextName([{ name: "Option A" }, { name: "Option C" }]), "Option B");
        const many = Array.from({ length: 26 }, (_, i) => ({ name: `Option ${String.fromCharCode(65 + i)}` }));
        assert.equal(nextName(many), "Option AA");
    });
});

describe("options: project", () => {
    test("old projects open with no options", () => {
        const p = project();
        assert.deepEqual(p.options, []);
        assert.equal(p.activeOption, null);
        assert.equal(p.referenceOption, null);
    });

    test("a project with options saves and loads through normaliseProject()", () => {
        const p = project();
        const design = snapshot(p);
        design.buildings[0].towerFloors = 5;
        const saved = { ...p, options: [{ id: "opt-a", name: "A", note: "n", created: "2026-01-01T00:00:00.000Z", design, summary: { area: { gfa: 1 } } }, { name: "", design: { buildings: [{ towerFloors: 3 }] } }], activeOption: "opt-a", referenceOption: "gone" };
        const loaded = normaliseProject(JSON.parse(JSON.stringify(saved)));
        assert.equal(loaded.options.length, 2);
        const [a, b] = loaded.options;
        assert.equal(a.id, "opt-a");
        assert.equal(a.design.buildings[0].towerFloors, 5);
        assert.deepEqual(a.summary, { area: { gfa: 1 } });
        assert.equal(a.updated, a.created);
        assert.ok(b.id.startsWith("opt-") && b.name === "Option B", "defaults: an id and a name");
        assert.ok(b.design.buildings[0].id && b.design.buildings[0].footprint, "an option's buildings get their defaults");
        assert.deepEqual(Object.keys(b.design).sort(), [...OWNED].sort());
        assert.equal(b.summary, null);
        assert.equal(loaded.activeOption, "opt-a");
        assert.equal(loaded.referenceOption, "opt-a", "an unknown reference falls back to the first option");
        // Saved again, it loads the same.
        assert.equal(stableJson(normaliseProject(JSON.parse(JSON.stringify(loaded)))), stableJson(loaded));
    });

    test("normaliseOptions drops an unknown active option", () => {
        const r = normaliseOptions({ options: [{ id: "x", design: {} }], activeOption: "y" }, (d) => d);
        assert.equal(r.activeOption, null);
        assert.equal(r.referenceOption, "x");
    });
});

describe("options: stale", () => {
    const lookups = (assemblies = {}, factors = {}) => ({ assembly: (id) => assemblies[id], factor: (id) => factors[id] });
    const design = { buildings: [{ assemblies: { wall: "w1", roof: null }, pv: { enabled: true, factors: { modules: "pv1" } }, reuse: { existing: true, elements: { wall: { existing: "ex1", upgrade: "up1" } } } }] };
    const A = { w1: { layers: [{ material: "m1", bridge: { material: "m2" }, items: [{ material: "m3" }] }] }, ex1: { layers: [] }, up1: { layers: [{ material: "m4" }] } };
    const F = { m1: { gwp: 1 }, m2: { gwp: 2 }, m3: { gwp: 3 }, m4: { gwp: 4 }, pv1: { gwp: 5 }, other: { gwp: 9 } };
    const site = { latitude: -37.8, longitude: 145, north: 0, width: 60, depth: 40, climate: { settings: { periodId: "recent10" }, summary: { hdd: { annual: 1448 }, retrieved: "2026-01-01" } } };

    test("current against the same basis; each change gives its reason", () => {
        const basis = basisOf(design, site, lookups(A, F));
        assert.equal(basis.version, CALC_VERSION);
        assert.deepEqual(staleReasons({ basis }, basis), []);
        assert.deepEqual(staleReasons(null, basis), ["not calculated"]);
        const moved = basisOf(design, { ...site, latitude: -33.9 }, lookups(A, F));
        assert.deepEqual(staleReasons({ basis }, moved), ["the site or its climate has changed"]);
        const factor = basisOf(design, site, lookups(A, { ...F, m2: { gwp: 2.5 } }));
        assert.deepEqual(staleReasons({ basis }, factor), ["an assembly or carbon factor it uses has changed"]);
        const upgrade = basisOf(design, site, lookups(A, { ...F, m4: { gwp: 0 } }));
        assert.ok(staleReasons({ basis }, upgrade).length === 1, "an upgrade's factor counts");
        const pv = basisOf(design, site, lookups(A, { ...F, pv1: { gwp: 0 } }));
        assert.ok(staleReasons({ basis }, pv).length === 1, "a PV factor counts");
        const setting = basisOf(design, site, lookups(A, F), { includePv: false });
        assert.deepEqual(staleReasons({ basis }, setting), ["a setting it depends on has changed"]);
        assert.deepEqual(staleReasons({ basis: { ...basis, version: CALC_VERSION - 1 } }, basis), ["the calculations have changed"]);
    });

    test("not stale for changes it doesn't use: another factor, or the climate being fetched again", () => {
        const basis = basisOf(design, site, lookups(A, F));
        assert.deepEqual(staleReasons({ basis }, basisOf(design, site, lookups(A, { ...F, other: { gwp: 1 } }))), []);
        const refetched = { ...site, climate: { ...site.climate, summary: { ...site.climate.summary, retrieved: "2026-06-01" } } };
        assert.deepEqual(staleReasons({ basis }, basisOf(design, refetched, lookups(A, F))), []);
        const newClimate = { ...site, climate: { ...site.climate, summary: { hdd: { annual: 1500 } } } };
        assert.equal(staleReasons({ basis }, basisOf(design, newClimate, lookups(A, F))).length, 1);
    });
});

describe("options: compare", () => {
    const summary = (gfa, kg, total, complete = true) => ({
        area: { gfa, far: gfa / 2400, height: 10 },
        embodied: { kg, complete },
        lifecycle: { period: 60, total, complete, stages: { A1A3: kg, A4: 0, A5: 0, B4: 0, B6: total - kg, C: 0, D: 0 } },
    });
    const cols = [
        { id: "a", name: "A", summary: summary(1000, 300000, 800000) },
        { id: "b", name: "B", summary: summary(1500, 360000, 900000) },
        { id: "c", name: "C", summary: summary(1000, 200000, 700000), stale: true },
    ];
    const row = (cmp, key) => cmp.rows.find((r) => r.key === key);

    test("differences from the reference, absolute and %, with better and worse", () => {
        const cmp = compare(cols, "a");
        assert.equal(cmp.reference, "a");
        const e = row(cmp, "embodied").cells;
        assert.equal(e[0].diff, undefined, "none for the reference");
        assert.close(e[1].diff, 60000, 1e-9);
        assert.close(e[1].pct, 0.2, 1e-12);
        assert.equal(e[1].verdict, "worse");
        assert.equal(e[2].verdict, "better");
        const per = row(cmp, "embodiedPerGfa").cells;
        assert.close(per[1].v, 240, 1e-9);
        assert.equal(per[1].verdict, "better", "less per m² is better though the total is higher");
        assert.equal(row(cmp, "gfa").cells[1].verdict, null, "a size is neither better nor worse");
    });

    test("best among complete, current values only", () => {
        const cmp = compare(cols, "a");
        const e = row(cmp, "embodied").cells;
        assert.ok(!e[2].best, "C is out of date");
        assert.ok(e[0].best && !e[1].best);
        const per = row(cmp, "wholeLifePerGfa").cells;
        assert.ok(per[1].best, "B: 600 kg/m² against 800");
        const incomplete = compare([cols[0], { ...cols[1], summary: summary(1500, 100000, 200000, false) }], "a");
        assert.ok(!row(incomplete, "embodied").cells[1].best, "an incomplete value can't be best");
        assert.ok(!row(incomplete, "embodied").cells[1].complete);
    });

    test("missing results stay empty; every metric has a label, unit and a getter", () => {
        const cmp = compare([...cols, { id: "d", name: "D", summary: null }], "b");
        for (const r of cmp.rows) assert.equal(r.cells[3].v, null, r.key);
        assert.equal(row(cmp, "heating").cells[0].v, null, "no thermal results in these summaries");
        for (const m of METRICS) assert.ok(m.label && typeof m.unit === "string" && typeof m.get === "function" && [null, "lower", "higher"].includes(m.better), m.key);
        assert.equal(compare(cols, "nope").reference, null);
    });
});
