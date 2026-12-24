// Design options: named copies of the scheme, saved with the project and compared side by side.
//
//   project.options = [{ id, name, note, created, updated, design, summary }]
//   project.activeOption = id | null   // the option the working design was loaded from or saved to
//   project.referenceOption = id | null // the option the others are compared with
//
// What an option owns and what all options share:
// - OWNED (one copy per option): the buildings (massing, windows, assemblies, systems, PV,
//   partitions, reuse) and the project settings of the results: thermal (air change rate),
//   energy (headline and emission factor overrides) and lifecycle (study period, modules, site
//   activities).
// - SHARED (one for the project): the site (location, climate, north, size), and the carbon factor
//   and assembly libraries, which live apart from the project.
//
// `summary` caches the comparison numbers when an option is saved, so every option can be
// compared without rebuilding its geometry. It records the basis it was worked out on (the
// calculation version, the site, the libraries the option uses and the settings it depends on);
// when that basis changes the summary is stale and should be recalculated.

/** Bump when a calculation changes, so cached summaries are marked stale. */
export const CALC_VERSION = 2; // 2: monthly thermal method with solar and internal gains

/** Keys of the project each option owns; everything else (the site) is shared. */
export const OWNED = ["buildings", "thermal", "energy", "lifecycle"];
export const SHARED = ["site"];

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** The design an option owns, deep-copied from a project. */
export function snapshot(project) {
    return Object.fromEntries(OWNED.map((k) => [k, clone(project[k])]));
}

/** A project with an option's design in place of its own; shared parts and the options are kept. */
export function apply(project, design) {
    const out = { ...project };
    for (const k of OWNED) if (design[k] !== undefined) out[k] = clone(design[k]);
    return out;
}

/** True when a project's working design is the same as `design`. */
export const sameDesign = (project, design) => !!design && stableJson(snapshot(project)) === stableJson(snapshot({ ...design }));

/** JSON with object keys sorted, so two equal designs give the same string. */
export function stableJson(v) {
    if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
    if (v && typeof v === "object") return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
    return JSON.stringify(v ?? null);
}

/** 32-bit FNV-1a hash of a string, as 8 hex digits. */
export function hash(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, "0");
}

/** Material ids an assembly refers to: layers, framing, items and a window frame. */
function materialIds(a) {
    const ids = [];
    for (const l of a?.layers ?? []) {
        if (l.material) ids.push(l.material);
        if (l.bridge?.material) ids.push(l.bridge.material);
        for (const it of l.items ?? []) if (it.material) ids.push(it.material);
    }
    if (a?.frame?.material) ids.push(a.frame.material);
    return ids;
}

/**
 * What a summary depends on, as short hashes: { version, site, libraries, settings }.
 * `lookups`: { assembly(id) → assembly or undefined, factor(id) → factor or undefined }.
 * `settings`: other inputs the summary depends on (e.g. whether PV counts in the totals).
 */
export function basisOf(design, site, lookups, settings = {}) {
    const assemblyIds = new Set();
    const factorIds = new Set();
    for (const b of design.buildings ?? []) {
        for (const id of Object.values(b.assemblies ?? {})) if (id) assemblyIds.add(id);
        for (const e of Object.values(b.reuse?.existing ? (b.reuse.elements ?? {}) : {})) {
            if (e.existing) assemblyIds.add(e.existing);
            if (e.upgrade) assemblyIds.add(e.upgrade);
        }
        for (const id of Object.values(b.pv?.enabled ? (b.pv.factors ?? {}) : {})) if (id) factorIds.add(id);
    }
    const assemblies = [...assemblyIds].sort().map((id) => {
        const a = lookups.assembly(id);
        for (const m of materialIds(a)) factorIds.add(m);
        return [id, a ?? null];
    });
    const factors = [...factorIds].sort().map((id) => [id, lookups.factor(id) ?? null]);
    // The site's location, orientation and size, and its climate data (not when it was fetched).
    const { climate, ...place } = site ?? {};
    const { retrieved, ...summary } = climate?.summary ?? {};
    return {
        version: CALC_VERSION,
        site: hash(stableJson({ place, climate: { settings: climate?.settings ?? null, summary } })),
        libraries: hash(stableJson({ assemblies, factors })),
        settings: hash(stableJson(settings)),
    };
}

/** Why a summary is stale against the current basis: a list of reasons, empty when it is current. */
export function staleReasons(summary, basis) {
    if (!summary) return ["not calculated"];
    const b = summary.basis ?? {};
    const out = [];
    if (b.version !== basis.version) out.push("the calculations have changed");
    if (b.site !== basis.site) out.push("the site or its climate has changed");
    if (b.libraries !== basis.libraries) out.push("an assembly or carbon factor it uses has changed");
    if (b.settings !== basis.settings) out.push("a setting it depends on has changed");
    return out;
}

/** An option with defaults; `normaliseDesign` fills the design's own defaults (main.js normalise). */
export function normaliseOption(o, normaliseDesign, i = 0) {
    const now = new Date().toISOString();
    return {
        id: typeof o?.id === "string" && o.id ? o.id : `opt-${Math.random().toString(36).slice(2, 10)}`,
        name: typeof o?.name === "string" && o.name.trim() ? o.name.trim() : `Option ${String.fromCharCode(65 + (i % 26))}`,
        note: typeof o?.note === "string" ? o.note : "",
        created: typeof o?.created === "string" ? o.created : now,
        updated: typeof o?.updated === "string" ? o.updated : (o?.created ?? now),
        design: normaliseDesign(o?.design ?? {}),
        summary: o?.summary && typeof o.summary === "object" ? o.summary : null,
    };
}

