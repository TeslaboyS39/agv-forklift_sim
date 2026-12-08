// Parameter simulasi: membaca form, validasi, dan dimensi turunan.
import { $, clamp } from './utils.js';
import { DECK_T, MAST_T, PALLET_MASS } from './constants.js';
import { computeLayout } from './layout.js';

// id input di form -> label untuk pesan error
export const FIELDS = {
    areaLength: 'Panjang area', areaWidth: 'Lebar area', pathWidth: 'Lebar jalan', boxGap: 'Jarak antar box',
    maxLevels: 'Tumpukan maksimum', fillPercent: 'Isi awal gudang',
    agvLength: 'Panjang AGV', agvWidth: 'Lebar AGV', agvHeight: 'Tinggi AGV', maxSpeed: 'Kecepatan maksimum',
    agvMass: 'Berat AGV', capacity: 'Kapasitas angkat', loadCenter: 'Load center',
    paletteLength: 'Panjang palet', paletteWidth: 'Lebar palet', palletHeight: 'Tinggi palet', boxHeight: 'Tinggi box',
    boxMassMin: 'Berat box minimum', boxMassMax: 'Berat box maksimum',
};
const ZERO_OK = new Set(['boxGap', 'fillPercent', 'boxMassMin']);

export function readConfig() {
    const c = {};
    for (const f in FIELDS) c[f] = parseFloat($(f).value);
    return c;
}

// Dimensi turunan AGV, garpu, palet, dan area yang dipakai fisika & model 3D.
export function deriveDims(c) {
    const L = c.agvLength, W = c.agvWidth, H = c.agvHeight;
    const wheelR = clamp(H * 0.12, 0.08, 0.2);
    const axleX = L / 2 - wheelR - 0.05;      // poros depan (penggerak, tidak berbelok)
    const rearX = -L / 2 + wheelR + 0.05;     // poros belakang (kemudi)
    const loadH = c.palletHeight + c.boxHeight;
    const tineW = clamp(c.paletteWidth * 0.12, 0.05, 0.15);
    return {
        L, W, H, wheelR, axleX, rearX, wheelbase: Math.max(0.3, axleX - rearX),
        mastH: Math.max(H * 1.2, 1.6),
        carriageH: clamp(H * 0.5, 0.5, 0.9),
        forkLen: c.paletteLength * 0.95,
        tineW,
        spread: Math.max(Math.min(c.paletteWidth * 0.5, W * 0.8), tineW * 2),
        pd: c.paletteLength, pw: c.paletteWidth, ph: c.palletHeight, bh: c.boxHeight, loadH,
        pocketTop: c.palletHeight - DECK_T,
        maxLift: (c.maxLevels - 1) * loadH + 0.35,
        AL: c.areaLength, AW: c.areaWidth,
    };
}

// Mengembalikan { errors, warnings, layout }. Menormalkan maxLevels & fillPercent di c.
export function validate(c) {
    const errors = [], warnings = [];
    for (const f in FIELDS) {
        const v = c[f];
        if (!isFinite(v) || v < 0 || (v === 0 && !ZERO_OK.has(f))) errors.push(`${FIELDS[f]} harus berupa angka ${ZERO_OK.has(f) ? '>= 0' : 'positif'}.`);
    }
    if (errors.length) return { errors, warnings };
    c.maxLevels = Math.round(c.maxLevels);
    c.fillPercent = Math.min(100, c.fillPercent);
    if (c.maxLevels < 1 || c.maxLevels > 9) errors.push('Tumpukan maksimum harus 1 sampai 9.');
    if (c.palletHeight < 0.1) errors.push('Tinggi palet minimal 0.10 m (perlu ruang pocket untuk garpu).');
    if (c.agvHeight < 0.4) errors.push('Tinggi AGV minimal 0.4 m.');
    if (c.agvWidth + 0.2 > c.pathWidth) errors.push('Lebar jalan harus minimal lebar AGV + 0.2 m.');
    const d = deriveDims(c);
    const totalLen = d.L + MAST_T + d.forkLen;
    if (c.areaWidth < totalLen + 0.6) errors.push(`Lebar area terlalu kecil untuk AGV + garpu (butuh >= ${(totalLen + 0.6).toFixed(2)} m).`);
    const layout = computeLayout(c);
    if (!layout.slots.length) errors.push('Area terlalu kecil: tidak ada slot palet yang muat dengan parameter ini.');
    const turnNeed = totalLen + 0.3;
    if (c.pathWidth < turnNeed) warnings.push(`Lebar jalan < ${turnNeed.toFixed(2)} m (panjang AGV + garpu): belok 90&deg; masuk ke slot akan sulit.`);
    // Mode otomatis: AGV + muatan harus bisa berputar di jalan (diagonal footprint + ruang aman)
    const autoNeed = Math.hypot(d.L + MAST_T + c.paletteLength + 0.05, d.W) + 0.2;
    if (c.pathWidth >= turnNeed && c.pathWidth < autoNeed) warnings.push(`Lebar jalan < ${autoNeed.toFixed(2)} m: mode otomatis bisa gagal memutar AGV yang membawa palet.`);
    if (c.boxGap < 0.1) warnings.push('Jarak antar box &lt; 0.1 m: sangat rapat, garpu mudah menabrak palet sebelah.');
    if (d.W < c.paletteWidth * 0.5) warnings.push('AGV jauh lebih sempit dari palet: muatan bisa kurang stabil.');

    // Massa & kapasitas
    if (c.boxMassMin > c.boxMassMax) errors.push('Berat box minimum tidak boleh lebih besar dari maksimum.');
    const lc = c.paletteLength / 2;   // pusat beban palet saat garpu masuk penuh
    const capAtLc = c.capacity * Math.min(1, c.loadCenter / lc);
    if (lc > c.loadCenter) warnings.push(`Pusat beban palet (${lc.toFixed(2)} m) melebihi load center rated (${c.loadCenter} m): kapasitas efektif turun ke ${Math.round(capAtLc)} kg.`);
    const heaviest = PALLET_MASS + c.boxMassMax;
    if (heaviest > capAtLc) warnings.push(`Palet terberat (${Math.round(heaviest)} kg) melebihi kapasitas efektif (${Math.round(capAtLc)} kg): sebagian palet tidak bisa diangkat.`);
    else if (c.maxLevels > 1 && heaviest * c.maxLevels > capAtLc) warnings.push(`Tumpukan ${c.maxLevels} level bisa mencapai ${Math.round(heaviest * c.maxLevels)} kg (&gt; kapasitas ${Math.round(capAtLc)} kg): ambil dari level atas dulu.`);
    return { errors, warnings, layout };
}
