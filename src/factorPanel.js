// Carbon factor library dialog: browse the factor database, and add, edit, import
// and export custom factors. Custom factors live in this browser's localStorage
// until they are exported to data/carbon/custom.json.

import { loadFactorDb, MASS_UNITS, slug, UNIT_LABELS, UNITS, validateFactor } from "./factors.js";

const STORE_KEY = "massing.carbonFactors.v1";
const AUTHOR_KEY = "massing.carbonFactors.author";
const BROWSER = { id: "browser", name: "Added in this browser" };
const RATINGS = ["EPD", "Estimate", "Tier 1", "Tier 2", "Tier 3", "Tier 4", "Untiered"];

const $ = (id) => document.getElementById(id);

/** Small DOM builder. Text is always set as text, so user data can't inject markup. */
function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === "class") el.className = v;
        else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
        else if (k in el && !["list", "for", "form", "spellcheck"].includes(k)) el[k] = v;
        else el.setAttribute(k, v === true ? "" : v);
    }
    el.append(...children.flat().filter((c) => c != null && c !== false));
    return el;
}

/** Replace an element's children, skipping null / false ones. */
const fill = (el, ...children) => el.replaceChildren(...children.flat().filter((c) => c != null && c !== false));

const num = (n) => (n == null ? "–" : n.toLocaleString(undefined, { maximumSignificantDigits: 4 }));
const unitLabel = (u) => UNIT_LABELS[u] ?? u;
const today = () => new Date().toISOString().slice(0, 10);
/** Factor as stored in a source file: without the `source` tag the database adds. */
const bare = ({ source, ...f }) => f;

const ui = {
    fileDb: null, // the JSON files only
    db: null, // files + browser factors
    user: [], // browser factors
    query: "",
    type: "",
    source: "",
    selectedId: null,
    editing: null, // { mode: "new" | "edit" | "override" | "copy", base }
    setStatus: () => {},
};

// ---------- storage ----------

function loadUser() {
    try {
        const list = JSON.parse(localStorage.getItem(STORE_KEY));
        return Array.isArray(list) ? list.filter((f) => !validateFactor(f).length) : [];
    } catch {
        return [];
    }
}

function saveUser() {
    localStorage.setItem(STORE_KEY, JSON.stringify(ui.user));
    ui.db = ui.fileDb.extend(BROWSER, ui.user);
    window.dispatchEvent(new CustomEvent("carbonfactorschange", { detail: ui.db }));
}

/** The database (files + browser factors), once loaded. */
export function factorDb() {
    return ui.db;
}

let loading = null;

/** Load the database (files + browser factors) once; later calls return the same one. */
export async function ensureFactorDb() {
    loading ??= (async () => {
        ui.fileDb = await loadFactorDb();
        ui.user = loadUser();
        ui.db = ui.fileDb.extend(BROWSER, ui.user);
        renderFilters();
        return ui.db;
    })().catch((e) => {
        loading = null;
        throw e;
    });
    await loading;
    return ui.db;
}

// ---------- list ----------

function sourceLabel(id) {
    if (id === "browser") return "Browser";
    if (id === "custom") return "custom.json";
    if (id === "estimates") return "Estimate";
    const s = ui.db.sources.get(id);
    if (s?.publisher?.startsWith("NABERS")) return `NABERS ${s.version}`;
    if (s?.version?.startsWith("NCC")) return s.version;
    return s?.name ?? id;
}

/** True for factors marked as estimates (data_quality.rating "Estimate"). */
export const isEstimate = (f) => /^estimate/i.test(f?.data_quality?.rating ?? "");

function badge(sourceId) {
    return h("span", { class: `badge src-${sourceId.startsWith("nabers") ? "nabers" : sourceId}` }, sourceLabel(sourceId));
}

function visibleFactors() {
    const list = ui.db.search(ui.query);
    return list.filter((f) => (!ui.type || f.type === ui.type) && (!ui.source || f.source === ui.source));
}

function clearFilters() {
    ui.query = ui.type = ui.source = "";
    $("cf-search").value = "";
}

function renderFilters() {
    const types = $("cf-type");
    const keepType = ui.type;
    types.replaceChildren(h("option", { value: "" }, "All types"), ...ui.db.types().filter(Boolean).map((t) => h("option", { value: t, selected: t === keepType }, t)));
    const sources = $("cf-source");
    sources.replaceChildren(
        h("option", { value: "" }, "All sources"),
        ...[...new Set(ui.db.all().map((f) => f.source))].map((s) => h("option", { value: s, selected: s === ui.source }, sourceLabel(s))),
    );
}

