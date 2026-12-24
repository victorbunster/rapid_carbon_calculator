// A project with every field's default filled in: projects saved by earlier versions (and the
// example project) open unchanged, and Reset gives the defaults. Only inputs are saved, plus two
// caches: the site's climate summary and each design option's results (options.js).

import { DEFAULT_SITE, newBuilding } from "./massing.js";
import { DEFAULT_THERMAL } from "./thermal.js";
import { normaliseGains } from "./gains.js";
import { normaliseEnergy } from "./operational.js";
import { normaliseLifecycle } from "./lifecycle.js";
import { normaliseOptions, snapshot } from "./options.js";

/** `p`: a parsed project with at least a buildings array. */
export function normaliseProject(p) {
    return {
        version: 1,
        site: { ...DEFAULT_SITE, ...p.site },
        thermal: { ...DEFAULT_THERMAL, ...p.thermal, ...normaliseGains(p.thermal) },
        // Headline and emission factor overrides (operational.js); a factor not overridden follows the site's location.
        energy: normaliseEnergy(p.energy),
        // Whole-life carbon: study period, modules counted, site activities (lifecycle.js).
        lifecycle: normaliseLifecycle(p.lifecycle),
        buildings: p.buildings.map((b) => newBuilding(b)),
        // Design options (options.js), each with its own buildings and settings; none in older projects.
        ...normaliseOptions(p, (d) => snapshot(normaliseProject({ site: p.site, buildings: [], ...d }))),
    };
}
