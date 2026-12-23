// Heating and cooling systems: from the envelope's demand (thermal.js) to delivered energy by
// energy carrier.
//
//   delivered (kWh) = demand (kWh) / (seasonal efficiency × distribution efficiency)
//   auxiliary electricity (kWh) = demand (kWh) × auxiliary fraction
//
// The seasonal efficiency is a heat pump's SCOP, an air conditioner's or chiller's SEER, or a
// boiler's seasonal efficiency (fuel on its gross calorific value). Each building names one
// heating and one cooling system from data/hvac/ and may override its efficiency with a
// product's value. Monthly values come from the monthly demand, so later steps (operational
// carbon, PV) can work by month.
//
//   import { deliveredEnergy, loadSystemDb } from "./hvac.js";
//   const db = await loadSystemDb();
//   const d = deliveredEnergy(demand(H, climate), building.systems, db);
//   d.byCarrier.electricity.annual   // kWh/yr

const DATA_URL = new URL("../data/hvac/", import.meta.url);

export const SERVICES = ["heating", "cooling"];

/** Energy carriers a system can take, in display order. Delivered energy in kWh; fuels on gross calorific value. */
export const CARRIERS = {
    electricity: { label: "Electricity" },
    gas: { label: "Natural gas" },
    lpg: { label: "LPG" },
    oil: { label: "Heating oil" },
    biomass: { label: "Biomass" },
    district_heat: { label: "District heat" },
    district_cooling: { label: "District cooling" },
};

/** End uses of delivered energy, in display order. */
export const END_USES = {
    heating: { label: "Heating" },
    cooling: { label: "Cooling" },
    auxiliary: { label: "Fans and pumps" },
};

/** Systems of a new building (data/hvac/systems.json): a reverse-cycle split unit heats and cools. */
export const DEFAULT_SYSTEMS = Object.freeze({ heating: "heating/split-heat-pump", cooling: "cooling/split-air-conditioner" });

/** A building's systems: ids into the system database, and optional efficiencies that override the default. */
export const emptySystems = () => ({ heating: null, cooling: null, heatingEfficiency: null, coolingEfficiency: null });

const METRICS = ["SCOP", "SEER", "Seasonal efficiency", "None"];
const RATINGS = ["Regulatory minimum", "Definition", "Product", "Estimate"];

/** Problems with a system entry (the rules of data/hvac/schema.json that matter to the app). */
export function validateSystem(s) {
    const e = [];
    if (!s || typeof s !== "object") return ["not an object"];
    if (!/^(heating|cooling)\/[a-z0-9][a-z0-9._-]*$/.test(s.id ?? "")) e.push("id must be heating/<name> or cooling/<name>");
    if (!s.name) e.push("name is required");
    if (!SERVICES.includes(s.service)) e.push(`service must be one of ${SERVICES.join(", ")}`);
    else if (s.id && !s.id.startsWith(`${s.service}/`)) e.push("id must start with its service");
    if (!(s.carrier in CARRIERS) && s.carrier !== "none") e.push(`unknown carrier ${s.carrier}`);
    if (!METRICS.includes(s.metric)) e.push(`unknown metric ${s.metric}`);
    if (!(typeof s.efficiency === "number" && s.efficiency > 0 && s.efficiency <= 15)) e.push("efficiency must be a number above 0 and at most 15");
    if (s.distribution_efficiency != null && !(s.distribution_efficiency > 0 && s.distribution_efficiency <= 1)) e.push("distribution_efficiency must be in (0, 1]");
    if (s.auxiliary_fraction != null && !(s.auxiliary_fraction >= 0 && s.auxiliary_fraction <= 1)) e.push("auxiliary_fraction must be in [0, 1]");
    if (!RATINGS.includes(s.rating)) e.push(`unknown rating ${s.rating}`);
    if (!s.reference) e.push("reference is required");
    return e;
}

/** Systems by id; a later source replaces an earlier entry with the same id. */
export class SystemDb {
    constructor() {
        this.byId = new Map();
        this.sources = [];
    }

    add(source, systems) {
        this.sources.push(source);
        for (const s of systems) this.byId.set(s.id, { ...s, source: source.id });
    }

    get(id) {
        return id ? (this.byId.get(id) ?? null) : null;
    }

    /** Systems of one service, in file order, "none" last. */
    all(service) {
        const list = [...this.byId.values()].filter((s) => !service || s.service === service);
        return list.sort((a, b) => (a.carrier === "none") - (b.carrier === "none"));
    }
}

async function fetchJson(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
}

/** Load every source in data/hvac/index.json. Entries that fail validateSystem are skipped with a warning. */
export async function loadSystemDb({ baseUrl = DATA_URL, read = fetchJson } = {}) {
    const base = new URL(baseUrl, globalThis.location?.href);
    const index = await read(new URL("index.json", base));
    const docs = await Promise.all(index.sources.map((name) => read(new URL(name, base))));
    const db = new SystemDb();
    for (const doc of docs) {
        const ok = doc.systems.filter((s) => {
            const problems = validateSystem(s);
            if (problems.length) console.warn(`data/hvac/${doc.source.id}: skipped ${s?.id}: ${problems[0]}`);
            return !problems.length;
        });
        db.add(doc.source, ok);
    }
    return db;
}

