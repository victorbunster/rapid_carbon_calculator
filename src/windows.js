// Windows of a building at three levels of detail, each overriding the one before:
//   1. "ratio": one window-to-wall ratio (`wwr`, %) for the whole façade, gable walls included;
//   2. "orientation": a ratio per orientation band, N / E / S / W (`wwrByOrientation`);
//   3. "facade": explicit windows on named footprint edges (`windows`: width × height × count,
//      sill height, storeys from–to), clamped to fit.
// A podium can have its own ratio (level 1) or ratios (level 2); left empty it uses the storeys'.
// At levels 2 and 3 gable walls have no windows.
//
// windowLayout() turns a building's settings and its façade pieces (generateBuilding's
// `facadePieces`) into window areas by piece, part and orientation, the rectangles the viewer
// draws, and warnings. Pure: no kernel, so it reruns when the site's north turns.

export const WINDOW_MODES = { ratio: "One ratio", orientation: "By orientation", facade: "By façade" };
export const ORIENTATION_KEYS = ["N", "E", "S", "W"];
const COMPASS8 = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/** Clear wall kept at each end of an edge with explicit windows, m (an assumption: room for the wall's return). */
export const EDGE_MARGIN = 0.2;

const clampPct = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.min(95, Math.max(0, Number(v))));
const num = (v, d, min = 0) => (Number.isFinite(Number(v)) && Number(v) >= min ? Number(v) : d);

/** One explicit window row with defaults filled in. */
export function normaliseWindowRow(r = {}) {
    const from = Math.max(1, Math.round(num(r.from, 1, 1)));
    const to = Math.max(1, Math.round(num(r.to, 999, 1)));
    return {
        edge: Math.max(1, Math.round(num(r.edge, 1, 1))),
        width: num(r.width, 1.2),
        height: num(r.height, 1.5),
        count: Math.round(num(r.count, 1)),
        sill: num(r.sill, 0.9),
        from: Math.min(from, to),
        to: Math.max(from, to),
    };
}

/** Window settings of a building with defaults: projects saved before this step use one ratio. */
export function normaliseWindows(b) {
    const byO = (o, allowNull) => (o && typeof o === "object" ? Object.fromEntries(ORIENTATION_KEYS.map((k) => [k, clampPct(o[k]) ?? (allowNull ? null : (clampPct(b.wwr) ?? 0))])) : null);
    return {
        windowMode: b.windowMode in WINDOW_MODES ? b.windowMode : "ratio",
        wwrByOrientation: byO(b.wwrByOrientation, false),
        podiumWwr: clampPct(b.podiumWwr),
        podiumWwrByOrientation: byO(b.podiumWwrByOrientation, true),
        windows: Array.isArray(b.windows) ? b.windows.map(normaliseWindowRow) : [],
    };
}

/** N / E / S / W band of a model bearing, given true north's bearing in the model (as byOrientation). */
export function orientationOf(bearing, north = 0) {
    const t = (((bearing - north) % 360) + 360) % 360;
    return ORIENTATION_KEYS[Math.floor(((t + 45) % 360) / 90)];
}

const compass8 = (bearing, north) => COMPASS8[Math.floor((((((bearing - north) % 360) + 360) % 360) + 22.5) / 45) % 8];

/**
 * The footprint's straight edges for the "by façade" choice: id (outline order, holes after the
 * outer loop), length and facing, from the lowest storeys. Empty for a round footprint.
 */
export function facadeEdges(m, north = 0) {
    const pieces = (m.facadePieces ?? []).filter((p) => p.edge != null);
    const role = pieces[0]?.role;
    return pieces.filter((p) => p.role === role).map((p) => ({ edge: p.edge, length: p.length, facing: compass8(p.bearing, north), label: `Edge ${p.edge} · faces ${compass8(p.bearing, north)} · ${p.length.toFixed(1)} m` }));
}

/** A window band on one storey of a wall piece, with the given ratio: [u0, u1] along the piece, [z0, z1] up the storey. */
function band(ratio, f2f) {
    let w = 0.9;
    let h = (ratio * f2f) / w;
    if (h > 0.9 * f2f) {
        w = 1;
        h = ratio * f2f;
    }
    const sill = Math.max(0, (f2f - h) * 0.45);
    return { u0: (1 - w) / 2, u1: (1 + w) / 2, z0: sill, z1: sill + h };
}

