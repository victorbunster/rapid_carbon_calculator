// Location model: the value the location picker produces and the climate module consumes.
// Pure functions, no DOM, no network.

/**
 * A place on Earth. Coordinates are WGS84 decimal degrees; elevation is metres above sea level.
 * Only `latitude` and `longitude` are always set; everything else may be null.
 *
 * @typedef {Object} Location
 * @property {string|null} id            "geonames:<id>" for a GeoNames place, null for a pin or typed coordinates
 * @property {number|null} geonameId
 * @property {string} name               place name, or a label for a pin ("37.8136° S, 144.9631° E")
 * @property {string|null} asciiName     the name in plain ASCII (GeoNames places)
 * @property {string|null} countryCode   ISO 3166-1 alpha-2
 * @property {string|null} country
 * @property {string|null} admin1        state, province or region
 * @property {string|null} admin1Code
 * @property {string|null} admin2        county, district or local government area
 * @property {number} latitude           -90 … 90
 * @property {number} longitude          -180 … 180 (wrapped)
 * @property {number|null} elevation     m; null when unknown (pins, typed coordinates)
 * @property {"geonames"|"dem"|"manual"|null} elevationSource
 * @property {number|null} population
 * @property {string|null} featureCode   GeoNames feature code (PPL, PPLA, PPLC, PPLX…)
 * @property {string|null} timezone      IANA time zone
 * @property {"geonames"|"map"|"manual"} source  how the location was chosen
 * @property {{name: string, geonameId: number, distanceKm: number}|null} near  nearest place, for pins
 * @property {string} label              "Name, Region, Country"
 */

const FIELDS = ["id", "geonameId", "asciiName", "countryCode", "country", "admin1", "admin1Code", "admin2", "elevation", "elevationSource", "population", "featureCode", "timezone", "near"];

/** Longitude wrapped into [-180, 180). 180 becomes -180, 190 becomes -170. */
export function wrapLongitude(lon) {
    if (lon >= -180 && lon < 180) return Object.is(lon, -0) ? 0 : lon;
    // Rounded: the modulo leaves float noise (144.96000000000004).
    const w = Math.round((((((lon + 180) % 360) + 360) % 360) - 180) * 1e9) / 1e9;
    return Object.is(w, -0) ? 0 : w;
}

/** Validated coordinates; throws RangeError for anything that is not a real position. */
export function validateCoordinates(latitude, longitude) {
    const lat = typeof latitude === "string" ? Number(latitude.trim() || NaN) : latitude;
    const lon = typeof longitude === "string" ? Number(longitude.trim() || NaN) : longitude;
    if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) {
        throw new RangeError("Latitude and longitude must be numbers");
    }
    if (lat < -90 || lat > 90) throw new RangeError(`Latitude ${lat} is outside −90…90`);
    return { latitude: lat, longitude: wrapLongitude(lon) };
}

/** Rounds to 6 decimals (≈0.1 m), the precision GeoNames and the map use. */
const round6 = (x) => Math.round(x * 1e6) / 1e6;

