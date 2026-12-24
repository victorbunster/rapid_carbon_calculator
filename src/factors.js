// Embodied carbon factor database (data/carbon/). No dependencies.
//
//   import { loadFactorDb } from "./factors.js";
//   const db = await loadFactorDb();
//   const f = db.get("nabers/concrete-in-situ/over-25-mpa-to-max-32-mpa");
//   db.carbon(f, 120, "m3");          // kgCO2e for 120 m³ with the default factor
//   db.search("plasterboard");
//   db.physical(f);                   // { density, conductivity }, each { value, source, reference, ... }
//
// Sources load in the order listed in index.json. A factor whose id appears again
// in a later source replaces the earlier one. Factors kept outside the files (for
// example ones a user adds in the browser) can be passed as `extra` and win over all.

const DATA_URL = new URL("../data/carbon/", import.meta.url);

/** kg in one of each mass unit; quantities in these units can use gwp.per_kg. */
export const MASS_UNITS = { kg: 1, t: 1000 };

export const UNITS = ["kg", "t", "m", "m2", "m3", "kW", "unit"];
export const UNIT_LABELS = { kg: "kg", t: "t", m: "m", m2: "m²", m3: "m³", kW: "kW", unit: "unit" };
export const ID_PATTERN = /^[a-z0-9][a-z0-9._/-]*$/;

/** Lower-case, dash-separated id segment, e.g. ">25 MPa to ≤32 MPa" -> "over-25-mpa-to-max-32-mpa". */
export function slug(text) {
    const words = { "≤": " max ", "≥": " min ", ">": " over ", "<": " under ", "+": " plus ", "&": " and ", "%": " pct ", "³": "3", "²": "2" };
    return String(text)
        .toLowerCase()
        .replace(/[≤≥><+&%³²]/g, (c) => words[c])
        .normalize("NFKD")
        .replace(/[̀-ͯ]/g, "")
        .replace(/(\d)\.(\d)/g, "$1-$2")
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "");
}

export class FactorDb {
    constructor() {
        this.factors = new Map(); // id -> factor (with .source = source id)
        this.sources = new Map(); // source id -> source record
        this.overrides = []; // { id, from, to, replaced }: a later source replaced an earlier factor
        this.properties = new Map(); // factor id -> { entry, source }: density / conductivity from a properties file
    }

    /** Attach a properties file (see properties.schema.json); later files win per factor id. */
    addProperties(doc) {
        this.sources.set(doc.source.id, doc.source);
        for (const entry of doc.properties ?? []) this.properties.set(entry.factor, { entry, source: doc.source.id });
        return this;
    }

    /**
     * Density (kg/m³) and thermal conductivity (W/m·K) of a factor, each with where it comes from.
     * Order: values the factor sets itself; for density, a factor declared per m³ uses its
     * mass_per_unit; then the properties file entry for its id. Missing values are left out.
     */
    physical(factor) {
        const f = typeof factor === "string" ? this.get(factor) : factor;
        const out = {};
        if (!f) return out;
        const { entry, source } = this.properties.get(f.id) ?? {};
        const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null));
        if (f.density != null) out.density = clean({ value: f.density, source: f.source, reference: f.properties_reference });
        else if (f.declared_unit === "m3" && f.mass_per_unit) out.density = { value: f.mass_per_unit, source: f.source, reference: "mass per declared unit (m³)" };
        else if (entry?.density != null) out.density = clean({ value: entry.density, source, reference: entry.reference, note: entry.note });
        if (f.conductivity != null) out.conductivity = clean({ value: f.conductivity, source: f.source, reference: f.properties_reference });
        else if (entry?.conductivity != null)
            out.conductivity = clean({ value: entry.conductivity, source, reference: entry.reference, at_density: entry.density, note: entry.note });
        return out;
    }

    add(sourceRecord, factors) {
        this.sources.set(sourceRecord.id, sourceRecord);
        for (const f of factors) {
            const problem = checkFactor(f);
            if (problem) {
                console.warn(`carbon factor skipped (${sourceRecord.id}): ${problem}`, f);
                continue;
            }
            const prev = this.factors.get(f.id);
            if (prev) this.overrides.push({ id: f.id, from: prev.source, to: sourceRecord.id, replaced: prev });
            this.factors.set(f.id, { ...f, source: sourceRecord.id });
        }
        return this;
    }

    /** A copy of this database with one more source applied on top. */
    extend(sourceRecord, factors) {
        const db = new FactorDb();
        db.sources = new Map(this.sources);
        db.factors = new Map(this.factors);
        db.overrides = [...this.overrides];
        db.properties = new Map(this.properties);
        return db.add(sourceRecord, factors);
    }

    get(id) {
        return this.factors.get(id);
    }

    all() {
        return [...this.factors.values()];
    }

    types() {
        return [...new Set(this.all().map((f) => f.type ?? ""))].sort();
    }

    /** Factors whose id/name/type/category/description contain every word of `text`. */
    search(text = "", { unit } = {}) {
        const words = text.toLowerCase().split(/\s+/).filter(Boolean);
        return this.all().filter((f) => {
            if (unit && f.declared_unit !== unit) return false;
            const hay = [f.id, f.name, f.type, f.category, f.description].join(" ").toLowerCase();
            return words.every((w) => hay.includes(w));
        });
    }

    /** kgCO2e for `quantity` of `factor` (object or id), given in its declared unit or in kg / t. */
    carbon(factor, quantity, unit, stat = "default") {
        const f = typeof factor === "string" ? this.get(factor) : factor;
        if (!f) throw new Error(`Unknown carbon factor ${factor}`);
        unit ??= f.declared_unit;
        if (unit === f.declared_unit) return quantity * f.gwp.per_unit[stat];
        if (unit in MASS_UNITS) {
            const kg = quantity * MASS_UNITS[unit];
            const perKg = f.gwp.per_kg?.[stat];
            if (perKg != null) return kg * perKg;
            if (f.mass_per_unit) return (kg / f.mass_per_unit) * f.gwp.per_unit[stat];
        }
        throw new Error(`${f.id}: cannot use '${unit}'; declared unit is '${f.declared_unit}'`);
    }
}

