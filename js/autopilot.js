// Mode otomatis: antrian tugas "pindahkan palet dari alamat X ke slot Y".
// Tiap tugas dijalankan sebagai state machine:
//   rencana rute -> jalan -> setel garpu -> masuk lurus -> angkat -> mundur -> turunkan ke posisi jalan
//   -> rencana rute -> jalan -> naikkan muatan -> masuk lurus -> letakkan -> mundur -> rapikan garpu.
// Baterai: bila SOC turun di bawah cfg.chargeAt, tugas yang belum membawa palet ditahan (status 'hold')
// dan AGV ke charger terdekat; tugas yang sudah membawa palet diselesaikan dulu. Setelah SOC mencapai
// cfg.resumeAt, tugas yang ditahan dilanjutkan. Tombol "ke charger" (requestCharge) mengecas sampai 100%.
// Autopilot hanya mengisi S.ctrl (target kemudi & kecepatan) dan S.forkTarget; fisika tetap
// memutuskan tabrakan, pengambilan, dan peletakan seperti mode manual.
import { clamp, fmtDuration } from './utils.js';
import { MAST_T, TINE_T, MAX_STEER, DT } from './constants.js';
import { angleDiffMod } from './geometry.js';
import { planPath, centerOfAxle } from './planner.js';
import { collectChain, effectiveCapacity } from './physics.js';
import { stackAt, levelOf } from './address.js';
import { tr } from './i18n.js';
import { chargerAt, nearestCharger } from './battery.js';
import { lateralSlack } from './pallet.js';
import { zoneOfPrefix, pickZoneSlot, ZONE_PREFIX } from './zones.js';
import { levelBottom } from './rack.js';

const DEG = Math.PI / 180;
const PRE_GAP = 0.25;          // jarak ujung garpu / muatan ke muka slot saat siap masuk (m)
const LIFT_CLEAR = 0.06;       // angkat palet setinggi ini di atas penopangnya (m)
const TRAVEL_EMPTY = 0.05;     // tinggi garpu kosong saat berjalan (m)
const TRAVEL_LOAD = 0.1;       // tinggi dasar muatan saat berjalan (m)
const GOAL_TOL = { lat: 0.06, alongMin: -0.6, alongMax: 0.12, yaw: 4 * DEG };
const MAX_REPLAN = 6;
// Coba rencana dengan margin lega dulu (lebih toleran galat pelacakan), lalu margin tipis bila gagal.
const PLAN_TRIES = [{ margin: 0.12, maxExpand: 60000 }, { margin: 0.05, maxExpand: 250000 }];
const ENTRY_GAP = 0.05;        // berhenti sejenak sebelum masuk untuk cek kelurusan (m)
const ALIGN_LAT = 0.05, ALIGN_YAW = 2.5 * DEG, MAX_REALIGN = 3;
const FINAL_GAP = 0.04;        // jarak muka mast ke muka palet saat garpu masuk penuh (m)
const CHARGE_TOL = { lat: 0.08, alongMin: -0.3, alongMax: 0.3, yaw: 4 * DEG };   // parkir di charger
const CHARGE_PRE = 1.2;        // pose pra-docking: sejauh ini dari titik parkir, sejajar dinding (m)
const CHARGE_PRE_TOL = { lat: 0.05, alongMin: -0.25, alongMax: 0.1, yaw: 2.5 * DEG };
const HOLDABLE = new Set(['plan-pick', 'go-pick', 'backoff-pick']);   // fase yang boleh ditahan untuk mengecas

// Teks fase untuk panel tugas: tr('phase.<nama fase>') (lihat i18n.js).
export const phaseText = (phase) => tr(`phase.${phase}`);

export function createAuto() {
    return {
        running: false, queue: [], job: null, seq: 0, path: null, pathVer: 0,
        charge: null,      // job mengecas aktif
        held: null,        // job tugas yang ditahan selama mengecas
        chargeReq: false,  // permintaan manual ke charger, dijalankan setelah tugas yang membawa palet selesai
        charges: 0,        // jumlah sesi cas selesai
    };
}

// ----------------------------------------------------------------------
// Alamat & tugas
// ----------------------------------------------------------------------
const ADDR_RE = /^\s*([A-Za-z]+)\s*-?\s*(\d+)\s*(?:-\s*(\d+))?\s*$/;

// "A-05-2", "a5-2", "B-07", "IN-03-1" -> { slot, level|null }; kode zona saja ("IN", "OUT", "STG")
// -> { zone } (slot dipilih saat tugas mulai, lihat pickZoneSlot); atau { error }.
export function parseAddress(S, text) {
    const zone = zoneOfPrefix(text);
    if (zone) {
        if (!S.layout.zoneCount[zone]) return { error: tr('ap.noZone', { zone: ZONE_PREFIX[zone] }) };
        return { zone, level: null };
    }
    const m = ADDR_RE.exec(text || '');
    if (!m) return { error: tr('ap.badAddr', { text: text || '' }) };
    const label = m[1].toUpperCase();
    const slot = S.layout.byKey.get(`${label}|${+m[2]}`);
    if (!slot) return { error: tr('ap.noSlot', { slot: `${label}-${m[2]}` }) };
    const level = m[3] ? +m[3] : null;
    if (level !== null && (level < 1 || level > S.cfg.maxLevels)) return { error: tr('ap.badLevel', { max: S.cfg.maxLevels }) };
    return { slot, level };
}

