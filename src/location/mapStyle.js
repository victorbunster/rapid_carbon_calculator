// MapLibre style for the self-hosted Natural Earth layers in data/geo/map/ (built by tools/geodata.py).
// Pure: no DOM, no MapLibre import, so it can be tested and reused on its own.

export const FONT = "Open Sans Regular";
export const ATTRIBUTION = '<a href="https://www.naturalearthdata.com/" target="_blank" rel="noopener">Natural Earth</a> · <a href="https://www.geonames.org/" target="_blank" rel="noopener">GeoNames</a> (CC BY 4.0)';

export const COLORS = {
    water: "#cfe1ef",
    land: "#f6f5f1",
    border: "#a9a39a",
    state: "#cfc9bf",
    coast: "#8eb1cc",
    river: "#a5c6e0",
    place: "#5f6772",
    label: "#3c434b",
    halo: "rgba(255,255,255,0.9)",
};

/** Map layer files and what each holds. */
export const LAYERS = ["countries", "country_labels", "coastline", "lakes", "rivers", "states", "places"];

/**
 * Populated places appear in steps as you zoom in, using Natural Earth's own `min_zoom`
 * (the zoom at which a place is worth showing): [shown from zoom, places with min_zoom up to].
 */
const PLACE_STEPS = [
    [2, 3.5],
    [4, 5],
    [5.5, 6.5],
    [7, 99],
];

/**
 * The style object. `baseUrl` is the absolute URL of data/geo/map/ (MapLibre's worker resolves
 * relative URLs against its own blob: URL, so they must be absolute).
 */
export function naturalEarthStyle(baseUrl) {
    const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    if (!/^[a-z][a-z0-9+.-]*:/i.test(base)) throw new Error(`naturalEarthStyle needs an absolute URL, got ${baseUrl}`);
    const src = (name, attribution) => ({ type: "geojson", data: `${base}${name}.geojson`, ...(attribution ? { attribution } : {}) });
    const text = (size, extra = {}) => ({
        "text-font": [FONT],
        "text-size": size,
        "text-max-width": 8,
        ...extra,
    });
    const textPaint = { "text-color": COLORS.label, "text-halo-color": COLORS.halo, "text-halo-width": 1.2 };

    const layers = [
        { id: "water", type: "background", paint: { "background-color": COLORS.water } },
        { id: "land", type: "fill", source: "countries", paint: { "fill-color": COLORS.land } },
        { id: "lakes", type: "fill", source: "lakes", paint: { "fill-color": COLORS.water } },
        {
            id: "rivers",
            type: "line",
            source: "rivers",
            minzoom: 3,
            paint: { "line-color": COLORS.river, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.5, 8, 1.6] },
        },
        { id: "coastline", type: "line", source: "coastline", paint: { "line-color": COLORS.coast, "line-width": 0.8 } },
        { id: "states", type: "line", source: "states", minzoom: 3, paint: { "line-color": COLORS.state, "line-width": 0.7, "line-dasharray": [3, 2] } },
        { id: "borders", type: "line", source: "countries", paint: { "line-color": COLORS.border, "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.5, 6, 1.2] } },
    ];
    let prev = -1;
    PLACE_STEPS.forEach(([zoom, upTo], i) => {
        const filter = ["all", [">", ["coalesce", ["get", "minzoom"], 99], prev], ["<=", ["coalesce", ["get", "minzoom"], 99], upTo]];
        prev = upTo;
        layers.push(
            { id: `places-dot-${i}`, type: "circle", source: "places", minzoom: zoom, filter, paint: { "circle-radius": ["case", ["==", ["get", "capital"], 1], 3, 2.2], "circle-color": COLORS.place, "circle-stroke-color": "#fff", "circle-stroke-width": 0.8 } },
            {
                id: `places-label-${i}`,
                type: "symbol",
                source: "places",
                minzoom: zoom,
                filter,
                layout: text(["case", ["==", ["get", "capital"], 1], 12, 11], { "text-field": ["get", "name"], "text-anchor": "top", "text-offset": [0, 0.35], "symbol-sort-key": ["get", "rank"] }),
                paint: textPaint,
            },
        );
    });
    layers.push({
        id: "country-labels",
        type: "symbol",
        source: "country_labels",
        maxzoom: 7,
        filter: ["<=", ["coalesce", ["get", "minzoom"], 5], 4],
        layout: text(["interpolate", ["linear"], ["zoom"], 1, 10, 5, 14], { "text-field": ["get", "name"], "text-transform": "uppercase", "text-letter-spacing": 0.08, "symbol-sort-key": ["get", "rank"] }),
        paint: { ...textPaint, "text-color": "#6b7480" },
    });

    return {
        version: 8,
        name: "Natural Earth (self-hosted)",
        glyphs: `${base}fonts/{fontstack}/{range}.pbf`,
        sources: {
            countries: src("countries", ATTRIBUTION),
            country_labels: src("country_labels"),
            coastline: src("coastline"),
            lakes: src("lakes"),
            rivers: src("rivers"),
            states: src("states"),
            places: src("places"),
        },
        layers,
    };
}