function renderList() {
    const rows = visibleFactors();
    const overridden = new Set(ui.db.overrides.map((o) => o.id));
    const body = $("cf-rows");
    body.replaceChildren(
        ...rows.map((f) =>
            h(
                "tr",
                {
                    class: f.id === ui.selectedId ? "active" : "",
                    tabIndex: 0,
                    onclick: () => select(f.id),
                    onkeydown: (e) => e.key === "Enter" && select(f.id),
                },
                h("td", {}, h("div", { class: "cf-name" }, f.name), f.type && !f.name.startsWith(f.type) ? h("div", { class: "cf-sub" }, f.type) : null),
                h("td", { class: "num" }, num(f.gwp.per_unit.default)),
                h("td", {}, unitLabel(f.declared_unit)),
                h("td", {}, badge(f.source), f.source !== "estimates" && isEstimate(f) ? h("span", { class: "badge src-estimates" }, "estimate") : null, overridden.has(f.id) ? h("span", { class: "badge src-override", title: "Overrides a factor from an earlier source" }, "override") : null),
            ),
        ),
    );
    $("cf-count").textContent = `${rows.length} of ${ui.db.factors.size} factors · ${ui.user.length} added in this browser`;
    $("cf-empty").hidden = rows.length > 0;
}

function select(id) {
    ui.selectedId = id;
    ui.editing = null;
    renderList();
    renderDetail();
}

// ---------- detail ----------

/** A density or conductivity value with its source, reference and matching note. */
function propertyCell(p, unit, density) {
    if (!p) return null;
    const at = p.at_density != null && p.at_density !== density?.value ? ` at ${num(p.at_density)} kg/m³` : "";
    const from = [sourceLabel(p.source), p.reference].filter(Boolean).join(" · ");
    return h(
        "div",
        {},
        h("div", {}, `${num(p.value)} ${unit}${at}`),
        from ? h("div", { class: "cf-src" }, from) : null,
        p.note ? h("div", { class: "cf-src" }, p.note) : null,
    );
}

function statsRow(label, s, unit) {
    if (!s) return null;
    return h("tr", {}, h("td", {}, label), ...["default", "average", "min", "max"].map((k) => h("td", { class: "num" }, num(s[k]))), h("td", { class: "unit" }, unit));
}

