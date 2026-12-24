// Section diagrams (src/sectionDiagram.js): every library assembly is drawn to scale (layers,
// framing, window frames, the scale bar and the overall dimension), its text stays inside the
// drawing without overlaps, and the temperature profile runs one way between the surfaces.

import { calcAssembly, loadAssemblyDb } from "../../src/assemblies.js";
import { loadFactorDb } from "../../src/factors.js";
import { family, memberSize, sectionSvg, svgFile, temperatureProfile } from "../../src/sectionDiagram.js";
import { assert, describe, test } from "./harness.js";

const dbs = Promise.all([loadFactorDb(), loadAssemblyDb()]);
const EPS = 1e-3; // px: coordinates are written to 0.001 px

/** Draw in the page (text needs layout for its boxes), run fn, then remove it. */
async function drawn(a, opts, fn) {
    const [fdb] = await dbs;
    const r = calcAssembly(a, fdb);
    const host = Object.assign(document.createElement("div"), { style: "position:absolute;left:-10000px;top:0;width:640px" });
    const svg = sectionSvg(a, r, opts);
    host.append(svg);
    document.body.append(host);
    try {
        return await fn(svg, r);
    } finally {
        host.remove();
    }
}

const library = async () => (await dbs)[1].all().filter((a) => a.source === "library");
const boxOf = (el) => {
    const b = el.getBBox();
    return { x0: b.x, y0: b.y, x1: b.x + b.width, y1: b.y + b.height };
};
const overlap = (p, q) => Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0) > 0.5 && Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0) > 0.5;
/** All text, with the lines of a wrapped label joined by spaces. */
const labelText = (svg) => [...svg.querySelectorAll("text")].map((t) => [...t.querySelectorAll("tspan")].map((x) => x.textContent).join(" ") || t.textContent).join(" ");
const fmt = (n) => n.toLocaleString("en-AU", { maximumFractionDigits: 2 });

describe("section diagram: to scale", () => {
    test("every library assembly: one band per layer, each at its thickness × the scale", async () => {
        for (const a of await library()) {
            await drawn(a, {}, (svg, r) => {
                const scale = Number(svg.dataset.scale);
                const bands = [...svg.querySelectorAll(".sec-layer")];
                assert.equal(bands.length, a.layers.length, a.id);
                let broken = 0;
                for (const b of bands) {
                    const mm = Number(b.dataset.mm);
                    const shownMm = Number(b.dataset.shown);
                    assert.close(Number(b.dataset.len), shownMm * scale, EPS, `${a.id} layer ${b.dataset.layer}`);
                    if (shownMm < mm) {
                        broken++;
                        assert.equal(r.layers[b.dataset.layer].kind, "air", `${a.id}: only air spaces are shortened`);
                    } else assert.equal(shownMm, mm, a.id);
                }
                // Bands follow each other with no gap, in order (floors from the top surface down).
                const sorted = bands.map((b) => [Number(b.dataset.pos), Number(b.dataset.len), Number(b.dataset.layer)]).sort((p, q) => p[0] - q[0]);
                for (let k = 1; k < sorted.length; k++) assert.close(sorted[k][0], sorted[k - 1][0] + sorted[k - 1][1], EPS, a.id);
                const idx = sorted.map((x) => x[2]);
                assert.deepEqual(idx, a.type === "floor" ? [...a.layers.keys()].reverse() : [...a.layers.keys()], `${a.id}: layer order`);
                // The overall dimension is the assembly's real thickness.
                const total = svg.querySelector(".sec-total-text");
                assert.close(Number(total.dataset.mm), r.thickness, EPS, a.id);
                assert.equal(total.textContent, `${fmt(r.thickness)} mm`, a.id);
                // The scale bar is drawn at the same scale.
                const bar = svg.querySelector(".sec-scale");
                assert.close(Number(bar.dataset.px), Number(bar.dataset.mm) * scale, EPS, a.id);
                if (broken) assert.ok(labelText(svg).includes("drawn shortened"), `${a.id}: a broken air space says so`);
            });
        }
    });

    test("framing: members at their width and spacing, at the drawing's scale", async () => {
        let checked = 0;
        for (const a of await library()) {
            await drawn(a, {}, (svg, r) => {
                const scale = Number(svg.dataset.scale);
                r.layers.forEach((l, i) => {
                    if (!l.bridge) return;
                    const m = memberSize(a.layers[i].bridge, family({ name: l.bridge.name }, l.bridge.factor));
                    assert.ok(!m.assumed, `${a.id}: the library gives member sizes`);
                    const g = svg.querySelector(`.sec-layer[data-layer="${i}"] .sec-members`);
                    assert.close(Number(g.dataset.widthPx), m.width * scale, EPS, a.id);
                    assert.close(Number(g.dataset.spacingPx), m.spacing * scale, EPS, a.id);
                    const centres = [...g.querySelectorAll(".sec-member")].map((el) => Number(el.dataset.c)).sort((p, q) => p - q);
                    assert.ok(centres.length >= 1, a.id);
                    for (let k = 1; k < centres.length; k++) assert.close(centres[k] - centres[k - 1], m.spacing * scale, 1e-3, a.id);
                    checked++;
                });
            });
        }
        assert.ok(checked >= 10, `${checked} framed layers`);
    });

    test("thin layers keep their place: steel sheeting 0.48 mm", async () => {
        const a = (await dbs)[1].get("library/roof/metal-deck-raked-r4-0");
        await drawn(a, {}, (svg) => {
            const band = svg.querySelector('.sec-layer[data-layer="0"]');
            assert.close(Number(band.dataset.len), 0.48 * Number(svg.dataset.scale), EPS);
        });
    });

    test("windows: the frame at its depth and sightline; defaults said to be indicative", async () => {
        const adb = (await dbs)[1];
        await drawn(adb.get("library/window/timber-double-6-12-6-air"), {}, (svg) => {
            const scale = Number(svg.dataset.scale);
            const f = svg.querySelectorAll(".sec-frame");
            assert.equal(f.length, 2, "head and sill");
            assert.close(Number(f[0].dataset.depthPx), 68 * scale, EPS);
            assert.ok(labelText(svg).includes("sightline not given"));
            assert.ok(!labelText(svg).includes("depth and sightline not given"));
        });
        await drawn(adb.get("library/window/aluminium-tb-double-low-e-argon"), {}, (svg) => {
            assert.equal(svg.querySelectorAll(".sec-lowe").length, 1, "one low-E coating");
            assert.ok(labelText(svg).includes("low-E on face 3"));
            assert.equal(svg.querySelectorAll(".sec-spacer").length, 2);
            assert.ok(labelText(svg).includes("depth and sightline not given"));
        });
    });
});

