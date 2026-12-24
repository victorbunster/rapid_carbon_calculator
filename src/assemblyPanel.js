// Assemblies dialog: browse walls, roofs, floors and windows, see their section,
// kgCO2e/m² and U-value, and build your own from layers of carbon-factor materials.
// Assemblies you add live in this browser's localStorage until exported to
// data/assemblies/custom.json.

import { calcAssembly, GASES, loadAssemblyDb, TYPE_LABELS, TYPES, validateAssembly } from "./assemblies.js";
import { ensureFactorDb, isEstimate } from "./factorPanel.js";
import { slug, UNIT_LABELS, UNITS } from "./factors.js";
import { family, FAMILY_FILL, pngBlob, sectionSvg, svgFile } from "./sectionDiagram.js";
import { windowSolar } from "./gains.js";

const STORE_KEY = "rcc.assemblies.v1";
const AUTHOR_KEY = "rcc.carbonFactors.author";
const BROWSER = { id: "browser", name: "Added in this browser" };
const LAYER_ORDER = {
    wall: "Outside → inside",
    roof: "Top (outside) → ceiling",
    floor: "Underside → floor surface",
    window: "Outer pane → inner pane",
    partition: "One face → the other",
};

const $ = (id) => document.getElementById(id);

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
const fill = (el, ...children) => el.replaceChildren(...children.flat().filter((c) => c != null && c !== false));

const num = (n, d = 3) => (n == null || !Number.isFinite(n) ? "–" : n.toLocaleString(undefined, { maximumSignificantDigits: d }));
const fixed = (n, d = 1) => (n == null || !Number.isFinite(n) ? "–" : n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }));
const today = () => new Date().toISOString().slice(0, 10);
const bare = ({ source, ...a }) => a;
const clone = (o) => JSON.parse(JSON.stringify(o));

const ui = {
    fileDb: null,
    db: null,
    fdb: null, // carbon factor database
    user: [],
    query: "",
    type: "",
    source: "",
    stat: "default",
    selectedId: null,
    editing: null, // { mode, base, draft }
    setStatus: () => {},
    designTemperature: () => null, // the site's heating design temperature, °C, if known
};

// ---------- storage ----------

function loadUser() {
    try {
        const list = JSON.parse(localStorage.getItem(STORE_KEY));
        return Array.isArray(list) ? list.filter((a) => !validateAssembly(a).length) : [];
    } catch {
        return [];
    }
}

function saveUser() {
    localStorage.setItem(STORE_KEY, JSON.stringify(ui.user));
    ui.db = ui.fileDb.extend(BROWSER, ui.user);
    window.dispatchEvent(new CustomEvent("assemblieschange", { detail: ui.db }));
}

let loading = null;

/** Load the assemblies (files + browser) and the factors they use, once; later calls return the same ones. */
export async function ensureAssemblyDb() {
    loading ??= (async () => {
        ui.fdb = await ensureFactorDb();
        ui.fileDb = await loadAssemblyDb();
        ui.user = loadUser();
        ui.db = ui.fileDb.extend(BROWSER, ui.user);
        renderFilters();
    })().catch((e) => {
        loading = null;
        throw e;
    });
    await loading;
    return { adb: ui.db, fdb: ui.fdb };
}

const calc = (a) => calcAssembly(a, ui.fdb, { stat: ui.stat });

/** An "estimate" badge for factors marked as estimates, else nothing. */
const estTag = (f) => (isEstimate(f) ? h("span", { class: "badge src-estimates", title: "Estimated factor, not a NABERS value" }, "estimate") : null);

/** Names of the estimated factors an assembly's carbon total uses. */
function estimatedFactors(r) {
    const fs = r.layers.flatMap((l) => [l.factor, l.bridge?.factor, ...l.items.map((it) => it.factor)]);
    if (r.frame) fs.push(r.frame.factor);
    return [...new Set(fs.filter(isEstimate).map((f) => f.name.replace(/\s*\(estimate\)$/i, "")))];
}

function estimateNote(r) {
    const names = estimatedFactors(r);
    if (!names.length) return null;
    return h("p", { class: "as-estimate" }, estTag({ data_quality: { rating: "Estimate" } }), `Carbon includes estimated factors, not NABERS values: ${names.join(", ")}.`);
}

// ---------- list ----------

function sourceLabel(id) {
    if (id === "browser") return "Browser";
    if (id === "custom") return "custom.json";
    if (id === "library") return "Library";
    return ui.db.sources.get(id)?.name ?? id;
}

const badge = (id) => h("span", { class: `badge src-${id}` }, sourceLabel(id));

function visible() {
    return ui.db.search(ui.query).filter((a) => (!ui.type || a.type === ui.type) && (!ui.source || a.source === ui.source));
}

function renderFilters() {
    fill($("as-type"), h("option", { value: "" }, "All types"), TYPES.map((t) => h("option", { value: t, selected: t === ui.type }, `${TYPE_LABELS[t]}s`)));
    fill(
        $("as-source"),
        h("option", { value: "" }, "All sources"),
        [...new Set(ui.db.all().map((a) => a.source))].map((s) => h("option", { value: s, selected: s === ui.source }, sourceLabel(s))),
    );
}

