// Parametric definition of a building massing: a footprint (one of several
// typologies) extruded as a podium and an optional setback tower, floor by floor.
// All solids, areas and volumes come from the Chili3D/OCCT kernel.

import * as K from "./kernel.js";

export const USES = {
    residential: { label: "Residential", color: "#e9c46a" },
    office: { label: "Office", color: "#8ab6d6" },
    retail: { label: "Retail", color: "#e76f51" },
    hotel: { label: "Hotel", color: "#b392ac" },
    education: { label: "Education", color: "#90be6d" },
    parking: { label: "Car park", color: "#adb5bd" },
};

export const FOOTPRINTS = {
    rect: "Rectangle",
    L: "L-shape",
    U: "U-shape",
    T: "T-shape",
    courtyard: "Courtyard",
    round: "Round",
};

const hasWing = (b) => ["L", "U", "T", "courtyard"].includes(b.footprint);
const notRound = (b) => b.footprint !== "round";
const hasPodium = (b) => b.podiumFloors > 0;
const hasTower = (b) => b.towerFloors > 0;

/** UI schema: drives the parameter panel. */
export const BUILDING_PARAMS = [
    { group: "Placement", key: "x", label: "X", unit: "m", min: -150, max: 150, step: 0.5 },
    { group: "Placement", key: "y", label: "Y", unit: "m", min: -150, max: 150, step: 0.5 },
    { group: "Placement", key: "rotation", label: "Rotation", unit: "°", min: -180, max: 180, step: 1 },
    { group: "Footprint", key: "footprint", label: "Type", options: FOOTPRINTS },
    { group: "Footprint", key: "width", label: "Width", unit: "m", min: 5, max: 150, step: 0.5 },
    { group: "Footprint", key: "depth", label: "Depth", unit: "m", min: 5, max: 150, step: 0.5, visible: notRound },
    { group: "Footprint", key: "wing", label: "Wing depth", unit: "m", min: 3, max: 40, step: 0.5, visible: hasWing },
    { group: "Podium", key: "podiumFloors", label: "Floors", min: 0, max: 15, step: 1 },
    { group: "Podium", key: "podiumF2F", label: "Floor to floor", unit: "m", min: 2.7, max: 8, step: 0.1, visible: hasPodium },
    { group: "Podium", key: "podiumUse", label: "Use", options: mapLabels(USES), visible: hasPodium },
    { group: "Tower", key: "towerFloors", label: "Floors", min: 0, max: 80, step: 1 },
    { group: "Tower", key: "towerF2F", label: "Floor to floor", unit: "m", min: 2.7, max: 6, step: 0.1, visible: hasTower },
    { group: "Tower", key: "towerSetback", label: "Setback", unit: "m", min: 0, max: 20, step: 0.5, visible: (b) => hasTower(b) && hasPodium(b) },
    { group: "Tower", key: "towerUse", label: "Use", options: mapLabels(USES), visible: hasTower },
];

export const SITE_PARAMS = [
    { key: "width", label: "Site width", unit: "m", min: 10, max: 400, step: 1 },
    { key: "depth", label: "Site depth", unit: "m", min: 10, max: 400, step: 1 },
];

function mapLabels(obj) {
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v.label]));
}

let nextId = 1;
export function newBuilding(overrides = {}) {
    const id = overrides.id ?? `b${Date.now().toString(36)}${nextId++}`;
    return {
        name: "Building",
        x: 0,
        y: 0,
        rotation: 0,
        footprint: "rect",
        width: 40,
        depth: 25,
        wing: 12,
        podiumFloors: 3,
        podiumF2F: 4.5,
        podiumUse: "retail",
        towerFloors: 12,
        towerF2F: 3.2,
        towerSetback: 4,
        towerUse: "residential",
        ...overrides,
        id,
    };
}

export function defaultProject() {
    return {
        version: 1,
        site: { width: 140, depth: 90 },
        buildings: [
            newBuilding({ name: "Tower A", x: -30, y: 0, footprint: "rect", width: 40, depth: 28, towerFloors: 18 }),
            newBuilding({
                name: "Block B",
                x: 35,
                y: 5,
                footprint: "courtyard",
                width: 50,
                depth: 45,
                wing: 13,
                podiumFloors: 2,
                podiumUse: "office",
                towerFloors: 5,
                towerSetback: 2,
                towerUse: "office",
            }),
        ],
    };
}

