// Charging station (fungsi murni, tanpa Three.js / DOM).
// Satu charger = pile yang menempel di dinding gudang + tempat parkir AGV sejajar dinding di depannya
// (kontak cas di sisi AGV). Disimpan sebagai { wall, t }: wall 'N' (z = -AW/2), 'S' (z = +AW/2),
// 'W' (x = -AL/2), 'E' (x = +AL/2); t = posisi sepanjang dinding (x untuk N/S, z untuk W/E) dalam meter.
// Charger valid bila pile dan seluruh area parkir berada di jalan (aisle / jalan silang), bukan di slot.
import { MAST_T } from './constants.js';
import { obb, toWorld, obbOverlap } from './geometry.js';

export const PILE = { width: 0.6, depth: 0.25, height: 1.4 };
export const PARK_GAP = 0.2;     // jarak sisi AGV ke muka pile (m); planner butuh > margin aman
export const MAX_CHARGERS = 8;

const WALLS = {
    N: { n: [0, 1] }, S: { n: [0, -1] }, W: { n: [1, 0] }, E: { n: [-1, 0] },
};

// Bawaan: satu charger di tengah dinding barat (jalan silang kiri).
export const defaultChargers = () => [{ wall: 'W', t: 0 }];

// Geometri turunan: pusat pile, OBB pile, pose parkir AGV { x, z, yaw }, sudut area parkir.
export function chargerGeom(c, d) {
    const [nx, nz] = WALLS[c.wall].n;
    const tx = -nz, tz = nx;                     // arah hadap AGV saat parkir (sejajar dinding)
    const wx = c.wall === 'W' ? -d.AL / 2 : c.wall === 'E' ? d.AL / 2 : c.t;
    const wz = c.wall === 'N' ? -d.AW / 2 : c.wall === 'S' ? d.AW / 2 : c.t;
    const yawT = Math.atan2(-tz, tx);            // yaw dengan depan = arah tangen
    const pile = { x: wx + nx * PILE.depth / 2, z: wz + nz * PILE.depth / 2 };
    pile.o = obb(pile.x, pile.z, PILE.width / 2, PILE.depth / 2, yawT);
    const off = PILE.depth + PARK_GAP + d.W / 2;
    const park = { x: wx + nx * off, z: wz + nz * off, yaw: yawT };
    const front = d.L / 2 + MAST_T + d.forkLen;
    const corners = [[-d.L / 2, -d.W / 2], [front, -d.W / 2], [front, d.W / 2], [-d.L / 2, d.W / 2]]
        .map(([lx, lz]) => toWorld(park.x, park.z, park.yaw, lx, lz));
    const [cx, cz] = toWorld(park.x, park.z, park.yaw, (front - d.L / 2) / 2, 0);
    const area = obb(cx, cz, (front + d.L / 2) / 2, d.W / 2, park.yaw);   // area parkir (bodi + garpu)
    return { pile, park, corners, area, normal: [nx, nz] };
}

// Titik sampel area parkir + pile (untuk uji "di dalam jalan").
function samplePoints(g, d) {
    const pts = [];
    const front = d.L / 2 + MAST_T + d.forkLen;
    for (let lx = -d.L / 2; lx <= front + 1e-9; lx += 0.25) {
        for (const lz of [-d.W / 2, 0, d.W / 2]) pts.push(toWorld(g.park.x, g.park.z, g.park.yaw, lx, lz));
    }
    pts.push(toWorld(g.park.x, g.park.z, g.park.yaw, front, -d.W / 2), toWorld(g.park.x, g.park.z, g.park.yaw, front, d.W / 2));
    const o = g.pile.o;
    for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) pts.push([o.cx + sx * o.hx * o.c + sz * o.hz * o.s, o.cz - sx * o.hx * o.s + sz * o.hz * o.c]);
    return pts;
}

const inAisles = (layout, x, z, eps = 1e-6) => layout.aisles.some((a) => x >= a.x0 - eps && x <= a.x1 + eps && z >= a.z0 - eps && z <= a.z1 + eps);

// null bila valid, selain itu alasan: 'aisle' (keluar jalan / masuk slot), 'nogo' (di area no-go)
// atau 'overlap' (bertumpuk charger lain).
export function chargerProblem(c, d, layout, others = []) {
    const g = chargerGeom(c, d);
    const pts = samplePoints(g, d);
    if (!pts.every(([x, z]) => inAisles(layout, x, z, 0.01))) return 'aisle';
    if ((layout.noGo || []).some((r) => pts.some(([x, z]) => x > r.x0 - 0.1 && x < r.x1 + 0.1 && z > r.z0 - 0.1 && z < r.z1 + 0.1))) return 'nogo';
    for (const o of others) {
        if (o === c) continue;
        const h = chargerGeom(o, d);
        if (obbOverlap(g.area, h.area, -0.3) || obbOverlap(g.pile.o, h.area, -0.1) || obbOverlap(h.pile.o, g.area, -0.1)) return 'overlap';
    }
    return null;
}

// Geser charger sepanjang dindingnya ke posisi valid terdekat (maks. range m), atau null bila tidak ada.
export function nearestValid(c, d, layout, others = [], range = 3) {
    for (let k = 0; k <= range * 10; k++) {
        for (const sg of k ? [1, -1] : [1]) {
            const cand = { wall: c.wall, t: Math.round((c.t + sg * k * 0.1) * 10) / 10 };
            if (!chargerProblem(cand, d, layout, [...others, cand])) return cand;
        }
    }
    return null;
}

// Klik di peta -> charger di dinding terdekat (posisi sepanjang dinding dijepit ke dalam area), atau null bila jauh dari dinding.
export function snapToWall(x, z, d, maxDist = 2.5) {
    const cand = [
        { wall: 'N', dist: z + d.AW / 2, t: x, lim: d.AL / 2 },
        { wall: 'S', dist: d.AW / 2 - z, t: x, lim: d.AL / 2 },
        { wall: 'W', dist: x + d.AL / 2, t: z, lim: d.AW / 2 },
        { wall: 'E', dist: d.AL / 2 - x, t: z, lim: d.AW / 2 },
    ].sort((a, b) => a.dist - b.dist)[0];
    if (cand.dist > maxDist || cand.dist < -0.5) return null;
    const t = Math.max(-cand.lim, Math.min(cand.lim, Math.round(cand.t * 10) / 10));
    return { wall: cand.wall, t };
}