function renderList() {
    const rows = visible().sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type));
    const overridden = new Set(ui.db.overrides.map((o) => o.id));
    let lastType = null;
    const out = [];
    for (const a of rows) {
        if (a.type !== lastType) {
            lastType = a.type;
            out.push(h("tr", { class: "as-group" }, h("td", { colSpan: 4 }, `${TYPE_LABELS[a.type]}s`)));
        }
        const r = calc(a);
        out.push(
            h(
                "tr",
                {
                    class: a.id === ui.selectedId ? "active" : "",
                    tabIndex: 0,
                    onclick: () => select(a.id),
                    onkeydown: (e) => e.key === "Enter" && select(a.id),
                },
                h("td", {}, h("div", { class: "cf-name" }, a.name), h("div", { class: "cf-sub" }, badge(a.source), overridden.has(a.id) ? h("span", { class: "badge src-override" }, "override") : null, miniStrip(a, r))),
                h("td", { class: "num" }, fixed(r.thickness, 0)),
                h("td", { class: "num" }, fixed(r.U, 2)),
                h("td", { class: "num" }, fixed(r.gwp, 1), r.carbonComplete ? null : h("span", { class: "as-plus", title: "Some layers have no carbon factor, so this is incomplete" }, "+")),
            ),
        );
    }
    fill($("as-rows"), out);
    $("as-empty").hidden = rows.length > 0;
    $("as-count").textContent = `${rows.length} of ${ui.db.assemblies.size} assemblies · ${ui.user.length} added in this browser · kgCO2e/m², A1–A3, ${ui.stat} factors · + = some layers have no carbon factor yet`;
}

/** A small to-scale colour strip of the layers, for the list. */
function miniStrip(a, r) {
    const total = r.layers.reduce((s, l) => s + Math.min(l.thickness, l.kind === "air" ? 60 : Infinity), 0) || 1;
    return h(
        "span",
        { class: "as-strip", title: r.layers.map((l, i) => `${i + 1}. ${l.name} ${num(l.thickness)} mm`).join("\n") },
        r.layers.map((l) => h("span", { style: `flex:${Math.max(Math.min(l.thickness, l.kind === "air" ? 60 : Infinity) / total, 0.03)};background:${FAMILY_FILL[family(l, l.factor)]}` })),
    );
}

function select(id) {
    ui.selectedId = id;
    ui.editing = null;
    renderList();
    renderDetail();
}

// ---------- detail ----------

function kpis(r) {
    const tile = (v, l, title) => h("div", { class: "kpi", title }, h("div", { class: "v" }, v), h("div", { class: "l" }, l));
    return h(
        "div",
        { class: "kpis as-kpis" },
        tile([fixed(r.gwp, 1), r.carbonComplete ? "" : "+"].join(""), "kgCO2e/m² (A1–A3)", r.carbonComplete ? null : "Incomplete: some layers have no carbon factor"),
        tile(r.U == null ? "–" : fixed(r.U, 2), r.Udeclared != null ? "U W/m²K (declared)" : "U-value W/m²K"),
        tile(r.R == null ? "–" : fixed(r.R, 2), "R total m²K/W"),
        tile(fixed(r.thickness, 0), "Thickness mm"),
        tile([fixed(r.mass, 0), r.massComplete ? "" : "+"].join(""), "Mass kg/m²"),
        tile(fixed(r.storage, 1), "Carbon storage kgCO2e/m²", "Biogenic carbon stored in timber and other bio-based layers. Not subtracted from the total."),
    );
}

function issuesBox(r) {
    return [
        r.issues.length ? h("div", { class: "warning as-issues" }, h("strong", {}, "Incomplete"), h("ul", {}, r.issues.map((i) => h("li", {}, i)))) : null,
        r.warnings.length ? h("ul", { class: "note as-warnings" }, r.warnings.map((w) => h("li", {}, w))) : null,
    ];
}

