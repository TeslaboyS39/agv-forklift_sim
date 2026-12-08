// Mode otomatis: antrian tugas "pindahkan palet dari alamat X ke slot Y".
// Tiap tugas dijalankan sebagai state machine:
//   rencana rute -> jalan -> setel garpu -> masuk lurus -> angkat -> mundur -> turunkan ke posisi jalan
//   -> rencana rute -> jalan -> naikkan muatan -> masuk lurus -> letakkan -> mundur -> rapikan garpu.
// Autopilot hanya mengisi S.ctrl (target kemudi & kecepatan) dan S.forkTarget; fisika tetap
// memutuskan tabrakan, pengambilan, dan peletakan seperti mode manual.
import { clamp } from './utils.js';
import { MAST_T, TINE_T, MAX_STEER, DT } from './constants.js';
import { angleDiffMod } from './geometry.js';
import { planPath, centerOfAxle } from './planner.js';
import { collectChain, effectiveCapacity } from './physics.js';
import { stackAt, levelOf } from './address.js';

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

export const PHASE_TEXT = {
    'plan-pick': 'Merencanakan rute ke asal',
    'go-pick': 'Menuju asal',
    'fork-pick': 'Menyetel tinggi garpu',
    'insert-pick': 'Mendekati palet',
    'realign-pick': 'Meluruskan posisi',
    'enter-pick': 'Memasukkan garpu',
    lift: 'Mengangkat',
    'retract-pick': 'Mundur dari slot asal',
    'lower-travel': 'Menurunkan muatan ke posisi jalan',
    'plan-place': 'Merencanakan rute ke tujuan',
    'go-place': 'Menuju tujuan',
    'backoff-pick': 'Mundur dari rintangan',
    'backoff-place': 'Mundur dari rintangan',
    raise: 'Menaikkan muatan',
    'insert-place': 'Mendekati slot tujuan',
    'realign-place': 'Meluruskan posisi',
    'enter-place': 'Masuk ke slot tujuan',
    drop: 'Meletakkan',
    'retract-place': 'Mundur dari slot tujuan',
    park: 'Merapikan garpu',
};

export function createAuto() {
    return { running: false, queue: [], job: null, seq: 0, path: null, pathVer: 0 };
}

// ----------------------------------------------------------------------
// Alamat & tugas
// ----------------------------------------------------------------------
const ADDR_RE = /^\s*([A-Za-z]+)\s*-?\s*(\d+)\s*(?:-\s*(\d+))?\s*$/;

// "A-05-2", "a5-2", "B-07" -> { slot, level|null } atau { error }.
export function parseAddress(S, text) {
    const m = ADDR_RE.exec(text || '');
    if (!m) return { error: `Alamat "${text || ''}" tidak valid (contoh: A-05-2).` };
    const lay = S.layout, label = m[1].toUpperCase(), bay = +m[2];
    const ri = lay.rows.findIndex((r) => r.label === label);
    if (ri < 0 || bay < 1 || bay > lay.nx) return { error: `Slot ${label}-${m[2]} tidak ada di gudang ini.` };
    const level = m[3] ? +m[3] : null;
    if (level !== null && (level < 1 || level > S.cfg.maxLevels)) return { error: `Level harus 1 sampai ${S.cfg.maxLevels}.` };
    return { slot: lay.slots[ri * lay.nx + bay - 1], level };
}

export function addTask(S, fromText, toText) {
    const from = parseAddress(S, fromText);
    if (from.error) return { error: `Asal: ${from.error}` };
    const to = parseAddress(S, toText);
    if (to.error) return { error: `Tujuan: ${to.error}` };
    if (from.slot === to.slot) return { error: 'Asal dan tujuan tidak boleh slot yang sama.' };
    const A = S.auto;
    const fmt = (p) => p.slot.id + (p.level ? `-${p.level}` : '');
    const task = { id: ++A.seq, from, to, label: `${fmt(from)} → ${fmt(to)}`, status: 'wait', msg: '' };
    A.queue.push(task);
    return { task };
}

export function removeTask(S, id) {
    const A = S.auto;
    if (A.job && A.job.task.id === id) return false;
    A.queue = A.queue.filter((t) => t.id !== id);
    return true;
}

export const clearFinished = (S) => { S.auto.queue = S.auto.queue.filter((t) => t.status === 'wait' || t.status === 'run'); };

