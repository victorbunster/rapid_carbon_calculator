// Client of the location API served by tools/serve.py (GET /api/location/...).
// The service is optional: under a plain static server every call reports it unavailable,
// and the picker falls back to typed coordinates and the map.

import { makeLocation, validateCoordinates } from "./location.js";

export class LocationServiceError extends Error {
    constructor(message, { code = "error", status = 0 } = {}) {
        super(message);
        this.name = "LocationServiceError";
        this.code = code;
        this.status = status;
    }
}

/**
 * @param {Object} [options]
 * @param {string} [options.baseUrl]  URL of the API, relative to the page (default "api/location/")
 * @param {typeof fetch} [options.fetchFn]
 */
export function createLocationService({ baseUrl = "api/location/", fetchFn = (...a) => globalThis.fetch(...a) } = {}) {
    const base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`, globalThis.document?.baseURI ?? globalThis.location?.href);
    let statusPromise = null;

    async function request(path, params = {}, signal) {
        const url = new URL(path, base);
        for (const [k, v] of Object.entries(params)) if (v != null && v !== "") url.searchParams.set(k, v);
        let res;
        try {
            res = await fetchFn(url.href, { signal, headers: { Accept: "application/json" } });
        } catch (e) {
            if (e.name === "AbortError") throw e;
            throw new LocationServiceError("The location service could not be reached", { code: "unreachable" });
        }
        const type = res.headers.get("Content-Type") ?? "";
        if (!type.includes("json")) {
            // A static server answers /api/... with an HTML 404 page.
            throw new LocationServiceError("Place search needs the app's server: run python tools/serve.py", { code: "no_service", status: res.status });
        }
        const body = await res.json();
        if (!res.ok) throw new LocationServiceError(body.message ?? `HTTP ${res.status}`, { code: body.error ?? "error", status: res.status });
        return body;
    }

    return {
        /** {available, places, dataset, built} or {available: false, message}. Cached after the first call. */
        status() {
            statusPromise ??= request("status").catch((e) => ({ available: false, message: e.message, code: e.code }));
            return statusPromise;
        },

        /** Places matching `query`, best first. Pass an AbortSignal to cancel a superseded search. */
        async search(query, { limit = 8, country = null, signal } = {}) {
            const q = String(query ?? "").trim();
            if (q.length < 2) return [];
            const body = await request("search", { q, limit, country }, signal);
            return body.results.map((r) => ({ ...makeLocation(r), ...(r.matchedName ? { matchedName: r.matchedName } : {}) }));
        },

        async get(id) {
            const n = String(id).replace(/^geonames:/, "");
            return makeLocation(await request(`place/${encodeURIComponent(n)}`));
        },

        /** Nearest place within `maxKm`, with `distanceKm`; null when there is none. */
        async nearest(latitude, longitude, { maxKm = 50, signal } = {}) {
            const c = validateCoordinates(latitude, longitude);
            try {
                const body = await request("nearest", { lat: c.latitude, lon: c.longitude, maxKm }, signal);
                return { ...makeLocation(body), distanceKm: body.distanceKm };
            } catch (e) {
                if (e.status === 404 && e.code === "not_found") return null;
                throw e;
            }
        },
    };
}