/** Layer table: number, layer, thickness, λ, R, kgCO2e/m². */
function layerTable(a, r) {
    const rows = [];
    const surf = (label, v) => h("tr", { class: "as-surface" }, h("td", {}), h("td", {}, label), h("td", {}), h("td", {}), h("td", { class: "num" }, fixed(v, 2)), h("td", {}));
    const sub = (text, ...rest) => h("div", { class: "cf-sub" }, text, ...rest);
    rows.push(surf(r.type === "floor" ? "Outside surface (Rse, underside)" : r.type === "partition" ? "Surface, first face (Rsi)" : "Outside surface (Rse)", r.rse));
    for (const l of r.layers) {
        const src = a.layers[l.index];
        const f = l.factor;
        rows.push(
            h(
                "tr",
                { "data-layer": l.index, class: l.excluded ? "excluded" : "", onmouseenter: () => highlight(l.index), onmouseleave: () => highlight(null) },
                h("td", {}, h("span", { class: "as-num", style: `background:${FAMILY_FILL[family(l, f)]}` }, l.index + 1)),
                h(
                    "td",
                    {},
                    h("div", {}, l.name),
                    f && (f.name !== l.name || isEstimate(f)) ? sub(f.name !== l.name ? f.name : "", estTag(f)) : null,
                    l.kind === "material" && !src.material ? sub("No carbon factor linked") : null,
                    l.bridge ? sub(`Framing: ${l.bridge.name}, ${num(l.bridge.fraction * 100)} %${l.bridge.R != null ? `, R ${fixed(l.bridge.R, 2)}` : ""}${l.bridge.gwp != null ? `, ${fixed(l.bridge.gwp, 1)} kgCO2e` : ""}`) : null,
                    l.items.map((it) => sub(`+ ${it.name}: ${num(it.quantity)} ${UNIT_LABELS[it.unit] ?? it.unit}, ${fixed(it.gwp, 1)} kgCO2e`, estTag(it.factor))),
                    l.excluded ? sub("Outside the ventilated space: not in the U-value") : null,
                    src.note ? sub(src.note) : null,
                ),
                h("td", { class: "num" }, num(l.thickness)),
                h("td", { class: "num" }, l.lambda != null ? num(l.lambda) : l.kind === "material" && src.r_value != null ? "R" : ""),
                h("td", { class: "num", title: l.rSource }, l.excluded ? "–" : fixed(l.R, 2)),
                h("td", { class: "num" }, l.carbonComplete ? fixed(l.gwpTotal, 1) : h("span", { class: "as-missing" }, l.gwpTotal ? `${fixed(l.gwpTotal, 1)}+` : "?")),
            ),
        );
    }
    rows.push(surf(r.type === "floor" ? "Inside surface (Rsi, floor)" : r.type === "partition" ? "Surface, other face (Rsi)" : "Inside surface (Rsi)", r.rsi));
    if (r.frame)
        rows.push(
            h(
                "tr",
                {},
                h("td", {}),
                h("td", {}, h("div", {}, `Frame: ${r.frame.name}`), sub(`${num(r.frame.fraction * 100)} % of window area${a.frame.u_value != null ? `, Uf ${num(a.frame.u_value)}` : ""}${a.frame.psi ? `, ψ ${num(a.frame.psi)}` : ""}`)),
                h("td", { class: "num" }, a.frame.depth ? num(a.frame.depth) : ""),
                h("td", {}),
                h("td", {}),
                h("td", { class: "num" }, r.frame.carbonComplete ? fixed(r.frame.gwp, 1) : h("span", { class: "as-missing" }, "?")),
            ),
        );
    rows.push(
        h(
            "tr",
            { class: "as-total" },
            h("td", {}),
            h("td", {}, r.type === "window" ? `Total (Ug ${fixed(r.Ug, 2)})` : "Total"),
            h("td", { class: "num" }, num(r.thickness, 4)),
            h("td", {}),
            h("td", { class: "num" }, r.type === "window" ? "" : fixed(r.R, 2)),
            h("td", { class: "num" }, fixed(r.gwp, 1), r.carbonComplete ? "" : "+"),
        ),
    );
    return h(
        "table",
        { class: "as-layers" },
        h("thead", {}, h("tr", {}, h("th", {}, "#"), h("th", {}, `Layer (${LAYER_ORDER[a.type].toLowerCase()})`), h("th", { class: "num" }, "mm"), h("th", { class: "num" }, "λ"), h("th", { class: "num" }, "R"), h("th", { class: "num" }, "kgCO2e/m²"))),
        h("tbody", {}, rows),
    );
}

function highlight(i) {
    for (const el of document.querySelectorAll("#assembly-dialog [data-layer]")) el.classList.toggle("hl", i != null && el.dataset.layer === String(i));
}

/** Inside and outside temperatures for the diagram's profile: the site's heating design temperature if known. */
function profileTemperatures() {
    const t = ui.designTemperature();
    if (t == null || !Number.isFinite(t)) return { inside: 20, outside: 0, note: "Temperature: steady state at 20 °C inside and 0 °C outside (set the site's climate for its heating design temperature), through the insulation between any framing." };
    return { inside: 20, outside: t, note: `Temperature: steady state at 20 °C inside and ${t} °C outside, the site's heating design temperature, through the insulation between any framing.` };
}

function diagram(a, r, { preview = false } = {}) {
    // The editor's live preview is compact: numbered labels and no temperature profile.
    const svg = sectionSvg(a, r, preview ? { labels: "numbers", temperature: null } : { temperature: profileTemperatures() });
    svg.addEventListener("mouseover", (e) => {
        const el = e.target.closest("[data-layer]");
        highlight(el ? Number(el.dataset.layer) : null);
    });
    svg.addEventListener("mouseleave", () => highlight(null));
    if (preview) return h("div", { class: "as-diagram" }, svg);
    const name = (a.id ?? a.name ?? "section").split("/").at(-1).replace(/[^a-z0-9._-]+/gi, "-");
    const save = (blob, ext) => {
        const link = h("a", { href: URL.createObjectURL(blob), download: `${name}.${ext}` });
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    };
    const tools = h(
        "div",
        { class: "as-diagram-tools" },
        h("button", { type: "button", class: "link", title: "Download the section as an SVG drawing", onclick: () => save(new Blob([svgFile(svg)], { type: "image/svg+xml" }), "svg") }, "SVG"),
        h("button", { type: "button", class: "link", title: "Download the section as a PNG image (2× size)", onclick: async () => save(await pngBlob(svg, 2), "png") }, "PNG"),
    );
    return h("div", { class: "as-diagram" }, svg, tools);
}

