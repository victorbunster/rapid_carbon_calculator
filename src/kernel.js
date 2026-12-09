// Thin wrapper around the Chili3D geometry kernel (OpenCascade compiled to WASM).
// The kernel is vendored from https://github.com/xiangechen/chili3d (packages/wasm/lib),
// AGPL-3.0. Every OCCT handle returned by embind must be freed with .delete();
// this module hides that behind a small, massing-oriented API.
//
// Caveat: this build has C++ exceptions disabled, so an OCCT failure aborts the
// whole WASM instance. Only operations that cannot fail on valid input are used
// here (polygon, face, prism, transform, mass properties, mesh, STEP); fragile
// steps such as 2D offsets are done in plain JS in massing.js.

import ChiliWasm from "../vendor/chili3d/chili-wasm.js";

let wasm = null;

export async function initKernel() {
    // OCCT's STEP writer logs a statistics block per solid to stdout; keep the console quiet.
    if (!wasm) wasm = await ChiliWasm({ print: () => {} });
    return wasm;
}

/** Collects OCCT handles so a whole model rebuild can be freed in one call. */
export class Arena {
    constructor() {
        this.handles = [];
    }
    keep(h) {
        if (h) this.handles.push(h);
        return h;
    }
    dispose() {
        for (const h of this.handles) {
            if (h && !h.isDeleted()) h.delete();
        }
        this.handles = [];
    }
}

const KINDS = ["compound", "compsolid", "solid", "shell", "face", "wire", "edge", "vertex"];

/**
 * A ShapeResult's `shape` is bound by reference into the result, so it dies with it.
 * The TopoDS.face(...)-style downcasts *move* the shape into a new, owned, typed handle
 * (leaving the source empty) — the same thing Chili3D's own OccShape.wrap relies on.
 * So: downcast exactly once, here or right after findSubShapes, and never cast a
 * shape you still need afterwards.
 */
function unwrap(result, what, arena) {
    try {
        if (!result.isOk) throw new Error(`${what}: ${result.error || "kernel error"}`);
        const ref = result.shape;
        return arena.keep(wasm.TopoDS[KINDS[ref.shapeType().value]](ref));
    } finally {
        result.delete();
    }
}

const ZUP = { x: 0, y: 0, z: 1 };
const v3 = (x, y, z = 0) => ({ x, y, z });

/** Closed planar wire through 2D points (z = 0). */
export function polygonWire(points, arena) {
    const pts = points.map(([x, y]) => v3(x, y));
    pts.push(pts[0]);
    return unwrap(wasm.ShapeFactory.polygon(pts), "polygon", arena);
}

export function circleWire(cx, cy, r, arena, z = 0) {
    const edge = unwrap(wasm.ShapeFactory.circle(ZUP, v3(cx, cy, z), r), "circle", arena);
    return unwrap(wasm.ShapeFactory.wire([edge]), "circle wire", arena);
}

/** Planar face; the first wire is the outer boundary, the rest are holes. */
export function face(wires, arena) {
    return unwrap(wasm.ShapeFactory.face(wires), "face", arena);
}

export function extrude(profile, height, arena) {
    return unwrap(wasm.ShapeFactory.prism(profile, v3(0, 0, height)), "extrude", arena);
}

/** Planar face through 3D points [[x, y, z], ...] (any plane, e.g. a vertical roof profile). */
export function polygonFace3(points, arena) {
    const pts = points.map(([x, y, z]) => v3(x, y, z));
    pts.push(pts[0]);
    return face([unwrap(wasm.ShapeFactory.polygon(pts), "polygon", arena)], arena);
}

/** Linear sweep of a face along an arbitrary vector [dx, dy, dz]. */
export function prismAlong(profile, [dx, dy, dz], arena) {
    return unwrap(wasm.ShapeFactory.prism(profile, v3(dx, dy, dz)), "prism", arena);
}

/** Boolean intersection. Booleans report failure via a status (they do not throw). */
export function common(a, b, arena) {
    return unwrap(wasm.ShapeFactory.booleanCommon([a], [b]), "common", arena);
}

/** Boolean union of several solids, with coplanar faces merged so no seams remain. */
export function fuse(shapes, arena) {
    if (shapes.length === 1) return shapes[0];
    const fused = unwrap(wasm.ShapeFactory.booleanFuse([shapes[0]], shapes.slice(1)), "fuse", arena);
    return unwrap(wasm.ShapeFactory.simplifyShape(fused, true, true, [], 1e-6, 1e-6), "simplify", arena);
}

/**
 * Upright cone or frustum. BRepPrimAPI_MakeCone throws (= kernel abort) on bad
 * input, so the arguments are validated here first.
 */
export function cone(cx, cy, z, r1, r2, h, arena) {
    if (!(r1 > 0.01 && r2 >= 0 && r1 - r2 > 0.01 && h > 0.01)) throw new Error("cone: invalid dimensions");
    return unwrap(wasm.ShapeFactory.cone(ZUP, v3(cx, cy, z), r1, r2, h), "cone", arena);
}

export function sphere(cx, cy, cz, r, arena) {
    if (!(r > 0.01)) throw new Error("sphere: invalid radius");
    return unwrap(wasm.ShapeFactory.sphere(v3(cx, cy, cz), r), "sphere", arena);
}

/**
 * Planar face bounded by a circular arc and its chord: the arc starts at `start`,
 * turns `angle` radians about `normal` around `center`, and ends at `end`.
 * `normal` must be perpendicular to (start - center), or OCCT throws.
 */
export function arcSegmentFace(center, normal, start, end, angle, arena) {
    const P = ([x, y, z]) => v3(x, y, z);
    const arc = unwrap(wasm.ShapeFactory.arc(P(normal), P(center), P(start), angle), "arc", arena);
    const chord = unwrap(wasm.ShapeFactory.line(P(end), P(start)), "chord", arena);
    return face([unwrap(wasm.ShapeFactory.wire([arc, chord]), "arc wire", arena)], arena);
}

export function translated(shape, dx, dy, dz, arena) {
    const t = new wasm.gp_Trsf();
    t.setValues(1, 0, 0, dx, 0, 1, 0, dy, 0, 0, 1, dz);
    const out = wasm.Shape.transformed(shape, t);
    t.delete();
    return arena.keep(out);
}

export const area = (f) => wasm.Face.area(f); // f must already be a TopoDS_Face
export const volume = (s) => wasm.Shape.volume(s);

function subShapes(shape, kind) {
    return wasm.Shape.findSubShapes(shape, wasm.TopAbs_ShapeEnum[kind]);
}

/** Total length of all edges of a face (outer boundary + holes). */
export function perimeter(f) {
    let len = 0;
    for (const e of subShapes(f, "TopAbs_EDGE")) {
        const edge = wasm.TopoDS.edge(e);
        len += wasm.Edge.curveLength(edge);
        edge.delete();
        e.delete();
    }
    return len;
}

/** Triangulate a shape into flat arrays ready for three.js BufferGeometry. */
export function mesh(shape) {
    const mesher = new wasm.Mesher(shape, 0.005, true);
    const data = mesher.mesh();
    const faces = data.faceMeshData;
    const edges = data.edgeMeshData;
    const out = {
        position: new Float32Array(faces.position),
        normal: new Float32Array(faces.normal),
        index: new Uint32Array(faces.index),
        edges: new Float32Array(edges.position),
    };
    for (const h of faces.faces) h.delete();
    for (const h of edges.edges) h.delete();
    faces.delete();
    edges.delete();
    data.delete();
    mesher.delete();
    return out;
}

export function toStep(shapes) {
    return wasm.Converter.convertToStep(shapes);
}