export function addTask(S, fromText, toText) {
    const from = parseAddress(S, fromText);
    if (from.error) return { error: tr('ap.from', { msg: from.error }) };
    const to = parseAddress(S, toText);
    if (to.error) return { error: tr('ap.to', { msg: to.error }) };
    if (from.slot && from.slot === to.slot) return { error: tr('ap.same') };
    if (from.zone && from.zone === to.zone) return { error: tr('ap.sameZone') };
    const A = S.auto;
    const fmt = (p) => (p.zone ? `${ZONE_PREFIX[p.zone]}*` : p.slot.id + (p.level ? `-${p.level}` : ''));
    const task = { id: ++A.seq, from, to, label: `${fmt(from)} → ${fmt(to)}`, status: 'wait', msg: '' };
    A.queue.push(task);
    return { task };
}

// Tugas dari slot yang sudah diketahui (dipakai simulasi shift). from/to = { slot, level|null } atau
// { zone }; meta ikut disimpan di task.shift.
export function pushTask(S, from, to, meta = null) {
    const A = S.auto;
    const fmt = (p) => (p.carried ? 'AGV' : p.zone ? `${ZONE_PREFIX[p.zone]}*` : p.slot.id + (p.level ? `-${p.level}` : ''));
    const task = { id: ++A.seq, from, to, label: `${fmt(from)} → ${fmt(to)}`, status: 'wait', msg: '', shift: meta };
    A.queue.push(task);
    return task;
}

export function removeTask(S, id) {
    const A = S.auto;
    if ((A.job && A.job.task.id === id) || (A.held && A.held.task.id === id)) return false;
    A.queue = A.queue.filter((t) => t.id !== id);
    return true;
}

export const clearFinished = (S) => { S.auto.queue = S.auto.queue.filter((t) => ['wait', 'run', 'hold'].includes(t.status)); };

// Cek kelayakan tugas terhadap kondisi gudang saat ini (dipanggil saat tugas mulai).
function resolveTask(S, t) {
    const d = S.dim, c = S.cfg;
    const pocket = d.pocketTop - TINE_T;
    if (t.from.carried) return resolveCarried(S, t, pocket);
    if (S.carried.length) return { error: tr('ap.stillCarrying') };
    // Tugas berbasis zona: pilih slot sekarang (kondisi gudang saat tugas mulai)
    if (t.from.zone) {
        const s = pickZoneSlot(S, t.from.zone, 'pick');
        if (!s) return { error: tr('ap.zoneEmpty', { zone: ZONE_PREFIX[t.from.zone] }) };
        t.from = { ...t.from, slot: s };
    }
    if (t.to.zone) {
        const src0 = stackAt(S, t.from.slot);
        const L0 = t.from.level ? src0.find((M) => levelOf(S, M.bottom, t.from.slot) === t.from.level) : src0[src0.length - 1];
        const s = pickZoneSlot(S, t.to.zone, 'place', L0 ? collectChain(S, L0).length : 1);
        if (!s) return { error: tr('ap.zoneFull', { zone: ZONE_PREFIX[t.to.zone] }) };
        t.to = { ...t.to, slot: s };
    }
    if (t.from.slot === t.to.slot) return { error: tr('ap.same') };

    const src = stackAt(S, t.from.slot);
    if (!src.length) return { error: tr('ap.srcEmpty', { slot: t.from.slot.id }) };
    const L = t.from.level ? src.find((M) => levelOf(S, M.bottom, t.from.slot) === t.from.level) : src[src.length - 1];
    if (!L) return { error: tr('ap.noPallet', { addr: `${t.from.slot.id}-${t.from.level}` }) };
    if (angleDiffMod(L.yaw, Math.PI / 2) > 4 * DEG) return { error: tr('ap.srcSkewed') };
    const chain = collectChain(S, L);
    const mass = chain.reduce((m, M) => m + M.mass, 0);
    const pickFork = L.bottom + pocket + LIFT_CLEAR;
    const capPick = effectiveCapacity(S, d.pd / 2, pickFork);
    if (mass > capPick) return { error: tr('ap.overCap', { kg: Math.round(mass), n: chain.length, cap: Math.round(capPick) }) };

    const dst = stackAt(S, t.to.slot);
    let top = dst[dst.length - 1] || null, level, h;
    if (t.to.slot.rack) {
        // Rak selektif: satu palet per level; pakai level yang diminta, atau level kosong terendah
        if (chain.length > 1) return { error: tr('ap.rackStack') };
        const used = new Set(dst.map((M) => levelOf(S, M.bottom, t.to.slot)));
        level = t.to.level || 1;
        if (!t.to.level) while (used.has(level)) level++;
        if (used.has(level)) return { error: tr('ap.rackLevelUsed', { addr: `${t.to.slot.id}-${level}` }) };
        if (level > c.maxLevels) return { error: tr('ap.rackFull', { slot: t.to.slot.id }) };
        h = levelBottom(S, t.to.slot, level);
        top = null;   // tujuan docking = pusat slot, bukan palet di bawahnya
    } else {
        level = top ? levelOf(S, top.bottom, t.to.slot) + 1 : 1;
        if (t.to.level && t.to.level !== level) return { error: tr('ap.wrongLevel', { addr: `${t.to.slot.id}-${t.to.level}`, lvl: level }) };
        if (level + chain.length - 1 > c.maxLevels) return { error: tr('ap.overLevels', { slot: t.to.slot.id, max: c.maxLevels }) };
        if (top && angleDiffMod(top.yaw, Math.PI / 2) > 4 * DEG) return { error: tr('ap.dstSkewed') };
        h = top ? top.bottom + d.loadH : 0;
    }
    const placeFork = h + LIFT_CLEAR + pocket;
    if (placeFork > d.maxLift + 1e-6) return { error: tr('ap.tooHigh', { h: d.maxLift.toFixed(2) }) };
    const capPlace = effectiveCapacity(S, d.pd / 2, placeFork);
    if (mass > capPlace) return { error: tr('ap.capAtHeight', { h: placeFork.toFixed(2), cap: Math.round(capPlace) }) };

    return {
        L, chain, mass, h,
        srcAddr: `${t.from.slot.id}-${levelOf(S, L.bottom, t.from.slot)}`,
        dstAddr: `${t.to.slot.id}-${level}`,
        srcT: { x: L.x, z: L.z }, srcFr: frame(t.from.slot.face),
        dstT: top ? { x: top.x, z: top.z } : { x: t.to.slot.x, z: t.to.slot.z }, dstFr: frame(t.to.slot.face),
        pickHeight: L.bottom + pocket / 2,
        pickFork,
        placeFork,
    };
}