function renderDetail() {
    const box = $("as-detail");
    if (ui.editing) return renderForm(box);
    const a = ui.selectedId && ui.db.get(ui.selectedId);
    if (!a) {
        fill(box,
            h("p", { class: "empty" }, "Select an assembly to see its section, embodied carbon and U-value, or build a new one."),
            h("p", { class: "note" }, "Assemblies are made of layers whose materials link to the carbon factor database. Assemblies you add are kept in this browser; use Export custom.json and save the file as data/assemblies/custom.json to share them."),
        );
        return;
    }
    const r = calc(a);
    const replaced = ui.db.overrides.findLast((o) => o.id === a.id && o.to === a.source)?.replaced;
    const info = [
        ["Id", h("code", {}, a.id)],
        ["Type", `${TYPE_LABELS[a.type]} · heat flow ${r.flow}`],
        ["U-value method", r.method],
        r.bounds ? ["ISO 6946 limits", `R upper ${fixed(r.bounds.upper, 2)}, lower ${fixed(r.bounds.lower, 2)} m²K/W`] : null,
        r.Udeclared != null ? ["Declared U", `${num(r.Udeclared)} W/m²K${a.u_value_reference ? ` · ${a.u_value_reference}` : ""}; calculated ${fixed(r.Ucalc, 2)}`] : null,
        a.type === "window" && a.glazing_u != null ? ["Declared Ug", `${num(a.glazing_u)} W/m²K`] : null,
        a.type === "window" ? (() => {
            const sol = windowSolar(a);
            return ["Solar g⊥", `${num(sol.g)} ${sol.source === "declared" ? "declared" : `estimated: ${sol.basis}`} · glazed share ${num(1 - sol.frame)} (for solar gains, Thermal tab)`];
        })() : null,
        a.frame?.reference ? ["Frame values", a.frame.reference] : null,
        ["Carbon", `A1–A3, ${ui.stat} factors from the carbon factor database`],
        a.reference ? ["Reference", a.reference] : null,
        a.added ? ["Added", [a.added, a.added_by].filter(Boolean).join(" by ")] : null,
    ].filter(Boolean);
    const isUser = a.source === "browser";
    fill(box,
        h("div", { class: "cf-title" }, h("h3", {}, a.name), badge(a.source)),
        replaced ? h("div", { class: "warning" }, `Overrides ${sourceLabel(replaced.source)}'s assembly with the same id.`) : null,
        a.description ? h("p", {}, a.description) : null,
        diagram(a, r),
        kpis(r),
        estimateNote(r),
        issuesBox(r),
        layerTable(a, r),
        h("table", { class: "metrics cf-info" }, info.map(([k, v]) => h("tr", {}, h("td", {}, k), h("td", {}, v)))),
        a.notes ? h("p", { class: "cf-notes" }, a.notes) : null,
        h(
            "div",
            { class: "cf-actions" },
            isUser
                ? [h("button", { type: "button", onclick: () => edit("edit", a) }, "Edit"), h("button", { type: "button", onclick: () => remove(a) }, replaced ? "Delete override" : "Delete")]
                : [
                      h("button", { type: "button", title: "Replace this assembly with your own version, keeping its id", onclick: () => edit("override", a) }, "Override…"),
                      h("button", { type: "button", title: "Start a new assembly from this one", onclick: () => edit("copy", a) }, "Copy as new…"),
                  ],
        ),
    );
}

function remove(a) {
    if (!confirm(`Delete "${a.name}" from this browser?`)) return;
    ui.user = ui.user.filter((x) => x.id !== a.id);
    saveUser();
    ui.selectedId = ui.db.get(a.id) ? a.id : null;
    renderFilters();
    renderList();
    renderDetail();
    ui.setStatus(`Deleted assembly ${a.name}`);
}

// ---------- editor ----------

const NEW_LAYERS = {
    wall: [{ material: "nabers/ceilings-and-walls/plasterboard", name: "Plasterboard", thickness: 10 }],
    roof: [{ material: "nabers/steel-cladding-roofing/steel-sheeting-painted", name: "Steel roof sheeting", thickness: 0.48 }],
    floor: [{ material: "nabers/concrete-in-situ/over-25-mpa-to-max-32-mpa", name: "Concrete slab", thickness: 200 }],
    window: [{ material: "nabers/glazing/glass-treated-or-untreated", name: "Clear glass", thickness: 6 }],
};
const NEW_FRAME = { name: "Aluminium frame", material: "nabers/extruded-aluminium/aluminium-extruded-powder-coated", fraction: 0.2, quantity: 7, unit: "kg", u_value: 5.9, psi: 0 };

function edit(mode, base = null) {
    let draft;
    if (base) {
        draft = clone(bare(base));
        if (mode === "copy") {
            draft.name = `${base.name} (copy)`;
            draft.id = "";
        }
        if (mode !== "edit") delete draft.added, delete draft.added_by;
    } else draft = { id: "", name: "", type: ui.type || "wall", layers: clone(NEW_LAYERS[ui.type || "wall"]) };
    if (draft.type === "window") draft.frame ??= clone(NEW_FRAME);
    ui.editing = { mode, base, draft, idTouched: mode === "edit" || mode === "override" };
    renderDetail();
    $("as-detail").querySelector("input[name=name]")?.focus();
}

/** Number input bound to obj[key]; `scale` turns stored fractions into %. */
function numField(obj, key, { scale = 1, min = 0, placeholder, onchange, title, step = "any" } = {}) {
    return h("input", {
        type: "number",
        step,
        min,
        title,
        placeholder,
        value: obj[key] != null ? +(obj[key] * scale).toPrecision(10) : "",
        oninput: (e) => {
            const v = e.target.value.trim();
            if (v === "" || !Number.isFinite(Number(v))) delete obj[key];
            else obj[key] = Number(v) / scale;
            (onchange ?? preview)();
        },
    });
}

function textField(obj, key, props = {}) {
    return h("input", {
        type: "text",
        value: obj[key] ?? "",
        ...props,
        oninput: (e) => {
            const v = e.target.value.trim();
            if (v) obj[key] = v;
            else delete obj[key];
            props.onchange ? props.onchange() : preview();
        },
    });
}

function unitSelect(obj, key = "unit") {
    return h(
        "select",
        {
            onchange: (e) => {
                if (e.target.value) obj[key] = e.target.value;
                else delete obj[key];
                preview();
            },
        },
        h("option", { value: "" }, "declared unit"),
        UNITS.map((u) => h("option", { value: u, selected: obj[key] === u }, UNIT_LABELS[u])),
    );
}

