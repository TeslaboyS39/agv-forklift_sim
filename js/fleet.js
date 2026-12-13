// Armada multi-AGV (fungsi murni, tanpa Three.js).
// Modul lain tetap bekerja pada "AGV aktif" di S (S.agv, S.carried, S.auto, S.batt, ...). Armada menyimpan
// state tiap AGV di S.fleet[i] dan menukarnya masuk/keluar S (bindUnit / saveUnit) untuk tiap langkah.
// Di luar langkah fisika, AGV yang dipilih pengguna (S.sel) yang terpasang di S: HUD, kamera, panel energi
// dan input manual otomatis mengikuti AGV itu.
// Lalu lintas:
//   - klaim rute: rute baru tidak boleh memotong badan / sisa rute / zona mundur AGV lain (planSolids);
//     bila tidak ada rute, AGV menunggu dan mencoba lagi
//   - AGV lain adalah rintangan fisik (S.others, dicek physics.findCollision)
//   - safety field sepanjang sapuan rute (fleetAhead) sebagai pengaman cadangan; saling menunggu ->
//     nomor besar menepi ke titik bebas (refuges, autopilot.evadeTick)
import { agvShapes } from './physics.js';
import { obb, obbOverlap } from './geometry.js';

export const MAX_AGVS = 6;
export const MIN_AREA_PER_AGV = 80;   // m²: di bawah ini gudang dianggap padat (peringatan)

// Field S yang dimiliki tiap AGV.
const PER_UNIT = ['agv', 'carried', 'forkTarget', 'stab', 'limited', 'safetyT', 'blockedT', 'blockedBy',
    'carriedFrom', 'loadMass', 'loadLC', 'ctrl', 'auto', 'batt', 'parts', 'lastNotice', 'hitAgv', 'waitingFor'];

export function makeUnit(S, id) {
    const u = { id };
    for (const k of PER_UNIT) u[k] = S[k];
    return u;
}

export function bindUnit(S, u) {
    for (const k of PER_UNIT) S[k] = u[k];
    S.unit = u;
}

export function saveUnit(S, u) {
    for (const k of PER_UNIT) u[k] = S[k];
}

// Jalankan fn untuk tiap AGV dengan state-nya terpasang di S; AGV terpilih dipasang kembali di akhir.
export function forEachUnit(S, fn) {
    if (!S.fleet) { fn(null); return; }
    if (S.unit) saveUnit(S, S.unit);
    for (const u of S.fleet) { bindUnit(S, u); fn(u); saveUnit(S, u); }
    bindUnit(S, S.fleet[S.sel] || S.fleet[0]);
}

// Bentuk (body, garpu, muatan) AGV u dari state tersimpannya.
export function unitShapes(S, u) {
    const sh = agvShapes(S, u.agv, u.agv.forkY, u.carried);
    return [sh.body, ...sh.tines, ...sh.carried];
}

// Bentuk semua AGV lain (dipakai fisika selama langkah AGV aktif).
export function otherShapes(S, me) {
    return (S.fleet || []).filter((u) => u !== me).flatMap((u) => unitShapes(S, u).map((p) => ({ ...p, unit: u })));
}

// Safety field: AGV lain yang terpotong sapuan rute di depan (sisa segmen sejauh jarak henti + 0.7 m),
// atau null. F = follower autopilot (path = pose poros depan, s = jarak kumulatif, i = indeks sekarang).
export function fleetAhead(S, F, seg) {
    if (!S.others || !S.others.length) return null;
    const a = S.agv, P = F.path;
    const len = 0.7 + a.v * a.v / (2 * 0.5) + Math.abs(a.v) * 0.3;
    const near = S.others.filter((q) => Math.hypot(q.o.cx - a.x, q.o.cz - a.z) < len + S.dim.L * 2 + 2);
    if (!near.length) return null;
    // Titik rute yang menjauh dari AGV lain tidak dianggap terhalang olehnya (lepas dari kontak).
    const dist = (p, u) => Math.hypot(p.x - u.agv.x, p.z - u.agv.z);
    const test = (p) => {
        const sh = agvShapes(S, p, a.forkY);
        for (const part of [sh.body, ...sh.tines, ...sh.carried]) {
            for (const q of near) if (obbOverlap(part.o, q.o) && dist(p, q.unit) <= dist(a, q.unit) + 0.02) return q.unit;
        }
        return null;
    };
    const s0 = F.s[F.i];
    let last = s0 - 1;
    for (let j = F.i + 1; j <= seg.b && F.s[j] - s0 <= len; j++) {
        if (F.s[j] - last < 0.2) continue;
        last = F.s[j];
        const hit = test(P[j]);
        if (hit) return hit;
    }
    return null;
}