// Tugas pemulihan simulasi shift: palet yang masih di garpu (setelah tugas gagal) diletakkan di t.to.
function resolveCarried(S, t, pocket) {
    const d = S.dim, c = S.cfg;
    if (!S.carried.length) return { error: tr('ap.nothingCarried') };
    const chain = S.carried.map((q) => q.load), L = chain[0];
    const mass = chain.reduce((m, M) => m + M.mass, 0);
    const dst = stackAt(S, t.to.slot);
    let top = dst[dst.length - 1] || null, level, h;
    if (t.to.slot.rack) {
        if (chain.length > 1) return { error: tr('ap.rackStack') };
        const used = new Set(dst.map((M) => levelOf(S, M.bottom, t.to.slot)));
        level = 1;
        while (used.has(level)) level++;
        if (level > c.maxLevels) return { error: tr('ap.rackFull', { slot: t.to.slot.id }) };
        h = levelBottom(S, t.to.slot, level);
        top = null;
    } else {
        level = top ? levelOf(S, top.bottom, t.to.slot) + 1 : 1;
        if (level + chain.length - 1 > c.maxLevels) return { error: tr('ap.overLevels', { slot: t.to.slot.id, max: c.maxLevels }) };
        h = top ? top.bottom + d.loadH : 0;
    }
    const placeFork = h + LIFT_CLEAR + pocket;
    if (placeFork > d.maxLift + 1e-6) return { error: tr('ap.tooHigh', { h: d.maxLift.toFixed(2) }) };
    return {
        L, chain, mass, h, recover: true, phase: 'recover',
        lx: S.carried[0].lx, lz: S.carried[0].lz, dy: S.carried[0].dy,
        srcAddr: '-', dstAddr: `${t.to.slot.id}-${level}`,
        dstT: top ? { x: top.x, z: top.z } : { x: t.to.slot.x, z: t.to.slot.z }, dstFr: frame(t.to.slot.face),
        placeFork,
    };
}

// Arah hadap docking: menghadap slot dari jalan aksesnya.
function frame(face) {
    const yaw = face < 0 ? -Math.PI / 2 : Math.PI / 2;
    return { yaw, fx: Math.cos(yaw), fz: -Math.sin(yaw), rx: Math.sin(yaw), rz: Math.cos(yaw) };
}

const poseOnAxis = (T, fr, along, lat = 0) => ({ x: T.x + fr.fx * along + fr.rx * lat, z: T.z + fr.fz * along + fr.rz * lat, yaw: fr.yaw });

// ----------------------------------------------------------------------
// Kontrol: pure pursuit untuk titik poros depan
// ----------------------------------------------------------------------
function pursuitSteer(S, ax, az, yaw, tx, tz, dir) {
    const dx = tx - ax, dz = tz - az;
    const ld2 = Math.max(dx * dx + dz * dz, 1e-4);
    const lr = (dx * Math.sin(yaw) + dz * Math.cos(yaw)) * dir;   // lateral, + = kanan arah gerak
    const kappa = -2 * lr / ld2;                                   // + = belok kiri relatif arah gerak
    return clamp(Math.atan(dir * kappa * S.dim.wheelbase), -MAX_STEER, MAX_STEER);
}

const axle = (S) => [S.agv.x + S.dim.axleX * Math.cos(S.agv.yaw), S.agv.z - S.dim.axleX * Math.sin(S.agv.yaw)];