/** Material picker: an id field with the factor list as suggestions, and the resolved name under it. */
function materialField(obj, key = "material", { placeholder = "Search the carbon factors…", allowEmpty = true } = {}) {
    const name = h("small", { class: "as-mat-name" });
    const show = () => {
        const f = obj[key] && ui.fdb.get(obj[key]);
        name.textContent = !obj[key] ? (allowEmpty ? "No carbon factor: carbon not counted" : "") : f ? `${f.name} · ${num(f.gwp.per_unit[ui.stat] ?? f.gwp.per_unit.default)} kgCO2e/${UNIT_LABELS[f.declared_unit]}${isEstimate(f) ? " · estimated factor, not NABERS" : ""}` : "Unknown factor id";
        name.classList.toggle("bad", !!obj[key] && !f);
    };
    const input = h("input", {
        type: "text",
        list: "as-materials",
        spellcheck: "false",
        placeholder,
        value: obj[key] ?? "",
        oninput: (e) => {
            const v = e.target.value.trim();
            if (v) obj[key] = v;
            else delete obj[key];
            show();
            preview();
        },
    });
    show();
    return h("div", { class: "as-mat" }, input, name);
}

const lbl = (text, ...control) => h("label", { class: "cf-field" }, h("span", {}, text), ...control);

function layerCard(d, l, i) {
    const kind = l.kind ?? "material";
    const restructure = () => renderForm($("as-detail"), true);
    const move = (to) => {
        const [x] = d.layers.splice(i, 1);
        d.layers.splice(to, 0, x);
        restructure();
    };
    const kindSel = h(
        "select",
        {
            title: "Layer kind",
            onchange: (e) => {
                const k = e.target.value;
                if (k === "material") delete l.kind;
                else l.kind = k;
                if (k !== "material") delete l.material, delete l.quantity, delete l.unit, delete l.items;
                if (k !== "air") delete l.ventilated;
                if (k !== "gas") delete l.gas, delete l.emissivity;
                if (k === "gas") delete l.bridge;
                restructure();
            },
        },
        h("option", { value: "material", selected: kind === "material" }, "Material"),
        d.type !== "window" ? h("option", { value: "air", selected: kind === "air" }, "Air space") : null,
        d.type === "window" ? h("option", { value: "gas", selected: kind === "gas" }, "Gas gap") : null,
    );
    const head = h(
        "div",
        { class: "as-card-head" },
        h("span", { class: "as-num" }, i + 1),
        kindSel,
        kind === "material" ? materialField(l) : textField(l, "name", { placeholder: kind === "air" ? "Air space" : "Gas gap" }),
        h("label", { class: "as-mm" }, numField(l, "thickness", { title: "Thickness, mm" }), h("span", {}, "mm")),
        h("button", { type: "button", class: "icon", title: "Move out", disabled: i === 0, onclick: () => move(i - 1) }, "↑"),
        h("button", { type: "button", class: "icon", title: "Move in", disabled: i === d.layers.length - 1, onclick: () => move(i + 1) }, "↓"),
        h("button", { type: "button", class: "icon", title: "Remove layer", onclick: () => (d.layers.splice(i, 1), restructure()) }, "✕"),
    );
    const opts = [];
    if (kind === "material") {
        opts.push(
            h(
                "div",
                { class: "as-opts" },
                lbl("Label", textField(l, "name", { placeholder: "Material name" })),
                lbl("R-value m²K/W", numField(l, "r_value", { placeholder: "from λ", title: "Declared R of the product, e.g. 2.5 for an R2.5 batt. Replaces thickness ÷ λ." })),
                lbl("λ W/m·K", numField(l, "conductivity", { placeholder: lambdaHint(l.material) })),
                lbl("Service life yrs", numField(l, "service_life", { min: 1, step: 1, placeholder: "default", title: "Years before this layer is replaced, for whole-life carbon (B4). Empty: the RICS default for its element and position, or the study period." })),
            ),
        );
    } else if (kind === "air") {
        opts.push(
            h(
                "div",
                { class: "as-opts" },
                lbl("R-value m²K/W", numField(l, "r_value", { placeholder: "ISO 6946 table" })),
                h("label", { class: "as-check" }, h("input", { type: "checkbox", checked: !!l.ventilated, onchange: (e) => ((e.target.checked ? (l.ventilated = true) : delete l.ventilated), preview()) }), "Well ventilated to outside"),
            ),
        );
    } else {
        const em = l.emissivity ?? [0.837, 0.837];
        const setE = (k) => (e) => {
            const v = Number(e.target.value);
            const next = [...(l.emissivity ?? [0.837, 0.837])];
            next[k] = Number.isFinite(v) && v > 0 && v <= 1 ? v : 0.837;
            if (next[0] === 0.837 && next[1] === 0.837) delete l.emissivity;
            else l.emissivity = next;
            preview();
        };
        opts.push(
            h(
                "div",
                { class: "as-opts" },
                lbl("Gas", h("select", { onchange: (e) => ((l.gas = e.target.value), preview()) }, GASES.map((g) => h("option", { value: g, selected: (l.gas ?? "air") === g }, g)))),
                lbl("ε outer face", h("input", { type: "number", step: "any", min: 0.01, max: 1, value: em[0], title: "Emissivity of the glass surface facing the gap, outer side. 0.837 uncoated; low-E about 0.02–0.2", oninput: setE(0) })),
                lbl("ε inner face", h("input", { type: "number", step: "any", min: 0.01, max: 1, value: em[1], oninput: setE(1) })),
            ),
        );
    }
    // Framing
    if (kind !== "gas") {
        if (l.bridge) {
            opts.push(
                h(
                    "div",
                    { class: "as-opts as-sub" },
                    h("span", { class: "as-sublabel" }, "Framing"),
                    materialField(l.bridge, "material", { placeholder: "e.g. timber frame" }),
                    lbl("% of area", numField(l.bridge, "fraction", { scale: 100, title: "Share of the layer's area taken by the framing" })),
                    lbl("λ W/m·K", numField(l.bridge, "conductivity", { placeholder: lambdaHint(l.bridge.material) })),
                    lbl("Width mm", numField(l.bridge, "width", { placeholder: "45", title: "Width of one member, for the section diagram" })),
                    lbl("Spacing mm", numField(l.bridge, "spacing", { placeholder: "from %", title: "Centre-to-centre spacing, for the section diagram; the heat flow and carbon use the % of area" })),
                    h("button", { type: "button", class: "icon", title: "Remove framing", onclick: () => (delete l.bridge, restructure()) }, "✕"),
                ),
            );
        }
    }
    // Quantity override and extra items
    if (kind === "material") {
        for (const [k, it] of (l.items ?? []).entries()) {
            opts.push(
                h(
                    "div",
                    { class: "as-opts as-sub" },
                    h("span", { class: "as-sublabel" }, "Also counts"),
                    materialField(it, "material", { placeholder: "e.g. reinforcing steel", allowEmpty: false }),
                    lbl("per m²", numField(it, "quantity")),
                    lbl("unit", unitSelect(it)),
                    h("button", { type: "button", class: "icon", title: "Remove", onclick: () => (l.items.splice(k, 1), l.items.length || delete l.items, restructure()) }, "✕"),
                ),
            );
        }
        if (l.quantity != null || l.unit) {
            opts.push(
                h(
                    "div",
                    { class: "as-opts as-sub" },
                    h("span", { class: "as-sublabel" }, "Quantity"),
                    lbl("per m² (replaces thickness)", numField(l, "quantity")),
                    lbl("unit", unitSelect(l)),
                    h("button", { type: "button", class: "icon", title: "Work the quantity out from thickness", onclick: () => (delete l.quantity, delete l.unit, restructure()) }, "✕"),
                ),
            );
        }
    }
    const adds = [];
    if (kind !== "gas" && !l.bridge) adds.push(h("button", { type: "button", class: "link", onclick: () => ((l.bridge = { name: "Timber studs", material: "nabers/ceilings-and-walls/timber-frame", fraction: 0.1 }), restructure()) }, "+ framing"));
    if (kind === "material") {
        adds.push(h("button", { type: "button", class: "link", title: "Something in this layer that counts for carbon only, e.g. reinforcement", onclick: () => ((l.items ??= []).push({ material: "nabers/reinforcing-steel/bar-and-mesh-reinforcing-steel", quantity: 0, unit: "kg" }), restructure()) }, "+ item"));
        if (l.quantity == null && !l.unit) adds.push(h("button", { type: "button", class: "link", title: "Enter the amount per m² instead of working it out from thickness", onclick: () => ((l.quantity = 0), restructure()) }, "+ quantity"));
    }
    adds.push(h("details", { class: "as-note", open: !!l.note }, h("summary", {}, "note"), textField(l, "note", { placeholder: "Note" })));
    return h("div", { class: "as-card", "data-layer": i, onmouseenter: () => highlight(i), onmouseleave: () => highlight(null) }, head, opts, h("div", { class: "as-adds" }, adds));
}

