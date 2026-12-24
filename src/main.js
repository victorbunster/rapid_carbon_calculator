// App controller: project state, parameter UI, regeneration and exports.

import { ensureAssemblyDb, initAssemblyPanel, openAssemblies } from "./assemblyPanel.js";
import { assemblyCalculator, buildingCarbon, slotAssembly, SLOTS } from "./carbon.js";
import { initFactorPanel } from "./factorPanel.js";
import { UNIT_LABELS } from "./factors.js";
import { Arena, initKernel, toStep } from "./kernel.js";
import {
    BUILDING_PARAMS,
    defaultProject,
    floorSolids,
    generateBuilding,
    byOrientation,
    DEFAULT_SITE,
    newBuilding,
    ORIENTATIONS,
    SITE_PARAMS,
    siteMetrics,
    USES,
} from "./massing.js";
import { EXISTING_GREY, ROOF_COLOR, Viewer } from "./viewer.js";
import { applyLocationToSite, siteLocation } from "./location/location.js";
import { createLocationMap } from "./location/locationMap.js";
import { createLocationPicker } from "./location/locationPicker.js";
import { regionScope } from "./location/region.js";
import { createAutoLocationService } from "./location/autoService.js";
import { createClimatePanel } from "./climate/climatePanel.js";
import { createOpenMeteoClimateService } from "./climate/openMeteo.js";
import { ACH_PRESETS, buildingDemand, buildingHeatLoss, DEFAULT_THERMAL, GROUND_FACTOR, NET_VOLUME_FACTOR } from "./thermal.js";
import { INTERNAL_GAINS, normaliseGains, OVERSHADING, sumDemands, THERMAL_MASS, windowSolar } from "./gains.js";
import { CARRIERS, DEFAULT_SYSTEMS, deliveredEnergy, END_USES, loadSystemDb, seasonalEfficiency, SERVICES, sumDelivered } from "./hvac.js";
import { factorsForSite, HEADLINES, headlineRate, loadEnergyDb, normaliseEnergy, operationalCarbon, siteArea, sumOperational } from "./operational.js";
import { netOfPv, PV_PLANES, pvGeneration, USABLE_FRACTION } from "./pv.js";
import { itemUnits, PV_ITEMS, pvCarbon, pvPayback } from "./pvCarbon.js";
import { PARTITION_DENSITY, SLAB_ZONE } from "./partitions.js";
import { applyWindows, EDGE_MARGIN, facadeEdges, normaliseWindowRow, ORIENTATION_KEYS, seedWindows, WINDOW_MODES } from "./windows.js";
import { assemblyParts, lifeCycle, loadLifecycleDb, MODULE_D, normaliseLifecycle, OPTIONAL, perKg, STAGES, stageTotal, transportFactor, wasteRule } from "./lifecycle.js";
import { equatorBearing, optimalTilt } from "./solar.js";
import { ACTIONS, defaultElement, EXTENTS, existingKeys, isExisting, removedRoofArea, reuseCarbon } from "./reuse.js";
import { apply as applyDesign, basisOf, compare, METRICS, nextName, normaliseOption, sameDesign, snapshot, staleReasons } from "./options.js";
import { normaliseProject } from "./project.js";

const STORAGE_KEY = "rcc.project.v1";
const $ = (id) => document.getElementById(id);

// The About dialog is wired here, apart from the rest, so it opens even if the geometry kernel fails to load.
$("btn-about").onclick = () => $("about-dialog").showModal();
$("about-close").onclick = () => $("about-dialog").close();
$("about-dialog").onclick = (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); };

// The app was called Massing: move anything saved under its keys to the new ones.
for (const key of ["project.v1", "carbonFactors.v1", "carbonFactors.author", "assemblies.v1"]) {
    try {
        const old = localStorage.getItem(`massing.${key}`);
        if (old != null && localStorage.getItem(`rcc.${key}`) == null) localStorage.setItem(`rcc.${key}`, old);
        localStorage.removeItem(`massing.${key}`);
    } catch {}
}

const state = {
    project: loadProject(),
    selectedId: null,
    built: new Map(), // id -> { result, arena }
};

/** Assembly and factor databases, loaded in the background; `calc` is null until they are. */
const carbon = { adb: null, fdb: null, calc: null, error: null };

/** Heating and cooling system database (data/hvac/), loaded in the background; `db` is null until it is. */
const hvac = { db: null, error: null };

/** Emission factors of energy carriers (data/energy/), loaded in the background; `db` is null until they are. */
const energyData = { db: null, error: null };

const fmt = (n, d = 0) => n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
const m2 = (n) => `${fmt(n)} m²`;
/** mountingPitched → mounting_pitched, for CSV column names. */
const snake = (key) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const tonnes = (kg) => fmt(kg / 1000, kg < 100000 ? 1 : 0);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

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
    return normalise(defaultProject());
}

/** Every field of a project with its default (project.js); hoisted, since the project loads above. */
function normalise(p) {
    return normaliseProject(p);
}

function persist() {
    try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state.project));
    } catch (e) {
        // About 5 MB per origin, shared with the climate cache and other GitHub Pages projects.
        setStatus("The browser's storage is full, so this project is no longer kept in the browser: use Save to keep it as a .json file (or delete some options).", true);
    }
}

// ---------- panel layout: left tabs, folding groups ----------

const UI_KEY = "rcc.ui.v1";
const LEFT_TABS = ["site", "massing", "constructions", "systems"];
const RIGHT_TABS = ["area", "embodied", "thermal", "energy", "lifecycle"];
// includePv: the Embodied tab's totals count roof PV (modules, mounting, inverters).
const defaultUi = () => ({ tab: "massing", rightTab: "area", folds: {}, includePv: true });
const ui = (() => {
    let u;
    try {
        u = { ...defaultUi(), ...JSON.parse(localStorage.getItem(UI_KEY)) };
    } catch {
        u = defaultUi();
    }
    // The right panel's Summary tab became Area and Embodied; Reuse and Compare moved to windows.
    if (!RIGHT_TABS.includes(u.rightTab)) u.rightTab = "area";
    if (!LEFT_TABS.includes(u.tab)) u.tab = "massing";
    return u;
})();
const saveUi = () => localStorage.setItem(UI_KEY, JSON.stringify(ui));

function setTab(tab) {
    ui.tab = tab;
    $("left-panel").dataset.tab = tab;
    for (const btn of document.querySelectorAll("#left-panel .tabs button")) btn.setAttribute("aria-selected", btn.dataset.tab === tab);
    saveUi();
}

function setRightTab(tab) {
    ui.rightTab = tab;
    $("right-panel").dataset.tab = tab;
    for (const btn of document.querySelectorAll("#right-panel .tabs button")) btn.setAttribute("aria-selected", btn.dataset.tab === tab);
    saveUi();
}

/** A collapsible group; whether it is open is remembered across sessions. */
function foldGroup(title, openByDefault = true) {
    const d = document.createElement("details");
    d.className = "group";
    d.open = ui.folds[title] ?? openByDefault;
    const s = document.createElement("summary");
    s.textContent = title;
    d.append(s);
    d.addEventListener("toggle", () => {
        ui.folds[title] = d.open;
        saveUi();
    });
    return d;
}

function bindLayout() {
    for (const btn of document.querySelectorAll("#left-panel .tabs button")) btn.onclick = () => setTab(btn.dataset.tab);
    setTab(ui.tab);
    for (const btn of document.querySelectorAll("#right-panel .tabs button")) btn.onclick = () => setRightTab(btn.dataset.tab);
    setRightTab(ui.rightTab);
    // Right-panel sections fold by clicking their heading.
    for (const sec of document.querySelectorAll(".panel section[data-fold]")) {
        const key = `section:${sec.dataset.fold}`;
        const h = sec.querySelector("h2");
        h.tabIndex = 0;
        const apply = () => sec.classList.toggle("folded", ui.folds[key] === false);
        const toggle = () => {
            ui.folds[key] = ui.folds[key] === false;
            saveUi();
            apply();
        };
        h.onclick = toggle;
        h.onkeydown = (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), toggle());
        apply();
    }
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
        viewer.setBuilding(result, existingRoles(b, result));
        // Window areas at the building's level of detail (windows.js), and the 3D windows.
        viewer.setWindows(b.id, applyWindows(b, result.metrics, state.project.site.north ?? 0).rects);
        syncDerivedRoof(b, result);
    } catch (err) {
        arena.dispose();
        state.built.delete(b.id);
        viewer.removeBuilding(b.id);
        throw err;
    }
}

/** Roof angle and height describe one value: write back the one that was derived. */
function syncDerivedRoof(b, result) {
    if (!result.roof) return;
    const derived = b.roofSetBy === "height" ? ["roofPitch", Math.round(result.roof.angle * 10) / 10] : ["roofHeight", Math.round(result.roof.height * 100) / 100];
    b[derived[0]] = derived[1];
    if (b.id === state.selectedId) formRows[derived[0]]?.setValue(derived[1]);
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
/** Parts of a building drawn as existing (adaptive reuse): its podium, or all of it with the roof. */
function existingRoles(b, result) {
    if (!isExisting(b)) return new Set();
    if (b.reuse.extent === "podium" && result.segments.some((s) => s.role === "podium")) return new Set(["podium"]);
    return new Set(["podium", "tower", "roof"]);
}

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
    updateConstructionNumbers();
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
    // Lets derived values (e.g. roof height from angle) update the inputs in place.
    row.setValue = (v) => {
        if (document.activeElement !== num) num.value = v;
        range.value = v;
    };
    return row;
}

/** Rows of the selected building's form, by parameter key. */
let formRows = {};

// ---------- UI: site ----------

/** The site's location picker; created once, then shown the current project's site. */
let locationPicker = null;

function renderSiteLocation() {
    const loc = siteLocation(state.project.site);
    renderSiteClimate();
    if (locationPicker) return locationPicker.setValue(loc);
    const box = foldGroup("Location");
    $("site-location").append(box);
    locationPicker = createLocationPicker(box, {
        value: loc,
        service: createAutoLocationService(),
        createMap: createLocationMap,
        scope: regionScope(), // Australia only for now (location/region.js)
        onChange: (l) => {
            if (!l) return;
            applyLocationToSite(state.project.site, l);
            viewer.setSite(state.project.site);
            persist();
            setStatus(`Site location: ${l.label}`);
            // For other modules (e.g. climate data): the site's Location, as in location.js.
            window.dispatchEvent(new CustomEvent("sitelocationchange", { detail: l }));
            renderSiteClimate();
            renderEnergy(); // the emission factors follow the location
        },
    });
}

/** The site's climate statistics (Open-Meteo); created once, then shown the current site. */
let climatePanel = null;

function renderSiteClimate() {
    const site = state.project.site;
    // A project that never had a location set keeps the 45° N, 0° default: no climate for that.
    const loc = site.name || site.place ? siteLocation(site) : null;
    if (!climatePanel) {
        const box = foldGroup("Climate");
        $("site-climate").append(box);
        climatePanel = createClimatePanel(box, {
            service: createOpenMeteoClimateService(),
            onStatus: setStatus,
            onChange: (record) => {
                // Kept with the project (and its saved .json) for the thermal-demand estimate.
                state.project.site.climate = record;
                persist();
                window.dispatchEvent(new CustomEvent("siteclimatechange", { detail: record.summary }));
                renderThermal();
                renderCarbon(); // roof PV's size, and so its embodied carbon, needs the climate
            },
        });
    }
    climatePanel.set(loc, site.climate ?? null);
}

function renderSiteForm() {
    renderSiteLocation();
    const form = $("site-form");
    form.replaceChildren();
    for (const def of SITE_PARAMS) {
        form.append(
            field(def, state.project.site[def.key], (v) => {
                state.project.site[def.key] = v;
                viewer.setSite(state.project.site);
                if (def.key === "north") {
                    applyAllWindows(); // windows by orientation follow true north
                    renderWarnings();
                    updateConstructionNumbers();
                }
                renderMetrics();
                persist();
            }),
        );
    }
}

function renderBuildingForm() {
    const form = $("building-form");
    form.replaceChildren();
    formRows = {};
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
    let box = form;
    for (const def of BUILDING_PARAMS) {
        if (def.visible && !def.visible(b)) continue;
        if (CONSTRUCTION_GROUPS.includes(def.group)) continue;
        if (def.group !== group) {
            group = def.group;
            box = foldGroup(group, !FOLDED_BY_DEFAULT.includes(group));
            form.append(box);
        }
        box.append((formRows[def.key] = paramField(b, def)));
    }
    markRoofDriver(b);
    form.dataset.signature = visibilitySignature(b);
    renderWarnings();
}

/** Parameter groups shown on the Constructions tab rather than Massing. */
const CONSTRUCTION_GROUPS = ["Envelope"];
const FOLDED_BY_DEFAULT = ["Placement", "Podium (optional)"];

function paramField(b, def) {
    return field(def, b[def.key], (v, structural) => {
        b[def.key] = v;
        if (def.drives) {
            b.roofSetBy = def.drives;
            markRoofDriver(b);
        }
        scheduleRebuild(b);
        // Some parameters show or hide others (e.g. footprint type, floor counts).
        if (structural || def.key.endsWith("Floors")) queueMicrotask(maybeRefreshForm);
    });
}

// ---------- UI: windows (Constructions tab, Envelope group) ----------

/** Window settings at the chosen level, the resulting areas, and the warnings (windows.js). */
function renderEnvelope(b, env) {
    const m = state.built.get(b.id)?.result.metrics;
    const round = b.footprint === "round";
    const changed = (rerender = false) => {
        scheduleRebuild(b);
        if (rerender) queueMicrotask(renderConstructions);
    };
    const modeRow = field({ key: "windowMode", label: "Windows", options: WINDOW_MODES }, b.windowMode, (v) => {
        b.windowMode = v;
        if (v === "orientation" && !b.wwrByOrientation) b.wwrByOrientation = Object.fromEntries(ORIENTATION_KEYS.map((k) => [k, b.wwr]));
        if (v === "facade" && !b.windows.length && m) b.windows = seedWindows(m, b.wwr);
        changed(true);
    });
    modeRow.title = "One window-to-wall ratio for the whole façade; a ratio per orientation; or windows sized and placed per footprint edge";
    if (round) modeRow.querySelector('option[value="facade"]').disabled = true;
    env.append(modeRow);
    const podium = hasPodium(b);
    const pct = (value, placeholder, onChange, title) => {
        const inp = Object.assign(document.createElement("input"), { type: "number", min: 0, max: 95, step: 1, value: value ?? "", placeholder, title });
        inp.addEventListener("change", () => onChange(inp.value === "" ? null : Math.min(95, Math.max(0, Number(inp.value)))));
        return inp;
    };

    if (b.windowMode === "ratio") {
        env.append(paramField(b, BUILDING_PARAMS.find((d) => d.key === "wwr")));
        if (podium) {
            const row = document.createElement("div");
            row.className = "field win-podium";
            row.innerHTML = `<label>Podium window-to-wall</label>`;
            row.append(pct(b.podiumWwr, `${b.wwr} (same)`, (v) => ((b.podiumWwr = v), changed()), "Leave empty for the same ratio as the storeys above"), Object.assign(document.createElement("span"), { className: "unit", textContent: "%" }));
            env.append(row);
        }
    } else if (b.windowMode === "orientation") {
        const grid = document.createElement("div");
        grid.className = "win-orient";
        grid.innerHTML = `<span></span>${ORIENTATION_KEYS.map((k) => `<b>${k}</b>`).join("")}<span></span>`;
        grid.append(Object.assign(document.createElement("label"), { textContent: podium ? "Storeys" : "Window %" }));
        for (const k of ORIENTATION_KEYS) grid.append(pct(b.wwrByOrientation[k], "0", (v) => ((b.wwrByOrientation[k] = v ?? 0), changed()), `Window-to-wall ratio of the façades facing ${k} (true bearing ${{ N: "315–45", E: "45–135", S: "135–225", W: "225–315" }[k]}°)`));
        grid.append(Object.assign(document.createElement("span"), { className: "unit", textContent: "%" }));
        if (podium) {
            grid.append(Object.assign(document.createElement("label"), { textContent: "Podium" }));
            for (const k of ORIENTATION_KEYS)
                grid.append(
                    pct(b.podiumWwrByOrientation?.[k], "same", (v) => {
                        b.podiumWwrByOrientation = { ...Object.fromEntries(ORIENTATION_KEYS.map((o) => [o, null])), ...b.podiumWwrByOrientation, [k]: v };
                        changed();
                    }, "Leave empty for the same ratio as the storeys above"),
                );
            grid.append(Object.assign(document.createElement("span"), { className: "unit", textContent: "%" }));
        }
        env.append(grid);
        env.insertAdjacentHTML("beforeend", `<p class="note">Orientation from the site's true north. Gable walls get no windows at this level.</p>`);
    } else {
        const edges = m ? facadeEdges(m, state.project.site.north ?? 0) : [];
        const storeys = (b.podiumFloors || 0) + b.towerFloors;
        const list = document.createElement("div");
        list.className = "win-rows";
        b.windows.forEach((r, i) => {
            const row = document.createElement("div");
            row.className = "win-row";
            const sel = document.createElement("select");
            sel.title = "The footprint edge these windows are on";
            for (const e of edges) sel.add(new Option(e.label, e.edge, false, e.edge === r.edge));
            if (!edges.some((e) => e.edge === r.edge)) sel.add(new Option(`Edge ${r.edge} (not on this footprint)`, r.edge, false, true));
            sel.onchange = () => ((r.edge = Number(sel.value)), changed());
            const del = Object.assign(document.createElement("button"), { textContent: "×", title: "Remove this row", className: "icon" });
            del.onclick = () => {
                b.windows.splice(i, 1);
                changed(true);
            };
            const head = document.createElement("div");
            head.className = "win-row-head";
            head.append(sel, del);
            const n = (key, label, step, min, title, value = r[key]) => {
                const box = document.createElement("label");
                box.title = title;
                const inp = Object.assign(document.createElement("input"), { type: "number", step, min, value });
                inp.onchange = () => {
                    Object.assign(r, normaliseWindowRow({ ...r, [key]: Number(inp.value) }));
                    changed();
                };
                box.append(Object.assign(document.createElement("span"), { textContent: label }), inp);
                return box;
            };
            const fields = document.createElement("div");
            fields.className = "win-row-fields";
            fields.append(
                n("width", "W m", 0.1, 0, "Window width, m"),
                n("height", "H m", 0.1, 0, "Window height, m"),
                n("count", "No.", 1, 0, "Windows per storey on this edge"),
                n("sill", "Sill m", 0.05, 0, "Sill height above the floor, m"),
                n("from", "From", 1, 1, "First storey (1 = ground; podium storeys first)"),
                n("to", "To", 1, 1, `Last storey (the building has ${storeys})`, Math.min(r.to, storeys)),
            );
            row.append(head, fields);
            list.append(row);
        });
        env.append(list);
        const add = Object.assign(document.createElement("button"), { textContent: "+ Add windows" });
        add.onclick = () => {
            b.windows.push(normaliseWindowRow({ edge: edges[0]?.edge ?? 1 }));
            changed(true);
        };
        const actions = document.createElement("div");
        actions.className = "slot-actions";
        actions.append(add);
        env.append(actions);
        env.insertAdjacentHTML("beforeend", `<p class="note">Edges are numbered round the footprint; the 3D view shows the windows. Windows that don't fit an edge (less ${EDGE_MARGIN} m at each end) or a storey are narrowed or lowered, with a warning. Gable walls get no windows.</p>`);
    }
    const sum = document.createElement("div");
    sum.className = "win-summary";
    slotInfo.windows = sum;
    env.append(sum);
}

/** Window area per orientation and in all, under the window settings. */
function updateWindowSummary() {
    const b = selected();
    const m = b && state.built.get(b.id)?.result.metrics;
    if (!m || !slotInfo.windows) return;
    const L = m.windowLayout;
    const parts = ORIENTATION_KEYS.map((k) => {
        const o = L?.byOrientation[k];
        return o?.facade > 0.01 ? `${k} ${fmt(o.window)} m² (${fmt((o.window / o.facade) * 100)} %)` : null;
    }).filter(Boolean);
    slotInfo.windows.innerHTML =
        `Windows ${fmt(m.windowArea)} m² · ${fmt(m.wwr * 100)} % of the façade<br><span>${parts.join(" · ")}</span>` +
        (L?.warnings ?? []).map((w) => `<div class="warning">${esc(w)}</div>`).join("");
}

/** Window areas and 3D windows of every building, e.g. after the site's north turns. */
function applyAllWindows() {
    const north = state.project.site.north ?? 0;
    for (const b of state.project.buildings) {
        const r = state.built.get(b.id)?.result;
        if (!r) continue;
        viewer.setWindows(b.id, applyWindows(b, r.metrics, north).rects);
    }
}

// ---------- UI: internal partitions (Constructions tab) ----------

/** The partition assembly, the quantity (density defaults by use, an override, or a length per storey) and the resulting area. */
function renderPartitions(b, box) {
    box.append(slotRow(b, SLOTS.find((s) => s.key === "partition")));
    const uses = [...new Set([b.towerUse, ...(hasPodium(b) ? [b.podiumUse] : [])])];
    const num = (key, label, unit, placeholder, title, step) => {
        const row = document.createElement("div");
        row.className = "field win-podium";
        row.title = title;
        row.innerHTML = `<label>${label}</label>`;
        const inp = Object.assign(document.createElement("input"), { type: "number", min: 0, step, value: b.partitions[key] ?? "", placeholder });
        inp.addEventListener("change", () => {
            b.partitions[key] = inp.value === "" ? null : Math.max(0, Number(inp.value));
            scheduleRebuild(b);
        });
        row.append(inp, Object.assign(document.createElement("span"), { className: "unit", textContent: unit }));
        return row;
    };
    const defaults = uses.map((u) => `${USES[u].label} ${PARTITION_DENSITY[u].value}`).join(", ");
    box.append(
        num("density", "Density", "m/m²", "by use", `Metres of partition per m² of floor, for every use of this building. Leave empty for the defaults by use: ${defaults} m/m².`, 0.01),
        num("length", "Or length per storey", "m", "–", "Total length of partitions on each storey, instead of a density", 1),
    );
    const sum = document.createElement("div");
    sum.className = "win-summary";
    slotInfo.partitions = sum;
    box.append(sum);
    box.insertAdjacentHTML(
        "beforeend",
        `<p class="note">Area = density × floor area × height (floor to floor less ${SLAB_ZONE} m of slab and ceiling). Default densities by use (assumptions from typical room sizes, see the README): ${Object.entries(PARTITION_DENSITY)
            .map(([u, d]) => `${USES[u].label.toLowerCase()} ${d.value}`)
            .join(", ")} m/m². Partitions are inside the envelope: no heat loss.</p>`,
    );
}

/** Partition length and area under the partition settings. */
function updatePartitionSummary() {
    const b = selected();
    const m = b && state.built.get(b.id)?.result.metrics;
    if (!m?.partitions || !slotInfo.partitions) return;
    const p = m.partitions;
    const how = p.source === "length" ? "from the length per storey" : p.source === "density" ? "from this building's density" : "from the defaults by use";
    slotInfo.partitions.innerHTML = `Partitions ${fmt(p.length)} m · ${fmt(p.area)} m² of wall<br><span>${how}: ${p.rows.map((r) => `${USES[r.use]?.label ?? r.use} ${fmt(r.density, 2)} m/m² × ${fmt(r.height, 2)} m high`).join(" · ")}</span>`;
}

// ---------- UI: constructions ----------

/** Per-slot info lines of the constructions form, by slot key. */
let slotInfo = {};

/** A building's embodied carbon (A1–A3): as built new, or for an existing building its reuse scheme (reuse.js). */
const carbonOf = (b) => {
    const m = state.built.get(b.id)?.result.metrics;
    if (!m || !carbon.calc) return null;
    return isExisting(b) ? reuseCarbon(b, m, carbon.calc, lifecycleData.db) : buildingCarbon(b, m, carbon.calc);
};
/** The reuse scheme and its new-build baseline of an existing building, or null. */
const reuseOf = (b) => (isExisting(b) ? carbonOf(b) : null);

