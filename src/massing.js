// Parametric definition of a building massing: a footprint (one of several
// typologies) extruded as an optional podium and a main body (with setback),
// floor by floor, topped by a flat or pitched roof. Works from single houses to
// towers. All solids, areas and volumes come from the Chili3D/OCCT kernel.

import * as K from "./kernel.js";
import { emptyAssemblies } from "./carbon.js";
import { DEFAULT_SYSTEMS, emptySystems } from "./hvac.js";
import { normalisePv } from "./pv.js";
import { buildRoof, RIDGE_AXES, ROOFS, roofSurfaces, SKILLION_FALLS } from "./roofs.js";
import { normaliseWindows } from "./windows.js";
import { normalisePartitions, partitionArea } from "./partitions.js";
import { normaliseReuse } from "./reuse.js";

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
const pitched = (b) => (b.roofType ?? "flat") !== "flat";
// Direction only matters where the footprint does not fix it.
const hasRidgeAxis = (b) => b.footprint === "rect" && (b.roofType === "gable" || b.roofType === "vault");
const hasFall = (b) => b.footprint === "rect" && b.roofType === "skillion";

/** UI schema: drives the parameter panel (groups appear in this order). */
export const BUILDING_PARAMS = [
    { group: "Placement", key: "x", label: "X", unit: "m", min: -150, max: 150, step: 0.5 },
    { group: "Placement", key: "y", label: "Y", unit: "m", min: -150, max: 150, step: 0.5 },
    { group: "Placement", key: "rotation", label: "Rotation", unit: "°", min: -180, max: 180, step: 1 },
    { group: "Footprint", key: "footprint", label: "Type", options: FOOTPRINTS },
    { group: "Footprint", key: "width", label: "Width", unit: "m", min: 3, max: 150, step: 0.1 },
    { group: "Footprint", key: "depth", label: "Depth", unit: "m", min: 3, max: 150, step: 0.1, visible: notRound },
    { group: "Footprint", key: "wing", label: "Wing depth", unit: "m", min: 2, max: 40, step: 0.1, visible: hasWing },
    { group: "Storeys", key: "towerFloors", label: "Storeys", min: 1, max: 80, step: 1 },
    { group: "Storeys", key: "towerF2F", label: "Floor to floor", unit: "m", min: 2.4, max: 6, step: 0.05 },
    { group: "Storeys", key: "towerUse", label: "Use", options: mapLabels(USES) },
    { group: "Roof", key: "roofType", label: "Type", options: ROOFS },
    // Angle and height are two views of one value: editing either makes it the driver
    // (`drives` sets roofSetBy) and the other is recalculated from the roof's span.
    { group: "Roof", key: "roofPitch", label: "Angle", unit: "°", min: 1, max: 90, step: 0.5, visible: pitched, drives: "pitch" },
    { group: "Roof", key: "roofHeight", label: "Height", unit: "m", min: 0.1, max: 25, step: 0.05, visible: pitched, drives: "height" },
    { group: "Roof", key: "ridgeAxis", label: "Ridge", options: RIDGE_AXES, visible: hasRidgeAxis },
    { group: "Roof", key: "skillionFall", label: "Slope", options: SKILLION_FALLS, visible: hasFall },
    { group: "Roof", key: "roofOverhang", label: "Overhang", unit: "m", min: 0, max: 1.5, step: 0.05, visible: pitched },
    { group: "Envelope", key: "wwr", label: "Window-to-wall", unit: "%", min: 0, max: 95, step: 1 },
    // A podium is optional: a different base (e.g. retail) under the storeys above.
    { group: "Podium (optional)", key: "podiumFloors", label: "Podium storeys", min: 0, max: 15, step: 1 },
    { group: "Podium (optional)", key: "podiumF2F", label: "Floor to floor", unit: "m", min: 2.4, max: 8, step: 0.05, visible: hasPodium },
    { group: "Podium (optional)", key: "podiumUse", label: "Use", options: mapLabels(USES), visible: hasPodium },
    { group: "Podium (optional)", key: "towerSetback", label: "Upper setback", unit: "m", min: 0, max: 20, step: 0.5, visible: hasPodium },
];

/**
 * Site: orientation of true north, and extent. The geographic location (name, latitude,
 * longitude, elevation, place) is set with the location picker; see src/location/location.js.
 */
export const SITE_PARAMS = [
    // Bearing of true north, clockwise from the model's +Y axis (0 = +Y is north).
    { key: "north", label: "North", unit: "°", min: -180, max: 180, step: 1 },
    { key: "width", label: "Site width", unit: "m", min: 10, max: 400, step: 1 },
    { key: "depth", label: "Site length", unit: "m", min: 10, max: 400, step: 1 },
];

export const DEFAULT_SITE = { name: "", latitude: 45, longitude: 0, elevation: null, place: null, north: 0, width: 60, depth: 40 };