function makeFollower(path) {
    const n = path.length, s = new Float64Array(n), segs = [];
    for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].z - path[i - 1].z);
    let a = 0;
    for (let i = 1; i < n; i++) {
        if (i === n - 1 || path[i + 1].dir !== path[i].dir) { segs.push({ a, b: i, dir: path[i].dir }); a = i; }
    }
    return { path, s, segs, k: 0, i: 0, stopping: false, stuckT: 0 };
}

// Ikuti rute. Mengembalikan 'run' | 'done' | 'replan' (menyimpang) | 'stuck' (terhalang).
function followTick(S, F, dt) {
    const a = S.agv, P = F.path, ctrl = S.ctrl;
    if (!F.segs.length) return 'done';
    if (F.stopping) {
        ctrl.speed = 0;
        if (Math.abs(a.v) < 0.005) {
            F.stopping = false;
            F.k++;
            if (F.k >= F.segs.length) return 'done';
            F.i = F.segs[F.k].a;
        }
        return 'run';
    }
    const seg = F.segs[F.k];
    const [ax, az] = axle(S);
    let bi = Math.max(F.i, seg.a), bestD = Infinity;
    for (let j = bi; j <= Math.min(seg.b, F.i + 40); j++) {
        const dd = (P[j].x - ax) ** 2 + (P[j].z - az) ** 2;
        if (dd < bestD) { bestD = dd; bi = j; }
    }
    F.i = bi;
    if (Math.sqrt(bestD) > 0.35) return 'replan';

    const end = P[seg.b];
    const mx = seg.dir * Math.cos(end.yaw), mz = -seg.dir * Math.sin(end.yaw);
    const projEnd = (end.x - ax) * mx + (end.z - az) * mz;
    const rem = bi >= seg.b - 1 ? projEnd : F.s[seg.b] - F.s[bi];
    if (rem <= 0.02) { F.stopping = true; ctrl.speed = 0; return 'run'; }

    // Titik lookahead (diperpanjang lurus melewati ujung segmen)
    const Ld = 0.6;
    let j = bi;
    while (j < seg.b && F.s[j] - F.s[bi] < Ld) j++;
    const left = Ld - (F.s[j] - F.s[bi]);
    const tx = j === seg.b && left > 0 ? end.x + mx * left : P[j].x;
    const tz = j === seg.b && left > 0 ? end.z + mz * left : P[j].z;
    const steer = pursuitSteer(S, ax, az, a.yaw, tx, tz, seg.dir);
    ctrl.steer = steer;

    const vmax = Math.min(S.cfg.maxSpeed, 1.0) * (seg.dir < 0 ? 0.6 : 1);
    let v = Math.min(vmax, Math.sqrt(2 * 0.5 * rem) + 0.03, 1 - 0.6 * Math.abs(steer) / MAX_STEER);
    const err = Math.abs(steer - a.steer);
    v *= clamp(1 - err / 0.4, 0, 1);
    if (err > 0.15 && Math.abs(a.v) < 0.02) v = 0;     // putar roda dulu sebelum jalan
    else v = Math.max(v, 0.03);
    ctrl.speed = seg.dir * v;

    F.stuckT = S.blockedT > 0 ? F.stuckT + dt : 0;
    return F.stuckT > 0.8 ? 'stuck' : 'run';
}

// Maju/mundur lurus sepanjang sumbu slot sampai pusat AGV di posisi `target` (koordinat along).
// Mengembalikan true bila sudah sampai dan berhenti.
function lineTick(S, T, fr, target, dir, vmax, lat = 0) {
    const a = S.agv, ctrl = S.ctrl;
    const along = (a.x - T.x) * fr.fx + (a.z - T.z) * fr.fz;
    const rem = (target - along) * dir;
    if (rem <= 0.004) { ctrl.speed = 0; return Math.abs(a.v) < 0.005; }
    const [ax, az] = axle(S);
    const aAlong = (ax - T.x) * fr.fx + (az - T.z) * fr.fz;
    const e = Math.abs((ax - T.x) * fr.rx + (az - T.z) * fr.rz - lat);
    const p = poseOnAxis(T, fr, aAlong + dir * clamp(0.5 + 2 * e, 0.5, 1.0), lat);
    ctrl.steer = pursuitSteer(S, ax, az, a.yaw, p.x, p.z, dir);
    ctrl.speed = dir * clamp(rem * 1.2, 0.03, vmax);
    return false;
}

// Posisi pusat AGV relatif sumbu slot: along, lateral (dikurangi offset lat), dan selisih yaw.
function axisErr(S, T, fr, lat = 0) {
    const a = S.agv, dx = a.x - T.x, dz = a.z - T.z;
    return {
        along: dx * fr.fx + dz * fr.fz,
        lat: dx * fr.rx + dz * fr.rz - lat,
        yaw: Math.atan2(Math.sin(a.yaw - fr.yaw), Math.cos(a.yaw - fr.yaw)),
    };
}

