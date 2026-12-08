// Geometri 2D di bidang XZ: OBB (oriented bounding box) dan transformasi pose.
// Konvensi: rotation.y = yaw; arah depan lokal +X = (cos yaw, -sin yaw) di dunia,
// arah kanan lokal +Z = (sin yaw, cos yaw).
import { EPS } from './constants.js';

export function obb(cx, cz, hx, hz, yaw) {
    return { cx, cz, hx, hz, c: Math.cos(yaw), s: Math.sin(yaw), r: Math.hypot(hx, hz) };
}

// Titik lokal (lx, lz) pada pose (x, z, yaw) -> koordinat dunia.
export function toWorld(x, z, yaw, lx, lz) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    return [x + lx * c + lz * s, z - lx * s + lz * c];
}

// Separating Axis Theorem. Bersentuhan (jarak < eps) tidak dihitung overlap.
export function obbOverlap(a, b, eps = EPS) {
    const dx = b.cx - a.cx, dz = b.cz - a.cz;
    if (dx * dx + dz * dz >= (a.r + b.r) * (a.r + b.r)) return false;
    const axes = [[a.c, -a.s], [a.s, a.c], [b.c, -b.s], [b.s, b.c]];
    for (const [ax, az] of axes) {
        const ra = a.hx * Math.abs(a.c * ax - a.s * az) + a.hz * Math.abs(a.s * ax + a.c * az);
        const rb = b.hx * Math.abs(b.c * ax - b.s * az) + b.hz * Math.abs(b.s * ax + b.c * az);
        if (Math.abs(dx * ax + dz * az) >= ra + rb - eps) return false;
    }
    return true;
}

export function pointInObb(o, x, z) {
    const dx = x - o.cx, dz = z - o.cz;
    const lx = dx * o.c - dz * o.s, lz = dx * o.s + dz * o.c;
    return Math.abs(lx) <= o.hx + EPS && Math.abs(lz) <= o.hz + EPS;
}

// Selisih sudut terkecil modulo period (default PI: arah bolak-balik dianggap sama).
export function angleDiffMod(a, b, period = Math.PI) {
    const d = (((a - b) % period) + period) % period;
    return Math.min(d, period - d);
}