function lambdaHint(id) {
    const f = id && ui.fdb.get(id);
    const k = f && ui.fdb.physical(f).conductivity?.value;
    return k != null ? `${num(k)} from factor` : "none in database";
}

function frameFields(d) {
    const fr = d.frame;
    return h(
        "div",
        { class: "as-card" },
        h("div", { class: "as-card-head" }, h("span", { class: "as-num frame" }, "F"), h("strong", {}, "Frame"), materialField(fr, "material", { placeholder: "e.g. extruded aluminium" })),
        h(
            "div",
            { class: "as-opts" },
            lbl("Label", textField(fr, "name")),
            lbl("% of window area", numField(fr, "fraction", { scale: 100 })),
            lbl("Uf W/m²K", numField(fr, "u_value")),
            lbl("ψ glass edge W/m·K", numField(fr, "psi", { placeholder: "0" })),
        ),
        h(
            "div",
            { class: "as-opts" },
            lbl("Quantity per m² of window", numField(fr, "quantity", { placeholder: "or give a depth" })),
            lbl("unit", unitSelect(fr)),
            lbl("Depth mm (solid frames)", numField(fr, "depth", { placeholder: "timber, uPVC" })),
            lbl("Sightline mm", numField(fr, "sightline", { placeholder: "for the diagram" })),
            lbl("Edge length m/m²", numField(fr, "edge_length", { placeholder: "3" })),
        ),
        lbl("Frame data reference", textField(fr, "reference", { placeholder: "AFRC rating, manufacturer data…" })),
    );
}

