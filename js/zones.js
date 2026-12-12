// Zona operasional (fungsi murni, tanpa Three.js): slot layout yang "dicat" di preview menjadi
//   'in'  = inbound dock lane  (palet datang dari truk; awal simulasi terisi 1 level)
//   'out' = outbound dock lane (palet siap dimuat ke truk)
//   'stg' = staging area (peralihan area manusia <-> robot: packing/pendataan, atau unpack sebelum disimpan)
// Slot zona tetap slot biasa (docking, planner, tumpukan sama), hanya kodenya berganti: IN-01, OUT-03, STG-12.
// cfg.zones = { <kode Baris-Bay asli>: 'in' | 'out' | 'stg' }.
import { stackAt, levelOf } from './address.js';

export const ZONE_TYPES = ['in', 'out', 'stg'];
export const ZONE_PREFIX = { in: 'IN', out: 'OUT', stg: 'STG' };
// Divalidasi untuk buta warna (CVD) di permukaan gelap: biru / oranye / aqua (lihat palet dataviz)
export const ZONE_COLOR = { in: '#338ced', out: '#e76624', stg: '#00a888' };
const PREFIX_TO_ZONE = Object.fromEntries(Object.entries(ZONE_PREFIX).map(([k, v]) => [v, k]));

export const zoneOfPrefix = (text) => PREFIX_TO_ZONE[String(text || '').trim().toUpperCase()] || null;

// Tandai slot zona di layout (dipanggil computeLayout): slot.cell = kode asli, slot.zone, slot.id = kode zona.
export function applyZones(layout, zones = {}) {
    const count = { in: 0, out: 0, stg: 0 };
    for (const s of layout.slots) {
        s.cell = s.id;
        const z = zones[s.cell];
        s.zone = ZONE_TYPES.includes(z) ? z : null;
        if (s.zone) s.id = `${ZONE_PREFIX[s.zone]}-${String(++count[s.zone]).padStart(2, '0')}`;
    }
    // Kunci 'LABEL|nomor' agar "a5", "A-05", "in-3" semua cocok
    layout.byKey = new Map(layout.slots.map((s) => { const i = s.id.lastIndexOf('-'); return [`${s.id.slice(0, i)}|${+s.id.slice(i + 1)}`, s]; }));
    layout.zoneCount = count;
    return layout;
}

// Buang kode sel yang sudah tidak ada di layout (setelah parameter diubah).
export function pruneZones(zones, layout) {
    const cells = new Set(layout.slots.map((s) => s.cell || s.id));
    return Object.fromEntries(Object.entries(zones).filter(([k]) => cells.has(k)));
}

// Slot zona untuk tugas tanpa alamat spesifik:
//   'pick'  -> slot berpalet terdekat dari AGV
//   'place' -> slot dengan tumpukan terendah yang masih muat `need` palet, lalu terdekat
export function pickZoneSlot(S, zone, mode, need = 1) {
    const a = S.agv;
    let best = null, bestKey = Infinity;
    for (const s of S.layout.slots) {
        if (s.zone !== zone) continue;
        const st = stackAt(S, s);
        const dist = Math.hypot(s.x - a.x, s.z - a.z);
        let key;
        if (mode === 'pick') {
            if (!st.length) continue;
            key = dist;
        } else {
            const lv = st.length ? levelOf(S, st[st.length - 1].bottom, s) : 0;
            if (lv + need > S.cfg.maxLevels) continue;
            key = lv * 1000 + dist;
        }
        if (key < bestKey) { bestKey = key; best = s; }
    }
    return best;
}

// Pintu dock (visual): satu per kelompok slot inbound/outbound yang bersebelahan dalam satu baris,
// di dinding terdekat dari pusat kelompok. Mengembalikan [{ zone, wall, x, z, width }].
export function dockDoors(layout, d) {
    const groups = [];
    for (const zone of ['in', 'out']) {
        const byRow = new Map();
        for (const s of layout.slots) if (s.zone === zone) (byRow.get(s.row) || byRow.set(s.row, []).get(s.row)).push(s);
        for (const list of byRow.values()) {
            list.sort((p, q) => p.bay - q.bay);
            let cur = [list[0]];
            for (let i = 1; i <= list.length; i++) {
                if (i < list.length && list[i].bay === cur[cur.length - 1].bay + 1) { cur.push(list[i]); continue; }
                groups.push({ zone, slots: cur });
                if (i < list.length) cur = [list[i]];
            }
        }
    }
    return groups.map(({ zone, slots }) => {
        const x = slots.reduce((m, s) => m + s.x, 0) / slots.length;
        const z = slots[0].z;
        const dist = { N: z + d.AW / 2, S: d.AW / 2 - z, W: x + d.AL / 2, E: d.AL / 2 - x };
        const wall = Object.keys(dist).reduce((p, q) => (dist[q] < dist[p] ? q : p));
        const width = Math.min(3.5, Math.max(2.5, slots.length * layout.pitch));
        const along = wall === 'N' || wall === 'S' ? x : z;
        const lim = (wall === 'N' || wall === 'S' ? d.AL : d.AW) / 2 - width / 2 - 0.2;
        const t = Math.max(-lim, Math.min(lim, along));
        return {
            zone, wall, width,
            x: wall === 'W' ? -d.AL / 2 : wall === 'E' ? d.AL / 2 : t,
            z: wall === 'N' ? -d.AW / 2 : wall === 'S' ? d.AW / 2 : t,
        };
    });
}
