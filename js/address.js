// Sistem alamat gudang: Baris-Bay-Level, misalnya "B-07-2".
// Baris diberi huruf (A, B, ..., Z, AA, ...) dari sisi -Z ke +Z, bay bernomor dari sisi -X,
// level dihitung dari lantai (1 = palet paling bawah). Di baris rak, level mengikuti pitch beam (rack.js).
import { levelPitch } from './rack.js';

export function rowLabel(i) {
    let s = '';
    for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    return s;
}

// Slot yang memuat titik (x, z), atau null bila titik di luar semua slot.
export function slotAt(S, x, z) {
    const lay = S.layout, d = S.dim;
    const i = Math.round((x - lay.sx) / lay.pitch);
    if (i < 0 || i >= lay.nx) return null;
    for (let r = 0; r < lay.rows.length; r++) {
        const s = lay.grid[r * lay.nx + i];
        if (s && Math.abs(x - s.x) <= d.pw / 2 && Math.abs(z - s.z) <= d.pd / 2) return s;
    }
    return null;
}

// Level dari tinggi dasar palet; slot menentukan pitch (rak vs tumpukan lantai).
export const levelOf = (S, bottom, slot) => Math.round(bottom / levelPitch(S, slot)) + 1;

// Alamat lengkap posisi (x, z, tinggi dasar), atau null bila di luar slot.
export function addressAt(S, x, z, bottom) {
    const s = slotAt(S, x, z);
    return s ? `${s.id}-${levelOf(S, bottom, s)}` : null;
}

// Muatan diam di sebuah slot, urut dari bawah.
export function stackAt(S, slot) {
    return S.loads
        .filter((L) => !L.carried && slotAt(S, L.x, L.z) === slot)
        .sort((a, b) => a.bottom - b.bottom);
}

// Level tertinggi yang terisi untuk tiap slot (indeks = slot.index), 0 = kosong.
export function slotLevels(S) {
    const n = new Array(S.layout.slots.length).fill(0);
    for (const L of S.loads) {
        if (L.carried) continue;
        const s = slotAt(S, L.x, L.z);
        if (s) n[s.index] = Math.max(n[s.index], levelOf(S, L.bottom, s));
    }
    return n;
}
