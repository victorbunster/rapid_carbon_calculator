// SVG section of an assembly: one band per layer, drawn to scale, with a hatch
// per kind of material, framing, numbered markers and outside / inside labels.
//
//   sectionSvg(assembly, calcAssembly(assembly, factorDb)) -> <svg>
//
// Walls and windows are drawn outside → inside from left to right, roofs from top
// (outside) down, floors from the underside up.

const NS = "http://www.w3.org/2000/svg";
const W = 600;
const H = 300;
const MIN_PX = 4; // thinnest band drawn, so membranes and sheet metal stay visible
const AIR_CAP = 120; // mm: deeper air spaces (roof space, subfloor) are drawn shortened

function s(tag, attrs = {}, ...children) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, v);
    el.append(...children.filter((c) => c != null));
    return el;
}

/** Material family used for colour and hatch, from the layer kind, its name and its factor. */
export function family(layer, factor) {
    if (layer.kind === "air") return "air";
    if (layer.kind === "gas") return "gas";
    const text = [layer.name, factor?.name, factor?.type, factor?.id].join(" ").toLowerCase();
    const rules = [
        ["insulation", /insulation|batt|blanket|wool|eps|xps|pir|polystyrene|polyiso|foam|phenolic/],
        ["glass", /glass|glaz/],
        ["metal", /steel|alumin|metal|zinc|copper/],
        ["aac", /aac|autoclaved/],
        ["block", /block/],
        ["masonry", /clay|terracotta|brick|stone|ceramic/],
        ["concrete", /concrete|screed|topping|hollow core|shotcrete|slab|precast|mortar|render/],
        ["timber", /timber|clt|glt|lvl|plywood|particleboard|osb|mdf|softwood|hardwood|weatherboard|wood/],
        ["board", /plasterboard|fibre cement|gypsum|plaster|board|sheet/],
        ["finish", /carpet|vinyl|rubber|linoleum|laminate|flooring|epoxy/],
        ["membrane", /membrane|sarking|wrap|bitumen|waterproof/],
    ];
    return rules.find(([, re]) => re.test(text))?.[0] ?? "other";
}

export const FAMILY_FILL = {
    air: "#ffffff",
    gas: "#f3faff",
    insulation: "#fff3b0",
    glass: "#cfe8f3",
    metal: "#8a949e",
    aac: "#eeeeea",
    masonry: "#e9b9a0",
    block: "#d3d3cf",
    concrete: "#d6d6d2",
    timber: "#ecd5a6",
    board: "#f1f1ef",
    finish: "#bccbdc",
    membrane: "#4b5560",
    other: "#e4e4e4",
};

/** Hatch patterns, one per family; drawn over the fill. */
function defs(prefix) {
    const p = (id, w, h, ...children) => s("pattern", { id: `${prefix}-${id}`, width: w, height: h, patternUnits: "userSpaceOnUse" }, ...children);
    const line = (d, extra = {}) => s("path", { d, fill: "none", stroke: "#000", "stroke-opacity": 0.35, "stroke-width": 0.8, ...extra });
    return s(
        "defs",
        {},
        p("concrete", 14, 14,
            s("circle", { cx: 3, cy: 4, r: 0.9, fill: "#555" }),
            s("circle", { cx: 10, cy: 2, r: 0.6, fill: "#555" }),
            s("circle", { cx: 8, cy: 10, r: 1.1, fill: "#555" }),
            s("path", { d: "M1 11 l2.5 -2 l1 2.6 z", fill: "none", stroke: "#666", "stroke-width": 0.6 }),
            s("path", { d: "M11 7 l2 1.5 l-2.2 1.2 z", fill: "none", stroke: "#666", "stroke-width": 0.6 })),
        p("masonry", 8, 8, line("M-2 10 L10 -2 M-2 2 L2 -2 M6 10 L10 6")),
        p("timber", 24, 10, line("M0 3 C6 1 12 5 24 3 M0 8 C8 6 14 10 24 8", { "stroke-opacity": 0.3 })),
        p("insulation", 12, 12, line("M0 6 Q3 0 6 6 T12 6", { stroke: "#a07800", "stroke-opacity": 0.6 })),
        p("aac", 10, 10, s("circle", { cx: 3, cy: 3, r: 1.3, fill: "none", stroke: "#999", "stroke-width": 0.6 }), s("circle", { cx: 8, cy: 7, r: 0.9, fill: "none", stroke: "#999", "stroke-width": 0.6 })),
        p("board", 10, 10, s("circle", { cx: 5, cy: 5, r: 0.5, fill: "#999" })),
        p("finish", 6, 6, line("M0 6 L6 0", { "stroke-opacity": 0.25 })),
        p("other", 8, 8, line("M0 8 L8 0 M0 0 L8 8", { "stroke-opacity": 0.2 })),
        p("glass", 12, 12, line("M2 10 L6 2", { stroke: "#4a90b0", "stroke-opacity": 0.5 })),
    );
}