function renderDetail() {
    const box = $("cf-detail");
    if (ui.editing) return renderForm(box);
    const f = ui.selectedId && ui.db.get(ui.selectedId);
    if (!f) {
        fill(box,
            h("p", { class: "empty" }, "Select a factor to see its details, or add a new one."),
            h("p", { class: "note" }, "Factors you add are kept in this browser. Use Export custom.json and save the file as data/carbon/custom.json to share them with everyone who uses the database."),
        );
        return;
    }
    const replaced = ui.db.overrides.findLast((o) => o.id === f.id && o.to === f.source)?.replaced;
    const u = unitLabel(f.declared_unit);
    const dq = f.data_quality ?? {};
    const phys = ui.db.physical(f);
    const info = [
        ["Id", h("code", {}, f.id)],
        ["Type", f.type],
        ["Category", f.category],
        ["Stages", f.stages ?? ui.db.sources.get(f.source)?.stages],
        ["Mass per unit", f.mass_per_unit != null ? `${num(f.mass_per_unit)} kg/${u}` : null],
        // Density and λ from the same row share a note: show it once, under λ.
        ["Density", propertyCell(phys.density && phys.density.note === phys.conductivity?.note ? { ...phys.density, note: undefined } : phys.density, "kg/m³")],
        ["Thermal conductivity λ", propertyCell(phys.conductivity, "W/m·K", phys.density)],
        ["Carbon storage", f.carbon_storage?.per_unit ? `${num(f.carbon_storage.per_unit)} kgCO2e/${u}` : null],
        ["Data quality", [dq.rating, dq.uncertainty_factor && dq.uncertainty_factor !== 1 ? `× ${dq.uncertainty_factor} uncertainty` : null, dq.weighted_average ? "weighted average" : null].filter(Boolean).join(" · ") || null],
        ["Reference", f.reference],
        ["Added", [f.added, f.added_by].filter(Boolean).join(" by ") || null],
    ].filter(([, v]) => v != null && v !== "");

    const isUser = f.source === "browser";
    fill(box,
        h("div", { class: "cf-title" }, h("h3", {}, f.name), badge(f.source)),
        replaced ? h("div", { class: "warning" }, `Overrides ${sourceLabel(replaced.source)}: ${num(replaced.gwp.per_unit.default)} kgCO2e/${unitLabel(replaced.declared_unit)}.`) : null,
        isEstimate(f) ? h("div", { class: "warning" }, "Estimated factor, not a NABERS value: derived from the EPD named under Reference. Replace it with a product EPD when you can.") : null,
        f.description ? h("p", {}, f.description) : null,
        h(
            "table",
            { class: "metrics grid cf-stats" },
            h("tr", {}, h("th", {}, "kgCO2e"), h("th", {}, "Default"), h("th", {}, "Average"), h("th", {}, "Min"), h("th", {}, "Max"), h("th", {})),
            statsRow(`per ${u}`, f.gwp.per_unit, ""),
            f.declared_unit !== "kg" ? statsRow("per kg", f.gwp.per_kg, "") : null,
        ),
        h("p", { class: "note" }, "Calculations use the default value."),
        h("table", { class: "metrics cf-info" }, ...info.map(([k, v]) => h("tr", {}, h("td", {}, k), h("td", {}, v)))),
        f.notes ? h("p", { class: "cf-notes" }, f.notes) : null,
        h(
            "div",
            { class: "cf-actions" },
            isUser
                ? [
                      h("button", { type: "button", onclick: () => edit("edit", f) }, "Edit"),
                      h("button", { type: "button", onclick: () => remove(f) }, replaced ? "Delete override" : "Delete"),
                  ]
                : [
                      h("button", { type: "button", title: "Replace this factor's value with your own, keeping its id", onclick: () => edit("override", f) }, "Override…"),
                      h("button", { type: "button", title: "Start a new factor from this one", onclick: () => edit("copy", f) }, "Copy as new…"),
                  ],
        ),
    );
}

function remove(f) {
    if (!confirm(`Delete "${f.name}" from this browser?`)) return;
    ui.user = ui.user.filter((x) => x.id !== f.id);
    saveUser();
    ui.selectedId = ui.db.get(f.id) ? f.id : null; // an override falls back to the original
    renderFilters();
    renderList();
    renderDetail();
    ui.setStatus(`Deleted carbon factor ${f.name}`);
}

// ---------- form ----------

function edit(mode, base = null) {
    ui.editing = { mode, base };
    renderDetail();
    $("cf-detail").querySelector("input[name=name]")?.focus();
}

/** Reference text for density / λ copied from another factor. */
function propertyRefText(phys) {
    const refs = [...new Set(Object.values(phys).map((p) => [sourceLabel(p.source), p.reference].filter(Boolean).join(" · ")))];
    return refs.join("; ");
}

function field(label, input, hint) {
    return h("label", { class: "cf-field" }, h("span", {}, label), input, hint ? h("small", {}, hint) : null);
}

