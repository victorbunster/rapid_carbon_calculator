// Place search that runs in the browser over the static index in data/geo/search/, for hosts
// that serve only files (GitHub Pages). Same interface and the same results as the server's
// search (tools/locations.py): this is a port of its ranking, and the browser tests compare the two.
//
//   const svc = createStaticLocationService();     // data/geo/search/, relative to the page
//   await svc.search("richmond, victoria");        // Locations, best first
//   await svc.nearest(-37.85, 144.99, { maxKm: 100 });
//
// The index is built by `python tools/geodata.py build --only static`; its layout is described in
// tools/geodata.py (build_static). Each search reads one names/ file and the places/ files of the
// results; files are cached for the session.

import { makeLocation, validateCoordinates } from "./location.js";
import { LocationServiceError } from "./locationService.js";

const KIND_ALT = 2;
const KIND_SCORE = [30, 30, 12, 0]; // name, ASCII name, alternate name, later word (as locations._score)
const EARTH_KM = 6371.0088;

// ---------- folding: must match tools/locations.py fold() exactly ----------

const LETTERS = { ø: "o", Ø: "o", æ: "ae", Æ: "ae", œ: "oe", Œ: "oe", đ: "d", Đ: "d", ł: "l", Ł: "l", ı: "i", þ: "th", Þ: "th", ð: "d", Ð: "d", ħ: "h" };
const LETTERS_RE = new RegExp(`[${Object.keys(LETTERS).join("")}]`, "g");
const OLD_CYRILLIC = { "ᲀ": "в", "ᲁ": "д", "ᲂ": "о", "ᲃ": "с", "ᲄ": "т", "ᲅ": "т", "ᲆ": "ъ", "ᲇ": "ѣ", "ᲈ": "ꙋ" };

