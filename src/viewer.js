// three.js viewport. Z is up, matching OpenCascade. Each segment's single-floor
// mesh is shared by one Mesh per storey, so tall buildings stay cheap to draw.

import * as THREE from "three";
import { OrbitControls } from "../vendor/three/OrbitControls.js";
import { USES } from "./massing.js";

/** Existing parts (adaptive reuse) fade towards this grey. */
export const EXISTING_GREY = "#a9a59c";
export const ROOF_COLOR = "#8d6e63";

export class Viewer {
    constructor(container, { onPick } = {}) {
        this.container = container;
        this.onPick = onPick;
        this.groups = new Map(); // building id -> THREE.Group
        this.selectedId = null;

        const renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.setPixelRatio(window.devicePixelRatio);
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFShadowMap;
        container.appendChild(renderer.domElement);
        this.renderer = renderer;

        const scene = new THREE.Scene();
        scene.background = new THREE.Color("#eef1f4");
        this.scene = scene;

        const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 5000);
        camera.up.set(0, 0, 1);
        camera.position.set(-160, -200, 150);
        this.camera = camera;

        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.maxPolarAngle = Math.PI * 0.49;
        this.controls = controls;

        scene.add(new THREE.HemisphereLight("#ffffff", "#b8b2a6", 1.6));
        const sun = new THREE.DirectionalLight("#ffffff", 2.2);
        sun.position.set(-120, -80, 220);
        sun.castShadow = true;
        sun.shadow.mapSize.set(2048, 2048);
        Object.assign(sun.shadow.camera, { left: -250, right: 250, top: 250, bottom: -250, near: 1, far: 800 });
        sun.shadow.bias = -0.0005;
        scene.add(sun);
        this.sun = sun;

        this.ground = new THREE.Mesh(
            new THREE.PlaneGeometry(2000, 2000),
            new THREE.ShadowMaterial({ opacity: 0.18 }),
        );
        this.ground.receiveShadow = true;
        scene.add(this.ground);

        const grid = new THREE.GridHelper(1000, 100, "#c5ccd3", "#dde2e7");
        grid.rotation.x = Math.PI / 2;
        grid.position.z = -0.02;
        scene.add(grid);

        this.site = new THREE.Group();
        scene.add(this.site);

        this.edgeMaterial = new THREE.LineBasicMaterial({ color: "#2b2f33", transparent: true, opacity: 0.55 });
        this.edgeMaterialSelected = new THREE.LineBasicMaterial({ color: "#1f6feb" });
        this.materials = {};

        this.#bindPicking();
        new ResizeObserver(() => this.#resize()).observe(container);
        this.#resize();
        renderer.setAnimationLoop(() => {
            controls.update();
            renderer.render(scene, camera);
        });
    }