// Toleransi kelurusan saat mengambil: garpu harus tetap di celah antar stringer/blok sepanjang
// masuknya, jadi geser lateral + simpangan ujung garpu akibat yaw harus muat di sisa celah.
function pickTol(d) {
    const slack = Math.max(0.004, lateralSlack(d.pallet.x.gaps, d.spread, d.tineW));
    return { lat: Math.min(ALIGN_LAT, slack * 0.6), yaw: Math.min(ALIGN_YAW, Math.atan(slack * 0.5 / d.forkLen)) };
}

// Tahap dekat -> cek lurus -> (mundur & ulangi | masuk). Mengembalikan true saat sudah masuk penuh.
// tol = { lat, yaw } toleransi kelurusan sebelum masuk (bawaan ALIGN_LAT / ALIGN_YAW).
function dock(S, J, T, fr, entry, final, lat, vIn, tol = { lat: ALIGN_LAT, yaw: ALIGN_YAW }) {
    const key = 'dock';
    if (!J[key]) J[key] = { stage: 'approach', tries: 0 };
    const D = J[key];
    if (D.stage === 'approach') {
        if (!lineTick(S, T, fr, entry, 1, 0.3, lat)) return false;
        const e = axisErr(S, T, fr, lat);
        if (Math.abs(e.lat) <= tol.lat && Math.abs(e.yaw) <= tol.yaw) D.stage = 'enter';
        else if (++D.tries > MAX_REALIGN) { D.stage = 'enter'; }
        else { D.stage = 'back'; D.backTo = entry - 0.6; }
        J.sub = D.stage;
        return false;
    }
    if (D.stage === 'back') {
        // mundur lurus untuk memberi jarak koreksi; berhenti lebih awal bila terhalang
        if (lineTick(S, T, fr, D.backTo, -1, 0.3, lat) || S.blockedT > 0) { S.ctrl.speed = 0; if (Math.abs(S.agv.v) < 0.005) { D.stage = 'approach'; J.sub = D.stage; } }
        return false;
    }
    if (!lineTick(S, T, fr, final, 1, vIn, lat)) return false;
    J[key] = null;
    J.sub = '';
    return true;
}

// ----------------------------------------------------------------------
// State machine
// ----------------------------------------------------------------------
export function startAuto(S) {
    const A = S.auto;
    if (!A.job && !A.charge && !A.held && !A.queue.some((t) => t.status === 'wait')) return false;
    A.running = true;
    if (A.charge && (A.charge.phase === 'go' || A.charge.phase === 'plan')) { A.charge.phase = 'plan'; A.charge.gen = null; }
    if (A.job) {
        // lanjut setelah jeda: rute lama mungkin tidak valid lagi
        const ph = A.job.phase;
        if (ph === 'go-pick' || ph === 'plan-pick') A.job.phase = 'plan-pick';
        if (ph === 'go-place' || ph === 'plan-place') A.job.phase = 'plan-place';
        A.job.gen = null;
    }
    return true;
}

export function pauseAuto(S) {
    S.auto.running = false;
    S.ctrl = null;
}

export function cancelJob(S) {
    const A = S.auto;
    if (A.charge) { stopCharge(S); pauseAuto(S); return; }   // batal mengecas: tugas yang ditahan kembali (dijeda)
    if (A.job) { A.job.task.status = 'cancel'; A.job.task.msg = tr('ap.cancelled'); }
    A.job = null;
    A.path = null; A.pathVer++;
    pauseAuto(S);
    S.forkTarget = null;
}

function setPath(S, path) {
    S.auto.path = path ? path.map((q) => centerOfAxle(S, q)) : null;
    S.auto.pathVer++;
}

function fail(S, msg) {
    const A = S.auto, t = A.job.task;
    A.lastFail = { phase: A.job.phase, x: S.agv.x, z: S.agv.z, yaw: S.agv.yaw, forkY: S.agv.forkY, steer: S.agv.steer };
    t.status = 'fail';
    t.msg = msg;
    S.notify(tr('ap.failed', { label: t.label, msg }));
    A.job = null;
    setPath(S, null);
    // Simulasi shift: tugas gagal dicatat lalu lanjut (palet yang masih di garpu diletakkan oleh tugas
    // pemulihan dari shift.js); hanya berhenti bila tugas pemulihan itu sendiri gagal
    if (!(S.shift && S.shift.running) || (S.carried.length && t.from.carried)) pauseAuto(S);
}

// ----------------------------------------------------------------------
// Mengecas
// ----------------------------------------------------------------------

// Tombol "ke charger". Mengembalikan pesan error, atau null bila diterima.
export function requestCharge(S) {
    const A = S.auto;
    if (!S.chargers.length) return tr('bt.noCharger');
    if (A.charge) return null;
    if (A.job && S.carried.length) { A.chargeReq = true; S.notify(tr('bt.afterTask'), 'info'); return null; }
    if (!A.job && S.carried.length) return tr('bt.placeFirst');
    const wasRunning = A.running;
    if (A.job) holdJob(S);
    beginCharge(S, true, wasRunning);
    A.running = true;
    return null;
}

function holdJob(S) {
    const A = S.auto, J = A.job;
    J.phase = 'plan-pick';
    J.gen = null; J.F = null; J.tryIdx = 0;
    J.task.status = 'hold';
    A.held = J;
    A.job = null;
    setPath(S, null);
}

