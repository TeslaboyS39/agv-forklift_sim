// Rak palet selektif (fungsi murni, tanpa Three.js).
// Format gudang cfg.storageFormat: 'ground' (tumpuk di lantai), 'rack' (semua baris rak), 'hybrid'
// (cfg.rackRows saja: label baris = seluruh baris, atau kode sel Baris-Bay = blok slot tertentu, sehingga
// dua blok yang dipisah jalan / lantai kosong bisa berbeda format). Di slot rak:
//   - level 1 di lantai, level k >= 2 di atas sepasang beam (depan & belakang) setinggi (k-1) * pitch
//   - satu palet per level (tidak ditumpuk), pitch = tinggi muatan + tebal beam + clearance
//   - upright (tiang rangka) di celah antar slot setiap BAY_SLOTS palet, di sisi depan & belakang slot
// Slot zona (inbound/outbound/staging) di baris rak tetap posisi lantai tanpa rak.
export const BEAM_H = 0.12;        // tinggi profil beam (m)
export const BEAM_D = 0.05;        // tebal beam (m)
export const RACK_CLEAR = 0.15;    // ruang bebas di atas muatan sampai beam berikutnya (m)
export const UPRIGHT_W = 0.09;     // lebar tiang searah baris (m)
export const UPRIGHT_D = 0.07;     // tebal tiang searah kedalaman (m)
export const BEAM_INSET = 0.08;    // beam / tiang di dalam muka palet (palet sedikit menjorok) (m)
export const BAY_SLOTS = 3;        // palet per bay rak (antar tiang)
export const MIN_RACK_GAP = UPRIGHT_W + 0.1;   // celah antar slot minimum agar tiang muat

export const rackPitch = (c) => c.palletHeight + c.boxHeight + BEAM_H + RACK_CLEAR;
export const STORAGE_FORMATS = ['ground', 'rack', 'hybrid'];

// Tandai baris & slot rak dan hitung struktur rak (dipanggil computeLayout setelah applyZones).
export function applyRacks(layout, c) {
    const fmt = STORAGE_FORMATS.includes(c.storageFormat) ? c.storageFormat : 'ground';
    const set = new Set(c.rackRows || []);
    const pitch = rackPitch(c), levels = Math.max(1, Math.round(c.maxLevels) || 1);
    for (const s of layout.slots) s.rack = !s.zone && (fmt === 'rack' || (fmt === 'hybrid' && (set.has(layout.rows[s.row].label) || set.has(s.cell))));
    for (const r of layout.rows) r.rack = false;
    for (const s of layout.slots) if (s.rack) layout.rows[s.row].rack = true;

    // Upright & beam: per baris, deretan slot rak yang bersebelahan dibagi per BAY_SLOTS
    const uprights = [], beams = [], half = layout.pitch / 2;
    const zOff = c.paletteLength / 2 - BEAM_INSET;
    layout.rows.forEach((r, ri) => {
        if (!r.rack) return;
        const list = layout.slots.filter((s) => s.row === ri && s.rack).sort((p, q) => p.bay - q.bay);
        const runs = [];
        for (const s of list) {
            const run = runs[runs.length - 1];
            if (run && s.bay === run[run.length - 1].bay + 1 && run.length < BAY_SLOTS) run.push(s);
            else runs.push([s]);
        }
        const xs = new Set();
        for (const run of runs) {
            const xa = run[0].x - half, xb = run[run.length - 1].x + half;
            xs.add(+xa.toFixed(4)); xs.add(+xb.toFixed(4));
            for (let k = 2; k <= levels; k++) {
                for (const sg of [-1, 1]) beams.push({ x0: xa, x1: xb, z: r.z + sg * zOff, top: (k - 1) * pitch });
            }
        }
        for (const x of xs) for (const sg of [-1, 1]) uprights.push({ x, z: r.z + sg * zOff });
    });
    const height = (levels - 1) * pitch + Math.max(0.6, (c.palletHeight + c.boxHeight) * 0.6);
    layout.rack = { format: fmt, pitch, levels, uprights, beams, height, rows: layout.rows.filter((r) => r.rack).length };
    return layout;
}

// Jarak antar-level di slot ini: pitch rak, atau tinggi muatan untuk tumpukan lantai.
export const levelPitch = (S, slot) => (slot && slot.rack ? S.layout.rack.pitch : S.dim.loadH);

// Tinggi dasar palet di level n (1 = lantai).
export const levelBottom = (S, slot, n) => (n - 1) * levelPitch(S, slot);
