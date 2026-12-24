// Whole-life carbon by EN 15978 module, over a reference study period: product A1–A3,
// transport A4, construction A5, replacement B4, operational energy B6 and end of life C1–C4,
// plus module D (here the PV export credit), reported apart and never added to the total.
//
// Pure functions on plain data, so a saved design option can be assessed without the UI:
//
//   const db = await loadLifecycleDb();                      // data/lifecycle/defaults.json
//   const parts = assemblyParts(assembly, calcAssembly(assembly, fdb), db);   // per m² of element
//   lifeCycle({ buildings: [{ name, gfa, components, operational, exportCredit }], period: 60,
//               modules: { A4: true, A5: true, B4: true, B6: true, C: true, D: true }, siteActivities: 0, db })
//   // → { stages, total, perGfa, complete, timeline, crossover, upfrontShare, byBuilding }
//
// A component is one part of a building with its own life: a layer of an assembly over the
// element's area, a window frame, or a PV item. { group, name, kg (A1–A3), mass (kg or null),
// life (years, null: lasts the study period), lifeRow, wasteRate, wasteRow, a4 (kgCO2e/kg), complete }.
// A retained existing part (adaptive reuse, reuse.js) also has { retained: true, kgNew (its A1–A3 if
// it were new, for its replacements), age (years it has served) }: no A1–A3, A4 or A5 now, replaced
// at the end of its remaining life, and its end of life counted.
// A building may carry { demolition: { kg, complete } }: pre-construction demolition, added to A5
// (RICS 2nd edition, A5.1).
//
// Rules (IStructE 2022, How to calculate embodied carbon, 2nd ed., from RICS 2017):
//   A4  = mass × transport factor of the part's scenario
//   A5  = waste factor × (A1–A3 + A4 + C2 + C3–C4), WF = 1/(1 − waste rate) − 1; + site activities × GFA
//   B4  = (ceil(period / life) − 1) × (A1–A3 + A4 + A5 waste + C2 + C3–C4), at years life, 2·life, …
//   B6  = annual operational carbon × period (today's factors, constant)
//   C   = C1 per m² GFA + mass × (C2 + C3–C4), at the end of the period
//   D   = −(annual PV export credit × period), apart

import { family } from "./sectionDiagram.js";

/** The stages, in stack order, and module D. Colours: the dataviz reference palette's categorical slots 1–6. */
export const STAGES = [
    { key: "A1A3", label: "A1–A3", name: "Product", color: "#257de0" },
    { key: "A4", label: "A4", name: "Transport to site", color: "#f47230" },
    { key: "A5", label: "A5", name: "Construction: site waste and activities", color: "#00b894" },
    { key: "B4", label: "B4", name: "Replacement", color: "#f2a600" },
    { key: "B6", label: "B6", name: "Operational energy", color: "#ee7fac" },
    { key: "C", label: "C1–C4", name: "End of life", color: "#008a17" },
];
export const MODULE_D = { key: "D", label: "D", name: "Beyond the life cycle: PV export credit" };
/** Modules the user can turn off; A1–A3 always counts. */
export const OPTIONAL = ["A4", "A5", "B4", "B6", "C", "D"];

const DATA_URL = new URL("../data/lifecycle/defaults.json", import.meta.url);

let loading = null;
/** The defaults, loaded once. */
export function loadLifecycleDb() {
    loading ??= fetch(DATA_URL)
        .then((r) => {
            if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
            return r.json();
        })
        .catch((e) => {
            loading = null;
            throw e;
        });
    return loading;
}

/** project.lifecycle: the study period, the modules counted, and the A5 site activities rate. */
export const emptyLifecycle = (period = 60) => ({
    period,
    modules: { A4: true, A5: true, B4: true, B6: true, C: true, D: true },
    siteActivities: 0, // kgCO2e per m² GFA
    grid: "constant",
});

