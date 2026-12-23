// Operational carbon (EN 15978 stage B6): delivered energy (hvac.js) × the emission factor of
// each energy carrier at the site.
//
//   kgCO2e/yr = Σ over carriers of delivered kWh/yr × kgCO2e/kWh
//
// Factors come from data/energy/, chosen by the site's location: its region (GeoNames admin1,
// e.g. an Australian state), else its country, else a world default. Each factor has a scope 1
// (fuel burnt on site) or scope 2 (electricity bought) part and a scope 3 (upstream) part where
// the source splits them; some sources give one combined life-cycle value. The project may
// override any carrier's factor. Monthly values follow the monthly delivered energy, so PV (step
// 3) can be netted off by month, and a later step can pass another year's factor set.
//
//   import { factorsForSite, loadEnergyDb, operationalCarbon } from "./operational.js";
//   const db = await loadEnergyDb();
//   const factors = factorsForSite(project.site, db, project.energy.factors);
//   const c = operationalCarbon(deliveredEnergy(...), factors);
//   c.kg                       // kgCO2e/yr, scopes 1–3

import { CARRIERS } from "./hvac.js";

const DATA_URL = new URL("../data/energy/", import.meta.url);

/** What the headline total counts. Both parts are always reported apart as well. */
export const HEADLINES = {
    all: { label: "Scopes 1, 2 and 3", short: "scopes 1–3" },
    direct: { label: "Scopes 1 and 2", short: "scopes 1–2" },
};
export const DEFAULT_HEADLINE = "all";

/** The project's energy settings: the headline, and factor overrides by carrier ({ value, note }; absent = the site's default). */
export const emptyEnergy = () => ({ headline: DEFAULT_HEADLINE, factors: {} });

/** project.energy with defaults filled in and anything unusable dropped. */
export function normaliseEnergy(e) {
    const out = emptyEnergy();
    if (e?.headline in HEADLINES) out.headline = e.headline;
    for (const [carrier, f] of Object.entries(e?.factors ?? {})) {
        if (!(carrier in CARRIERS) || !f || !(typeof f.value === "number" && f.value >= 0 && f.value < 10)) continue;
        out.factors[carrier] = { value: f.value, note: typeof f.note === "string" ? f.note : "" };
    }
    return out;
}

const num = (v) => typeof v === "number" && Number.isFinite(v);

/** Problems with a factor entry (the rules of data/energy/schema.json that matter to the app). */
export function validateFactor(f) {
    const e = [];
    if (!f || typeof f !== "object") return ["not an object"];
    if (!(f.carrier in CARRIERS)) e.push(`unknown carrier ${f.carrier}`);
    if (f.region != null && f.country == null) e.push("a region needs its country");
    if (!(num(f.total) && f.total >= 0)) e.push("total must be a number of at least 0");
    for (const k of ["scope1_2", "scope3"]) if (f[k] != null && !(num(f[k]) && f[k] >= 0)) e.push(`${k} must be a number of at least 0`);
    if (f.scope3 != null && f.scope1_2 == null) e.push("scope3 without scope1_2");
    if (!f.area) e.push("area is required");
    return e;
}

/** How specific a match is. */
const levelOf = (f) => (f.region != null ? "region" : f.country != null ? "country" : "world");

/** Factors from every source in load order; an earlier source wins a tie. */
export class EnergyDb {
    constructor() {
        this.factors = [];
        this.sources = new Map();
    }

    add(source, factors) {
        this.sources.set(source.id, source);
        for (const f of factors) this.factors.push({ ...f, source: source.id });
    }

    /** The factor for a carrier at an area: its region, else its country, else the world; null if none. */
    match(carrier, country = null, region = null) {
        const mine = this.factors.filter((f) => f.carrier === carrier);
        const tries = [];
        if (country && region) tries.push((f) => f.country === country && f.region === String(region));
        if (country) tries.push((f) => f.country === country && f.region == null);
        tries.push((f) => f.country == null);
        for (const t of tries) {
            const f = mine.find(t);
            if (f) return f;
        }
        return null;
    }
}

async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
}

