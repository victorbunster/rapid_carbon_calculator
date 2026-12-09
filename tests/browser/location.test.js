// Coordinate handling and the Location model (src/location/location.js).

import { applyLocationToSite, customLocation, formatCoordinates, locationLabel, makeLocation, parseCoordinates, siteLocation, validateCoordinates, wrapLongitude } from "../../src/location/location.js";
import { assert, describe, test } from "./harness.js";

const MELBOURNE = {
    id: "geonames:2158177", geonameId: 2158177, name: "Melbourne", asciiName: "Melbourne", countryCode: "AU", country: "Australia",
    admin1Code: "07", admin1: "Victoria", admin2: "Melbourne", latitude: -37.814, longitude: 144.96332, elevation: 25,
    elevationSource: "dem", population: 5435590, featureCode: "PPLA", timezone: "Australia/Melbourne", label: "Melbourne, Victoria, Australia", source: "geonames",
};

describe("coordinates", () => {
    test("wrapLongitude keeps values in [-180, 180) without float noise", () => {
        assert.equal(wrapLongitude(144.96), 144.96);
        assert.equal(wrapLongitude(144.96 - 360), 144.96);
        assert.equal(wrapLongitude(504.96), 144.96);
        assert.equal(wrapLongitude(180), -180);
        assert.equal(wrapLongitude(-180), -180);
        assert.equal(wrapLongitude(190), -170);
        assert.equal(wrapLongitude(-0), 0);
    });

    test("validateCoordinates accepts numbers and numeric strings", () => {
        assert.deepEqual(validateCoordinates(-37.8, 144.9), { latitude: -37.8, longitude: 144.9 });
        assert.deepEqual(validateCoordinates(" -37.8 ", "144.9"), { latitude: -37.8, longitude: 144.9 });
        assert.deepEqual(validateCoordinates(90, 200), { latitude: 90, longitude: -160 });
    });

    test("validateCoordinates rejects impossible positions", () => {
        for (const [lat, lon] of [[91, 0], [-90.5, 0], [NaN, 0], [0, Infinity], ["", 0], [null, 0], [undefined, 0], ["abc", 1], [{}, 1]]) {
            assert.throws(() => validateCoordinates(lat, lon), RangeError, `${lat}, ${lon}`);
        }
    });

    test("parseCoordinates reads decimal degrees", () => {
        assert.deepEqual(parseCoordinates("-37.8136, 144.9631"), { latitude: -37.8136, longitude: 144.9631 });
        assert.deepEqual(parseCoordinates("-37.8136 144.9631"), { latitude: -37.8136, longitude: 144.9631 });
        assert.deepEqual(parseCoordinates("51.5;-0.12"), { latitude: 51.5, longitude: -0.12 });
    });

    test("parseCoordinates reads hemispheres, in either order", () => {
        assert.deepEqual(parseCoordinates("37.8136 S, 144.9631 E"), { latitude: -37.8136, longitude: 144.9631 });
        assert.deepEqual(parseCoordinates("37.8136S 144.9631E"), { latitude: -37.8136, longitude: 144.9631 });
        assert.deepEqual(parseCoordinates("144.9631 E, 37.8136 S"), { latitude: -37.8136, longitude: 144.9631 });
        assert.deepEqual(parseCoordinates("40.7 n 74.0 w"), { latitude: 40.7, longitude: -74 });
    });

    test("parseCoordinates reads degrees, minutes and seconds", () => {
        const c = parseCoordinates("37°48′49″S 144°57′47″E");
        assert.close(c.latitude, -(37 + 48 / 60 + 49 / 3600), 1e-6);
        assert.close(c.longitude, 144 + 57 / 60 + 47 / 3600, 1e-6);
        const d = parseCoordinates(`51°30'26"N, 0°7'39"W`);
        assert.close(d.latitude, 51.507222, 1e-6);
        assert.close(d.longitude, -0.1275, 1e-6);
    });

    test("parseCoordinates ignores names and impossible values", () => {
        for (const t of ["Paris", "Route 66", "", "12", "95, 10", "10, 200", "10 N, 20 N", "37°75′S 144°E", "1, 2, 3", null]) {
            assert.equal(parseCoordinates(t), null, String(t));
        }
    });

    test("formatCoordinates", () => {
        assert.equal(formatCoordinates({ latitude: -37.81361, longitude: 144.96332 }), "37.8136° S, 144.9633° E");
        assert.equal(formatCoordinates({ latitude: 40.7, longitude: -74 }, 1), "40.7° N, 74.0° W");
    });
});

