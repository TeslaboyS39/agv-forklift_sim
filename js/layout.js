// Layout gudang dari parameter.
// Jalan silang di kedua ujung X, lalu sepanjang Z: jalan | baris | baris | jalan | ...
// Palet diletakkan dengan sisi panjang searah Z sehingga garpu masuk dari jalan.
// Slot yang dicat sebagai zona (cfg.zones) mendapat kode zona, lihat zones.js.
// Tiap baris punya `face`: -1 bila jalan aksesnya di sisi -Z, +1 bila di sisi +Z.
// Fleksibel: cfg.roads = jalan silang tambahan { c0, c1, r0, r1 } (kolom bay c0..c1, baris r0..r1) yang
// memotong baris menjadi "island"; minimal cutColumns kolom agar selebar jalan. Slot di bawahnya dihapus,
// nomor bay lain tetap (kode sel stabil). cfg.noGo = persegi area kerja
// manusia { x0, z0, x1, z1 } yang tidak boleh dilewati AGV; slot yang tertimpa dihapus. cfg.holes = kode sel
// (Baris-Bay asli, mis. "C-05") yang dihapus dengan alat Storage: lantai kosong yang bisa dilalui, sehingga blok
// storage bisa berbentuk C / U. layout.holes = posisi sel itu (untuk preview).
// layout.grid[row * nx + bay] = slot atau null (untuk slotAt).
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
    // Jalan silang tambahan: hapus m kolom agar celah antar-palet >= lebar jalan
    const cutW = cutColumns(c);
    const roads = normalizeRoads(c.roads, nx, rows.length, cutW);
    const removed = new Set();   // kunci "baris:kolom"
    for (const r of roads) {
        for (let ri = r.r0; ri <= r.r1; ri++) for (let i = r.c0; i <= r.c1; i++) removed.add(`${ri}:${i}`);
        aisles.push({
            x0: sx + (r.c0 - 1) * pitch + w / 2, x1: sx + (r.c1 + 1) * pitch - w / 2,
            z0: rows[r.r0].z - d / 2, z1: rows[r.r1].z + d / 2, dir: 'z', road: r,
        });
    }
    const noGo = normalizeNoGo(c.noGo, AL, AW);
    const blocked = (x, z) => noGo.some((r) => x + w / 2 > r.x0 && x - w / 2 < r.x1 && z + d / 2 > r.z0 && z - d / 2 < r.z1);
    const grid = new Array(rows.length * nx).fill(null);
    const holeSet = new Set(c.holes || []), holes = [];
    rows.forEach((r, ri) => {
        r.label = rowLabel(ri);
        for (let i = 0; i < nx; i++) {
            const x = sx + i * pitch;
            if (removed.has(`${ri}:${i}`) || blocked(x, r.z)) continue;
            const id = `${r.label}-${String(i + 1).padStart(digits, '0')}`;
            if (holeSet.has(id)) { holes.push({ x, z: r.z, id, row: ri, bay: i }); continue; }
            const s = {
                x, z: r.z, row: ri, bay: i, face: r.face,
                index: slots.length, id,
            };
            slots.push(s);
            grid[ri * nx + i] = s;
        }
    });
    return applyRacks(applyZones({ aisles, slots, rows, nx, sx, pitch, x0, x1, grid, roads, cutW, noGo, holes }, c.zones), c);
}

// Jumlah kolom slot yang dihapus untuk satu jalan silang tambahan.
export const cutColumns = (c) => Math.max(1, Math.ceil((c.pathWidth - c.boxGap) / (c.paletteWidth + c.boxGap) - 1e-9));

// Jalan valid: indeks dijepit ke grid, minimal m kolom (dilebarkan ke kanan, lalu ke kiri di ujung).
export function normalizeRoads(roads, nx, nr, m) {
    const out = [];
    if (!nx || !nr) return out;
    for (const q of roads || []) {
        let c0 = Math.max(0, Math.min(Math.round(q.c0), Math.round(q.c1))), c1 = Math.min(nx - 1, Math.max(Math.round(q.c0), Math.round(q.c1)));
        const r0 = Math.max(0, Math.min(q.r0, q.r1)), r1 = Math.min(nr - 1, Math.max(q.r0, q.r1));
        if (c1 - c0 + 1 < m) { c1 = Math.min(nx - 1, c0 + m - 1); c0 = Math.max(0, c1 - m + 1); }
        if (r1 < r0 || c1 < c0) continue;
        out.push({ c0, c1, r0, r1 });
    }
    return out;
}

// Jalan penuh dari baris pertama sampai terakhir di kolom k (dipakai acak layout & uji).
export const fullRoad = (k, m, nr) => ({ c0: k, c1: k + m - 1, r0: 0, r1: nr - 1 });

// Area no-go: dinormalisasi (x0 < x1), dijepit ke dalam gudang, minimal 0.5 m per sisi.
export function normalizeNoGo(list, AL, AW) {
    const out = [];
    for (const r of list || []) {
        const x0 = Math.max(-AL / 2, Math.min(r.x0, r.x1)), x1 = Math.min(AL / 2, Math.max(r.x0, r.x1));
        const z0 = Math.max(-AW / 2, Math.min(r.z0, r.z1)), z1 = Math.min(AW / 2, Math.max(r.z0, r.z1));
        if (x1 - x0 >= 0.5 && z1 - z0 >= 0.5) out.push({ x0, z0, x1, z1 });
    }
    return out;
}