function renderForm(box) {
    const { mode, base } = ui.editing;
    const keepsId = mode === "edit" || mode === "override";
    // Override / copy start from the original's quantities but not its provenance.
    const f = base ?? {};
    const fromOther = mode === "override" || mode === "copy";
    const phys = base ? ui.db.physical(base) : {};
    const v = {
        name: mode === "copy" ? `${f.name} (copy)` : (f.name ?? ""),
        id: keepsId ? f.id : "",
        type: f.type ?? "",
        category: f.category ?? "",
        description: f.description ?? "",
        unit: f.declared_unit ?? "m3",
        // The spread and per-kg value describe the original data, so a new value starts without them.
        def: f.gwp?.per_unit?.default,
        avg: fromOther ? undefined : f.gwp?.per_unit?.average,
        min: fromOther ? undefined : f.gwp?.per_unit?.min,
        max: fromOther ? undefined : f.gwp?.per_unit?.max,
        perKg: fromOther ? undefined : f.gwp?.per_kg?.default,
        mass: f.mass_per_unit,
        storage: f.carbon_storage?.per_unit,
        // Own density / λ. A copy takes the original's resolved values with their reference;
        // an override inherits them by id, so its fields start empty.
        density: mode === "copy" ? phys.density?.value : mode === "override" ? undefined : f.density,
        conductivity: mode === "copy" ? phys.conductivity?.value : mode === "override" ? undefined : f.conductivity,
        propRef: mode === "copy" ? propertyRefText(phys) : mode === "override" ? "" : (f.properties_reference ?? ""),
        stages: f.stages ?? (fromOther ? ui.db.sources.get(f.source)?.stages : undefined) ?? "",
        rating: fromOther ? (mode === "override" ? "EPD" : "") : (f.data_quality?.rating ?? ""),
        reference: fromOther ? "" : (f.reference ?? ""),
        notes: fromOther ? "" : (f.notes ?? ""),
        author: f.added_by ?? localStorage.getItem(AUTHOR_KEY) ?? "",
    };
    const was = (s, k) => (fromOther && s?.[k] != null ? `was ${num(s[k])}` : undefined);
    const numInput = (name, value, extra = {}) => h("input", { type: "number", step: "any", name, value: value ?? "", ...extra });
    const idInput = h("input", { type: "text", name: "id", value: v.id, readOnly: keepsId, spellcheck: "false", required: true });
    let idTouched = keepsId;
    idInput.addEventListener("input", () => (idTouched = true));
    const form = h("form", { class: "cf-form", novalidate: true });
    const autoId = () => {
        if (idTouched) return;
        const d = new FormData(form);
        const name = slug(d.get("name"));
        idInput.value = name ? `custom/${slug(d.get("type")) || "material"}/${name}` : "";
    };
    const unitSel = h("select", { name: "unit" }, ...UNITS.map((u) => h("option", { value: u, selected: u === v.unit }, unitLabel(u))));
    const massInput = numInput("mass", v.mass, { min: 0 });
    const inherited = (p, unit) => (mode === "override" && p ? `${num(p.value)} ${unit} (${sourceLabel(p.source)})` : undefined);
    const densityInput = numInput("density", v.density, { min: 0, placeholder: inherited(phys.density, "kg/m³") });
    const unitNames = form.getElementsByClassName("cf-unit");
    const syncUnit = () => {
        const u = unitSel.value;
        for (const el of unitNames) el.textContent = unitLabel(u);
        const fixed = MASS_UNITS[u];
        massInput.disabled = fixed != null;
        if (fixed != null) massInput.value = fixed;
        // Per m³, the mass per unit is the density.
        densityInput.disabled = u === "m3";
        if (u === "m3") densityInput.value = "";
        densityInput.placeholder = u === "m3" ? "= mass per m³" : (inherited(phys.density, "kg/m³") ?? "");
    };
    unitSel.addEventListener("change", syncUnit);

    const titles = { new: "New carbon factor", edit: "Edit carbon factor", override: "Override factor", copy: "New factor from a copy" };
    const errors = h("div", { class: "cf-errors", role: "alert" });
    fill(form,
        h("div", { class: "cf-title" }, h("h3", {}, titles[mode])),
        mode === "override" ? h("p", { class: "note" }, `Your value replaces ${sourceLabel(base.source)}'s for id ${base.id} wherever it is used. Delete the override to go back.`) : null,
        field("Name *", h("input", { type: "text", name: "name", value: v.name, required: true, oninput: autoId })),
        h(
            "div",
            { class: "cf-row" },
            field("Type", h("input", { type: "text", name: "type", value: v.type, list: "cf-types", oninput: autoId })),
            field("Category", h("input", { type: "text", name: "category", value: v.category })),
        ),
        field("Id *", idInput, keepsId ? "Fixed: the id links this factor to the one it replaces." : "Generated from type and name; edit if you like. Keep it stable once used."),
        field("Description", h("textarea", { name: "description", rows: 2, value: v.description })),
        h(
            "div",
            { class: "cf-row" },
            field("Declared unit *", unitSel),
            field(["Mass per ", h("span", { class: "cf-unit" }), " (kg)"], massInput, "Density, or mass per m². Lets quantities in kg use this factor."),
        ),
        h(
            "div",
            { class: "cf-row" },
            field("Density (kg/m³)", densityInput),
            field("Thermal conductivity λ (W/m·K)", numInput("conductivity", v.conductivity, { min: 0, placeholder: inherited(phys.conductivity, "W/m·K") })),
        ),
        field(
            "Density / λ reference",
            h("input", { type: "text", name: "propRef", value: v.propRef, placeholder: "e.g. NCC 2025 Spec 36 Table S36C2c, or product datasheet" }),
            mode === "override" ? "Leave density and λ empty to keep the values shown." : null,
        ),
        h("div", { class: "cf-group" }, "GWP, kgCO2e per ", h("span", { class: "cf-unit" })),
        h(
            "div",
            { class: "cf-row four" },
            field("Default *", numInput("def", v.def, { required: true })),
            field("Average", numInput("avg", v.avg, { placeholder: was(f.gwp?.per_unit, "average") })),
            field("Min", numInput("min", v.min, { placeholder: was(f.gwp?.per_unit, "min") })),
            field("Max", numInput("max", v.max, { placeholder: was(f.gwp?.per_unit, "max") })),
        ),
        h(
            "div",
            { class: "cf-row" },
            field("GWP per kg (optional)", numInput("perKg", v.perKg, { placeholder: was(f.gwp?.per_kg, "default") })),
            field(["Carbon storage per ", h("span", { class: "cf-unit" })], numInput("storage", v.storage, { min: 0 }), "Biogenic, kgCO2e, positive. Not subtracted from GWP."),
        ),
        h(
            "div",
            { class: "cf-row" },
            field("Stages", h("input", { type: "text", name: "stages", value: v.stages, placeholder: "A1-A3" })),
            field("Data quality", h("input", { type: "text", name: "rating", value: v.rating, list: "cf-ratings", placeholder: "EPD, Estimate…" })),
        ),
        field("Reference", h("input", { type: "text", name: "reference", value: v.reference, placeholder: "EPD number or URL" })),
        field("Notes", h("textarea", { name: "notes", rows: 2, value: v.notes })),
        field("Added by", h("input", { type: "text", name: "author", value: v.author })),
        h("datalist", { id: "cf-types" }, ...ui.db.types().filter(Boolean).map((t) => h("option", { value: t }))),
        h("datalist", { id: "cf-ratings" }, ...RATINGS.map((r) => h("option", { value: r }))),
        errors,
        h(
            "div",
            { class: "cf-actions" },
            h("button", { type: "submit", class: "primary" }, mode === "override" ? "Save override" : "Save factor"),
            h("button", { type: "button", onclick: () => select(mode === "new" ? null : (base?.id ?? null)) }, "Cancel"),
        ),
    );
    form.addEventListener("submit", (e) => {
        e.preventDefault();
        const problems = save(form, mode, base);
        errors.replaceChildren(...problems.map((p) => h("div", {}, p)));
    });
    box.replaceChildren(form);
    syncUnit();
    autoId();
}