const DMS = /^\s*([+-]?\d+(?:\.\d+)?)\s*(?:°|º|d|\s)?\s*(?:(\d+(?:\.\d+)?)\s*(?:'|′|m|\s)\s*)?(?:(\d+(?:\.\d+)?)\s*(?:"|″|''|s)?\s*)?([NSEW])?\s*$/i;

/** One angle: "-37.8136", "37.8136 S", "37°48′49″S", "37 48 49 S". Returns [degrees, hemisphere letter or ""]. */
function parseAngle(text) {
    const m = DMS.exec(text);
    if (!m) return null;
    const [, d, min, sec, hemi = ""] = m;
    if ((min != null || sec != null) && /\./.test(d)) return null; // decimal degrees can't also have minutes
    if (Number(min ?? 0) >= 60 || Number(sec ?? 0) >= 60) return null;
    let v = Math.abs(Number(d)) + Number(min ?? 0) / 60 + Number(sec ?? 0) / 3600;
    const negative = d.trim().startsWith("-") || /[SW]/i.test(hemi);
    if (negative) v = -v;
    return [v, hemi.toUpperCase()];
}

/**
 * Coordinates typed as text, or null if the text isn't a coordinate pair.
 * Accepts "lat, lon" in decimal degrees ("-37.8136, 144.9631"), with hemispheres ("37.8136 S 144.9631 E",
 * either order when lettered) or in degrees, minutes and seconds ("37°48′49″S 144°57′47″E").
 */
export function parseCoordinates(text) {
    if (typeof text !== "string") return null;
    const t = text.trim();
    if (!/\d/.test(t)) return null;
    // Split into two angles: on a comma/semicolon, else after a hemisphere letter, else on whitespace between two plain numbers.
    let parts = t.split(/\s*[,;]\s*/);
    if (parts.length !== 2) {
        const m = /^(.*?[NSEW])\s*(.+)$/i.exec(t);
        parts = m ? [m[1], m[2]] : t.split(/\s+/);
    }
    if (parts.length !== 2) return null;
    const a = parseAngle(parts[0]);
    const b = parseAngle(parts[1]);
    if (!a || !b) return null;
    let [lat, lon] = [a, b];
    if ("EW".includes(a[1]) && a[1] && "NS".includes(b[1]) && b[1]) [lat, lon] = [b, a];
    if ((lat[1] && !"NS".includes(lat[1])) || (lon[1] && !"EW".includes(lon[1]))) return null;
    if (Math.abs(lon[0]) > 180) return null;
    try {
        const c = validateCoordinates(lat[0], lon[0]);
        return { latitude: round6(c.latitude), longitude: round6(c.longitude) };
    } catch {
        return null;
    }
}

/** "37.8136° S, 144.9631° E". */
export function formatCoordinates({ latitude, longitude }, digits = 4) {
    const f = (v, pos, neg) => `${Math.abs(v).toFixed(digits)}° ${v < 0 ? neg : pos}`;
    return `${f(latitude, "N", "S")}, ${f(longitude, "E", "W")}`;
}

/** "Richmond, Victoria, Australia": name, then region and country where they differ from it. */
export function locationLabel(loc) {
    if (!loc) return "";
    const parts = [loc.name];
    for (const p of [loc.admin1, loc.country]) if (p && !parts.includes(p)) parts.push(p);
    return parts.filter(Boolean).join(", ");
}

/** A complete, validated Location from a search result, a stored site or a partial object. */
export function makeLocation(input) {
    const { latitude, longitude } = validateCoordinates(input?.latitude, input?.longitude);
    const loc = { name: "", source: "manual", ...Object.fromEntries(FIELDS.map((k) => [k, null])) };
    for (const k of FIELDS) if (input[k] !== undefined && input[k] !== "") loc[k] = input[k];
    loc.latitude = round6(latitude);
    loc.longitude = round6(longitude);
    loc.name = String(input.name ?? "").trim() || formatCoordinates(loc);
    loc.source = ["geonames", "map", "manual"].includes(input.source) ? input.source : loc.geonameId != null ? "geonames" : "manual";
    if (loc.elevation != null) {
        loc.elevation = Number(loc.elevation);
        if (!Number.isFinite(loc.elevation)) loc.elevation = loc.elevationSource = null;
    }
    if (loc.elevation == null) loc.elevationSource = null;
    if (loc.geonameId != null && loc.id == null) loc.id = `geonames:${loc.geonameId}`;
    loc.label = locationLabel(loc);
    return loc;
}

/**
 * A location the user placed (a map pin or typed coordinates). With `near`, the nearest
 * GeoNames place, it takes that place's country and regions and is named after it.
 */
export function customLocation(latitude, longitude, { source = "map", near = null, name = null } = {}) {
    const base = { latitude, longitude, source, elevation: null };
    if (near) {
        Object.assign(base, {
            name: name ?? near.name,
            countryCode: near.countryCode,
            country: near.country,
            admin1: near.admin1,
            admin1Code: near.admin1Code,
            admin2: near.admin2,
            timezone: near.timezone,
            near: { name: near.name, geonameId: near.geonameId, distanceKm: near.distanceKm ?? null },
        });
    } else if (name) base.name = name;
    return makeLocation(base);
}

// ---------- the project's site ----------

/** Fields of `project.site` the location lives in. `place` holds everything except name and coordinates. */
export const SITE_LOCATION_KEYS = ["name", "latitude", "longitude", "elevation", "place"];

/** The site's Location, or null for a project that never had one set (the 45° N, 0° default). */
export function siteLocation(site) {
    if (!site || site.latitude == null || site.longitude == null) return null;
    try {
        return makeLocation({ ...(site.place ?? {}), name: site.name, latitude: site.latitude, longitude: site.longitude, elevation: site.elevation ?? null });
    } catch {
        return null;
    }
}

/** Writes a Location into `project.site` (name, latitude, longitude, elevation, place). Returns the site. */
export function applyLocationToSite(site, loc) {
    const l = makeLocation(loc);
    site.name = l.name;
    site.latitude = l.latitude;
    site.longitude = l.longitude;
    site.elevation = l.elevation;
    const place = {};
    for (const k of [...FIELDS, "source"]) if (k !== "elevation" && l[k] != null) place[k] = l[k];
    site.place = place;
    return site;
}