describe("Location", () => {
    test("makeLocation keeps a search result as it is", () => {
        const l = makeLocation(MELBOURNE);
        for (const k of Object.keys(MELBOURNE)) assert.deepEqual(l[k], MELBOURNE[k], k);
        assert.equal(l.near, null);
    });

    test("makeLocation fills a partial location", () => {
        const l = makeLocation({ latitude: "-37.1234567", longitude: 504.5 });
        assert.equal(l.latitude, -37.123457);
        assert.equal(l.longitude, 144.5);
        assert.equal(l.name, "37.1235° S, 144.5000° E");
        assert.equal(l.source, "manual");
        assert.equal(l.id, null);
        assert.equal(l.elevation, null);
        assert.equal(l.label, l.name);
    });

    test("makeLocation drops an elevation source without an elevation", () => {
        const l = makeLocation({ latitude: 0, longitude: 0, elevation: "abc", elevationSource: "dem" });
        assert.equal(l.elevation, null);
        assert.equal(l.elevationSource, null);
        assert.equal(makeLocation({ latitude: 0, longitude: 0, elevation: "12" }).elevation, 12);
        assert.equal(makeLocation({ latitude: 0, longitude: 0, elevation: 0, elevationSource: "dem" }).elevation, 0);
    });

    test("makeLocation derives the id and source from a GeoNames id", () => {
        const l = makeLocation({ latitude: 1, longitude: 2, name: "X", geonameId: 42 });
        assert.equal(l.id, "geonames:42");
        assert.equal(l.source, "geonames");
    });

    test("makeLocation rejects bad coordinates", () => {
        assert.throws(() => makeLocation({ name: "Nowhere", latitude: 100, longitude: 0 }), RangeError);
    });

    test("locationLabel skips repeated parts", () => {
        assert.equal(locationLabel({ name: "Moscow", admin1: "Moscow", country: "Russia" }), "Moscow, Russia");
        assert.equal(locationLabel({ name: "Singapore", admin1: null, country: "Singapore" }), "Singapore");
        assert.equal(locationLabel(null), "");
    });

    test("customLocation near a place takes its country and regions, not its elevation", () => {
        const pin = customLocation(-37.84, 144.964, { near: { ...MELBOURNE, distanceKm: 2.9 } });
        assert.equal(pin.source, "map");
        assert.equal(pin.name, "Melbourne");
        assert.equal(pin.countryCode, "AU");
        assert.equal(pin.admin1, "Victoria");
        assert.equal(pin.elevation, null);
        assert.equal(pin.id, null);
        assert.deepEqual(pin.near, { name: "Melbourne", geonameId: 2158177, distanceKm: 2.9 });
        assert.equal(customLocation(10, 20, { near: MELBOURNE, name: "My site" }).name, "My site");
        assert.equal(customLocation(10, 20).name, "10.0000° N, 20.0000° E");
    });
});

describe("site", () => {
    test("applyLocationToSite and siteLocation round-trip", () => {
        const site = { name: "", latitude: 45, longitude: 0, north: 12, width: 60, depth: 40 };
        applyLocationToSite(site, MELBOURNE);
        assert.equal(site.name, "Melbourne");
        assert.equal(site.latitude, -37.814);
        assert.equal(site.elevation, 25);
        assert.equal(site.place.geonameId, 2158177);
        assert.equal(site.place.elevation, undefined, "elevation lives on the site, not in place");
        assert.equal(site.north, 12, "other site fields are kept");
        const back = siteLocation(JSON.parse(JSON.stringify(site)));
        for (const k of ["id", "name", "country", "admin1", "latitude", "longitude", "elevation", "elevationSource", "timezone", "source", "label"]) {
            assert.deepEqual(back[k], MELBOURNE[k], k);
        }
    });

    test("siteLocation of a project saved before the location picker", () => {
        const l = siteLocation({ name: "Melbourne", latitude: -37.8136, longitude: 144.9631, north: 0 });
        assert.equal(l.name, "Melbourne");
        assert.equal(l.source, "manual");
        assert.equal(l.elevation, null);
        assert.equal(siteLocation({ name: "x" }), null);
        assert.equal(siteLocation({ latitude: 200, longitude: 0 }), null);
    });
});