// ---- footprint typologies (local coordinates, centred on the origin) ----

function outline(b) {
    const W = b.width;
    const D = b.depth;
    const x0 = -W / 2;
    const x1 = W / 2;
    const y0 = -D / 2;
    const y1 = D / 2;
    // Wing depth limited per typology so the outline never self-intersects.
    const m = Math.min(W, D);
    const tMax = { L: m - 1, U: Math.min(W / 2 - 1, D - 1), T: D - 1, courtyard: m / 2 - 1 }[b.footprint] ?? m;
    const t = Math.max(1, Math.min(b.wing, tMax));
    switch (b.footprint) {
        case "L":
            return [[[x0, y0], [x1, y0], [x1, y0 + t], [x0 + t, y0 + t], [x0 + t, y1], [x0, y1]]];
        case "U":
            return [[[x0, y0], [x1, y0], [x1, y1], [x1 - t, y1], [x1 - t, y0 + t], [x0 + t, y0 + t], [x0 + t, y1], [x0, y1]]];
        case "T": {
            const h = Math.min(b.wing, W * 0.9) / 2;
            return [[[x0, y1], [x0, y1 - t], [-h, y1 - t], [-h, y0], [h, y0], [h, y1 - t], [x1, y1 - t], [x1, y1]]];
        }
        case "courtyard":
            return [
                [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
                [[x0 + t, y0 + t], [x0 + t, y1 - t], [x1 - t, y1 - t], [x1 - t, y0 + t]],
            ];
        default:
            return [[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]];
    }
}

function place(b, [x, y]) {
    const a = (b.rotation * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return [b.x + x * c - y * s, b.y + x * s + y * c];
}

/** Footprint as world-space 2D geometry: polygon loops (outer first, then holes) or a circle. */
function footprintGeometry(b) {
    if (b.footprint === "round") return { circle: { cx: b.x, cy: b.y, r: b.width / 2 } };
    return { loops: outline(b).map((loop) => loop.map((p) => place(b, p))) };
}

function toFace(geom, arena) {
    if (geom.circle) {
        const { cx, cy, r } = geom.circle;
        return K.face([K.circleWire(cx, cy, r, arena)], arena);
    }
    return K.face(geom.loops.map((l) => K.polygonWire(l, arena)), arena);
}

// ---- setbacks (plain 2D geometry; see the caveat in kernel.js) ----

function signedArea(loop) {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
        const [x1, y1] = loop[i];
        const [x2, y2] = loop[(i + 1) % loop.length];
        a += x1 * y2 - x2 * y1;
    }
    return a / 2;
}

/**
 * Mitred offset of a simple polygon towards its own interior by `d`
 * (negative grows it). Returns null if any edge collapses or flips.
 */
function offsetLoop(loop, d) {
    const n = loop.length;
    const side = signedArea(loop) > 0 ? 1 : -1;
    const lines = loop.map((p, i) => {
        const q = loop[(i + 1) % n];
        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
        const u = [(q[0] - p[0]) / len, (q[1] - p[1]) / len];
        const nrm = [-u[1] * side, u[0] * side];
        return { p: [p[0] + nrm[0] * d, p[1] + nrm[1] * d], u };
    });
    const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
    const out = lines.map((cur, i) => {
        const prev = lines[(i - 1 + n) % n];
        const den = cross(prev.u, cur.u);
        if (Math.abs(den) < 1e-9) return cur.p;
        const t = cross([cur.p[0] - prev.p[0], cur.p[1] - prev.p[1]], cur.u) / den;
        return [prev.p[0] + prev.u[0] * t, prev.p[1] + prev.u[1] * t];
    });
    for (let i = 0; i < n; i++) {
        const a = out[i];
        const b = out[(i + 1) % n];
        const { u } = lines[i];
        if ((b[0] - a[0]) * u[0] + (b[1] - a[1]) * u[1] < 1e-3) return null;
    }
    return out;
}

function insideLoop([x, y], loop) {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const [xi, yi] = loop[i];
        const [xj, yj] = loop[j];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}

/** Footprint shrunk by a uniform setback, or null if it no longer exists. */
function insetGeometry(geom, d) {
    if (d <= 0) return geom;
    if (geom.circle) {
        const r = geom.circle.r - d;
        return r > 0.5 ? { circle: { ...geom.circle, r } } : null;
    }
    const [outer, ...holes] = geom.loops;
    const o = offsetLoop(outer, d);
    if (!o) return null;
    const hs = holes.map((h) => offsetLoop(h, -d));
    if (hs.some((h) => !h || !h.every((p) => insideLoop(p, o)))) return null;
    return { loops: [o, ...hs] };
}

// ---- generation ----

/**
 * Builds the BRep massing for one building.
 * Returns segments (podium / tower), each holding a single-floor solid that is
 * stacked `floors` times, plus quantities for downstream (e.g. carbon) calculations.
 */
export function generateBuilding(b, arena) {
    const warnings = [];
    const baseGeom = footprintGeometry(b);
    const base = toFace(baseGeom, arena);
    const segments = [];
    let z = 0;

    if (b.podiumFloors > 0) {
        segments.push({ role: "podium", face: base, floors: b.podiumFloors, f2f: b.podiumF2F, use: b.podiumUse, z0: z });
        z += b.podiumFloors * b.podiumF2F;
    }
    if (b.towerFloors > 0) {
        const towerGeom = b.podiumFloors > 0 ? insetGeometry(baseGeom, b.towerSetback) : baseGeom;
        if (towerGeom) {
            const towerFace = towerGeom === baseGeom ? base : toFace(towerGeom, arena);
            segments.push({ role: "tower", face: towerFace, floors: b.towerFloors, f2f: b.towerF2F, use: b.towerUse, z0: z });
            z += b.towerFloors * b.towerF2F;
        } else {
            warnings.push("Tower setback is larger than the footprint allows; tower omitted.");
        }
    }

    for (const s of segments) {
        s.floorSolid = K.extrude(s.face, s.f2f, arena);
        s.floorArea = K.area(s.face);
        s.perimeter = K.perimeter(s.face);
        s.floorVolume = K.volume(s.floorSolid);
        s.mesh = K.mesh(s.floorSolid);
    }

    const footprintArea = K.area(base);
    const gfaByUse = {};
    let gfa = 0;
    let vol = 0;
    let facade = 0;
    for (const s of segments) {
        const segGfa = s.floorArea * s.floors;
        gfa += segGfa;
        gfaByUse[s.use] = (gfaByUse[s.use] ?? 0) + segGfa;
        vol += s.floorVolume * s.floors;
        facade += s.perimeter * s.f2f * s.floors;
    }

    return {
        id: b.id,
        segments,
        warnings,
        metrics: {
            footprintArea,
            gfa,
            gfaByUse,
            volume: vol,
            height: z,
            floors: segments.reduce((n, s) => n + s.floors, 0),
            facadeArea: facade,
            // Exposed horizontal area: tower roof + podium terrace = lowest footprint.
            roofArea: segments.length ? segments[0].floorArea : 0,
        },
    };
}

/** Totals across buildings and site-level planning ratios. */
export function siteMetrics(project, results) {
    const siteArea = project.site.width * project.site.depth;
    const t = { gfa: 0, footprintArea: 0, volume: 0, facadeArea: 0, roofArea: 0, height: 0, gfaByUse: {} };
    for (const r of results) {
        const m = r.metrics;
        t.gfa += m.gfa;
        t.footprintArea += m.footprintArea;
        t.volume += m.volume;
        t.facadeArea += m.facadeArea;
        t.roofArea += m.roofArea;
        t.height = Math.max(t.height, m.height);
        for (const [u, a] of Object.entries(m.gfaByUse)) t.gfaByUse[u] = (t.gfaByUse[u] ?? 0) + a;
    }
    return { ...t, siteArea, far: t.gfa / siteArea, coverage: t.footprintArea / siteArea };
}

/** All floor solids of all buildings, positioned, for STEP export. */
export function floorSolids(results, arena) {
    const out = [];
    for (const r of results) {
        for (const s of r.segments) {
            for (let i = 0; i < s.floors; i++) {
                out.push(K.translated(s.floorSolid, 0, 0, s.z0 + i * s.f2f, arena));
            }
        }
    }
    return out;
}