/** Load every source in data/energy/index.json. Entries that fail validateFactor are skipped with a warning. */
export async function loadEnergyDb({ baseUrl = DATA_URL, read = fetchJson } = {}) {
    const base = new URL(baseUrl, globalThis.location?.href);
    const index = await read(new URL("index.json", base));
    const docs = await Promise.all(index.sources.map((name) => read(new URL(name, base))));
    const db = new EnergyDb();
    for (const doc of docs) {
        const ok = doc.factors.filter((f) => {
            const problems = validateFactor(f);
            if (problems.length) console.warn(`data/energy/${doc.source.id}: skipped ${f?.id}: ${problems[0]}`);
            return !problems.length;
        });
        db.add(doc.source, ok);
    }
    return db;
}

/** The site's country (ISO alpha-2) and region (GeoNames admin1 code), from project.site.place; nulls when unknown. */
export function siteArea(site) {
    const p = site?.place ?? {};
    return { country: p.countryCode ?? null, region: p.admin1Code ?? null, countryName: p.country ?? null, regionName: p.admin1 ?? null };
}

/**
 * The factor of every carrier at the site: { <carrier>: factor | null }, null where nothing matches
 * and the project gives no value (district heat and cooling, which depend on the network).
 *
 * factor = { value (kgCO2e/kWh, scopes 1–3), scope1_2, scope3 (null when the source doesn't split them
 *            or doesn't publish scope 3), area, year, level ("region" | "country" | "world" | "project"),
 *            source ({ id, name, attribution, ... } or null), id, basis, note,
 *            combined (no scope split), partial (scope 3 not published), fallback (a world average for
 *            electricity: the user should enter the local grid's), overridden, default (the data's factor) }
 */
export function factorsForSite(site, db, overrides = {}) {
    const { country, region } = siteArea(site);
    const out = {};
    for (const carrier of Object.keys(CARRIERS)) {
        const f = db?.match(carrier, country, region) ?? null;
        const def = f && {
            value: f.total,
            scope1_2: f.scope1_2 ?? null,
            scope3: f.scope3 ?? null,
            area: f.area,
            year: f.year,
            level: levelOf(f),
            source: db.sources.get(f.source) ?? { id: f.source, name: f.source },
            id: f.id,
            basis: f.basis ?? null,
            note: f.note ?? null,
            combined: f.scope1_2 == null,
            partial: f.scope1_2 != null && f.scope3 == null,
            fallback: carrier === "electricity" && levelOf(f) === "world",
            overridden: false,
            default: null,
        };
        const own = overrides?.[carrier];
        if (own && num(own.value) && own.value >= 0) {
            out[carrier] = {
                value: own.value, scope1_2: null, scope3: null, area: "This project", year: null, level: "project", source: null, id: null,
                basis: null, note: own.note || null, combined: false, partial: false, fallback: false, overridden: true, default: def,
            };
        } else out[carrier] = def;
    }
    return out;
}

/** kgCO2e per kWh a factor counts toward the headline. A combined or overridden value counts in full either way. */
export function headlineRate(factor, headline = DEFAULT_HEADLINE) {
    if (!factor) return null;
    if (headline === "direct" && factor.scope1_2 != null) return factor.scope1_2;
    return factor.value;
}

const zeros = () => Array(12).fill(0);
const addInto = (target, monthly) => monthly.forEach((v, i) => (target[i] += v));

/**
 * Operational carbon of one building (or the site) from a deliveredEnergy() result; null without one.
 *
 * Returns {
 *   byCarrier: { <carrier>: { kg, monthly[12], kWh, factor, scope1_2, scope3 } },  scope parts in kg, null when unknown
 *   byEndUse:  { heating, cooling, auxiliary }: { kg, monthly[12], carrier },
 *   kg, monthly[12],                       headline total (kgCO2e/yr)
 *   scope1_2, scope3,                      kg in each scope, from the factors that split them
 *   unsplit,                               kg from combined or project factors, in neither part
 *   missing:  carriers in use with no factor (not counted),
 *   partial:  carriers whose scope 3 isn't published (counted as 0),
 *   combined: carriers with a combined life-cycle factor,
 *   complete                               delivered energy complete, every carrier has a factor, and (scopes 1–3) none is partial
 * }
 */
