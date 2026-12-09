// Picks the place search to use: the app's server (tools/serve.py) when it runs, else the static
// index in data/geo/search/ (e.g. on GitHub Pages). Same interface as either service.

import { createLocationService } from "./locationService.js";
import { createStaticLocationService } from "./staticSearch.js";

export function createAutoLocationService({ server = createLocationService(), local = createStaticLocationService() } = {}) {
    let chosen = null;
    const pick = () =>
        (chosen ??= (async () => {
            const s = await server.status();
            if (s.available) return { service: server, status: { ...s, mode: "server" } };
            const l = await local.status();
            if (l.available) return { service: local, status: l };
            return {
                service: server,
                status: {
                    available: false,
                    message: "Place search needs the app's server (python tools/serve.py) or a static index (python tools/geodata.py build --only static)",
                },
            };
        })());
    const call = (method) => async (...args) => (await pick()).service[method](...args);
    return {
        /** The chosen service's status, with `mode`: "server" or "static". */
        status: async () => (await pick()).status,
        search: call("search"),
        get: call("get"),
        nearest: call("nearest"),
    };
}
