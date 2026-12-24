// SVG section of an assembly, drawn to scale:
//
//   sectionSvg(assembly, calcAssembly(assembly, factorDb), options) -> <svg>
//
//   options: { title, labels: "names" (default) | "numbers",
//              temperature: { inside, outside, note } | null (no profile); default 20 / 0 °C }
//
// - One scale (px per mm, shown by a scale bar) along and across the layers. Every layer is
//   drawn at its thickness; one thinner than a pixel is drawn as a line at its place.
// - The one exception is a deep air space (a roof space, a subfloor): drawn shortened between
//   break lines, with its real depth in its label and in the overall dimension.
// - Framing (studs, rafters, joists, battens) is cut in section at its width and spacing.
// - Windows: a vertical section through the head and the sill, the frame at its depth and
//   sightline, the glazing unit with its panes, gaps, spacers and low-E coatings; the glass
//   height is broken.
// - Labels with leader lines name each layer, its thickness and its framing, on the right.
// - A steady-state temperature profile from the layers' R (through the insulation, between
//   any framing).
//
// Walls, windows and partitions run outside → inside from left to right; roofs have the outside
// on top; floors the walking surface on top.

const NS = "http://www.w3.org/2000/svg";
const W = 640; // viewBox width; the height follows the drawing
const SMAX = 4; // px per mm at most (a single pane is not drawn 300 px wide)
const FONT = 11; // label font size, px of the viewBox
const LINE = 13; // label line height
const CHAR = 0.55; // average character width per font size, for wrapping labels
const LX = 408; // labels' left edge
const LABEL_W = W - 8 - LX; // labels' width
const BREAK_MIN = 150; // mm: air spaces deeper than this, and deep next to the rest, are broken
const AIR_GAP = 14; // px of air drawn outside each face, for the temperature profile

/** Nominal framing width (mm) when the assembly gives none; the spacing then follows from the fraction. */
export const DEFAULT_MEMBER_WIDTH = { timber: 45, metal: 50, other: 45 };
/** Window frame depth and sightline (mm) when the assembly gives none: indicative, and said so on the drawing. */
export const DEFAULT_FRAME = { metal: { depth: 100, sightline: 50 }, timber: { depth: 70, sightline: 65 }, other: { depth: 80, sightline: 60 } };

function s(tag, attrs = {}, ...children) {
    const el = document.createElementNS(NS, tag);
    // Geometry to 0.001 px; data-* attributes keep full precision (the tests read them).
    for (const [k, v] of Object.entries(attrs)) if (v != null) el.setAttribute(k, typeof v === "number" && !k.startsWith("data-") ? +v.toFixed(3) : v);
    el.append(...children.filter((c) => c != null));
    return el;
}