/** Assemblies that fit a slot, best matches first. On-ground floors only suit the ground floor. */
function slotOptions(slot) {
    // Typical existing constructions and upgrades are offered in the Reuse window, not here.
    const list = carbon.adb.all().filter((a) => a.type === slot.type && !a.role && !(slot.key === "upperFloor" && a.on_ground));
    const rank = (a) => (slot.key === "groundFloor" && !a.on_ground ? 1 : 0);
    return list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

function renderConstructions() {
    const form = $("construction-form");
    form.replaceChildren();
    slotInfo = {};
    const b = selected();
    if (!b) {
        form.innerHTML = `<p class="empty">Select a building in the list or click one in the view.</p>`;
        return;
    }
    const env = foldGroup("Envelope");
    renderEnvelope(b, env);
    form.append(env);

    const group = foldGroup("Assemblies");
    form.append(group);
    if (!carbon.calc) {
        group.insertAdjacentHTML("beforeend", `<p class="empty">${esc(carbon.error ?? "Loading assemblies…")}</p>`);
        return;
    }
    const podium = hasPodium(b);
    if (isExisting(b))
        group.insertAdjacentHTML("beforeend", `<p class="note">Existing building: these are the new assemblies, for the parts replaced, any new storeys and the new-build baseline. What is kept is set in the <a href="#" data-open="reuse">Reuse</a> window.</p>`);
    if (podium) group.insertAdjacentHTML("beforeend", `<p class="note">For the storeys above the podium.</p>`);
    const podiumGroup = podium ? foldGroup("Podium") : null;
    if (podiumGroup) {
        podiumGroup.insertAdjacentHTML("beforeend", `<p class="note">Left on “same as above”, an element uses the assembly chosen for the storeys above.</p>`);
        form.append(podiumGroup);
    }
    const partGroup = foldGroup("Internal partitions");
    for (const slot of SLOTS) {
        if (slot.part === "podium" && !podium) continue;
        if (slot.key === "partition") continue;
        (slot.part === "podium" ? podiumGroup : group).append(slotRow(b, slot));
    }
    renderPartitions(b, partGroup);
    form.append(partGroup);
    const total = document.createElement("div");
    total.className = "slot-total";
    slotInfo.total = total;
    const apply = document.createElement("button");
    apply.textContent = "Apply to all buildings";
    apply.title = "Give every building this building's assemblies (the window-to-wall ratio stays per building)";
    apply.onclick = () => {
        for (const o of state.project.buildings) o.assemblies = { ...b.assemblies };
        persist();
        renderMetrics();
        setStatus(`Applied ${b.name}'s assemblies to all ${state.project.buildings.length} buildings`);
    };
    const actions = document.createElement("div");
    actions.className = "slot-actions";
    actions.append(apply);
    form.append(total, actions);
    bindTabLinks("#construction-form");
    updateConstructionNumbers();
}

const hasPodium = (b) => b.podiumFloors > 0;

/** One dropdown with its info line. A podium slot's empty choice means "same as above". */
function slotRow(b, slot) {
    const current = b.assemblies[slot.key];
    const sel = document.createElement("select");
    const parent = slot.inherit && carbon.adb.get(b.assemblies[slot.inherit]);
    sel.add(new Option(slot.inherit ? `Same as above${parent ? ` (${parent.name})` : ""}` : "— not set —", ""));
    for (const a of slotOptions(slot)) {
        const r = carbon.calc(a.id).result;
        sel.add(new Option(`${a.name} · ${fmt(r.gwp)}${r.carbonComplete ? "" : "+"} kg/m²`, a.id, false, a.id === current));
    }
    if (current && !carbon.adb.get(current)) sel.add(new Option(`Missing: ${current}`, current, false, true));
    sel.title = "Assembly for this element; kgCO2e/m² (A1–A3) after each name";
    const info = document.createElement("button");
    info.className = "icon";
    info.textContent = "ⓘ";
    info.title = "Show this assembly in the Assemblies window";
    info.onclick = () => {
        const id = slotAssembly(b, slot);
        if (id) openAssemblies(id);
    };
    sel.onchange = () => {
        b.assemblies[slot.key] = sel.value || null;
        persist();
        renderMetrics();
        // Podium dropdowns name the assembly they inherit, so redraw them all.
        if (hasPodium(b)) renderConstructions();
        else updateConstructionNumbers();
    };
    const row = document.createElement("div");
    row.className = "slot";
    row.innerHTML = `<label title="${esc(slot.note)}">${esc(slot.label)}</label>`;
    const line = document.createElement("div");
    line.className = "slot-line";
    line.append(sel, info);
    const sub = document.createElement("div");
    sub.className = "slot-info";
    row.append(line, sub);
    slotInfo[slot.key] = { sub, info };
    return row;
}

/** Areas and carbon under each dropdown; updated in place so a dragged slider keeps working. */
function updateConstructionNumbers() {
    updateWindowSummary();
    updatePartitionSummary();
    const b = selected();
    const c = b && carbonOf(b);
    if (!c || !slotInfo.total) return;
    for (const r of c.rows) {
        if (!slotInfo[r.slot.key]) continue;
        const { sub, info } = slotInfo[r.slot.key];
        info.disabled = !r.assembly;
        const optionalUnset = r.slot.optional && !r.id;
        sub.classList.toggle("missing", r.missing || (r.kg == null && r.area >= 0.01 && !optionalUnset));
        sub.title = r.slot.note;
        if (r.reuse && !r.reuse.skipped) {
            // An existing element: what is kept and what is new comes from the Reuse window.
            const R = r.reuse;
            sub.classList.toggle("missing", R.problems.length > 0);
            sub.textContent = `${m2(r.area)} existing · ${ACTIONS[R.action]}${R.action !== "replace" && R.replaced >= 0.01 ? `, ${fmt(R.replaced)} m² replaced` : ""}: ${r.kg == null ? "–" : `${tonnes(r.kg)} t`} (Reuse window)` + (r.U != null ? ` · U ${fmt(r.U, 2)}` : "");
            continue;
        }
        if (r.missing) sub.textContent = `${m2(r.area)} · this assembly no longer exists`;
        else if (r.kg == null) sub.textContent = r.area < 0.01 ? "None in this building" : optionalUnset ? `${m2(r.area)} · not set: not counted, the total stays complete` : `${m2(r.area)} · not counted yet`;
        else sub.textContent = `${m2(r.area)} × ${fmt(r.perM2, 1)} kg/m² = ${tonnes(r.kg)} t${r.complete ? "" : "+"}` + (r.U != null ? ` · U ${fmt(r.U, 2)}` : "");
    }
    slotInfo.total.innerHTML = `<b>${tonnes(c.kg)} tCO2e${c.complete ? "" : "+"}</b> · ${fmt(c.perGfa)} kgCO2e/m² GFA`;
    slotInfo.total.title = c.complete ? "" : "+ means incomplete: an element has no assembly, or an assembly has a layer with no carbon factor";
}

async function loadCarbon() {
    try {
        const { adb, fdb } = await ensureAssemblyDb();
        Object.assign(carbon, { adb, fdb, calc: assemblyCalculator(adb, fdb), error: null });
    } catch (e) {
        carbon.error = `Could not load the assemblies: ${e.message}`;
        setStatus(carbon.error, true);
    }
    renderConstructions();
    renderSystems(); // the PV group lists carbon factors
    renderReuse();
    renderMetrics();
}

function carbonChanged(change) {
    if (!carbon.calc) return;
    Object.assign(carbon, change);
    carbon.calc = assemblyCalculator(carbon.adb, carbon.fdb);
    renderConstructions();
    renderSystems();
    renderReuse();
    renderMetrics();
}
window.addEventListener("assemblieschange", (e) => carbonChanged({ adb: e.detail }));
window.addEventListener("carbonfactorschange", (e) => carbonChanged({ fdb: e.detail }));

// ---------- UI: heating and cooling systems (left panel, Systems tab) ----------

const SERVICE_LABELS = { heating: "Heating", cooling: "Cooling" };

/** Info lines of the systems form, by service, plus the total. */
let systemInfo = {};

/** A system's efficiency as people quote it: SCOP 3.8, SEER 4.6, or 86 % for a boiler. */
function efficiencyText(metric, value) {
    if (metric === "Seasonal efficiency") return `${fmt(value * 100)} %`;
    if (metric === "SCOP" || metric === "SEER") return `${metric} ${fmt(value, 2)}`;
    return "";
}

/** Delivered energy of a building, or null without metrics, systems data or the site's climate. `baseline`: new build (reuse). */
function deliveredOf(b, h = heatLossOf(b), { baseline = false } = {}) {
    return h && hvac.db ? deliveredEnergy(demandOf(b, h, { baseline }), b.systems, hvac.db) : null;
}

function renderSystems() {
    const form = $("systems-form");
    form.replaceChildren();
    systemInfo = {};
    const b = selected();
    if (!b) {
        form.innerHTML = `<p class="empty">Select a building in the list or click one in the view.</p>`;
        return;
    }
    if (!hvac.db) {
        form.innerHTML = `<p class="empty">${esc(hvac.error ?? "Loading systems…")}</p>`;
        return;
    }
    for (const service of SERVICES) form.append(systemGroup(b, service));
    form.append(pvGroup(b));
    const total = document.createElement("div");
    total.className = "slot-total";
    systemInfo.total = total;
    const apply = document.createElement("button");
    apply.textContent = "Apply to all buildings";
    apply.title = "Give every building this building's heating and cooling systems, efficiencies and roof PV settings";
    apply.onclick = () => {
        for (const o of state.project.buildings) {
            o.systems = { ...b.systems };
            o.pv = structuredClone(b.pv);
        }
        persist();
        renderMetrics();
        setStatus(`Applied ${b.name}'s systems to all ${state.project.buildings.length} buildings`);
    };
    const actions = document.createElement("div");
    actions.className = "slot-actions";
    actions.append(apply);
    form.append(total, actions);
    updateSystemNumbers();
}

/** One service's group: the system type, an efficiency of the building's own, and where the default comes from. */
function systemGroup(b, service) {
    const group = foldGroup(SERVICE_LABELS[service]);
    const current = b.systems[service];
    const key = `${service}Efficiency`;
    const sel = document.createElement("select");
    sel.add(new Option("— not set —", ""));
    for (const s of hvac.db.all(service)) {
        const eff = efficiencyText(s.metric, s.efficiency);
        sel.add(new Option(eff ? `${s.name} · ${eff}` : s.name, s.id, false, s.id === current));
    }
    if (current && !hvac.db.get(current)) sel.add(new Option(`Missing: ${current}`, current, false, true));
    sel.title = `${SERVICE_LABELS[service]} system; its default seasonal efficiency after each name`;
    sel.onchange = () => {
        b.systems[service] = sel.value || null;
        b.systems[key] = null; // another system's efficiency doesn't carry over
        persist();
        renderSystems();
        renderMetrics();
    };
    const row = document.createElement("div");
    row.className = "slot";
    row.innerHTML = `<label>System</label>`;
    const line = document.createElement("div");
    line.className = "slot-line";
    line.append(sel);
    row.append(line);
    group.append(row);

    const sys = hvac.db.get(current);
    if (sys && sys.carrier !== "none") {
        // Boilers are entered in %, heat pumps and chillers as SCOP or SEER.
        const pct = sys.metric === "Seasonal efficiency";
        const eff = document.createElement("div");
        eff.className = "sys-eff";
        const id = `sys-eff-${service}`;
        eff.innerHTML = `<label for="${id}">${pct ? "Seasonal efficiency (%)" : sys.metric} of this building's product</label>`;
        const inp = Object.assign(document.createElement("input"), {
            type: "number",
            id,
            min: pct ? 10 : 0.5,
            max: pct ? 110 : 15,
            step: pct ? 1 : 0.05,
            placeholder: pct ? fmt(sys.efficiency * 100) : fmt(sys.efficiency, 2),
            title: "Leave empty to use the default; enter a product's declared value to override it",
        });
        const own = b.systems[key];
        if (own > 0) inp.value = pct ? Math.round(own * 1000) / 10 : own;
        inp.onchange = () => {
            const v = Number(inp.value);
            b.systems[key] = inp.value === "" || !(v > 0) ? null : Math.min(15, pct ? v / 100 : v);
            if (b.systems[key] == null) inp.value = "";
            persist();
            renderMetrics();
        };
        eff.append(inp);
        group.append(eff);
    }
    const sub = document.createElement("div");
    sub.className = "slot-info";
    group.append(sub);
    if (sys) {
        const ref = document.createElement("div");
        ref.className = "sys-ref";
        ref.innerHTML = `<span class="badge">${esc(sys.rating)}</span>${esc(sys.reference)}${sys.note ? ` ${esc(sys.note)}` : ""}`;
        group.append(ref);
    }
    systemInfo[service] = sub;
    return group;
}

/** Roof PV of a building, or null when it's off or there are no metrics or climate yet (see pv.js). */
function pvOf(b) {
    const m = state.built.get(b.id)?.result.metrics;
    const c = siteClimate();
    const site = state.project.site;
    return m && c && b.pv?.enabled ? pvGeneration(b.pv, m.roofPlanes, c, site.latitude, site.north ?? 0) : null;
}

/** Embodied carbon of a building's roof PV (pvCarbon.js), or null without PV or the factor database. */
function pvCarbonOf(b) {
    const pv = pvOf(b);
    return pv && carbon.fdb ? { pv, ...pvCarbon(pv, b.pv.factors, carbon.fdb) } : null;
}

/** Factors that fit a PV item: in its units, and in its category, or of type Solar PV and added by the user. */
function pvFactorOptions(item) {
    const units = itemUnits(item);
    const mine = (f) => (f.source === "browser" || f.source === "custom") && (f.type === "Solar PV" || f.category === item.category);
    return carbon.fdb
        .all()
        .filter((f) => units.includes(f.declared_unit) && (f.category === item.category || mine(f)))
        .sort((a, b) => (a.id === item.defaultFactor ? -1 : b.id === item.defaultFactor ? 1 : a.name.localeCompare(b.name)));
}

/** PV inputs, as % in the form and fractions in b.pv: [key, label, min, max, step, scale, title]. */
const PV_INPUTS = [
    ["usableFraction", "Usable roof (%)", 5, 100, 5, 100, `Share of each roof plane free for panels (setbacks, plant, access). Empty: ${USABLE_FRACTION.flat * 100} % of a flat roof, ${USABLE_FRACTION.pitched * 100} % of a pitched one, an assumption`],
    ["flatTilt", "Panel tilt on a flat roof (°)", 0, 60, 1, 1, "Racked panels on a flat roof face the equator at this tilt; 0 lays them flat"],
    ["gcr", "Row coverage on a flat roof (%)", 10, 100, 5, 100, "Panel area ÷ usable area for tilted rows, which need gaps so they don't shade each other"],
    ["efficiency", "Module efficiency (%)", 5, 50, 0.5, 100, "kWp per m² of panel ÷ 1 kW/m²: about 20 % for current crystalline silicon"],
    ["losses", "System losses (%)", 0, 50, 1, 100, "Soiling, shading, mismatch, wiring, connections, degradation, nameplate and availability: PVWatts' default is 14 %. The inverter (96 %) and temperature are counted apart"],
];

/** The roof PV group of the Systems tab: on or off, which planes, and the main assumptions. */
function pvGroup(b) {
    const group = foldGroup("Roof PV");
    const on = document.createElement("label");
    on.className = "pv-on";
    const box = Object.assign(document.createElement("input"), { type: "checkbox", checked: b.pv.enabled });
    box.onchange = () => {
        b.pv.enabled = box.checked;
        persist();
        renderSystems();
        renderMetrics();
    };
    on.append(box, " PV panels on this building's roof");
    group.append(on);
    if (b.pv.enabled) {
        const planes = document.createElement("div");
        planes.className = "sys-eff";
        const sel = document.createElement("select");
        sel.id = "pv-planes";
        for (const [k, label] of Object.entries(PV_PLANES)) sel.add(new Option(label, k, false, k === b.pv.planes));
        sel.title = "Planes facing away from the equator (north in the northern hemisphere, south in the southern) get little sun";
        sel.onchange = () => {
            b.pv.planes = sel.value;
            persist();
            renderMetrics();
        };
        planes.innerHTML = `<label for="pv-planes">Roof planes</label>`;
        planes.append(sel);
        planes.classList.add("pv-planes");
        group.append(planes);
        for (const [key, label, min, max, step, k, title] of PV_INPUTS) {
            const row = document.createElement("div");
            row.className = "sys-eff";
            const id = `pv-${key}`;
            row.innerHTML = `<label for="${id}">${label}</label>`;
            const inp = Object.assign(document.createElement("input"), { type: "number", id, min, max, step, title });
            if (key === "usableFraction") {
                inp.placeholder = `${USABLE_FRACTION.flat * 100}/${USABLE_FRACTION.pitched * 100}`;
                if (b.pv.usableFraction != null) inp.value = Math.round(b.pv.usableFraction * 1000) / 10;
            } else inp.value = Math.round(b.pv[key] * k * 100) / 100;
            inp.onchange = () => {
                const v = Number(inp.value);
                if (inp.value === "" || !Number.isFinite(v)) {
                    if (key === "usableFraction") b.pv.usableFraction = null;
                    else inp.value = Math.round(b.pv[key] * k * 100) / 100;
                } else b.pv[key] = Math.min(max, Math.max(min, v)) / k;
                persist();
                renderMetrics();
            };
            row.append(inp);
            group.append(row);
        }
        // A carbon factor per PV item, for the PV's embodied carbon (Embodied tab).
        if (carbon.fdb) {
            const head = document.createElement("div");
            head.className = "pv-factors-head";
            head.textContent = "Embodied carbon factors";
            head.title = "Add an EPD of the actual product in Carbon factors (type Solar PV), then choose it here";
            group.append(head);
            for (const item of PV_ITEMS) {
                const row = document.createElement("div");
                row.className = "sys-eff pv-planes pv-factor";
                const id = `pv-factor-${item.key}`;
                row.innerHTML = `<label for="${id}" title="${esc(item.note)}">${esc(item.label)}</label>`;
                const sel = document.createElement("select");
                sel.id = id;
                const current = b.pv.factors[item.key];
                for (const f of pvFactorOptions(item)) {
                    const v = f.id === item.defaultFactor ? "" : f.id;
                    sel.add(new Option(`${f.name} · ${fmt(f.gwp.per_unit.default, 1)} kg/${UNIT_LABELS[f.declared_unit] ?? f.declared_unit}`, v, false, (current ?? "") === v));
                }
                if (current && !carbon.fdb.get(current)) sel.add(new Option(`Missing: ${current}`, current, false, true));
                sel.title = `${item.note}. Factors of type Solar PV, or added in Carbon factors, declared per ${itemUnits(item).map((u) => UNIT_LABELS[u] ?? u).join(" or ")}`;
                sel.onchange = () => {
                    b.pv.factors[item.key] = sel.value || null;
                    persist();
                    renderMetrics();
                };
                row.append(sel);
                group.append(row);
            }
        }
    }
    const sub = document.createElement("div");
    sub.className = "slot-info pv-info";
    group.append(sub);
    systemInfo.pv = sub;
    return group;
}

/** Demand ÷ efficiency = delivered energy under each system; updated in place so dragged sliders keep working. */
function updateSystemNumbers() {
    const b = selected();
    if (!b || !systemInfo.total) return;
    const d = deliveredOf(b);
    const h = heatLossOf(b);
    for (const service of SERVICES) {
        const sub = systemInfo[service];
        if (!sub) continue;
        const u = d?.byEndUse[service];
        sub.classList.toggle("missing", !!u && !u.system && u.demand > 0);
        if (!h) sub.textContent = "";
        else if (!d) sub.textContent = `Needs the site's climate (Site tab) for the ${service} demand.`;
        else if (u.missing) sub.textContent = "This system no longer exists: choose another.";
        else if (!u.system) sub.textContent = u.demand > 0 ? `${energyText(u.demand)}/yr of ${service} demand not counted yet: choose a system.` : `No ${service} demand.`;
        else if (u.system.carrier === "none") sub.textContent = `Not ${service === "heating" ? "heated" : "cooled"}: ${energyText(u.demand)}/yr of demand left unmet.`;
        else sub.textContent = `${energyText(u.demand)}/yr demand ÷ ${fmt(u.overall, 2)} = ${energyText(u.annual)}/yr ${CARRIERS[u.carrier].label.toLowerCase()}`;
    }
    if (systemInfo.pv) {
        const pv = pvOf(b);
        if (!b.pv.enabled) systemInfo.pv.textContent = "Off. Turn it on to count the electricity the roof can make.";
        else if (!h || !siteClimate()) systemInfo.pv.textContent = "Needs the site's climate (Site tab) for the sunshine.";
        else if (!pv?.kWp) systemInfo.pv.textContent = "No roof plane takes panels: try all roof planes.";
        else {
            const skipped = pv.planes.filter((p) => !p.used).length;
            let text = `${fmt(pv.panelArea)} m² of panels · ${fmt(pv.kWp, 1)} kWp · ${energyText(pv.annual)}/yr · ${fmt(pv.specificYield)} kWh/kWp${skipped ? ` · ${skipped} plane${skipped > 1 ? "s" : ""} facing away left out` : ""}`;
            const pc = pvCarbonOf(b);
            if (pc) {
                const rate = headlineRate(siteFactors()?.electricity, state.project.energy.headline);
                const years = pvPayback(pc.kg, pv.annual, rate);
                text += `\nEmbodied ${tonnes(pc.kg)} tCO2e${pc.complete ? "" : "+"} (A1–A3)${years != null ? ` · carbon payback about ${fmt(years, years < 10 ? 1 : 0)} years at the grid factor, indicative` : ""}`;
            }
            systemInfo.pv.textContent = text;
            systemInfo.pv.title = "Payback: embodied carbon ÷ (yearly generation × the site's grid factor). Indicative: the grid will get cleaner, and replacements are not counted.";
        }
    }
    if (!d) {
        systemInfo.total.innerHTML = h ? `<span class="empty">Delivered energy needs the site's climate.</span>` : "";
        return;
    }
    const ok = d.complete && h.complete;
    systemInfo.total.innerHTML = `<b>${energyText(d.annual)}/yr${ok ? "" : "+"}</b> delivered · ${fmt(h.gfa ? d.annual / h.gfa : 0)} kWh/m² GFA`;
    systemInfo.total.title = ok ? "" : "+ means incomplete: a service with demand has no system, or an envelope element has no U-value";
}

/** Emission factors at the site (data/energy/ and the project's overrides), or null until the data has loaded. */
function siteFactors() {
    return energyData.db ? factorsForSite(state.project.site, energyData.db, state.project.energy.factors) : null;
}

async function loadEnergyFactors() {
    try {
        energyData.db = await loadEnergyDb();
    } catch (e) {
        energyData.error = `Could not load the emission factors: ${e.message}`;
        setStatus(energyData.error, true);
    }
    renderEnergy();
}

async function loadHvac() {
    try {
        hvac.db = await loadSystemDb();
    } catch (e) {
        hvac.error = `Could not load the heating and cooling systems: ${e.message}`;
        setStatus(hvac.error, true);
    }
    renderSystems();
    renderMetrics();
}

function renderWarnings() {
    const box = $("building-warnings");
    box.replaceChildren();
    const b = selected();
    const r = b && state.built.get(b.id)?.result;
    for (const w of r ? [...r.warnings, ...(r.metrics.windowLayout?.warnings ?? [])] : []) {
        const p = document.createElement("div");
        p.className = "warning";
        p.textContent = w;
        box.append(p);
    }
}

/** Highlights whichever of angle / height currently defines the roof. */
function markRoofDriver(b) {
    for (const def of BUILDING_PARAMS) {
        if (def.drives) formRows[def.key]?.classList.toggle("driver", b.roofSetBy === def.drives);
    }
}

function visibilitySignature(b) {
    return BUILDING_PARAMS.map((d) => (d.visible ? +d.visible(b) : 1)).join("");
}

function maybeRefreshForm() {
    const b = selected();
    if (b && $("building-form").dataset.signature !== visibilitySignature(b)) renderBuildingForm();
    if (b && !!slotInfo.podiumWall !== hasPodium(b)) renderConstructions();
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
    renderConstructions();
    renderSystems();
    renderReuse();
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
        [m2(s.windowArea), "Window area"],
        [`${fmt(s.facadeArea ? (s.windowArea / s.facadeArea) * 100 : 0)} %`, "Window-to-wall"],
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
              ["Storeys", fmt(m.floors)],
              [m.roofType === "flat" ? "Height" : "Eave height", `${fmt(m.height, 1)} m`],
              ...(m.roofType === "flat" ? [] : [["Ridge height", `${fmt(m.ridgeHeight, 1)} m`]]),
              ["Footprint", m2(m.footprintArea)],
              ["GFA", m2(m.gfa)],
              ["Volume", `${fmt(m.volume)} m³`],
              ["Façade area", m2(m.facadeArea)],
              ["Window area", `${m2(m.windowArea)} (${fmt(m.wwr * 100)} %)`],
              ["Opaque wall", m2(m.facadeArea - m.windowArea)],
              ["Roof area", m2(m.roofArea)],
              ...(m.roofType === "flat" ? [] : [["Roof volume", `${fmt(m.roofVolume)} m³`]]),
              ["Wall-to-floor", fmt(m.gfa ? m.facadeArea / m.gfa : 0, 2)],
          ]
              .map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`)
              .join("")}</table>`
        : `<p class="empty">Nothing selected.</p>`;

    renderOrientation(m);
    renderCarbon();
    renderThermal();
    updateReuseNumbers();
    renderOptionBar(); // whether the working design still matches the open option
}

