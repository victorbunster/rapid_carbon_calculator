// App controller: project state, parameter UI, regeneration and exports.

import { Arena, initKernel, toStep } from "./kernel.js";
import {
    BUILDING_PARAMS,
    defaultProject,
    floorSolids,
    generateBuilding,
    newBuilding,
    PRESETS,
    SITE_PARAMS,
    siteMetrics,
    USES,
} from "./massing.js";
import { ROOF_COLOR, Viewer } from "./viewer.js";

const STORAGE_KEY = "massing.project.v1";
const $ = (id) => document.getElementById(id);

const state = {
    project: loadProject(),
    selectedId: null,
    built: new Map(), // id -> { result, arena }
};

const fmt = (n, d = 0) => n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
const m2 = (n) => `${fmt(n)} m²`;

function setStatus(text, isError = false) {
    const s = $("status");
    s.textContent = text;
    s.classList.toggle("error", isError);
}

// ---------- persistence ----------

function loadProject() {
    try {
        const p = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (p?.site && Array.isArray(p.buildings)) return normalise(p);
    } catch {}
    return defaultProject();
}

function normalise(p) {
    return { version: 1, site: { width: 140, depth: 90, ...p.site }, buildings: p.buildings.map((b) => newBuilding(b)) };
}

function persist() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.project));
}

function download(name, content, type) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([content], { type }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- regeneration ----------

const viewer = new Viewer($("viewport"), { onPick: (id) => select(id) });

function rebuild(b) {
    const old = state.built.get(b.id);
    old?.arena.dispose();
    const arena = new Arena();
    try {
        const result = generateBuilding(b, arena);
        state.built.set(b.id, { result, arena });
        viewer.setBuilding(result);
    } catch (err) {
        arena.dispose();
        state.built.delete(b.id);
        viewer.removeBuilding(b.id);
        throw err;
    }
}

function rebuildAll() {
    for (const { arena } of state.built.values()) arena.dispose();
    state.built.clear();
    for (const id of [...viewer.groups.keys()]) viewer.removeBuilding(id);
    viewer.setSite(state.project.site);
    const t0 = performance.now();
    const errors = [];
    for (const b of state.project.buildings) {
        try {
            rebuild(b);
        } catch (e) {
            errors.push(`${b.name}: ${e.message}`);
        }
    }
    report(t0, errors);
}

let pending = new Set();
let frame = 0;
/** Coalesce slider drags into one regeneration per animation frame. */
function scheduleRebuild(b) {
    pending.add(b);
    if (frame) return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        const t0 = performance.now();
        const errors = [];
        for (const pb of pending) {
            try {
                rebuild(pb);
            } catch (e) {
                errors.push(`${pb.name}: ${e.message}`);
            }
        }
        pending = new Set();
        report(t0, errors);
        persist();
    });
}

function report(t0, errors) {
    const ms = performance.now() - t0;
    if (errors.length) setStatus(errors.join(" · "), true);
    else setStatus(`Regenerated in ${fmt(ms)} ms`);
    renderList();
    renderMetrics();
    renderWarnings();
}

// ---------- UI: forms ----------

function field(def, value, onChange) {
    const row = document.createElement("div");
    row.className = "field";
    const label = document.createElement("label");
    label.textContent = def.label;
    row.append(label);

    if (def.options) {
        row.classList.add("wide");
        const sel = document.createElement("select");
        for (const [k, v] of Object.entries(def.options)) sel.add(new Option(v, k, false, k === value));
        sel.addEventListener("change", () => onChange(sel.value, true));
        row.append(sel);
        return row;
    }
    if (def.type === "text") {
        row.classList.add("wide");
        const inp = Object.assign(document.createElement("input"), { type: "text", value });
        inp.addEventListener("input", () => onChange(inp.value, false));
        row.append(inp);
        return row;
    }

    const range = Object.assign(document.createElement("input"), {
        type: "range",
        min: def.min,
        max: def.max,
        step: def.step,
        value,
    });
    const num = Object.assign(document.createElement("input"), {
        type: "number",
        min: def.min,
        max: def.max,
        step: def.step,
        value,
        title: def.unit ?? "",
    });
    range.addEventListener("input", () => {
        num.value = range.value;
        onChange(Number(range.value), false);
    });
    num.addEventListener("change", () => {
        const v = Math.min(def.max, Math.max(def.min, Number(num.value) || 0));
        num.value = v;
        range.value = v;
        onChange(v, false);
    });
    label.textContent = def.unit ? `${def.label} (${def.unit})` : def.label;
    row.append(range, num);
    return row;
}

