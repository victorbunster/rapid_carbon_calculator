// Irradiation on tilted planes from monthly horizontal irradiation (src/solar.js), and roof planes
// from a roof mesh (src/roofs.js).

import { roofPlanes, roofSurfaces } from "../../src/roofs.js";
import { AVERAGE_DAYS, beamRatio, declination, diffuseFraction, equatorBearing, extraterrestrialDaily, optimalTilt, planeIrradiation, sunsetHourAngle } from "../../src/solar.js";
import { assert, describe, test } from "./harness.js";

const sum = (a) => a.reduce((s, v) => s + v, 0);

/**
 * PVWatts v8 (NREL / National Laboratory of the Rockies, developer.nlr.gov), queried 24 December
 * 2026 with dataset=intl: monthly plane-of-array irradiation, kWh/m², hourly with the Perez sky.
 * Tilt 0 is the horizontal input; azimuth is the bearing the plane faces.
 */
const PVWATTS = {
    madrid: { lat: 40.45, horizontal: [61.0, 77.9, 137.7, 161.1, 191.6, 214.1, 229.9, 197.5, 134.2, 101.3, 66.6, 44.6], planes: [
        { tilt: 30, azimuth: 180, poa: [94.0, 107.2, 170.2, 171.9, 190.1, 203.5, 224.8, 208.0, 153.3, 132.0, 99.8, 66.3] },
        { tilt: 60, azimuth: 180, poa: [103.5, 111.2, 162.1, 144.0, 146.6, 148.4, 168.7, 170.0, 137.8, 131.4, 108.3, 71.9] },
        { tilt: 30, azimuth: 90, poa: [57.0, 71.1, 124.6, 149.8, 172.7, 195.1, 209.8, 180.8, 120.2, 92.5, 61.5, 39.3] },
    ] },
    melbourne: { lat: -37.67, horizontal: [214.7, 172.5, 153.0, 103.3, 63.1, 54.7, 61.9, 85.8, 110.9, 165.7, 177.6, 196.5], planes: [
        { tilt: 30, azimuth: 0, poa: [203.2, 177.6, 176.4, 135.9, 89.1, 85.3, 89.5, 114.7, 130.4, 175.1, 171.6, 182.7] },
        { tilt: 60, azimuth: 0, poa: [148.2, 142.8, 158.6, 135.9, 94.0, 95.0, 96.0, 116.9, 120.2, 145.0, 128.7, 131.0] },
    ] },
    oslo: { lat: 59.9, horizontal: [9.1, 20.9, 57.5, 93.1, 150.9, 161.4, 155.0, 115.2, 66.3, 34.2, 10.8, 4.8], planes: [
        { tilt: 30, azimuth: 180, poa: [17.0, 32.1, 79.0, 109.8, 165.2, 169.0, 165.3, 131.1, 79.6, 48.1, 17.8, 8.4] },
    ] },
};

describe("solar geometry", () => {
    test("declination on the average days matches Duffie and Beckman Table 1.6.1", () => {
        const table = [-20.9, -13.0, -2.4, 9.4, 18.8, 23.1, 21.2, 13.5, 2.2, -9.6, -18.9, -23.0];
        AVERAGE_DAYS.forEach((n, m) => assert.close(declination(n), table[m], 0.15, `month ${m + 1}`));
    });

    test("H0 at 43° N on 15 April is 33.8 MJ/m² (Duffie and Beckman Example 1.10.1)", () => {
        assert.close(extraterrestrialDaily(43, 105) * 3.6, 33.8, 0.2);
        assert.close(sunsetHourAngle(43, declination(105)), 98.9, 0.2);
    });

    test("polar night and polar day", () => {
        assert.equal(sunsetHourAngle(80, -20), 0);
        assert.equal(sunsetHourAngle(80, 20), 180);
        assert.equal(extraterrestrialDaily(80, 355), 0);
        assert.equal(beamRatio(80, 355, 45, 180), 0);
    });

    test("diffuse fraction stays in [0, 1] and falls as the sky clears", () => {
        let last = 2;
        for (let kt = 0; kt <= 1.0001; kt += 0.05) {
            const f = diffuseFraction(kt, 70);
            assert.ok(f >= 0 && f <= 1, `KT ${kt}`);
            assert.ok(f <= last + 1e-12, "decreasing");
            last = f;
            assert.ok(diffuseFraction(kt, 100) >= 0 && diffuseFraction(kt, 100) <= 1);
        }
        assert.close(diffuseFraction(0.5, 70), 1.391 - 3.56 * 0.5 + 4.189 * 0.25 - 2.137 * 0.125, 1e-12);
    });

    test("equator-facing means south in the north and north in the south", () => {
        assert.equal(equatorBearing(51.5), 180);
        assert.equal(equatorBearing(-33.9), 0);
    });
});

