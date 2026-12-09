// Roof generation for massing models.
//
// Every roof is built from prisms of convex 2D profiles (kernel-safe operations only):
//   shed / gable / gambrel  = profile swept along the ridge
//   hip / mansard           = intersection of a gable / gambrel swept along the ridge
//                             with the same profile swept across it
// Non-rectangular footprints (L, U, T, courtyard) are split into rectangular wings.
// Wings start at the main bar's ridge line so their inner ends are buried and the
// fused result has proper valleys and hips. Round footprints get conical roofs.

import * as K from "./kernel.js";

export const ROOFS = {
    flat: "Flat",
    shed: "Shed (mono-pitch)",
    gable: "Gable",
    hip: "Hip",
    gambrel: "Gambrel",
    mansard: "Mansard",
};

export const RIDGE_AXES = { x: "Along width", y: "Along depth" };

/** Pitch of the steep lower slope of gambrel and mansard roofs (degrees). */
export const LOWER_PITCH = 70;

const rad = (deg) => (deg * Math.PI) / 180;

/**
 * Rectangular roof wings in local footprint coordinates.
 * `len` runs along the ridge (local axis `axis`), `span` across it. `extStart` /
 * `extEnd` mark ends exposed to the outside that receive the eave overhang.
 */
export function roofPieces(f, footprint, ridgeAxis) {
    const { W, D, t, stem } = f;
    const x0 = -W / 2;
    const x1 = W / 2;
    const y0 = -D / 2;
    const y1 = D / 2;
    const bar = (cy) => ({ cx: 0, cy, axis: "x", len: W, span: t, extStart: true, extEnd: true });
    const wingY = (cx, ya, yb, span, extStart, extEnd) => ({
        cx,
        cy: (ya + yb) / 2,
        axis: "y",
        len: yb - ya,
        span,
        extStart,
        extEnd,
    });
    switch (footprint) {
        case "L":
            return [bar(y0 + t / 2), wingY(x0 + t / 2, y0 + t / 2, y1, t, false, true)];
        case "U":
            return [
                bar(y0 + t / 2),
                wingY(x0 + t / 2, y0 + t / 2, y1, t, false, true),
                wingY(x1 - t / 2, y0 + t / 2, y1, t, false, true),
            ];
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
            return ridgeAxis === "y"
                ? [{ cx: 0, cy: 0, axis: "y", len: D, span: W, extStart: true, extEnd: true }]
                : [{ cx: 0, cy: 0, axis: "x", len: W, span: D, extStart: true, extEnd: true }];
    }
}

// ---- 2D profiles: [v, z] points across a span S, z measured from the eave ----

function gableProfile(S, pitch) {
    return [[-S / 2, 0], [S / 2, 0], [0, (S / 2) * Math.tan(rad(pitch))]];
}

function shedProfile(S, pitch) {
    return [[-S / 2, 0], [S / 2, 0], [S / 2, S * Math.tan(rad(pitch))]];
}

/** Two-slope profile: steep lower slope up to `breakRise`, then `pitch` to the ridge. */
function gambrelProfile(S, pitch, breakRise) {
    const lowTan = Math.tan(rad(LOWER_PITCH));
    const rise = Math.min(breakRise, (S / 2) * 0.8 * lowTan); // keep the break inside the span
    const run = rise / lowTan;
    const ridge = rise + (S / 2 - run) * Math.tan(rad(pitch));
    return [[-S / 2, 0], [S / 2, 0], [S / 2 - run, rise], [0, ridge], [-S / 2 + run, rise]];
}

/**
 * Builds the roof solid of one building.
 * @param f        effective footprint dims {W, D, t, stem, r} of the top storey
 * @param toWorld  maps local [x, y] to world [x, y] (placement + rotation)
 * @param zTop     wall-top height
 * @param overhang eave overhang (0 for the metrics roof)
 * Returns { solid, warnings } or null for flat roofs.
 */