/** The seasonal efficiency a building uses: its own override when it gives a positive number, else the system's. */
export function seasonalEfficiency(system, override) {
    return typeof override === "number" && override > 0 ? override : system.efficiency;
}

const zeros = () => Array(12).fill(0);
const addInto = (target, monthly) => monthly.forEach((v, i) => (target[i] += v));

/**
 * Delivered energy of one building, kWh, by carrier and by end use.
 * `demand` is thermal.js demand(H, climate) (null without a climate: returns null).
 * `systems` is the building's { heating, cooling, heatingEfficiency, coolingEfficiency }.
 * `db` is a SystemDb (or anything with get(id)).
 *
 * Returns {
 *   byCarrier: { <carrier>: { annual, monthly[12] } },       only carriers in use
 *   byEndUse:  { heating, cooling, auxiliary }: { annual, monthly[12], carrier, demand, system, id,
 *              efficiency (seasonal, after any override), overall (× distribution), overridden, missing, unset },
 *   annual, monthly[12],                                        all carriers together
 *   complete                                                    false when a service has demand but no system
 * }
 */
export function deliveredEnergy(demand, systems, db) {
    if (!demand) return null;
    const byCarrier = {};
    const add = (carrier, annual, monthly) => {
        const c = (byCarrier[carrier] ??= { annual: 0, monthly: zeros() });
        c.annual += annual;
        addInto(c.monthly, monthly);
    };
    const byEndUse = {};
    const aux = { annual: 0, monthly: zeros(), carrier: "electricity", demand: null };
    let complete = true;
    for (const service of SERVICES) {
        const need = demand[service] ?? 0;
        const needMonthly = demand[`${service}Monthly`] ?? zeros();
        const id = systems?.[service] ?? null;
        const system = db?.get(id) ?? null;
        const row = { id, system, demand: need, carrier: null, efficiency: null, overall: null, overridden: false, missing: !!id && !system, unset: !id, annual: 0, monthly: zeros() };
        byEndUse[service] = row;
        if (!system) {
            if (need > 0) complete = false;
            continue;
        }
        if (system.carrier === "none") continue;
        const override = systems?.[`${service}Efficiency`];
        row.carrier = system.carrier;
        row.efficiency = seasonalEfficiency(system, override);
        row.overridden = row.efficiency !== system.efficiency;
        row.overall = row.efficiency * (system.distribution_efficiency ?? 1);
        row.annual = need / row.overall;
        row.monthly = needMonthly.map((q) => q / row.overall);
        add(system.carrier, row.annual, row.monthly);
        const f = system.auxiliary_fraction ?? 0;
        if (f > 0) {
            const m = needMonthly.map((q) => q * f);
            aux.annual += need * f;
            addInto(aux.monthly, m);
            add("electricity", need * f, m);
        }
    }
    byEndUse.auxiliary = aux;
    const monthly = zeros();
    for (const c of Object.values(byCarrier)) addInto(monthly, c.monthly);
    const annual = Object.values(byCarrier).reduce((s, c) => s + c.annual, 0);
    return { byCarrier: sortCarriers(byCarrier), byEndUse, annual, monthly, complete };
}

/** The same object with its keys in CARRIERS order. */
function sortCarriers(byCarrier) {
    return Object.fromEntries(Object.keys(CARRIERS).filter((k) => k in byCarrier).map((k) => [k, byCarrier[k]]));
}

/**
 * Site total of several deliveredEnergy() results (nulls are skipped), in the same shape.
 * An end use's carrier is null when the buildings use different ones; null when the list has no result.
 */
export function sumDelivered(list) {
    const items = list.filter(Boolean);
    if (!items.length) return null;
    const byCarrier = {};
    const byEndUse = Object.fromEntries(Object.keys(END_USES).map((k) => [k, { annual: 0, monthly: zeros(), demand: 0, carrier: undefined }]));
    const monthly = zeros();
    for (const d of items) {
        for (const [k, c] of Object.entries(d.byCarrier)) {
            const t = (byCarrier[k] ??= { annual: 0, monthly: zeros() });
            t.annual += c.annual;
            addInto(t.monthly, c.monthly);
        }
        for (const [k, u] of Object.entries(d.byEndUse)) {
            const t = byEndUse[k];
            t.annual += u.annual;
            t.demand += u.demand ?? 0;
            addInto(t.monthly, u.monthly);
            if (u.annual > 0) t.carrier = t.carrier === undefined || t.carrier === u.carrier ? u.carrier : null;
        }
        addInto(monthly, d.monthly);
    }
    for (const u of Object.values(byEndUse)) u.carrier ??= null;
    return {
        byCarrier: sortCarriers(byCarrier),
        byEndUse,
        annual: items.reduce((s, d) => s + d.annual, 0),
        monthly,
        complete: items.every((d) => d.complete),
    };
}