/** Build a factor from the form and store it. Returns the problems if it can't. */
function save(form, mode, base) {
    const d = new FormData(form);
    const text = (k) => String(d.get(k) ?? "").trim() || undefined;
    const number = (k) => {
        const s = String(d.get(k) ?? "").trim();
        return s === "" ? undefined : Number(s);
    };
    const unit = d.get("unit");
    const stats = (o) => {
        const out = Object.fromEntries(Object.entries(o).filter(([, x]) => x !== undefined));
        return Object.keys(out).length ? out : undefined;
    };
    const author = text("author");
    if (author) localStorage.setItem(AUTHOR_KEY, author);
    const f = {
        id: text("id") ?? "",
        name: text("name") ?? "",
        type: text("type"),
        category: text("category"),
        description: text("description"),
        declared_unit: unit,
        stages: text("stages"),
        gwp: {
            per_unit: stats({ default: number("def"), average: number("avg"), min: number("min"), max: number("max") }),
            per_kg: stats({ default: number("perKg") }),
        },
        carbon_storage: stats({ per_unit: number("storage") }),
        mass_per_unit: MASS_UNITS[unit] ?? number("mass"),
        density: unit === "m3" ? undefined : number("density"),
        conductivity: number("conductivity"),
        properties_reference: text("propRef"),
        data_quality: stats({ rating: text("rating") }),
        reference: text("reference"),
        notes: text("notes"),
        added: mode === "edit" ? (base.added ?? today()) : today(),
        added_by: author,
    };
    if (!f.gwp.per_kg) delete f.gwp.per_kg;
    for (const k of Object.keys(f)) if (f[k] === undefined) delete f[k];

    const problems = validateFactor(f);
    if (mode === "new" || mode === "copy") {
        const clash = ui.db.get(f.id);
        if (clash) problems.push(`Id ${f.id} is already used by "${clash.name}" (${sourceLabel(clash.source)}). Choose another id, or use Override on that factor.`);
    }
    if (problems.length) return problems;

    const i = ui.user.findIndex((x) => x.id === f.id);
    if (i >= 0) ui.user[i] = f;
    else ui.user.push(f);
    saveUser();
    if (!visibleFactors().some((x) => x.id === f.id)) clearFilters(); // keep the saved factor in view
    renderFilters();
    select(f.id);
    ui.setStatus(`Saved carbon factor ${f.name}`);
    return [];
}