function mapLabels(obj) {
    return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v.label]));
}

/** Roof types from earlier versions mapped onto the current set. */
const ROOF_ALIASES = { shed: "skillion", gambrel: "gable", mansard: "hip" };

let nextId = 1;
export function newBuilding(overrides = {}) {
    const id = overrides.id ?? `b${Date.now().toString(36)}${nextId++}`;
    const b = {
        // Default "Add building": 15 x 30 m, two storeys, flat roof.
        name: "Building",
        x: 0,
        y: 0,
        rotation: 0,
        footprint: "rect",
        width: 15,
        depth: 30,
        wing: 6,
        towerFloors: 2,
        towerF2F: 3,
        towerUse: "residential",
        podiumFloors: 0,
        podiumF2F: 4,
        podiumUse: "retail",
        towerSetback: 2,
        wwr: 30,
        roofType: "flat",
        roofSetBy: "pitch",
        roofPitch: 35,
        roofHeight: 3,
        roofOverhang: 0.4,
        ridgeAxis: "long",
        skillionFall: "-y",
        ...overrides,
        // Assembly id per construction slot (see carbon.js); copied, never shared between buildings.
        assemblies: { ...emptyAssemblies(), ...overrides.assemblies },
        // Heating and cooling system ids and efficiency overrides (see hvac.js); unset in projects saved before systems existed.
        systems: { ...emptySystems(), ...overrides.systems },
        // Roof PV settings (see pv.js): off unless turned on, so projects saved before PV are unchanged.
        pv: normalisePv(overrides.pv),
        id,
    };
    // Windows by orientation or by façade (see windows.js); one ratio unless set.
    Object.assign(b, normaliseWindows(b));
    // Internal partitions (see partitions.js): the density defaults by use unless set.
    b.partitions = normalisePartitions(overrides.partitions);
    // Adaptive reuse (see reuse.js): new build unless marked existing, so older projects are unchanged.
    b.reuse = normaliseReuse(overrides.reuse);
    b.roofType = ROOF_ALIASES[b.roofType] ?? (b.roofType in ROOFS ? b.roofType : "flat");
    delete b.roofBreak;
    return b;
}

export function defaultProject() {
    return { version: 1, site: { ...DEFAULT_SITE }, buildings: [newBuilding({ name: "Building 1", systems: DEFAULT_SYSTEMS })] };
}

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
        segments.push({ role: "podium", geom: baseGeom, face: base, floors: b.podiumFloors, f2f: b.podiumF2F, use: b.podiumUse, z0: z });
        z += b.podiumFloors * b.podiumF2F;
    }
    if (b.towerFloors > 0) {
        const setback = b.podiumFloors > 0 ? b.towerSetback : 0;
        const towerGeom = insetGeometry(baseGeom, setback);
        if (towerGeom) {
            const towerFace = towerGeom === baseGeom ? base : toFace(towerGeom, arena);
            segments.push({ role: "tower", geom: towerGeom, face: towerFace, floors: b.towerFloors, f2f: b.towerF2F, use: b.towerUse, z0: z, setback });
            z += b.towerFloors * b.towerF2F;
        } else {
            warnings.push("The upper setback is larger than the footprint allows; upper storeys omitted.");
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
            roof = { solid: shown.solid, mesh: K.mesh(shown.solid), angle: shown.angle, height: shown.height };
            const exact = b.roofOverhang > 0 ? buildRoof(b, dims, toWorld, z, 0, arena)?.solid : shown.solid;
            const s = roofSurfaces(exact === shown.solid ? roof.mesh : K.mesh(exact));
            // Exact rise of the main roof; the mesh's top only matters if a wing rises higher
            // (mesh vertices can miss the crown of a curved roof by a few millimetres).
            roofStats = { ...s, volume: K.volume(exact), rise: Math.max(shown.height, s.maxZ - z) };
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

    // Façade pieces: one per footprint edge (or 72 around a circle) per segment, with its storeys,
    // for windows (windows.js); and as [area, outward bearing in model degrees], gable walls
    // included, for orientation breakdowns.
    const facadePieces = segments.flatMap((s) =>
        wallPieces(s.geom).map((w) => ({ ...w, role: s.role, z0: s.z0, f2f: s.f2f, floors: s.floors, area: w.length * s.f2f * s.floors })),
    );
    const gableElements = roofStats?.verticalElements ?? [];
    const facadeElements = [...facadePieces.map((p) => [p.area, p.bearing]), ...gableElements];
    const facadeArea = facade + (roofStats?.vertical ?? 0);
    const wwr = Math.min(95, Math.max(0, b.wwr ?? 0)) / 100;

    // Exposed horizontal area: top roof + podium terrace = lowest footprint. A pitched
    // roof replaces the top plate's share with its sloped surface; gables count as façade.
    const flatRoofArea = segments.length ? segments[0].floorArea : 0;
    const roofArea = roofStats ? flatRoofArea - top.floorArea + roofStats.sloped : flatRoofArea;
    // The same area as planes for PV: { area, tilt, bearing (model degrees) }. A flat roof, and the
    // podium terrace around a pitched one, are one plane with tilt 0.
    const terrace = roofStats ? flatRoofArea - top.floorArea : flatRoofArea;
    const roofPlanes = [...(roofStats?.planes ?? []), ...(terrace > 0.01 ? [{ area: terrace, tilt: 0, bearing: 0 }] : [])];

    // The podium's own share, so it can take different assemblies: its walls, its
    // terrace (the part of its roof outside the storeys above), and its floors above
    // the ground floor. Zero unless there is a podium with storeys above it.
    const pod = segments.length > 1 ? segments[0] : null;
    const podium = pod
        ? { facade: pod.perimeter * pod.f2f * pod.floors, roof: pod.floorArea - top.floorArea, floors: pod.floorArea * (pod.floors - 1) }
        : { facade: 0, roof: 0, floors: 0 };
    // Windows at one ratio until applyWindows (windows.js) works out the building's own.
    podium.window = podium.facade * wwr;
    const partitions = partitionArea(b.partitions, segments.map((s) => ({ use: s.use, floorArea: s.floorArea, floors: s.floors, f2f: s.f2f })));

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
            facadeArea,
            facadeElements,
            facadePieces,
            gableElements,
            wwr,
            windowArea: facadeArea * wwr,
            roofArea,
            roofPlanes,
            roofType: roofStats ? b.roofType : "flat",
            podium,
            // Internal partitions by use and storey (partitions.js).
            partitionArea: partitions.area,
            partitions,
        },
    };
}