export function operationalCarbon(delivered, factors, { headline = DEFAULT_HEADLINE } = {}) {
    if (!delivered) return null;
    const byCarrier = {};
    const missing = [], partial = [], combined = [];
    let scope1_2 = 0, scope3 = 0, unsplit = 0;
    for (const [carrier, d] of Object.entries(delivered.byCarrier)) {
        const f = factors?.[carrier] ?? null;
        const rate = headlineRate(f, headline);
        if (rate == null) {
            if (d.annual > 0) missing.push(carrier);
            continue;
        }
        if (f.partial && d.annual > 0) partial.push(carrier);
        if (f.combined && d.annual > 0) combined.push(carrier);
        const s12 = f.scope1_2 != null ? d.annual * f.scope1_2 : null;
        const s3 = f.scope1_2 != null ? d.annual * (f.scope3 ?? 0) : null;
        if (s12 == null) unsplit += d.annual * f.value;
        else {
            scope1_2 += s12;
            scope3 += s3;
        }
        byCarrier[carrier] = { kg: d.annual * rate, monthly: d.monthly.map((v) => v * rate), kWh: d.annual, factor: f, scope1_2: s12, scope3: f.scope3 != null ? s3 : null };
    }
    const byEndUse = {};
    for (const [k, u] of Object.entries(delivered.byEndUse)) {
        const rate = u.carrier ? headlineRate(factors?.[u.carrier], headline) : null;
        byEndUse[k] = { kg: rate == null ? 0 : u.annual * rate, monthly: rate == null ? zeros() : u.monthly.map((v) => v * rate), carrier: u.carrier ?? null };
    }
    const monthly = zeros();
    for (const c of Object.values(byCarrier)) addInto(monthly, c.monthly);
    const kg = Object.values(byCarrier).reduce((s, c) => s + c.kg, 0);
    const complete = !!delivered.complete && !missing.length && (headline !== "all" || !partial.length);
    return { byCarrier, byEndUse, kg, monthly, scope1_2, scope3, unsplit, missing, partial, combined, complete, headline };
}

/** Site total of several operationalCarbon() results (nulls skipped), in the same shape; null when there are none. */
export function sumOperational(list) {
    const items = list.filter(Boolean);
    if (!items.length) return null;
    const byCarrier = {};
    const byEndUse = {};
    const monthly = zeros();
    const union = (key) => [...new Set(items.flatMap((c) => c[key]))];
    for (const c of items) {
        for (const [k, v] of Object.entries(c.byCarrier)) {
            const t = (byCarrier[k] ??= { kg: 0, monthly: zeros(), kWh: 0, factor: v.factor, scope1_2: null, scope3: null });
            t.kg += v.kg;
            t.kWh += v.kWh;
            addInto(t.monthly, v.monthly);
            if (v.scope1_2 != null) t.scope1_2 = (t.scope1_2 ?? 0) + v.scope1_2;
            if (v.scope3 != null) t.scope3 = (t.scope3 ?? 0) + v.scope3;
        }
        for (const [k, u] of Object.entries(c.byEndUse)) {
            const t = (byEndUse[k] ??= { kg: 0, monthly: zeros(), carrier: undefined });
            t.kg += u.kg;
            addInto(t.monthly, u.monthly);
            if (u.kg > 0) t.carrier = t.carrier === undefined || t.carrier === u.carrier ? u.carrier : null;
        }
        addInto(monthly, c.monthly);
    }
    for (const u of Object.values(byEndUse)) u.carrier ??= null;
    const sum = (key) => items.reduce((s, c) => s + c[key], 0);
    return {
        byCarrier: Object.fromEntries(Object.keys(CARRIERS).filter((k) => k in byCarrier).map((k) => [k, byCarrier[k]])),
        byEndUse,
        kg: sum("kg"),
        monthly,
        scope1_2: sum("scope1_2"),
        scope3: sum("scope3"),
        unsplit: sum("unsplit"),
        missing: union("missing"),
        partial: union("partial"),
        combined: union("combined"),
        complete: items.every((c) => c.complete),
        headline: items[0].headline,
    };
}