// ---------- import / export ----------

function download(name, content) {
    const a = h("a", { href: URL.createObjectURL(new Blob([content], { type: "application/json" })), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** custom.json as it should be after adding this browser's factors to the one on the server. */
function exportCustom() {
    const merged = new Map();
    for (const f of ui.fileDb.all()) if (f.source === "custom") merged.set(f.id, bare(f));
    for (const f of ui.user) merged.set(f.id, bare(f));
    const source = ui.fileDb.sources.get("custom") ?? { id: "custom", name: "Project-specific and manually added factors" };
    const doc = { $schema: "./schema.json", source, factors: [...merged.values()] };
    download("custom.json", JSON.stringify(doc, null, 2) + "\n");
    ui.setStatus(`Exported ${merged.size} custom factors. Save the file as data/carbon/custom.json, then run: python tools/carbon_db.py check`);
}

async function importFile(file) {
    let doc;
    try {
        doc = JSON.parse(await file.text());
    } catch (e) {
        return ui.setStatus(`Could not read ${file.name}: ${e.message}`, true);
    }
    const list = Array.isArray(doc) ? doc : doc?.factors;
    if (!Array.isArray(list)) return ui.setStatus(`${file.name} has no "factors" list.`, true);
    let added = 0;
    const skipped = [];
    for (const raw of list) {
        const f = raw && typeof raw === "object" ? bare(raw) : raw;
        const problems = validateFactor(f);
        if (problems.length) {
            skipped.push(`${f?.id ?? "?"}: ${problems[0]}`);
            continue;
        }
        const i = ui.user.findIndex((x) => x.id === f.id);
        if (i >= 0) ui.user[i] = f;
        else ui.user.push(f);
        added++;
    }
    saveUser();
    renderFilters();
    renderList();
    renderDetail();
    ui.setStatus(`Imported ${added} factors from ${file.name}` + (skipped.length ? `; skipped ${skipped.length} (${skipped.slice(0, 2).join("; ")}${skipped.length > 2 ? "…" : ""})` : ""), skipped.length > 0);
}

function clearUser() {
    if (!ui.user.length) return;
    if (!confirm(`Remove all ${ui.user.length} factors added in this browser? Export custom.json first if you want to keep them.`)) return;
    ui.user = [];
    saveUser();
    select(null);
    renderFilters();
    ui.setStatus("Removed the factors added in this browser");
}

// ---------- setup ----------

export async function initFactorPanel({ setStatus }) {
    ui.setStatus = setStatus;
    const dialog = $("carbon-dialog");
    $("btn-factors").onclick = async () => {
        try {
            await ensureFactorDb();
        } catch (e) {
            return setStatus(`Could not load the carbon factor database: ${e.message}`, true);
        }
        renderList();
        renderDetail();
        dialog.showModal();
        $("cf-search").focus();
    };
    $("cf-close").onclick = () => dialog.close();
    dialog.addEventListener("click", (e) => e.target === dialog && dialog.close()); // backdrop
    $("cf-search").addEventListener("input", (e) => {
        ui.query = e.target.value;
        renderList();
    });
    $("cf-type").addEventListener("change", (e) => {
        ui.type = e.target.value;
        renderList();
    });
    $("cf-source").addEventListener("change", (e) => {
        ui.source = e.target.value;
        renderList();
    });
    $("cf-new").onclick = () => {
        ui.selectedId = null;
        renderList();
        edit("new");
    };
    $("cf-export").onclick = exportCustom;
    $("cf-import").onclick = () => $("cf-file").click();
    $("cf-file").onchange = (e) => {
        const file = e.target.files[0];
        e.target.value = "";
        if (file) importFile(file);
    };
    $("cf-clear").onclick = clearUser;
}