function renderSiteForm() {
    const form = $("site-form");
    form.replaceChildren();
    for (const def of SITE_PARAMS) {
        form.append(
            field(def, state.project.site[def.key], (v) => {
                state.project.site[def.key] = v;
                viewer.setSite(state.project.site);
                renderMetrics();
                persist();
            }),
        );
    }
}

function renderBuildingForm() {
    const form = $("building-form");
    form.replaceChildren();
    const b = selected();
    if (!b) {
        form.innerHTML = `<p class="empty">Select a building in the list or click one in the view.</p>`;
        renderWarnings();
        return;
    }
    form.append(
        field({ key: "name", label: "Name", type: "text" }, b.name, (v) => {
            b.name = v;
            renderList();
            renderMetrics();
            persist();
        }),
    );
    let group = null;
    for (const def of BUILDING_PARAMS) {
        if (def.visible && !def.visible(b)) continue;
        if (def.group !== group) {
            group = def.group;
            const h = document.createElement("div");
            h.className = "group-title";
            h.textContent = group;
            form.append(h);
        }
        form.append(
            field(def, b[def.key], (v, structural) => {
                b[def.key] = v;
                scheduleRebuild(b);
                // Some parameters show or hide others (e.g. footprint type, floor counts).
                if (structural || def.key.endsWith("Floors")) queueMicrotask(maybeRefreshForm);
            }),
        );
    }
    form.dataset.signature = visibilitySignature(b);
    renderWarnings();
}

function renderWarnings() {
    const box = $("building-warnings");
    box.replaceChildren();
    const b = selected();
    for (const w of (b && state.built.get(b.id)?.result.warnings) || []) {
        const p = document.createElement("div");
        p.className = "warning";
        p.textContent = w;
        box.append(p);
    }
}

function visibilitySignature(b) {
    return BUILDING_PARAMS.map((d) => (d.visible ? +d.visible(b) : 1)).join("");
}

function maybeRefreshForm() {
    const b = selected();
    if (b && $("building-form").dataset.signature !== visibilitySignature(b)) renderBuildingForm();
}

// ---------- UI: list, metrics, legend ----------

function selected() {
    return state.project.buildings.find((b) => b.id === state.selectedId);
}

function select(id) {
    state.selectedId = id;
    viewer.select(id);
    renderList();
    renderBuildingForm();
    renderMetrics();
}

function renderList() {
    const ul = $("building-list");
    ul.replaceChildren();
    for (const b of state.project.buildings) {
        const li = document.createElement("li");
        li.classList.toggle("active", b.id === state.selectedId);
        const m = state.built.get(b.id)?.result.metrics;
        const use = b.towerFloors > 0 ? b.towerUse : b.podiumUse;
        li.innerHTML = `<span class="swatch" style="background:${USES[use]?.color}"></span><span></span><span class="meta">${m ? `${fmt(m.ridgeHeight, 1)} m` : "error"}</span>`;
        li.children[1].textContent = b.name;
        li.addEventListener("click", () => select(b.id));
        ul.append(li);
    }
    $("btn-dup").disabled = $("btn-del").disabled = !selected();
}

function results() {
    return state.project.buildings.map((b) => state.built.get(b.id)?.result).filter(Boolean);
}