export function normaliseLifecycle(l) {
    const d = emptyLifecycle();
    const period = Number.isInteger(l?.period) && l.period >= 1 && l.period <= 200 ? l.period : d.period;
    const modules = { ...d.modules };
    for (const k of OPTIONAL) if (typeof l?.modules?.[k] === "boolean") modules[k] = l.modules[k];
    const sa = Number(l?.siteActivities);
    return { period, modules, siteActivities: Number.isFinite(sa) && sa >= 0 ? sa : 0, grid: "constant" };
}

// ---------- defaults ----------

/** kgCO2e per kg over km per mode. */
export function perKg(db, km) {
    return Object.entries(km).reduce((s, [mode, d]) => s + db.transport.modes[mode].kgco2e_per_kg_km * d, 0);
}

/** A4 kgCO2e per kg for a carbon factor, by its type's scenario or the default. */
export function transportFactor(db, factor) {
    const t = db.transport;
    const scenario = t.by_type?.[factor?.type] ?? t.default_scenario;
    return { scenario, perKg: perKg(db, t.scenarios[scenario].km) };
}

/** WF = 1 / (1 − WR) − 1 (IStructE Eq. 2.4). */
export const wasteFactor = (rate) => 1 / (1 - rate) - 1;

/** The waste rate of a part: the first rule that fits its names, family or factor type. */
export function wasteRule(db, { names, fam, type }) {
    const text = names.filter(Boolean).join(" ");
    for (const r of db.waste.rules) {
        if (r.match != null ? new RegExp(r.match, "i").test(text) : r.family != null ? r.family === fam : r.type === type) return r;
    }
    return db.waste.default;
}

/** Number of replacements over the period: ceil(period / life) − 1 (IStructE Eq. 2.6); none when it lasts the period. */
export function replacements(period, life) {
    if (!(life > 0) || life >= period) return 0;
    return Math.ceil(period / life - 1e-9) - 1;
}

/**
 * Service life of layer `index` of an assembly: its own service_life, else the first rule that
 * fits, else null (lasts the study period). Returns { life, row, source: "layer" | "rule" | "period" }.
 */
export function layerLife(db, assembly, index, fdb) {
    const l = assembly.layers[index];
    if (Number.isFinite(l.service_life) && l.service_life > 0) return { life: l.service_life, row: "Set on the layer", source: "layer" };
    const materials = assembly.layers.map((x, i) => [x, i]).filter(([x]) => (x.kind ?? "material") === "material");
    const isOuter = materials[0]?.[1] === index;
    const isInner = materials.at(-1)?.[1] === index;
    const factor = l.material ? fdb?.get(l.material) : null;
    const fam = family(l, factor);
    const text = [l.name, factor?.name].filter(Boolean).join(" ");
    for (const r of db.service_lives.rules) {
        if (r.assembly && r.assembly !== assembly.type) continue;
        if ((r.position === "outermost" && !isOuter) || (r.position === "innermost" && !isInner)) continue;
        if (r.family && !r.family.includes(fam)) continue;
        if (r.exclude && new RegExp(r.exclude, "i").test(text)) continue;
        return { life: r.life, row: r.row, source: "rule" };
    }
    return { life: null, row: "Lasts the study period", source: "period" };
}

/**
 * The parts of an assembly per m² of element, each with its life, waste rate and transport:
 * each layer's material, framing and items, and a window's frame.
 * `result`: calcAssembly(assembly, fdb). Parts without carbon (air, gas) are left out.
 */
