// Internal partitions: walls inside the building, counted by area for their embodied carbon
// (and life cycle replacements), not part of the thermal envelope.
//
//   area = density (m of partition per m² of floor) × floor area × partition height
//   partition height = floor-to-floor height − SLAB_ZONE
//
// by use, storey by storey. A building can override the density for all its uses, or give an
// explicit length of partition per storey instead.

/**
 * Default densities, m of partition per m² of floor area, by use. ASSUMPTIONS: no published
 * table by use was found that the app could cite. Each comes from a typical room size: in a
 * grid of rooms of width a, every wall is shared by two rooms, so the length per floor area is
 * about 2 ÷ a, adjusted for corridors and open areas as noted. For comparison, a Carbon
 * Leadership Forum discussion of office fit-outs reports partitions equivalent to a 21 ft
 * (6.4 m) grid, i.e. about 0.3 m/m² by the same rule (community.carbonleadershipforum.org,
 * "Team Carbon Advisor, KL&A"). Replace them with the project's own.
 */
export const PARTITION_DENSITY = {
    residential: { value: 0.5, note: "Rooms about 3.5–4 m wide (2 ÷ 3.75 ≈ 0.53), less a little for open living areas" },
    office: { value: 0.2, note: "Open plan with cores and meeting rooms; cellular offices on a 6.4 m grid reach about 0.3" },
    retail: { value: 0.1, note: "Large sales floors; back-of-house rooms and tenancy walls only" },
    hotel: { value: 0.45, note: "Guest rooms about 4 × 8 m with a bathroom, plus corridor walls" },
    education: { value: 0.3, note: "Classrooms about 8 × 8 m (2 ÷ 8 = 0.25), plus corridors, stores and toilets" },
    parking: { value: 0.02, note: "Stair, lift and plant enclosures only" },
};

/** Depth of slab and ceiling zone above a partition, m (an assumption): partitions run floor to ceiling. */
export const SLAB_ZONE = 0.3;

const positive = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v));

/** A building's partition settings: an override density (m/m², all uses) or a length per storey (m); null for the defaults. */
export const normalisePartitions = (p = {}) => ({ density: positive(p?.density), length: positive(p?.length) });

/**
 * Partition area of a building from its storeys, [{ use, floorArea, floors, f2f }].
 * Returns { area, length (m in all), height by storey group, rows by storey group, source }.
 */
export function partitionArea(settings, storeys) {
    const s = normalisePartitions(settings);
    const rows = storeys.map((st) => {
        const height = Math.max(0, st.f2f - SLAB_ZONE);
        const density = s.density ?? PARTITION_DENSITY[st.use]?.value ?? 0;
        const perStorey = s.length != null ? s.length : density * st.floorArea;
        return { use: st.use, floors: st.floors, height, density: s.length != null ? (st.floorArea ? s.length / st.floorArea : 0) : density, length: perStorey * st.floors, area: perStorey * st.floors * height };
    });
    return {
        area: rows.reduce((t, r) => t + r.area, 0),
        length: rows.reduce((t, r) => t + r.length, 0),
        rows,
        source: s.length != null ? "length" : s.density != null ? "density" : "defaults",
    };
}