function renderMetrics() {
    const s = siteMetrics(state.project, results());
    $("kpis").innerHTML = [
        [m2(s.gfa), "Gross floor area"],
        [fmt(s.far, 2), "Plot ratio (FAR)"],
        [`${fmt(s.coverage * 100, 1)} %`, "Site coverage"],
        [`${fmt(s.height, 1)} m`, "Max height"],
        [`${fmt(s.volume)} m³`, "Built volume"],
        [m2(s.facadeArea), "Façade area"],
    ]
        .map(([v, l]) => `<div class="kpi"><div class="v">${v}</div><div class="l">${l}</div></div>`)
        .join("");

    const uses = Object.entries(s.gfaByUse).sort((a, b) => b[1] - a[1]);
    $("use-bars").innerHTML = uses.length
        ? uses
              .map(
                  ([u, a]) => `<div class="bar-row"><div class="top"><span>${USES[u]?.label ?? u}</span><span>${m2(a)}</span></div>
                  <div class="bar"><div style="width:${(a / s.gfa) * 100}%;background:${USES[u]?.color}"></div></div></div>`,
              )
              .join("")
        : `<p class="empty">No floor area yet.</p>`;

    const b = selected();
    const m = b && state.built.get(b.id)?.result.metrics;
    $("building-metrics").innerHTML = m
        ? `<table class="metrics">${[
              ["Floors", fmt(m.floors)],
              [m.roofType === "flat" ? "Height" : "Eave height", `${fmt(m.height, 1)} m`],
              ...(m.roofType === "flat" ? [] : [["Ridge height", `${fmt(m.ridgeHeight, 1)} m`]]),
              ["Footprint", m2(m.footprintArea)],
              ["GFA", m2(m.gfa)],
              ["Volume", `${fmt(m.volume)} m³`],
              ["Façade area", m2(m.facadeArea)],
              ["Roof area", m2(m.roofArea)],
              ...(m.roofType === "flat" ? [] : [["Roof volume", `${fmt(m.roofVolume)} m³`]]),
              ["Wall-to-floor", fmt(m.gfa ? m.facadeArea / m.gfa : 0, 2)],
          ]
              .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`)
              .join("")}</table>`
        : `<p class="empty">Nothing selected.</p>`;
}

function renderLegend() {
    $("legend").innerHTML = [...Object.values(USES), { label: "Pitched roof", color: ROOF_COLOR }]
        .map((u) => `<span><i style="background:${u.color}"></i>${u.label}</span>`)
        .join("");
}

// ---------- actions ----------

function addBuilding(b) {
    state.project.buildings.push(b);
    try {
        rebuild(b);
        setStatus(`Added ${b.name}`);
    } catch (e) {
        setStatus(e.message, true);
    }
    persist();
    select(b.id);
}

function bindActions() {
    const presetMenu = $("add-preset");
    presetMenu.add(new Option("＋ Add…", ""));
    for (const group of new Set(Object.values(PRESETS).map((p) => p.group))) {
        const og = document.createElement("optgroup");
        og.label = group;
        for (const [key, p] of Object.entries(PRESETS)) if (p.group === group) og.append(new Option(p.label, key));
        presetMenu.append(og);
    }
    presetMenu.onchange = () => {
        const preset = PRESETS[presetMenu.value];
        presetMenu.value = "";
        if (!preset) return;
        const n = state.project.buildings.filter((b) => b.name.startsWith(preset.label)).length + 1;
        const b = newBuilding({ ...preset.make, name: `${preset.label} ${n}` });
        Object.assign(b, freeSpot(b));
        addBuilding(b);
    };
    $("btn-dup").onclick = () => {
        const b = selected();
        if (!b) return;
        const { id, ...rest } = b;
        addBuilding(newBuilding({ ...rest, name: `${b.name} copy`, x: b.x + Math.max(b.width, b.depth) + 10 }));
    };
    $("btn-del").onclick = () => {
        const b = selected();
        if (!b) return;
        state.project.buildings = state.project.buildings.filter((x) => x !== b);
        state.built.get(b.id)?.arena.dispose();
        state.built.delete(b.id);
        viewer.removeBuilding(b.id);
        persist();
        select(null);
        setStatus(`Deleted ${b.name}`);
    };
    $("btn-new").onclick = () => {
        if (!confirm("Start a new project? Unsaved changes in this browser will be replaced.")) return;
        state.project = defaultProject();
        persist();
        renderSiteForm();
        rebuildAll();
        select(null);
        viewer.fit();
    };
    $("btn-save").onclick = () => download("massing-project.json", JSON.stringify(state.project, null, 2), "application/json");
    $("btn-open").onclick = () => $("file-open").click();
    $("file-open").onchange = async (e) => {
        const file = e.target.files[0];
        e.target.value = "";
        if (!file) return;
        try {
            state.project = normalise(JSON.parse(await file.text()));
            persist();
            renderSiteForm();
            rebuildAll();
            select(null);
            viewer.fit();
        } catch (err) {
            setStatus(`Could not open ${file.name}: ${err.message}`, true);
        }
    };
    $("btn-step").onclick = () => {
        const arena = new Arena();
        try {
            setStatus("Writing STEP…");
            const step = toStep(floorSolids(results(), arena));
            download("massing.step", step, "application/step");
            setStatus("STEP exported");
        } catch (e) {
            setStatus(`STEP export failed: ${e.message}`, true);
        } finally {
            arena.dispose();
        }
    };
    $("btn-csv").onclick = () => download("massing-metrics.csv", metricsCsv(), "text/csv");
    $("btn-fit").onclick = () => viewer.fit();
}

/** First position on a 1 m grid inside the site where `b` clears every other building. */
function freeSpot(b) {
    const radius = (x) => Math.hypot(x.width, x.footprint === "round" ? x.width : x.depth) / 2;
    const r = radius(b);
    const { width: W, depth: D } = state.project.site;
    const others = state.project.buildings.map((o) => ({ x: o.x, y: o.y, r: radius(o) }));
    const clear = (x, y) => others.every((o) => Math.hypot(o.x - x, o.y - y) > o.r + r + 1);
    for (let y = -D / 2 + r + 1; y <= D / 2 - r - 1; y += 1) {
        for (let x = -W / 2 + r + 1; x <= W / 2 - r - 1; x += 1) {
            if (clear(x, y)) return { x, y };
        }
    }
    return { x: 0, y: -D / 2 - r - 5 }; // site full: park it just outside the front boundary
}

function metricsCsv() {
    const uses = Object.keys(USES);
    const head = ["name", "footprint", "roof", "floors", "eave_height_m", "ridge_height_m", "footprint_m2", "gfa_m2", "volume_m3", "roof_volume_m3", "facade_m2", "roof_m2", ...uses.map((u) => `gfa_${u}_m2`)];
    const rows = state.project.buildings.map((b) => {
        const m = state.built.get(b.id)?.result.metrics;
        if (!m) return [b.name, b.footprint];
        const r = (n) => n.toFixed(2);
        return [b.name, b.footprint, m.roofType, m.floors, r(m.height), r(m.ridgeHeight), r(m.footprintArea), r(m.gfa), r(m.volume), r(m.roofVolume), r(m.facadeArea), r(m.roofArea), ...uses.map((u) => r(m.gfaByUse[u] ?? 0))];
    });
    const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v);
    return [head, ...rows].map((r) => r.map(esc).join(",")).join("\n");
}

// ---------- boot ----------

async function main() {
    bindActions();
    renderLegend();
    renderSiteForm();
    renderBuildingForm();
    try {
        const t0 = performance.now();
        await initKernel();
        setStatus(`Kernel ready in ${fmt(performance.now() - t0)} ms`);
    } catch (e) {
        setStatus(`Failed to load the Chili3D kernel: ${e.message}`, true);
        return;
    }
    rebuildAll();
    select(state.project.buildings[0]?.id ?? null);
    viewer.fit();
}

main();