describe("section diagram: text", () => {
    test("every library assembly: text inside the drawing, no two pieces overlapping", async () => {
        for (const a of await library()) {
            for (const labels of ["names", "numbers"]) {
                await drawn(a, { labels }, (svg) => {
                    const [, , w, h] = svg.getAttribute("viewBox").split(" ").map(Number);
                    const boxes = [...svg.querySelectorAll("text")].map((t) => [t.textContent, boxOf(t)]);
                    for (const [text, b] of boxes) assert.ok(b.x0 >= -0.5 && b.y0 >= -0.5 && b.x1 <= w + 0.5 && b.y1 <= h + 0.5, `${a.id} (${labels}): "${text}" outside the drawing`);
                    for (let i = 0; i < boxes.length; i++)
                        for (let j = i + 1; j < boxes.length; j++) assert.ok(!overlap(boxes[i][1], boxes[j][1]), `${a.id} (${labels}): "${boxes[i][0]}" overlaps "${boxes[j][0]}"`);
                    assert.equal(svg.querySelectorAll(".sec-label").length, a.layers.length + (a.frame ? 1 : 0), a.id);
                });
            }
        }
    });

    test("label text at its usual size is at least 10 px", async () => {
        const a = (await dbs)[1].get("library/wall/brick-veneer-timber-frame-r2-5");
        await drawn(a, {}, (svg) => {
            const k = svg.getBoundingClientRect().width / Number(svg.getAttribute("viewBox").split(" ")[2]);
            for (const t of svg.querySelectorAll("text")) assert.ok(parseFloat(getComputedStyle(t).fontSize) * k >= 10 - 1e-9, t.textContent);
        });
    });

    test("an SVG file carries its own styles", async () => {
        const a = (await dbs)[1].get("library/roof/concrete-slab-200-pir");
        await drawn(a, {}, (svg) => {
            const text = svgFile(svg);
            assert.ok(text.startsWith("<?xml") && text.includes("<style>") && text.includes('width="640"'));
            assert.ok(new DOMParser().parseFromString(text, "image/svg+xml").querySelector("parsererror") == null);
        });
    });
});

describe("section diagram: temperature profile", () => {
    test("rises from outside to inside, and matches the U-value's heat flow", async () => {
        const [fdb, adb] = await dbs;
        for (const a of await library()) {
            const r = calcAssembly(a, fdb);
            await drawn(a, { temperature: { inside: 20, outside: -2 } }, (svg) => {
                const path = svg.querySelector(".sec-temp");
                if (a.type === "partition" || (a.type === "floor" && a.on_ground)) return assert.equal(path, null, a.id);
                const temps = JSON.parse(path.dataset.temps);
                assert.equal(temps[0], -2, a.id);
                assert.equal(temps.at(-1), 20, a.id);
                for (let k = 1; k < temps.length; k++) assert.ok(temps[k] >= temps[k - 1] - 1e-9, `${a.id}: falls at point ${k}`);
            });
            // Without framing the heat flow is the U-value's: q = U × ΔT.
            if (a.type !== "window" && a.type !== "partition" && !r.layers.some((l) => l.bridge) && !(a.type === "floor" && a.on_ground)) {
                const p = temperatureProfile(r, 20, 0);
                assert.close(p.q, r.Ucalc * 20, 1e-9, a.id);
            }
        }
        assert.ok(adb.get("library/floor/slab-on-ground-100-vinyl").on_ground);
    });

    test("can be turned off", async () => {
        const a = (await dbs)[1].get("library/wall/double-brick-cavity");
        await drawn(a, { temperature: null }, (svg) => assert.equal(svg.querySelector(".sec-temp"), null));
    });
});
