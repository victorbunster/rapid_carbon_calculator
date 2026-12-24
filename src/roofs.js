// Roof generation for massing models: flat, gabled, hipped, skillion and vaulted.
//
// A roof is defined by its angle OR its height (rise from wall top to ridge);
// the other is derived from the roof's span. Angle means the slope for planar
// roofs and the springing angle (tangent at the eave) for vaults.
//
// Every roof is built from kernel-safe operations only:
//   gabled / skillion  = convex profile swept along the ridge
//   hipped             = intersection of a gable swept along the ridge and one swept across it
//   vaulted            = circular-segment profile (exact arc) swept along the ridge
// L, U, T and courtyard footprints are split into rectangular wings whose inner ends
// start at the main bar's ridge line, so the fused roof gets proper valleys. Round
// footprints get a cone (gabled / hipped) or a dome (vaulted).

import * as K from "./kernel.js";

export const ROOFS = {
    flat: "Flat",
    gable: "Gabled",
    hip: "Hipped",
    skillion: "Skillion",
    vault: "Vaulted",
};

export const RIDGE_AXES = { long: "Along longer side", x: "Along width", y: "Along depth" };

export const SKILLION_FALLS = {
    "-y": "Falls to front (−Y)",
    "+y": "Falls to back (+Y)",
    "-x": "Falls to left (−X)",
    "+x": "Falls to right (+X)",
};

/** Steepest angle each roof type accepts (degrees). */
const MAX_ANGLE = { gable: 75, hip: 75, skillion: 60, vault: 90 };
const MIN_ANGLE = 1;