/** Search key of a name; the same as fold() in tools/locations.py (checked by tests/fixtures/static/fold_vectors.json). */
export function fold(text) {
    let t = String(text ?? "").replace(LETTERS_RE, (c) => LETTERS[c]);
    t = t.normalize("NFKD").replace(/\p{Mn}/gu, "");
    // Python's casefold() is toLowerCase() except for these (every difference, after NFKD and removing marks):
    // ß -> ss, final ς -> σ, Cherokee folds to upper case, and nine old Cyrillic letter variants.
    t = t
        .toLowerCase()
        .replace(/ß/g, "ss")
        .replace(/ς/g, "σ")
        .replace(/[ꭰ-ꮿᏸ-ᏽ]/g, (c) => c.toUpperCase())
        .replace(/[ᲀ-ᲈ]/g, (c) => OLD_CYRILLIC[c]);
    t = t.replace(/[’'`ʼ‘´]/g, "");
    return t.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** File name of a name prefix (tools/geodata.py shard_name). */
export function shardName(prefix) {
    let out = "";
    for (const ch of prefix) {
        if ((ch >= "a" && ch <= "z") || (ch >= "0" && ch <= "9")) out += ch;
        else if (ch === " ") out += "_";
        else out += `~${ch.codePointAt(0).toString(16).padStart(5, "0")}`;
    }
    return out;
}

/** Great-circle distance in km (tools/locations.py haversine_km). */
export function haversineKm(lat1, lon1, lat2, lon2) {
    const r = Math.PI / 180;
    const p1 = lat1 * r;
    const p2 = lat2 * r;
    const a = Math.sin((p2 - p1) / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
    return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

const codePoints = (s) => [...s].length;
const titleCase = (s) => s.replace(/(\p{L})(\p{L}*)/gu, (_, a, b) => a.toUpperCase() + b.toLowerCase());
const abortError = () => new DOMException("The search was superseded", "AbortError");

// ---------- the service ----------

/**
 * @param {Object} [options]
 * @param {string} [options.baseUrl]  URL of data/geo/search/, relative to the page
 * @param {typeof fetch} [options.fetchFn]
 */
export function createStaticLocationService({ baseUrl = "data/geo/search/", fetchFn = (...a) => globalThis.fetch(...a) } = {}) {
    const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`, globalThis.document?.baseURI ?? globalThis.location?.href);
    const files = new Map(); // path -> Promise<json|null>

    /** A JSON file of the index, cached; null when it doesn't exist. */
    function load(path) {
        if (!files.has(path)) {
            const p = (async () => {
                let res;
                try {
                    res = await fetchFn(new URL(path, base).href, { headers: { Accept: "application/json" } });
                } catch {
                    throw new LocationServiceError("The place index could not be reached", { code: "unreachable" });
                }
                if (res.status === 404) return null;
                if (!res.ok) throw new LocationServiceError(`The place index answered HTTP ${res.status}`, { code: "error", status: res.status });
                return res.json();
            })();
            p.catch(() => files.delete(path)); // retry a failed request next time
            files.set(path, p);
        }
        return files.get(path);
    }

    let indexPromise = null;
    function index() {
        indexPromise ??= load("index.json").then((ix) => {
            if (!ix) throw new LocationServiceError("No static place index: run python tools/geodata.py build --only static", { code: "no_static_index", status: 404 });
            return { ...ix, split: new Set(ix.split) };
        });
        indexPromise.catch(() => (indexPromise = null));
        return indexPromise;
    }

    /** Countries and admin1 regions a qualifier names (tools/locations.py _resolve). */
    function resolve(ix, text, prefix) {
        const key = fold(text);
        if (!key) return null;
        const countries = new Set();
        const admins = new Set();
        const long = codePoints(key) >= 3;
        for (const [code, isName, k] of ix.qualifiers) {
            if (k === key || (prefix && long && isName && k.startsWith(key))) (code.includes(".") ? admins : countries).add(code);
        }
        return countries.size || admins.size ? { countries, admins } : null;
    }

    /** [name, qualifiers, strict] readings of a query (tools/locations.py _interpretations). */
    function interpretations(ix, query) {
        const q = String(query ?? "").trim();
        if (q.includes(",")) {
            const [head, ...rest] = q.split(",").map((p) => p.trim());
            const quals = rest.filter(Boolean).map((p) => resolve(ix, p, true)).filter(Boolean);
            return [[head, quals, quals.length > 0]];
        }
        const out = [[q, [], false]];
        let words = q ? q.split(/\s+/) : [];
        const quals = [];
        while (words.length > 1) {
            let found = false;
            for (let n = Math.min(4, words.length - 1); n > 0; n--) {
                const r = resolve(ix, words.slice(-n).join(" "), false);
                if (r) {
                    quals.push(r);
                    words = words.slice(0, -n);
                    found = true;
                    break;
                }
            }
            if (!found) break;
        }
        if (quals.length) out.push([words.join(" "), quals, true]);
        return out;
    }

    /** The names/ file that holds every key starting with `key` (or, for a short key, its best ones). */
    async function shardFor(ix, key) {
        const chars = [...key];
        let n = 1;
        let p = chars[0];
        while (ix.split.has(p) && chars.length > n) p = chars.slice(0, ++n).join("");
        return load(`names/${shardName(p)}.json`);
    }

    /** Places with a key starting with `key` that meet every qualifier (tools/locations.py _candidates). */
    async function candidates(ix, key, quals, country, cap) {
        const shard = await shardFor(ix, key);
        if (!shard) return [];
        const byPlace = new Map();
        for (const [rest, kind, id] of shard.keys) {
            const full = shard.prefix + rest;
            if (!full.startsWith(key)) continue;
            const [cc, a1, pop, bonus] = shard.places[id];
            const admin = `${cc}.${a1}`;
            if (country && cc !== country) continue;
            if (!quals.every((q) => q.countries.has(cc) || q.admins.has(admin))) continue;
            let c = byPlace.get(id);
            if (!c) byPlace.set(id, (c = { id, pop, bonus, kind, exact: false, mkey: full, mrank: [kind, codePoints(full)] }));
            if (kind < c.kind) c.kind = kind;
            if (full === key) c.exact = true;
            const rank = [kind, codePoints(full)];
            if (rank[0] < c.mrank[0] || (rank[0] === c.mrank[0] && rank[1] < c.mrank[1])) Object.assign(c, { mkey: full, mrank: rank });
        }
        // As the SQL: exact matches first, then larger places, at most `cap`.
        return [...byPlace.values()].sort((a, b) => b.exact - a.exact || b.pop - a.pop || a.id - b.id).slice(0, cap);
    }

    function toLocation(ix, id, rec) {
        const [name, asciiName, latitude, longitude, featureCode, countryCode, admin1Code, admin2, population, elevation, elevationSource, timezone] = rec;
        return makeLocation({
            id: `geonames:${id}`, geonameId: id, name, asciiName, countryCode, country: ix.countries[countryCode] ?? null,
            admin1Code, admin1: admin1Code ? (ix.admin1[`${countryCode}.${admin1Code}`] ?? null) : null, admin2,
            latitude, longitude, elevation, elevationSource, population, featureCode, timezone, source: "geonames",
        });
    }

    async function record(ix, id) {
        const bucket = await load(`places/${id % ix.buckets}.json`);
        const rec = bucket?.[id];
        return rec ? toLocation(ix, id, rec) : null;
    }

    return {
        mode: "static",

        async status() {
            try {
                const ix = await index();
                return { available: true, mode: "static", places: ix.places, names: ix.names, dataset: ix.dataset, built: ix.built, attribution: ix.attribution };
            } catch (e) {
                return { available: false, mode: "static", code: e.code, message: e.message };
            }
        },

        /** Places matching `query`, best first (tools/locations.py LocationIndex.search). */
        async search(query, { limit = 8, country = null, signal } = {}) {
            if (String(query ?? "").trim().length < 2) return [];
            const ix = await index();
            if (signal?.aborted) throw abortError();
            limit = Math.max(1, Math.min(Math.trunc(Number(limit)) || 1, 50));
            country = country ? String(country).toUpperCase() : null;
            const best = new Map();
            for (const [name, quals, strict] of interpretations(ix, query)) {
                const key = fold(name);
                if (codePoints(key) < 2 && !(name && quals.length)) continue;
                if (!key) continue;
                for (const c of await candidates(ix, key, quals, country, limit * 8)) {
                    let s = 10 * Math.log10(c.pop + 1);
                    s += c.exact ? (codePoints(key) > 3 ? 100 : 25) : 0;
                    s += KIND_SCORE[c.kind];
                    s += quals.length && strict ? 60 : 0;
                    s += c.bonus;
                    const prev = best.get(c.id);
                    if (!prev || s > prev.score) best.set(c.id, { ...c, score: s });
                }
                if (signal?.aborted) throw abortError();
            }
            const ranked = [...best.values()].sort((a, b) => b.score - a.score || b.pop - a.pop || a.id - b.id).slice(0, limit);
            const locs = await Promise.all(ranked.map((c) => record(ix, c.id)));
            if (signal?.aborted) throw abortError();
            return locs.flatMap((loc, i) => (loc ? [ranked[i].kind === KIND_ALT ? { ...loc, matchedName: titleCase(ranked[i].mkey) } : loc] : []));
        },

        async get(id) {
            const ix = await index();
            const n = Number(String(id).replace(/^geonames:/, ""));
            const loc = Number.isInteger(n) && n > 0 ? await record(ix, n) : null;
            if (!loc) throw new LocationServiceError(`no place with id ${id}`, { code: "not_found", status: 404 });
            return loc;
        },

        /** Nearest place within `maxKm`, with `distanceKm`; null when there is none (tools/locations.py nearest). */
        async nearest(latitude, longitude, { maxKm = 50, signal } = {}) {
            const { latitude: lat, longitude: lon } = validateCoordinates(latitude, longitude);
            const ix = await index();
            const g = ix.grid;
            const dLat = maxKm / 110; // a little over the km in a degree of latitude, so no place is missed
            const maxAbs = Math.min(90, Math.abs(lat) + dLat);
            const allLon = maxAbs >= 89 || dLat / Math.cos((maxAbs * Math.PI) / 180) >= 180;
            const dLon = allLon ? 180 : dLat / Math.cos((maxAbs * Math.PI) / 180);
            const cells = new Set();
            for (let a = Math.floor(Math.max(-90, lat - dLat) / g) * g; a <= Math.min(90, lat + dLat); a += g) {
                const lons = [];
                if (allLon) for (let b = -180; b < 180; b += g) lons.push(b);
                else for (let b = Math.floor((lon - dLon) / g) * g; b <= lon + dLon; b += g) lons.push((((b + 180) % 360) + 360) % 360 - 180);
                for (const b of lons) cells.add(`${a}_${b}`);
            }
            const grids = await Promise.all([...cells].map((c) => load(`grid/${c}.json`)));
            if (signal?.aborted) throw abortError();
            let found = null;
            for (const pts of grids) {
                for (const [id, plat, plon] of pts ?? []) {
                    const d = haversineKm(lat, lon, plat, plon);
                    if (d <= maxKm && (!found || d < found.d)) found = { id, d };
                }
            }
            if (!found) return null;
            const loc = await record(ix, found.id);
            return loc && { ...loc, distanceKm: Math.round(found.d * 100) / 100 };
        },
    };
}