export function buildRoof(b, f, toWorld, zTop, overhang, arena) {
    const type = b.roofType ?? "flat";
    if (type === "flat") return null;
    const warnings = [];
    const pitch = b.roofPitch;
    const eavePitch = type === "gambrel" || type === "mansard" ? LOWER_PITCH : pitch;
    const zEave = zTop - overhang * Math.tan(rad(eavePitch));

    if (b.footprint === "round") {
        if (type === "shed") warnings.push("Shed roofs need straight edges; using a conical roof.");
        const [cx, cy] = toWorld([0, 0]);
        const r1 = f.r + overhang;
        if (type === "gambrel" || type === "mansard") {
            const p = gambrelProfile(2 * r1, pitch, b.roofBreak + overhang * Math.tan(rad(LOWER_PITCH)));
            const [run, rise] = [p[4][0] + r1, p[4][1]]; // break point, measured from the eave
            const ridge = p[3][1];
            const r2 = r1 - run;
            const lower = K.cone(cx, cy, zEave, r1, r2, rise, arena);
            const upper = K.cone(cx, cy, zEave + rise, r2, 0, ridge - rise, arena);
            return { solid: K.fuse([lower, upper], arena), warnings };
        }
        return { solid: K.cone(cx, cy, zEave, r1, 0, r1 * Math.tan(rad(pitch)), arena), warnings };
    }

    let roofType = type;
    if (type === "shed" && b.footprint !== "rect") {
        warnings.push("Shed roofs are only built on rectangular footprints; using gable.");
        roofType = "gable";
    }

    const pieces = roofPieces(f, b.footprint, b.ridgeAxis).filter((p) => p.len > 0.3 && p.span > 0.3);
    if (pieces.length === 0) {
        warnings.push("Footprint too small for a pitched roof.");
        return { solid: null, warnings };
    }
    const breakRise = b.roofBreak + overhang * Math.tan(rad(LOWER_PITCH));
    const profile = (S) =>
        roofType === "shed"
            ? shedProfile(S, pitch)
            : roofType === "gambrel" || roofType === "mansard"
              ? gambrelProfile(S, pitch, breakRise)
              : gableProfile(S, pitch);

    const solids = pieces.map((p) => {
        // Piece-local frame: u along the ridge, v across it.
        const local = (u, v) => (p.axis === "x" ? [p.cx + u, p.cy + v] : [p.cx - v, p.cy + u]);
        const W3 = (u, v, z) => [...toWorld(local(u, v)), z];
        const u0 = -p.len / 2 - (p.extStart ? overhang : 0);
        const u1 = p.len / 2 + (p.extEnd ? overhang : 0);
        const v0 = -p.span / 2 - overhang;
        const v1 = p.span / 2 + overhang;
        const vec = (a, c) => [c[0] - a[0], c[1] - a[1], 0];

        // Profile across the ridge, swept from u0 to u1.
        const along = K.prismAlong(
            K.polygonFace3(profile(v1 - v0).map(([v, z]) => W3(u0, v, zEave + z)), arena),
            vec(W3(u0, 0, 0), W3(u1, 0, 0)),
            arena,
        );
        if (roofType !== "hip" && roofType !== "mansard") return along;

        // Same profile family along the ridge, swept across: the intersection hips the ends.
        const uc = (u0 + u1) / 2;
        const across = K.prismAlong(
            K.polygonFace3(profile(u1 - u0).map(([u, z]) => W3(uc + u, v0, zEave + z)), arena),
            vec(W3(0, v0, 0), W3(0, v1, 0)),
            arena,
        );
        return K.common(along, across, arena);
    });
    return { solid: K.fuse(solids, arena), warnings };
}

/**
 * Classifies a roof mesh's triangles using OCCT's outward normals: pitched roof
 * surface (facing up), vertical faces (gable walls) and the downward base.
 * Exact for planar roofs, a close approximation for conical ones.
 */
export function roofSurfaces(mesh) {
    const p = mesh.position;
    const n = mesh.normal;
    const idx = mesh.index;
    let sloped = 0;
    let vertical = 0;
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
        const area = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
        const nz = (n[a + 2] + n[b + 2] + n[c + 2]) / 3;
        if (Math.abs(nz) < 0.01) vertical += area;
        else if (nz > 0) sloped += area;
    }
    return { sloped, vertical, maxZ };
}