function renderForm(box, keepScroll = false) {
    const { mode, base, draft: d } = ui.editing;
    const scroll = box.scrollTop;
    const keepsId = mode === "edit" || mode === "override";
    const titles = { new: "New assembly", edit: "Edit assembly", override: "Override assembly", copy: "New assembly from a copy" };
    const idInput = h("input", {
        type: "text",
        name: "id",
        value: d.id,
        readOnly: keepsId,
        spellcheck: "false",
        oninput: (e) => {
            ui.editing.idTouched = true;
            d.id = e.target.value.trim();
        },
    });
    const autoId = () => {
        if (ui.editing.idTouched) return;
        const n = slug(d.name ?? "");
        d.id = n ? `custom/${d.type}/${n}` : "";
        idInput.value = d.id;
    };
    autoId();
    const errors = h("div", { class: "cf-errors", role: "alert" });
    const form = h("form", { class: "cf-form as-form", novalidate: true });
    fill(form,
        h("div", { class: "cf-title" }, h("h3", {}, titles[mode])),
        mode === "override" ? h("p", { class: "note" }, `Your version replaces ${sourceLabel(base.source)}'s for id ${base.id}. Delete the override to go back.`) : null,
        h("div", { id: "as-preview" }),
        lbl("Name *", textField(d, "name", { name: "name", onchange: () => (autoId(), preview()) })),
        h(
            "div",
            { class: "cf-row" },
            lbl(
                "Type *",
                h(
                    "select",
                    {
                        disabled: keepsId,
                        onchange: (e) => {
                            // An untouched new assembly gets the starter layers of its new type.
                            if (mode === "new" && JSON.stringify(d.layers) === JSON.stringify(NEW_LAYERS[d.type])) d.layers = clone(NEW_LAYERS[e.target.value]);
                            d.type = e.target.value;
                            if (d.type === "window") {
                                d.frame ??= clone(NEW_FRAME);
                                for (const l of d.layers) if (l.kind === "air") l.kind = "gas", delete l.ventilated, delete l.bridge;
                            } else {
                                delete d.frame, delete d.glazing_u, delete d.glazing_g;
                                for (const l of d.layers) if (l.kind === "gas") l.kind = "air", delete l.gas, delete l.emissivity;
                            }
                            if (d.type !== "floor") delete d.on_ground;
                            autoId();
                            renderForm(box, true);
                        },
                    },
                    TYPES.map((t) => h("option", { value: t, selected: d.type === t }, TYPE_LABELS[t])),
                ),
            ),
            lbl("Id *", idInput),
        ),
        lbl("Description", h("textarea", { rows: 2, value: d.description ?? "", oninput: (e) => ((e.target.value.trim() ? (d.description = e.target.value.trim()) : delete d.description), 0) })),
        d.type === "floor"
            ? h("label", { class: "as-check" }, h("input", { type: "checkbox", checked: !!d.on_ground, onchange: (e) => ((e.target.checked ? (d.on_ground = true) : delete d.on_ground), preview()) }), "Slab on ground (U-value excludes the ground)")
            : null,
        h("div", { class: "cf-group" }, `Layers · ${LAYER_ORDER[d.type]}`),
        d.layers.map((l, i) => layerCard(d, l, i)),
        h(
            "div",
            { class: "as-adds" },
            h("button", { type: "button", onclick: () => (d.layers.push({ thickness: 10 }), renderForm(box, true)) }, "＋ Material layer"),
            h("button", { type: "button", onclick: () => (d.layers.push(d.type === "window" ? { kind: "gas", thickness: 12 } : { kind: "air", thickness: 25 }), renderForm(box, true)) }, d.type === "window" ? "＋ Gas gap" : "＋ Air space"),
        ),
        d.type === "window"
            ? [
                  frameFields(d),
                  lbl("Declared Ug W/m²K (optional)", numField(d, "glazing_u", { placeholder: "calculated from the panes" })),
                  lbl("Solar g⊥ of the glazing (optional)", numField(d, "glazing_g", { step: "0.01", placeholder: "estimated from the panes", title: "Total solar energy transmittance at normal incidence (EN 410), 0–1: for solar gains. Left empty, SAP 10.2 Table 6b by the panes: single 0.85, double 0.76, low-E double 0.63, triple 0.68, low-E triple 0.57." })),
              ]
            : null,
        h(
            "div",
            { class: "cf-row" },
            lbl("Declared U-value W/m²K (optional)", numField(d, "u_value", { placeholder: "calculated" })),
            lbl("U-value reference", textField(d, "u_value_reference", { placeholder: "test report, rating…" })),
        ),
        lbl("Reference", textField(d, "reference", { placeholder: "drawing, specification, source" })),
        lbl("Notes", h("textarea", { rows: 2, value: d.notes ?? "", oninput: (e) => (e.target.value.trim() ? (d.notes = e.target.value.trim()) : delete d.notes) })),
        lbl("Added by", h("input", { type: "text", name: "author", value: d.added_by ?? localStorage.getItem(AUTHOR_KEY) ?? "" })),
        errors,
        h(
            "div",
            { class: "cf-actions" },
            h("button", { type: "submit", class: "primary" }, mode === "override" ? "Save override" : "Save assembly"),
            h("button", { type: "button", onclick: () => select(mode === "new" ? null : (base?.id ?? null)) }, "Cancel"),
        ),
    );
    form.addEventListener("submit", (e) => {
        e.preventDefault();
        const problems = save(form);
        fill(errors, problems.map((p) => h("div", {}, p)));
    });
    box.replaceChildren(form);
    preview();
    if (keepScroll) box.scrollTop = scroll;
}

/** Re-draw the live preview (diagram, totals, issues) from the draft. */
function preview() {
    const el = $("as-preview");
    if (!el || !ui.editing) return;
    const d = ui.editing.draft;
    if (!d.layers.length) return fill(el, h("p", { class: "note" }, "Add a layer to see the section."));
    const valid = d.layers.every((l) => Number.isFinite(l.thickness));
    if (!valid) return fill(el, h("p", { class: "note" }, "Give every layer a thickness to see the section."));
    const a = { ...d, name: d.name || "New assembly" };
    let r;
    try {
        r = calc(a);
    } catch (e) {
        return fill(el, h("p", { class: "cf-errors" }, e.message));
    }
    fill(el, diagram(a, r, { preview: true }), kpis(r), issuesBox(r));
}