/** Embodied tab: the site total, carbon per building, and the selected building's carbon per element, with roof PV. */
function renderCarbon() {
    const box = $("carbon");
    const byBuilding = $("carbon-buildings");
    const byElement = $("carbon-elements");
    if (!carbon.calc) {
        box.innerHTML = `<p class="empty">${esc(carbon.error ?? "Loading assemblies…")}</p>`;
        byBuilding.replaceChildren();
        byElement.replaceChildren();
        return;
    }
    const all = state.project.buildings
        .map((b) => ({ b, c: carbonOf(b), p: pvCarbonOf(b), gfa: state.built.get(b.id)?.result?.metrics.gfa ?? 0 }))
        .filter((x) => x.c);
    const anyPv = all.some((x) => x.p);
    const withPv = anyPv && ui.includePv;
    // A building's total: its elements, plus its PV when PV is included.
    const total = (x) => x.c.kg + (withPv && x.p ? x.p.kg : 0);
    const done = (x) => x.c.complete && (!withPv || !x.p || x.p.complete);
    const kgBuildings = all.reduce((s, x) => s + x.c.kg, 0);
    const kgPv = all.reduce((s, x) => s + (x.p?.kg ?? 0), 0);
    const kg = kgBuildings + (withPv ? kgPv : 0);
    const gfa = results().reduce((s, r) => s + r.metrics.gfa, 0);
    const plus = (complete) => (complete ? "" : `<span class="as-plus">+</span>`);
    const siteComplete = all.every(done);
    const buildingsComplete = all.every((x) => x.c.complete);
    const pvComplete = all.every((x) => !x.p || x.p.complete);
    const perGfa = (v) => fmt(gfa ? v / gfa : 0);
    let html = `<div class="kpis">
        <div class="kpi"><div class="v">${tonnes(kg)}${plus(siteComplete)}</div><div class="l">tCO2e, all buildings${anyPv ? (withPv ? " with PV" : " without PV") : ""}</div></div>
        <div class="kpi"><div class="v">${perGfa(kg)}${plus(siteComplete)}</div><div class="l">kgCO2e/m² GFA${anyPv ? (withPv ? " with PV" : " without PV") : ""}</div></div>`;
    if (anyPv)
        html += `<div class="kpi" title="PV modules, mounting and inverters of every building with PV"><div class="v">${tonnes(kgPv)}${plus(pvComplete)}</div><div class="l">tCO2e, roof PV</div></div>
        <div class="kpi"><div class="v">${withPv ? perGfa(kgBuildings) + plus(buildingsComplete) : perGfa(kgBuildings + kgPv) + plus(buildingsComplete && pvComplete)}</div><div class="l">kgCO2e/m² GFA ${withPv ? "without" : "with"} PV</div></div>`;
    html += `</div>`;
    if (anyPv) html += `<label class="op-headline" title="Count the roof PV (modules, mounting, inverters) in the totals and the bars"><input type="checkbox" id="carbon-include-pv"${ui.includePv ? " checked" : ""}> Include PV in the totals</label>`;
    if (!buildingsComplete) html += `<p class="note"><span class="as-plus">+</span> incomplete: choose an assembly for every element on the <a href="#" data-tab-link="constructions">Constructions</a> tab.</p>`;
    if (withPv && !pvComplete) html += `<p class="note"><span class="as-plus">+</span> incomplete: a PV item has no usable carbon factor. Choose one in the Roof PV group of the <a href="#" data-tab-link="systems">Systems</a> tab.</p>`;
    if (anyPv) html += `<p class="note">Roof PV uses estimates (an EPD for modules, IEA PVPS inventories for mounting and inverters). Replacements over the building's life are not counted here.</p>`;
    const reused = state.project.buildings.filter(isExisting);
    if (reused.length)
        html += `<p class="note">${reused.length === 1 ? `${esc(reused[0].name)} is an existing building` : `${reused.length} buildings are existing`}: kept elements count no A1–A3, only upgrades and replaced parts. Demolition is in A5 on the Life cycle tab; the saving against new build is in the <a href="#" data-open="reuse">Reuse</a> window.</p>`;
    box.innerHTML = html;
    const inc = $("carbon-include-pv");
    if (inc)
        inc.onchange = () => {
            ui.includePv = inc.checked;
            saveUi();
            renderCarbon();
            renderLifecycle();
        };

    if (all.length) {
        const max = Math.max(...all.map(total), 1);
        const legend = withPv ? `<div class="th-legend"><span><i style="background:var(--accent)"></i>Building elements</span><span><i style="background:var(--pv-gen)"></i>Roof PV</span></div>` : "";
        byBuilding.innerHTML =
            all
                .sort((a, b) => total(b) - total(a))
                .map((x) => {
                    const { b, c, p } = x;
                    const pvKg = withPv && p ? p.kg : 0;
                    const tip = pvKg ? ` title="${esc(`${b.name}: building elements ${tonnes(c.kg)} t, roof PV ${tonnes(pvKg)} t`)}"` : "";
                    return `<div class="bar-row"${tip}><div class="top"><span>${esc(b.name)}</span><span>${tonnes(total(x))} t${plus(done(x))} · ${fmt(x.gfa ? total(x) / x.gfa : 0)} kg/m²</span></div>
                <div class="bar bar-split"><div style="width:${(c.kg / max) * 100}%;background:var(--accent)"></div>${pvKg ? `<div style="width:${(pvKg / max) * 100}%;background:var(--pv-gen)"></div>` : ""}</div></div>`;
                })
                .join("") + legend;
    } else byBuilding.innerHTML = `<p class="empty">No buildings yet.</p>`;

    const sel = selected();
    const one = sel && all.find((x) => x.b === sel);
    if (one) {
        const { c, p, gfa: gfaOne } = one;
        const rows = c.rows
            .filter((r) => r.slot.part !== "podium" || hasPodium(sel))
            .map((r) => {
                const notSet = r.kg == null && r.area >= 0.01;
                return `<tr${notSet ? ` class="unset"` : ""} title="${esc(r.assembly?.name ?? (r.missing ? "Assembly not found" : "No assembly chosen"))}">
                    <td>${esc(r.slot.label)}${r.reuse && !r.reuse.skipped ? ` <span class="reuse-tag" title="Existing element (Reuse window)">${esc(ACTIONS[r.reuse.action].toLowerCase())}</span>` : ""}</td><td>${fmt(r.area)}</td>
                    <td>${r.kg == null ? "–" : fmt(r.perM2)}</td><td>${r.kg == null ? (r.slot.optional && !r.id ? "not set" : "–") : tonnes(r.kg)}${plus(r.complete !== false)}</td></tr>`;
            })
            .join("");
        let pvRows = "";
        if (p) {
            const unit = (u) => UNIT_LABELS[u] ?? u;
            pvRows =
                `<tr class="subtotal"><td>Building elements</td><td></td><td>${fmt(c.perGfa)}</td><td>${tonnes(c.kg)}${plus(c.complete)}</td></tr>
                <tr class="group"><td colspan="4">Roof PV${withPv ? "" : " (not in the total)"}</td></tr>` +
                p.rows
                    .filter((r) => r.quantity > 1e-9)
                    .map((r) => {
                        const bad = r.kg == null;
                        const title = bad ? `${r.factorId}: ${r.problem}` : `${r.factor.name}${r.overridden ? "" : " (default)"} · ${r.item.serviceLife}-year service life`;
                        // Quantities not in m² name their unit in the label: "Inverters, kW".
                        const label = r.unit === "m2" ? r.item.label : `${r.item.label}, ${unit(r.unit)}`;
                        return `<tr${bad ? ` class="unset"` : ""} title="${esc(title)}"><td>${esc(label)}</td><td>${fmt(r.quantity, r.unit === "m2" ? 0 : 1)}</td>
                            <td>${bad ? "–" : fmt(r.perUnit)}</td><td>${bad ? "–" : tonnes(r.kg)}${plus(!bad)}</td></tr>`;
                    })
                    .join("") +
                `<tr class="subtotal"><td>Roof PV</td><td></td><td>${fmt(gfaOne ? p.kg / gfaOne : 0)}</td><td>${tonnes(p.kg)}${plus(p.complete)}</td></tr>`;
        }
        const kgOne = c.kg + (withPv && p ? p.kg : 0);
        byElement.innerHTML = `<table class="metrics grid carbon-table"><tr><th>${esc(sel.name)}</th><th>m²</th><th>kg/m²</th><th>t</th></tr>${rows}${pvRows}
            <tr class="total"><td>Total${p ? (withPv ? " with PV" : " without PV") : ""}</td><td></td><td>${fmt(gfaOne ? kgOne / gfaOne : 0)}</td><td>${tonnes(kgOne)}${plus(done(one))}</td></tr></table>
            <p class="note">kg/m² of each element's own area (PV: per m² of panel, or per kW where the row says kW); subtotal and total rows are per m² GFA.</p>`;
    } else byElement.innerHTML = `<p class="empty">Select a building in the list or click one in the view.</p>`;
    bindTabLinks("#carbon");
}

// ---------- UI: whole-life carbon (right panel, Life cycle tab) ----------

const lifecycleData = { db: null, error: null };

async function loadLifecycle() {
    try {
        lifecycleData.db = await loadLifecycleDb();
    } catch (e) {
        lifecycleData.error = `Could not load the life cycle defaults: ${e.message}`;
        setStatus(lifecycleData.error, true);
    }
    renderLifecycle();
}

/**
 * A building's inputs for lifeCycle(): its parts (each layer of each element over its area,
 * window frames, and the PV items when PV is included on the Embodied tab), its operational
 * carbon per year (as on the Energy tab), and its PV export credit per year. Null without metrics.
 */
function lifeInputs(b, { baseline = false } = {}) {
    const db = lifecycleData.db;
    const m = state.built.get(b.id)?.result?.metrics;
    if (!db || !m || !carbon.calc) return null;
    // An existing building: its reuse scheme, or with `baseline` the same massing built new after demolition.
    const rc = reuseOf(b);
    const c = baseline || !rc ? buildingCarbon(b, m, carbon.calc) : rc;
    const components = [];
    const partsOf = (id, area, group, extra = {}) => {
        const x = id ? carbon.calc(id) : null;
        if (!x?.result) return components.push({ group, name: group, kg: null, mass: null, complete: false });
        for (const p of assemblyParts(x.assembly, x.result, db, carbon.fdb)) {
            const kg = p.kg == null ? null : p.kg * area;
            const part = { ...p, group, kg, mass: p.mass == null ? null : p.mass * area };
            // A kept existing part: no A1–A3 now; replaced as new at the end of its remaining life.
            components.push(extra.retained ? { ...part, retained: true, kgNew: kg, kg: 0, age: extra.age } : part);
        }
    };
    for (const r of c.rows) {
        if (r.reuse && !r.reuse.skipped) {
            const R = r.reuse;
            if (R.replaced >= 0.01) partsOf(r.id, R.replaced, r.slot.label);
            if (R.retained >= 0.01) {
                partsOf(R.existing, R.retained, r.slot.label, { retained: true, age: b.reuse.age });
                if (R.action === "upgrade") partsOf(R.upgrade, R.retained, r.slot.label);
            }
            continue;
        }
        if (r.area < 0.01 || (r.slot.optional && !r.id)) continue; // unset partitions aren't counted
        const res = r.id ? carbon.calc(r.id)?.result : null;
        if (!res) {
            components.push({ group: r.slot.label, name: r.slot.label, kg: null, mass: null, complete: false });
            continue;
        }
        for (const p of assemblyParts(r.assembly, res, db, carbon.fdb))
            components.push({ ...p, group: r.slot.label, kg: p.kg == null ? null : p.kg * r.area, mass: p.mass == null ? null : p.mass * r.area });
    }
    const pc = ui.includePv ? pvCarbonOf(b) : null;
    for (const row of pc?.rows ?? []) {
        if (!(row.quantity > 1e-9)) continue;
        const f = row.factor;
        const w = wasteRule(db, { names: [row.item.label, f?.name], fam: "other", type: f?.type });
        components.push({
            group: "Roof PV",
            name: row.item.label,
            kg: row.kg,
            mass: row.kg != null && f?.mass_per_unit != null ? row.quantity * f.mass_per_unit : null,
            life: row.item.serviceLife,
            lifeRow: row.item.serviceLifeSource,
            wasteRate: w.rate,
            wasteRow: w.row,
            a4: transportFactor(db, f).perKg,
            complete: row.complete,
        });
    }
    // Operational carbon and the export credit, as on the Energy tab (the baseline with new-build U-values).
    const h = heatLossOf(b, { baseline });
    const d = deliveredOf(b, h, { baseline });
    const pv = pvOf(b);
    const net = pv && d ? netOfPv(d, pv.monthly) : d;
    const factors = siteFactors();
    const oc = net && factors ? operationalCarbon(net, factors, { headline: state.project.energy.headline }) : null;
    return {
        name: b.name,
        id: b.id,
        gfa: m.gfa,
        components,
        operational: oc ? { kgPerYear: oc.kg, complete: oc.complete && !!h?.complete } : null,
        exportCredit: net?.pv ? exportCredit(net.pv.exportAnnual) : null,
        // Demolition before the works (A5.1): the parts removed, or for the baseline the whole existing part.
        demolition: rc ? (baseline ? rc.baseline.demolition : rc.demolition) : null,
    };
}

/** Whole-life carbon of every building with the project's settings, or null before the data loads. */
function siteLifeCycle() {
    if (!lifecycleData.db || !carbon.calc) return null;
    const buildings = state.project.buildings.map(lifeInputs).filter(Boolean);
    const lc = state.project.lifecycle;
    return lifeCycle({ buildings, period: lc.period, modules: lc.modules, siteActivities: lc.siteActivities, db: lifecycleData.db });
}

const LC_MODULE_LABELS = { A4: "A4 transport", A5: "A5 construction", B4: "B4 replacement", B6: "B6 operational energy", C: "C1–C4 end of life", D: "D PV export credit (apart)" };

function renderLifecycle() {
    const box = $("lifecycle");
    if (!box) return;
    const ids = ["lc-stages", "lc-time", "lc-building", "lc-method"];
    if (!lifecycleData.db || !carbon.calc) {
        box.innerHTML = `<p class="empty">${esc(lifecycleData.error ?? carbon.error ?? "Loading…")}</p>`;
        for (const id of ids) $(id).replaceChildren();
        return;
    }
    const lc = state.project.lifecycle;
    const r = siteLifeCycle();
    const plus = (ok) => (ok ? "" : `<span class="as-plus">+</span>`);
    const kpi = (v, unit, l, title = "") => `<div class="kpi" title="${esc(title)}"><div class="v">${v}${unit ? ` <span class="u">${unit}</span>` : ""}</div><div class="l">${l}</div></div>`;
    const [tv, tu] = carbonPair(r.total);
    const upfront = r.stages.A1A3 + r.stages.A4 + r.stages.A5;

    // Settings, KPIs and notes.
    let html = `<div class="lc-settings">
        <label title="Reference study period: how many years the building is assessed over">Study period <input type="number" id="lc-period" min="1" max="200" step="1" value="${lc.period}"> years</label>
        <div class="lc-modules">${OPTIONAL.map((k) => `<label><input type="checkbox" data-lc-module="${k}"${lc.modules[k] ? " checked" : ""}> ${LC_MODULE_LABELS[k]}</label>`).join("")}</div>
        <label title="Plant, site offices and other site energy, per m² GFA. RICS 2017 gives 1,400 kgCO2e per £100,000 of project value; 0 leaves it out">A5 site activities <input type="number" id="lc-site" min="0" step="any" value="${lc.siteActivities}"> kgCO2e/m² GFA</label>
    </div>
    <div class="kpis">
        ${kpi(tv + plus(r.complete), tu, `Whole life, ${lc.period} years`, "Every stage counted but module D")}
        ${kpi(fmt(r.perGfa) + plus(r.complete), "", "kgCO2e/m² GFA")}
        ${kpi(r.total ? fmt(r.upfrontShare * 100) + " %" : "–", "", "Upfront (A1–A5)", `${carbonText(upfront)} before the building is used`)}
        ${kpi(r.crossover != null ? `Year ${r.crossover}` : lc.modules.B6 ? "Never" : "–", "", "Operational passes embodied", "The first year when the operational carbon so far reaches the embodied carbon so far (A1–A5 and replacements)")}
    </div>`;
    if (!r.complete)
        html += `<p class="note"><span class="as-plus">+</span> incomplete: an element has no assembly or a part has no carbon factor or mass (<a href="#" data-tab-link="constructions">Constructions</a>), or operational carbon is missing (<a href="#" data-right-tab-link="energy">Energy</a> tab).</p>`;
    if (lc.modules.D && r.stages.D) html += `<p class="note">Module D, apart and not in the total: ${carbonText(-r.stages.D)} of grid carbon the exported PV may avoid over ${lc.period} years.</p>`;
    if (lc.modules.A5 && !lc.siteActivities) html += `<p class="note">A5 counts site waste only: enter a rate for site activities to add them.</p>`;
    html += `<p class="note">Grid factors stay at today's values for all ${lc.period} years: the data has no projections yet, so B6 is likely overstated as grids get cleaner.</p>`;
    box.innerHTML = html;
    $("lc-period").onchange = (e) => {
        lc.period = normaliseLifecycle({ ...lc, period: Number(e.target.value) }).period;
        persist();
        renderLifecycle();
    };
    $("lc-site").onchange = (e) => {
        lc.siteActivities = normaliseLifecycle({ ...lc, siteActivities: Number(e.target.value) }).siteActivities;
        persist();
        renderLifecycle();
    };
    for (const cb of box.querySelectorAll("[data-lc-module]"))
        cb.onchange = () => {
            lc.modules[cb.dataset.lcModule] = cb.checked;
            persist();
            renderLifecycle();
        };

    if (!r.byBuilding.length) {
        for (const id of ids.slice(0, 3)) $(id).innerHTML = `<p class="empty">No buildings yet.</p>`;
    } else {
        $("lc-stages").innerHTML = stageChart(r) + `<p class="note">tCO2e over ${lc.period} years by EN 15978 module. Hover a segment for its value.</p>`;
        $("lc-time").innerHTML = timelineChart(r) + `<p class="note">All buildings, cumulative: the upfront carbon at year 0, replacements as steps, operational energy as a slope and the end of life in the last year.</p>`;
        $("lc-building").innerHTML = lifecycleTable(r);
    }
    $("lc-method").innerHTML = lifecycleMethod();
    bindTabLinks(".for-lifecycle");
    renderReuseResults(); // the reuse comparison needs the same life cycle results
    renderCompare(); // and so does the comparison of options
}

/** Horizontal stacked bars by stage: all buildings, then each building; module D hatched, left of zero. */
function stageChart(r) {
    const rows = [{ name: "All buildings", stages: r.stages, total: r.total, complete: r.complete }, ...(r.byBuilding.length > 1 ? [...r.byBuilding].sort((a, b) => b.total - a.total) : [])];
    const W = 260, rowH = 34, top = 4;
    const maxPos = Math.max(1, ...rows.map((x) => x.total));
    const maxNeg = Math.max(0, ...rows.map((x) => -x.stages.D));
    const scale = (W - 2) / (maxPos + maxNeg);
    const zero = 1 + maxNeg * scale;
    const H = top + rows.length * rowH;
    let svg = `<svg class="lc-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Whole-life carbon by stage">
        <defs><pattern id="lc-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="4" height="4" fill="#fff"/><line x1="0" y1="0" x2="0" y2="4" stroke="#6b7480" stroke-width="1.5"/></pattern></defs>`;
    rows.forEach((x, i) => {
        const y = top + i * rowH;
        svg += `<text x="0" y="${y + 10}" class="lc-name">${esc(x.name)}</text><text x="${W}" y="${y + 10}" text-anchor="end" class="lc-val">${tonnes(x.total)} t${x.complete ? "" : "+"}</text>`;
        let at = zero;
        const segs = STAGES.filter((s) => x.stages[s.key] > 1e-6);
        segs.forEach((s, j) => {
            const w = x.stages[s.key] * scale;
            const gap = j < segs.length - 1 && w > 3 ? 1.5 : 0;
            svg += `<rect x="${at}" y="${y + 15}" width="${Math.max(0.5, w - gap)}" height="10" fill="${s.color}"><title>${esc(`${s.label} ${s.name}: ${carbonText(x.stages[s.key])} (${fmt((x.stages[s.key] / x.total) * 100)} %)`)}</title></rect>`;
            at += w;
        });
        if (x.stages.D < -1e-6) {
            const w = -x.stages.D * scale;
            svg += `<rect x="${zero - w}" y="${y + 15}" width="${w - 1}" height="10" fill="url(#lc-hatch)" stroke="#6b7480" stroke-width="0.8"><title>${esc(`D ${MODULE_D.name}: −${carbonText(-x.stages.D)}, not in the total`)}</title></rect>`;
        }
    });
    if (maxNeg) svg += `<line x1="${zero}" x2="${zero}" y1="${top + 12}" y2="${H}" class="lc-zero"/>`;
    svg += `</svg>`;
    const used = STAGES.filter((s) => r.stages[s.key] > 1e-6);
    return (
        svg +
        `<div class="th-legend lc-legend">${used.map((s) => `<span title="${esc(s.name)}"><i style="background:${s.color}"></i>${s.label}</span>`).join("")}${r.stages.D < -1e-6 ? `<span title="${esc(MODULE_D.name)}"><i class="lc-hatch"></i>D, apart</span>` : ""}</div>`
    );
}

/** Cumulative carbon over the study period, stacked by stage, with the crossover year marked. */
function timelineChart(r) {
    const t = r.timeline;
    const period = r.period;
    const W = 260, H = 150, left = 34, bottom = 18, top = 8, right = 4;
    const max = Math.max(1, t.at(-1).total);
    const k = 1000; // tonnes
    const step = niceStep(max / k / 4);
    const ticks = [];
    for (let v = 0; v <= max / k + 1e-9; v += step) ticks.push(v);
    const scaleMax = Math.max(max / k, ticks.at(-1));
    const x = (year) => left + ((W - left - right) * year) / period;
    const y = (kg) => top + (H - top - bottom) * (1 - kg / k / scaleMax);
    let svg = `<svg class="lc-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative whole-life carbon over the study period">`;
    for (const v of ticks) svg += `<line class="axis" x1="${left}" x2="${W - right}" y1="${y(v * k)}" y2="${y(v * k)}"/><text x="${left - 4}" y="${y(v * k) + 3}" text-anchor="end">${fmt(v, step < 1 ? 1 : 0)}</text>`;
    const xStep = period > 80 ? 20 : period > 30 ? 10 : 5;
    for (let year = 0; year <= period; year += xStep) svg += `<text x="${x(year)}" y="${H - 5}" text-anchor="middle">${year}</text>`;
    // Stacked areas: each stage between the sum of the stages below it and that sum plus itself.
    const base = new Float64Array(t.length);
    for (const s of STAGES) {
        if (!(t.at(-1).byStage[s.key] > 1e-6)) continue;
        const upper = t.map((p, i) => base[i] + p.byStage[s.key]);
        const pts = t.map((p, i) => `${x(p.year).toFixed(1)},${y(upper[i]).toFixed(1)}`).concat([...t].reverse().map((p) => `${x(p.year).toFixed(1)},${y(base[p.year]).toFixed(1)}`));
        svg += `<polygon points="${pts.join(" ")}" fill="${s.color}" fill-opacity="0.85"><title>${esc(`${s.label} ${s.name}: ${carbonText(t.at(-1).byStage[s.key])} by year ${period}`)}</title></polygon>`;
        upper.forEach((v, i) => (base[i] = v));
    }
    svg += `<polyline points="${t.map((p) => `${x(p.year).toFixed(1)},${y(p.total).toFixed(1)}`).join(" ")}" fill="none" stroke="#1d2228" stroke-width="1.5"/>`;
    if (r.crossover != null) svg += `<line class="lc-cross" x1="${x(r.crossover)}" x2="${x(r.crossover)}" y1="${top}" y2="${H - bottom}"/><text x="${x(r.crossover) + 3}" y="${top + 8}" class="lc-name">B6 passes embodied, year ${r.crossover}</text>`;
    // Hover bands: one per year with that year's values.
    const bw = (W - left - right) / period;
    for (const p of t) {
        const parts = STAGES.filter((s) => p.byStage[s.key] > 1e-6).map((s) => `${s.label} ${tonnes(p.byStage[s.key])}`);
        svg += `<rect class="lc-hover" x="${x(p.year) - bw / 2}" y="${top}" width="${bw}" height="${H - top - bottom}"><title>${esc(`Year ${p.year}: ${tonnes(p.total)} tCO2e\n${parts.join(" · ")}`)}</title></rect>`;
    }
    svg += `</svg>`;
    const used = STAGES.filter((s) => t.at(-1).byStage[s.key] > 1e-6);
    return svg + `<div class="th-legend lc-legend">${used.map((s) => `<span title="${esc(s.name)}"><i style="background:${s.color}"></i>${s.label}</span>`).join("")}<span>tCO2e, cumulative</span></div>`;
}

/** The selected building by element and stage. */
function lifecycleTable(r) {
    const sel = selected();
    const one = sel && r.byBuilding.find((x) => x.id === sel.id);
    if (!one) return `<p class="empty">Select a building in the list or click one in the view.</p>`;
    const cols = ["A1A3", "A4", "A5", "B4", "C"];
    const head = `<tr><th>${esc(sel.name)}, t</th>${cols.map((k) => `<th>${STAGES.find((s) => s.key === k).label}</th>`).join("")}<th>Total</th></tr>`;
    const cell = (v = 0) => `<td>${Math.abs(v) < 0.05 ? "–" : tonnes(v)}</td>`;
    const row = (label, s, complete = true, cls = "") => `<tr${cls ? ` class="${cls}"` : ""}><td>${esc(label)}</td>${cols.map((k) => cell(s[k])).join("")}<td>${!complete && stageTotal(s) < 0.05 ? "not set" : tonnes(stageTotal(s)) + (complete ? "" : "+")}</td></tr>`;
    let html = `<table class="metrics grid carbon-table lc-table">${head}`;
    for (const [group, g] of one.groups) html += row(group, g.stages, g.complete, g.complete ? "" : "unset");
    if (one.siteActivities) html += row("Site activities", { A5: one.siteActivities });
    if (one.c1) html += row("Demolition (C1)", { C: one.c1 });
    html += `<tr><td>Operational energy (B6)</td><td colspan="5"></td><td>${tonnes(one.stages.B6)}</td></tr>`;
    html += `<tr class="total"><td>Total</td>${cols.map((k) => cell(one.stages[k])).join("")}<td>${tonnes(one.total)}${one.complete ? "" : "+"}</td></tr></table>`;
    html += `<p class="note">${fmt(one.perGfa)} kgCO2e/m² GFA over ${r.period} years${one.crossover != null ? ` · operational passes embodied in year ${one.crossover}` : ""}${one.stages.D ? ` · D, apart: −${tonnes(-one.stages.D)} t` : ""}. B4 replaces a part each time it reaches its service life; hover an element on the Constructions tab for its assembly.</p>`;
    return html;
}

function lifecycleMethod() {
    const db = lifecycleData.db;
    const t = db.transport;
    const sc = (k) => `${fmt(perKg(db, t.scenarios[k].km), 3)} kgCO2e/kg`;
    const lives = db.service_lives.rules.map((x) => esc(x.row)).join("; ");
    return `<ul class="th-method">
        <li><b>Whole life = A1–A3 + A4 + A5 + B4 + B6 + C1–C4</b> over the study period (EN 15978 modules; default 60 years, RICS 2017 and IStructE 2022). Module D is reported apart and never added.</li>
        <li><b>A4</b> = mass × transport: ${sc("local")} for in-situ concrete and aggregate (50 km by road), ${sc("national")} for other materials made in the country (300 km), ${sc("global")} for PV (200 km by road, 10,000 km by sea): RICS 2017 Table 7 distances, IStructE 2022 Tables 2.4 and 2.5.</li>
        <li><b>A5</b> = site waste + site activities. Waste factor 1 ÷ (1 − waste rate) − 1 of each material, each wasted kg costing its A1–A3, A4, C2 and C3–C4 (IStructE 2022, Eq. 2.3). Waste rates from IStructE Table 2.6 (WRAP): plasterboard 22.5 %, brick and block 20 %, timber 10 %, concrete and glass 5 %, metals, precast and prefabricated products 1 %; other materials 5 % (an assumption). Site activities: the rate entered per m² GFA.</li>
        <li><b>B4</b> = (ceil(period ÷ life) − 1) replacements × (A1–A3 + A4 + A5 waste + C2 + C3–C4) of the part (IStructE 2022, Eq. 2.6): a 30-year part is replaced once in 60 years and twice in 61. Service lives from RICS 2017 Table 9: ${lives}. Structure and other layers last the study period. A layer's own service life (Assemblies window) wins. PV: modules and mounting 30 years, inverters 15.</li>
        <li><b>B6</b> = the operational carbon of a year on the Energy tab (after self-used PV, with its headline scope) × the study period, at today's factors.</li>
        <li><b>C1</b> = ${fmt(db.end_of_life.c1_kgco2e_per_m2, 1)} kgCO2e/m² GFA (RICS 2017, of GIA); <b>C2</b> = 50 km by road, ${fmt(perKg(db, db.end_of_life.c2_km), 3)} kgCO2e/kg; <b>C3–C4</b> = ${fmt(db.end_of_life.c34_kgco2e_per_kg, 3)} kgCO2e/kg (IStructE 2022, Eqs. 2.7, 2.8, Table 2.7). Biogenic carbon is left out of both A1–A3 and C3–C4, as the factors' values exclude it.</li>
        <li><b>D</b> = the PV export credit of a year × the study period: grid carbon the export may avoid, beyond the building's life cycle.</li>
        <li>The PV counts when it does on the Embodied tab (Include PV). Parts with no mass (a factor without density or mass per unit) leave A4, A5, B4 and C incomplete (+).</li>
        <li>Not included: B1–B3, B5, B7, the carbon of HVAC equipment, and future grid decarbonisation. UK default scenarios are used for every site until local ones are added in data/lifecycle/.</li>
    </ul>`;
}