/**
 * Window areas of a building.
 * `m` is generateBuilding's metrics (facadePieces, gableElements, facadeArea, podium).
 * Returns { mode, windowArea, podiumWindow, byOrientation: { N: { facade, window }, … },
 * pieces: window area per façade piece, rects: [{ a, b, bearing, u0, u1, z0, z1 }], warnings }.
 */
export function windowLayout(b, m, north = 0) {
    const s = normaliseWindows(b);
    const warnings = [];
    const pieces = m.facadePieces ?? [];
    const round = pieces.length > 0 && pieces.every((p) => p.edge == null);
    let mode = s.windowMode;
    if (mode === "facade" && round) {
        warnings.push("Windows by façade need straight edges: the round footprint uses the ratio by orientation instead.");
        mode = "orientation";
    }
    const wwr = (clampPct(b.wwr) ?? 0) / 100;
    const byO = s.wwrByOrientation ?? Object.fromEntries(ORIENTATION_KEYS.map((k) => [k, wwr * 100]));
    const ratioOf = (p) => {
        if (mode === "ratio") return p.role === "podium" && s.podiumWwr != null ? s.podiumWwr / 100 : wwr;
        const o = orientationOf(p.bearing, north);
        if (p.role === "podium" && s.podiumWwrByOrientation?.[o] != null) return s.podiumWwrByOrientation[o] / 100;
        return byO[o] / 100;
    };

    const byOrientation = Object.fromEntries(ORIENTATION_KEYS.map((k) => [k, { facade: 0, window: 0 }]));
    const windowOf = new Array(pieces.length).fill(0);
    const rects = [];

    if (mode === "facade") {
        // Storeys numbered from 1 at the bottom, podium first; each maps to a segment's pieces.
        const storeys = [];
        for (const role of ["podium", "tower"]) {
            const ps = pieces.filter((p) => p.role === role);
            if (!ps.length) continue;
            for (let i = 0; i < ps[0].floors; i++) storeys.push({ role, z: ps[0].z0 + i * ps[0].f2f, f2f: ps[0].f2f, byEdge: new Map(ps.map((p) => [p.edge, p])) });
        }
        const n = storeys.length;
        // Group the rows by edge and storey: they share the edge's length.
        const groups = new Map();
        s.windows.forEach((r, ri) => {
            if (r.count < 1 || r.width <= 0 || r.height <= 0) return;
            if (r.from > n) {
                warnings.push(`Window row ${ri + 1}: storey ${r.from} doesn't exist (the building has ${n}).`);
                return;
            }
            for (let k = r.from; k <= Math.min(r.to, n); k++) {
                const st = storeys[k - 1];
                const piece = st.byEdge.get(r.edge);
                if (!piece) {
                    warnings.push(`Window row ${ri + 1}: edge ${r.edge} doesn't exist on this footprint.`);
                    return;
                }
                const key = `${k}:${r.edge}`;
                if (!groups.has(key)) groups.set(key, { st, piece, rows: [] });
                groups.get(key).rows.push({ r, ri });
            }
        });
        const narrowed = new Set();
        const lowered = new Set();
        for (const { st, piece, rows } of groups.values()) {
            const avail = Math.max(0, piece.length - 2 * EDGE_MARGIN);
            const total = rows.reduce((t, { r }) => t + r.count * r.width, 0);
            const scale = total > avail ? avail / total : 1;
            if (scale < 1) for (const { ri } of rows) narrowed.add(ri + 1);
            const nWin = rows.reduce((t, { r }) => t + r.count, 0);
            const gap = (piece.length - total * scale) / (nWin + 1);
            let x = gap;
            for (const { r, ri } of rows) {
                const sill = Math.min(r.sill, st.f2f);
                const h = Math.min(r.height, st.f2f - sill);
                if (h < r.height - 1e-9) lowered.add(ri + 1);
                const w = r.width * scale;
                for (let c = 0; c < r.count; c++) {
                    if (h > 0 && w > 0) {
                        windowOf[pieces.indexOf(piece)] += w * h;
                        rects.push({ a: piece.a, b: piece.b, bearing: piece.bearing, u0: x / piece.length, u1: (x + w) / piece.length, z0: st.z + sill, z1: st.z + sill + h });
                    }
                    x += w + gap;
                }
            }
        }
        if (narrowed.size) warnings.push(`Window row${narrowed.size > 1 ? "s" : ""} ${[...narrowed].join(", ")}: wider than the edge allows (less ${EDGE_MARGIN} m at each end); narrowed to fit.`);
        if (lowered.size) warnings.push(`Window row${lowered.size > 1 ? "s" : ""} ${[...lowered].join(", ")}: taller than the storey allows above the sill; lowered to fit.`);
        if (!s.windows.length) warnings.push("Windows by façade: no windows yet. Add a row on the Constructions tab.");
    } else {
        pieces.forEach((p, i) => {
            const r = ratioOf(p);
            windowOf[i] = p.area * r;
            if (r <= 0) return;
            const { u0, u1, z0, z1 } = band(r, p.f2f);
            for (let k = 0; k < p.floors; k++) rects.push({ a: p.a, b: p.b, bearing: p.bearing, u0, u1, z0: p.z0 + k * p.f2f + z0, z1: p.z0 + k * p.f2f + z1 });
        });
    }

    let windowArea = 0;
    let podiumWindow = 0;
    // Each façade's windows with their outward bearing (model degrees) and slot, for solar gains (gains.js).
    const elements = [];
    pieces.forEach((p, i) => {
        const o = orientationOf(p.bearing, north);
        byOrientation[o].facade += p.area;
        byOrientation[o].window += windowOf[i];
        windowArea += windowOf[i];
        if (p.role === "podium") podiumWindow += windowOf[i];
        if (windowOf[i] > 0) elements.push({ area: windowOf[i], bearing: p.bearing, slot: p.role === "podium" ? "podiumWindow" : "window" });
    });
    // Gable walls (pitched roofs): the single ratio only, as before this step; not drawn.
    for (const [area, bearing] of m.gableElements ?? []) {
        const o = orientationOf(bearing, north);
        const w = mode === "ratio" ? area * wwr : 0;
        byOrientation[o].facade += area;
        byOrientation[o].window += w;
        windowArea += w;
        if (w > 0) elements.push({ area: w, bearing, slot: "window" });
    }
    return { mode, windowArea, podiumWindow, byOrientation, elements, pieces: windowOf, rects, warnings };
}