// Cek kelayakan tugas terhadap kondisi gudang saat ini (dipanggil saat tugas mulai).
function resolveTask(S, t) {
    const d = S.dim, c = S.cfg;
    const pocket = d.pocketTop - TINE_T;
    if (S.carried.length) return { error: 'AGV masih membawa muatan, letakkan dulu' };

    const src = stackAt(S, t.from.slot);
    if (!src.length) return { error: `slot ${t.from.slot.id} kosong` };
    const L = t.from.level ? src.find((M) => levelOf(S, M.bottom) === t.from.level) : src[src.length - 1];
    if (!L) return { error: `tidak ada palet di ${t.from.slot.id}-${t.from.level}` };
    if (angleDiffMod(L.yaw, Math.PI / 2) > 4 * DEG) return { error: 'palet asal miring, ambil secara manual' };
    const chain = collectChain(S, L);
    const mass = chain.reduce((m, M) => m + M.mass, 0);
    const pickFork = L.bottom + pocket + LIFT_CLEAR;
    const capPick = effectiveCapacity(S, d.pd / 2, pickFork);
    if (mass > capPick) return { error: `beban ${Math.round(mass)} kg (${chain.length} palet) melebihi kapasitas ${Math.round(capPick)} kg` };

    const dst = stackAt(S, t.to.slot);
    const top = dst[dst.length - 1] || null;
    const level = top ? levelOf(S, top.bottom) + 1 : 1;
    if (t.to.level && t.to.level !== level) return { error: `${t.to.slot.id}-${t.to.level} tidak bisa, palet akan berada di level ${level}` };
    if (level + chain.length - 1 > c.maxLevels) return { error: `tumpukan ${t.to.slot.id} akan melebihi ${c.maxLevels} level` };
    if (top && angleDiffMod(top.yaw, Math.PI / 2) > 4 * DEG) return { error: 'tumpukan tujuan miring' };
    const h = top ? top.bottom + d.loadH : 0;
    const placeFork = h + LIFT_CLEAR + pocket;
    if (placeFork > d.maxLift + 1e-6) return { error: `tujuan terlalu tinggi untuk garpu (maks ${d.maxLift.toFixed(2)} m)` };
    const capPlace = effectiveCapacity(S, d.pd / 2, placeFork);
    if (mass > capPlace) return { error: `kapasitas pada ketinggian ${placeFork.toFixed(2)} m hanya ${Math.round(capPlace)} kg` };

    return {
        L, chain, mass, h,
        srcAddr: `${t.from.slot.id}-${levelOf(S, L.bottom)}`,
        dstAddr: `${t.to.slot.id}-${level}`,
        srcT: { x: L.x, z: L.z }, srcFr: frame(t.from.slot.face),
        dstT: top ? { x: top.x, z: top.z } : { x: t.to.slot.x, z: t.to.slot.z }, dstFr: frame(t.to.slot.face),
        pickHeight: L.bottom + pocket / 2,
        pickFork,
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

// Tahap dekat -> cek lurus -> (mundur & ulangi | masuk). Mengembalikan true saat sudah masuk penuh.
function dock(S, J, T, fr, entry, final, lat, vIn) {
    const key = 'dock';
    if (!J[key]) J[key] = { stage: 'approach', tries: 0 };
    const D = J[key];
    if (D.stage === 'approach') {
        if (!lineTick(S, T, fr, entry, 1, 0.3, lat)) return false;
        const e = axisErr(S, T, fr, lat);
        if (Math.abs(e.lat) <= ALIGN_LAT && Math.abs(e.yaw) <= ALIGN_YAW) D.stage = 'enter';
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
    if (!A.job && !A.queue.some((t) => t.status === 'wait')) return false;
    A.running = true;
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
    if (A.job) { A.job.task.status = 'cancel'; A.job.task.msg = 'dibatalkan'; }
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
    S.notify(`Tugas ${t.label} gagal: ${msg}.`);
    A.job = null;
    setPath(S, null);
    pauseAuto(S);
}

// Satu langkah autopilot; dipanggil tepat sebelum tiap langkah fisika.
export function tickAuto(S, dt = DT) {
    const A = S.auto;
    if (!A || !A.running) return;
    if (!S.ctrl) S.ctrl = { steer: S.agv.steer, speed: 0 };
    const ctrl = S.ctrl, a = S.agv, d = S.dim;

    if (!A.job) {
        const t = A.queue.find((x) => x.status === 'wait');
        if (!t) {
            pauseAuto(S);
            S.notify('Semua tugas selesai.', 'info');
            return;
        }
        const r = resolveTask(S, t);
        A.job = { task: t, phase: 'plan-pick', gen: null, F: null, replans: 0, blockedT: 0, ...r };
        t.status = 'run';
        t.msg = '';
        if (r.error) { fail(S, r.error); return; }
        t.label = `${r.srcAddr} → ${r.dstAddr}`;
        S.forkTarget = TRAVEL_EMPTY;
    }
    const J = A.job;
    const tipX = d.L / 2 + MAST_T + d.forkLen;
    const waitFork = () => S.forkTarget === null;

    // Terhalang terlalu lama saat manuver lurus -> gagal
    if ((J.phase.startsWith('insert') && J.sub !== 'back') || J.phase.startsWith('retract')) {
        J.blockedT = S.blockedT > 0 ? J.blockedT + dt : 0;
        if (J.blockedT > 1.0) { fail(S, `terhalang (${S.blockedBy})`); return; }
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
                const tr = PLAN_TRIES[J.tryIdx || 0];
                J.gen = planPath(S, goal, GOAL_TOL, tr.margin, tr.maxExpand);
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
                if (++J.replans > MAX_REPLAN) { fail(S, `tidak bisa mengikuti rute (${S.blockedBy || 'menyimpang'})`); return; }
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
            if (dock(S, J, J.srcT, J.srcFr, -(d.pd / 2 + ENTRY_GAP + tipX), -(d.pd / 2 + FINAL_GAP + d.L / 2 + MAST_T), 0, 0.25)) {
                S.forkTarget = J.pickFork;
                J.phase = 'lift';
            }
            return;
        case 'lift':
            ctrl.speed = 0;
            if (!waitFork()) return;
            if (!S.carried.length) { fail(S, `gagal mengangkat: ${S.lastNotice || 'garpu tidak masuk ke pocket'}`); return; }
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
            if (S.carried.length) { fail(S, `gagal meletakkan: ${S.lastNotice || 'muatan tidak turun'}`); return; }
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
            S.notify(`Tugas selesai: ${J.task.label}`, 'info');
            A.job = null;
            return;
        default:
    }
}