/** Material family used for colour and hatch, from the layer kind, its name and its factor. */
export function family(layer, factor) {
    if (layer.kind === "air") return "air";
    if (layer.kind === "gas") return "gas";
    const text = [layer.name, factor?.name, factor?.type, factor?.id].join(" ").toLowerCase();
    const rules = [
        ["rigid", /\b(eps|xps|pir|polyiso\w*|polystyrene|phenolic)\b|foam board|insulation board/],
        ["insulation", /insulation|batt|blanket|wool|foam/],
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

/** Light tints, so the hatches carry the material in greyscale and print. */
export const FAMILY_FILL = {
    air: "#ffffff",
    gas: "#eef6fb",
    insulation: "#fff3b0",
    rigid: "#fbeec0",
    glass: "#cfe8f3",
    metal: "#7d8791",
    aac: "#eeeeea",
    masonry: "#efc7b2",
    block: "#dededa",
    concrete: "#e0e0dc",
    timber: "#f0dcb2",
    board: "#f4f4f2",
    finish: "#d3dce8",
    membrane: "#2b3138",
    other: "#e8e8e8",
};

const STYLE = `
.section-svg text { font-family: system-ui, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }
.section-svg .sec-lbl { font-size: ${FONT}px; fill: #1d2228; }
.section-svg .sec-lbl .sub { font-size: 10px; fill: #5b6570; }
.section-svg .sec-num .sec-badge { fill: #fff; stroke: #4a525b; stroke-width: 1; }
.section-svg .sec-num text { font-size: 10px; font-weight: 600; fill: #1d2228; }
.section-svg .sec-dim { font-size: 10px; fill: #3b434c; }
.section-svg .sec-side { font-size: 10px; fill: #5b6570; font-weight: 600; letter-spacing: 0.06em; }
.section-svg .sec-note { font-size: 10px; fill: #5b6570; }
.section-svg .sec-dimline, .section-svg .sec-scale path { stroke: #3b434c; stroke-width: 0.8; fill: none; }
.section-svg .sec-leader { stroke: #4a525b; stroke-width: 0.7; fill: none; }
.section-svg .sec-dot { fill: #1d2228; }
.section-svg .sec-break { stroke: #3b434c; stroke-width: 0.9; fill: #fff; }
.section-svg .sec-temp { stroke: #c0392b; stroke-width: 1.6; fill: none; stroke-linejoin: round; }
.section-svg .sec-temp-halo { stroke: #fff; stroke-width: 4; fill: none; stroke-linejoin: round; opacity: 0.85; }
.section-svg .sec-temp-text { font-size: 10px; fill: #c0392b; font-weight: 600; }
.section-svg .sec-layer.excluded > g { opacity: 0.6; }
`;

/** Hatch patterns. `rotate` turns the directional ones (timber grain) to run along vertical layers. */
function defs(prefix, rotate) {
    const p = (id, w, h, attrs, ...children) => s("pattern", { id: `${prefix}-${id}`, width: w, height: h, patternUnits: "userSpaceOnUse", ...attrs }, ...children);
    const line = (d, extra = {}) => s("path", { d, fill: "none", stroke: "#1d2228", "stroke-opacity": 0.45, "stroke-width": 0.6, ...extra });
    const turn = rotate ? { patternTransform: "rotate(90)" } : {};
    return s(
        "defs",
        {},
        s("style", {}, STYLE),
        // Concrete: stipple and aggregate (AS 1100.301 / ISO 128-50 practice).
        p("concrete", 16, 16, {},
            s("circle", { cx: 3, cy: 4, r: 0.7, fill: "#333" }),
            s("circle", { cx: 11, cy: 2.5, r: 0.5, fill: "#333" }),
            s("circle", { cx: 8, cy: 11, r: 0.8, fill: "#333" }),
            s("circle", { cx: 14, cy: 13, r: 0.5, fill: "#333" }),
            line("M1.5 13.5 l2.6 -2.2 l1.1 2.9 z M11.5 6.5 l2.3 1.7 l-2.5 1.3 z")),
        // Brick and stone: 45° hatch.
        p("masonry", 5, 5, {}, line("M-1 6 L6 -1 M-1 1 L1 -1 M4 6 L6 4")),
        // Concrete block: 45° hatch and stipple.
        p("block", 8, 8, {}, line("M-1 9 L9 -1 M-1 1 L1 -1 M7 9 L9 7"), s("circle", { cx: 6, cy: 6, r: 0.5, fill: "#333" })),
        // Timber along the grain: grain lines.
        p("timber", 30, 6, turn, line("M0 2 C8 0.5 16 3.5 30 2 M0 5 C10 3.8 18 6 30 5", { "stroke-opacity": 0.4 })),
        // Rigid insulation board: crossed diagonals.
        p("rigid", 10, 10, {}, line("M0 0 L10 10 M10 0 L0 10", { stroke: "#7a5a00", "stroke-opacity": 0.5 })),
        // Aerated concrete: small voids.
        p("aac", 10, 10, {}, s("circle", { cx: 3, cy: 3, r: 1.3, fill: "none", stroke: "#666", "stroke-width": 0.6 }), s("circle", { cx: 8, cy: 7, r: 0.9, fill: "none", stroke: "#666", "stroke-width": 0.6 })),
        // Boards (plasterboard, fibre cement): fine stipple.
        p("board", 5, 5, {}, s("circle", { cx: 1.5, cy: 1.5, r: 0.45, fill: "#555" }), s("circle", { cx: 4, cy: 3.8, r: 0.35, fill: "#555" })),
        p("finish", 4, 4, {}, line("M0 4 L4 0", { "stroke-opacity": 0.35 })),
        p("other", 8, 8, {}, line("M0 8 L8 0 M0 0 L8 8", { "stroke-opacity": 0.25 })),
    );
}

const HATCHED = new Set(["concrete", "masonry", "block", "timber", "rigid", "aac", "board", "finish", "other"]);

/** A filled rectangle with its hatch and outline (the outline last, for highlighting). */
function hatchRect(prefix, fam, x, y, w, h, extra = {}) {
    const g = s("g", {});
    g.append(s("rect", { x, y, width: w, height: h, fill: FAMILY_FILL[fam] ?? FAMILY_FILL.other }));
    if (HATCHED.has(fam) && w > 2 && h > 2) g.append(s("rect", { x, y, width: w, height: h, fill: `url(#${prefix}-${fam})` }));
    g.append(s("rect", { x, y, width: w, height: h, fill: "none", stroke: "#3b434c", "stroke-width": 0.8, ...extra }));
    return g;
}

/** The batt insulation symbol: a wave filling the layer's depth, along the layer. */
function battPath(x, y, w, h, alongX) {
    const depth = alongX ? h : w;
    const length = alongX ? w : h;
    const period = Math.max(4, depth * 0.55);
    const amp = depth * 0.42;
    const pt = (u, v) => (alongX ? `${x + u} ${y + depth / 2 + v}` : `${x + depth / 2 + v} ${y + u}`);
    let d = `M${pt(-period, 0)} Q${pt(-period * 0.75, -amp * 2)} ${pt(-period / 2, 0)}`;
    for (let u = 0; u < length + period; u += period / 2) d += ` T${pt(u, 0)}`;
    return s("path", { d, fill: "none", stroke: "#8a6a00", "stroke-width": 0.8, "stroke-opacity": 0.75 });
}

/** A break line across the section at `at` (along `alongX` lines), from a to b, with a zigzag in the middle. */
function breakLine(at, a, b, alongX) {
    const m = (a + b) / 2;
    const z = 5;
    const pts = [
        [a, 0],
        [m - z, 0],
        [m - z / 2, -z],
        [m + z / 2, z],
        [m + z, 0],
        [b, 0],
    ].map(([u, v]) => (alongX ? `${u} ${at + v}` : `${at + v} ${u}`));
    return s("path", { d: `M${pts.join(" L")}`, class: "sec-break", fill: "none" });
}

/** Spread items of height h[i] so they don't overlap, as close to their targets as they can be, within [lo, hi]. */
function spread(targets, heights, gap, lo, hi) {
    const out = targets.map((t, i) => t - heights[i] / 2);
    for (let i = 0; i < out.length; i++) out[i] = Math.max(out[i], i ? out[i - 1] + heights[i - 1] + gap : lo);
    const end = out.length ? out.at(-1) + heights.at(-1) : 0;
    if (end > hi) {
        out[out.length - 1] = hi - heights.at(-1);
        for (let i = out.length - 2; i >= 0; i--) out[i] = Math.min(out[i], out[i + 1] - heights[i] - gap);
    }
    return out; // top of each item
}

/** Words of `text` in lines of at most `max` characters. */
function wrap(text, max) {
    const lines = [];
    let cur = "";
    for (const w of text.split(" ")) {
        if (cur && (cur + " " + w).length > max) {
            lines.push(cur);
            cur = w;
        } else cur = cur ? `${cur} ${w}` : w;
    }
    if (cur) lines.push(cur);
    return lines;
}

const fmt = (n) => (n ?? 0).toLocaleString("en-AU", { maximumFractionDigits: 2 });
const niceLength = (mmPerPx) => [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].find((L) => L / mmPerPx >= 40) ?? 1000;

/** Framing of a layer as drawn: member width and spacing (mm), and whether they were worked out. */
export function memberSize(bridge, fam) {
    const width = bridge.width ?? DEFAULT_MEMBER_WIDTH[fam] ?? DEFAULT_MEMBER_WIDTH.other;
    const spacing = bridge.spacing ?? width / bridge.fraction;
    return { width, spacing, assumed: bridge.width == null || bridge.spacing == null };
}

/** Steady-state temperatures (°C) at each face, outside → inside, through the clear path; null if it can't be worked out. */
export function temperatureProfile(r, inside, outside) {
    const thermal = r.layers.filter((l) => !l.excluded);
    if (!thermal.length || thermal.some((l) => l.R == null) || inside === outside) return null;
    const total = r.rse + r.rsi + thermal.reduce((t, l) => t + l.R, 0);
    const q = (inside - outside) / total; // W/m², positive heat flow outwards
    const faces = []; // [layer index, outer face T, inner face T]
    let t = outside + q * r.rse;
    for (const l of r.layers) {
        if (l.excluded) {
            faces.push([l.index, outside, outside]);
            continue;
        }
        const t1 = t + q * l.R;
        faces.push([l.index, t, t1]);
        t = t1;
    }
    return { faces, q, inside, outside };
}

let uid = 0;

/**
 * @param {object} a assembly
 * @param {object} r result of calcAssembly(a, ...)
 * @param {{ title?: string, labels?: "names" | "numbers", temperature?: { inside: number, outside: number, note?: string } | null }} [options]
 */
export function sectionSvg(a, r, { title, labels = "names", temperature } = {}) {
    const prefix = `sec${++uid}`;
    const layers = r.layers;
    const isWindow = a.type === "window";
    const vertical = a.type === "roof" || a.type === "floor"; // layers stacked top to bottom
    const svg = s("svg", { xmlns: NS, viewBox: `0 0 ${W} 300`, class: "section-svg", role: "img", "aria-label": title ?? `Section of ${a.name}`, "data-type": a.type });
    svg.append(defs(prefix, !vertical));
    if (!layers.length) return svg;
    const notes = [];

    // --- scale and breaks ---
    const total = layers.reduce((t, l) => t + l.thickness, 0);
    const shown = layers.map((l) => {
        const rest = total - l.thickness;
        if (l.kind !== "air" || l.thickness <= BREAK_MIN || l.thickness <= 0.6 * rest) return l.thickness;
        return Math.min(l.thickness, Math.max(40, Math.round(rest * 0.5)));
    });
    const shownTotal = shown.reduce((x, y) => x + y, 0);
    let frame = null;
    if (isWindow && a.frame) {
        const fam = family({ name: a.frame.name }, r.frame?.factor);
        const def = DEFAULT_FRAME[fam] ?? DEFAULT_FRAME.other;
        frame = { fam, depth: a.frame.depth ?? Math.max(def.depth, shownTotal + 20), sightline: a.frame.sightline ?? def.sightline };
        frame.assumed = [a.frame.depth == null && "depth", a.frame.sightline == null && "sightline"].filter(Boolean);
    }
    const extentMm = Math.max(shownTotal, frame?.depth ?? 0);
    const span = vertical ? 250 : isWindow ? 220 : 320;
    const scale = Math.min(span / Math.max(extentMm, 1e-6), SMAX); // px per mm
    svg.dataset.scale = scale;

    // --- along the stacking direction: start of each layer, px ---
    const length = shownTotal * scale;
    const top = vertical ? 52 : 46; // first y of the drawing
    const start = vertical ? top : 60 + (span - length) / 2;
    const order = a.type === "floor" ? [...layers.keys()].reverse() : [...layers.keys()];
    const pos = new Map();
    let cursor = start;
    for (const i of order) {
        pos.set(i, [cursor, shown[i] * scale]);
        cursor += shown[i] * scale;
    }
    const end = start + length;

    // --- labels (worked out first: they set the strip's length) ---
    const maxChars = Math.floor(LABEL_W / (FONT * CHAR));
    const lowE = new Map(); // glass layer index -> face numbers with a low-E coating
    a.layers.forEach((l, i) => {
        if (l.kind !== "gas" || !l.emissivity) return;
        if (l.emissivity[0] < 0.5 && i > 0) lowE.set(i - 1, [...(lowE.get(i - 1) ?? []), 2 * i]); // inner face of the pane before
        if (l.emissivity[1] < 0.5 && i < a.layers.length - 1) lowE.set(i + 1, [...(lowE.get(i + 1) ?? []), 2 * i + 1]); // outer face of the pane after
    });
    const items = order.map((i) => {
        const l = layers[i];
        const src = a.layers[i];
        let main = `${l.name} · ${fmt(l.thickness)} mm`;
        if (shown[i] < l.thickness) main += " (drawn shortened)";
        if (l.kind === "gas" && src.gas && !l.name.toLowerCase().includes(src.gas)) main += ` · ${src.gas}`;
        if (lowE.has(i)) main += ` · low-E on face ${lowE.get(i).join(", ")}`;
        const sub = [];
        if (l.bridge) {
            const m = memberSize(src.bridge, family({ name: l.bridge.name }, l.bridge.factor));
            sub.push(`${l.bridge.name}, ${fmt(m.width)} wide @ ${fmt(Math.round(m.spacing))} crs${m.assumed ? " (equivalent)" : ""}`);
            if (m.assumed) notes.push(`${l.bridge.name}: no width and spacing given, so drawn ${fmt(m.width)} mm wide at the spacing that gives its ${fmt(l.bridge.fraction * 100)} % share of the area.`);
        }
        if (l.excluded && l.kind === "air" && !/ventilat/i.test(l.name)) sub.push("ventilated: not in the U-value");
        return { i, lines: wrap(main, maxChars), sub: sub.flatMap((t) => wrap(t, maxChars + 2)) };
    });
    if (frame) {
        items.unshift({ i: "frame", lines: wrap(`${a.frame.name ?? "Frame"} · ${fmt(frame.depth)} deep, ${fmt(frame.sightline)} sightline`, maxChars), sub: [] });
        if (frame.assumed.length) notes.push(`Frame ${frame.assumed.join(" and ")} not given: drawn at ${frame.assumed.map((k) => `${fmt(frame[k])} mm`).join(" and ")} (indicative).`);
    }
    for (const it of items) it.h = labels === "numbers" ? 18 : (it.lines.length + it.sub.length) * LINE;

    // --- across: the strip, px ---
    const frameH = frame ? frame.sightline * scale : 0;
    const glassLabels = items.filter((it) => it.i !== "frame");
    const need = glassLabels.reduce((t, it) => t + it.h + 6, 0) + 8;
    const minAcross = vertical ? 324 : 230;
    // A window's glass between head and sill must hold the glass labels; a wall's strip all of them.
    const acrossLen = vertical ? minAcross : isWindow ? 2 * frameH + Math.max(need, 210) : Math.max(minAcross, need);
    const a0 = vertical ? 56 : top; // strip start (x for vertical stacking, y otherwise)
    const a1 = a0 + acrossLen;
    const glass0 = a0 + frameH;
    const glass1 = a1 - frameH;

    // --- layers ---
    const g = s("g", {});
    svg.append(g);
    const clipRect = (id, x, y, w, h) => svg.querySelector("defs").append(s("clipPath", { id }, s("rect", { x, y, width: w, height: h })));
    const temps = temperature === undefined ? { inside: 20, outside: 0 } : temperature;
    layers.forEach((l, i) => {
        const [p0, len] = pos.get(i);
        const fam = family(l, l.factor);
        const q0 = isWindow ? glass0 : a0;
        const q1 = isWindow ? glass1 : a1;
        const rect = vertical ? [q0, p0, q1 - q0, len] : [p0, q0, len, q1 - q0];
        const band = s("g", { class: `sec-layer${l.excluded ? " excluded" : ""}`, "data-layer": i, "data-pos": p0, "data-len": len, "data-mm": l.thickness, "data-shown": shown[i] });
        if (len < 1) {
            // Thinner than a pixel (sheet metal, membranes): a line at its place.
            const m = p0 + len / 2;
            const d = vertical ? `M${q0} ${m} L${q1} ${m}` : `M${m} ${q0} L${m} ${q1}`;
            band.append(s("g", {}, s("path", { d, stroke: fam === "metal" || fam === "membrane" ? "#2b3138" : "#3b434c", "stroke-width": 1.2 }), s("rect", { x: rect[0], y: rect[1], width: rect[2] || 1, height: rect[3] || 1, fill: "none", stroke: "none" })));
        } else {
            band.append(hatchRect(prefix, fam, ...rect, l.excluded ? { "stroke-dasharray": "3 2" } : {}));
            const clip = `${prefix}-c${i}`;
            clipRect(clip, ...rect);
            const inner = s("g", { "clip-path": `url(#${clip})` });
            band.append(inner);
            if (fam === "insulation" && len > 3) inner.append(battPath(...rect, vertical));
            // Hollow core planks: a row of circular cores (symbolic: core size and spacing aren't in the data).
            if (/hollow core/i.test(`${l.name} ${l.factor?.name ?? ""}`)) {
                const d = len * 0.6;
                const n = Math.max(3, Math.floor((q1 - q0) / (d * 1.4)));
                for (let k = 0; k < n; k++) {
                    const c = q0 + ((k + 0.5) * (q1 - q0)) / n;
                    const [cx, cy] = vertical ? [c, p0 + len / 2] : [p0 + len / 2, c];
                    inner.append(s("circle", { cx, cy, r: d / 2, fill: "#fbfbfa", stroke: "#3b434c", "stroke-width": 0.8 }));
                }
            }
            // Framing cut in section at its width and spacing; members at the strip's ends are cut too.
            if (l.bridge) {
                const bf = family({ name: l.bridge.name }, l.bridge.factor);
                const m = memberSize(a.layers[i].bridge, bf);
                const stripMm = (q1 - q0) / scale;
                const offset = m.spacing <= stripMm - m.width ? m.spacing / 2 : 0;
                const mid = (q0 + q1) / 2;
                const wpx = m.width * scale;
                const members = s("g", { class: "sec-members", "data-width-px": wpx, "data-spacing-px": m.spacing * scale });
                for (let k = -6; k <= 6; k++) {
                    const c = mid + (offset + k * m.spacing) * scale;
                    if (c + wpx / 2 < q0 || c - wpx / 2 > q1) continue;
                    const r2 = vertical ? [c - wpx / 2, p0, wpx, len] : [p0, c - wpx / 2, len, wpx];
                    const member = s("g", { class: "sec-member", "data-c": c });
                    if (bf === "metal") {
                        // A cold-formed C section: the web and flanges, about 1 mm steel drawn at least 1 px.
                        const t = Math.max(1, scale);
                        const [x, y, w, h] = r2;
                        member.append(
                            s("path", {
                                d: vertical ? `M${x} ${y} h${t} v${h} h${-t} z M${x} ${y} h${w} v${t} h${-w} z M${x} ${y + h - t} h${w} v${t} h${-w} z` : `M${x} ${y} v${t} h${w} v${-t} z M${x} ${y} h${t} v${h} h${-t} z M${x + w - t} ${y} h${t} v${h} h${-t} z`,
                                fill: FAMILY_FILL.metal,
                            }),
                        );
                    } else {
                        // Timber cut across the grain: the box with its diagonals.
                        member.append(hatchRect(prefix, "timber", ...r2), s("path", { d: `M${r2[0]} ${r2[1]} l${r2[2]} ${r2[3]} M${r2[0] + r2[2]} ${r2[1]} l${-r2[2]} ${r2[3]}`, stroke: "#3b434c", "stroke-width": 0.6 }));
                    }
                    members.append(member);
                }
                inner.append(members);
            }
            // A shortened air space: break lines across it.
            if (shown[i] < l.thickness) {
                const m = p0 + len / 2;
                inner.append(breakLine(m - 3, q0 - 2, q1 + 2, vertical), breakLine(m + 3, q0 - 2, q1 + 2, vertical));
            }
        }
        band.append(s("title", {}, `${i + 1}. ${l.name} · ${fmt(l.thickness)} mm`));
        g.append(band);
    });

    // Window: the glazing unit's spacers and low-E coatings, then the head and sill of the frame.
    if (isWindow) {
        layers.forEach((l, i) => {
            if (l.kind === "gas") {
                const [p0, len] = pos.get(i);
                const sp = Math.min(8 * scale, (glass1 - glass0) / 4); // an 8 mm spacer bar at each edge
                for (const y of [glass0, glass1 - sp]) g.append(s("rect", { x: p0, y, width: len, height: sp, fill: FAMILY_FILL.metal, stroke: "#3b434c", "stroke-width": 0.6, class: "sec-spacer" }));
            }
        });
        for (const [i, faces] of lowE) {
            const [p0, len] = pos.get(i);
            for (const f of faces) {
                const x = f % 2 ? p0 + 0.8 : p0 + len - 0.8; // odd faces outer, even faces inner
                g.append(s("path", { d: `M${x} ${glass0} L${x} ${glass1}`, stroke: "#1f6f99", "stroke-width": 1.4, "stroke-dasharray": "4 2", class: "sec-lowe" }));
            }
        }
        // Glass height is not to scale: break it across the middle.
        const m = (glass0 + glass1) / 2;
        g.append(breakLine(m - 3, start - 10, end + 10, true), breakLine(m + 3, start - 10, end + 10, true));
        if (frame) {
            const cx = (start + end) / 2;
            const x = cx - (frame.depth * scale) / 2;
            const w = frame.depth * scale;
            for (const [y, h] of [[a0, frameH], [glass1, frameH]]) {
                const fg = s("g", { class: "sec-frame", "data-layer": "frame", "data-depth-px": w, "data-sightline-px": h });
                fg.append(hatchRect(prefix, frame.fam === "timber" ? "timber" : frame.fam, x, y, w, h));
                if (frame.fam === "metal") {
                    // Hollow extrusion with ~2 mm walls; a thermal break drawn as a hatched strip if the name says so.
                    const t = Math.max(1, 2 * scale);
                    fg.append(s("rect", { x: x + t, y: y + t, width: w - 2 * t, height: h - 2 * t, fill: "#f4f6f8", stroke: "#3b434c", "stroke-width": 0.5 }));
                    if (/thermal|broken/i.test(a.frame.name ?? "")) fg.append(hatchRect(prefix, "other", cx - 10 * scale, y, 20 * scale, h));
                } else fg.append(s("path", { d: `M${x} ${y} l${w} ${h} M${x + w} ${y} l${-w} ${h}`, stroke: "#3b434c", "stroke-width": 0.6 }));
                g.append(fg);
            }
        }
    }

    // Strip ends: break lines where the section is cut from the rest of the element.
    const e0 = Math.min(start, frame ? (start + end) / 2 - (frame.depth * scale) / 2 : start) - 6;
    const e1 = Math.max(end, frame ? (start + end) / 2 + (frame.depth * scale) / 2 : end) + 6;
    if (!isWindow) for (const at of [a0, a1]) g.append(breakLine(at, e0, e1, !vertical));

    // --- temperature profile ---
    const profile = temps && a.type !== "partition" && !(a.type === "floor" && a.on_ground) ? temperatureProfile(r, temps.inside, temps.outside) : null;
    if (temps && !profile && a.type !== "partition" && !(a.type === "floor" && a.on_ground) && temps.inside !== temps.outside) notes.push("No temperature profile: a layer has no R-value.");
    if (profile) {
        const lo = Math.min(temps.inside, temps.outside);
        const hi = Math.max(temps.inside, temps.outside);
        const q0 = isWindow ? glass0 + 12 : a0 + 12;
        const q1 = isWindow ? glass1 - 12 : a1 - 12;
        // Across: warmer up (walls) or to the right (roofs, floors).
        const across = (t) => (vertical ? q0 + ((t - lo) / (hi - lo)) * (q1 - q0) : q1 - ((t - lo) / (hi - lo)) * (q1 - q0));
        const sign = a.type === "floor" ? -1 : 1; // direction from outside to inside on screen
        const outerFace = (i) => (sign > 0 ? pos.get(i)[0] : pos.get(i)[0] + pos.get(i)[1]);
        const innerFace = (i) => (sign > 0 ? pos.get(i)[0] + pos.get(i)[1] : pos.get(i)[0]);
        const pts = [[outerFace(0) - sign * AIR_GAP, temps.outside]];
        for (const [i, t0, t1] of profile.faces) pts.push([outerFace(i), t0], [innerFace(i), t1]);
        pts.push([innerFace(layers.length - 1) + sign * AIR_GAP, temps.inside]);
        const d = pts.map(([p, t], k) => `${k ? "L" : "M"}${vertical ? `${across(t)} ${p}` : `${p} ${across(t)}`}`).join(" ");
        const tg = s("g", { class: "sec-temps" });
        tg.append(s("path", { d, class: "sec-temp-halo" }), s("path", { d, class: "sec-temp", "data-temps": JSON.stringify(pts.map(([, t]) => +t.toFixed(3))), "data-along": JSON.stringify(pts.map(([p]) => +p.toFixed(3))) }));
        const end0 = pts[0];
        const end1 = pts.at(-1);
        const deg = (t) => `${fmt(Math.round(t * 10) / 10)} °C`;
        if (vertical) {
            // Beside the air points, away from the line: the colder one to its left, the warmer to its right.
            for (const [p, t] of [end0, end1]) tg.append(s("text", { x: across(t) + (t === lo ? -4 : 4), y: p + 3.5, "text-anchor": t === lo ? "end" : "start", class: "sec-temp-text" }, deg(t)));
        } else {
            tg.append(s("text", { x: end0[0] - 2, y: across(end0[1]) + (temps.outside < temps.inside ? 12 : -5), "text-anchor": "end", class: "sec-temp-text" }, deg(end0[1])));
            tg.append(s("text", { x: end1[0] + 2, y: across(end1[1]) + (temps.inside > temps.outside ? -5 : 12), class: "sec-temp-text" }, deg(end1[1])));
        }
        svg.append(tg);
        notes.push(temps.note ?? `Temperature: steady state at ${deg(temps.inside)} inside and ${deg(temps.outside)} outside${layers.some((l) => l.bridge) ? ", through the insulation between the framing" : ""}.`);
    }

    // --- labels with leaders ---
    const marks = s("g", { class: "sec-labels" });
    const centre = (i) => pos.get(i)[0] + pos.get(i)[1] / 2;
    let labelsBottom = 0;
    const placeLabel = (it, yTop, leader) => {
        const gl = s("g", { class: `sec-label${labels === "numbers" ? " sec-num" : ""}`, "data-layer": it.i });
        gl.append(s("path", { d: leader, class: "sec-leader" }));
        const [ax, ay] = leader.match(/^M([\d.-]+) ([\d.-]+)/).slice(1).map(Number);
        gl.append(s("circle", { cx: ax, cy: ay, r: 1.8, class: "sec-dot" }));
        if (labels === "numbers") {
            gl.append(s("circle", { cx: LX + 9, cy: yTop + 9, r: 8.5, class: "sec-badge" }), s("text", { x: LX + 9, y: yTop + 12.6, "text-anchor": "middle" }, it.i === "frame" ? "F" : String(it.i + 1)));
        } else {
            const t = s("text", { x: LX, y: yTop + FONT - 1, class: "sec-lbl" });
            it.lines.forEach((ln, k) => t.append(s("tspan", { x: LX, dy: k ? LINE : 0 }, ln)));
            it.sub.forEach((ln, k) => t.append(s("tspan", { x: LX, dy: LINE, class: "sub" }, ln)));
            gl.append(t);
        }
        labelsBottom = Math.max(labelsBottom, yTop + it.h);
        marks.append(gl);
    };
    const firstLineMid = (it, yTop) => yTop + (labels === "numbers" ? 9 : LINE / 2 - 0.5);
    if (vertical) {
        // Labels beside their layer; the leader runs along the layer to the strip's edge, then to the label.
        const tops = spread(items.map((it) => centre(it.i)), items.map((it) => it.h), 5, 18, Infinity);
        items.forEach((it, k) => {
            const y = centre(it.i);
            const ly = firstLineMid(it, tops[k]);
            placeLabel(it, tops[k], `M${a1 - 18} ${y} L${a1 + 6} ${y} L${LX - 18} ${ly} L${LX - 4} ${ly}`);
        });
    } else {
        // Labels stacked top to bottom in layer order; each leader runs level from a dot in its layer.
        let lo = a0 + 4;
        if (frame) {
            const fi = items[0];
            const fy = a0 + frameH / 2;
            const ft = Math.max(4, fy - fi.h / 2);
            placeLabel(fi, ft, `M${(start + end) / 2} ${fy} L${LX - 4} ${firstLineMid(fi, ft)}`);
            lo = Math.max(glass0 + 6, ft + fi.h + 6);
        }
        const hi = (frame ? glass1 - 6 : a1 - 4);
        const free = hi - lo - glassLabels.reduce((t, it) => t + it.h, 0);
        const gap = glassLabels.length > 1 ? Math.min(28, free / (glassLabels.length - 1)) : 0;
        const block = glassLabels.reduce((t, it) => t + it.h, 0) + gap * (glassLabels.length - 1);
        let y = lo + (hi - lo - block) / 2;
        for (const it of glassLabels) {
            const ly = firstLineMid(it, y);
            placeLabel(it, y, `M${centre(it.i)} ${ly} L${LX - 4} ${ly}`);
            y += it.h + gap;
        }
    }
    svg.append(marks);

    // --- sides ---
    const sides = { floor: ["BELOW", "FLOOR SURFACE"], partition: ["ROOM", "ROOM"] }[a.type] ?? ["OUTSIDE", "INSIDE"];
    const sideText = (x, y, anchor, text) => s("text", { x, y, "text-anchor": anchor, class: "sec-side" }, text);
    if (vertical) {
        svg.append(sideText(a0, top - 24, "start", a.type === "floor" ? sides[1] : sides[0]));
        svg.append(sideText(a0, end + 33, "start", a.type === "floor" ? sides[0] : sides[1]));
    } else if (e1 - e0 > 150) {
        svg.append(sideText(e0 + 6, a0 - 10, "start", sides[0]), sideText(e1 - 6, a0 - 10, "end", sides[1]));
    } else {
        svg.append(sideText(e0 - 4, a0 - 10, "end", sides[0]), sideText(e1 + 4, a0 - 10, "start", sides[1]));
    }

    // --- dimensions: a tick at every face, the overall thickness ---
    const dim = s("g", { class: "sec-total" });
    const ticks = [start, ...order.map((i) => pos.get(i)[0] + pos.get(i)[1])];
    const tick = (p, at) => (vertical ? `M${at - 4} ${p + 4} l8 -8` : `M${p - 4} ${at + 4} l8 -8`);
    const brokenAt = order.filter((i) => shown[i] < layers[i].thickness).map((i) => pos.get(i)[0] + pos.get(i)[1] / 2);
    let bottom;
    if (vertical) {
        const x = a0 - 22;
        let d = `M${x} ${start - 6} L${x} ${end + 6}`;
        for (const p of ticks) d += " " + tick(p, x);
        dim.append(s("path", { d, class: "sec-dimline" }));
        for (const m of brokenAt) dim.append(breakLine(m, x - 6, x + 6, true));
        dim.append(s("text", { x: x - 6, y: (start + end) / 2, "text-anchor": "middle", transform: `rotate(-90 ${x - 6} ${(start + end) / 2})`, class: "sec-dim sec-total-text", "data-mm": r.thickness }, `${fmt(r.thickness)} mm`));
        bottom = end + 40;
    } else {
        const y = (isWindow ? a1 : a1) + 20;
        let d = `M${start - 6} ${y} L${end + 6} ${y}`;
        for (const p of ticks) d += " " + tick(p, y);
        dim.append(s("path", { d, class: "sec-dimline" }));
        for (const m of brokenAt) dim.append(breakLine(m, y - 6, y + 6, false));
        // Each layer's thickness between its ticks, where it fits.
        order.forEach((i) => {
            const [p0, len] = pos.get(i);
            const text = fmt(layers[i].thickness);
            if (len >= text.length * 6 + 6) dim.append(s("text", { x: p0 + len / 2, y: y - 5, "text-anchor": "middle", class: "sec-dim" }, text));
        });
        dim.append(s("text", { x: (start + end) / 2, y: y + 15, "text-anchor": "middle", class: "sec-dim sec-total-text", "data-mm": r.thickness }, `${fmt(r.thickness)} mm`));
        bottom = y + 26;
    }
    svg.append(dim);

    // --- scale bar and notes ---
    bottom = Math.max(bottom, labelsBottom + 8);
    const L = niceLength(1 / scale);
    const sb = s("g", { class: "sec-scale", "data-mm": L, "data-px": L * scale });
    const x0 = 12;
    const y0 = bottom + 8;
    const segs = 2;
    for (let k = 0; k < segs; k++) sb.append(s("rect", { x: x0 + (k * L * scale) / segs, y: y0, width: (L * scale) / segs, height: 4, fill: k % 2 ? "#fff" : "#3b434c", stroke: "#3b434c", "stroke-width": 0.6 }));
    sb.append(s("text", { x: x0, y: y0 + 15, class: "sec-dim" }, "0"), s("text", { x: x0 + L * scale, y: y0 + 15, "text-anchor": "middle", class: "sec-dim" }, `${fmt(L)} mm`));
    sb.append(s("text", { x: x0 + L * scale + 26, y: y0 + 6, class: "sec-note" }, `Drawn to scale${shown.some((t, i) => t < layers[i].thickness) ? ", except where broken" : ""}${isWindow ? " (glass height broken)" : ""}`));
    svg.append(sb);
    let ny = y0 + 30;
    for (const n of notes) {
        for (const ln of wrap(n, Math.floor((W - 24) / (10 * CHAR)))) {
            svg.append(s("text", { x: 12, y: ny, class: "sec-note" }, ln));
            ny += 13;
        }
    }
    const height = Math.ceil(ny + 2);
    svg.setAttribute("viewBox", `0 0 ${W} ${height}`);
    svg.dataset.height = height;
    return svg;
}

/** A standalone SVG file of a diagram (styles inside), as text. */
export function svgFile(svg) {
    const copy = svg.cloneNode(true);
    const [, , w, h] = copy.getAttribute("viewBox").split(" ").map(Number);
    copy.setAttribute("width", w);
    copy.setAttribute("height", h);
    copy.insertBefore(s("rect", { width: w, height: h, fill: "#ffffff" }), copy.querySelector("defs").nextSibling);
    for (const el of copy.querySelectorAll(".hl")) el.classList.remove("hl");
    return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(copy)}`;
}

/** A PNG of a diagram at `ratio` × its viewBox size. */
export async function pngBlob(svg, ratio = 2) {
    const text = svgFile(svg);
    const [, , w, h] = svg.getAttribute("viewBox").split(" ").map(Number);
    const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
    try {
        const img = new Image();
        await new Promise((ok, fail) => ((img.onload = ok), (img.onerror = fail), (img.src = url)));
        const canvas = Object.assign(document.createElement("canvas"), { width: Math.round(w * ratio), height: Math.round(h * ratio) });
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        return await new Promise((ok) => canvas.toBlob(ok, "image/png"));
    } finally {
        URL.revokeObjectURL(url);
    }
}