function save(form) {
    const { mode, base, draft } = ui.editing;
    const a = clone(draft);
    a.name = (a.name ?? "").trim();
    const author = String(new FormData(form).get("author") ?? "").trim();
    if (author) {
        localStorage.setItem(AUTHOR_KEY, author);
        a.added_by = author;
    }
    a.added = mode === "edit" ? (base.added ?? today()) : today();
    const problems = validateAssembly(a);
    if ((mode === "new" || mode === "copy") && a.id) {
        const clash = ui.db.get(a.id);
        if (clash) problems.push(`Id ${a.id} is already used by "${clash.name}" (${sourceLabel(clash.source)}). Choose another id, or use Override on that assembly.`);
    }
    if (problems.length) return problems;
    const i = ui.user.findIndex((x) => x.id === a.id);
    if (i >= 0) ui.user[i] = a;
    else ui.user.push(a);
    saveUser();
    if (!visible().some((x) => x.id === a.id)) {
        ui.query = ui.type = ui.source = "";
        $("as-search").value = "";
    }
    renderFilters();
    select(a.id);
    ui.setStatus(`Saved assembly ${a.name}`);
    return [];
}

// ---------- import / export ----------

function download(name, content) {
    const a = h("a", { href: URL.createObjectURL(new Blob([content], { type: "application/json" })), download: name });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportCustom() {
    const merged = new Map();
    for (const a of ui.fileDb.all()) if (a.source === "custom") merged.set(a.id, bare(a));
    for (const a of ui.user) merged.set(a.id, bare(a));
    const source = ui.fileDb.sources.get("custom") ?? { id: "custom", name: "Project-specific and manually added assemblies" };
    download("custom.json", JSON.stringify({ $schema: "./schema.json", source, assemblies: [...merged.values()] }, null, 2) + "\n");
    ui.setStatus(`Exported ${merged.size} custom assemblies. Save the file as data/assemblies/custom.json, then run: python tools/assembly_db.py check`);
}

async function importFile(file) {
    let doc;
    try {
        doc = JSON.parse(await file.text());
    } catch (e) {
        return ui.setStatus(`Could not read ${file.name}: ${e.message}`, true);
    }
    const list = Array.isArray(doc) ? doc : doc?.assemblies;
    if (!Array.isArray(list)) return ui.setStatus(`${file.name} has no "assemblies" list.`, true);
    let added = 0;
    const skipped = [];
    for (const raw of list) {
        const a = raw && typeof raw === "object" ? bare(raw) : raw;
        const problems = validateAssembly(a);
        if (problems.length) {
            skipped.push(`${a?.id ?? "?"}: ${problems[0]}`);
            continue;
        }
        const i = ui.user.findIndex((x) => x.id === a.id);
        if (i >= 0) ui.user[i] = a;
        else ui.user.push(a);
        added++;
    }
    saveUser();
    renderFilters();
    renderList();
    renderDetail();
    ui.setStatus(`Imported ${added} assemblies from ${file.name}` + (skipped.length ? `; skipped ${skipped.length} (${skipped.slice(0, 2).join("; ")}${skipped.length > 2 ? "…" : ""})` : ""), skipped.length > 0);
}

function clearUser() {
    if (!ui.user.length) return;
    if (!confirm(`Remove all ${ui.user.length} assemblies added in this browser? Export custom.json first if you want to keep them.`)) return;
    ui.user = [];
    saveUser();
    select(null);
    renderFilters();
    ui.setStatus("Removed the assemblies added in this browser");
}

function materialList() {
    fill($("as-materials"), ui.fdb.all().map((f) => h("option", { value: f.id }, `${f.name} (${f.type ?? ""}, per ${UNIT_LABELS[f.declared_unit]}${isEstimate(f) && !/estimate/i.test(f.name) ? ", estimate" : ""})`)));
}

// ---------- setup ----------

/** Open the assemblies window, optionally showing one assembly. */
export async function openAssemblies(id = null) {
    try {
        ui.fdb = (await ensureAssemblyDb()).fdb;
    } catch (e) {
        return ui.setStatus(`Could not load the assemblies: ${e.message}`, true);
    }
    if (id && ui.db.get(id)) {
        ui.query = ui.type = ui.source = "";
        $("as-search").value = "";
        renderFilters();
        ui.selectedId = id;
        ui.editing = null;
    }
    materialList();
    renderList();
    renderDetail();
    $("assembly-dialog").showModal();
    if (id) $("as-rows").querySelector("tr.active")?.scrollIntoView({ block: "center" });
    else $("as-search").focus();
}

export function initAssemblyPanel({ setStatus, designTemperature }) {
    ui.setStatus = setStatus;
    if (designTemperature) ui.designTemperature = designTemperature;
    const dialog = $("assembly-dialog");
    $("btn-assemblies").onclick = () => openAssemblies();
    // Factors added or changed in the factor window change the results here.
    window.addEventListener("carbonfactorschange", (e) => {
        ui.fdb = e.detail;
        if (!dialog.open) return;
        materialList();
        renderList();
        if (!ui.editing) renderDetail();
        else preview();
    });
    $("as-close").onclick = () => dialog.close();
    dialog.addEventListener("click", (e) => e.target === dialog && dialog.close());
    $("as-search").addEventListener("input", (e) => ((ui.query = e.target.value), renderList()));
    $("as-type").addEventListener("change", (e) => ((ui.type = e.target.value), renderList()));
    $("as-source").addEventListener("change", (e) => ((ui.source = e.target.value), renderList()));
    $("as-stat").addEventListener("change", (e) => {
        ui.stat = e.target.value;
        renderList();
        if (ui.editing) preview();
        else renderDetail();
    });
    $("as-new").onclick = () => {
        ui.selectedId = null;
        renderList();
        edit("new");
    };
    $("as-export").onclick = exportCustom;
    $("as-import").onclick = () => $("as-file").click();
    $("as-file").onchange = (e) => {
        const file = e.target.files[0];
        e.target.value = "";
        if (file) importFile(file);
    };
    $("as-clear").onclick = clearUser;
}
