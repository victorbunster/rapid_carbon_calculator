// Interactive map of one location: MapLibre GL JS (vendor/maplibre/) over the self-hosted
// Natural Earth layers (data/geo/map/). No tile service; every request stays on this server.
//
//   const map = await createLocationMap(element, { onPick: ({ latitude, longitude }) => … });
//   map.setLocation(location);   // marker + fly there; null clears
//   map.destroy();

import { wrapLongitude as wrap } from "./location.js";
import { naturalEarthStyle } from "./mapStyle.js";

const CSS_URL = new URL("../../vendor/maplibre/maplibre-gl.css", import.meta.url).href;
const DATA_URL = new URL("../../data/geo/map/", import.meta.url).href;

const PLACE_ZOOM = 10; // a picked town or suburb
const WORLD = { center: [10, 20], zoom: 0.6 };

let cssLoaded = null;
function loadCss() {
    cssLoaded ??= new Promise((resolve) => {
        const link = Object.assign(document.createElement("link"), { rel: "stylesheet", href: CSS_URL });
        link.onload = link.onerror = resolve;
        document.head.append(link);
    });
    return cssLoaded;
}

/**
 * @param {HTMLElement} container
 * @param {Object} [options]
 * @param {(c: {latitude: number, longitude: number}) => void} [options.onPick]  click on the map, or marker dragged
 * @param {import("./location.js").Location|null} [options.location]  initial location
 * @param {{center: number[], zoom: number}|null} [options.home]  starting view with no location (default: the world)
 * @param {string} [options.dataUrl]   absolute URL of data/geo/map/
 * @param {Object} [options.maplibre]  the MapLibre module (default: the vendored one)
 */
export async function createLocationMap(container, { onPick = () => {}, location = null, home = null, dataUrl = DATA_URL, maplibre = null } = {}) {
    const [ml] = await Promise.all([maplibre ?? import("maplibre-gl"), loadCss()]);
    const view = location ? { center: [location.longitude, location.latitude], zoom: PLACE_ZOOM } : (home ?? WORLD);
    const map = new ml.Map({
        container,
        style: naturalEarthStyle(dataUrl),
        ...view,
        maxZoom: 12,
        minZoom: 0,
        attributionControl: { compact: true },
        dragRotate: false,
        pitchWithRotate: false,
        renderWorldCopies: true,
        cooperativeGestures: false,
    });
    map.touchZoomRotate.disableRotation();
    map.keyboard.disableRotation();
    map.addControl(new ml.NavigationControl({ showCompass: false }), "top-right");

    const marker = new ml.Marker({ color: "#1f6feb", draggable: true });
    marker.on("dragend", () => {
        const { lat, lng } = marker.getLngLat();
        onPick({ latitude: lat, longitude: wrap(lng) });
    });
    map.on("click", (e) => onPick({ latitude: e.lngLat.lat, longitude: wrap(e.lngLat.lng) }));
    map.getCanvas().style.cursor = "crosshair";

    const loaded = new Promise((resolve, reject) => {
        map.once("load", resolve);
        map.once("error", (e) => reject(e.error ?? e));
    });

    const ctl = {
        map,
        loaded,
        /** Moves the marker to `loc` and the view to it; null removes the marker. */
        setLocation(loc, { animate = true } = {}) {
            if (!loc) {
                marker.remove();
                return;
            }
            const lngLat = [loc.longitude, loc.latitude];
            marker.setLngLat(lngLat).addTo(map);
            const zoom = Math.max(map.getZoom(), loc.source === "geonames" ? PLACE_ZOOM : map.getZoom());
            if (animate) map.flyTo({ center: lngLat, zoom, speed: 1.6, essential: true });
            else map.jumpTo({ center: lngLat, zoom });
        },
        resize: () => map.resize(),
        destroy: () => map.remove(),
    };
    if (location) ctl.setLocation(location, { animate: false });
    return ctl;
}
