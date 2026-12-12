// Tipe palet (fungsi murni, tanpa Three.js):
//   '2way' = palet stringer: n stringer utuh sepanjang palet (sumbu lokal X = panjang). Garpu hanya bisa
//            masuk dari dua ujung (searah X), di celah antar stringer.
//   '4way' = palet blok: n baris blok melintang (sumbu Z) x 3 kolom blok sepanjang X. Garpu bisa masuk
//            searah X (celah antar baris) maupun dari samping searah Z (celah antar kolom).
// Bukaan (openings) dinyatakan sebagai interval lateral [a, b] pada sumbu tegak lurus arah masuk garpu.
import { clamp } from './utils.js';

export const PALLET_TYPES = ['2way', '4way'];
export const RUNNER_COUNTS = [3, 4, 5];
export const BLOCK_COLS = 3;          // kolom blok sepanjang palet (palet 4-way)
const TINE_CLEAR = 0.01;              // celah minimal garpu ke stringer/blok di tiap sisi (m)

// Lebar stringer/blok dari lebar palet: ~10-14 cm untuk palet 0.8-1.2 m.
export const runnerWidth = (pw, n) => clamp(pw * (n >= 5 ? 0.1 : 0.12), 0.06, 0.15);
export const blockLength = (pd) => clamp(pd * 0.12, 0.08, 0.18);

// Pusat n elemen selebar w yang tersebar rata dari tepi ke tepi rentang `span` (terpusat di 0).
const spread = (span, n, w) => Array.from({ length: n }, (_, i) => -span / 2 + w / 2 + i * (span - w) / (n - 1));

// Interval padat (stringer/blok) dan celah di antaranya, pada satu sumbu.
function axisIntervals(span, n, w) {
    const solids = spread(span, n, w).map((c) => [c - w / 2, c + w / 2]);
    const gaps = [];
    for (let i = 0; i + 1 < solids.length; i++) gaps.push([solids[i][1], solids[i + 1][0]]);
    return { solids, gaps };
}

// Geometri palet dari parameter. along = 'x' (masuk dari ujung) | 'z' (masuk dari samping, hanya 4-way).
export function palletSpec(c) {
    const type = c.palletType === '4way' ? '4way' : '2way';
    const n = RUNNER_COUNTS.includes(c.palletRunners) ? c.palletRunners : 3;
    const rw = runnerWidth(c.paletteWidth, n), bl = blockLength(c.paletteLength);
    const x = axisIntervals(c.paletteWidth, n, rw);                       // masuk searah X: lateral = Z
    const z = type === '4way' ? axisIntervals(c.paletteLength, BLOCK_COLS, bl) : null;   // masuk searah Z: lateral = X
    return { type, n, rw, bl, x, z };
}

// Pilih jarak antar-garpu (pusat ke pusat) yang menaruh kedua garpu di tengah dua celah simetris,
// sedekat mungkin dengan target (setengah lebar palet). null bila tidak ada celah yang muat.
export function pickSpread(gaps, tineW, target) {
    let best = null;
    for (let i = 0; i < gaps.length; i++) {
        const j = gaps.length - 1 - i;
        if (j <= i) break;
        const [a, b] = gaps[j];
        if (b - a < tineW + 2 * TINE_CLEAR) continue;
        const s = a + b;                                       // 2 x pusat celah kanan (simetris dengan kiri)
        if (!best || Math.abs(s - target) < Math.abs(best - target)) best = s;
    }
    return best;
}

// Geser lateral maksimum AGV dari sumbu palet agar kedua garpu (jarak pusat `spread`) tetap di dalam
// celahnya. Negatif bila garpu tidak muat di celah mana pun pada sumbu itu.
export function lateralSlack(gaps, spread, tineW) {
    const c = spread / 2;
    let best = -Infinity;
    for (const [a, b] of gaps) best = Math.max(best, Math.min(c - tineW / 2 - a, b - c - tineW / 2));
    return best;
}

// Apakah garpu selebar tineW yang berpusat di `lat` (lateral, koordinat palet) menabrak stringer/blok.
export function hitsRunner(solids, lat, tineW) {
    const a = lat - tineW / 2, b = lat + tineW / 2;
    return solids.some(([s0, s1]) => b > s0 + 1e-4 && a < s1 - 1e-4);
}