export function assemblyParts(assembly, result, db, fdb) {
    const parts = [];
    const add = (name, p, life) => {
        if (!p || p.gwp == null) return;
        const factor = p.factor ?? null;
        // The part's own name and factor: framing in an insulation layer is timber, not insulation.
        const fam = family({ kind: "material", name }, factor);
        const w = wasteRule(db, { names: [name, factor?.name], fam, type: factor?.type });
        const t = transportFactor(db, factor);
        parts.push({ name, kg: p.gwp, mass: p.mass ?? null, life: life.life, lifeRow: life.row, lifeSource: life.source, wasteRate: w.rate, wasteRow: w.row, a4: t.perKg, scenario: t.scenario, complete: true });
    };
    result.layers.forEach((l, i) => {
        const life = layerLife(db, assembly, i, fdb);
        // Air spaces and gas gaps carry no carbon themselves, but may have framing (battens) or items.
        if (l.kind === "material") add(l.name, l, life);
        // A part without a factor counts nothing and makes the result incomplete, as on the Embodied tab.
        if (!l.carbonComplete) parts.push({ name: `${l.name}: part not counted`, kg: null, mass: null, life: life.life, lifeRow: life.row, complete: false });
        if (l.bridge) add(l.bridge.name, l.bridge, life);
        for (const it of l.items) add(it.name, it, life);
    });
    if (result.frame) {
        const life = assembly.type === "window" ? (db.service_lives.rules.find((r) => r.assembly === "window" && !r.position && !r.family) ?? null) : null;
        const fl = life ? { life: life.life, row: life.row, source: "rule" } : { life: null, row: "Lasts the study period", source: "period" };
        if (result.frame.gwp == null) parts.push({ name: result.frame.name, kg: null, mass: null, life: fl.life, lifeRow: fl.row, complete: false });
        else add(result.frame.name, result.frame, fl);
    }
    return parts;
}

// ---------- calculation ----------

const zero = () => ({ A1A3: 0, A4: 0, A5: 0, B4: 0, B6: 0, C: 0, D: 0 });
const addInto = (a, b) => {
    for (const k of Object.keys(a)) a[k] += b[k] ?? 0;
    return a;
};
/** The total of a stages object: every stage but D. */
export const stageTotal = (s) => STAGES.reduce((t, st) => t + (s[st.key] ?? 0), 0);

/** One component over the period: its stages, and its replacement events [{ year, kg }]. */
export function componentStages(c, period, modules, db) {
    const s = zero();
    if (c.kg == null) return { stages: s, events: [], complete: false };
    const massKnown = c.mass != null;
    const m = c.mass ?? 0;
    const eol = db.end_of_life;
    const a4 = m * (c.a4 ?? 0);
    const c2 = m * perKg(db, eol.c2_km);
    const c34 = m * eol.c34_kgco2e_per_kg;
    const a5w = wasteFactor(c.wasteRate ?? 0) * (c.kg + a4 + c2 + c34);
    if (c.retained) return retainedStages(c, period, modules, { a4, c2, c34, s, massKnown });
    s.A1A3 = c.kg;
    if (modules.A4) s.A4 = a4;
    if (modules.A5) s.A5 = a5w;
    if (modules.C) s.C = c2 + c34;
    const events = [];
    if (modules.B4) {
        const n = replacements(period, c.life);
        const each = c.kg + a4 + a5w + c2 + c34;
        for (let i = 1; i <= n; i++) events.push({ year: i * c.life, kg: each });
        s.B4 = n * each;
    }
    // Without a mass, A4, A5 waste, C2–C4 and those parts of B4 are missing.
    const needsMass = modules.A4 || modules.A5 || modules.C || (modules.B4 && replacements(period, c.life) > 0);
    return { stages: s, events, complete: c.complete !== false && (massKnown || !needsMass) };
}

/** Replacement years of a part of `life` years that has already served `age`: at the end of its remaining life, then every `life`. */
export function replacementYears(period, life, age = 0) {
    if (!(life > 0)) return [];
    const used = age % life;
    const years = [];
    for (let y = used ? life - used : life; y < period - 1e-9; y += life) years.push(y);
    return years;
}

/** A retained existing part: its end of life, and replacements as new parts at the end of its remaining life. */
function retainedStages(c, period, modules, { a4, c2, c34, s, massKnown }) {
    if (modules.C) s.C = c2 + c34;
    const events = [];
    let complete = c.complete !== false;
    const years = modules.B4 ? replacementYears(period, c.life, c.age ?? 0) : [];
    if (years.length) {
        if (c.kgNew == null) complete = false;
        const kgNew = c.kgNew ?? 0;
        const each = kgNew + a4 + wasteFactor(c.wasteRate ?? 0) * (kgNew + a4 + c2 + c34) + c2 + c34;
        for (const year of years) events.push({ year, kg: each });
        s.B4 = years.length * each;
    }
    const needsMass = modules.C || years.length > 0;
    return { stages: s, events, complete: complete && (massKnown || !needsMass) };
}

