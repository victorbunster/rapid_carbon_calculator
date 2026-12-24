// Where a site may be: the countries the app supports for now.
//
// The embodied carbon factors (data/carbon/, NABERS) are Australian, so sites are limited to
// Australia until factors for other countries are in. To open the whole world again, set
// SUPPORTED_COUNTRIES to null: the place search, map pins and typed coordinates then accept
// anywhere, as before.

/** ISO 3166-1 alpha-2 codes of the countries a site may be in, or null for anywhere. */
export const SUPPORTED_COUNTRIES = ["AU"];

/**
 * Rough boxes around each country (degrees), for map pins and typed coordinates before the nearest
 * place is known. Australia: the mainland, Tasmania and the Torres Strait islands. The box also
 * takes in southern Papua New Guinea and Timor: the nearest-place check rules those out.
 */
export const COUNTRY_BOUNDS = {
    AU: [{ south: -44, north: -9, west: 112.5, east: 154 }],
};

/** Names for the messages. */
const NAMES = { AU: "Australia" };
const ADJECTIVES = { AU: "Australian" };

/** The map's starting view with no site yet: the country, or the world. */
export const HOME_VIEW = { AU: { center: [134, -28], zoom: 2.6 } };

/**
 * The scope the location picker works in, from a list of countries (null: anywhere).
 * Returns null for anywhere, else { countries, contains(lat, lon), accepts(location), note, placeholder, home }.
 */
export function regionScope(countries = SUPPORTED_COUNTRIES) {
    if (!countries?.length) return null;
    const boxes = countries.flatMap((c) => COUNTRY_BOUNDS[c] ?? []);
    const contains = (lat, lon) => boxes.some((b) => lat >= b.south && lat <= b.north && lon >= b.west && lon <= b.east);
    const names = countries.map((c) => NAMES[c] ?? c).join(", ");
    const adjective = countries.length === 1 ? (ADJECTIVES[countries[0]] ?? NAMES[countries[0]] ?? countries[0]) : null;
    return {
        countries,
        contains,
        /** A location is in scope when it is inside a box and, if it knows its country, that country is supported. */
        accepts: (l) => !!l && contains(l.latitude, l.longitude) && (!l.countryCode || countries.includes(l.countryCode)),
        names,
        note: `Sites in ${names} only for now: the embodied carbon factors are ${adjective ?? `for ${names}`}.`,
        placeholder: adjective ? `Search ${/^[AEIOU]/.test(adjective) ? "an" : "a"} ${adjective} city, town or suburb…` : "Search city, town or suburb…",
        home: countries.length === 1 ? (HOME_VIEW[countries[0]] ?? null) : null,
    };
}