    #material(use, selected, existing = false) {
        const key = `${use}:${selected}:${existing}`;
        if (!this.materials[key]) {
            const color = new THREE.Color(use === "roof" ? ROOF_COLOR : (USES[use]?.color ?? "#cccccc"));
            // Existing parts (adaptive reuse): the use colour faded towards a warm grey.
            if (existing) color.lerp(new THREE.Color(EXISTING_GREY), 0.65);
            this.materials[key] = new THREE.MeshStandardMaterial({
                color,
                roughness: 0.85,
                metalness: 0,
                // Selection brightens the use colour (keeps it readable); edges turn blue.
                emissive: selected ? color.clone() : new THREE.Color(0),
                emissiveIntensity: selected ? 0.25 : 0,
                polygonOffset: true,
                polygonOffsetFactor: 1,
                polygonOffsetUnits: 1,
            });
        }
        return this.materials[key];
    }

    setSite({ width, depth, north = 0, latitude = 45 }) {
        this.site.traverse((o) => {
            o.geometry?.dispose();
            o.material?.map?.dispose();
        });
        this.site.clear();
        this.site.add(this.#northArrow(width, depth, north));
        this.#placeSun(latitude, north);
        const plane = new THREE.Mesh(
            new THREE.PlaneGeometry(width, depth),
            new THREE.MeshStandardMaterial({ color: "#d9e4d1", roughness: 1 }),
        );
        plane.receiveShadow = true;
        plane.position.z = -0.01;
        const pts = [
            [-width / 2, -depth / 2],
            [width / 2, -depth / 2],
            [width / 2, depth / 2],
            [-width / 2, depth / 2],
        ].map(([x, y]) => new THREE.Vector3(x, y, 0.02));
        const border = new THREE.LineLoop(
            new THREE.BufferGeometry().setFromPoints(pts),
            new THREE.LineDashedMaterial({ color: "#c0392b", dashSize: 2, gapSize: 1.2 }),
        );
        border.computeLineDistances();
        this.site.add(plane, border);
    }

    /** Flat arrow outside the site's back-right corner, pointing to true north. */
    #northArrow(width, depth, north) {
        const s = Math.max(2.5, Math.min(width, depth) * 0.07);
        const shape = new THREE.Shape();
        shape.moveTo(0, s);
        shape.lineTo(s * 0.5, -s * 0.7);
        shape.lineTo(0, -s * 0.35);
        shape.lineTo(-s * 0.5, -s * 0.7);
        shape.closePath();
        const arrow = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: "#2b2f33" }));

        const canvas = Object.assign(document.createElement("canvas"), { width: 64, height: 64 });
        const ctx = canvas.getContext("2d");
        ctx.font = "bold 48px system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = "#2b2f33";
        ctx.fillText("N", 32, 34);
        const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas) }));
        label.scale.set(s * 0.9, s * 0.9, 1);
        label.position.set(0, s * 1.7, 0);

        const group = new THREE.Group();
        group.add(arrow, label);
        group.position.set(width / 2 + s * 1.5, depth / 2 + s * 1.5, 0.05);
        group.rotation.z = -THREE.MathUtils.degToRad(north); // north is clockwise from +Y
        return group;
    }

    /** Sun at solar noon on the equinox for the site latitude: elevation 90° − |lat|, towards the equator. */
    #placeSun(latitude, north) {
        const elevation = THREE.MathUtils.degToRad(THREE.MathUtils.clamp(90 - Math.abs(latitude), 8, 89));
        const n = THREE.MathUtils.degToRad(north);
        const towardsEquator = latitude >= 0 ? -1 : 1; // northern sites see the noon sun in the south
        const h = Math.cos(elevation) * 300;
        this.sun.position.set(Math.sin(n) * h * towardsEquator, Math.cos(n) * h * towardsEquator, Math.sin(elevation) * 300);
    }

    /** Replace one building's geometry with freshly generated segments. */
    /** `existing`: roles of the segments that already exist ("podium", "tower") and "roof" (adaptive reuse), drawn muted. */
    setBuilding(result, existing = new Set()) {
        this.removeBuilding(result.id);
        const group = new THREE.Group();
        group.userData.id = result.id;
        const selected = result.id === this.selectedId;
        for (const s of result.segments) {
            const geom = new THREE.BufferGeometry();
            geom.setAttribute("position", new THREE.BufferAttribute(s.mesh.position, 3));
            geom.setAttribute("normal", new THREE.BufferAttribute(s.mesh.normal, 3));
            geom.setIndex(new THREE.BufferAttribute(s.mesh.index, 1));
            const edges = new THREE.BufferGeometry();
            edges.setAttribute("position", new THREE.BufferAttribute(s.mesh.edges, 3));
            const old = existing.has(s.role);
            const mat = this.#material(s.use, selected, old);
            for (let i = 0; i < s.floors; i++) {
                const z = s.z0 + i * s.f2f;
                const m = new THREE.Mesh(geom, mat);
                m.position.z = z;
                m.castShadow = true;
                m.receiveShadow = true;
                m.userData = { id: result.id, use: s.use, existing: old };
                const l = new THREE.LineSegments(edges, selected ? this.edgeMaterialSelected : this.edgeMaterial);
                l.position.z = z;
                group.add(m, l);
            }
        }
        if (result.roof) {
            const { mesh } = result.roof;
            const geom = new THREE.BufferGeometry();
            geom.setAttribute("position", new THREE.BufferAttribute(mesh.position, 3));
            geom.setAttribute("normal", new THREE.BufferAttribute(mesh.normal, 3));
            geom.setIndex(new THREE.BufferAttribute(mesh.index, 1));
            const m = new THREE.Mesh(geom, this.#material("roof", selected, existing.has("roof")));
            m.castShadow = true;
            m.receiveShadow = true;
            m.userData = { id: result.id, use: "roof", existing: existing.has("roof") };
            const edges = new THREE.BufferGeometry();
            edges.setAttribute("position", new THREE.BufferAttribute(mesh.edges, 3));
            group.add(m, new THREE.LineSegments(edges, selected ? this.edgeMaterialSelected : this.edgeMaterial));
        }
        this.groups.set(result.id, group);
        this.scene.add(group);
    }

    /**
     * Windows of one building as thin panels just outside its walls (display only; not in the
     * STEP export). `rects` from windowLayout (windows.js): { a, b, bearing, u0, u1, z0, z1 }.
     */
    setWindows(id, rects) {
        const group = this.groups.get(id);
        if (!group) return;
        const old = group.children.find((o) => o.userData.windows);
        if (old) {
            old.geometry.dispose();
            group.remove(old);
        }
        if (!rects?.length) return;
        this.windowMaterial ??= new THREE.MeshStandardMaterial({ color: "#3d5a73", roughness: 0.25, metalness: 0.1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
        const pos = new Float32Array(rects.length * 18);
        const nrm = new Float32Array(rects.length * 18);
        const OUT = 0.02; // m outside the wall face
        rects.forEach((r, i) => {
            const t = (r.bearing * Math.PI) / 180;
            const nx = Math.sin(t);
            const ny = Math.cos(t);
            const p = (u) => [r.a[0] + (r.b[0] - r.a[0]) * u + nx * OUT, r.a[1] + (r.b[1] - r.a[1]) * u + ny * OUT];
            const [x0, y0] = p(r.u0);
            const [x1, y1] = p(r.u1);
            const v = [x0, y0, r.z0, x1, y1, r.z0, x1, y1, r.z1, x0, y0, r.z0, x1, y1, r.z1, x0, y0, r.z1];
            pos.set(v, i * 18);
            for (let k = 0; k < 6; k++) nrm.set([nx, ny, 0], i * 18 + k * 3);
        });
        const geom = new THREE.BufferGeometry();
        geom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        geom.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
        const mesh = new THREE.Mesh(geom, this.windowMaterial);
        mesh.userData = { id, use: "window", windows: true };
        group.add(mesh);
    }

    removeBuilding(id) {
        const g = this.groups.get(id);
        if (!g) return;
        const geoms = new Set();
        g.traverse((o) => o.geometry && geoms.add(o.geometry));
        for (const geo of geoms) geo.dispose();
        this.scene.remove(g);
        this.groups.delete(id);
    }

    select(id) {
        this.selectedId = id;
        for (const [gid, g] of this.groups) {
            for (const o of g.children) {
                if (o.isMesh) o.material = this.#material(o.userData.use, gid === id, o.userData.existing);
                else if (o.isLineSegments) o.material = gid === id ? this.edgeMaterialSelected : this.edgeMaterial;
            }
        }
    }

    fit() {
        const box = new THREE.Box3();
        for (const g of this.groups.values()) box.expandByObject(g);
        box.expandByObject(this.site);
        if (box.isEmpty()) return;
        const center = box.getCenter(new THREE.Vector3());
        const r = box.getBoundingSphere(new THREE.Sphere()).radius;
        // Fit the bounding sphere into the narrower of the vertical / horizontal fields of view.
        const vHalf = THREE.MathUtils.degToRad(this.camera.fov / 2);
        const hHalf = Math.atan(Math.tan(vHalf) * this.camera.aspect);
        const dist = r / Math.sin(Math.min(vHalf, hHalf));
        const dir = new THREE.Vector3(-0.55, -0.7, 0.55).normalize();
        this.controls.target.copy(center);
        this.camera.position.copy(center).addScaledVector(dir, dist * 0.95);
    }

    #resize() {
        const { clientWidth: w, clientHeight: h } = this.container;
        if (!w || !h) return;
        this.renderer.setSize(w, h);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
    }

    #bindPicking() {
        const el = this.renderer.domElement;
        const ray = new THREE.Raycaster();
        let down = null;
        el.addEventListener("pointerdown", (e) => (down = [e.clientX, e.clientY]));
        el.addEventListener("pointerup", (e) => {
            if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
            const r = el.getBoundingClientRect();
            const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
            ray.setFromCamera(ndc, this.camera);
            const meshes = [...this.groups.values()].flatMap((g) => g.children.filter((o) => o.isMesh));
            const hit = ray.intersectObjects(meshes, false)[0];
            this.onPick?.(hit ? hit.object.userData.id : null);
        });
    }
}