function beginCharge(S, manual, resumeAuto = true) {
    const A = S.auto, c = nearestCharger(S);
    A.chargeReq = false;
    A.charge = { c, manual, resumeAuto, target: manual ? 100 : S.cfg.resumeAt, phase: 'lower', gen: null, F: null, replans: 0, tryIdx: 0, side: 0, sides: 0 };
    S.forkTarget = S.carried.length ? TRAVEL_LOAD - S.carried[0].dy : TRAVEL_EMPTY;
    S.notify(tr(manual ? 'bt.goManual' : A.held ? 'bt.goLow' : 'bt.goLowIdle', { n: c.id, soc: S.batt.soc.toFixed(0) }), 'info');
}

// Akhiri job mengecas; tugas yang ditahan kembali menjadi job aktif.
function stopCharge(S) {
    const A = S.auto;
    A.charge = null;
    setPath(S, null);
    if (A.held) { A.job = A.held; A.job.task.status = 'run'; A.held = null; }
}

function failCharge(S, msg) {
    S.notify(tr('bt.chargeFail', { msg }));
    stopCharge(S);
    pauseAuto(S);
}

// Kerangka sumbu pose parkir charger (format sama dengan frame() slot).
const parkFrame = (q) => ({ fx: Math.cos(q.yaw), fz: -Math.sin(q.yaw), rx: Math.sin(q.yaw), rz: Math.cos(q.yaw), yaw: q.yaw });

function tickCharge(S, dt) {
    const A = S.auto, C = A.charge, ctrl = S.ctrl, a = S.agv;
    switch (C.phase) {
        case 'lower':
            ctrl.speed = 0;
            if (S.forkTarget === null) C.phase = 'plan';
            return;
        case 'plan': {
            ctrl.speed = 0;
            if (Math.abs(a.v) > 0.005) return;
            if (chargerAt(S) === C.c) { C.phase = 'charging'; return; }
            if (!C.gen) {
                // Dua tahap: rute ke pose pra-docking sejajar dinding, lalu masuk lurus (fase 'dock').
                // Sisi pertama = sisi tempat AGV berada; bila gagal coba sisi lain, terakhir langsung ke titik parkir.
                const q = C.c.park, fr = parkFrame(q);
                if (!C.sides) C.side = (S.agv.x - q.x) * fr.fx + (S.agv.z - q.z) * fr.fz > 0 ? 1 : -1;
                const pt = PLAN_TRIES[C.tryIdx];
                C.gen = C.sides < 2
                    ? planPath(S, poseOnAxis(q, fr, C.side * CHARGE_PRE), CHARGE_PRE_TOL, pt.margin, pt.maxExpand)
                    : planPath(S, q, CHARGE_TOL, pt.margin, pt.maxExpand);
            }
            const t0 = performance.now();
            let r;
            do { r = C.gen.next(); } while (!r.done && performance.now() - t0 < 6);
            if (!r.done) return;
            C.gen = null;
            if (r.value.error && C.tryIdx < PLAN_TRIES.length - 1) { C.tryIdx++; return; }
            C.tryIdx = 0;
            if (r.value.error && C.sides < 2) { C.sides++; C.side = -C.side; return; }
            if (r.value.error) { failCharge(S, r.value.error); return; }
            setPath(S, r.value.path);
            C.F = makeFollower(r.value.path);
            C.phase = 'go';
            return;
        }
        case 'go': {
            const res = followTick(S, C.F, dt);
            if (res === 'replan' || res === 'stuck') {
                ctrl.speed = 0;
                if (++C.replans > MAX_REPLAN) { failCharge(S, tr('ap.cantFollow', { why: S.blockedBy || tr('ap.deviated') })); return; }
                setPath(S, null);
                C.phase = 'plan';
            } else if (res === 'done') { setPath(S, null); C.phase = C.sides < 2 ? 'dock' : 'settle'; C.blockedT = 0; }
            return;
        }
        case 'dock': {
            // Masuk lurus sepanjang sumbu parkir, pelan, sampai pusat AGV di titik parkir
            const fr = parkFrame(C.c.park);
            if (lineTick(S, C.c.park, fr, 0, -C.side, 0.25)) C.phase = 'settle';
            C.blockedT = S.blockedT > 0 ? C.blockedT + dt : 0;
            if (C.blockedT > 1.0) { ctrl.speed = 0; C.phase = 'plan'; C.replans++; }
            return;
        }
        case 'settle':
            ctrl.speed = 0;
            if (Math.abs(a.v) > 0.005) return;
            if (chargerAt(S) === C.c) { C.phase = 'charging'; S.notify(tr('bt.docked', { n: C.c.id }), 'info'); return; }
            if (++C.replans > MAX_REPLAN) { failCharge(S, tr('bt.notDocked')); return; }
            C.sides = 0;
            C.phase = 'plan';
            return;
        case 'charging':
            ctrl.speed = 0;
            if (chargerAt(S) !== C.c) { C.phase = 'plan'; C.sides = 0; return; }   // dipindah manual saat jeda
            if (S.batt.soc >= C.target - 1e-6) {
                A.charges++;
                S.notify(tr('bt.charged', { soc: S.batt.soc.toFixed(0) }), 'info');
                const pause = C.manual && !C.resumeAuto;
                stopCharge(S);
                if (pause) pauseAuto(S);
            }
            return;
        default:
    }
}