describe("plane irradiation", () => {
    test("a horizontal plane gets the horizontal irradiation", () => {
        const H = PVWATTS.melbourne.horizontal;
        const r = planeIrradiation(H, PVWATTS.melbourne.lat, 0, 0);
        r.monthly.forEach((v, m) => assert.close(v, H[m], 1e-9));
        assert.close(r.annual, sum(H), 1e-9);
    });

    // Months under 50 kWh/m² are left out of the monthly check: with the sun low (Oslo, October to
    // February) a monthly-mean model can't follow an hourly one, and those months carry little energy.
    test("PVWatts reference planes: within 5 % a year and 10 % a month (months over 50 kWh/m²)", () => {
        for (const [site, s] of Object.entries(PVWATTS)) {
            for (const p of s.planes) {
                const r = planeIrradiation(s.horizontal, s.lat, p.tilt, p.azimuth);
                const ref = sum(p.poa);
                assert.close(r.annual / ref, 1, 0.05, `${site} ${p.tilt}° facing ${p.azimuth}°: ${r.annual.toFixed(0)} vs ${ref.toFixed(0)}`);
                p.poa.forEach((v, m) => {
                    if (v >= 50) assert.close(r.monthly[m] / v, 1, 0.1, `${site} ${p.tilt}°/${p.azimuth}° month ${m + 1}`);
                });
            }
        }
    });

    test("both hemispheres: facing the equator beats facing the pole", () => {
        const mel = PVWATTS.melbourne;
        assert.ok(planeIrradiation(mel.horizontal, mel.lat, 30, 0).annual > planeIrradiation(mel.horizontal, mel.lat, 30, 180).annual);
        const mad = PVWATTS.madrid;
        assert.ok(planeIrradiation(mad.horizontal, mad.lat, 30, 180).annual > planeIrradiation(mad.horizontal, mad.lat, 30, 0).annual);
    });

    test("optimal tilt is near the latitude at mid latitudes", () => {
        const o = optimalTilt(PVWATTS.melbourne.horizontal, PVWATTS.melbourne.lat);
        assert.ok(o.tilt >= 25 && o.tilt <= 38, `tilt ${o.tilt}`);
        assert.ok(o.annual > sum(PVWATTS.melbourne.horizontal));
    });

    test("polar months give finite values, 0 with no light", () => {
        const H = [0, 5, 30, 80, 150, 180, 170, 110, 50, 15, 1, 0];
        for (const lat of [78, -78]) {
            const r = planeIrradiation(lat > 0 ? H : [...H.slice(6), ...H.slice(0, 6)], lat, 45, equatorBearing(lat));
            assert.ok(r.monthly.every(Number.isFinite), `latitude ${lat}`);
            assert.ok(r.monthly.every((v) => v >= 0));
        }
        assert.equal(planeIrradiation(H, 78, 45, 180).monthly[0], 0);
        assert.equal(planeIrradiation(H, 78, 90, 180).monthly[11], 0);
    });
});

describe("roof planes", () => {
    test("a gable roof gives two planes with exact areas, tilts and bearings", () => {
        // Ridge along x at z = 3, eaves at y = ±4, length 10: two 5 × 10 planes at atan(3/4).
        const nS = [0, -0.6, 0.8], nN = [0, 0.6, 0.8];
        const mesh = {
            position: [0, -4, 0, 10, -4, 0, 10, 0, 3, 0, 0, 3, 0, 4, 0, 10, 4, 0, 10, 0, 3, 0, 0, 3],
            normal: [...nS, ...nS, ...nS, ...nS, ...nN, ...nN, ...nN, ...nN],
            index: [0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6],
        };
        const s = roofSurfaces(mesh);
        assert.close(s.sloped, 100, 1e-9);
        assert.equal(s.planes.length, 2);
        const byBearing = Object.fromEntries(s.planes.map((p) => [Math.round(p.bearing), p]));
        for (const b of [0, 180]) {
            assert.close(byBearing[b].area, 50, 1e-9);
            assert.close(byBearing[b].tilt, (Math.atan2(3, 4) * 180) / Math.PI, 1e-9);
        }
    });

    test("a curved roof is grouped into at most eight sectors and a flat part", () => {
        const faces = [];
        for (let b = 0; b < 360; b += 10) {
            for (const t of [10, 30, 50]) {
                const tr = (t * Math.PI) / 180, br = (b * Math.PI) / 180;
                faces.push([1, Math.sin(tr) * Math.sin(br), Math.sin(tr) * Math.cos(br), Math.cos(tr)]);
            }
        }
        faces.push([5, 0, 0, 1]);
        const planes = roofPlanes(faces);
        assert.ok(planes.length <= 9);
        assert.close(sum(planes.map((p) => p.area)), 113, 1e-9);
        assert.equal(planes.find((p) => p.tilt === 0).area, 5);
    });
});