// ---------- design options (left panel option bar; Compare window from the top bar) ----------

/** True once every database the results need has loaded. */
const resultsReady = () => !!(carbon.calc && lifecycleData.db && hvac.db && energyData.db);

const activeOption = () => state.project.options.find((o) => o.id === state.project.activeOption) ?? null;

/** The working design has changes not saved in an option (the active one, or any when none is active). */
function workingDirty() {
    const p = state.project;
    const a = activeOption();
    return a ? !sameDesign(p, a.design) : !p.options.some((o) => sameDesign(p, o.design));
}

/** What a design's summary depends on now, or null before the libraries load (see options.js). */
function currentBasis(design) {
    if (!carbon.adb || !carbon.fdb) return null;
    return basisOf(design, state.project.site, { assembly: (id) => carbon.adb.get(id), factor: (id) => carbon.fdb.get(id) }, { includePv: ui.includePv });
}

/** Why an option's summary is out of date: an empty list when it is current (or can't be judged yet). */
function staleOf(o) {
    const basis = currentBasis(o.design);
    return basis ? staleReasons(o.summary, basis) : o.summary ? [] : ["not calculated"];
}

/** The comparison numbers of the working design, from the results on the other tabs. */
function summariseWorking() {
    const p = state.project;
    const s = siteMetrics(p, results());
    const climate = siteClimate();
    const factors = siteFactors();
    const withPv = ui.includePv;
    const rows = p.buildings.map((b) => {
        const h = heatLossOf(b);
        const d = h ? deliveredOf(b, h) : null;
        const pv = pvOf(b);
        return { b, c: carbonOf(b), pc: pvCarbonOf(b), h, d, pv, net: pv && d ? netOfPv(d, pv.monthly) : d };
    });
    const sum = (f) => rows.reduce((t, x) => t + (f(x) ?? 0), 0);
    const H = sum((x) => x.h?.H);
    const thermalComplete = rows.every((x) => x.h?.complete);
    const dem = climate ? sumDemands(rows.map((x) => (x.h ? demandOf(x.b, x.h) : null))) : null;
    const site = sumDelivered(rows.map((x) => x.d));
    let operational = 0;
    let opComplete = !!factors && rows.every((x) => x.net);
    for (const x of rows) {
        const oc = x.net && factors ? operationalCarbon(x.net, factors, { headline: p.energy.headline }) : null;
        if (oc) {
            operational += oc.kg;
            if (!oc.complete) opComplete = false;
        }
    }
    const lc = siteLifeCycle();
    const kgElements = sum((x) => x.c?.kg);
    const kgPv = sum((x) => x.pc?.kg);
    return {
        basis: currentBasis(snapshot(p)),
        calculated: new Date().toISOString(),
        buildings: p.buildings.length,
        area: { gfa: s.gfa, far: s.far, coverage: s.coverage, height: s.height, footprint: s.footprintArea },
        embodied: { kg: kgElements + (withPv ? kgPv : 0), elements: kgElements, pv: kgPv, includesPv: withPv, complete: rows.every((x) => x.c?.complete && (!withPv || !x.pc || x.pc.complete)) },
        thermal: dem ? { H, heating: dem.heating, cooling: dem.cooling, complete: thermalComplete } : null,
        energy: site
            ? { delivered: site.annual, pv: sum((x) => x.pv?.annual), operational: factors ? operational : null, complete: site.complete && thermalComplete, operationalComplete: opComplete && site.complete && thermalComplete }
            : null,
        lifecycle: lc ? { period: lc.period, stages: { ...lc.stages }, total: lc.total, complete: lc.complete } : null,
    };
}

/** Geometry of a project's buildings without drawing them: id → { result, arena }. Dispose the arenas after. */
function buildHeadless(project) {
    const built = new Map();
    for (const b of project.buildings) {
        const arena = new Arena();
        try {
            const result = generateBuilding(b, arena);
            applyWindows(b, result.metrics, project.site.north ?? 0);
            built.set(b.id, { result, arena });
        } catch {
            arena.dispose();
        }
    }
    return built;
}

/** The summary of a design other than the working one: its geometry built, summarised, and freed. */
function summariseDesign(design) {
    const working = state.project;
    const built = state.built;
    const temp = applyDesign(working, design);
    const tempBuilt = buildHeadless(temp);
    state.project = temp;
    state.built = tempBuilt;
    try {
        return summariseWorking();
    } finally {
        state.project = working;
        state.built = built;
        for (const { arena } of tempBuilt.values()) arena.dispose();
    }
}

function optionsChanged(message) {
    persist();
    renderOptionBar();
    renderCompare();
    if (message) setStatus(message);
}

function saveAsOption() {
    const p = state.project;
    const name = prompt("Save the working design as a new option. Name:", nextName(p.options));
    if (name == null) return;
    const note = prompt("Note (optional): what makes this option different?", "");
    if (note == null) return;
    const o = normaliseOption({ name, note, design: snapshot(p) }, (d) => d, p.options.length);
    o.summary = resultsReady() ? summariseWorking() : null;
    p.options.push(o);
    p.activeOption = o.id;
    p.referenceOption ??= o.id;
    optionsChanged(`Saved ${o.name}`);
}

function updateOption() {
    const o = activeOption();
    if (!o) return saveAsOption();
    o.design = snapshot(state.project);
    o.summary = resultsReady() ? summariseWorking() : null;
    o.updated = new Date().toISOString();
    optionsChanged(`Updated ${o.name}`);
}

function switchOption(id) {
    const p = state.project;
    const o = p.options.find((x) => x.id === id);
    if (!o || (id === p.activeOption && !workingDirty())) return renderOptionBar();
    const a = activeOption();
    if (workingDirty() && !confirm(`Open ${o.name}?\n\nThe working design has changes not saved in ${a ? a.name : "an option"}; they will be lost. Cancel, then ${a ? `Update ${a.name} or ` : ""}Save as option, to keep them.`)) return renderOptionBar();
    state.project = { ...applyDesign(p, o.design), activeOption: o.id };
    persist();
    renderThermalInputs();
    rebuildAll();
    select(state.project.buildings.find((b) => b.id === state.selectedId)?.id ?? state.project.buildings[0]?.id ?? null);
    renderOptionBar();
    renderCompare();
    setStatus(`Opened ${o.name}`);
}

function duplicateOption(id) {
    const p = state.project;
    const i = p.options.findIndex((x) => x.id === id);
    if (i < 0) return;
    const now = new Date().toISOString();
    const copy = { ...JSON.parse(JSON.stringify(p.options[i])), id: normaliseOption({}, (d) => d).id, name: `${p.options[i].name} copy`, created: now, updated: now };
    p.options.splice(i + 1, 0, copy);
    optionsChanged(`Duplicated ${p.options[i].name}`);
}

function renameOption(id) {
    const o = state.project.options.find((x) => x.id === id);
    if (!o) return;
    const name = prompt("Name:", o.name);
    if (name == null || !name.trim()) return;
    const note = prompt("Note:", o.note);
    o.name = name.trim();
    if (note != null) o.note = note;
    optionsChanged();
}

function deleteOption(id) {
    const p = state.project;
    const o = p.options.find((x) => x.id === id);
    if (!o || !confirm(`Delete ${o.name}?\n\nIts design and results are removed from the project. The working design stays as it is. This cannot be undone.`)) return;
    p.options = p.options.filter((x) => x !== o);
    if (p.activeOption === id) p.activeOption = null;
    if (p.referenceOption === id) p.referenceOption = p.options[0]?.id ?? null;
    optionsChanged(`Deleted ${o.name}`);
}

function setReference(id) {
    state.project.referenceOption = id;
    optionsChanged();
}

let recalculating = false;
/** Recalculate every out-of-date option, one at a time, freeing each option's geometry before the next. */
async function recalculateAll() {
    if (recalculating) return;
    if (!resultsReady()) return setStatus("Still loading the data: try again in a moment", true);
    const list = state.project.options.filter((o) => staleOf(o).length);
    recalculating = true;
    try {
        for (const [i, o] of list.entries()) {
            setStatus(`Recalculating ${o.name} (${i + 1} of ${list.length})…`);
            await new Promise((r) => setTimeout(r));
            o.summary = sameDesign(state.project, o.design) ? summariseWorking() : summariseDesign(o.design);
        }
    } finally {
        recalculating = false;
    }
    optionsChanged(list.length ? `Recalculated ${list.length} option${list.length > 1 ? "s" : ""}` : "Every option is up to date");
}

/** Left panel: which option is open, a switcher, and Save. Hidden until an option is saved (Compare window). */
function renderOptionBar() {
    const bar = $("option-bar");
    if (!bar) return;
    const p = state.project;
    bar.hidden = !p.options.length;
    if (bar.hidden) return;
    const dirty = workingDirty();
    const a = activeOption();
    bar.replaceChildren();
    const label = document.createElement("span");
    label.className = "ob-label";
    label.textContent = "Option";
    bar.append(label);
    if (p.options.length) {
        const sel = document.createElement("select");
        sel.title = "Open a saved design option";
        if (!a) sel.add(new Option("Working design (not saved)", "", true, true));
        for (const o of p.options) sel.add(new Option(`${o.name}${o.id === p.activeOption && dirty ? " · changed" : ""}`, o.id, false, o.id === p.activeOption));
        sel.onchange = () => sel.value && switchOption(sel.value);
        bar.append(sel);
    } else {
        const none = document.createElement("span");
        none.className = "ob-none";
        none.textContent = "Working design";
        none.title = "No options saved yet: save the design as an option to compare it with others in the Compare window";
        bar.append(none);
    }
    const save = document.createElement("button");
    if (a && dirty) {
        save.textContent = "Update";
        save.title = `Save the working design over ${a.name}`;
        save.onclick = updateOption;
        const asNew = document.createElement("button");
        asNew.textContent = "Save as…";
        asNew.title = "Save the working design as a new option";
        asNew.onclick = saveAsOption;
        bar.append(save, asNew);
    } else {
        save.textContent = "Save as option…";
        save.title = "Save the working design as a new option, to compare it in the Compare window";
        save.onclick = saveAsOption;
        save.disabled = !!a && !dirty;
        if (!save.disabled) bar.append(save);
    }
}

/** The Compare window: the options, the comparison table and charts. */
function renderCompare() {
    const box = $("compare");
    if (!box) return;
    $("compare-method").innerHTML = compareMethod();
    if (!$("compare-dialog").open) return; // drawn while the window is open
    const p = state.project;
    const dirty = workingDirty();
    const a = activeOption();
    // The open option's summary follows its results while the working design matches it.
    if (a && !dirty && resultsReady() && !recalculating && staleOf(a).length && p.buildings.every((b) => state.built.has(b.id))) {
        a.summary = summariseWorking();
        persist();
    }
    const stale = new Map(p.options.map((o) => [o.id, staleOf(o)]));
    const anyStale = [...stale.values()].some((r) => r.length);
    let html = `<div class="cmp-actions">
        <button id="cmp-save" title="Save the working design as a new option">Save as option…</button>
        ${a && dirty ? `<button id="cmp-update" title="Save the working design over ${esc(a.name)}">Update ${esc(a.name)}</button>` : ""}
        ${anyStale ? `<button id="cmp-recalc" title="Rebuild and recalculate every out-of-date option, one at a time">Recalculate all</button>` : ""}
        ${p.options.length ? `<button id="cmp-csv" title="One row per option, the table's metrics">Export CSV</button>` : ""}
    </div>`;
    if (!p.options.length) {
        html += `<p class="empty">No options saved yet.</p><p class="note">Save the working design as an option, change the design, save it again as another, and compare them here. Each option keeps its own buildings and settings; the site and the libraries are shared.</p>`;
        box.innerHTML = html;
        $("compare-table").replaceChildren();
        $("compare-charts").replaceChildren();
        bindCompareActions();
        return;
    }
    html += `<ul class="cmp-list">${p.options
        .map((o) => {
            const why = stale.get(o.id);
            const isRef = o.id === p.referenceOption;
            const isActive = o.id === p.activeOption;
            return `<li class="${isActive ? "active" : ""}" data-opt="${esc(o.id)}">
                <div class="cmp-head"><b>${esc(o.name)}</b>${isActive ? `<span class="cmp-tag" title="The working design was opened from or saved to this option">${dirty ? "open · changed" : "open"}</span>` : ""}${isRef ? `<span class="cmp-tag ref" title="The other options are compared with this one">reference</span>` : ""}${why.length ? `<span class="cmp-tag stale" title="Out of date: ${esc(why.join("; "))}">⟳ out of date</span>` : ""}</div>
                ${o.note ? `<div class="cmp-note">${esc(o.note)}</div>` : ""}
                <div class="cmp-meta">${o.design.buildings.length} building${o.design.buildings.length === 1 ? "" : "s"} · saved ${esc(new Date(o.updated).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))}</div>
                <div class="cmp-btns">
                    <button data-act="open"${isActive && !dirty ? " disabled" : ""} title="Load this option into the working design">Open</button>
                    <button data-act="ref"${isRef ? " disabled" : ""} title="Compare the other options with this one">Reference</button>
                    <button data-act="dup" title="Copy this option">Duplicate</button>
                    <button data-act="rename" title="Rename it or change its note">Rename</button>
                    <button data-act="del" title="Delete this option">Delete</button>
                </div>
            </li>`;
        })
        .join("")}</ul>`;
    box.innerHTML = html;
    bindCompareActions();

    // The table: every option, plus the working design while it has unsaved changes.
    const columns = p.options.map((o) => ({ id: o.id, name: o.name, summary: o.summary, stale: stale.get(o.id).length > 0 }));
    if (dirty && resultsReady()) columns.push({ id: "working", name: "Working design", summary: summariseWorking(), stale: false, working: true });
    const cmp = compare(columns, p.referenceOption);
    $("compare-table").innerHTML = compareTable(cmp) ;
    $("compare-charts").innerHTML = compareCharts(columns);
}

function bindCompareActions() {
    const on = (id, f) => {
        const el = $(id);
        if (el) el.onclick = f;
    };
    on("cmp-save", saveAsOption);
    on("cmp-update", updateOption);
    on("cmp-recalc", recalculateAll);
    on("cmp-csv", () => download("rapid-carbon-options.csv", compareCsv(), "text/csv"));
    const acts = { open: switchOption, ref: setReference, dup: duplicateOption, rename: renameOption, del: deleteOption };
    for (const btn of document.querySelectorAll("#compare [data-act]")) btn.onclick = () => acts[btn.dataset.act](btn.closest("[data-opt]").dataset.opt);
}

/** A metric's value as shown: scaled, rounded, "–" when missing. */
function metricText(m, v) {
    if (v == null) return "–";
    const x = v * (m.scale ?? 1);
    return fmt(x, m.digits ?? (Math.abs(x) < 10 && m.scale ? 1 : 0));
}

function compareTable(cmp) {
    const head = cmp.columns
        .map((c) => `<th class="${c.id === cmp.reference ? "ref" : ""}${c.working ? " working" : ""}" title="${esc(c.id === cmp.reference ? "Reference: the others are compared with it" : c.working ? "The working design, with changes not saved in an option" : "")}">${esc(c.name)}${c.id === cmp.reference ? "<small>reference</small>" : ""}${c.stale ? `<small class="stale">⟳ out of date</small>` : ""}</th>`)
        .join("");
    const body = cmp.rows
        .map((r) => {
            const cells = r.cells
                .map((x, i) => {
                    const c = cmp.columns[i];
                    const val = metricText(r, x.v) + (x.v != null && !x.complete ? `<span class="as-plus">+</span>` : "");
                    let diff = "";
                    if (x.diff != null) {
                        const pct = x.pct != null && Math.abs(x.pct) < 100 ? `${x.pct >= 0 ? "+" : "−"}${fmt(Math.abs(x.pct) * 100)} %` : `${x.diff >= 0 ? "+" : "−"}${metricText(r, Math.abs(x.diff))}`;
                        diff = `<div class="cmp-diff ${x.verdict ?? ""}" title="${esc(`${x.diff >= 0 ? "+" : "−"}${metricText(r, Math.abs(x.diff))} ${r.unit} against the reference${x.verdict ? `: ${x.verdict}` : ""}`)}">${pct}</div>`;
                    }
                    return `<td class="${c.id === cmp.reference ? "ref" : ""}${x.stale ? " stale" : ""}${x.best ? " best" : ""}"${x.best ? ` title="Best of the options"` : ""}>${val}${diff}</td>`;
                })
                .join("");
            return `<tr><td title="${esc(r.better ? `${r.better === "lower" ? "Lower" : "Higher"} is better` : "A size, neither better nor worse")}">${esc(r.label)}<small>${esc(r.unit)}</small></td>${cells}</tr>`;
        })
        .join("");
    return `<div class="cmp-scroll"><table class="metrics cmp-table"><thead><tr><th></th>${head}</tr></thead><tbody>${body}</tbody></table></div>
        <p class="note">Differences from the reference, green where better and red where worse; bold is the best of the up-to-date options. <span class="as-plus">+</span> incomplete; ⟳ out of date: recalculate. Per m² values are per m² GFA.</p>`;
}

/** Whole-life carbon by stage per option, and kgCO2e/m² GFA per option: hand-drawn horizontal bars. */
function compareCharts(columns) {
    const withLc = columns.filter((c) => c.summary?.lifecycle);
    if (!withLc.length) return `<p class="empty">No whole-life results yet.</p>`;
    const W = 288, rowH = 32, top = 4;
    const label = (c) => c.name + (c.stale ? " ⟳" : "");
    // Stacked by stage, on one scale.
    const max = Math.max(1, ...withLc.map((c) => c.summary.lifecycle.total));
    const scale = (W - 2) / max;
    let svg = `<svg class="lc-chart" viewBox="0 0 ${W} ${top + withLc.length * rowH}" role="img" aria-label="Whole-life carbon by stage for each option">`;
    withLc.forEach((c, i) => {
        const y = top + i * rowH;
        const lc = c.summary.lifecycle;
        svg += `<text x="0" y="${y + 10}" class="lc-name">${esc(label(c))}</text><text x="${W}" y="${y + 10}" text-anchor="end" class="lc-val">${tonnes(lc.total)} t${lc.complete ? "" : "+"}</text>`;
        let at = 1;
        const segs = STAGES.filter((s) => lc.stages[s.key] > 1e-6);
        segs.forEach((s, j) => {
            const w = lc.stages[s.key] * scale;
            const gap = j < segs.length - 1 && w > 3 ? 1.5 : 0;
            svg += `<rect x="${at}" y="${y + 14}" width="${Math.max(0.5, w - gap)}" height="10" fill="${s.color}"><title>${esc(`${c.name}, ${s.label} ${s.name}: ${carbonText(lc.stages[s.key])}`)}</title></rect>`;
            at += w;
        });
    });
    svg += `</svg>`;
    const used = STAGES.filter((s) => withLc.some((c) => c.summary.lifecycle.stages[s.key] > 1e-6));
    const legend = `<div class="th-legend lc-legend">${used.map((s) => `<span title="${esc(s.name)}"><i style="background:${s.color}"></i>${s.label}</span>`).join("")}</div>`;
    // Per m² GFA: upfront (A1–A5) and the rest of the whole life, one bar per option.
    const per = withLc.map((c) => {
        const lc = c.summary.lifecycle;
        const gfa = c.summary.area?.gfa || 0;
        const up = lc.stages.A1A3 + lc.stages.A4 + lc.stages.A5;
        return { c, up: gfa ? up / gfa : 0, rest: gfa ? (lc.total - up) / gfa : 0 };
    });
    const pmax = Math.max(1, ...per.map((x) => x.up + x.rest));
    const ps = (W - 2) / pmax;
    let svg2 = `<svg class="lc-chart" viewBox="0 0 ${W} ${top + per.length * rowH}" role="img" aria-label="Whole-life carbon per m² GFA for each option">`;
    per.forEach((x, i) => {
        const y = top + i * rowH;
        svg2 += `<text x="0" y="${y + 10}" class="lc-name">${esc(label(x.c))}</text><text x="${W}" y="${y + 10}" text-anchor="end" class="lc-val">${fmt(x.up + x.rest)} kg/m²</text>`;
        const wu = x.up * ps;
        svg2 += `<rect x="1" y="${y + 14}" width="${Math.max(0.5, wu - (x.rest > 0 && wu > 3 ? 1.5 : 0))}" height="10" fill="#3b4a5c"><title>${esc(`${x.c.name}: upfront A1–A5 ${fmt(x.up)} kgCO2e/m² GFA`)}</title></rect>`;
        if (x.rest > 0) svg2 += `<rect x="${1 + wu}" y="${y + 14}" width="${Math.max(0.5, x.rest * ps)}" height="10" fill="#a9b4c2"><title>${esc(`${x.c.name}: in use and end of life (B4, B6, C) ${fmt(x.rest)} kgCO2e/m² GFA`)}</title></rect>`;
    });
    svg2 += `</svg>`;
    const legend2 = `<div class="th-legend lc-legend"><span><i style="background:#3b4a5c"></i>Upfront A1–A5</span><span><i style="background:#a9b4c2"></i>B4, B6, C</span></div>`;
    const period = withLc[0].summary.lifecycle.period;
    const mixed = withLc.some((c) => c.summary.lifecycle.period !== period);
    return `<h3 class="cmp-h">Whole-life carbon by stage, tCO2e</h3>${svg}${legend}<h3 class="cmp-h">Whole-life carbon per m² GFA</h3>${svg2}${legend2}
        <p class="note">${mixed ? "The options have different study periods: compare them with care." : `Over ${period} years, each option with its own Life cycle settings.`} Module D is left out. Hover a bar for its value.</p>`;
}

function compareMethod() {
    return `<ul class="method">
        <li>An <b>option</b> keeps its own buildings (massing, windows, assemblies, systems, PV, partitions, reuse) and settings (air change rate, emission factor overrides and headline, life cycle settings). The site, its climate and the carbon factor and assembly libraries are shared by all options.</li>
        <li>Each option's results are saved with it, so options are compared without rebuilding them. They go <b>out of date</b> when the site or its climate, an assembly or carbon factor the option uses, the PV setting of the Embodied tab, or the app's calculations change: <b>Recalculate all</b> rebuilds each out-of-date option in turn.</li>
        <li>The numbers are those of the other tabs, for all buildings: Embodied (A1–A3${ui.includePv ? ", with roof PV" : ", without roof PV"}), Thermal (demand by degree days), Energy (delivered energy, PV, operational carbon per year) and Life cycle (A1–C, D apart).</li>
        <li>Options travel in the saved project .json; the browser keeps them too while there is room.</li>
    </ul>`;
}

function compareCsv() {
    const p = state.project;
    const cols = METRICS.map((m) => `${snake(m.key)}_${m.unit.replace(/[^a-zA-Z0-9]+/g, "_").replace(/_+$/, "").toLowerCase() || "ratio"}`);
    const head = ["option", "note", "reference", "open", "out_of_date", "calculated", ...cols, ...STAGES.map((s) => `lc_${s.key.toLowerCase()}_kgco2e`), "lc_period_yr", "embodied_includes_pv", "embodied_complete", "thermal_complete", "energy_complete", "lifecycle_complete"];
    const r = (v) => (v == null ? "" : Math.round(v * 1000) / 1000);
    const rows = p.options.map((o) => {
        const s = o.summary ?? {};
        return [
            o.name,
            o.note,
            o.id === p.referenceOption,
            o.id === p.activeOption,
            staleOf(o).length > 0,
            s.calculated ?? "",
            ...METRICS.map((m) => (o.summary ? r(m.get(s) != null ? m.get(s) * (m.scale ?? 1) : null) : "")),
            ...STAGES.map((st) => r(s.lifecycle?.stages[st.key])),
            s.lifecycle?.period ?? "",
            s.embodied?.includesPv ?? "",
            s.embodied?.complete ?? "",
            s.thermal?.complete ?? "",
            s.energy?.complete ?? "",
            s.lifecycle?.complete ?? "",
        ];
    });
    const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v);
    return [head, ...rows].map((x) => x.map(esc).join(",")).join("\n");
}

// ---------- UI: adaptive reuse (the Reuse window from the top bar: inputs on the left, results on the right) ----------

/** Info lines of the Reuse form, by slot key, plus the summary. */
let reuseInfo = {};

/** Assemblies for an existing element: the typical existing constructions first, then the rest (not upgrades). */
function existingOptions(slot) {
    const list = carbon.adb.all().filter((a) => a.type === slot.type && a.role !== "upgrade" && !(slot.key === "upperFloor" && a.on_ground));
    const rank = (a) => (a.role === "existing" ? 0 : 1);
    return list.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}
const upgradeOptions = (slot) => carbon.adb.all().filter((a) => a.type === slot.type && a.role === "upgrade").sort((a, b) => a.name.localeCompare(b.name));