// Satu langkah autopilot; dipanggil tepat sebelum tiap langkah fisika.
export function tickAuto(S, dt = DT) {
    const A = S.auto;
    if (!A || !A.running) return;
    if (!S.ctrl) S.ctrl = { steer: S.agv.steer, speed: 0 };
    const ctrl = S.ctrl, a = S.agv, d = S.dim;

    if (A.charge) { tickCharge(S, dt); return; }
    const B = S.batt;
    if (B && B.soc <= 0) { pauseAuto(S); S.notify(tr('bt.empty')); return; }
    const low = B && B.soc < S.cfg.chargeAt;
    if (low && !S.chargers.length && !A.warnedLow) { A.warnedLow = true; S.notify(tr('bt.lowNoCharger')); }
    const canCharge = S.chargers.length > 0;
    // Tugas yang belum membawa palet ditahan saat baterai lemah
    if (A.job && low && canCharge && !S.carried.length && HOLDABLE.has(A.job.phase)) { holdJob(S); beginCharge(S, false); return; }
    if (!A.job && A.held) { A.job = A.held; A.held = null; A.job.task.status = 'run'; }
    if (!A.job && canCharge && (A.chargeReq || low)) { beginCharge(S, A.chargeReq); return; }

    if (!A.job) {
        const t = A.queue.find((x) => x.status === 'wait');
        if (!t) {
            // Simulasi shift berjalan: tunggu tugas berikutnya dari dispatcher (shift.js), jangan berhenti
            if (S.shift && S.shift.running) { ctrl.speed = 0; return; }
            pauseAuto(S);
            S.notify(tr('ap.allDone'), 'info');
            return;
        }
        const r = resolveTask(S, t);
        A.job = { task: t, phase: 'plan-pick', gen: null, F: null, replans: 0, blockedT: 0, ...r };
        if (r.recover) { A.job.x0 = a.x; A.job.z0 = a.z; S.forkTarget = Math.min(d.maxLift, a.forkY + 0.06); }
        t.status = 'run';
        t.msg = '';
        t.elapsed = 0;   // s waktu simulasi, tanpa waktu merencanakan rute (bergantung kecepatan PC)
        t.dist = 0;      // m jarak tempuh AGV
        t.energy = 0;    // kWh energi baterai terpakai (tanpa waktu merencanakan rute)
        if (r.error) { fail(S, r.error); return; }
        t.label = `${r.srcAddr} → ${r.dstAddr}`;
        S.forkTarget = TRAVEL_EMPTY;
    }
    const J = A.job;
    if (!J.phase.startsWith('plan')) {
        J.task.elapsed += dt;
        J.task.dist += Math.abs(a.v) * dt;
        if (B) J.task.energy += B.drawW * dt / 3.6e6;
    }
    const tipX = d.L / 2 + MAST_T + d.forkLen;
    const waitFork = () => S.forkTarget === null;

    // Terhalang terlalu lama saat manuver lurus -> gagal
    if ((J.phase.startsWith('insert') && J.sub !== 'back') || J.phase.startsWith('retract')) {
        J.blockedT = S.blockedT > 0 ? J.blockedT + dt : 0;
        if (J.blockedT > 1.0) { fail(S, tr('ap.blocked', { why: S.blockedBy })); return; }
    }

    switch (J.phase) {
        case 'plan-pick':
        case 'plan-place': {
            ctrl.speed = 0;
            if (Math.abs(a.v) > 0.005) return;
            const pick = J.phase === 'plan-pick';
            if (!J.gen) {
                const T = pick ? J.srcT : J.dstT, fr = pick ? J.srcFr : J.dstFr;
                const goal = pick
                    ? poseOnAxis(T, fr, -(d.pd / 2 + PRE_GAP + tipX))
                    : poseOnAxis(T, fr, -J.lx - (d.pd + PRE_GAP), -J.lz);
                const pt = PLAN_TRIES[J.tryIdx || 0];
                J.gen = planPath(S, goal, GOAL_TOL, pt.margin, pt.maxExpand);
                // mode rute yang dipakai tugas ini; 'mixed' bila diganti di tengah tugas
                const mode = S.cfg.routeMode;
                J.task.mode = !J.task.mode || J.task.mode === mode ? mode : 'mixed';
            }
            const t0 = performance.now();
            let r;
            do { r = J.gen.next(); } while (!r.done && performance.now() - t0 < 6);
            if (!r.done) return;
            J.gen = null;
            if (r.value.error && (J.tryIdx || 0) < PLAN_TRIES.length - 1) { J.tryIdx = (J.tryIdx || 0) + 1; return; }
            J.tryIdx = 0;
            if (r.value.error) { fail(S, `${r.value.error} (${pick ? J.srcAddr : J.dstAddr})`); return; }
            setPath(S, r.value.path);
            J.F = makeFollower(r.value.path);
            J.phase = pick ? 'go-pick' : 'go-place';
            return;
        }
        case 'go-pick':
        case 'go-place': {
            const res = followTick(S, J.F, dt);
            const pick = J.phase === 'go-pick';
            if (res === 'replan' || res === 'stuck') {
                ctrl.speed = 0;
                if (++J.replans > MAX_REPLAN) { fail(S, tr('ap.cantFollow', { why: S.blockedBy || tr('ap.deviated') })); return; }
                setPath(S, null);
                if (res === 'stuck') {
                    // menempel rintangan: mundur sedikit berlawanan arah gerak, lalu rencanakan ulang
                    J.backoff = { dir: -J.F.segs[J.F.k].dir, x: a.x, z: a.z, t: 0 };
                    J.phase = pick ? 'backoff-pick' : 'backoff-place';
                } else J.phase = pick ? 'plan-pick' : 'plan-place';
            } else if (res === 'done') {
                setPath(S, null);
                if (pick) { S.forkTarget = J.pickHeight; J.phase = 'fork-pick'; } else { S.forkTarget = J.placeFork; J.phase = 'raise'; }
            }
            return;
        }
        case 'backoff-pick':
        case 'backoff-place': {
            const B = J.backoff;
            B.t += dt;
            const moved = Math.hypot(a.x - B.x, a.z - B.z);
            const stop = moved >= 0.15 || B.t > 3 || (B.t > 0.3 && S.blockedT > 0);
            ctrl.speed = stop ? 0 : B.dir * 0.1;
            if (stop && Math.abs(a.v) < 0.005) J.phase = J.phase === 'backoff-pick' ? 'plan-pick' : 'plan-place';
            return;
        }
        case 'fork-pick':
            ctrl.speed = 0;
            if (waitFork()) J.phase = 'insert-pick';
            return;
        case 'insert-pick':
            if (dock(S, J, J.srcT, J.srcFr, -(d.pd / 2 + ENTRY_GAP + tipX), -(d.pd / 2 + FINAL_GAP + d.L / 2 + MAST_T), 0, 0.25, pickTol(d))) {
                S.forkTarget = J.pickFork;
                J.phase = 'lift';
            }
            return;
        case 'lift':
            ctrl.speed = 0;
            if (!waitFork()) return;
            if (!S.carried.length) { fail(S, tr('ap.liftFail', { why: S.lastNotice || tr('ap.noPocket') })); return; }
            J.lx = S.carried[0].lx;
            J.lz = S.carried[0].lz;
            J.dy = S.carried[0].dy;
            J.phase = 'retract-pick';
            return;
        case 'retract-pick': {
            const along0 = (a.x - J.srcT.x) * J.srcFr.fx + (a.z - J.srcT.z) * J.srcFr.fz;
            J.retractTo ??= along0 - (d.pd + 0.1);
            if (lineTick(S, J.srcT, J.srcFr, J.retractTo, -1, 0.3)) {
                J.retractTo = undefined;
                S.forkTarget = TRAVEL_LOAD - J.dy;
                J.phase = 'lower-travel';
            }
            return;
        }
        case 'lower-travel':
            ctrl.speed = 0;
            if (waitFork()) J.phase = 'plan-place';
            return;
        case 'recover':
            // angkat sedikit (bebas dari tumpuan), lalu mundur lurus ~1 palet keluar dari slot
            if (!waitFork()) { ctrl.speed = 0; return; }
            ctrl.steer = 0;
            ctrl.speed = -0.3;
            J.blockedT = S.blockedT > 0 ? J.blockedT + dt : 0;
            if (Math.hypot(a.x - J.x0, a.z - J.z0) > d.pd + 0.3 || J.blockedT > 1.0) {
                ctrl.speed = 0;
                J.blockedT = 0;
                S.forkTarget = TRAVEL_LOAD - J.dy;
                J.phase = 'lower-travel';
            }
            return;
        case 'raise':
            ctrl.speed = 0;
            if (waitFork()) J.phase = 'insert-place';
            return;
        case 'insert-place':
            if (dock(S, J, J.dstT, J.dstFr, -J.lx - d.pd - ENTRY_GAP, -J.lx, -J.lz, 0.25)) {
                S.forkTarget = Math.max(0, J.h - J.dy - 0.1);
                J.phase = 'drop';
            }
            return;
        case 'drop':
            ctrl.speed = 0;
            if (!waitFork()) return;
            if (S.carried.length) { fail(S, tr('ap.placeFail', { why: S.lastNotice || tr('ap.notLowered') })); return; }
            J.phase = 'retract-place';
            return;
        case 'retract-place':
            if (lineTick(S, J.dstT, J.dstFr, -(d.pd / 2 + 0.1 + tipX), -1, 0.3, -J.lz)) {
                S.forkTarget = TRAVEL_EMPTY;
                J.phase = 'park';
            }
            return;
        case 'park':
            ctrl.speed = 0;
            if (!waitFork()) return;
            J.task.status = 'done';
            J.task.msg = '';
            S.notify(tr('ap.done', { label: J.task.label, time: fmtDuration(J.task.elapsed), dist: J.task.dist.toFixed(1) }), 'info');
            A.job = null;
            return;
        default:
    }
}