/**
 * Writes a layout's areas onto the metrics the carbon and thermal slots read: windowArea,
 * podium.window, windowByOrientation and the effective ratio `wwr`. Returns the layout.
 */
export function applyWindows(b, m, north = 0) {
    const L = windowLayout(b, m, north);
    m.windowArea = L.windowArea;
    if (m.podium) m.podium.window = L.podiumWindow;
    m.windowByOrientation = Object.fromEntries(ORIENTATION_KEYS.map((k) => [k, L.byOrientation[k].window]));
    m.windowElements = L.elements;
    m.wwr = m.facadeArea > 0 ? L.windowArea / m.facadeArea : 0;
    m.windowLayout = L;
    return L;
}

/** Explicit windows close to a ratio: one row per edge, all storeys, 1.2 × 1.5 m at a 0.9 m sill. */
export function seedWindows(m, wwr) {
    const edges = facadeEdges(m);
    const f2f = (m.facadePieces ?? []).find((p) => p.role === "tower")?.f2f ?? 3;
    const h = Math.max(0.3, Math.min(1.5, f2f - 0.9 - 0.3));
    return edges.map(({ edge, length }) => {
        const fit = Math.floor(Math.max(0, length - 2 * EDGE_MARGIN) / 1.2);
        const count = Math.min(fit, Math.round(((wwr / 100) * length * f2f) / (1.2 * h)));
        return normaliseWindowRow({ edge, width: 1.2, height: h, count, sill: 0.9, from: 1, to: 999 });
    });
}
