// three.js viewport. Z is up, matching OpenCascade. Each segment's single-floor
// mesh is shared by one Mesh per storey, so tall buildings stay cheap to draw.

import * as THREE from "three";
import { OrbitControls } from "../vendor/three/OrbitControls.js";
import { USES } from "./massing.js";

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

    #material(use, selected) {
        const key = `${use}:${selected}`;
        if (!this.materials[key]) {
            const color = new THREE.Color(use === "roof" ? ROOF_COLOR : (USES[use]?.color ?? "#cccccc"));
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

    setSite({ width, depth }) {
        this.site.clear();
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

    /** Replace one building's geometry with freshly generated segments. */
    setBuilding(result) {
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
            const mat = this.#material(s.use, selected);
            for (let i = 0; i < s.floors; i++) {
                const z = s.z0 + i * s.f2f;
                const m = new THREE.Mesh(geom, mat);
                m.position.z = z;
                m.castShadow = true;
                m.receiveShadow = true;
                m.userData = { id: result.id, use: s.use };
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
            const m = new THREE.Mesh(geom, this.#material("roof", selected));
            m.castShadow = true;
            m.receiveShadow = true;
            m.userData = { id: result.id, use: "roof" };
            const edges = new THREE.BufferGeometry();
            edges.setAttribute("position", new THREE.BufferAttribute(mesh.edges, 3));
            group.add(m, new THREE.LineSegments(edges, selected ? this.edgeMaterialSelected : this.edgeMaterial));
        }
        this.groups.set(result.id, group);
        this.scene.add(group);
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
                if (o.isMesh) o.material = this.#material(o.userData.use, gid === id);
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