/** The options of a project with defaults, and the active and reference ids checked against them. */
export function normaliseOptions(p, normaliseDesign) {
    const options = Array.isArray(p?.options) ? p.options.map((o, i) => normaliseOption(o, normaliseDesign, i)) : [];
    const ids = new Set(options.map((o) => o.id));
    return {
        options,
        activeOption: ids.has(p?.activeOption) ? p.activeOption : null,
        referenceOption: ids.has(p?.referenceOption) ? p.referenceOption : (options[0]?.id ?? null),
    };
}

/** A name not used yet: "Option A", "Option B", … */
export function nextName(options) {
    const used = new Set(options.map((o) => o.name));
    for (let i = 0; i < 702; i++) {
        const tag = i < 26 ? String.fromCharCode(65 + i) : String.fromCharCode(64 + Math.floor(i / 26)) + String.fromCharCode(65 + (i % 26));
        if (!used.has(`Option ${tag}`)) return `Option ${tag}`;
    }
    return `Option ${options.length + 1}`;
}

/**
 * Metrics compared, in table order. `better`: "lower" or "higher" is better; null: neither (a
 * size, not a performance). `get(summary)` → value or null; `done(summary)` → complete.
 */
export const METRICS = [
    { key: "gfa", label: "GFA", unit: "m²", better: null, get: (s) => s.area?.gfa, done: () => true },
    { key: "far", label: "Plot ratio", unit: "", better: null, digits: 2, get: (s) => s.area?.far, done: () => true },
    { key: "height", label: "Max height", unit: "m", better: null, digits: 1, get: (s) => s.area?.height, done: () => true },
    { key: "embodied", label: "Embodied A1–A3", unit: "tCO2e", scale: 1e-3, better: "lower", get: (s) => s.embodied?.kg, done: (s) => s.embodied?.complete },
    { key: "embodiedPerGfa", label: "Embodied A1–A3", unit: "kgCO2e/m²", better: "lower", get: (s) => perGfa(s, s.embodied?.kg), done: (s) => s.embodied?.complete },
    { key: "heating", label: "Heating demand", unit: "kWh/m²·yr", better: "lower", get: (s) => perGfa(s, s.thermal?.heating), done: (s) => s.thermal?.complete },
    { key: "cooling", label: "Cooling demand", unit: "kWh/m²·yr", better: "lower", get: (s) => perGfa(s, s.thermal?.cooling), done: (s) => s.thermal?.complete },
    { key: "delivered", label: "Delivered energy", unit: "kWh/m²·yr", better: "lower", get: (s) => perGfa(s, s.energy?.delivered), done: (s) => s.energy?.complete },
    { key: "pv", label: "PV generation", unit: "MWh/yr", scale: 1e-3, better: "higher", digits: 1, get: (s) => s.energy?.pv, done: () => true },
    { key: "operational", label: "Operational carbon", unit: "tCO2e/yr", scale: 1e-3, better: "lower", digits: 1, get: (s) => s.energy?.operational, done: (s) => s.energy?.operationalComplete },
    { key: "upfront", label: "Upfront A1–A5", unit: "tCO2e", scale: 1e-3, better: "lower", get: (s) => (s.lifecycle ? s.lifecycle.stages.A1A3 + s.lifecycle.stages.A4 + s.lifecycle.stages.A5 : null), done: (s) => s.lifecycle?.complete },
    { key: "wholeLife", label: "Whole-life carbon", unit: "tCO2e", scale: 1e-3, better: "lower", get: (s) => s.lifecycle?.total, done: (s) => s.lifecycle?.complete },
    { key: "wholeLifePerGfa", label: "Whole-life carbon", unit: "kgCO2e/m²", better: "lower", get: (s) => perGfa(s, s.lifecycle?.total), done: (s) => s.lifecycle?.complete },
];

function perGfa(s, v) {
    const gfa = s.area?.gfa;
    return v == null || !gfa ? null : v / gfa;
}

/**
 * The comparison table: one column per entry ({ id, name, summary, stale }), one row per metric,
 * with each value's difference from the reference (absolute and %) and the best value of each
 * metric where lower or higher is better (only among complete, current values).
 */
export function compare(columns, referenceId) {
    const ref = columns.find((c) => c.id === referenceId) ?? null;
    const rows = METRICS.map((m) => {
        const cell = (c) => {
            const v = c.summary ? (m.get(c.summary) ?? null) : null;
            return { v, complete: v != null && !!(c.summary && m.done(c.summary)), stale: !!c.stale };
        };
        const refCell = ref ? cell(ref) : null;
        const cells = columns.map((c) => {
            const x = cell(c);
            if (refCell?.v != null && x.v != null && c !== ref) {
                x.diff = x.v - refCell.v;
                x.pct = refCell.v !== 0 ? x.diff / Math.abs(refCell.v) : null;
                // Better or worse than the reference, beyond rounding.
                const tiny = Math.abs(x.diff) <= 1e-9 * Math.max(1, Math.abs(refCell.v));
                x.verdict = !m.better || tiny ? null : (m.better === "lower") === x.diff < 0 ? "better" : "worse";
            }
            return x;
        });
        if (m.better) {
            const pool = cells.filter((x) => x.v != null && x.complete && !x.stale);
            if (pool.length > 1) {
                const best = m.better === "lower" ? Math.min(...pool.map((x) => x.v)) : Math.max(...pool.map((x) => x.v));
                for (const x of pool) x.best = Math.abs(x.v - best) <= 1e-9 * Math.max(1, Math.abs(best));
            }
        }
        return { ...m, cells };
    });
    return { columns, reference: ref?.id ?? null, rows };
}
