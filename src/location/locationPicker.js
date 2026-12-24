// Location picker: search box with suggestions, a map with a draggable marker, and the chosen
// location's name, coordinates and elevation. Reusable: it knows nothing about projects or sites.
//
//   const picker = createLocationPicker(element, {
//       value: location,                          // a Location (see location.js) or null
//       service: createLocationService(),         // place search; optional
//       createMap: createLocationMap,             // optional; no map without it
//       onChange: (location) => …,                // after every choice or edit
//       scope: regionScope(["AU"]),               // optional (region.js): only these countries
//   });
//   picker.setValue(location); picker.getValue(); picker.destroy();
//
// The root element also dispatches a "locationchange" event with the Location as `detail`.

import { customLocation, formatCoordinates, makeLocation, parseCoordinates, validateCoordinates } from "./location.js";

let uid = 0;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const fmtInt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 0 });

/** Within this distance a map pin is named after the nearest place; beyond it, by its coordinates. */
const NAME_PIN_WITHIN_KM = 10;

export function createLocationPicker(container, { value = null, service = null, createMap = null, onChange = () => {}, debounceMs = 150, searchLimit = 8, scope = null } = {}) {
    const id = `loc${++uid}`;
    const root = document.createElement("div");
    root.className = "loc-picker";
    root.innerHTML = `
        <div class="loc-search">
            <input type="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}-list"
                autocomplete="off" spellcheck="false" placeholder="${esc(scope?.placeholder ?? "Search city, town or suburb…")}" aria-label="Search for a place" />
            <ul class="loc-results" id="${id}-list" role="listbox" aria-label="Places" hidden></ul>
        </div>
        <p class="loc-scope" ${scope ? "" : "hidden"}></p>
        <p class="loc-note" hidden></p>
        <div class="loc-map" aria-label="Map: click to place the site" role="application"><div class="loc-map-msg">Loading map…</div></div>
        <div class="loc-current">
            <input class="loc-name" type="text" aria-label="Location name" placeholder="Location name" />
            <div class="loc-sub"></div>
            <div class="loc-meta"></div>
        </div>
        <div class="loc-coords">
            <label>Latitude (°)<input type="number" step="any" min="-90" max="90" data-k="latitude" /></label>
            <label>Longitude (°)<input type="number" step="any" min="-180" max="180" data-k="longitude" /></label>
            <label title="Metres above sea level; for a picked place, from GeoNames">Elevation (m)<input type="number" step="any" data-k="elevation" placeholder="unknown" /></label>
        </div>`;
    container.append(root);

    const q = (s) => root.querySelector(s);
    const input = q(".loc-search input");
    const list = q(".loc-results");
    const note = q(".loc-note");
    const mapEl = q(".loc-map");
    const nameIn = q(".loc-name");
    const scopeEl = q(".loc-scope");
    const coordIn = Object.fromEntries([...root.querySelectorAll(".loc-coords input")].map((i) => [i.dataset.k, i]));

    let current = value ? makeLocation(value) : null;
    let options = []; // [{ kind: "place"|"coords", location }]
    let active = -1;
    let timer = 0;
    let searchAbort = null;
    let pickToken = 0;
    let serviceOk = !!service;
    let mapCtl = null;
    let mapState = "idle"; // idle | loading | ready | failed

    // ---------- value ----------

    function commit(loc, { fly = true } = {}) {
        current = loc ? makeLocation(loc) : null;
        render();
        if (fly) mapCtl?.setLocation(current);
        onChange(current);
        root.dispatchEvent(new CustomEvent("locationchange", { detail: current, bubbles: true }));
    }

    /** The scope line: the rule, a rejected point, or a site saved outside the scope. */
    function showScope(message = null) {
        if (!scope) return;
        const outside = current && !scope.accepts(current);
        scopeEl.classList.toggle("warn", !!message || !!outside);
        scopeEl.textContent = message ?? (outside ? `This site is outside ${scope.names}: the results use the factors for ${scope.names}. ${scope.note}` : scope.note);
    }

    function render() {
        showScope();
        const l = current;
        nameIn.value = l?.name ?? "";
        q(".loc-sub").textContent = l ? [l.admin2 && l.admin2 !== l.name ? l.admin2 : null, l.admin1, l.country].filter(Boolean).join(", ") : "No location set";
        const meta = []; // HTML, each part escaped here
        if (l) {
            meta.push(esc(formatCoordinates(l)));
            if (l.elevation != null) meta.push(esc(`${fmtInt(l.elevation)} m${l.elevationSource === "dem" ? " (terrain model)" : l.elevationSource === "manual" ? " (entered)" : ""}`));
            if (l.source === "geonames") meta.push(`<a href="https://www.geonames.org/${Number(l.geonameId)}" target="_blank" rel="noopener">GeoNames ${Number(l.geonameId)}</a>`);
            else if (l.near) meta.push(esc(`${l.source === "map" ? "Pin" : "Coordinates"} ${l.near.distanceKm != null ? `${l.near.distanceKm < 1 ? "<1" : fmtInt(l.near.distanceKm)} km from` : "near"} ${l.near.name}`));
            else meta.push(l.source === "map" ? "Pin" : "Coordinates entered");
        }
        q(".loc-meta").innerHTML = meta.join(" · ");
        for (const [k, el] of Object.entries(coordIn)) {
            if (document.activeElement !== el) el.value = l?.[k] ?? "";
        }
    }

    // ---------- search ----------

    function openList(open) {
        list.hidden = !open;
        input.setAttribute("aria-expanded", String(open));
        if (!open) {
            active = -1;
            input.removeAttribute("aria-activedescendant");
        }
    }

    function renderOptions(message = null) {
        list.replaceChildren();
        options.forEach((o, i) => {
            const li = document.createElement("li");
            li.id = `${id}-opt${i}`;
            li.setAttribute("role", "option");
            li.setAttribute("aria-selected", String(i === active));
            const l = o.location;
            if (o.kind === "coords") {
                li.innerHTML = `<span class="loc-r-name">Use coordinates</span><span class="loc-r-sub">${esc(formatCoordinates(l))}</span>`;
            } else {
                const sub = [l.admin1, l.country].filter((p) => p && p !== l.name).join(", ");
                const extra = [l.matchedName ? `“${esc(l.matchedName)}”` : null, l.population ? `pop. ${fmtInt(l.population)}` : null].filter(Boolean).join(" · ");
                li.innerHTML = `<span class="loc-r-name">${esc(l.name)}</span><span class="loc-r-sub">${esc(sub)}</span>${extra ? `<span class="loc-r-meta">${extra}</span>` : ""}`;
            }
            li.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus in the input
            li.addEventListener("click", () => choose(i));
            list.append(li);
        });
        if (message) list.insertAdjacentHTML("beforeend", `<li class="loc-r-empty" role="presentation">${esc(message)}</li>`);
        openList(options.length > 0 || !!message);
    }

    function setActive(i) {
        active = options.length ? (i + options.length) % options.length : -1;
        [...list.querySelectorAll("[role=option]")].forEach((li, k) => li.setAttribute("aria-selected", String(k === active)));
        if (active >= 0) {
            input.setAttribute("aria-activedescendant", `${id}-opt${active}`);
            list.querySelector(`#${id}-opt${active}`)?.scrollIntoView({ block: "nearest" });
        }
    }

    function choose(i) {
        const o = options[i];
        if (!o) return;
        openList(false);
        input.value = "";
        options = [];
        if (o.kind === "coords") pickCoordinates(o.location.latitude, o.location.longitude, "manual");
        else commit(o.location);
    }

    async function runSearch(text) {
        searchAbort?.abort();
        const coords = parseCoordinates(text);
        const outside = coords && scope && !scope.contains(coords.latitude, coords.longitude);
        options = coords && !outside ? [{ kind: "coords", location: customLocation(coords.latitude, coords.longitude, { source: "manual" }) }] : [];
        active = options.length ? 0 : -1;
        if (outside) {
            renderOptions(`Outside ${scope.names}`);
            return;
        }
        if (!serviceOk || text.trim().length < 2) {
            renderOptions(options.length || text.trim().length < 2 ? null : note.hidden ? "No matches" : "Place search is off: type coordinates, or click the map");
            return;
        }
        const ctl = (searchAbort = new AbortController());
        try {
            const country = scope?.countries.length === 1 ? scope.countries[0] : null;
            const results = (await service.search(text, { limit: searchLimit, country, signal: ctl.signal })).filter((l) => !scope || scope.countries.includes(l.countryCode));
            if (ctl.signal.aborted) return;
            options.push(...results.map((location) => ({ kind: "place", location })));
            active = options.length ? 0 : -1;
            renderOptions(options.length ? null : "No places match");
        } catch (e) {
            if (e.name === "AbortError") return;
            if (e.code === "no_service" || e.code === "unreachable" || e.code === "no_place_database") setServiceOff(e.message);
            renderOptions(options.length ? null : e.message);
        }
    }

    function setServiceOff(message) {
        serviceOk = false;
        note.hidden = false;
        note.textContent = `${message}. You can still type coordinates or click the map.`;
        input.placeholder = "Coordinates, e.g. -37.81, 144.96";
    }

    input.addEventListener("input", () => {
        clearTimeout(timer);
        timer = setTimeout(() => runSearch(input.value), debounceMs);
    });
    input.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (list.hidden && options.length) renderOptions();
            setActive(active + (e.key === "ArrowDown" ? 1 : -1));
        } else if (e.key === "Enter") {
            e.preventDefault();
            clearTimeout(timer);
            if (active >= 0) choose(active);
            else if (input.value.trim()) runSearch(input.value).then(() => options.length === 1 && choose(0));
        } else if (e.key === "Escape") {
            if (!list.hidden) {
                e.preventDefault();
                openList(false);
            } else input.value = "";
        }
    });
    input.addEventListener("focus", () => options.length && renderOptions());
    input.addEventListener("blur", () => setTimeout(() => openList(false), 120));

    // ---------- pins and typed coordinates ----------

    /** A location from coordinates, named after the nearest place when the service can tell. */
    async function pickCoordinates(latitude, longitude, source, { keepName = false } = {}) {
        let c;
        try {
            c = validateCoordinates(latitude, longitude);
        } catch (e) {
            note.hidden = false;
            note.textContent = e.message;
            return;
        }
        const token = ++pickToken;
        const name = keepName ? current?.name : null;
        if (scope) {
            const reject = () => {
                render(); // the coordinate fields show the current site again
                showScope(`That point is outside ${scope.names}. ${scope.note}`);
                mapCtl?.setLocation(current, { animate: false }); // the marker goes back
            };
            if (!scope.contains(c.latitude, c.longitude)) return reject();
            // Inside the box: the nearest place says which country it is in (when the service can tell).
            let near = null;
            if (serviceOk) {
                try {
                    near = await service.nearest(c.latitude, c.longitude, { maxKm: 100 });
                } catch {
                    near = null;
                }
            }
            if (token !== pickToken) return;
            if (near && !scope.countries.includes(near.countryCode)) return reject();
            const named = keepName ? name : near && near.distanceKm <= NAME_PIN_WITHIN_KM ? near.name : name;
            commit(customLocation(c.latitude, c.longitude, { source, near, name: named }), { fly: source !== "map" });
            return;
        }
        commit(customLocation(c.latitude, c.longitude, { source, name }), { fly: source !== "map" });
        if (!serviceOk) return;
        try {
            const near = await service.nearest(c.latitude, c.longitude, { maxKm: 100 });
            if (token !== pickToken || !near) return;
            const named = keepName ? name : near.distanceKm <= NAME_PIN_WITHIN_KM ? near.name : null;
            commit(customLocation(c.latitude, c.longitude, { source, near, name: named }), { fly: false });
        } catch {
            // Naming the pin is a nicety; the coordinates are already set.
        }
    }

    for (const el of Object.values(coordIn)) {
        el.addEventListener("change", () => {
            if (el.dataset.k === "elevation") {
                if (!current) return;
                const v = el.value.trim() === "" ? null : Number(el.value);
                commit({ ...current, elevation: Number.isFinite(v) ? v : null, elevationSource: Number.isFinite(v) ? "manual" : null }, { fly: false });
                return;
            }
            const lat = coordIn.latitude.value;
            const lon = coordIn.longitude.value;
            if (lat === "" || lon === "") return;
            pickCoordinates(Number(lat), Number(lon), "manual", { keepName: !!current });
        });
    }
    nameIn.addEventListener("change", () => {
        if (!current) return;
        commit({ ...current, name: nameIn.value.trim() || formatCoordinates(current) }, { fly: false });
    });

    // ---------- map, created when it first becomes visible ----------

    async function startMap() {
        if (!createMap || mapState !== "idle") return;
        mapState = "loading";
        try {
            mapCtl = await createMap(mapEl, { location: current, home: scope?.home ?? null, onPick: ({ latitude, longitude }) => pickCoordinates(latitude, longitude, "map") });
            mapState = "ready";
            mapEl.querySelector(".loc-map-msg")?.remove();
            mapCtl.loaded?.catch((e) => showMapMessage(`Map data could not be loaded (${e?.message ?? e}). Run python tools/geodata.py check.`));
        } catch (e) {
            mapState = "failed";
            showMapMessage(`Map unavailable: ${e.message}`);
        }
    }
    function showMapMessage(text) {
        let m = mapEl.querySelector(".loc-map-msg");
        if (!m) mapEl.append((m = Object.assign(document.createElement("div"), { className: "loc-map-msg" })));
        m.textContent = text;
    }
    let resizeObs = null;
    if (createMap) {
        resizeObs = new ResizeObserver(() => {
            if (mapEl.clientWidth > 0 && mapEl.clientHeight > 0) {
                if (mapState === "idle") startMap();
                else mapCtl?.resize();
            }
        });
        resizeObs.observe(mapEl);
    } else {
        mapEl.hidden = true;
    }

    // ---------- start ----------

    render();
    if (service) {
        service.status().then((s) => {
            if (!s.available) setServiceOff(s.message ?? "Place search is not available");
        });
    } else {
        setServiceOff("Place search is not configured");
    }

    return {
        element: root,
        getValue: () => current,
        /** Shows `loc` without calling onChange (e.g. after opening another project). */
        setValue(loc) {
            current = loc ? makeLocation(loc) : null;
            render();
            mapCtl?.setLocation(current, { animate: false });
        },
        /** Runs a search as if typed; resolves when the suggestions are shown. For tests and scripted use. */
        search(text) {
            input.value = text;
            return runSearch(text);
        },
        options: () => options.map((o) => o.location),
        choose,
        pickCoordinates: (lat, lon, source = "map") => pickCoordinates(lat, lon, source),
        destroy() {
            clearTimeout(timer);
            searchAbort?.abort();
            resizeObs?.disconnect();
            mapCtl?.destroy();
            root.remove();
        },
    };
}