/** Elements of an existing building not set yet start as kept, with the first typical existing construction of their type. */
function fillExisting(b) {
    const m = state.built.get(b.id)?.result.metrics;
    if (!m || !carbon.adb) return;
    for (const key of existingKeys(b, m)) {
        if (b.reuse.elements[key]) continue;
        const slot = SLOTS.find((s) => s.key === key);
        const typicals = existingOptions(slot).filter((a) => a.role === "existing");
        // A pitched roof is more likely tiled, a flat one (and a podium terrace) a concrete slab.
        const pitched = slot.key === "roof" && m.roofType !== "flat";
        const typical = slot.type === "roof" ? (typicals.find((a) => a.id.includes("roof-tile") === pitched) ?? typicals[0]) : typicals[0];
        if (typical) b.reuse.elements[key] = { ...defaultElement(), existing: typical.id };
    }
}

/** A reuse setting changed: the results, and the viewer when what is existing changes. */
function reuseChanged(b, { redraw = false, rebuildView = false } = {}) {
    persist();
    if (rebuildView) {
        scheduleRebuild(b);
        renderLegend();
    }
    renderConstructions();
    renderMetrics();
    if (redraw) renderReuse();
}

function renderReuse() {
    const form = $("reuse-form");
    if (!form || !$("reuse-dialog").open) return; // drawn while the window is open
    form.replaceChildren();
    reuseInfo = {};
    const b = selected();
    // The building the window shows: the panels' selection, picked here too.
    const pick = $("reuse-building");
    pick.replaceChildren(...(b ? [] : [new Option("— pick a building —", "", true, true)]), ...state.project.buildings.map((x) => new Option(`${x.name}${isExisting(x) ? " · existing" : ""}`, x.id, false, x === b)));
    pick.onchange = () => pick.value && select(pick.value);
    if (!b) {
        form.innerHTML = `<p class="empty">Select a building in the list or click one in the view.</p>`;
        return;
    }
    const head = foldGroup("Existing building");
    form.append(head);
    const toggle = document.createElement("label");
    toggle.className = "reuse-toggle";
    toggle.innerHTML = `<input type="checkbox" id="reuse-existing"${isExisting(b) ? " checked" : ""}> <span><b>${esc(b.name)} is an existing building</b> to keep and adapt</span>`;
    toggle.querySelector("input").onchange = (e) => {
        b.reuse.existing = e.target.checked;
        if (b.reuse.existing) fillExisting(b);
        reuseChanged(b, { redraw: true, rebuildView: true });
    };
    head.append(toggle);
    if (!isExisting(b)) {
        head.insertAdjacentHTML(
            "beforeend",
            `<p class="note">Optional. Leave it off for a new building: nothing changes. Turn it on to say what already stands, what is kept, upgraded or replaced, and see on the right the carbon avoided against demolishing it and building the same massing new.</p>`,
        );
        bindTabLinks("#reuse-form");
        return;
    }
    if (!carbon.calc) {
        head.insertAdjacentHTML("beforeend", `<p class="empty">${esc(carbon.error ?? "Loading assemblies…")}</p>`);
        return;
    }
    const m = state.built.get(b.id)?.result.metrics;
    if (hasPodium(b)) {
        const row = document.createElement("div");
        row.className = "field wide";
        row.innerHTML = `<label title="What already stands. With the podium only, the storeys above are a new extension on top">Existing part</label>`;
        const sel = document.createElement("select");
        for (const [k, v] of Object.entries(EXTENTS)) sel.add(new Option(v, k, false, b.reuse.extent === k));
        sel.onchange = () => {
            b.reuse.extent = sel.value;
            fillExisting(b);
            reuseChanged(b, { redraw: true, rebuildView: true });
        };
        row.append(sel);
        head.append(row);
    }
    const ageRow = document.createElement("div");
    ageRow.className = "field";
    ageRow.title = "Years the kept elements have already served. A kept layer is replaced at the end of its remaining life: its service life (Life cycle tab rules) less its age, then every service life. 0: as if new.";
    ageRow.innerHTML = `<label>Age of the kept elements</label>`;
    const age = Object.assign(document.createElement("input"), { type: "number", min: 0, max: 500, step: 1, value: b.reuse.age });
    age.onchange = () => {
        b.reuse.age = Math.max(0, Math.round(Number(age.value) || 0));
        age.value = b.reuse.age;
        reuseChanged(b);
    };
    ageRow.append(age, Object.assign(document.createElement("span"), { className: "unit", textContent: "years" }));
    head.append(ageRow);

    const els = foldGroup("Existing elements");
    form.append(els);
    els.insertAdjacentHTML("beforeend", `<p class="note">For each element: what is there now, and whether it is kept, kept with an upgrade (layers added), or replaced with the new assembly from the <a href="#" data-tab-link="constructions">Constructions</a> tab.</p>`);
    const keys = m ? existingKeys(b, m) : new Set();
    for (const slot of SLOTS) {
        if (!keys.has(slot.key) || (m && slot.area(m) < 0.01)) continue;
        els.append(reuseRow(b, slot));
    }
    if (m && removedRoofArea(b, m) >= 0.01)
        els.insertAdjacentHTML("beforeend", `<p class="note">The existing roof under the new storeys, ${m2(removedRoofArea(b, m))}, is taken off (demolition, A5), using the podium terrace's existing assembly.</p>`);
    const total = document.createElement("div");
    total.className = "slot-total reuse-total";
    reuseInfo.total = total;
    form.append(total);
    bindTabLinks("#reuse-form");
    updateReuseNumbers();
}

/** One existing element: action, existing assembly, upgrade and the share kept. */
function reuseRow(b, slot) {
    const el = () => (b.reuse.elements[slot.key] ??= defaultElement());
    const e = b.reuse.elements[slot.key] ?? defaultElement();
    const row = document.createElement("div");
    row.className = "slot reuse-slot";
    row.innerHTML = `<label title="${esc(slot.note)}">${esc(slot.label)}</label>`;
    const line = (label, control, title = "") => {
        const d = document.createElement("div");
        d.className = "reuse-line";
        d.title = title;
        d.append(Object.assign(document.createElement("span"), { textContent: label }), control);
        row.append(d);
        return d;
    };
    const select = (options, current, empty) => {
        const sel = document.createElement("select");
        sel.add(new Option(empty, ""));
        for (const a of options) {
            const r = carbon.calc(a.id).result;
            const u = r.U != null ? ` · U ${fmt(r.U, 2)}` : "";
            sel.add(new Option(`${a.name}${slot.type === "window" || a.role !== "upgrade" ? u : ""}`, a.id, false, a.id === current));
        }
        if (current && !carbon.adb.get(current)) sel.add(new Option(`Missing: ${current}`, current, false, true));
        return sel;
    };
    const action = document.createElement("select");
    for (const [k, v] of Object.entries(ACTIONS)) action.add(new Option(v, k, false, e.action === k));
    action.onchange = () => {
        el().action = action.value;
        reuseChanged(b, { redraw: true });
    };
    line("Action", action);
    const ex = select(existingOptions(slot), e.existing, "— what is there now —");
    ex.onchange = () => {
        el().existing = ex.value || null;
        reuseChanged(b);
    };
    line("Existing", ex, "The construction there now: its U-value counts for a kept element, and its mass for demolition. Typical existing constructions are listed first");
    if (e.action === "upgrade") {
        const up = select(upgradeOptions(slot), e.upgrade, "— layers added —");
        up.onchange = () => {
            el().upgrade = up.value || null;
            reuseChanged(b);
        };
        line("Upgrade", up, "Layers added to the kept element: their carbon counts, and their R-value is added to the existing element's");
    }
    if (e.action !== "replace") {
        const pct = Object.assign(document.createElement("input"), { type: "number", min: 0, max: 100, step: 5, value: Math.round(e.retained * 100) });
        pct.onchange = () => {
            el().retained = Math.min(1, Math.max(0, (Number(pct.value) || 0) / 100));
            pct.value = Math.round(el().retained * 100);
            reuseChanged(b);
        };
        const wrap = document.createElement("span");
        wrap.className = "reuse-pct";
        wrap.append(pct, " %");
        line("Kept", wrap, "Share of the element kept; the rest is replaced with the new assembly (Constructions tab) and its removal counts as demolition");
    }
    const sub = document.createElement("div");
    sub.className = "slot-info";
    row.append(sub);
    reuseInfo[slot.key] = sub;
    return row;
}

/** Numbers under each existing element and the summary, updated in place. */
function updateReuseNumbers() {
    const b = selected();
    const rc = b && reuseOf(b);
    if (!rc || !reuseInfo.total) return;
    for (const r of rc.rows) {
        const sub = reuseInfo[r.slot.key];
        if (!sub || !r.reuse) continue;
        const R = r.reuse;
        if (R.skipped) {
            sub.classList.remove("missing");
            sub.textContent = `${m2(r.area)} · not set: not counted, as for a new building`;
            continue;
        }
        sub.classList.toggle("missing", R.problems.length > 0);
        if (R.problems.length) {
            sub.textContent = `${m2(r.area)} · ${R.problems.join(", ")}`;
            continue;
        }
        const parts = [];
        if (R.retained >= 0.01) parts.push(`${m2(R.retained)} kept${R.action === "upgrade" ? ` + upgrade ${tonnes(R.kgUp)} t` : ""}`);
        if (R.replaced >= 0.01) parts.push(`${m2(R.replaced)} new ${tonnes(R.kgNew)} t`);
        const u = r.U != null ? ` · U ${fmt(r.U, 2)}${R.uExisting != null && Math.abs(R.uExisting - r.U) > 0.005 ? ` (was ${fmt(R.uExisting, 2)})` : ""}` : "";
        sub.textContent = parts.join(" · ") + u;
    }
    const d = rc.demolition;
    const base = rc.baseline;
    const dem = (x) => (x.kg == null ? "–" : `${tonnes(x.kg)} t${x.complete ? "" : "+"}`);
    reuseInfo.total.innerHTML = `<b>Reuse ${tonnes(rc.kg)} t${rc.complete ? "" : "+"}</b> A1–A3 + ${dem(d)} demolition (A5)<br>New build ${tonnes(base.kg)} t${base.complete ? "" : "+"} A1–A3 + ${dem(base.demolition)} demolition<br><b>Avoided ${tonnes(rc.avoided.upfront)} tCO2e${rc.avoided.complete ? "" : "+"}</b> upfront (A1–A3 and demolition)`;
}

/** The whole-life carbon of one building's reuse scheme and of its new-build baseline, or null. */
function reuseLifeCycle(b) {
    const db = lifecycleData.db;
    if (!db || !isExisting(b)) return null;
    const scheme = lifeInputs(b);
    const baseline = lifeInputs(b, { baseline: true });
    if (!scheme || !baseline) return null;
    const lc = state.project.lifecycle;
    const run = (x) => lifeCycle({ buildings: [x], period: lc.period, modules: lc.modules, siteActivities: lc.siteActivities, db }).byBuilding[0];
    return { scheme: run(scheme), baseline: run(baseline) };
}

/** Reuse window, right side: carbon avoided by keeping the existing buildings, against new build. */
function renderReuseResults() {
    const box = $("reuse");
    if (!box || !$("reuse-dialog").open) return; // drawn while the window is open
    const ids = ["reuse-compare", "reuse-elements"];
    $("reuse-method").innerHTML = reuseMethod();
    if (!carbon.calc || !lifecycleData.db) {
        box.innerHTML = `<p class="empty">${esc(carbon.error ?? lifecycleData.error ?? "Loading…")}</p>`;
        for (const id of ids) $(id).replaceChildren();
        return;
    }
    const existing = state.project.buildings.filter(isExisting);
    if (!existing.length) {
        box.innerHTML = `<p class="empty">No existing buildings: every building is new build.</p><p class="note">Adaptive reuse is optional. To model a building that already stands, pick it at the top and tick “is an existing building” on the left.</p>`;
        for (const id of ids) $(id).replaceChildren();
        bindTabLinks("#reuse-dialog");
        return;
    }
    const plus = (ok) => (ok ? "" : `<span class="as-plus">+</span>`);
    const kpi = (v, unit, l, title = "") => `<div class="kpi" title="${esc(title)}"><div class="v">${v}${unit ? ` <span class="u">${unit}</span>` : ""}</div><div class="l">${l}</div></div>`;
    const lc = state.project.lifecycle;
    const all = existing.map((b) => ({ b, rc: reuseOf(b), life: reuseLifeCycle(b) })).filter((x) => x.rc);
    const sum = (f) => all.reduce((t, x) => t + f(x), 0);
    const upAvoided = sum((x) => x.rc.avoided.upfront);
    const upBase = sum((x) => x.rc.baseline.kg + (x.rc.baseline.demolition.kg ?? 0));
    const upComplete = all.every((x) => x.rc.avoided.complete);
    const withLife = all.filter((x) => x.life);
    const lifeAvoided = withLife.reduce((t, x) => t + x.life.baseline.total - x.life.scheme.total, 0);
    const lifeComplete = withLife.length === all.length && withLife.every((x) => x.life.scheme.complete && x.life.baseline.complete);
    const b6Extra = withLife.reduce((t, x) => t + x.life.scheme.stages.B6 - x.life.baseline.stages.B6, 0);
    const [uv, uu] = carbonPair(upAvoided);
    const [lv, lu] = carbonPair(Math.abs(lifeAvoided));
    let html = `<div class="kpis">
        ${kpi(uv + plus(upComplete), uu, "Avoided upfront", "New build's A1–A3 and demolition of the existing building, less the reuse scheme's A1–A3 and demolition of the parts removed")}
        ${kpi(upBase ? fmt((upAvoided / upBase) * 100) + " %" : "–", "", "Of new build's upfront")}
        ${kpi((lifeAvoided < 0 ? "−" : "") + lv + plus(lifeComplete), lu, `Avoided over ${lc.period} years`, "Whole-life carbon of new build less the reuse scheme's, with the Life cycle tab's settings. Negative: the reuse scheme emits more over the period")}
        ${kpi(lc.modules.B6 ? (b6Extra >= 0 ? "+" : "−") + carbonText(Math.abs(b6Extra)) : "–", "", "Operational, reuse vs new", "B6 of the reuse scheme less new build's: positive when the kept envelope loses more heat")}
    </div>`;
    html += `<p class="note">${all.length === 1 ? `${esc(all[0].b.name)} is existing` : `${all.length} existing buildings`}; the Embodied, Thermal, Energy and Life cycle tabs show the reuse scheme. New build is the same massing with the assemblies chosen on the Constructions tab, after demolishing what stands.</p>`;
    if (!upComplete || !lifeComplete) html += `<p class="note"><span class="as-plus">+</span> incomplete: an existing element has no existing, upgrade or new assembly, or a part has no carbon factor or mass (on the left, and the <a href="#" data-tab-link="constructions">Constructions</a> tab).</p>`;
    if (lc.modules.B6 && b6Extra > 0 && lifeAvoided < upAvoided)
        html += `<p class="note">The kept envelope loses more heat than new build: ${carbonText(b6Extra)} more operational carbon over ${lc.period} years ${lifeAvoided < 0 ? "outweighs" : "offsets part of"} the upfront saving. Upgrades, on the left, narrow the gap.</p>`;
    box.innerHTML = html;

    // Scheme against baseline by stage: the selected building if it's existing, else all existing buildings.
    const sel = selected();
    const focus = sel && isExisting(sel) ? all.filter((x) => x.b === sel) : all;
    const label = focus.length === 1 ? focus[0].b.name : "All existing buildings";
    const add = (key) => {
        const out = Object.fromEntries([...STAGES.map((s) => [s.key, 0]), ["D", 0]]);
        for (const x of focus) if (x.life) for (const k of Object.keys(out)) out[k] += x.life[key].stages[k] ?? 0;
        return out;
    };
    if (focus.some((x) => x.life)) {
        const base = add("baseline");
        const scheme = add("scheme");
        const rows = [
            { name: "New build", stages: base, total: stageTotal(base) },
            { name: "Reuse", stages: scheme, total: stageTotal(scheme) },
        ];
        $("reuse-compare").innerHTML =
            `<p class="note">${esc(label)}, ${lc.period} years, with the Life cycle tab's settings${ui.includePv ? "; both include the roof PV" : ""}.</p>` +
            reuseChart(rows) +
            `<table class="metrics reuse-table"><thead><tr><th>Stage</th><th>New build</th><th>Reuse</th><th>Avoided</th></tr></thead><tbody>${STAGES.map((s) => `<tr><td title="${esc(s.name)}">${s.label}${s.key === "A5" ? " incl. demolition" : ""}</td><td>${tonnes(base[s.key])}</td><td>${tonnes(scheme[s.key])}</td><td>${tonnes(base[s.key] - scheme[s.key])}</td></tr>`).join("")}<tr class="subtotal"><td>Total, t</td><td>${tonnes(rows[0].total)}</td><td>${tonnes(rows[1].total)}</td><td>${tonnes(rows[0].total - rows[1].total)}</td></tr></tbody></table>`;
    } else $("reuse-compare").innerHTML = `<p class="empty">Waiting for the life cycle results.</p>`;

    // The selected building's elements.
    const one = sel && all.find((x) => x.b === sel);
    if (!one) $("reuse-elements").innerHTML = `<p class="empty">${sel ? `${esc(sel.name)} is new build.` : "Nothing selected."}</p>`;
    else {
        const base = new Map(one.rc.baseline.rows.map((r) => [r.slot.key, r]));
        const rows = one.rc.rows
            .filter((r) => r.area >= 0.01 && !r.reuse?.skipped && !(r.slot.optional && !r.id && !r.reuse))
            .map((r) => {
                const nb = base.get(r.slot.key);
                const what = r.reuse ? ACTIONS[r.reuse.action] + (r.reuse.action !== "replace" && r.reuse.replaced >= 0.01 ? ` ${fmt((r.reuse.retained / r.area) * 100)} %` : "") : "New";
                return `<tr><td>${esc(r.slot.label)}</td><td>${esc(what)}</td><td>${r.kg == null ? "–" : tonnes(r.kg)}</td><td>${nb?.kg == null ? "–" : tonnes(nb.kg)}</td><td>${r.U == null ? "–" : fmt(r.U, 2)}</td></tr>`;
            })
            .join("");
        const d = one.rc.demolition;
        $("reuse-elements").innerHTML = `<table class="metrics reuse-table reuse-el"><thead><tr><th>Element</th><th>Action</th><th title="A1–A3, tCO2e">Reuse</th><th title="A1–A3, tCO2e">New build</th><th title="W/m²K">U</th></tr></thead><tbody>${rows}
            <tr class="subtotal"><td>A1–A3</td><td></td><td>${tonnes(one.rc.kg)}${one.rc.complete ? "" : "+"}</td><td>${tonnes(one.rc.baseline.kg)}${one.rc.baseline.complete ? "" : "+"}</td><td></td></tr>
            <tr><td>Demolition (A5)</td><td></td><td>${d.kg == null ? "–" : tonnes(d.kg)}</td><td>${one.rc.baseline.demolition.kg == null ? "–" : tonnes(one.rc.baseline.demolition.kg)}</td><td></td></tr></tbody></table>
            <p class="note">tCO2e. Removed: ${d.removals.length ? d.removals.map((x) => `${esc(x.label.toLowerCase())} ${m2(x.area)}`).join(", ") : "nothing"} (${tonnes(d.mass)} t of material). Existing part ${m2(one.rc.existingGfa)} GFA, ${tonnes(one.rc.existingMass)} t of material.</p>`;
    }
    bindTabLinks("#reuse-dialog");
}

/** Two horizontal stacked bars by stage, new build and reuse, on one scale. */
function reuseChart(rows) {
    const W = 260, rowH = 34, top = 4;
    const max = Math.max(1, ...rows.map((x) => x.total));
    const scale = (W - 2) / max;
    const H = top + rows.length * rowH;
    let svg = `<svg class="lc-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Whole-life carbon by stage, new build and reuse">`;
    rows.forEach((x, i) => {
        const y = top + i * rowH;
        svg += `<text x="0" y="${y + 10}" class="lc-name">${esc(x.name)}</text><text x="${W}" y="${y + 10}" text-anchor="end" class="lc-val">${tonnes(x.total)} t</text>`;
        let at = 1;
        const segs = STAGES.filter((s) => x.stages[s.key] > 1e-6);
        segs.forEach((s, j) => {
            const w = x.stages[s.key] * scale;
            const gap = j < segs.length - 1 && w > 3 ? 1.5 : 0;
            svg += `<rect x="${at}" y="${y + 15}" width="${Math.max(0.5, w - gap)}" height="10" fill="${s.color}"><title>${esc(`${x.name}, ${s.label} ${s.name}: ${carbonText(x.stages[s.key])}`)}</title></rect>`;
            at += w;
        });
    });
    svg += `</svg>`;
    const used = STAGES.filter((s) => rows.some((x) => x.stages[s.key] > 1e-6));
    return svg + `<div class="th-legend lc-legend">${used.map((s) => `<span title="${esc(s.name)}"><i style="background:${s.color}"></i>${s.label}</span>`).join("")}</div>`;
}

function reuseMethod() {
    return `<ul class="method">
        <li><b>Kept elements</b> count no A1–A3: their original construction is sunk. Their replacements (B4) and end of life (C) count. A kept layer is replaced at the end of its remaining life: its service life less the age of the kept elements, then every service life.</li>
        <li><b>Upgrades and replacements</b> count their new materials, as new work. A partly kept element is replaced in proportion with the new assembly from the Constructions tab.</li>
        <li><b>Demolition and strip-out</b> of existing parts before the works count in A5, as RICS's A5.1 pre-construction demolition: C1 3.4 kgCO2e/m² of the existing GFA, scaled by the share of its mass removed, plus transport (50 km by road) and waste processing (0.013 kgCO2e/kg) of the mass removed, the Life cycle tab's end-of-life rates. Turning A5 off on the Life cycle tab leaves demolition out of the whole-life results.</li>
        <li><b>New build</b>, the baseline: the same massing with the Constructions tab's assemblies, after demolishing the whole existing part. Its thermal and energy results use the new assemblies' U-values.</li>
        <li><b>U-value of a kept element</b>: the existing assembly's, with the upgrade's layers in series (1/U = 1/U existing + R added); a partly kept element is area-weighted with the new assembly. The Thermal, Energy and Life cycle tabs use it.</li>
        <li>Extensions: with an existing podium, the storeys above are new, and the existing roof under them is taken off.</li>
        <li>Sources: RICS, <i>Whole life carbon assessment for the built environment</i>, 2nd edition (2023), on retained elements and A5.1; EN 15978; IStructE, <i>How to calculate embodied carbon</i>, 2nd edition (2022), for the end-of-life rates. Typical existing constructions in the library are not measured: replace them with what a survey finds.</li>
        <li>Not included: the carbon of surveys, temporary works and structural strengthening, unless entered as an upgrade.</li>
    </ul>`;
}

// ---------- UI: thermal demand (right panel, Thermal tab) ----------

/** Heat loss of a building; an existing building's kept elements take their own U-values unless `baseline` (new build). */
const heatLossOf = (b, { baseline = false } = {}) => {
    const m = state.built.get(b.id)?.result.metrics;
    if (!m) return null;
    let uOf = null;
    const rc = !baseline && carbon.calc ? reuseOf(b) : null;
    if (rc) {
        const kept = new Map(rc.rows.filter((r) => r.reuse && !r.reuse.skipped).map((r) => [r.slot.key, r.U ?? null]));
        uOf = (slot) => (kept.has(slot.key) ? kept.get(slot.key) : undefined);
    }
    return buildingHeatLoss(b, m, carbon.calc, state.project.thermal, uOf);
};

/**
 * Glazing of a building's window slot for solar gains: { g, frame } or null (no glazing known).
 * An existing building's kept windows use their own glazing (an upgrade's glazing multiplies its g),
 * area-weighted with any part replaced; `baseline`: new build.
 */
function solarOfFor(b, { baseline = false } = {}) {
    const calc = carbon.calc;
    if (!calc) return () => null;
    const rc = !baseline ? reuseOf(b) : null;
    const memo = new Map();
    const glazed = (s) => (s ? s.g * (1 - s.frame) : 0);
    return (key) => {
        if (memo.has(key)) return memo.get(key);
        const slot = SLOTS.find((x) => x.key === key);
        const fresh = slot ? windowSolar(calc(slotAssembly(b, slot))?.assembly) : null;
        let out = fresh;
        const row = rc?.rows.find((r) => r.slot.key === key && r.reuse && !r.reuse.skipped);
        if (row && row.area >= 0.01) {
            const ex = windowSolar(row.reuse.existingAssembly);
            const up = row.reuse.upgradeAssembly ? windowSolar(row.reuse.upgradeAssembly) : null;
            const kept = ex ? { g: ex.g * (up ? up.g : 1), frame: 1 - (1 - ex.frame) * (up ? 1 - up.frame : 1) } : null;
            const { retained, replaced } = row.reuse;
            out = (retained >= 0.01 && !kept) || (replaced >= 0.01 && !fresh) ? null : { g: (glazed(kept) * retained + glazed(fresh) * replaced) / row.area, frame: 0 };
        }
        memo.set(key, out);
        return out;
    };
}

/** Heating and cooling demand of a building (gains.js monthly method, or degree days), or null without a climate. */
function demandOf(b, h = heatLossOf(b), { baseline = false } = {}) {
    const m = state.built.get(b.id)?.result.metrics;
    const climate = siteClimate();
    if (!h || !m || !climate) return null;
    const site = state.project.site;
    return buildingDemand(h, m, climate, state.project.thermal, { solarOf: solarOfFor(b, { baseline }), latitude: site.latitude ?? 0, north: site.north ?? 0 });
}

/** kWh as [number, unit]: kWh below 1 MWh, else MWh. */
function energy(kWh) {
    if (kWh < 1000) return [fmt(kWh), "kWh"];
    const mwh = kWh / 1000;
    return [fmt(mwh, mwh < 100 ? 1 : 0), "MWh"];
}
const energyText = (kWh) => energy(kWh).join(" ");

/** The site's climate summary, or null when there is none yet or it belongs to an earlier location. */
function siteClimate() {
    const site = state.project.site;
    const s = site.climate?.summary;
    if (!s?.hdd || !s?.cdd) return null;
    const near = (a, b) => a != null && b != null && Math.abs(a - b) < 1e-4;
    return near(s.query?.latitude, site.latitude) && near(s.query?.longitude, site.longitude) ? s : null;
}

const USE_LABELS = { residential: "Residential", office: "Office", retail: "Retail", hotel: "Hotel", education: "Education", parking: "Car park" };

/** The thermal inputs (method, air change rate, set points, mass, overshading, internal gains): built once, kept while the metrics redraw. */
function renderThermalInputs() {
    const box = $("thermal-inputs");
    const t = state.project.thermal;
    const opts = (o, v) => Object.entries(o).map(([k, x]) => `<option value="${k}"${k === v ? " selected" : ""}>${esc(x.label ?? x)}</option>`).join("");
    box.innerHTML = `<label for="th-method">Method</label>
        <div class="ach-line"><select id="th-method">
            <option value="monthly">Monthly, with solar and internal gains</option>
            <option value="degreeDays">Degree days, no gains</option>
        </select></div>
        <label for="th-ach">Air change rate, n (1/h): infiltration + ventilation</label>
        <div class="ach-line">
            <select id="th-ach-preset" aria-label="Air change rate preset">
                ${ACH_PRESETS.map((p) => `<option value="${p.ach}">${esc(p.label)}</option>`).join("")}
                <option value="">Custom</option>
            </select>
            <input id="th-ach" type="number" min="0" max="10" step="0.05" title="Air changes per hour" />
        </div>
        <div class="th-gains">
            <div class="th-pair">
                <label title="Indoor temperature kept in heating months, all day">Heating set point (°C)<input id="th-heat" type="number" min="5" max="30" step="0.5" /></label>
                <label title="Indoor temperature not exceeded in cooling months, all day (SAP 10.2: 24 °C)">Cooling set point (°C)<input id="th-cool" type="number" min="15" max="35" step="0.5" /></label>
            </div>
            <label for="th-mass">Thermal mass (gain utilisation)</label>
            <div class="ach-line"><select id="th-mass">${opts(THERMAL_MASS, t.mass)}</select></div>
            <label for="th-shade">Overshading of the windows (SAP 10.2 Table 6d)</label>
            <div class="ach-line"><select id="th-shade">${opts(OVERSHADING, t.overshading)}</select></div>
            <details class="th-ig"><summary>Internal gains by use, W/m² (24 h average)</summary>
                <div class="th-ig-grid">${Object.keys(INTERNAL_GAINS).map((u) => `<label>${USE_LABELS[u] ?? u}<input type="number" min="0" max="100" step="0.5" data-use="${u}" title="Default ${INTERNAL_GAINS[u]} W/m² (an estimate)" /></label>`).join("")}</div>
                <p class="note">People, lighting and equipment averaged over every hour of the year: estimates, replace them with the project's own. <a href="#" id="th-ig-reset">Reset</a></p>
            </details>
        </div>`;
    const sel = $("th-ach-preset");
    const num = $("th-ach");
    const show = () => {
        num.value = t.ach;
        sel.value = ACH_PRESETS.some((p) => p.ach === t.ach) ? String(t.ach) : "";
        $("th-method").value = t.method;
        $("th-heat").value = t.heatingSetpoint;
        $("th-cool").value = t.coolingSetpoint;
        $("th-mass").value = t.mass;
        $("th-shade").value = t.overshading;
        for (const i of box.querySelectorAll("[data-use]")) i.value = t.internalGains[i.dataset.use];
        box.querySelector(".th-gains").hidden = t.method !== "monthly";
    };
    const changed = () => {
        Object.assign(t, normaliseGains(t));
        show();
        persist();
        renderThermal();
    };
    const set = (v) => {
        t.ach = Math.min(10, Math.max(0, Number(v) || 0));
        changed();
    };
    sel.onchange = () => sel.value && set(sel.value);
    num.onchange = () => set(num.value);
    $("th-method").onchange = (e) => ((t.method = e.target.value), changed());
    $("th-heat").onchange = (e) => ((t.heatingSetpoint = e.target.value), changed());
    $("th-cool").onchange = (e) => ((t.coolingSetpoint = e.target.value), changed());
    $("th-mass").onchange = (e) => ((t.mass = e.target.value), changed());
    $("th-shade").onchange = (e) => ((t.overshading = e.target.value), changed());
    for (const i of box.querySelectorAll("[data-use]")) i.onchange = () => ((t.internalGains = { ...t.internalGains, [i.dataset.use]: i.value }), changed());
    $("th-ig-reset").onclick = (e) => {
        e.preventDefault();
        t.internalGains = { ...INTERNAL_GAINS };
        changed();
    };
    show();
}

/** The method notes: they follow the method chosen. */
function thermalMethodHtml(monthly) {
    const t = state.project.thermal;
    const common = `<li><b>H = Σ U·A·f + 0.33 × n × V</b> W/K: fabric plus ventilation; 0.33 Wh/m³K is the heat capacity of air.</li>
        <li>A: walls, windows and roof from the massing; the ground floor counts once (its footprint). Upper and podium floors are internal.</li>
        <li>U: from each element's assembly (Constructions tab).</li>
        <li>f = ${GROUND_FACTOR} for the ground floor (warmer ground, soil not in its U-value), else 1.</li>
        <li>V = ${NET_VOLUME_FACTOR} × the built volume: the internal air volume.</li>`;
    if (!monthly)
        return `<ul class="th-method">
        <li><b>Q = 24 × DD × H / 1000</b> kWh/yr, with HDD for heating and CDD for cooling (Site tab, Climate).</li>${common}
        <li>Not included: internal and solar gains (heating is overstated and cooling understated, much so for offices), thermal bridges. Choose the monthly method to count them. The efficiency of the heating and cooling systems is applied on the Energy tab.</li>
    </ul>`;
    const z = OVERSHADING[t.overshading];
    return `<ul class="th-method">
        <li>Monthly quasi-steady-state method (SAP 10.2 sections 6 and 8, Tables 9a and 10a; the monthly method of EN ISO 13790), per building, with each month's mean outdoor temperature T<sub>e</sub> and solar radiation (Site tab, Climate).</li>
        <li><b>Heating</b> = 0.024 × days × (L − η·G), L = H × (${fmt(t.heatingSetpoint, 1)} °C − T<sub>e</sub>): losses less the gains that are useful.</li>
        <li><b>Cooling</b> = 0.024 × days × (G − η·L), L = H × (${fmt(t.coolingSetpoint, 1)} °C − T<sub>e</sub>): gains less the losses that are useful, cooled all day.</li>
        <li><b>η</b>: utilisation factor from γ = G/L and a = 1 + τ/15, with the time constant τ = C<sub>m</sub> / (3.6 × H) h and C<sub>m</sub> = ${THERMAL_MASS[t.mass].tmp} kJ/m²K × GFA (${esc(THERMAL_MASS[t.mass].label.split(":")[0].toLowerCase())} mass). Heating η = (1 − γ<sup>a</sup>) / (1 − γ<sup>a+1</sup>).</li>
        <li><b>Solar gains</b> = Σ 0.9 × A<sub>w</sub> × g⊥ × (1 − frame share) × Z × I: each façade's windows by their true bearing, I the radiation on the vertical plane (the PV method, isotropic sky); g⊥ and the frame share from the window assembly (g⊥ estimated from the panes by SAP Table 6b when not declared); Z = ${z.heating} for heating, ${z.cooling} for cooling (${esc(z.label.split(":")[0].toLowerCase())} overshading).</li>
        <li><b>Internal gains</b>: W/m² by use × GFA by use (estimates, set above).</li>${common}
        <li>Not included: thermal bridges, shading devices (blinds, overhangs) beyond the overshading factor, set-back periods, gains from pumps and fans. The efficiency of the heating and cooling systems is applied on the Energy tab.</li>
    </ul>`;
}

function renderThermal() {
    const climate = siteClimate();
    const all = state.project.buildings.map((b) => ({ b, h: heatLossOf(b) })).filter((x) => x.h);
    for (const x of all) x.d = demandOf(x.b, x.h);
    const H = all.reduce((s, x) => s + x.h.H, 0);
    const gfa = all.reduce((s, x) => s + x.h.gfa, 0);
    const complete = all.every((x) => x.h.complete);
    const solarComplete = all.every((x) => !x.d?.solar || x.d.solar.complete);
    const plus = (ok) => (ok ? "" : `<span class="as-plus">+</span>`);
    const siteTab = (text) => `<a href="#" data-tab-link="site">${text}</a>`;
    const constructionsTab = `<a href="#" data-tab-link="constructions">Constructions</a>`;
    const d = climate ? sumDemands(all.map((x) => x.d)) : null;
    const monthly = d ? d.method === "monthly" : state.project.thermal.method === "monthly";

    let head;
    if (climate) {
        const { hdd, cdd, period } = climate;
        head = monthly
            ? `<p class="th-climate">Monthly temperatures and solar radiation · <b>${fmt(climate.temperature.annualMean, 1)} °C</b> mean${climate.radiation ? ` · <b>${fmt(climate.radiation.annual)}</b> kWh/m²·yr horizontal` : ""} · ${period.start}–${period.end} · ${siteTab("change")}</p>`
            : `<p class="th-climate"><b>HDD${fmt(hdd.base, 1)} ${fmt(hdd.annual)}</b> · <b>CDD${fmt(cdd.base, 1)} ${fmt(cdd.annual)}</b> K·day/yr · ${period.start}–${period.end} · ${siteTab("change")}</p>`;
    } else {
        const site = state.project.site;
        head = `<p class="th-climate">${site.name || site.place ? "Waiting for the site's climate data" : "Set the site's location"} on the ${siteTab("Site")} tab to get its climate.</p>`;
    }
    const kpi = (cls, v, unit, label, title = "") =>
        `<div class="kpi ${cls}" title="${esc(title)}"><div class="v">${v}${unit ? ` <span class="u">${unit}</span>` : ""}</div><div class="l">${label}</div></div>`;
    const dash = "–";
    const ok = complete && solarComplete;
    const [hv, hu] = d ? energy(d.heating) : [dash, ""];
    const [cv, cu] = d ? energy(d.cooling) : [dash, ""];
    const gainKpis =
        d?.method === "monthly"
            ? ((sv, su) => kpi("", sv + plus(solarComplete), `${su}/yr`, "Solar gains through windows", "Σ 0.9 × A × g × (1 − frame) × Z × I, with the heating overshading factor"))(...energy(d.solarHeating)) +
              ((iv, iu) => kpi("", iv, `${iu}/yr`, "Internal gains", "W/m² by use × GFA, all year"))(...energy(d.internal))
            : "";
    $("thermal").innerHTML =
        head +
        `<div class="kpis">
            ${kpi("th-heat", hv + plus(ok), hu ? `${hu}/yr` : "", "Heating demand, all buildings", monthly ? "Monthly: losses less useful gains" : "24 × HDD × H / 1000")}
            ${kpi("th-heat", d && gfa ? fmt(d.heating / gfa) + plus(ok) : dash, "", "kWh/m² GFA·yr, heating")}
            ${kpi("th-cool", cv + plus(ok), cu ? `${cu}/yr` : "", "Cooling demand, all buildings", monthly ? "Monthly: gains less useful losses" : "24 × CDD × H / 1000, with no internal or solar gains")}
            ${kpi("th-cool", d && gfa ? fmt(d.cooling / gfa) + plus(ok) : dash, "", "kWh/m² GFA·yr, cooling")}
            ${gainKpis}
            ${kpi("", fmt(H) + plus(complete), "W/K", "Heat loss coefficient H", "Fabric Σ U·A·f plus ventilation 0.33·n·V")}
            ${kpi("", gfa ? fmt(H / gfa, 2) + plus(complete) : dash, "W/m²K", "H per m² GFA")}
        </div>` +
        (complete ? "" : `<p class="note"><span class="as-plus">+</span> incomplete: an envelope element has no U-value. Choose its assembly on the ${constructionsTab} tab.</p>`) +
        (solarComplete ? "" : `<p class="note"><span class="as-plus">+</span> incomplete: a building's windows have no assembly, so no solar gains are counted through them (${constructionsTab} tab).</p>`) +
        (all.some((x) => x.d?.fallback) ? `<p class="note">The climate data has no monthly temperatures: degree days are used, with no gains.</p>` : "") +
        (all.some((x) => x.d?.noRadiation) ? `<p class="note">The climate data has no solar radiation: no solar gains are counted.</p>` : "") +
        `<p class="note">This is the buildings' demand. For the energy the heating and cooling systems use, see the <a href="#" data-right-tab-link="energy">Energy</a> tab.</p>`;

    // Heat loss, gains and monthly demand: the selected building, else all buildings.
    const sel = selected();
    const one = sel && all.find((x) => x.b === sel);
    let loss;
    if (one) {
        const { h, d: bd } = one;
        loss = `<table class="metrics grid thermal-table"><tr><th>${esc(sel.name)}</th><th>m²</th><th>U</th><th>W/K</th></tr>${h.rows
            .map((r) => {
                const label = r.f === 1 ? esc(r.slot.label) : `${esc(r.slot.label)} ×${r.f}`;
                const tip = r.override ? "Existing element, kept or partly replaced (Reuse window)" : (r.assembly?.name ?? (r.missing ? "Assembly not found" : r.id ? "No U-value for this assembly" : "No assembly chosen"));
                return `<tr${r.H == null ? ` class="unset"` : ""} title="${esc(tip)}"><td>${label}</td><td>${fmt(r.area)}</td><td>${r.U == null ? "–" : fmt(r.U, 2)}</td><td>${r.H == null ? "–" : fmt(r.H)}</td></tr>`;
            })
            .join("")}
            <tr class="sub"><td>Fabric</td><td></td><td></td><td>${fmt(h.Ht)}${plus(h.complete)}</td></tr>
            <tr title="0.33 × n × V, V = ${NET_VOLUME_FACTOR} × built volume"><td>Ventilation</td><td>${fmt(h.airVolume)} m³</td><td>n ${fmt(h.ach, 2)}</td><td>${fmt(h.Hv)}</td></tr>
            <tr class="total"><td>Total H</td><td></td><td></td><td>${fmt(h.H)}${plus(h.complete)}</td></tr></table>
            <p class="note">${bd ? `Heating ${energyText(bd.heating)}/yr (${fmt(h.gfa ? bd.heating / h.gfa : 0)} kWh/m²) · cooling ${energyText(bd.cooling)}/yr (${fmt(h.gfa ? bd.cooling / h.gfa : 0)} kWh/m²). ` : ""}U in W/m²K; ×${GROUND_FACTOR}: ground temperature factor.</p>` +
            (bd?.method === "monthly" ? gainsTable(sel, bd) : "");
    } else if (all.length) {
        loss = `<table class="metrics grid thermal-table"><tr><th>Building</th><th>W/K</th><th>Heat</th><th>Cool</th></tr>${all
            .sort((a, b) => b.h.H - a.h.H)
            .map(({ b, h, d: bd }) => `<tr><td>${esc(b.name)}</td><td>${fmt(h.H)}${plus(h.complete)}</td><td>${bd ? energyText(bd.heating) : "–"}</td><td>${bd ? energyText(bd.cooling) : "–"}</td></tr>`)
            .join("")}</table><p class="note">Per year. Select a building for its elements, windows and gains.</p>`;
    } else loss = `<p class="empty">No buildings yet.</p>`;
    $("thermal-loss").innerHTML = loss;

    const md = one ? one.d : d;
    const how = md?.method === "monthly" ? "monthly method with solar and internal gains" : "degree days of each month × H";
    $("thermal-monthly").innerHTML = md ? monthlyChart(md) + `<p class="note">${one ? esc(sel.name) : "All buildings"} · ${how}</p>` : `<p class="empty">Needs the site's climate.</p>`;
    $("thermal-method").innerHTML = thermalMethodHtml(monthly);

    bindTabLinks(".for-thermal");
    renderEnergy();
}

/** A building's windows by orientation with their solar gains, and the gains that offset its heating. */
function gainsTable(b, d) {
    const s = d.solar;
    const solarOf = solarOfFor(b);
    const glazing = ["window", "podiumWindow"]
        .filter((k) => (state.built.get(b.id)?.result.metrics.windowElements ?? []).some((w) => w.slot === k))
        .map((k) => {
            const x = solarOf(k);
            const a = carbon.calc?.(slotAssembly(b, SLOTS.find((q) => q.key === k)))?.assembly;
            const sol = windowSolar(a);
            const label = k === "window" ? "Windows" : "Podium windows";
            if (!x) return `${label}: no glazing`;
            return sol && x.frame === sol.frame && x.g === sol.g
                ? `${label}: g⊥ ${fmt(x.g, 2)}${sol.source === "declared" ? "" : " (estimated)"}, glazed ${fmt((1 - x.frame) * 100)} %`
                : `${label}: g⊥ × glazed share ${fmt(x.g * (1 - x.frame), 2)} (kept and new glazing)`;
        });
    const rows = s
        ? ORIENTATIONS.filter((k) => s.byOrientation[k].area >= 0.01)
              .map((k) => `<tr><td>${k}</td><td>${fmt(s.byOrientation[k].area)}</td><td>${energyText(s.byOrientation[k].annual)}</td><td>${fmt(s.byOrientation[k].annual / s.byOrientation[k].area)}</td></tr>`)
              .join("")
        : "";
    const share = d.heating + d.usefulGains > 0 ? d.usefulGains / (d.heating + d.usefulGains + 1e-9) : 0;
    return `<h3 class="th-sub">Windows and gains</h3>` +
        (s
            ? `<table class="metrics grid thermal-table"><tr><th>Facing</th><th>m²</th><th>Solar/yr</th><th>kWh/m²</th></tr>${rows || `<tr><td colspan="4">No windows</td></tr>`}</table>
        <p class="note">Solar gains through the glass, before overshading. ${glazing.map(esc).join(" · ")}</p>`
            : `<p class="note">No solar radiation in the climate data: no solar gains.</p>`) +
        `<p class="note">Gains: solar ${energyText(d.solarHeating)}/yr (after overshading) and internal ${energyText(d.internal)}/yr. Useful for heating: ${energyText(d.usefulGains)}/yr, ${fmt(share * 100)} % of the heat needed. Time constant τ ${fmt(d.tau)} h.</p>`;
}

/** Links inside a right-panel tab that open another tab: data-tab-link (left panel) or data-right-tab-link. */
/** Open the Reuse or Compare window (closing any other) and draw it. */
function openTool(name) {
    const d = $(`${name}-dialog`);
    for (const other of document.querySelectorAll("dialog[open]")) if (other !== d) other.close();
    if (!d.open) d.showModal();
    if (name === "reuse") {
        renderReuse();
        renderReuseResults();
    } else renderCompare();
}

function bindTabLinks(scope) {
    for (const a of document.querySelectorAll(`${scope} [data-tab-link]`)) {
        a.onclick = (e) => {
            e.preventDefault();
            a.closest("dialog")?.close(); // a link in the Reuse or Compare window goes back to the panels
            setTab(a.dataset.tabLink);
        };
    }
    for (const a of document.querySelectorAll(`${scope} [data-open]`)) {
        a.onclick = (e) => {
            e.preventDefault();
            openTool(a.dataset.open);
        };
    }
    for (const a of document.querySelectorAll(`${scope} [data-right-tab-link]`)) {
        a.onclick = (e) => {
            e.preventDefault();
            a.closest("dialog")?.close();
            setRightTab(a.dataset.rightTabLink);
        };
    }
}

// ---------- UI: delivered energy (right panel, Energy tab) ----------

const END_USE_COLORS = { heating: "var(--th-heat)", cooling: "var(--th-cool)", auxiliary: "var(--en-aux)" };

function renderEnergy() {
    const climate = siteClimate();
    const plus = (ok) => (ok ? "" : `<span class="as-plus">+</span>`);
    const siteTab = (text) => `<a href="#" data-tab-link="site">${text}</a>`;
    const systemsTab = `<a href="#" data-tab-link="systems">Systems</a>`;
    const all = state.project.buildings
        .map((b) => ({ b, h: heatLossOf(b) }))
        .filter((x) => x.h)
        .map((x) => ({ ...x, d: deliveredOf(x.b), pv: pvOf(x.b) }))
        // net: delivered energy with self-used PV taken off the electricity, for operational carbon.
        .map((x) => ({ ...x, net: x.pv && x.d ? netOfPv(x.d, x.pv.monthly) : x.d }));
    const gfa = all.reduce((s, x) => s + x.h.gfa, 0);
    const site = sumDelivered(all.map((x) => x.d));
    const thermalComplete = all.every((x) => x.h.complete);
    const complete = !!site && site.complete && thermalComplete;

    let head = "";
    if (!hvac.db) head = `<p class="th-climate">${esc(hvac.error ?? "Loading systems…")}</p>`;
    else if (!climate) {
        const s = state.project.site;
        head = `<p class="th-climate">${s.name || s.place ? "Waiting for the site's climate data" : "Set the site's location"} on the ${siteTab("Site")} tab to get its heating and cooling demand.</p>`;
    }
    const kpi = (cls, v, unit, label, title = "") =>
        `<div class="kpi ${cls}" title="${esc(title)}"><div class="v">${v}${unit ? ` <span class="u">${unit}</span>` : ""}</div><div class="l">${label}</div></div>`;
    const dash = "–";
    const pair = (kWh) => (site ? energy(kWh) : [dash, ""]);
    const [tv, tu] = pair(site?.annual ?? 0);
    const [hv, hu] = pair(site?.byEndUse.heating.annual ?? 0);
    const [cv, cu] = pair(site?.byEndUse.cooling.annual ?? 0);
    // "Heating, electricity", or just "Heating" when nothing is delivered or the buildings use several carriers.
    const useLabel = (label, u) => (u?.carrier ? `${label}, ${CARRIERS[u.carrier].label.toLowerCase()}` : u?.annual ? `${label}, several carriers` : label);
    let html =
        head +
        `<div class="kpis">
            ${kpi("", tv + (site ? plus(complete) : ""), tu ? `${tu}/yr` : "", "Delivered energy, all buildings", "Heating and cooling demand ÷ system efficiency, plus fans and pumps")}
            ${kpi("", site && gfa ? fmt(site.annual / gfa) + plus(complete) : dash, "", "kWh/m² GFA·yr")}
            ${kpi("th-heat", hv + (site ? plus(complete) : ""), hu ? `${hu}/yr` : "", useLabel("Heating", site?.byEndUse.heating))}
            ${kpi("th-cool", cv + (site ? plus(complete) : ""), cu ? `${cu}/yr` : "", useLabel("Cooling", site?.byEndUse.cooling))}
        </div>`;
    if (site && !site.complete) html += `<p class="note"><span class="as-plus">+</span> incomplete: a building with heating or cooling demand has no system. Choose one on the ${systemsTab} tab.</p>`;
    if (site && !thermalComplete) html += `<p class="note"><span class="as-plus">+</span> incomplete: an envelope element has no U-value, so the demand itself is incomplete (see the <a href="#" data-right-tab-link="thermal">Thermal</a> tab).</p>`;
    $("energy").innerHTML = html;

    // Tables give numbers only, in one unit named in the header, so they fit the narrow panel.
    const scale = (maxKWh) => {
        const k = maxKWh >= 1000 ? 1000 : 1;
        return { unit: k > 1 ? "MWh" : "kWh", cell: (kWh) => (kWh ? fmt(kWh / k, k > 1 && kWh / k < 100 ? 1 : 0) : "–") };
    };

    // By carrier: one row per carrier in use, split by end use.
    if (site && Object.keys(site.byCarrier).length) {
        // Each carrier's share of each end use, from the buildings that use it.
        const split = {};
        for (const { d } of all) {
            if (!d) continue;
            for (const [k, u] of Object.entries(d.byEndUse)) {
                if (!u.carrier || !u.annual) continue;
                (split[u.carrier] ??= { heating: 0, cooling: 0, auxiliary: 0 })[k] += u.annual;
            }
        }
        const { unit, cell } = scale(site.annual);
        // Fans and pumps only get a column when some system has auxiliary electricity.
        const uses = Object.keys(END_USES).filter((u) => u !== "auxiliary" || site.byEndUse.auxiliary.annual > 0);
        $("energy-carriers").innerHTML = `<table class="metrics grid energy-table"><tr><th>${unit}/yr</th>${uses.map((u) => `<th>${END_USES[u].label}</th>`).join("")}<th>Total</th></tr>
            ${Object.entries(site.byCarrier)
                .map(([k, c]) => `<tr><td>${CARRIERS[k].label}</td>${uses.map((u) => `<td>${cell(split[k]?.[u])}</td>`).join("")}<td>${cell(c.annual)}</td></tr>`)
                .join("")}
            <tr class="total"><td>Total</td>${uses.map((u) => `<td>${cell(site.byEndUse[u].annual)}</td>`).join("")}<td>${cell(site.annual)}${plus(complete)}</td></tr></table>
            <p class="note">Delivered to the buildings, per year. Fuels on their gross calorific value.</p>`;
    } else $("energy-carriers").innerHTML = `<p class="empty">${site ? "No delivered energy: no system is set, or there is no demand." : "Needs the site's climate and the systems data."}</p>`;

    // The selected building's systems, else delivered energy per building.
    const sel = selected();
    const one = sel && all.find((x) => x.b === sel);
    let detail;
    if (one && one.d) {
        const d = one.d;
        const { unit, cell } = scale(Math.max(d.annual, d.byEndUse.heating.demand, d.byEndUse.cooling.demand));
        const rows = SERVICES.map((service) => {
            const u = d.byEndUse[service];
            const name = u.system?.name ?? (u.missing ? `Missing: ${u.id}` : "No system chosen");
            const unset = !u.system && u.demand > 0;
            const eff = u.system && u.system.carrier !== "none" ? efficiencyText(u.system.metric, u.efficiency) + (u.overridden ? " (own)" : "") : "–";
            return `<tr${unset ? ` class="unset"` : ""}><td>${END_USES[service].label}</td><td>${cell(u.demand)}</td><td>${eff}</td><td>${u.system?.carrier === "none" ? "none" : cell(u.annual)}</td></tr>
                <tr${unset ? ` class="unset"` : ""}><td class="sys" colspan="4">${esc(name)}${u.carrier ? ` · ${CARRIERS[u.carrier].label.toLowerCase()}` : ""}</td></tr>`;
        }).join("");
        const aux = d.byEndUse.auxiliary.annual ? `<tr><td>Fans and pumps</td><td></td><td></td><td>${cell(d.byEndUse.auxiliary.annual)}</td></tr>` : "";
        detail = `<table class="metrics grid energy-table"><tr><th>${esc(sel.name)}</th><th>Demand</th><th>Efficiency</th><th>Delivered</th></tr>${rows}${aux}
            <tr class="total"><td>Total</td><td></td><td></td><td>${cell(d.annual)}${plus(d.complete && one.h.complete)}</td></tr></table>
            <p class="note">${unit} per year. ${one.h.gfa ? `${fmt(d.annual / one.h.gfa)} kWh/m² GFA. ` : ""}Change the systems on the ${systemsTab} tab.</p>`;
    } else if (!sel && all.some((x) => x.d)) {
        const { unit, cell } = scale(Math.max(...all.map((x) => x.d?.annual ?? 0)));
        detail = `<table class="metrics grid energy-table"><tr><th>${unit}/yr</th><th>Heating</th><th>Cooling</th><th>Total</th></tr>${all
            .filter((x) => x.d)
            .sort((a, b) => b.d.annual - a.d.annual)
            .map(({ b, d, h }) => `<tr><td>${esc(b.name)}</td><td>${cell(d.byEndUse.heating.annual)}</td><td>${cell(d.byEndUse.cooling.annual)}</td><td>${cell(d.annual)}${plus(d.complete && h.complete)}</td></tr>`)
            .join("")}</table><p class="note">Select a building for its systems.</p>`;
    } else detail = `<p class="empty">${all.length ? "Needs the site's climate and the systems data." : "No buildings yet."}</p>`;
    $("energy-building").innerHTML = detail;

    const md = one ? one.d : site;
    $("energy-monthly").innerHTML = md && md.annual
        ? stackedMonthlyChart(md.byEndUse) + `<p class="note">${one ? esc(sel.name) : "All buildings"} · delivered energy per month, by end use</p>`
        : `<p class="empty">${md ? "No delivered energy." : "Needs the site's climate."}</p>`;

    $("energy-method").innerHTML = `<ul class="th-method">
        <li><b>Delivered = demand ÷ (seasonal efficiency × distribution efficiency)</b>, for heating and cooling, month by month, with the demand of the Thermal tab.</li>
        <li>Seasonal efficiency: SCOP for heat pumps, SEER for air conditioners and chillers, ηs for boilers (fuel on its gross calorific value). Choose the system per building on the Systems tab.</li>
        <li>Defaults are the minimum seasonal efficiencies of the EU ecodesign regulations (heat pump and chiller SCOP and SEER = ηs × 2.5), so most products do better. Enter a product's declared value on the Systems tab.</li>
        <li>Fans and pumps: auxiliary electricity as a share of demand, where a system's data gives one (none do by default).</li>
        <li>Not included: everything the Thermal tab leaves out (internal and solar gains, thermal bridges), hot water, lighting and appliances, part-load and climate effects on heat pump efficiency.</li>
        <li><b>Operational carbon = delivered energy × the emission factor of each carrier</b> at the site (EN 15978 stage B6), month by month. The factors follow the site's location; enter a factor of the project's own under Emission factors.</li>
        <li>Australia: the NGA Factors 2026 by state and territory: location-based scope 2 and scope 3 for grid electricity, scope 1 and scope 3 for fuels (gas scope 3 for metro networks).</li>
        <li>Other countries' electricity: Ember's emissions intensity of generation in the latest year, a life-cycle value not split by scope, without imports or grid losses. Fuels outside Australia: the UK government's 2026 conversion factors.</li>
        <li>Fuels per kWh of their gross calorific value, as the boiler efficiencies. Biomass: the biogenic CO2 of burning wood counts as zero; its methane and nitrous oxide count. District heat and cooling depend on the network: enter its factor.</li>
        <li>Not included: market-based factors (green power, certificates), hourly or marginal factors, future changes to the grid, and refrigerant leakage (stage B1).</li>
        <li><b>Roof PV = irradiation on the panels × kWp × (1 − system losses) × inverter efficiency × temperature factor</b>, month by month, for buildings with PV turned on (Systems tab). kWp = panel area × module efficiency.</li>
        <li>Irradiation on each roof plane from the site's monthly horizontal irradiation: diffuse share from Erbs et al. (1982), beam turned onto the plane over the average day, isotropic sky, ground albedo 0.2 (Duffie and Beckman). Within 4 % a year of PVWatts (hourly) for Melbourne, Madrid and Oslo.</li>
        <li>Panels follow pitched planes; on flat roofs they stand in rows facing the equator at the panel tilt, covering the row coverage share of the usable area. Planes facing away from the equator are left out unless all planes are chosen. Temperature: −0.37 %/K above 25 °C, cell temperature from the month's mean daily maximum and NOCT 45 °C.</li>
        <li><b>Self-use = the smaller of PV and the building's electricity each month</b>; the rest is exported. A monthly balance overstates self-use: PV made at noon can't run a heat pump at night. Only imported electricity counts in operational carbon.</li>
        <li>Export credit = exported kWh × the grid factor: the grid carbon the export may avoid, beyond the building's life cycle (like EN 15978 module D). It is shown apart and never subtracted.</li>
        <li>Not included: shading by other buildings and the site, snow, panel degradation over the years, and batteries. The PV's embodied carbon is on the Embodied tab.</li>
    </ul>`;
    renderPv(all, one);
    renderOperational(all, one);
    renderSiteGrid();
    renderSiteSolar();
    bindTabLinks(".for-energy");
    renderLifecycle(); // whole-life carbon follows the embodied and operational results
    updateSystemNumbers();
}

// ---------- UI: roof PV (right panel, Energy tab) ----------

/** The grid carbon exported PV may avoid, kgCO2e: exported kWh × the electricity factor (headline rate). */
function exportCredit(exportKWh) {
    const rate = headlineRate(siteFactors()?.electricity, state.project.energy.headline);
    return rate == null ? null : exportKWh * rate;
}

/** Roof PV on the Energy tab: generation, self-use, export and its credit, per building and per plane, and the monthly chart. */
function renderPv(all, one) {
    const systemsTab = `<a href="#" data-tab-link="systems">Systems</a>`;
    const withPv = all.filter((x) => x.pv);
    const anyOn = state.project.buildings.some((b) => b.pv?.enabled);
    const sum = (f) => withPv.reduce((s, x) => s + (f(x) ?? 0), 0);
    if (!withPv.length) {
        $("pv-energy").innerHTML = `<p class="empty">${anyOn ? "Needs the site's climate (Site tab) for the sunshine." : `No PV. Turn it on per building on the ${systemsTab} tab.`}</p>`;
        $("pv-monthly").innerHTML = `<p class="empty">No PV.</p>`;
        return;
    }
    const gen = sum((x) => x.pv.annual);
    const selfUse = sum((x) => x.net?.pv.selfUseAnnual);
    const exp = sum((x) => x.net?.pv.exportAnnual ?? x.pv.annual);
    const kWp = sum((x) => x.pv.kWp);
    const credit = exportCredit(exp);
    const kpi = (cls, [v, u], label, title = "") => `<div class="kpi ${cls}" title="${esc(title)}"><div class="v">${v}${u ? ` <span class="u">${u}/yr</span>` : ""}</div><div class="l">${label}</div></div>`;
    const short = HEADLINES[state.project.energy.headline].short;
    let html = `<div class="kpis">
        ${kpi("pv-gen", energy(gen), `PV generation, ${fmt(kWp, kWp < 100 ? 1 : 0)} kWp`, "Electricity the roof panels make in a year")}
        ${kpi("", energy(selfUse), `Self-used, ${fmt(gen ? (selfUse / gen) * 100 : 0)} %`, "PV used in the building, balanced month by month: an upper bound")}
        ${kpi("", energy(exp), "Exported", "PV beyond the building's electricity use in each month")}
        ${kpi("", credit == null ? ["–", ""] : carbonPair(credit), "Export credit, not subtracted", `Exported kWh × the grid factor (${short}): grid carbon the export may avoid, shown apart like EN 15978 module D`)}
    </div>
    <p class="note">Self-use is balanced month by month, so it is an upper bound: PV made at noon can't run a heat pump at night. Only imported electricity counts in operational carbon; the export credit is shown apart and never subtracted.</p>`;
    const cell = (kWh) => (kWh ? fmt(kWh / 1000, kWh < 100000 ? 1 : 0) : "–");
    if (one?.pv) {
        const pv = one.pv;
        const compass = (deg) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(deg / 45) % 8];
        const rows = pv.planes
            .map((p) => {
                const name = p.flat ? "Flat" : `${fmt(p.tilt)}° ${compass(p.bearing)}`;
                const panels = p.used ? (p.flat ? `rows ${fmt(p.panelTilt)}° ${compass(p.panelBearing)}` : "on the plane") : esc(p.reason);
                return `<tr${p.used ? "" : ` class="unset"`}><td>${name}</td><td>${fmt(p.area)}</td><td>${p.used ? fmt(p.kWp, 1) : "–"}</td><td>${p.used ? cell(p.annual) : "–"}</td></tr><tr${p.used ? "" : ` class="unset"`}><td class="sys" colspan="4">${panels}${p.used ? ` · ${fmt(p.poaMonthly.reduce((a, b) => a + b, 0))} kWh/m² on the panels` : ""}</td></tr>`;
            })
            .join("");
        html += `<table class="metrics grid energy-table"><tr><th>${esc(one.b.name)}</th><th>m² roof</th><th>kWp</th><th>MWh/yr</th></tr>${rows}
            <tr class="total"><td>Total</td><td>${fmt(pv.panelArea)} m² panels</td><td>${fmt(pv.kWp, 1)}</td><td>${cell(pv.annual)}</td></tr></table>
            <p class="note">${fmt(pv.specificYield)} kWh/kWp·yr · inverter about ${fmt(pv.inverterKw, 1)} kW AC (DC/AC 1.2). Change the panels on the ${systemsTab} tab.</p>`;
    } else if (withPv.length > 1 || !one) {
        html += `<table class="metrics grid energy-table"><tr><th>MWh/yr</th><th>kWp</th><th>PV</th><th>Self-used</th><th>Exported</th></tr>${withPv
            .map((x) => `<tr><td>${esc(x.b.name)}</td><td>${fmt(x.pv.kWp, 1)}</td><td>${cell(x.pv.annual)}</td><td>${cell(x.net?.pv.selfUseAnnual)}</td><td>${cell(x.net?.pv.exportAnnual ?? x.pv.annual)}</td></tr>`)
            .join("")}</table><p class="note">${one ? `${esc(one.b.name)} has no PV. ` : ""}Select a building with PV for its roof planes.</p>`;
    }
    $("pv-energy").innerHTML = html;

    // Monthly: the selected building if it has PV, else all buildings with PV.
    const subset = one?.pv ? [one] : withPv;
    const months = (f) => MONTHS_FULL.map((_, i) => subset.reduce((s, x) => s + (f(x)?.[i] ?? 0), 0));
    const series = {
        use: months((x) => x.d?.byCarrier.electricity?.monthly),
        pv: months((x) => x.pv.monthly),
        selfUse: months((x) => x.net?.pv.selfUse),
        export: months((x) => x.net?.pv.export ?? x.pv.monthly),
        import: months((x) => x.net?.pv.import),
    };
    $("pv-monthly").innerHTML = pvMonthlyChart(series) + `<p class="note">${one?.pv ? esc(one.b.name) : withPv.length > 1 ? "All buildings with PV" : esc(withPv[0].b.name)} · the building's electricity use (heating, cooling, fans and pumps) and PV generation per month</p>`;
}

/** Paired bars per month: electricity use and PV generation, with a table of the balance. */
function pvMonthlyChart(s) {
    const W = 252, Hh = 120, left = 30, bottom = 16, top = 6;
    const max = Math.max(1, ...s.use, ...s.pv);
    const mwh = max >= 1000;
    const k = mwh ? 1000 : 1;
    const step = niceStep(max / k / 3);
    const ticks = [];
    for (let v = 0; v <= max / k + 1e-9; v += step) ticks.push(v);
    const scaleMax = Math.max(max / k, ticks.at(-1));
    const y = (v) => top + (Hh - top - bottom) * (1 - v / scaleMax);
    const cw = (W - left) / 12;
    const bw = Math.max(2, cw / 2 - 2);
    let svg = `<svg class="th-chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Monthly electricity use and PV generation">`;
    for (const t of ticks) svg += `<line class="axis" x1="${left}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${left - 4}" y="${y(t) + 3}" text-anchor="end">${fmt(t, step < 1 ? 1 : 0)}</text>`;
    for (let i = 0; i < 12; i++) {
        const x = left + i * cw + cw / 2;
        const bar = (v, x0, color) => {
            const h = y(0) - y(v / k);
            return h > 0 ? `<path fill="${color}" d="${topRounded(x0, y(v / k), bw, h, 4)}"/>` : "";
        };
        svg += bar(s.use[i], x - bw - 1, "var(--pv-use)") + bar(s.pv[i], x + 1, "var(--pv-gen)");
        svg += `<rect x="${left + i * cw}" y="${top}" width="${cw}" height="${Hh - top - bottom}" fill="transparent"><title>${MONTHS_FULL[i]}: electricity ${energyText(s.use[i])}, PV ${energyText(s.pv[i])} (self-used ${energyText(s.selfUse[i])}, exported ${energyText(s.export[i])}, imported ${energyText(s.import[i])})</title></rect>`;
        svg += `<text x="${x}" y="${Hh - 4}" text-anchor="middle">${MONTH_LETTERS[i]}</text>`;
    }
    svg += `</svg>`;
    const legend = `<div class="th-legend"><span><i style="background:var(--pv-use)"></i>Electricity use</span><span><i style="background:var(--pv-gen)"></i>PV generation</span><span>${mwh ? "MWh" : "kWh"} per month</span></div>`;
    const cols = [["use", "Use"], ["pv", "PV"], ["selfUse", "Self-used"], ["export", "Exported"], ["import", "Imported"]];
    const total = (a) => a.reduce((t, v) => t + v, 0);
    const table = `<details class="en-values"><summary>Monthly values</summary><table class="metrics grid"><tr><th></th>${cols.map(([, l]) => `<th>${l}</th>`).join("")}</tr>${MONTHS_FULL.map(
        (m, i) => `<tr><td>${m.slice(0, 3)}</td>${cols.map(([c]) => `<td>${energyText(s[c][i])}</td>`).join("")}</tr>`,
    ).join("")}<tr class="total"><td>Year</td>${cols.map(([c]) => `<td>${energyText(total(s[c]))}</td>`).join("")}</tr></table></details>`;
    return svg + legend + table;
}

// ---------- UI: operational carbon (right panel, Energy tab) ----------

/** kgCO2e as people read it: kg below a tonne, else t. */
function carbonPair(kg) {
    if (kg < 1000) return [fmt(kg), "kgCO2e"];
    const t = kg / 1000;
    return [fmt(t, t < 100 ? 1 : 0), "tCO2e"];
}
const carbonText = (kg) => carbonPair(kg).join(" ");

/** The carrier whose factor form is open on the Energy tab, or null. */
let editingFactor = null;

/** Scope of a carrier's direct part: fuels burnt on site are scope 1, energy bought is scope 2. */
const directScope = (carrier) => (["electricity", "district_heat", "district_cooling"].includes(carrier) ? "scope 2" : "scope 1");

/** Where a factor comes from, for its row in the factors table. */
function factorWhere(carrier, f) {
    if (!f) return carrier.startsWith("district") ? "Depends on the network: enter its factor." : "No factor for this site: enter one.";
    if (f.overridden) {
        const def = f.default ? `default ${fmt(f.default.value, 3)} (${esc(f.default.area)}, ${esc(f.default.source.name)})` : "no default";
        return `This project${f.note ? `: ${esc(f.note)}` : ""} · ${def}`;
    }
    let split;
    if (f.combined) split = `${esc((f.basis ?? "combined").toLowerCase())}, not split by scope`;
    else split = `${directScope(carrier)} ${fmt(f.scope1_2, 3)} + scope 3 ${f.scope3 == null ? "not published" : fmt(f.scope3, 3)}`;
    const year = f.year && !String(f.source.name).includes(String(f.year)) ? `, ${f.year}` : "";
    return `${f.fallback ? "No factor for this country: " : ""}${esc(f.area)} · ${esc(f.source.name)}${year} · ${split}${f.note ? `<br>${esc(f.note)}` : ""}`;
}

/**
 * KPIs, carbon by carrier, the emission factors with their override forms, and monthly carbon.
 * `all`: [{ b, h, d }] per building with metrics; `one`: the selected building's entry, if any.
 */
function renderOperational(all, one) {
    const factors = siteFactors();
    const energy = state.project.energy;
    const headline = energy.headline;
    const plus = (ok) => (ok ? "" : `<span class="as-plus">+</span>`);
    const dash = "–";
    const ops = all.map((x) => ({ ...x, c: x.net && factors ? operationalCarbon(x.net, factors, { headline }) : null }));
    const site = sumOperational(ops.map((x) => x.c));
    const gfa = all.reduce((s, x) => s + x.h.gfa, 0);
    const thermalComplete = all.every((x) => x.h.complete);
    const complete = !!site && site.complete && thermalComplete;
    const label = (c) => CARRIERS[c].label.toLowerCase();
    const list = (cs) => cs.map(label).join(", ");

    // KPIs and notes.
    let html = "";
    if (!energyData.db) html = `<p class="th-climate">${esc(energyData.error ?? "Loading emission factors…")}</p>`;
    const kpi = (v, unit, l, title = "") => `<div class="kpi" title="${esc(title)}"><div class="v">${v}${unit ? ` <span class="u">${unit}</span>` : ""}</div><div class="l">${l}</div></div>`;
    const pair = (kg) => (site ? carbonPair(kg) : [dash, ""]);
    const [tv, tu] = pair(site?.kg ?? 0);
    const [d1, d1u] = pair(site?.scope1_2 ?? 0);
    const [d3, d3u] = pair(site?.scope3 ?? 0);
    html += `<div class="kpis">
        ${kpi(tv + (site ? plus(complete) : ""), tu ? `${tu}/yr` : "", `All buildings, ${HEADLINES[headline].short}`, "Delivered energy × the emission factor of each carrier")}
        ${kpi(site && gfa ? fmt(site.kg / gfa, 1) + plus(complete) : dash, "", "kgCO2e/m² GFA·yr")}
        ${kpi(d1, d1u ? `${d1u}/yr` : "", "Scope 1 and 2", "Fuel burnt on site (scope 1) and electricity or heat bought (scope 2)")}
        ${kpi(d3, d3u ? `${d3u}/yr` : "", "Scope 3", "Upstream: fuel extraction, processing and transport, and grid losses")}
    </div>
    <label class="op-headline">Headline total <select id="op-headline" title="What the headline counts; both parts are shown either way">${Object.entries(HEADLINES)
        .map(([k, h]) => `<option value="${k}"${k === headline ? " selected" : ""}>${h.label}</option>`)
        .join("")}</select></label>`;
    if (site) {
        const notes = [];
        if (site.missing.length) notes.push(`<span class="as-plus">+</span> no emission factor for ${list(site.missing)}, so it is not counted: enter one under Emission factors.`);
        if (site.partial.length && headline === "all") notes.push(`<span class="as-plus">+</span> scope 3 of ${list(site.partial)} is not published for this site, so it counts as 0.`);
        if (factors?.electricity?.fallback && site.byCarrier.electricity) notes.push(`<span class="as-plus">!</span> no grid factor for ${esc(siteArea(state.project.site).countryName ?? "this site's country")}: the world average is used. Enter the local grid's factor under Emission factors.`);
        if (site.unsplit > 0) notes.push(`${carbonText(site.unsplit)}/yr is in neither scope part: ${site.combined.length ? `${list(site.combined)} has a life-cycle factor that covers scopes ${site.combined.includes("electricity") ? "2" : "1"} and 3 together` : "a factor of this project's own is not split by scope"}.`);
        if (!site.complete && site.missing.length === 0 && !(site.partial.length && headline === "all")) notes.push(`<span class="as-plus">+</span> incomplete: a building with heating or cooling demand has no system.`);
        if (!thermalComplete) notes.push(`<span class="as-plus">+</span> incomplete: an envelope element has no U-value.`);
        const selfUse = all.reduce((s, x) => s + (x.net?.pv?.selfUseAnnual ?? 0), 0);
        if (selfUse > 0) notes.push(`After roof PV: ${energyText(selfUse)}/yr of self-used PV is taken off the grid electricity. Exported PV isn't subtracted (see Roof PV).`);
        html += notes.map((n) => `<p class="note">${n}</p>`).join("");
    }

    // Carbon by carrier, split by end use.
    if (site && Object.keys(site.byCarrier).length) {
        const split = {};
        for (const { c } of ops) {
            if (!c) continue;
            for (const [k, u] of Object.entries(c.byEndUse)) if (u.carrier && u.kg) (split[u.carrier] ??= { heating: 0, cooling: 0, auxiliary: 0 })[k] += u.kg;
        }
        const k = site.kg >= 1000 ? 1000 : 1;
        const cell = (kg) => (kg ? fmt(kg / k, k > 1 && kg / k < 100 ? 1 : 0) : "–");
        const uses = Object.keys(END_USES).filter((u) => u !== "auxiliary" || site.byEndUse.auxiliary?.kg > 0);
        html += `<table class="metrics grid energy-table"><tr><th>${k > 1 ? "tCO2e" : "kgCO2e"}/yr</th>${uses.map((u) => `<th>${END_USES[u].label}</th>`).join("")}<th>Total</th></tr>
            ${Object.entries(site.byCarrier)
                .map(([c, v]) => `<tr><td>${CARRIERS[c].label}</td>${uses.map((u) => `<td>${cell(split[c]?.[u])}</td>`).join("")}<td>${cell(v.kg)}</td></tr>`)
                .join("")}
            <tr class="total"><td>Total</td>${uses.map((u) => `<td>${cell(site.byEndUse[u]?.kg)}</td>`).join("")}<td>${cell(site.kg)}${plus(complete)}</td></tr></table>
            <p class="note">Per year, ${HEADLINES[headline].short}. Delivered energy${all.some((x) => x.pv) ? " (electricity net of self-used PV)" : ""} × each carrier's factor below.</p>`;
    } else if (energyData.db) html += `<p class="empty">${site ? "No delivered energy, so no operational carbon." : "Needs the site's climate and the systems data."}</p>`;
    $("op-carbon").innerHTML = html;
    const hsel = $("op-headline");
    if (hsel)
        hsel.onchange = () => {
            energy.headline = hsel.value;
            persist();
            renderEnergy();
        };

    // Emission factors: electricity always, the other carriers in use, and any the project sets.
    if (factors) {
        const shown = Object.keys(CARRIERS).filter((c) => c === "electricity" || site?.byCarrier[c] || site?.missing.includes(c) || energy.factors[c] || editingFactor === c);
        const rows = shown.map((c) => {
            const f = factors[c];
            const cls = !f || f.fallback ? ` class="unset"` : "";
            let row = `<tr${cls}><td>${CARRIERS[c].label}</td><td>${f ? fmt(f.value, 3) : "–"}</td><td><a href="#" data-factor-edit="${c}" title="Enter a factor of this project's own">${f?.overridden ? "edit" : f ? "change" : "enter"}</a></td></tr>
                <tr${cls}><td class="sys" colspan="3">${factorWhere(c, f)}</td></tr>`;
            if (editingFactor === c) {
                const own = energy.factors[c];
                row += `<tr class="op-edit"><td colspan="3"><div class="op-form" data-carrier="${c}">
                    <label>kgCO2e per kWh delivered<input type="number" name="value" min="0" max="5" step="0.001" value="${own ? own.value : ""}" placeholder="${f && !f.overridden ? fmt(f.value, 3) : ""}"></label>
                    <label>Source or note<input type="text" name="note" value="${esc(own?.note ?? "")}" placeholder="e.g. the supplier's or network's published factor"></label>
                    <p class="note">Counted in full in the headline, whatever scopes it covers.</p>
                    <div class="op-actions"><button type="button" data-op="save">Save</button>${own ? `<button type="button" data-op="clear">Use the default</button>` : ""}<button type="button" data-op="cancel">Cancel</button></div>
                </div></td></tr>`;
            }
            return row;
        });
        const sources = [...new Map(shown.map((c) => factors[c]).filter((f) => f?.source || f?.default?.source).map((f) => f.source ?? f.default.source).map((s) => [s.id, s])).values()];
        const credit = sources.length
            ? `<p class="note op-credit">Sources: ${sources.map((s) => (s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.attribution ?? s.name)}</a>` : esc(s.attribution ?? s.name))).join(" ")}</p>`
            : "";
        const place = siteArea(state.project.site);
        const s = state.project.site;
        const where = s.name || s.place ? `For ${esc([place.regionName, place.countryName].filter(Boolean).join(", ") || s.name || "the site")}, from the ${`<a href="#" data-tab-link="site">site's location</a>`}.` : `Set the site's location on the <a href="#" data-tab-link="site">Site</a> tab to choose its grid.`;
        $("op-factors").innerHTML = `<p class="note">${where}</p><table class="metrics grid energy-table op-factors"><tr><th>Carrier</th><th>kgCO2e/kWh</th><th></th></tr>${rows.join("")}</table>${credit}`;
        bindFactorForms();
    } else $("op-factors").innerHTML = `<p class="empty">${esc(energyData.error ?? "Loading emission factors…")}</p>`;

    // Monthly: the selected building, else all buildings.
    const oc = one ? ops.find((x) => x.b === one.b)?.c : site;
    const series = oc && Object.fromEntries(Object.keys(END_USES).map((k) => [k, { annual: oc.byEndUse[k]?.kg ?? 0, monthly: oc.byEndUse[k]?.monthly ?? Array(12).fill(0) }]));
    $("op-monthly").innerHTML = oc && oc.kg
        ? stackedMonthlyChart(series, CARBON_CHART) + `<p class="note">${one ? esc(one.b.name) : "All buildings"} · operational carbon per month, by end use (${HEADLINES[headline].short})</p>`
        : `<p class="empty">${oc ? ((one ? one.pv : all.some((x) => x.pv)) ? "No operational carbon: self-used PV covers the electricity in every month." : "No operational carbon.") : "Needs the site's climate, the systems and the emission factors."}</p>`;
}

