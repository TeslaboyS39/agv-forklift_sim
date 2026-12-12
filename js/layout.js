// Layout gudang dari parameter.
// Jalan silang di kedua ujung X, lalu sepanjang Z: jalan | baris | baris | jalan | ...
// Palet diletakkan dengan sisi panjang searah Z sehingga garpu masuk dari jalan.
// Slot yang dicat sebagai zona (cfg.zones) mendapat kode zona, lihat zones.js.
// Tiap baris punya `face`: -1 bila jalan aksesnya di sisi -Z, +1 bila di sisi +Z.
import { rowLabel } from './address.js';
import { applyZones } from './zones.js';
import { applyRacks } from './rack.js';

export function computeLayout(c) {
    const pw = c.pathWidth, d = c.paletteLength, w = c.paletteWidth, g = c.boxGap;
    const AL = c.areaLength, AW = c.areaWidth;
    const x0 = -AL / 2 + pw, x1 = AL / 2 - pw;
    const pitch = w + g;
    const nx = x1 > x0 ? Math.floor((x1 - x0 + g) / pitch) : 0;
    const aisles = [
        { x0: -AL / 2, x1: x0, z0: -AW / 2, z1: AW / 2, dir: 'z' },
        { x0: x1, x1: AL / 2, z0: -AW / 2, z1: AW / 2, dir: 'z' },
    ];
    const rows = [];
    let z = -AW / 2;
    const zEnd = AW / 2 + 1e-9;
    if (nx > 0) {
        aisles.push({ x0, x1, z0: z, z1: z + pw, dir: 'x' });
        z += pw;
        for (;;) {
            if (z + 2 * d + g + pw <= zEnd) {          // sepasang baris (back-to-back) + jalan
                rows.push({ z: z + d / 2, face: -1 }, { z: z + d + g + d / 2, face: 1 });
                z += 2 * d + g;
                aisles.push({ x0, x1, z0: z, z1: z + pw, dir: 'x' });
                z += pw;
            } else if (z + d <= zEnd) {                // sisa ruang: satu baris terakhir
                rows.push({ z: z + d / 2, face: -1 });
                break;
            } else break;
        }
    }
    const slots = [];
    const sx = (x0 + x1) / 2 - (nx * pitch - g) / 2 + w / 2;
    const digits = Math.max(2, String(nx).length);
    rows.forEach((r, ri) => {
        r.label = rowLabel(ri);
        for (let i = 0; i < nx; i++) {
            slots.push({
                x: sx + i * pitch, z: r.z, row: ri, bay: i, face: r.face,
                index: slots.length, id: `${r.label}-${String(i + 1).padStart(digits, '0')}`,
            });
        }
    });
    return applyRacks(applyZones({ aisles, slots, rows, nx, sx, pitch, x0, x1 }, c.zones), c);
}