/** Totals across buildings and site-level planning ratios. */
export function siteMetrics(project, results) {
    const siteArea = project.site.width * project.site.depth;
    const t = { gfa: 0, footprintArea: 0, volume: 0, facadeArea: 0, windowArea: 0, roofArea: 0, height: 0, gfaByUse: {} };
    for (const r of results) {
        const m = r.metrics;
        t.gfa += m.gfa;
        t.footprintArea += m.footprintArea;
        t.volume += m.volume;
        t.facadeArea += m.facadeArea;
        t.windowArea += m.windowArea;
        t.roofArea += m.roofArea;
        t.height = Math.max(t.height, m.ridgeHeight);
        for (const [u, a] of Object.entries(m.gfaByUse)) t.gfaByUse[u] = (t.gfaByUse[u] ?? 0) + a;
    }
    return { ...t, siteArea, far: t.gfa / siteArea, coverage: t.footprintArea / siteArea };
}

// ---- orientation ----

const bearingOf = (nx, ny) => ((Math.atan2(nx, ny) * 180) / Math.PI + 360) % 360;

/**
 * Wall pieces of a footprint: { edge, a, b, length, bearing } with the outward bearing in model
 * degrees (clockwise from +Y). Edges are numbered from 1 in outline order, holes after the outer
 * loop. A circle gives 72 chords with no edge number, each as long as its arc.
 */
function wallPieces(geom) {
    if (geom.circle) {
        const n = 72;
        const { cx, cy, r } = geom.circle;
        const at = (k) => [cx + r * Math.cos((k / n) * 2 * Math.PI), cy + r * Math.sin((k / n) * 2 * Math.PI)];
        return Array.from({ length: n }, (_, i) => {
            const a = ((i + 0.5) / n) * 2 * Math.PI;
            return { edge: null, a: at(i), b: at(i + 1), length: (2 * Math.PI * r) / n, bearing: bearingOf(Math.cos(a), Math.sin(a)) };
        });
    }
    const out = [];
    geom.loops.forEach((loop, li) => {
        // Outward = away from the building: right of travel on a CCW outer loop, flipped for CW loops and holes.
        const sign = (li === 0) === signedArea(loop) > 0 ? 1 : -1;
        loop.forEach((p, i) => {
            const q = loop[(i + 1) % loop.length];
            const ux = q[0] - p[0];
            const uy = q[1] - p[1];
            out.push({ edge: out.length + 1, a: p, b: q, length: Math.hypot(ux, uy), bearing: bearingOf(uy * sign, -ux * sign) });
        });
    });
    return out;
}

export const ORIENTATIONS = ["N", "E", "S", "W"];

/** Sums façade pieces into N / E / S / W quadrants, given true north's bearing in the model. */
export function byOrientation(elements, north) {
    const out = { N: 0, E: 0, S: 0, W: 0 };
    for (const [area, bearing] of elements) {
        const trueBearing = (((bearing - north) % 360) + 360) % 360;
        out[ORIENTATIONS[Math.floor(((trueBearing + 45) % 360) / 90)]] += area;
    }
    return out;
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
