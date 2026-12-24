// Embodied carbon (A1–A3) of a building's roof PV: modules, mounting and inverters, from the PV
// system of pv.js and factors from the carbon factor database (factors.js).
//
//   kgCO2e = quantity × factor, per item:
//     PV modules                 panel area (m²), or kWp for a factor per kW
//     PV mounting, pitched roof  panel area on pitched planes (m²)
//     PV mounting, flat roof     panel area on flat planes (m²): tilted frames
//     Inverters                  inverter size (kW AC)
//
// Each building chooses a factor per item (b.pv.factors); unset, the default estimate is used.
// An item with a quantity but no usable factor makes the total incomplete (the + rule of
// carbon.js). Service lives are stored here for replacements (EN 15978 B4) in a later step.
//
//   import { pvCarbon, pvPayback } from "./pvCarbon.js";
//   const c = pvCarbon(pvGeneration(...), b.pv.factors, fdb);   // { rows, kg, complete }
//   pvPayback(c.kg, pv.annual, 0.85)                            // years, indicative

import { UNITS } from "./factors.js";

/**
 * The PV items, the factor category that fits each, and their service lives.
 * quantity(pv, unit): the item's quantity in that unit from a pvGeneration() result, or null if
 * the unit doesn't fit the item.
 */
export const PV_ITEMS = [
    {
        key: "modules",
        category: "PV modules",
        label: "PV modules",
        defaultFactor: "estimate/pv/module-mono-topcon-double-glass",
        quantity: (pv, unit) => (unit === "m2" ? pv.panelArea : unit === "kW" ? pv.kWp : null),
        note: "Panel area, or kWp for a factor per kW",
        serviceLife: 30,
        serviceLifeSource: "Reference service life of the default module EPD (JA Solar NEPD-4908-4258-EN, technical details: 30 years, 0.40 %/yr degradation)",
    },
    {
        key: "mountingPitched",
        category: "PV mounting",
        label: "PV mounting, pitched roof",
        defaultFactor: "estimate/pv/mounting-pitched-roof",
        quantity: (pv, unit) => (unit === "m2" ? panelArea(pv, false) : null),
        note: "Panel area on pitched roof planes",
        serviceLife: 30,
        serviceLifeSource: "Life time assumed for PV mounting systems in IEA PVPS T12-19:2020, Tables 35 and 36 (30 years)",
    },
    {
        key: "mountingFlat",
        category: "PV mounting",
        label: "PV mounting, flat roof",
        defaultFactor: "estimate/pv/mounting-flat-roof",
        quantity: (pv, unit) => (unit === "m2" ? panelArea(pv, true) : null),
        note: "Panel area on flat roof planes: tilted frames",
        serviceLife: 30,
        serviceLifeSource: "Life time assumed for PV mounting systems in IEA PVPS T12-19:2020, Tables 35 and 36 (30 years)",
    },
    {
        key: "inverter",
        category: "Inverters",
        label: "Inverters",
        defaultFactor: "estimate/pv/inverter-string",
        quantity: (pv, unit) => (unit === "kW" ? pv.inverterKw : null),
        note: "Inverter size, kW AC (kWp ÷ 1.2)",
        serviceLife: 15,
        serviceLifeSource: "Functional unit of Tschümperlin et al. 2016, Life cycle assessment of low power solar inverters (2.5 to 20 kW), IEA PVPS Task 12: one inverter with a lifetime of 15 years",
    },
];

/** Panel area (m²) on the flat or the pitched planes that carry panels. */
function panelArea(pv, flat) {
    return (pv.planes ?? []).filter((p) => p.used && p.flat === flat).reduce((s, p) => s + p.panelArea, 0);
}

/** b.pv.factors: a factor id per item, null for the default. */
export const emptyPvFactors = () => Object.fromEntries(PV_ITEMS.map((i) => [i.key, null]));

/** b.pv.factors with every item present and only string ids kept. */
export function normalisePvFactors(f) {
    const out = emptyPvFactors();
    for (const k of Object.keys(out)) if (typeof f?.[k] === "string" && f[k]) out[k] = f[k];
    return out;
}

/** The units a factor for an item may be declared in. */
export function itemUnits(item) {
    return UNITS.filter((u) => item.quantity({ panelArea: 1, kWp: 1, inverterKw: 1, planes: [] }, u) != null);
}

/**
 * Embodied carbon of a PV system. `pv`: a pvGeneration() result (null: no PV); `factors`:
 * b.pv.factors; `fdb`: a FactorDb. Returns { rows, kg, complete } with a row per item:
 * { item, quantity, unit, factorId, factor, overridden, perUnit, kg, complete, problem }.
 * Items with no quantity (no flat roof, say) have quantity 0 and kg 0 and don't need a factor.
 */
export function pvCarbon(pv, factors, fdb) {
    if (!pv) return { rows: [], kg: 0, complete: true };
    const chosen = normalisePvFactors(factors);
    const rows = PV_ITEMS.map((item) => {
        const factorId = chosen[item.key] ?? item.defaultFactor;
        const factor = fdb?.get(factorId) ?? null;
        // The quantity in the factor's unit; without a usable factor, in the item's first unit.
        const natural = itemUnits(item)[0];
        const q = factor ? item.quantity(pv, factor.declared_unit) : null;
        const unit = q != null ? factor.declared_unit : natural;
        const row = { item, quantity: q ?? item.quantity(pv, natural) ?? 0, unit, factorId, factor, overridden: chosen[item.key] != null, perUnit: null, kg: null, complete: false, problem: null };
        if (!factor) row.problem = "factor not found";
        else if (q == null) row.problem = `a factor per ${factor.declared_unit} doesn't fit this item`;
        else {
            row.perUnit = factor.gwp.per_unit.default;
            row.kg = q * row.perUnit;
            row.complete = true;
        }
        // Nothing to count: no factor needed.
        if (!(row.quantity > 1e-9) && row.kg == null) {
            row.kg = 0;
            row.complete = true;
        }
        return row;
    });
    return { rows, kg: rows.reduce((s, r) => s + (r.kg ?? 0), 0), complete: rows.every((r) => r.complete) };
}

/**
 * Indicative carbon payback, years: the PV's embodied carbon ÷ the grid carbon its generation
 * avoids each year (all of it, self-used and exported, at the grid factor). null without
 * generation or a factor.
 */
export function pvPayback(embodiedKg, annualKWh, gridFactor) {
    if (!(annualKWh > 0) || !(gridFactor > 0)) return null;
    return embodiedKg / (annualKWh * gridFactor);
}