const rad = (deg) => (deg * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;

/** Rise above the wall top for a span S (eave to eave, or low to high edge for skillions). */
export function riseFromAngle(type, S, angle) {
    if (type === "skillion") return S * Math.tan(rad(angle));
    if (type === "vault") return (S / 2) * Math.tan(rad(angle) / 2); // circular arc
    return (S / 2) * Math.tan(rad(angle));
}

export function angleFromRise(type, S, rise) {
    if (type === "skillion") return deg(Math.atan(rise / S));
    if (type === "vault") return 2 * deg(Math.atan((2 * rise) / S));
    return deg(Math.atan((2 * rise) / S));
}

/**
 * Rectangular roof wings in local footprint coordinates. `len` runs along the
 * ridge (local axis `axis`), `span` across it. `extStart` / `extEnd` mark ends
 * exposed to the outside that receive the eave overhang. `rises` (skillion only)
 * is +1 / -1: the side of the span (+v / -v) that is high.
 */
export function roofPieces(f, b, type) {
    const { W, D, t, stem } = f;
    const x0 = -W / 2;
    const x1 = W / 2;
    const y0 = -D / 2;
    const y1 = D / 2;
    const whole = (axis, extra = {}) => ({
        cx: 0,
        cy: 0,
        axis,
        len: axis === "x" ? W : D,
        span: axis === "x" ? D : W,
        extStart: true,
        extEnd: true,
        ...extra,
    });
    const bar = (cy) => ({ cx: 0, cy, axis: "x", len: W, span: t, extStart: true, extEnd: true });
    const wingY = (cx, ya, yb, span, extStart, extEnd) => ({ cx, cy: (ya + yb) / 2, axis: "y", len: yb - ya, span, extStart, extEnd });

    switch (b.footprint) {
        case "L":
            return [bar(y0 + t / 2), wingY(x0 + t / 2, y0 + t / 2, y1, t, false, true)];
        case "U":
            return [bar(y0 + t / 2), wingY(x0 + t / 2, y0 + t / 2, y1, t, false, true), wingY(x1 - t / 2, y0 + t / 2, y1, t, false, true)];
        case "T":
            return [bar(y1 - t / 2), wingY(0, y0, y1 - t / 2, stem, true, false)];
        case "courtyard":
            return [
                bar(y0 + t / 2),
                bar(y1 - t / 2),
                wingY(x0 + t / 2, y0 + t / 2, y1 - t / 2, t, false, false),
                wingY(x1 - t / 2, y0 + t / 2, y1 - t / 2, t, false, false),
            ];
        default:
            if (type === "hip") return [whole(W >= D ? "x" : "y")]; // ridge along the longer side
            if (type === "skillion") {
                // Axis x: v = +y. Axis y: v = -x (see the piece frame in buildRoof).
                const fall = b.skillionFall ?? "-y";
                return [fall[1] === "y" ? whole("x", { rises: fall === "-y" ? 1 : -1 }) : whole("y", { rises: fall === "-x" ? -1 : 1 })];
            }
            if (b.ridgeAxis === "x" || b.ridgeAxis === "y") return [whole(b.ridgeAxis)];
            return [whole(W >= D ? "x" : "y")]; // "long": ridge along the longer side
    }
}

// ---- profiles across a span S: [v, z] points, z measured from the eave ----

function gableProfile(S, angle) {
    return [[-S / 2, 0], [S / 2, 0], [0, (S / 2) * Math.tan(rad(angle))]];
}

function skillionProfile(S, angle, rises) {
    return [[-S / 2, 0], [S / 2, 0], [(rises * S) / 2, S * Math.tan(rad(angle))]];
}

/**
 * Builds the roof solid of one building.
 * @param f        effective footprint dims {W, D, t, stem, r} of the top storey
 * @param toWorld  maps local [x, y] to world [x, y] (placement + rotation)
 * @param zTop     wall-top height
 * @param overhang eave overhang (0 for the metrics roof)
 * Returns null for flat roofs, else { solid, warnings, angle, height }, where
 * angle / height are the resolved (driving + derived) values.
 */
export function buildRoof(b, f, toWorld, zTop, overhang, arena) {
    const requested = b.roofType ?? "flat";
    if (requested === "flat") return null;
    const warnings = [];
    const round = b.footprint === "round";

    let type = requested;
    if (type === "skillion" && b.footprint !== "rect") {
        warnings.push(round ? "Skillion roofs need straight edges; using a conical roof." : "Skillion roofs are built on rectangular footprints only; using gabled.");
        type = "gable";
    }

    const pieces = round ? [] : roofPieces(f, b, type).filter((p) => p.len > 0.3 && p.span > 0.3);
    if (!round && pieces.length === 0) {
        warnings.push("Footprint too small for a pitched roof.");
        return { solid: null, warnings };
    }

    // Resolve the driving value (angle or height) on the reference span.
    const S0 = round ? 2 * f.r : pieces[0].span;
    let angle = b.roofSetBy === "height" ? angleFromRise(type, S0, Math.max(0.05, b.roofHeight)) : b.roofPitch;
    if (angle > MAX_ANGLE[type]) {
        warnings.push(`Roof limited to the maximum ${MAX_ANGLE[type]}° for this type.`);
        angle = MAX_ANGLE[type];
    }
    angle = Math.max(MIN_ANGLE, angle);
    const height = riseFromAngle(type, S0, angle);
    const tan = Math.tan(rad(angle));

    if (round) {
        const [cx, cy] = toWorld([0, 0]);
        if (type === "vault") {
            // Spherical cap: sphere of radius R through the eave circle, cut at the eave plane.
            const R = (f.r * f.r + height * height) / (2 * height);
            const zc = zTop + height - R;
            const rEave = Math.min(f.r + overhang, R);
            const zEave = zc + Math.sqrt(R * R - rEave * rEave);
            const cap = K.extrude(K.face([K.circleWire(cx, cy, rEave, arena, zEave)], arena), zTop + height - zEave + 1, arena);
            return { solid: K.common(K.sphere(cx, cy, zc, R, arena), cap, arena), warnings, angle, height };
        }
        const r1 = f.r + overhang;
        return { solid: K.cone(cx, cy, zTop - overhang * tan, r1, 0, r1 * tan, arena), warnings, angle, height };
    }

    const solids = pieces.map((p) => {
        // Piece-local frame: u along the ridge, v across it.
        const local = (u, v) => (p.axis === "x" ? [p.cx + u, p.cy + v] : [p.cx - v, p.cy + u]);
        const W3 = (u, v, z) => [...toWorld(local(u, v)), z];
        const u0 = -p.len / 2 - (p.extStart ? overhang : 0);
        const u1 = p.len / 2 + (p.extEnd ? overhang : 0);
        const along = (a, c) => [c[0] - a[0], c[1] - a[1], 0];
        const ridgeVec = along(W3(u0, 0, 0), W3(u1, 0, 0));

        if (type === "vault") {
            // Circular arc through both eaves with this piece's rise, continued over the overhang.
            const S = p.span;
            const h = riseFromAngle("vault", S, angle);
            const R = ((S * S) / 4 + h * h) / (2 * h); // h > 0: the angle is clamped to >= 1°
            const zc = zTop + h - R;
            const vEnd = Math.min(S / 2 + overhang, R);
            const zEave = zc + Math.sqrt(Math.max(0, R * R - vEnd * vEnd));
            const [vx, vy] = along(W3(0, 0, 0), W3(0, 1, 0)); // world direction of +v
            const face = K.arcSegmentFace(
                W3(u0, 0, zc),
                [vy, -vx, 0], // v × z: rotating from +v towards +z goes over the top
                W3(u0, vEnd, zEave),
                W3(u0, -vEnd, zEave),
                2 * Math.asin(vEnd / R),
                arena,
            );
            return K.prismAlong(face, ridgeVec, arena);
        }

        const v0 = -p.span / 2 - overhang;
        const v1 = p.span / 2 + overhang;
        const zEave = zTop - overhang * tan;
        const profile = (S) => (type === "skillion" ? skillionProfile(S, angle, p.rises) : gableProfile(S, angle));
        const lengthwise = K.prismAlong(K.polygonFace3(profile(v1 - v0).map(([v, z]) => W3(u0, v, zEave + z)), arena), ridgeVec, arena);
        if (type !== "hip") return lengthwise;

        // Same gable swept across the ridge: the intersection hips both ends.
        const uc = (u0 + u1) / 2;
        const across = K.prismAlong(
            K.polygonFace3(gableProfile(u1 - u0, angle).map(([u, z]) => W3(uc + u, v0, zEave + z)), arena),
            along(W3(0, v0, 0), W3(0, v1, 0)),
            arena,
        );
        return K.common(lengthwise, across, arena);
    });
    return { solid: K.fuse(solids, arena), warnings, angle, height };
}

/**
 * Quantities of a roof mesh: upward-facing (sloped) area, vertical area (gables) with its
 * outward bearings, the upward faces grouped into planes, and the highest point.
 * Bearings are model degrees, clockwise from +Y.
 */
export function roofSurfaces(mesh) {
    const p = mesh.position;
    const n = mesh.normal;
    const idx = mesh.index;
    let sloped = 0;
    let vertical = 0;
    const byBearing = new Map(); // vertical area per whole-degree outward bearing (model, clockwise from +Y)
    const faces = []; // upward faces: [area, nx, ny, nz] with a unit normal
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 2; i < p.length; i += 3) maxZ = Math.max(maxZ, p[i]);
    for (let i = 0; i < idx.length; i += 3) {
        const a = idx[i] * 3;
        const b = idx[i + 1] * 3;
        const c = idx[i + 2] * 3;
        const ux = p[b] - p[a];
        const uy = p[b + 1] - p[a + 1];
        const uz = p[b + 2] - p[a + 2];
        const vx = p[c] - p[a];
        const vy = p[c + 1] - p[a + 1];
        const vz = p[c + 2] - p[a + 2];
        let cx = uy * vz - uz * vy;
        let cy = uz * vx - ux * vz;
        let cz = ux * vy - uy * vx;
        const len = Math.hypot(cx, cy, cz);
        const area = len / 2;
        const nz = (n[a + 2] + n[b + 2] + n[c + 2]) / 3;
        if (Math.abs(nz) < 0.01) {
            vertical += area;
            const nx = n[a] + n[b] + n[c];
            const ny = n[a + 1] + n[b + 1] + n[c + 1];
            const bearing = Math.round(((Math.atan2(nx, ny) * 180) / Math.PI + 360) % 360) % 360;
            byBearing.set(bearing, (byBearing.get(bearing) ?? 0) + area);
        } else if (nz > 0) {
            sloped += area;
            if (len > 0) {
                // The face's own normal, turned to agree with the mesh's (outward) vertex normals.
                const sign = cx * (n[a] + n[b] + n[c]) + cy * (n[a + 1] + n[b + 1] + n[c + 1]) + cz * nz * 3 < 0 ? -1 : 1;
                faces.push([area, (sign * cx) / len, (sign * cy) / len, (sign * cz) / len]);
            }
        }
    }
    return { sloped, vertical, verticalElements: [...byBearing].map(([bearing, area]) => [area, bearing]), planes: roofPlanes(faces), maxZ };
}