/**
 * Whole-life carbon of a set of buildings. Each building: { name, gfa, components,
 * operational: { kgPerYear, complete } | null, exportCredit: kgCO2e per year | null }.
 */
export function lifeCycle({ buildings, period, modules, siteActivities = 0, db }) {
    const byBuilding = buildings.map((b) => buildingLifeCycle(b, period, modules, siteActivities, db));
    const stages = byBuilding.reduce((s, b) => addInto(s, b.stages), zero());
    const timeline = Array.from({ length: period + 1 }, (_, year) => {
        const byStage = zero();
        for (const b of byBuilding) addInto(byStage, b.timeline[year].byStage);
        return { year, byStage, total: stageTotal(byStage) };
    });
    const gfa = buildings.reduce((s, b) => s + (b.gfa ?? 0), 0);
    const total = stageTotal(stages);
    return {
        period,
        modules,
        stages,
        total,
        gfa,
        perGfa: gfa ? total / gfa : 0,
        complete: byBuilding.every((b) => b.complete),
        timeline,
        crossover: crossover(timeline),
        upfrontShare: total ? (stages.A1A3 + stages.A4 + stages.A5) / total : 0,
        byBuilding,
    };
}

function buildingLifeCycle(b, period, modules, siteActivities, db) {
    const stages = zero();
    const groups = new Map(); // group → stages
    const events = []; // replacement events [{ year, kg }]
    let complete = true;
    for (const c of b.components) {
        const r = componentStages(c, period, modules, db);
        addInto(stages, r.stages);
        if (!groups.has(c.group)) groups.set(c.group, { stages: zero(), complete: true });
        const g = groups.get(c.group);
        addInto(g.stages, r.stages);
        g.complete &&= r.complete;
        complete &&= r.complete;
        events.push(...r.events);
    }
    const gfa = b.gfa ?? 0;
    const site = modules.A5 ? siteActivities * gfa : 0;
    const c1 = modules.C ? db.end_of_life.c1_kgco2e_per_m2 * gfa : 0;
    const demolition = modules.A5 && b.demolition ? (b.demolition.kg ?? 0) : 0;
    if (modules.A5 && b.demolition && (b.demolition.kg == null || !b.demolition.complete)) complete = false;
    stages.A5 += site + demolition;
    stages.C += c1;
    const op = b.operational;
    const opYear = modules.B6 && op ? op.kgPerYear : 0;
    stages.B6 = opYear * period;
    if (modules.B6 && (!op || !op.complete)) complete = false;
    stages.D = modules.D && b.exportCredit ? -b.exportCredit * period : 0;

    // Cumulative by stage, year 0 to the end of the period: upfront at year 0, replacements as
    // steps, operational as a slope, end of life in the last year.
    const upfront = { A1A3: stages.A1A3, A4: stages.A4, A5: stages.A5 };
    const b4ByYear = new Float64Array(period + 1);
    for (const e of events) if (e.year <= period) b4ByYear[e.year] += e.kg;
    let b4 = 0;
    const timeline = [];
    for (let year = 0; year <= period; year++) {
        b4 += b4ByYear[year];
        const byStage = { ...zero(), ...upfront, B4: b4, B6: opYear * year, C: year === period ? stages.C : 0, D: year === period ? stages.D : 0 };
        timeline.push({ year, byStage, total: stageTotal(byStage) });
    }
    const total = stageTotal(stages);
    return { name: b.name, id: b.id, gfa, stages, total, perGfa: gfa ? total / gfa : 0, complete, groups, siteActivities: site, demolition, c1, timeline, crossover: crossover(timeline) };
}

/** First year when cumulative operational carbon reaches the embodied carbon to date (A1–A5 and B4); null if never. */
export function crossover(timeline) {
    for (const t of timeline) {
        const s = t.byStage;
        const embodied = s.A1A3 + s.A4 + s.A5 + s.B4;
        if (t.year > 0 && s.B6 > 0 && s.B6 >= embodied) return t.year;
    }
    return null;
}