// Rintangan AGV lain untuk planner (klaim rute): badan semua AGV lain, sisa rute AGV yang sedang
// berjalan, dan zona mundur AGV yang sedang docking (badan digeser 1.3 m ke belakang). Rute baru dengan begitu
// tidak memotong rute yang sudah diklaim; bila tidak ada, AGV menunggu dan mencoba lagi (autopilot.fleetRetry).
// Bagian yang menempel / sangat dekat AGV ini tidak dicap: pose awal harus tetap bebas.
export function planSolids(S) {
    if (!S.fleet || S.fleet.length < 2) return [];
    const out = [], d = S.dim, me = S.agv;
    const mine = agvShapes(S, me, me.forkY);
    const myParts = [mine.body, ...mine.tines, ...mine.carried].map((p) => grow(p.o, 0.45));
    const stamp = (o) => { if (!myParts.some((m) => obbOverlap(m, o))) out.push({ o }); };
    const clear = d.L + 0.8;
    for (const u of S.fleet) {
        if (u === S.unit) continue;
        for (const p of unitShapes(S, u)) stamp(p.o);
        const A = u.auto;
        if (!A || !A.running) continue;
        const path = A.path;
        if (path) {
            let k0 = 0, best = Infinity;
            path.forEach((q, i) => { const dd = Math.hypot(q.x - u.agv.x, q.z - u.agv.z); if (dd < best) { best = dd; k0 = i; } });
            let last = null;
            for (let i = k0; i < path.length; i++) {
                const q = path[i];
                if (last && Math.hypot(q.x - last.x, q.z - last.z) < 0.3) continue;
                last = q;
                if (Math.hypot(q.x - me.x, q.z - me.z) < clear) continue;
                stamp(obb(q.x, q.z, 0.4, d.W / 2 + 0.15, q.yaw || 0));
            }
        } else if (A.job && !A.job.phase.startsWith('plan')) {
            // docking / angkat / letakkan: AGV ini nanti mundur keluar slot
            const back = { x: u.agv.x - 1.3 * Math.cos(u.agv.yaw), z: u.agv.z + 1.3 * Math.sin(u.agv.yaw), yaw: u.agv.yaw };
            stamp(agvShapes(S, back, u.agv.forkY, u.carried).body.o);
        }
    }
    return out;
}

const grow = (o, m) => ({ ...o, hx: o.hx + m, hz: o.hz + m, r: Math.hypot(o.hx + m, o.hz + m) });

// Titik menepi untuk AGV yang mengalah: pose bebas (grid 0.75 m, empat arah) di luar sisa rute AGV
// prioritas `from`, minimal 1.5 m dari posisi sekarang, urut jarak terdekat. findCollision dioper dari
// pemanggil agar modul ini tidak bergantung balik ke physics untuk pengecekan pose.
export function refuges(S, from, findCollision, max = 3) {
    const a = S.agv, d = S.dim, out = [];
    const path = (from.auto && from.auto.path) || [];
    const clearOf = (x, z) => {
        if (Math.hypot(x - from.agv.x, z - from.agv.z) < d.L + 1) return false;
        for (const q of path) if (Math.hypot(q.x - x, q.z - z) < d.L * 0.5 + d.W + 0.3) return false;
        return true;
    };
    const cand = [];
    for (let x = -d.AL / 2 + 0.5; x < d.AL / 2; x += 0.75) {
        for (let z = -d.AW / 2 + 0.5; z < d.AW / 2; z += 0.75) {
            const dd = Math.hypot(x - a.x, z - a.z);
            if (dd < 1.5 || dd > 15) continue;
            cand.push({ x, z, dd });
        }
    }
    cand.sort((p, q) => p.dd - q.dd);
    for (const c of cand) {
        if (!clearOf(c.x, c.z)) continue;
        for (const yaw of [a.yaw, a.yaw + Math.PI / 2, a.yaw - Math.PI / 2, a.yaw + Math.PI]) {
            const p = { x: c.x, z: c.z, yaw };
            if (!findCollision(S, p, a.forkY)) { out.push(p); break; }
        }
        if (out.length >= max) break;
    }
    return out;
}

// Charger sedang dipakai / dituju AGV lain.
export function chargerTaken(S, c) {
    for (const u of S.fleet || []) {
        if (u === S.unit) continue;
        if (u.auto && u.auto.charge && u.auto.charge.c === c) return true;
        const q = c.park;
        if (Math.hypot(u.agv.x - q.x, u.agv.z - q.z) < 0.6) return true;
    }
    return false;
}
