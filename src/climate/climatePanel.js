// Climate panel: the site's climate statistics (degree days, temperatures, rain, sun) from a climate
// provider, with the period and the HDD/CDD base temperatures to use. Knows nothing about projects:
//
//   const panel = createClimatePanel(element, {
//       service: createOpenMeteoClimateService(),
//       onChange: ({ settings, summary }) => …,    // after every new summary (store it with the project)
//       onStatus: (text, isError) => …,
//   });
//   panel.set(location, stored);   // a Location or null, and a stored { settings, summary } or null
//
// A stored summary that matches the location and settings is shown as it is, without a request.

import { climateQuery, ClimateUnavailableError, DEFAULT_BASE_C, periodOptions } from "./climate.js";
import { climateSummary, MONTHS } from "./climateStats.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmt = (n, d = 0) => (n == null || !Number.isFinite(n) ? "–" : n.toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d }));
const deg = (n) => (n == null ? "–" : `${fmt(n, 1)} °C`);
const coord = (v, pos, neg) => `${Math.abs(v).toFixed(2)}° ${v < 0 ? neg : pos}`;

export const DEFAULT_SETTINGS = Object.freeze({ periodId: "recent10", heatingBase: DEFAULT_BASE_C, coolingBase: DEFAULT_BASE_C });

/** Settings with defaults filled in and bases kept to a sensible range. */
export function normaliseSettings(s = {}) {
    const base = (v, d) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Math.min(35, Math.max(-10, Number(v))) : d);
    const periodId = periodOptions().some((o) => o.id === s?.periodId) ? s.periodId : DEFAULT_SETTINGS.periodId;
    return { periodId, heatingBase: base(s?.heatingBase, DEFAULT_SETTINGS.heatingBase), coolingBase: base(s?.coolingBase, DEFAULT_SETTINGS.coolingBase) };
}

/** Whether a stored summary answers this query (same place, elevation, period and bases). */
export function summaryMatches(summary, query) {
    if (!summary?.query || !summary.period || !summary.hdd || !summary.cdd) return false;
    const close = (a, b) => Math.abs(a - b) < 1e-6;
    return (
        close(summary.query.latitude, query.latitude) &&
        close(summary.query.longitude, query.longitude) &&
        (summary.query.elevation ?? null) === (query.elevation ?? null) &&
        summary.period.start === query.period.start &&
        summary.period.end === query.period.end &&
        summary.hdd.base === query.heatingBase &&
        summary.cdd.base === query.coolingBase
    );
}

