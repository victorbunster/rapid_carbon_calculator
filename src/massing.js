// Parametric definition of a building massing: a footprint (one of several
// typologies) extruded as an optional podium and a main body (with setback),
// floor by floor, topped by a flat or pitched roof. Works from single houses to
// towers. All solids, areas and volumes come from the Chili3D/OCCT kernel.

import * as K from "./kernel.js";
import { buildRoof, RIDGE_AXES, ROOFS, roofSurfaces } from "./roofs.js";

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
const pitched = (b) => (b.roofType ?? "flat") !== "flat";
const twoSlope = (b) => b.roofType === "gambrel" || b.roofType === "mansard";
const hasRidgeAxis = (b) => b.footprint === "rect" && ["gable", "gambrel", "shed"].includes(b.roofType);

/** UI schema: drives the parameter panel. */
export const BUILDING_PARAMS = [
    { group: "Placement", key: "x", label: "X", unit: "m", min: -150, max: 150, step: 0.5 },
    { group: "Placement", key: "y", label: "Y", unit: "m", min: -150, max: 150, step: 0.5 },
    { group: "Placement", key: "rotation", label: "Rotation", unit: "°", min: -180, max: 180, step: 1 },
    { group: "Footprint", key: "footprint", label: "Type", options: FOOTPRINTS },
    { group: "Footprint", key: "width", label: "Width", unit: "m", min: 3, max: 150, step: 0.1 },
    { group: "Footprint", key: "depth", label: "Depth", unit: "m", min: 3, max: 150, step: 0.1, visible: notRound },
    { group: "Footprint", key: "wing", label: "Wing depth", unit: "m", min: 2, max: 40, step: 0.1, visible: hasWing },
    { group: "Podium / base", key: "podiumFloors", label: "Floors", min: 0, max: 15, step: 1 },
    { group: "Podium / base", key: "podiumF2F", label: "Floor to floor", unit: "m", min: 2.4, max: 8, step: 0.1, visible: hasPodium },
    { group: "Podium / base", key: "podiumUse", label: "Use", options: mapLabels(USES), visible: hasPodium },
    { group: "Main body", key: "towerFloors", label: "Floors", min: 0, max: 80, step: 1 },
    { group: "Main body", key: "towerF2F", label: "Floor to floor", unit: "m", min: 2.4, max: 6, step: 0.1, visible: hasTower },
    { group: "Main body", key: "towerSetback", label: "Setback", unit: "m", min: 0, max: 20, step: 0.5, visible: (b) => hasTower(b) && hasPodium(b) },
    { group: "Main body", key: "towerUse", label: "Use", options: mapLabels(USES), visible: hasTower },
    { group: "Roof", key: "roofType", label: "Type", options: ROOFS },
    { group: "Roof", key: "roofPitch", label: "Pitch", unit: "°", min: 5, max: 60, step: 1, visible: pitched },
    { group: "Roof", key: "roofBreak", label: "Lower slope height", unit: "m", min: 1, max: 5, step: 0.1, visible: twoSlope },
    { group: "Roof", key: "roofOverhang", label: "Overhang", unit: "m", min: 0, max: 1.5, step: 0.05, visible: pitched },
    { group: "Roof", key: "ridgeAxis", label: "Ridge", options: RIDGE_AXES, visible: hasRidgeAxis },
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
        roofType: "flat",
        roofPitch: 35,
        roofBreak: 2.4,
        roofOverhang: 0.4,
        ridgeAxis: "x",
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

/** Starting points for "Add building": small-scale housing through to large blocks. */
const house = { podiumFloors: 0, towerSetback: 0, towerUse: "residential", podiumUse: "residential" };
export const PRESETS = {
    detached: {
        label: "Detached house",
        group: "Housing",
        make: { ...house, footprint: "rect", width: 10, depth: 8, towerFloors: 2, towerF2F: 2.9, roofType: "gable", roofPitch: 35 },
    },
    bungalow: {
        label: "Bungalow",
        group: "Housing",
        make: { ...house, footprint: "rect", width: 14, depth: 10, towerFloors: 1, towerF2F: 3, roofType: "hip", roofPitch: 25, roofOverhang: 0.6 },
    },
    lhouse: {
        label: "L-shaped house",
        group: "Housing",
        make: { ...house, footprint: "L", width: 14, depth: 12, wing: 7, towerFloors: 2, towerF2F: 2.9, roofType: "hip", roofPitch: 30 },
    },
    townhouse: {
        label: "Townhouse",
        group: "Housing",
        make: { ...house, footprint: "rect", width: 6, depth: 11, towerFloors: 3, towerF2F: 3, roofType: "gable", roofPitch: 40, roofOverhang: 0.2 },
    },
    terrace: {
        label: "Terrace row",
        group: "Housing",
        make: { ...house, footprint: "rect", width: 30, depth: 9, towerFloors: 2, towerF2F: 2.8, roofType: "gable", roofPitch: 35, roofOverhang: 0.3 },
    },
    barn: {
        label: "Barn / gambrel house",
        group: "Housing",
        make: { ...house, footprint: "rect", width: 12, depth: 9, towerFloors: 1, towerF2F: 3, roofType: "gambrel", roofPitch: 25, roofBreak: 2.4 },
    },
    mansardBlock: {
        label: "Mansard apartment block",
        group: "Multi-storey",
        make: { ...house, footprint: "rect", width: 24, depth: 14, towerFloors: 4, towerF2F: 3.1, roofType: "mansard", roofPitch: 20, roofBreak: 2.8, roofOverhang: 0.2 },
    },
    apartment: {
        label: "Apartment block",
        group: "Multi-storey",
        make: { ...house, footprint: "rect", width: 40, depth: 14, towerFloors: 6, towerF2F: 3.1, roofType: "flat" },
    },
    podiumTower: {
        label: "Tower on podium",
        group: "Multi-storey",
        make: { footprint: "rect", width: 40, depth: 25, podiumFloors: 3, towerFloors: 12, towerSetback: 4, roofType: "flat" },
    },
    courtyard: {
        label: "Courtyard block",
        group: "Multi-storey",
        make: { footprint: "courtyard", width: 50, depth: 45, wing: 13, podiumFloors: 1, podiumUse: "retail", towerFloors: 5, towerSetback: 0, towerUse: "residential", roofType: "flat" },
    },
};

// ---- footprint typologies (local coordinates, centred on the origin) ----

/** Effective dimensions (wing depth clamped per typology), optionally inset by a setback `d`. */
function footprintDims(b, d = 0) {
    const W = b.width;
    const D = b.depth;
    const m = Math.min(W, D);
    // Wing depth limited per typology so the outline never self-intersects.
    const tMax = { L: m - 1, U: Math.min(W / 2 - 1, D - 1), T: D - 1, courtyard: m / 2 - 1 }[b.footprint] ?? m;
    const t = Math.max(1, Math.min(b.wing, tMax));
    const stem = Math.min(b.wing, W * 0.9);
    return { W: W - 2 * d, D: D - 2 * d, t: t - 2 * d, stem: stem - 2 * d, r: W / 2 - d };
}

function outline(b) {
    const { W, D, t, stem } = footprintDims(b);
    const x0 = -W / 2;
    const x1 = W / 2;
    const y0 = -D / 2;
    const y1 = D / 2;
    switch (b.footprint) {
        case "L":
            return [[[x0, y0], [x1, y0], [x1, y0 + t], [x0 + t, y0 + t], [x0 + t, y1], [x0, y1]]];
        case "U":
            return [[[x0, y0], [x1, y0], [x1, y1], [x1 - t, y1], [x1 - t, y0 + t], [x0 + t, y0 + t], [x0 + t, y1], [x0, y1]]];
        case "T": {
            const h = stem / 2;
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
        const setback = b.podiumFloors > 0 ? b.towerSetback : 0;
        const towerGeom = insetGeometry(baseGeom, setback);
        if (towerGeom) {
            const towerFace = towerGeom === baseGeom ? base : toFace(towerGeom, arena);
            segments.push({ role: "tower", face: towerFace, floors: b.towerFloors, f2f: b.towerF2F, use: b.towerUse, z0: z, setback });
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

    // Roof on the top segment: a display roof (with overhang) and an exact metrics roof
    // (without overhang, so areas and volumes describe the building envelope itself).
    let roof = null;
    let roofStats = null;
    const top = segments.at(-1);
    if (top && pitched(b)) {
        const dims = footprintDims(b, top.setback ?? 0);
        const toWorld = (p) => place(b, p);
        const shown = buildRoof(b, dims, toWorld, z, b.roofOverhang, arena);
        warnings.push(...(shown?.warnings ?? []));
        if (shown?.solid) {
            roof = { solid: shown.solid, mesh: K.mesh(shown.solid) };
            const exact = b.roofOverhang > 0 ? buildRoof(b, dims, toWorld, z, 0, arena)?.solid : shown.solid;
            const s = roofSurfaces(exact === shown.solid ? roof.mesh : K.mesh(exact));
            roofStats = { ...s, volume: K.volume(exact), rise: s.maxZ - z };
        }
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

    // Exposed horizontal area: top roof + podium terrace = lowest footprint. A pitched
    // roof replaces the top plate's share with its sloped surface; gables count as façade.
    const flatRoofArea = segments.length ? segments[0].floorArea : 0;
    const roofArea = roofStats ? flatRoofArea - top.floorArea + roofStats.sloped : flatRoofArea;

    return {
        id: b.id,
        segments,
        roof,
        warnings,
        metrics: {
            footprintArea,
            gfa,
            gfaByUse,
            volume: vol + (roofStats?.volume ?? 0),
            roofVolume: roofStats?.volume ?? 0,
            height: z,
            ridgeHeight: z + (roofStats?.rise ?? 0),
            floors: segments.reduce((n, s) => n + s.floors, 0),
            facadeArea: facade + (roofStats?.vertical ?? 0),
            roofArea,
            roofType: roofStats ? b.roofType : "flat",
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
        t.height = Math.max(t.height, m.ridgeHeight);
        for (const [u, a] of Object.entries(m.gfaByUse)) t.gfaByUse[u] = (t.gfaByUse[u] ?? 0) + a;
    }
    return { ...t, siteArea, far: t.gfa / siteArea, coverage: t.footprintArea / siteArea };
}

/** All floor and roof solids of all buildings, positioned, for STEP export. */
export function floorSolids(results, arena) {
    const out = [];
    for (const r of results) {
        if (r.roof) out.push(r.roof.solid);
        for (const s of r.segments) {
            for (let i = 0; i < s.floors; i++) {
                out.push(K.translated(s.floorSolid, 0, 0, s.z0 + i * s.f2f, arena));
            }
        }
    }
    return out;
}