const isNum = (v) => typeof v === "number" && Number.isFinite(v);

/**
 * Problems with a factor, as readable messages (empty if it is fine). Covers the rules
 * of data/carbon/schema.json that matter at runtime; `python tools/carbon_db.py check`
 * applies the whole schema to the files.
 */
export function validateFactor(f) {
    if (!f || typeof f !== "object") return ["Not a factor object."];
    const e = [];
    if (typeof f.id !== "string" || !f.id) e.push("Id is required.");
    else if (!ID_PATTERN.test(f.id)) e.push("Id must start with a lower-case letter or digit and use only a–z, 0–9 and . _ / -");
    if (typeof f.name !== "string" || !f.name.trim()) e.push("Name is required.");
    if (!UNITS.includes(f.declared_unit)) e.push(`Declared unit must be one of ${UNITS.join(", ")}.`);
    if (!isNum(f.gwp?.per_unit?.default)) e.push("GWP per declared unit (default) is required.");
    for (const basis of ["per_unit", "per_kg"]) {
        const s = f.gwp?.[basis];
        if (s == null) continue;
        for (const [k, v] of Object.entries(s)) if (!isNum(v)) e.push(`GWP ${basis.replace("_", " ")} ${k} must be a number.`);
        if (isNum(s.min) && isNum(s.max) && s.min > s.max) e.push(`GWP ${basis.replace("_", " ")}: min is greater than max.`);
    }
    if (f.mass_per_unit != null) {
        if (!isNum(f.mass_per_unit) || f.mass_per_unit <= 0) e.push("Mass per unit must be a positive number.");
        else if (f.declared_unit in MASS_UNITS && f.mass_per_unit !== MASS_UNITS[f.declared_unit])
            e.push(`Mass per unit must be ${MASS_UNITS[f.declared_unit]} for unit '${f.declared_unit}'.`);
    }
    for (const [k, v] of Object.entries(f.carbon_storage ?? {})) {
        if (!isNum(v) || v < 0) e.push(`Carbon storage ${k.replace("_", " ")} must be a number ≥ 0.`);
    }
    if (f.density != null && (!isNum(f.density) || f.density <= 0)) e.push("Density must be a positive number.");
    if (f.conductivity != null && (!isNum(f.conductivity) || f.conductivity <= 0)) e.push("Thermal conductivity must be a positive number.");
    return e;
}

/** First problem with a factor, or null. */
export function checkFactor(f) {
    const problems = validateFactor(f);
    return problems.length ? `${f?.id ?? "(no id)"}: ${problems[0]}` : null;
}

async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
}

/**
 * Load every source in index.json.
 * @param {object} [opts]
 * @param {string|URL} [opts.baseUrl] folder holding index.json (default: data/carbon/ next to src/)
 * @param {object[]} [opts.extra] extra factors, applied last as source "user"
 * @param {(url: URL) => Promise<object>} [opts.read] JSON reader; in Node pass
 *   `async (u) => JSON.parse(await fs.readFile(u, "utf8"))` to read from disk
 */
export async function loadFactorDb({ baseUrl = DATA_URL, extra = [], read = fetchJson } = {}) {
    const base = new URL(baseUrl, globalThis.location?.href);
    const index = await read(new URL("index.json", base));
    const [docs, props] = await Promise.all([
        Promise.all(index.sources.map((name) => read(new URL(name, base)))),
        Promise.all((index.properties ?? []).map((name) => read(new URL(name, base)))),
    ]);
    const db = new FactorDb();
    for (const doc of docs) db.add(doc.source, doc.factors);
    for (const doc of props) db.addProperties(doc);
    if (extra.length) db.add({ id: "user", name: "Added in this browser" }, extra);
    return db;
}