/** Round tick values for an axis from 0 to max: about four steps of 1, 2 or 5 × 10ⁿ. */
function ticks(min, max, count = 4) {
    const span = max - min || 1;
    const raw = span / count;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
    const out = [];
    for (let v = Math.floor(min / step) * step; v <= max + step * 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
    if (out[out.length - 1] < max) out.push(out[out.length - 1] + step);
    return out;
}

/** A bar path with 4 px rounded ends away from the baseline (y0), square at the baseline. */
function barPath(x, w, y0, y1) {
    const h = Math.abs(y0 - y1);
    if (h < 0.5) return "";
    const r = Math.min(4, w / 2, h);
    const top = Math.min(y0, y1);
    return `M${x},${y0}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${y0}Z`;
}

const W = 262;
const PAD = { l: 34, r: 6, t: 8, b: 18 };

function degreeDayChart(s) {
    const H = 150;
    const ih = H - PAD.t - PAD.b;
    const iw = W - PAD.l - PAD.r;
    const max = Math.max(1, ...s.hdd.monthly, ...s.cdd.monthly);
    const tk = ticks(0, max);
    const top = tk[tk.length - 1];
    const y = (v) => PAD.t + ih - (v / top) * ih;
    const col = iw / 12;
    const bw = Math.min(9, (col - 6) / 2);
    let g = "";
    for (const t of tk) g += `<line class="cl-grid" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(t)}" y2="${y(t)}"/><text class="cl-ax" x="${PAD.l - 4}" y="${y(t) + 3}" text-anchor="end">${fmt(t)}</text>`;
    let bars = "";
    let hits = "";
    MONTHS.forEach((m, i) => {
        const cx = PAD.l + col * i + col / 2;
        bars += `<path class="cl-hdd" d="${barPath(cx - bw - 1, bw, y(0), y(s.hdd.monthly[i] ?? 0))}"/>`;
        bars += `<path class="cl-cdd" d="${barPath(cx + 1, bw, y(0), y(s.cdd.monthly[i] ?? 0))}"/>`;
        bars += `<text class="cl-ax" x="${cx}" y="${H - 5}" text-anchor="middle">${m[0]}</text>`;
        hits += `<rect class="cl-hit" data-m="${i}" x="${PAD.l + col * i}" y="${PAD.t}" width="${col}" height="${ih}"/>`;
    });
    return `<svg class="cl-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly heating and cooling degree days">${g}<line class="cl-base" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(0)}" y2="${y(0)}"/>${bars}${hits}</svg>`;
}

function temperatureChart(s) {
    const H = 130;
    const ih = H - PAD.t - PAD.b;
    const iw = W - PAD.l - PAD.r;
    const t = s.temperature;
    const lo = Math.min(...t.monthlyMeanMin.filter(Number.isFinite), ...t.monthlyMean.filter(Number.isFinite));
    const hi = Math.max(...t.monthlyMeanMax.filter(Number.isFinite), ...t.monthlyMean.filter(Number.isFinite));
    const tk = ticks(Math.floor(lo), Math.ceil(hi));
    const [y0, y1] = [tk[0], tk[tk.length - 1]];
    const y = (v) => PAD.t + ih - ((v - y0) / (y1 - y0)) * ih;
    const col = iw / 12;
    const x = (i) => PAD.l + col * i + col / 2;
    let g = "";
    for (const v of tk) g += `<line class="cl-grid${v === 0 ? " cl-zero" : ""}" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(v)}" y2="${y(v)}"/><text class="cl-ax" x="${PAD.l - 4}" y="${y(v) + 3}" text-anchor="end">${fmt(v)}</text>`;
    const ok = (i) => Number.isFinite(t.monthlyMeanMax[i]) && Number.isFinite(t.monthlyMeanMin[i]);
    const band = MONTHS.map((_, i) => i).filter(ok);
    const area = band.length ? `M${band.map((i) => `${x(i)},${y(t.monthlyMeanMax[i])}`).join("L")}L${[...band].reverse().map((i) => `${x(i)},${y(t.monthlyMeanMin[i])}`).join("L")}Z` : "";
    const line = MONTHS.map((_, i) => i).filter((i) => Number.isFinite(t.monthlyMean[i])).map((i) => `${x(i)},${y(t.monthlyMean[i])}`).join("L");
    let marks = "";
    let hits = "";
    MONTHS.forEach((m, i) => {
        marks += `<text class="cl-ax" x="${x(i)}" y="${H - 5}" text-anchor="middle">${m[0]}</text>`;
        hits += `<rect class="cl-hit" data-m="${i}" x="${PAD.l + col * i}" y="${PAD.t}" width="${col}" height="${ih}"/>`;
    });
    // Reference lines at the two degree-day bases, labelled at the right.
    let bases = "";
    const baseLine = (v, cls, label) => (v >= y0 && v <= y1 ? `<line class="${cls}" x1="${PAD.l}" x2="${W - PAD.r}" y1="${y(v)}" y2="${y(v)}"/><text class="cl-ax cl-baselbl" x="${W - PAD.r - 2}" y="${y(v) - 3}" text-anchor="end">${label}</text>` : "");
    if (s.hdd.base === s.cdd.base) bases = baseLine(s.hdd.base, "cl-ref", `base ${fmt(s.hdd.base, 1)}°`);
    else bases = baseLine(s.hdd.base, "cl-ref", `HDD base ${fmt(s.hdd.base, 1)}°`) + baseLine(s.cdd.base, "cl-ref", `CDD base ${fmt(s.cdd.base, 1)}°`);
    return `<svg class="cl-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Monthly mean temperature with the mean daily minimum and maximum">${g}<path class="cl-band" d="${area}"/>${bases}<path class="cl-line" d="M${line}"/>${MONTHS.map((_, i) => (Number.isFinite(t.monthlyMean[i]) ? `<circle class="cl-dot" cx="${x(i)}" cy="${y(t.monthlyMean[i])}" r="2.5"/>` : "")).join("")}${marks}${hits}</svg>`;
}

function monthlyTable(s) {
    const t = s.temperature;
    const rows = MONTHS.map(
        (m, i) =>
            `<tr><th>${m}</th><td>${fmt(t.monthlyMean[i], 1)}</td><td>${fmt(t.monthlyMeanMin[i], 1)}</td><td>${fmt(t.monthlyMeanMax[i], 1)}</td><td>${fmt(s.hdd.monthly[i])}</td><td>${fmt(s.cdd.monthly[i])}</td><td>${fmt(s.precipitation?.monthly[i])}</td><td>${fmt(s.radiation?.monthly[i])}</td><td>${fmt(s.humidity?.monthlyMean[i])}</td></tr>`,
    ).join("");
    const total = `<tr class="total"><th>Year</th><td>${fmt(t.annualMean, 1)}</td><td></td><td></td><td>${fmt(s.hdd.annual)}</td><td>${fmt(s.cdd.annual)}</td><td>${fmt(s.precipitation?.annual)}</td><td>${fmt(s.radiation?.annual)}</td><td>${fmt(s.humidity?.annualMean)}</td></tr>`;
    return `<table class="metrics cl-table"><thead><tr><th></th><th title="Mean of the daily mean temperature">T °C</th><th title="Mean daily minimum">min</th><th title="Mean daily maximum">max</th><th>HDD</th><th>CDD</th><th title="Precipitation, mm">Rain</th><th title="Global horizontal irradiation, kWh/m²">Sun</th><th title="Mean relative humidity, %">RH</th></tr></thead><tbody>${rows}${total}</tbody></table>`;
}

function yearRange(byYear) {
    const v = Object.values(byYear ?? {});
    return v.length > 1 ? `${fmt(Math.min(...v))}–${fmt(Math.max(...v))}` : null;
}

function render(s, attribution) {
    const t = s.temperature;
    const hb = fmt(s.hdd.base, 1);
    const cb = fmt(s.cdd.base, 1);
    const hRange = yearRange(s.hdd.byYear);
    const cRange = yearRange(s.cdd.byYear);
    const warmest = t.monthlyMean.indexOf(Math.max(...t.monthlyMean.filter(Number.isFinite)));
    const coldest = t.monthlyMean.indexOf(Math.min(...t.monthlyMean.filter(Number.isFinite)));
    const g = s.grid;
    const models = s.models ? (s.models.temperature === s.models.other ? s.models.temperature : `${s.models.temperature} temperatures, ${s.models.other} rain, sun, humidity and wind`) : s.source;
    const gridText = g ? `grid cell ${coord(g.latitude, "N", "S")}, ${coord(g.longitude, "E", "W")}, ${fmt(g.elevation)} m, ${fmt(g.distanceKm, 1)} km from the site` : "";
    return `
        <div class="kpis cl-kpis">
            <div class="kpi" title="Heating degree days, base ${hb} °C: Σ max(0, ${hb} − daily mean) per year${hRange ? `. Range over the years: ${hRange}` : ""}"><div class="v">${fmt(s.hdd.annual)}</div><div class="l">HDD${hb} K·day/yr${hRange ? ` <span class="cl-range">(${hRange})</span>` : ""}</div></div>
            <div class="kpi" title="Cooling degree days, base ${cb} °C: Σ max(0, daily mean − ${cb}) per year${cRange ? `. Range over the years: ${cRange}` : ""}"><div class="v">${fmt(s.cdd.annual)}</div><div class="l">CDD${cb} K·day/yr${cRange ? ` <span class="cl-range">(${cRange})</span>` : ""}</div></div>
            <div class="kpi"><div class="v">${deg(t.annualMean)}</div><div class="l">Mean annual temperature</div></div>
            <div class="kpi" title="Köppen–Geiger climate class from the monthly temperature and rainfall"><div class="v">${esc(s.climateZone?.code ?? "–")}</div><div class="l">${esc(s.climateZone?.name ?? "Köppen–Geiger class")}</div></div>
        </div>
        <h3>Monthly degree days (K·day)</h3>
        <div class="cl-legend"><span><i class="cl-sw cl-hdd"></i>HDD, base ${hb} °C</span><span><i class="cl-sw cl-cdd"></i>CDD, base ${cb} °C</span></div>
        <div class="cl-plot" data-chart="dd">${degreeDayChart(s)}</div>
        <h3>Monthly temperature (°C)</h3>
        <div class="cl-legend"><span><i class="cl-sw cl-line-sw"></i>Mean</span><span><i class="cl-sw cl-band-sw"></i>Mean daily min to max</span></div>
        <div class="cl-plot" data-chart="t">${temperatureChart(s)}</div>
        <table class="metrics cl-stats">
            <tr><td>Warmest month (${MONTHS[warmest] ?? "–"}), mean daily max</td><td>${deg(t.monthlyMeanMax[warmest])}</td></tr>
            <tr><td>Coldest month (${MONTHS[coldest] ?? "–"}), mean daily min</td><td>${deg(t.monthlyMeanMin[coldest])}</td></tr>
            <tr><td title="0.4 % of days have a minimum below this (from daily minima; an approximation of the ASHRAE 99.6 % heating design temperature)">Heating design, 99.6 %</td><td>${deg(t.designHeating)}</td></tr>
            <tr><td title="0.4 % of days have a maximum above this (from daily maxima; an approximation of the ASHRAE 0.4 % cooling design temperature)">Cooling design, 0.4 %</td><td>${deg(t.designCooling)}</td></tr>
            <tr><td>Lowest / highest daily temperature</td><td>${deg(t.recordMin)} / ${deg(t.recordMax)}</td></tr>
            <tr><td>Annual precipitation</td><td>${fmt(s.precipitation?.annual)} mm</td></tr>
            <tr><td title="Global horizontal irradiation">Annual solar radiation</td><td>${fmt(s.radiation?.annual)} kWh/m²</td></tr>
            <tr><td>Mean relative humidity</td><td>${fmt(s.humidity?.annualMean)} %</td></tr>
            <tr><td>Mean wind speed at 10 m</td><td>${fmt(s.wind?.annualMean, 1)} m/s</td></tr>
        </table>
        <details class="cl-more"><summary>Monthly table</summary>${monthlyTable(s)}</details>
        <p class="note">${esc(`${s.period.start}–${s.period.end}, daily values in ${s.timezone ?? "local time"}. ${models}; ${gridText}. Degree days by the daily-mean method; monthly values are averages over the years.`)}</p>
        ${s.notes?.length ? `<p class="note cl-warn">${s.notes.map(esc).join(" ")}</p>` : ""}
        ${attribution ? `<p class="note"><a href="${esc(attribution.url)}" target="_blank" rel="noopener">${esc(attribution.text)}</a> (<a href="${esc(attribution.licenseUrl)}" target="_blank" rel="noopener">${esc(attribution.license)}</a>), from ${esc(attribution.reanalysis)}.</p>` : ""}`;
}

export function createClimatePanel(container, { service, onChange = () => {}, onStatus = () => {} } = {}) {
    const root = document.createElement("div");
    root.className = "climate";
    const options = periodOptions();
    root.innerHTML = `
        <div class="cl-controls">
            <label class="cl-period">Period<select>${options.map((o) => `<option value="${o.id}">${esc(o.label)}</option>`).join("")}</select></label>
            <label title="Base (balance-point) temperature of the heating degree days">HDD base (°C)<input type="number" step="0.5" min="-10" max="35" data-k="heatingBase" /></label>
            <label title="Base (balance-point) temperature of the cooling degree days">CDD base (°C)<input type="number" step="0.5" min="-10" max="35" data-k="coolingBase" /></label>
        </div>
        <div class="cl-body" aria-live="polite"></div>
        <div class="cl-tip" role="tooltip" hidden></div>`;
    container.append(root);
    const body = root.querySelector(".cl-body");
    const tip = root.querySelector(".cl-tip");
    const periodSel = root.querySelector(".cl-period select");
    const baseIn = Object.fromEntries([...root.querySelectorAll("input[data-k]")].map((i) => [i.dataset.k, i]));

    let location = null;
    let settings = normaliseSettings();
    let summary = null;
    let abort = null;
    let token = 0;

    function showSettings() {
        periodSel.value = settings.periodId;
        for (const [k, el] of Object.entries(baseIn)) if (document.activeElement !== el) el.value = settings[k];
    }

    function message(html, cls = "empty") {
        summary = null;
        body.innerHTML = `<p class="${cls}">${html}</p>`;
    }

    function query() {
        const period = options.find((o) => o.id === settings.periodId).period;
        return climateQuery(location, { period, heatingBase: settings.heatingBase, coolingBase: settings.coolingBase });
    }

    function show(s) {
        summary = s;
        body.innerHTML = render(s, service.attribution);
    }

    async function update({ stored = null } = {}) {
        abort?.abort();
        abort = null;
        const my = ++token;
        if (!location) return message("Choose the site's location above to see its climate.");
        let q;
        try {
            q = query();
        } catch (e) {
            return message(esc(e.message), "warning");
        }
        if (stored && summaryMatches(stored, q)) return show(stored);
        // Cached daily data: recompute at once (new bases, or a period seen before).
        const cached = service.cached?.(q);
        if (cached) {
            const s = climateSummary(cached, { heatingBase: q.heatingBase, coolingBase: q.coolingBase });
            show(s);
            onChange({ settings: { ...settings }, summary: s });
            return;
        }
        const years = q.period.end - q.period.start + 1;
        body.innerHTML = `<p class="empty cl-loading">Fetching ${years} years of daily weather from Open-Meteo…</p>`;
        summary = null;
        abort = new AbortController();
        try {
            const s = await service.summary(q, { signal: abort.signal });
            if (my !== token) return;
            show(s);
            onChange({ settings: { ...settings }, summary: s });
            onStatus(`Climate: HDD${fmt(s.hdd.base, 1)} ${fmt(s.hdd.annual)}, CDD${fmt(s.cdd.base, 1)} ${fmt(s.cdd.annual)} K·day/yr (${s.period.start}–${s.period.end})`);
        } catch (e) {
            if (e.name === "AbortError" || my !== token) return;
            const known = e instanceof ClimateUnavailableError;
            message(`${esc(known ? e.message : `Climate data failed: ${e.message}`)} <button type="button" class="cl-retry">Retry</button>`, "warning");
            onStatus(known ? e.message : `Climate data failed: ${e.message}`, true);
        }
    }

    periodSel.onchange = () => {
        settings = { ...settings, periodId: periodSel.value };
        update();
    };
    for (const [k, el] of Object.entries(baseIn)) {
        el.onchange = () => {
            settings = normaliseSettings({ ...settings, [k]: el.value });
            el.value = settings[k];
            update();
        };
    }
    body.addEventListener("click", (e) => {
        if (e.target.closest(".cl-retry")) update();
    });

    // Hover: one tooltip for both charts, per month column, just below the pointer.
    let hoverMonth = -1;
    body.addEventListener("pointermove", (e) => {
        const hit = e.target.closest(".cl-hit");
        if (!hit || !summary) return;
        const m = Number(hit.dataset.m);
        if (m !== hoverMonth) {
            hoverMonth = m;
            const s = summary;
            const t = s.temperature;
            tip.innerHTML = `<b>${MONTHS[m]}</b><br>HDD ${fmt(s.hdd.monthly[m])} · CDD ${fmt(s.cdd.monthly[m])} K·day<br>Mean ${deg(t.monthlyMean[m])} (${fmt(t.monthlyMeanMin[m], 1)} to ${fmt(t.monthlyMeanMax[m], 1)})<br>Rain ${fmt(s.precipitation?.monthly[m])} mm · Sun ${fmt(s.radiation?.monthly[m])} kWh/m²`;
            for (const el of body.querySelectorAll(".cl-hit.on")) el.classList.remove("on");
            for (const el of body.querySelectorAll(`.cl-hit[data-m="${m}"]`)) el.classList.add("on");
        }
        tip.hidden = false;
        const box = root.getBoundingClientRect();
        tip.style.left = `${Math.min(Math.max(0, e.clientX - box.left - 82), box.width - 164)}px`;
        tip.style.top = `${e.clientY - box.top + 16}px`;
    });
    body.addEventListener("pointerout", (e) => {
        const hit = e.target.closest(".cl-hit");
        if (!hit || hit.contains(e.relatedTarget)) return;
        hoverMonth = -1;
        tip.hidden = true;
        for (const el of body.querySelectorAll(".cl-hit.on")) el.classList.remove("on");
    });

    showSettings();
    message("Choose the site's location above to see its climate.");

    return {
        /** Shows the climate of `loc` (a Location or null); `stored` is a { settings, summary } kept with the project. */
        set(loc, stored = null) {
            location = loc;
            settings = normaliseSettings(stored?.settings ?? settings);
            showSettings();
            return update({ stored: stored?.summary ?? null });
        },
        getSummary: () => summary,
        getSettings: () => ({ ...settings }),
        destroy() {
            abort?.abort();
            root.remove();
        },
    };
}