function hatchRect(prefix, fam, x, y, w, h, extra = {}) {
    const g = s("g", {});
    g.append(s("rect", { x, y, width: w, height: h, fill: FAMILY_FILL[fam] }));
    const hatch = fam === "block" ? "masonry" : fam;
    if (!["air", "gas", "metal", "membrane"].includes(fam)) g.append(s("rect", { x, y, width: w, height: h, fill: `url(#${prefix}-${hatch})` }));
    g.append(s("rect", { x, y, width: w, height: h, fill: "none", stroke: "#4a525b", "stroke-width": 0.8, ...extra }));
    return g;
}

/** Spread marker positions so neighbours are at least `gap` apart, keeping them inside [lo, hi]. */
function spread(targets, gap, lo, hi) {
    const out = [...targets];
    for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], i ? out[i - 1] + gap : lo);
    const over = out.length ? out.at(-1) - hi : 0;
    if (over > 0) {
        out[out.length - 1] = hi;
        for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1] - gap);
    }
    return out;
}

let uid = 0;

/**
 * @param {object} a assembly
 * @param {object} r result of calcAssembly(a, ...)
 * @param {(f: object) => string} [familyOf] optional override of family()
 */
export function sectionSvg(a, r, { title } = {}) {
    const prefix = `sec${++uid}`;
    const svg = s("svg", { viewBox: `0 0 ${W} ${H}`, class: "section-svg", role: "img", "aria-label": title ?? `Section of ${a.name}` });
    svg.append(defs(prefix));
    const layers = r.layers;
    if (!layers.length) return svg;

    const vertical = a.type === "roof" || a.type === "floor"; // layers stacked top to bottom
    const shown = layers.map((l) => (l.kind === "air" && l.thickness > AIR_CAP ? AIR_CAP : l.thickness));
    const total = shown.reduce((x, y) => x + y, 0) || 1;
    const span = vertical ? 220 : 380; // px along the stacking direction
    const scale = Math.min(span / total, 6);
    let px = shown.map((t) => Math.max(MIN_PX, t * scale));
    const sumPx = px.reduce((x, y) => x + y, 0);
    if (sumPx > span) px = px.map((p) => (p * span) / sumPx);
    const length = px.reduce((x, y) => x + y, 0);

    // Order on screen: floors are drawn with the walking surface on top.
    const order = a.type === "floor" ? [...layers.keys()].reverse() : [...layers.keys()];
    const start = vertical ? (H - length) / 2 + 6 : (W - length) / 2 + 20;
    const pos = new Map();
    let cursor = start;
    for (const i of order) {
        pos.set(i, [cursor, px[i]]);
        cursor += px[i];
    }

    // The strip across the stacking direction.
    const across = vertical ? [150, 548] : [44, 256]; // x-range (vertical) or y-range (horizontal)
    const isWindow = a.type === "window";
    let frameBand = null;
    if (isWindow && r.frame && a.frame) {
        // Head and sill: a frame band at the top and bottom of the glazing.
        const depthMm = a.frame.depth ?? Math.max(total + 40, 60);
        const depthPx = Math.min(depthMm * scale, 300);
        const fh = Math.max(14, (a.frame.fraction ?? 0.2) * 212 * 0.5);
        const cx = start + length / 2;
        frameBand = { x: cx - depthPx / 2, w: depthPx, h: fh };
    }

    const g = s("g", {});
    svg.append(g);
    layers.forEach((l, i) => {
        const [p0, len] = pos.get(i);
        const fam = family(l, l.factor);
        const y0 = isWindow && frameBand ? across[0] + frameBand.h : across[0];
        const y1 = isWindow && frameBand ? across[1] - frameBand.h : across[1];
        const rect = vertical ? [across[0], p0, across[1] - across[0], len] : [p0, y0, len, y1 - y0];
        const band = s("g", { class: `sec-layer${l.excluded ? " excluded" : ""}`, "data-layer": i });
        band.append(hatchRect(prefix, fam, ...rect, l.excluded ? { "stroke-dasharray": "3 2" } : {}));
        // Framing: two members crossing the layer.
        if (l.bridge) {
            const bf = family({ name: l.bridge.name }, l.bridge.factor);
            const ext = (across[1] - across[0]) / 2;
            const size = Math.max(6, l.bridge.fraction * ext);
            for (const at of [1 / 3, 2 / 3]) {
                const c = across[0] + (across[1] - across[0]) * at;
                const r2 = vertical ? [c - size / 2, p0, size, len] : [p0, c - size / 2, len, size];
                band.append(hatchRect(prefix, bf === "other" ? "timber" : bf, ...r2));
            }
        }
        // Hollow core planks: a row of voids.
        if (/hollow core/i.test(`${l.name} ${l.factor?.name ?? ""}`)) {
            const d = len * 0.55;
            const n = Math.max(3, Math.floor((across[1] - across[0]) / (d * 1.4)));
            for (let k = 0; k < n; k++) {
                const c = across[0] + ((k + 0.5) * (across[1] - across[0])) / n;
                const [cx, cy] = vertical ? [c, p0 + len / 2] : [p0 + len / 2, c];
                band.append(s("circle", { cx, cy, r: d / 2, fill: "#fbfbfa", stroke: "#4a525b", "stroke-width": 0.8 }));
            }
        }
        // Shortened air space: break marks.
        if (l.kind === "air" && l.thickness > AIR_CAP) {
            const m = p0 + len / 2;
            const d = vertical
                ? `M${across[0] - 6} ${m - 4} l12 8 M${across[1] - 6} ${m - 4} l12 8`
                : `M${m - 4} ${across[0] - 6} l8 12 M${m - 4} ${across[1] - 6} l8 12`;
            band.append(s("path", { d, stroke: "#4a525b", "stroke-width": 1.2, fill: "none" }));
        }
        // Air / gas label, and thickness where there's room.
        const label = l.kind === "air" ? (l.excluded ? "ventilated" : "air") : l.kind === "gas" ? (a.layers[i].gas ?? "air") : null;
        if (vertical) {
            if (len >= 11) band.append(s("text", { x: across[1] - 6, y: p0 + len / 2 + 4, "text-anchor": "end", class: "sec-dim" }, `${fmt(l.thickness)}`));
            if (label && len >= 11) band.append(s("text", { x: (across[0] + across[1]) / 2, y: p0 + len / 2 + 4, "text-anchor": "middle", class: "sec-air" }, label));
        } else {
            if (len >= 18) band.append(s("text", { x: p0 + len / 2, y: across[1] + 14, "text-anchor": "middle", class: "sec-dim" }, `${fmt(l.thickness)}`));
            if (label && len >= 14)
                band.append(s("text", { x: p0 + len / 2, y: (across[0] + across[1]) / 2, "text-anchor": "middle", class: "sec-air", transform: `rotate(-90 ${p0 + len / 2} ${(across[0] + across[1]) / 2})` }, label));
        }
        band.append(s("title", {}, `${i + 1}. ${l.name} · ${fmt(l.thickness)} mm`));
        g.append(band);
    });

    if (frameBand) {
        const fam = family({ name: a.frame.name }, r.frame?.factor);
        for (const y of [across[0], across[1] - frameBand.h]) g.append(hatchRect(prefix, fam, frameBand.x, y, frameBand.w, frameBand.h));
        g.append(s("text", { x: frameBand.x + frameBand.w + 6, y: across[0] + frameBand.h / 2 + 4, class: "sec-note" }, "frame"));
    }

    // Numbered markers with leaders.
    const centres = layers.map((_, i) => pos.get(i)[0] + pos.get(i)[1] / 2);
    const sorted = [...layers.keys()].sort((p, q) => centres[p] - centres[q]);
    const lo = vertical ? 24 : 30;
    const hi = vertical ? H - 24 : W - 30;
    const spots = spread(sorted.map((i) => centres[i]), 18, lo, hi);
    const marks = s("g", { class: "sec-marks" });
    sorted.forEach((i, k) => {
        const m = spots[k];
        const [mx, my, ex, ey] = vertical ? [118, m, across[0], centres[i]] : [m, 22, centres[i], across[0]];
        marks.append(
            s("g", { class: "sec-mark", "data-layer": i },
                s("path", { d: vertical ? `M${mx + 9} ${my} L${ex - 8} ${my} L${ex} ${ey}` : `M${mx} ${my + 9} L${mx} ${ey - 8} L${ex} ${ey}`, class: "sec-leader" }),
                s("circle", { cx: mx, cy: my, r: 8.5 }),
                s("text", { x: mx, y: my + 3.8, "text-anchor": "middle" }, String(i + 1))),
        );
    });
    svg.append(marks);

    // Outside / inside.
    const sides = {
        wall: ["Outside", "Inside"],
        window: ["Outside", "Inside"],
        roof: ["Outside", "Inside"],
        floor: ["Below", "Floor surface"],
        partition: ["Room", "Room"],
    }[a.type] ?? ["Outside", "Inside"];
    if (vertical) {
        const top = a.type === "floor" ? sides[1] : sides[0];
        const bottom = a.type === "floor" ? sides[0] : sides[1];
        svg.append(s("text", { x: across[1], y: start - 8, "text-anchor": "end", class: "sec-side" }, top));
        svg.append(s("text", { x: across[1], y: start + length + 16, "text-anchor": "end", class: "sec-side" }, bottom));
    } else {
        svg.append(s("text", { x: start - 8, y: H / 2, "text-anchor": "end", class: "sec-side" }, sides[0]));
        svg.append(s("text", { x: start + length + 8, y: H / 2, class: "sec-side" }, sides[1]));
    }

    // Overall thickness.
    const t = s("g", { class: "sec-total" });
    if (vertical) {
        const x = across[1] + 14;
        t.append(s("path", { d: `M${x} ${start} L${x} ${start + length} M${x - 4} ${start} l8 0 M${x - 4} ${start + length} l8 0`, class: "sec-dimline" }));
    } else {
        const y = across[1] + 26;
        t.append(s("path", { d: `M${start} ${y} L${start + length} ${y} M${start} ${y - 4} l0 8 M${start + length} ${y - 4} l0 8`, class: "sec-dimline" }));
        t.append(s("text", { x: start + length / 2, y: y + 13, "text-anchor": "middle", class: "sec-dim" }, `${fmt(r.thickness)} mm`));
    }
    svg.append(t);
    if (vertical) svg.append(s("text", { x: across[1], y: H - 4, "text-anchor": "end", class: "sec-dim" }, `Total ${fmt(r.thickness)} mm`));
    return svg;
}

const fmt = (n) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });
