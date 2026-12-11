// App controller: project state, parameter UI, regeneration and exports.

import { ensureAssemblyDb, initAssemblyPanel, openAssemblies } from "./assemblyPanel.js";
import { assemblyCalculator, buildingCarbon, slotAssembly, SLOTS } from "./carbon.js";
import { initFactorPanel } from "./factorPanel.js";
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
import { ROOF_COLOR, Viewer } from "./viewer.js";
import { applyLocationToSite, siteLocation } from "./location/location.js";
import { createLocationMap } from "./location/locationMap.js";
import { createLocationPicker } from "./location/locationPicker.js";
import { createAutoLocationService } from "./location/autoService.js";
import { createClimatePanel } from "./climate/climatePanel.js";
import { createOpenMeteoClimateService } from "./climate/openMeteo.js";
import { ACH_PRESETS, buildingHeatLoss, DEFAULT_THERMAL, demand, GROUND_FACTOR, NET_VOLUME_FACTOR } from "./thermal.js";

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

const fmt = (n, d = 0) => n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
const m2 = (n) => `${fmt(n)} m²`;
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

function normalise(p) {
    return { version: 1, site: { ...DEFAULT_SITE, ...p.site }, thermal: { ...DEFAULT_THERMAL, ...p.thermal }, buildings: p.buildings.map((b) => newBuilding(b)) };
}

function persist() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.project));
}

// ---------- panel layout: left tabs, folding groups ----------

const UI_KEY = "rcc.ui.v1";
const RIGHT_TABS = ["area", "embodied", "thermal"];
const defaultUi = () => ({ tab: "massing", rightTab: "area", folds: {} });
const ui = (() => {
    let u;
    try {
        u = { ...defaultUi(), ...JSON.parse(localStorage.getItem(UI_KEY)) };
    } catch {
        u = defaultUi();
    }
    // The right panel's Summary tab became Area and Embodied.
    if (!RIGHT_TABS.includes(u.rightTab)) u.rightTab = "area";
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
        viewer.setBuilding(result);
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
        onChange: (l) => {
            if (!l) return;
            applyLocationToSite(state.project.site, l);
            viewer.setSite(state.project.site);
            persist();
            setStatus(`Site location: ${l.label}`);
            // For other modules (e.g. climate data): the site's Location, as in location.js.
            window.dispatchEvent(new CustomEvent("sitelocationchange", { detail: l }));
            renderSiteClimate();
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

// ---------- UI: constructions ----------

/** Per-slot info lines of the constructions form, by slot key. */
let slotInfo = {};

const carbonOf = (b) => {
    const m = state.built.get(b.id)?.result.metrics;
    return m && carbon.calc ? buildingCarbon(b, m, carbon.calc) : null;
};

/** Assemblies that fit a slot, best matches first. On-ground floors only suit the ground floor. */
function slotOptions(slot) {
    const list = carbon.adb.all().filter((a) => a.type === slot.type && !(slot.key === "upperFloor" && a.on_ground));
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
    for (const def of BUILDING_PARAMS.filter((d) => CONSTRUCTION_GROUPS.includes(d.group))) env.append(paramField(b, def));
    form.append(env);

    const group = foldGroup("Assemblies");
    form.append(group);
    if (!carbon.calc) {
        group.insertAdjacentHTML("beforeend", `<p class="empty">${esc(carbon.error ?? "Loading assemblies…")}</p>`);
        return;
    }
    const podium = hasPodium(b);
    if (podium) group.insertAdjacentHTML("beforeend", `<p class="note">For the storeys above the podium.</p>`);
    const podiumGroup = podium ? foldGroup("Podium") : null;
    if (podiumGroup) {
        podiumGroup.insertAdjacentHTML("beforeend", `<p class="note">Left on “same as above”, an element uses the assembly chosen for the storeys above.</p>`);
        form.append(podiumGroup);
    }
    for (const slot of SLOTS) {
        if (slot.part === "podium" && !podium) continue;
            (slot.part === "podium" ? podiumGroup : group).append(slotRow(b, slot));
    }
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
    const b = selected();
    const c = b && carbonOf(b);
    if (!c || !slotInfo.total) return;
    for (const r of c.rows) {
        if (!slotInfo[r.slot.key]) continue;
        const { sub, info } = slotInfo[r.slot.key];
        info.disabled = !r.assembly;
        sub.classList.toggle("missing", r.missing || (r.kg == null && r.area >= 0.01));
        sub.title = r.slot.note;
        if (r.missing) sub.textContent = `${m2(r.area)} · this assembly no longer exists`;
        else if (r.kg == null) sub.textContent = r.area < 0.01 ? "None in this building" : `${m2(r.area)} · not counted yet`;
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
    renderMetrics();
}

function carbonChanged(change) {
    if (!carbon.calc) return;
    Object.assign(carbon, change);
    carbon.calc = assemblyCalculator(carbon.adb, carbon.fdb);
    renderConstructions();
    renderMetrics();
}
window.addEventListener("assemblieschange", (e) => carbonChanged({ adb: e.detail }));
window.addEventListener("carbonfactorschange", (e) => carbonChanged({ fdb: e.detail }));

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
}

/** Embodied tab: the site total, carbon per building, and the selected building's carbon per element. */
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
    const all = state.project.buildings.map((b) => ({ b, c: carbonOf(b) })).filter((x) => x.c);
    const kg = all.reduce((s, x) => s + x.c.kg, 0);
    const gfa = results().reduce((s, r) => s + r.metrics.gfa, 0);
    const plus = (complete) => (complete ? "" : `<span class="as-plus">+</span>`);
    const siteComplete = all.every((x) => x.c.complete);
    let html = `<div class="kpis">
        <div class="kpi"><div class="v">${tonnes(kg)}${plus(siteComplete)}</div><div class="l">tCO2e, all buildings</div></div>
        <div class="kpi"><div class="v">${fmt(gfa ? kg / gfa : 0)}${plus(siteComplete)}</div><div class="l">kgCO2e/m² GFA</div></div></div>`;

    if (!siteComplete) html += `<p class="note"><span class="as-plus">+</span> incomplete: choose an assembly for every element on the <a href="#" data-tab-link="constructions">Constructions</a> tab.</p>`;
    box.innerHTML = html;

    if (all.length) {
        const max = Math.max(...all.map((x) => x.c.kg), 1);
        byBuilding.innerHTML = all
            .sort((a, b) => b.c.kg - a.c.kg)
            .map(
                ({ b, c }) => `<div class="bar-row"><div class="top"><span>${esc(b.name)}</span><span>${tonnes(c.kg)} t${plus(c.complete)} · ${fmt(c.perGfa)} kg/m²</span></div>
                <div class="bar"><div style="width:${(c.kg / max) * 100}%;background:var(--accent)"></div></div></div>`,
            )
            .join("");
    } else byBuilding.innerHTML = `<p class="empty">No buildings yet.</p>`;

    const sel = selected();
    const c = sel && carbonOf(sel);
    if (c) {
        byElement.innerHTML = `<table class="metrics grid carbon-table"><tr><th>${esc(sel.name)}</th><th>m²</th><th>kg/m²</th><th>t</th></tr>${c.rows
            .filter((r) => r.slot.part !== "podium" || hasPodium(sel))
            .map((r) => {
                const notSet = r.kg == null && r.area >= 0.01;
                return `<tr${notSet ? ` class="unset"` : ""} title="${esc(r.assembly?.name ?? (r.missing ? "Assembly not found" : "No assembly chosen"))}">
                    <td>${esc(r.slot.label)}</td><td>${fmt(r.area)}</td>
                    <td>${r.kg == null ? "–" : fmt(r.perM2)}</td><td>${r.kg == null ? "–" : tonnes(r.kg)}${plus(r.complete !== false)}</td></tr>`;
            })
            .join("")}
            <tr class="total"><td>Total</td><td></td><td>${fmt(c.perGfa)}</td><td>${tonnes(c.kg)}${plus(c.complete)}</td></tr></table>
            <p class="note">kg/m² of each element's own area; the total row is per m² GFA.</p>`;
    } else byElement.innerHTML = `<p class="empty">Select a building in the list or click one in the view.</p>`;
    box.querySelector("[data-tab-link]")?.addEventListener("click", (e) => {
        e.preventDefault();
        setTab("constructions");
    });
}

// ---------- UI: thermal demand (right panel, Thermal tab) ----------

const heatLossOf = (b) => {
    const m = state.built.get(b.id)?.result.metrics;
    return m ? buildingHeatLoss(b, m, carbon.calc, state.project.thermal) : null;
};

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

/** The air change rate control and the method notes: built once, kept while the metrics redraw. */
function renderThermalInputs() {
    const box = $("thermal-inputs");
    const t = state.project.thermal;
    box.innerHTML = `<label for="th-ach">Air change rate, n (1/h): infiltration + ventilation</label>
        <div class="ach-line">
            <select id="th-ach-preset" aria-label="Air change rate preset">
                ${ACH_PRESETS.map((p) => `<option value="${p.ach}">${esc(p.label)}</option>`).join("")}
                <option value="">Custom</option>
            </select>
            <input id="th-ach" type="number" min="0" max="10" step="0.05" title="Air changes per hour" />
        </div>`;
    const sel = $("th-ach-preset");
    const num = $("th-ach");
    const show = () => {
        num.value = t.ach;
        sel.value = ACH_PRESETS.some((p) => p.ach === t.ach) ? String(t.ach) : "";
    };
    const set = (v) => {
        t.ach = Math.min(10, Math.max(0, Number(v) || 0));
        show();
        persist();
        renderThermal();
    };
    sel.onchange = () => sel.value && set(sel.value);
    num.onchange = () => set(num.value);
    show();

    $("thermal-method").innerHTML = `<ul class="th-method">
        <li><b>Q = 24 × DD × H / 1000</b> kWh/yr, with HDD for heating and CDD for cooling (Site tab, Climate).</li>
        <li><b>H = Σ U·A·f + 0.33 × n × V</b> W/K: fabric plus ventilation; 0.33 Wh/m³K is the heat capacity of air.</li>
        <li>A: walls, windows and roof from the massing; the ground floor counts once (its footprint). Upper and podium floors are internal.</li>
        <li>U: from each element's assembly (Constructions tab).</li>
        <li>f = ${GROUND_FACTOR} for the ground floor (warmer ground, soil not in its U-value), else 1.</li>
        <li>V = ${NET_VOLUME_FACTOR} × the built volume: the internal air volume.</li>
        <li>Not included: internal and solar gains (heating is overstated and cooling understated, much so for offices), thermal bridges, HVAC efficiency.</li>
    </ul>`;
}

function renderThermal() {
    const climate = siteClimate();
    const all = state.project.buildings.map((b) => ({ b, h: heatLossOf(b) })).filter((x) => x.h);
    const H = all.reduce((s, x) => s + x.h.H, 0);
    const gfa = all.reduce((s, x) => s + x.h.gfa, 0);
    const complete = all.every((x) => x.h.complete);
    const plus = (ok) => (ok ? "" : `<span class="as-plus">+</span>`);
    const siteTab = (text) => `<a href="#" data-tab-link="site">${text}</a>`;
    const constructionsTab = `<a href="#" data-tab-link="constructions">Constructions</a>`;

    let head;
    if (climate) {
        const { hdd, cdd, period } = climate;
        head = `<p class="th-climate"><b>HDD${fmt(hdd.base, 1)} ${fmt(hdd.annual)}</b> · <b>CDD${fmt(cdd.base, 1)} ${fmt(cdd.annual)}</b> K·day/yr · ${period.start}–${period.end} · ${siteTab("change")}</p>`;
    } else {
        const site = state.project.site;
        head = `<p class="th-climate">${site.name || site.place ? "Waiting for the site's climate data" : "Set the site's location"} on the ${siteTab("Site")} tab to get its degree days.</p>`;
    }
    const d = demand(H, climate);
    const kpi = (cls, v, unit, label, title = "") =>
        `<div class="kpi ${cls}" title="${esc(title)}"><div class="v">${v}${unit ? ` <span class="u">${unit}</span>` : ""}</div><div class="l">${label}</div></div>`;
    const dash = "–";
    const [hv, hu] = d ? energy(d.heating) : [dash, ""];
    const [cv, cu] = d ? energy(d.cooling) : [dash, ""];
    $("thermal").innerHTML =
        head +
        `<div class="kpis">
            ${kpi("th-heat", hv + plus(complete), hu ? `${hu}/yr` : "", "Heating demand, all buildings", "24 × HDD × H / 1000")}
            ${kpi("th-heat", d && gfa ? fmt(d.heating / gfa) + plus(complete) : dash, "", "kWh/m² GFA·yr, heating")}
            ${kpi("th-cool", cv + plus(complete), cu ? `${cu}/yr` : "", "Cooling demand, all buildings", "24 × CDD × H / 1000, with no internal or solar gains")}
            ${kpi("th-cool", d && gfa ? fmt(d.cooling / gfa) + plus(complete) : dash, "", "kWh/m² GFA·yr, cooling")}
            ${kpi("", fmt(H) + plus(complete), "W/K", "Heat loss coefficient H", "Fabric Σ U·A·f plus ventilation 0.33·n·V")}
            ${kpi("", gfa ? fmt(H / gfa, 2) + plus(complete) : dash, "W/m²K", "H per m² GFA")}
        </div>` +
        (complete ? "" : `<p class="note"><span class="as-plus">+</span> incomplete: an envelope element has no U-value. Choose its assembly on the ${constructionsTab} tab.</p>`);

    // Heat loss and monthly demand: the selected building, else all buildings.
    const sel = selected();
    const one = sel && all.find((x) => x.b === sel);
    let loss;
    if (one) {
        const h = one.h;
        const bd = demand(h.H, climate);
        loss = `<table class="metrics grid thermal-table"><tr><th>${esc(sel.name)}</th><th>m²</th><th>U</th><th>W/K</th></tr>${h.rows
            .map((r) => {
                const label = r.f === 1 ? esc(r.slot.label) : `${esc(r.slot.label)} ×${r.f}`;
                const tip = r.assembly?.name ?? (r.missing ? "Assembly not found" : r.id ? "No U-value for this assembly" : "No assembly chosen");
                return `<tr${r.H == null ? ` class="unset"` : ""} title="${esc(tip)}"><td>${label}</td><td>${fmt(r.area)}</td><td>${r.U == null ? "–" : fmt(r.U, 2)}</td><td>${r.H == null ? "–" : fmt(r.H)}</td></tr>`;
            })
            .join("")}
            <tr class="sub"><td>Fabric</td><td></td><td></td><td>${fmt(h.Ht)}${plus(h.complete)}</td></tr>
            <tr title="0.33 × n × V, V = ${NET_VOLUME_FACTOR} × built volume"><td>Ventilation</td><td>${fmt(h.airVolume)} m³</td><td>n ${fmt(h.ach, 2)}</td><td>${fmt(h.Hv)}</td></tr>
            <tr class="total"><td>Total H</td><td></td><td></td><td>${fmt(h.H)}${plus(h.complete)}</td></tr></table>
            <p class="note">${bd ? `Heating ${energyText(bd.heating)}/yr (${fmt(h.gfa ? bd.heating / h.gfa : 0)} kWh/m²) · cooling ${energyText(bd.cooling)}/yr (${fmt(h.gfa ? bd.cooling / h.gfa : 0)} kWh/m²). ` : ""}U in W/m²K; ×${GROUND_FACTOR}: ground temperature factor.</p>`;
    } else if (all.length) {
        loss = `<table class="metrics grid thermal-table"><tr><th>Building</th><th>W/K</th><th>Heat</th><th>Cool</th></tr>${all
            .sort((a, b) => b.h.H - a.h.H)
            .map(({ b, h }) => {
                const bd = demand(h.H, climate);
                return `<tr><td>${esc(b.name)}</td><td>${fmt(h.H)}${plus(h.complete)}</td><td>${bd ? energyText(bd.heating) : "–"}</td><td>${bd ? energyText(bd.cooling) : "–"}</td></tr>`;
            })
            .join("")}</table><p class="note">Per year. Select a building for its elements.</p>`;
    } else loss = `<p class="empty">No buildings yet.</p>`;
    $("thermal-loss").innerHTML = loss;

    const md = one ? demand(one.h.H, climate) : d;
    $("thermal-monthly").innerHTML = md ? monthlyChart(md) + `<p class="note">${one ? esc(sel.name) : "All buildings"} · degree days of each month × H</p>` : `<p class="empty">Needs the site's climate.</p>`;

    for (const a of document.querySelectorAll(".for-thermal [data-tab-link]")) {
        a.onclick = (e) => {
            e.preventDefault();
            setTab(a.dataset.tabLink);
        };
    }
}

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
            win[k] += o[k] * x.wwr;
        }
    }
    const row = (label, v) => `<tr><td>${label}</td>${ORIENTATIONS.map((k) => `<td>${fmt(v[k])}</td>`).join("")}</tr>`;
    $("orientation").innerHTML = `<table class="metrics grid"><tr><th>m²</th>${ORIENTATIONS.map((k) => `<th>${k}</th>`).join("")}</tr>
        ${row("Façade", wall)}${row("Windows", win)}</table>
        <p class="note">${m ? "Selected building" : "All buildings"} · true north at ${fmt(north)}° from +Y</p>`;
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
    $("btn-add").onclick = () => {
        // Always the same starting point (15 x 30 m, two storeys, flat roof); everything is editable after.
        const used = state.project.buildings.map((b) => Number(/^Building (\d+)$/.exec(b.name)?.[1] ?? 0));
        // New buildings start with the selected building's assemblies.
        const b = newBuilding({ name: `Building ${Math.max(0, ...used) + 1}`, assemblies: selected()?.assemblies });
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

function metricsCsv() {
    const uses = Object.keys(USES);
    const north = state.project.site.north ?? 0;
    const head = ["name", "footprint", "roof", "floors", "eave_height_m", "ridge_height_m", "footprint_m2", "gfa_m2", "volume_m3", "roof_volume_m3", "facade_m2", "wwr_pct", "window_m2", ...ORIENTATIONS.map((o) => `facade_${o}_m2`), ...ORIENTATIONS.map((o) => `window_${o}_m2`), "roof_m2", ...uses.map((u) => `gfa_${u}_m2`), ...SLOTS.map((s) => `assembly_${s.key}`), ...SLOTS.map((s) => `carbon_${s.key}_kgco2e`), "carbon_kgco2e", "carbon_kgco2e_per_m2_gfa", "carbon_complete", "ach_per_h", "heat_loss_fabric_w_per_k", "heat_loss_ventilation_w_per_k", "heat_loss_w_per_k", "heating_kwh_per_yr", "cooling_kwh_per_yr", "thermal_complete"];
    const climate = siteClimate();
    const rows = state.project.buildings.map((b) => {
        const m = state.built.get(b.id)?.result.metrics;
        if (!m) return [b.name, b.footprint];
        const r = (n) => n.toFixed(2);
        const o = byOrientation(m.facadeElements, north);
        const c = carbonOf(b);
        const carbonCols = c ? [...c.rows.map((x) => (x.kg == null ? "" : r(x.kg))), r(c.kg), r(c.perGfa), c.complete] : SLOTS.map(() => "").concat(["", "", ""]);
        const h = heatLossOf(b);
        const td = demand(h.H, climate);
        const thermalCols = [h.ach, r(h.Ht), r(h.Hv), r(h.H), td ? r(td.heating) : "", td ? r(td.cooling) : "", h.complete];
        return [b.name, b.footprint, m.roofType, m.floors, r(m.height), r(m.ridgeHeight), r(m.footprintArea), r(m.gfa), r(m.volume), r(m.roofVolume), r(m.facadeArea), r(m.wwr * 100), r(m.windowArea), ...ORIENTATIONS.map((k) => r(o[k])), ...ORIENTATIONS.map((k) => r(o[k] * m.wwr)), r(m.roofArea), ...uses.map((u) => r(m.gfaByUse[u] ?? 0)), ...SLOTS.map((s) => b.assemblies[s.key] ?? ""), ...carbonCols, ...thermalCols];
    });
    const esc = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : v);
    return [head, ...rows].map((r) => r.map(esc).join(",")).join("\n");
}

// ---------- boot ----------

async function main() {
    bindActions();
    bindLayout();
    initFactorPanel({ setStatus });
    initAssemblyPanel({ setStatus });
    renderLegend();
    renderThermalInputs();
    renderSiteForm();
    renderBuildingForm();
    renderConstructions();
    loadCarbon(); // in the background, next to the kernel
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