/** The "change" links and the override form of the emission factors table. */
function bindFactorForms() {
    for (const a of document.querySelectorAll("#op-factors [data-factor-edit]")) {
        a.onclick = (e) => {
            e.preventDefault();
            editingFactor = editingFactor === a.dataset.factorEdit ? null : a.dataset.factorEdit;
            renderEnergy();
            document.querySelector(`#op-factors .op-form input[name="value"]`)?.focus();
        };
    }
    const form = document.querySelector("#op-factors .op-form");
    if (!form) return;
    const carrier = form.dataset.carrier;
    const value = form.querySelector('input[name="value"]');
    const note = form.querySelector('input[name="note"]');
    const done = (status) => {
        editingFactor = null;
        persist();
        renderEnergy();
        if (status) setStatus(status);
    };
    form.querySelector('[data-op="save"]').onclick = () => {
        const v = Number(value.value);
        if (value.value === "" || !(v >= 0 && v <= 5)) {
            value.setCustomValidity("Enter a factor from 0 to 5 kgCO2e/kWh");
            value.reportValidity();
            return;
        }
        state.project.energy.factors[carrier] = { value: v, note: note.value.trim() };
        done(`${CARRIERS[carrier].label}: ${fmt(v, 3)} kgCO2e/kWh, this project's own factor`);
    };
    value.oninput = () => value.setCustomValidity("");
    const clear = form.querySelector('[data-op="clear"]');
    if (clear)
        clear.onclick = () => {
            delete state.project.energy.factors[carrier];
            done(`${CARRIERS[carrier].label}: back to the site's default factor`);
        };
    form.querySelector('[data-op="cancel"]').onclick = () => {
        editingFactor = null;
        renderEnergy();
    };
    form.onkeydown = (e) => {
        if (e.key === "Enter") form.querySelector('[data-op="save"]').click();
        if (e.key === "Escape") form.querySelector('[data-op="cancel"]').click();
    };
}

/** The Site tab's line under the climate: which grid the site is on and its factor. */
function renderSiteGrid() {
    const p = $("site-grid");
    const s = state.project.site;
    const f = siteFactors()?.electricity;
    if (!f || !(s.name || s.place)) {
        p.innerHTML = "";
        return;
    }
    let where;
    if (f.overridden) where = "Grid electricity: this project's own factor";
    else if (f.fallback) where = `No grid factor for ${esc(siteArea(s).countryName ?? "this country")}: world average`;
    else where = `Grid electricity: ${esc(f.area)}`;
    const src = f.overridden ? "" : ` (${esc(f.source.name)}${f.year && !String(f.source.name).includes(f.year) ? `, ${f.year}` : ""})`;
    p.innerHTML = `${where} · <b>${fmt(f.value, 2)}</b> kgCO2e/kWh${src} · <a href="#" data-right-tab-link="energy">Energy tab</a>`;
    p.classList.toggle("warn", !!f.fallback);
    bindTabLinks("#site-grid");
}

/** The Site tab's line on sunshine: horizontal irradiation and the best equator-facing tilt, for PV. */
function renderSiteSolar() {
    const p = $("site-solar");
    const c = siteClimate();
    const rad = c?.radiation?.monthly;
    const lat = state.project.site.latitude;
    if (!rad || lat == null) {
        p.innerHTML = "";
        return;
    }
    if (solarCache.key !== `${lat}|${rad.join(",")}`) solarCache = { key: `${lat}|${rad.join(",")}`, best: optimalTilt(rad, lat) };
    const best = solarCache.best;
    const facing = equatorBearing(lat) === 0 ? "north" : "south";
    p.innerHTML = `Sunshine: <b>${fmt(c.radiation.annual ?? rad.reduce((a, b) => a + b, 0))}</b> kWh/m²·yr on the horizontal · <b>${fmt(best.annual)}</b> on panels tilted ${fmt(best.tilt)}° to the ${facing}, the best tilt`;
}

/** The best tilt for the site's sunshine, kept while the location stays. */
let solarCache = { key: null, best: null };

/** A rect with its top corners rounded: the free end of a bar, anchored to the baseline. */
function topRounded(x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/** Chart settings for delivered energy (the default) and operational carbon. */
const ENERGY_CHART = { text: (kWh) => energyText(kWh), units: ["kWh", "MWh"], what: "delivered", aria: "Monthly delivered energy by end use" };
const CARBON_CHART = { text: (kg) => carbonText(kg), units: ["kgCO2e", "tCO2e"], what: "operational carbon", aria: "Monthly operational carbon by end use" };

/** Per month as stacked bars by end use (heating, cooling, fans and pumps), with a table view; byEndUse: { annual, monthly }. */
function stackedMonthlyChart(byEndUse, { text, units, what, aria } = ENERGY_CHART) {
    const W = 252, Hh = 120, left = 30, bottom = 16, top = 6, gap = 2;
    const keys = Object.keys(END_USES).filter((k) => byEndUse[k].annual > 0);
    const totals = MONTH_LETTERS.map((_, i) => keys.reduce((s, k) => s + byEndUse[k].monthly[i], 0));
    const max = Math.max(1, ...totals);
    const mwh = max >= 1000;
    const k = mwh ? 1000 : 1;
    const step = niceStep(max / k / 3);
    const ticks = [];
    for (let v = 0; v <= max / k + 1e-9; v += step) ticks.push(v);
    const scaleMax = Math.max(max / k, ticks.at(-1));
    const y = (v) => top + (Hh - top - bottom) * (1 - v / scaleMax);
    const cw = (W - left) / 12;
    const bw = Math.max(4, cw - 6);
    let svg = `<svg class="th-chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="${aria}">`;
    for (const t of ticks) svg += `<line class="axis" x1="${left}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${left - 4}" y="${y(t) + 3}" text-anchor="end">${fmt(t, step < 1 ? 1 : 0)}</text>`;
    for (let i = 0; i < 12; i++) {
        const x = left + i * cw + (cw - bw) / 2;
        let base = 0;
        const segs = keys.map((key) => ({ key, v: byEndUse[key].monthly[i] / k })).filter((s) => s.v > 0);
        segs.forEach((s, j) => {
            const y0 = y(base);
            const y1 = y(base + s.v);
            base += s.v;
            // A 2 px gap above each segment that has another on top of it.
            const h = Math.max(0, y0 - y1 - (j < segs.length - 1 ? gap : 0));
            const yTop = j < segs.length - 1 ? y1 + gap : y1;
            const tip = `${MONTHS_FULL[i]}: ${END_USES[s.key].label.toLowerCase()} ${text(byEndUse[s.key].monthly[i])}`;
            const shape = j === segs.length - 1 ? `<path d="${topRounded(x, yTop, bw, h, 4)}"` : `<rect x="${x}" y="${yTop}" width="${bw}" height="${h}"`;
            svg += `${shape} fill="${END_USE_COLORS[s.key]}"><title>${tip}</title>${j === segs.length - 1 ? "</path>" : "</rect>"}`;
        });
        svg += `<rect x="${left + i * cw}" y="${top}" width="${cw}" height="${Hh - top - bottom}" fill="transparent"><title>${MONTHS_FULL[i]}: ${text(totals[i])} ${what}${segs.length > 1 ? ` (${segs.map((s) => `${END_USES[s.key].label.toLowerCase()} ${text(byEndUse[s.key].monthly[i])}`).join(", ")})` : ""}</title></rect>`;
        svg += `<text x="${left + i * cw + cw / 2}" y="${Hh - 4}" text-anchor="middle">${MONTH_LETTERS[i]}</text>`;
    }
    svg += `</svg>`;
    const legend = `<div class="th-legend">${keys.map((key) => `<span><i style="background:${END_USE_COLORS[key]}"></i>${END_USES[key].label}</span>`).join("")}<span>${units[mwh ? 1 : 0]} per month</span></div>`;
    const table = `<details class="en-values"><summary>Monthly values</summary><table class="metrics grid"><tr><th></th>${keys.map((key) => `<th>${END_USES[key].label}</th>`).join("")}<th>Total</th></tr>${MONTHS_FULL.map(
        (m, i) => `<tr><td>${m.slice(0, 3)}</td>${keys.map((key) => `<td>${text(byEndUse[key].monthly[i])}</td>`).join("")}<td>${text(totals[i])}</td></tr>`,
    ).join("")}</table></details>`;
    return svg + legend + table;
}

const MONTHS_FULL = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const MONTH_LETTERS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

/** Paired heating / cooling bars per month, kWh or MWh. */
function monthlyChart(d) {
    const W = 252, Hh = 120, left = 30, bottom = 16, top = 6;
    const max = Math.max(1, ...d.heatingMonthly, ...d.coolingMonthly);
    const mwh = max >= 1000;
    const k = mwh ? 1000 : 1;
    const step = niceStep(max / k / 3);
    const ticks = [];
    for (let v = 0; v <= max / k + 1e-9; v += step) ticks.push(v);
    const scaleMax = Math.max(max / k, ticks.at(-1));
    const y = (v) => top + (Hh - top - bottom) * (1 - v / scaleMax);
    const cw = (W - left) / 12;
    const bw = Math.max(2, cw / 2 - 2);
    let svg = `<svg class="th-chart" viewBox="0 0 ${W} ${Hh}" role="img" aria-label="Monthly heating and cooling demand">`;
    for (const t of ticks) svg += `<line class="axis" x1="${left}" x2="${W}" y1="${y(t)}" y2="${y(t)}"/><text x="${left - 4}" y="${y(t) + 3}" text-anchor="end">${fmt(t, step < 1 ? 1 : 0)}</text>`;
    for (let i = 0; i < 12; i++) {
        const x = left + i * cw + cw / 2;
        const h = d.heatingMonthly[i] / k;
        const c = d.coolingMonthly[i] / k;
        svg += `<rect fill="var(--th-heat)" x="${x - bw - 1}" y="${y(h)}" width="${bw}" height="${y(0) - y(h)}"><title>Heating ${energyText(d.heatingMonthly[i])}</title></rect>`;
        svg += `<rect fill="var(--th-cool)" x="${x + 1}" y="${y(c)}" width="${bw}" height="${y(0) - y(c)}"><title>Cooling ${energyText(d.coolingMonthly[i])}</title></rect>`;
        svg += `<text x="${x}" y="${Hh - 4}" text-anchor="middle">${MONTH_LETTERS[i]}</text>`;
    }
    svg += `</svg>`;
    return svg + `<div class="th-legend"><span><i style="background:var(--th-heat)"></i>Heating</span><span><i style="background:var(--th-cool)"></i>Cooling</span><span>${mwh ? "MWh" : "kWh"} per month</span></div>`;
}

/** 1, 2 or 5 × a power of ten, at least `raw`. */
function niceStep(raw) {
    const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
    return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw);
}

/** Façade and window area per orientation, for the selected building or else the whole site. */
function renderOrientation(m) {
    const north = state.project.site.north ?? 0;
    const rows = m ? [m] : results().map((r) => r.metrics);
    const wall = { N: 0, E: 0, S: 0, W: 0 };
    const win = { N: 0, E: 0, S: 0, W: 0 };
    for (const x of rows) {
        const o = byOrientation(x.facadeElements, north);
        for (const k of ORIENTATIONS) {
            wall[k] += o[k];
            win[k] += x.windowByOrientation?.[k] ?? o[k] * x.wwr;
        }
    }
    const row = (label, v) => `<tr><td>${label}</td>${ORIENTATIONS.map((k) => `<td>${fmt(v[k])}</td>`).join("")}</tr>`;
    $("orientation").innerHTML = `<table class="metrics grid"><tr><th>m²</th>${ORIENTATIONS.map((k) => `<th>${k}</th>`).join("")}</tr>
        ${row("Façade", wall)}${row("Windows", win)}</table>
        <p class="note">${m ? "Selected building" : "All buildings"} · true north at ${fmt(north)}° from +Y</p>`;
}

function renderLegend() {
    const existing = state.project.buildings.some(isExisting) ? [{ label: "Existing (reuse)", color: EXISTING_GREY }] : [];
    $("legend").innerHTML = [...Object.values(USES), { label: "Pitched roof", color: ROOF_COLOR }, ...existing]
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
    $("btn-add").onclick = () => {
        // Always the same starting point (15 x 30 m, two storeys, flat roof); everything is editable after.
        const used = state.project.buildings.map((b) => Number(/^Building (\d+)$/.exec(b.name)?.[1] ?? 0));
        // New buildings start with the selected building's assemblies, systems and PV (with none selected, the default systems and no PV).
        const b = newBuilding({ name: `Building ${Math.max(0, ...used) + 1}`, assemblies: selected()?.assemblies, systems: selected()?.systems ?? DEFAULT_SYSTEMS, pv: selected()?.pv });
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
    $("btn-reset").onclick = () => {
        if (!confirm("Reset the project and start from scratch?\n\nThe buildings, site, climate and thermal settings in this browser are replaced by the defaults, and the panels return to their first tabs. Save first to keep this project. Your own carbon factors and assemblies are kept.")) return;
        // The default project and panel layout, then a reload, so nothing of the old project stays in the page.
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalise(defaultProject())));
        localStorage.setItem(UI_KEY, JSON.stringify(defaultUi()));
        location.reload();
    };
    $("btn-save").onclick = () => download("rapid-carbon-project.json", JSON.stringify(state.project, null, 2), "application/json");
    $("btn-open").onclick = () => $("file-open").click();
    $("file-open").onchange = async (e) => {
        const file = e.target.files[0];
        e.target.value = "";
        if (!file) return;
        try {
            state.project = normalise(JSON.parse(await file.text()));
            persist();
            renderThermalInputs();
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
            download("rapid-carbon-model.step", step, "application/step");
            setStatus("STEP exported");
        } catch (e) {
            setStatus(`STEP export failed: ${e.message}`, true);
        } finally {
            arena.dispose();
        }
    };
    $("btn-csv").onclick = () => download("rapid-carbon-metrics.csv", metricsCsv(), "text/csv");
    // Reuse and Compare: optional tools, in windows opened from the top bar.
    $("btn-reuse").onclick = () => openTool("reuse");
    $("btn-compare").onclick = () => openTool("compare");
    for (const name of ["reuse", "compare"]) {
        const d = $(`${name}-dialog`);
        $(`${name}-close`).onclick = () => d.close();
        d.onclick = (e) => {
            if (e.target === d) d.close();
        };
    }
    $("btn-fit").onclick = () => viewer.fit();
}

/** Half extents of a building's rotated footprint bounding box. */
function halfExtents(b) {
    const a = (b.rotation * Math.PI) / 180;
    const w = b.width / 2;
    const d = (b.footprint === "round" ? b.width : b.depth) / 2;
    return [Math.abs(w * Math.cos(a)) + Math.abs(d * Math.sin(a)), Math.abs(w * Math.sin(a)) + Math.abs(d * Math.cos(a))];
}

/** First position on a 1 m grid inside the site where `b` keeps 2 m clear of every other building. */
function freeSpot(b) {
    const gap = 2;
    const [ex, ey] = halfExtents(b);
    const { width: W, depth: D } = state.project.site;
    const others = state.project.buildings.map((o) => [o.x, o.y, ...halfExtents(o)]);
    const clear = (x, y) => others.every(([ox, oy, oex, oey]) => Math.abs(ox - x) >= ex + oex + gap || Math.abs(oy - y) >= ey + oey + gap);
    for (let y = -D / 2 + ey + 1; y <= D / 2 - ey - 1; y += 1) {
        for (let x = -W / 2 + ex + 1; x <= W / 2 - ex - 1; x += 1) {
            if (clear(x, y)) return { x, y };
        }
    }
    // Site full: place it to the right of everything, outside the boundary.
    const right = Math.max(W / 2, ...others.map(([ox, , oex]) => ox + oex));
    return { x: right + ex + gap * 2, y: 0 };
}

/** CSV columns of a building's adaptive reuse: empty values for new build. */
function reuseCols(b) {
    const rc = reuseOf(b);
    const r = (v) => (v == null ? "" : Math.round(v * 100) / 100);
    if (!rc) return [false, "", "", "", "", "", "", ""];
    return [true, b.reuse.extent, b.reuse.age, r(rc.demolition.kg), r(rc.baseline.kg), r(rc.baseline.demolition.kg), r(rc.avoided.upfront), rc.avoided.complete];
}

function metricsCsv() {
    const uses = Object.keys(USES);
    const north = state.project.site.north ?? 0;
    const head = ["name", "footprint", "roof", "floors", "eave_height_m", "ridge_height_m", "footprint_m2", "gfa_m2", "volume_m3", "roof_volume_m3", "facade_m2", "wwr_pct", "window_mode", "window_m2", "partition_m2", "partition_length_m", "partition_quantity", ...ORIENTATIONS.map((o) => `facade_${o}_m2`), ...ORIENTATIONS.map((o) => `window_${o}_m2`), "roof_m2", ...uses.map((u) => `gfa_${u}_m2`), ...SLOTS.map((s) => `assembly_${s.key}`), ...SLOTS.map((s) => `carbon_${s.key}_kgco2e`), "carbon_kgco2e", "carbon_kgco2e_per_m2_gfa", "carbon_complete", "ach_per_h", "heat_loss_fabric_w_per_k", "heat_loss_ventilation_w_per_k", "heat_loss_w_per_k", "thermal_method", "internal_gains_kwh_per_yr", "solar_gains_kwh_per_yr", "heating_kwh_per_yr", "cooling_kwh_per_yr", "thermal_complete", "heating_system", "cooling_system", "heating_seasonal_efficiency", "cooling_seasonal_efficiency", ...Object.keys(END_USES).map((u) => `delivered_${u}_kwh_per_yr`), ...Object.keys(CARRIERS).map((c) => `delivered_${c}_kwh_per_yr`), "delivered_total_kwh_per_yr", "energy_complete", "pv_enabled", "pv_panel_m2", "pv_kwp", "pv_inverter_kw", "pv_generation_kwh_per_yr", "pv_specific_yield_kwh_per_kwp", "pv_self_use_kwh_per_yr", "pv_export_kwh_per_yr", "pv_export_credit_kgco2e_per_yr", "electricity_import_kwh_per_yr", ...PV_ITEMS.map((i) => `pv_carbon_${snake(i.key)}_kgco2e`), ...PV_ITEMS.map((i) => `pv_factor_${snake(i.key)}`), "pv_carbon_kgco2e", "pv_carbon_complete", "pv_carbon_payback_yr", "carbon_with_pv_kgco2e", "carbon_with_pv_kgco2e_per_m2_gfa", "lc_period_yr", ...STAGES.map((s) => `lc_${s.key.toLowerCase()}_kgco2e`), "lc_total_kgco2e", "lc_total_kgco2e_per_m2_gfa", "lc_d_kgco2e", "lc_crossover_yr", "lc_complete", ...Object.keys(CARRIERS).map((c) => `op_carbon_${c}_kgco2e_per_yr`), "op_carbon_scope1_2_kgco2e_per_yr", "op_carbon_scope3_kgco2e_per_yr", "op_carbon_unsplit_kgco2e_per_yr", "op_carbon_kgco2e_per_yr", "op_carbon_kgco2e_per_m2_gfa", "op_carbon_headline", "op_carbon_complete", ...Object.keys(CARRIERS).map((c) => `factor_${c}_kgco2e_per_kwh`), ...Object.keys(CARRIERS).map((c) => `factor_${c}_source`), "reuse_existing", "reuse_extent", "reuse_age_yr", "reuse_demolition_a5_kgco2e", "baseline_a1a3_kgco2e", "baseline_demolition_a5_kgco2e", "reuse_avoided_upfront_kgco2e", "reuse_complete"];
    const factors = siteFactors();
    const headline = state.project.energy.headline;
    const factorCols = Object.keys(CARRIERS).map((c) => factors?.[c]?.value ?? "").concat(
        Object.keys(CARRIERS).map((c) => {
            const f = factors?.[c];
            return !f ? "" : f.overridden ? `project${f.note ? `: ${f.note}` : ""}` : `${f.source.id}: ${f.area} ${f.year ?? ""}`.trim();
        }),
    );
    const climate = siteClimate();
    const lc = siteLifeCycle();
    const rows = state.project.buildings.map((b) => {
        const m = state.built.get(b.id)?.result.metrics;
        if (!m) return [b.name, b.footprint];
        const r = (n) => n.toFixed(2);
        const o = byOrientation(m.facadeElements, north);
        const c = carbonOf(b);
        const carbonCols = c ? [...c.rows.map((x) => (x.kg == null ? "" : r(x.kg))), r(c.kg), r(c.perGfa), c.complete] : SLOTS.map(() => "").concat(["", "", ""]);
        const h = heatLossOf(b);
        const td = climate ? demandOf(b, h) : null;
        const thermalCols = [h.ach, r(h.Ht), r(h.Hv), r(h.H), td?.method ?? "", td?.internal != null ? r(td.internal) : "", td?.solarHeating != null ? r(td.solarHeating) : "", td ? r(td.heating) : "", td ? r(td.cooling) : "", h.complete];
        const dl = deliveredOf(b);
        const effOf = (service) => {
            const s = hvac.db?.get(b.systems[service]);
            return s && s.carrier !== "none" ? seasonalEfficiency(s, b.systems[`${service}Efficiency`]) : "";
        };
        const energyCols = [
            b.systems.heating ?? "",
            b.systems.cooling ?? "",
            effOf("heating"),
            effOf("cooling"),
            ...Object.keys(END_USES).map((u) => (dl ? r(dl.byEndUse[u].annual) : "")),
            ...Object.keys(CARRIERS).map((c) => (dl ? r(dl.byCarrier[c]?.annual ?? 0) : "")),
            dl ? r(dl.annual) : "",
            dl ? dl.complete && h.complete : "",
        ];
        // Operational carbon counts imported electricity only: delivered minus self-used PV.
        const pv = pvOf(b);
        const net = pv && dl ? netOfPv(dl, pv.monthly) : dl;
        const credit = net?.pv ? exportCredit(net.pv.exportAnnual) : null;
        const pvCols = [
            b.pv.enabled,
            pv ? r(pv.panelArea) : "",
            pv ? r(pv.kWp) : "",
            pv ? r(pv.inverterKw) : "",
            pv ? r(pv.annual) : "",
            pv ? r(pv.specificYield) : "",
            net?.pv ? r(net.pv.selfUseAnnual) : "",
            net?.pv ? r(net.pv.exportAnnual) : "",
            credit != null ? r(credit) : "",
            net ? r(net.byCarrier.electricity?.annual ?? 0) : "",
        ];
        // Embodied carbon of the PV; the building's total with it (carbon_kgco2e excludes PV).
        const pc = pvCarbonOf(b);
        const payback = pc ? pvPayback(pc.kg, pc.pv.annual, headlineRate(factors?.electricity, headline)) : null;
        const pvCarbonCols = pc
            ? [...pc.rows.map((x) => (x.kg == null ? "" : r(x.kg))), ...pc.rows.map((x) => x.factorId), r(pc.kg), pc.complete, payback != null ? r(payback) : "", c ? r(c.kg + pc.kg) : "", c && m.gfa ? r((c.kg + pc.kg) / m.gfa) : ""]
            : [...PV_ITEMS.map(() => ""), ...PV_ITEMS.map(() => ""), "", "", "", c ? r(c.kg) : "", c ? r(c.perGfa) : ""];
        // Whole-life carbon by stage, with the Life cycle tab's settings.
        const lb = lc?.byBuilding.find((x) => x.id === b.id);
        const lcCols = lb
            ? [lc.period, ...STAGES.map((s) => r(lb.stages[s.key])), r(lb.total), r(lb.perGfa), r(lb.stages.D), lb.crossover ?? "", lb.complete]
            : [lc?.period ?? "", ...STAGES.map(() => ""), "", "", "", "", ""];
        const oc = net && factors ? operationalCarbon(net, factors, { headline }) : null;
        const opCols = oc
            ? [...Object.keys(CARRIERS).map((c) => r(oc.byCarrier[c]?.kg ?? 0)), r(oc.scope1_2), r(oc.scope3), r(oc.unsplit), r(oc.kg), r(h.gfa ? oc.kg / h.gfa : 0), headline, oc.complete && h.complete]
            : [...Object.keys(CARRIERS).map(() => ""), "", "", "", "", "", headline, ""];
        return [b.name, b.footprint, m.roofType, m.floors, r(m.height), r(m.ridgeHeight), r(m.footprintArea), r(m.gfa), r(m.volume), r(m.roofVolume), r(m.facadeArea), r(m.wwr * 100), b.windowMode, r(m.windowArea), r(m.partitionArea ?? 0), r(m.partitions?.length ?? 0), m.partitions?.source ?? "", ...ORIENTATIONS.map((k) => r(o[k])), ...ORIENTATIONS.map((k) => r(m.windowByOrientation?.[k] ?? o[k] * m.wwr)), r(m.roofArea), ...uses.map((u) => r(m.gfaByUse[u] ?? 0)), ...SLOTS.map((s) => b.assemblies[s.key] ?? ""), ...carbonCols, ...thermalCols, ...energyCols, ...pvCols, ...pvCarbonCols, ...lcCols, ...opCols, ...factorCols, ...reuseCols(b)];
    });
    const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v);
    return [head, ...rows].map((r) => r.map(esc).join(",")).join("\n");
}

// ---------- boot ----------

async function main() {
    bindActions();
    bindLayout();
    initFactorPanel({ setStatus });
    initAssemblyPanel({ setStatus, designTemperature: () => siteClimate()?.temperature?.designHeating ?? null });
    renderLegend();
    renderThermalInputs();
    renderSiteForm();
    renderBuildingForm();
    renderConstructions();
    renderSystems();
    renderOptionBar();
    loadCarbon(); // in the background, next to the kernel
    loadHvac();
    loadEnergyFactors();
    loadLifecycle();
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