/** A plane counts as flat below this tilt, degrees. */
export const FLAT_TILT = 5;

/**
 * Groups upward faces ([area, nx, ny, nz], unit normals) into planes: [{ area, tilt, bearing }],
 * largest first. Faces with the same tilt and bearing (whole degrees) make one plane. A curved
 * roof gives many; past `maxPlanes` they are grouped into flat parts and eight 45° sectors of
 * bearing, each with its area-weighted mean direction. Bearing is model degrees, 0 for flat.
 */
export function roofPlanes(faces, maxPlanes = 8) {
    const toPlane = (area, sx, sy, sz) => {
        const h = Math.hypot(sx, sy);
        const tilt = (Math.atan2(h, sz) * 180) / Math.PI;
        const bearing = tilt < 0.5 ? 0 : (((Math.atan2(sx, sy) * 180) / Math.PI) % 360 + 360) % 360;
        return { area, tilt, bearing };
    };
    const group = (keyOf) => {
        const bins = new Map();
        for (const [area, nx, ny, nz] of faces) {
            const k = keyOf(nx, ny, nz);
            const g = bins.get(k) ?? [0, 0, 0, 0];
            bins.set(k, [g[0] + area, g[1] + area * nx, g[2] + area * ny, g[3] + area * nz]);
        }
        return [...bins.values()].map(([area, sx, sy, sz]) => toPlane(area, sx, sy, sz)).sort((a, b) => b.area - a.area);
    };
    const exact = group((nx, ny, nz) => {
        const pl = toPlane(1, nx, ny, nz);
        return pl.tilt < 0.5 ? "flat" : `${Math.round(pl.tilt)}/${Math.round(pl.bearing) % 360}`;
    });
    if (exact.length <= maxPlanes) return exact;
    return group((nx, ny, nz) => {
        const pl = toPlane(1, nx, ny, nz);
        return pl.tilt < FLAT_TILT ? "flat" : String(Math.floor(((pl.bearing + 22.5) % 360) / 45));
    });
}
