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

export function circleWire(cx, cy, r, arena) {
    const edge = unwrap(wasm.ShapeFactory.circle(ZUP, v3(cx, cy), r), "circle", arena);
    return unwrap(wasm.ShapeFactory.wire([edge]), "circle wire", arena);
}

/** Planar face; the first wire is the outer boundary, the rest are holes. */
export function face(wires, arena) {
    return unwrap(wasm.ShapeFactory.face(wires), "face", arena);
}

export function extrude(profile, height, arena) {
    return unwrap(wasm.ShapeFactory.prism(profile, v3(0, 0, height)), "extrude", arena);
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
