// Simulasi operasional satu shift (fungsi murni, tanpa Three.js / DOM).
// Kejadian terjadwal (interval ± jitter acak):
//   - truk inbound datang membawa N palet -> muncul di slot zona IN (menunggu bila IN penuh)
//   - order outbound masuk berisi N palet -> palet stok dipesan untuk dipicking
//   - truk outbound mengambil semua palet siap kirim di zona OUT
//   - permintaan clustering (pindah satu palet antar lokasi storage)
// Dispatcher memberi AGV satu tugas setiap kali AGV bebas: pekerjaan yang paling lama menunggu dulu.
//   load (STG->OUT), putaway (STG->storage), unload (IN->STG), pick (storage->STG), cluster (storage->storage)
// Staging adalah area kerja manusia: palet dari IN harus di-unpacking dan palet order harus di-packing
// (stretch wrap, label) dulu sebelum AGV boleh mengambilnya lagi. Jumlah pekerja terbatas; palet antre
// ke pekerja yang paling cepat bebas (L.work = { kind, start, end }). Staging tidak ditumpuk.
// Palet diberi status L.flow: 'in' (baru datang, belum disimpan), 'stock', 'out' (dipesan, menuju truk).
// Dunia 3D disentuh lewat hook yang dipasang main.js: S.spawnLoad, S.removeLoad, S.openDoor.
import { stackAt, levelOf } from './address.js';
import { PALLET_MASS } from './constants.js';
import { obb, obbOverlap } from './geometry.js';
import { agvShapes } from './physics.js';
import { pushTask, parkIdle, interruptCharge } from './autopilot.js';
import { bindUnit, saveUnit, unitShapes } from './fleet.js';
import { levelBottom } from './rack.js';

export const FLOWS = ['unload', 'putaway', 'cluster', 'pick', 'load'];
// Kelas perputaran barang (ABC): A = fast, B = medium, C = slow moving. Porsi palet & bobot permintaan
// (peluang dipicking per palet) mengikuti pola Pareto: ~20% palet A menerima ~60% picking.
export const ABC = ['A', 'B', 'C'];
const ABC_SHARE = { A: 0.2, B: 0.3, C: 0.5 };
const ABC_WEIGHT = { A: 8, B: 3, C: 1 };
// Kebijakan slotting saat putaway: 'abc' (A dekat staging/outbound), 'nearest' (slot kosong terdekat),
// 'random' (slot kosong acak).
export const SLOTTING = ['abc', 'nearest', 'random'];
// Divalidasi untuk buta warna (urutan tumpukan ini) di permukaan gelap; unload/putaway/load = warna zona
export const FLOW_COLOR = { unload: '#338ced', putaway: '#00a888', cluster: '#d28e05', pick: '#9887ef', load: '#e76624' };
export const STATE_COLOR = { work: '#338ced', charge: '#0aac23', idle: '#5d656f' };
export const STATES = ['work', 'charge', 'idle'];
const STG_BONUS = { load: 600, putaway: 600 };   // s: staging dikosongkan lebih dulu (buffer kecil)
const SAMPLE_EVERY = 60;      // s waktu sim antar sampel deret waktu
const HEAT_RES = 0.5;         // m per sel heatmap lalu lintas
const KEEP_FINISHED = 40;     // tugas selesai yang tetap tampil di antrian

export function defaultShiftCfg() {
    return { start: '08:00', end: '16:00', inEvery: 20, inQty: 2, orderEvery: 20, orderQty: 2, shipEvery: 30, clusterEvery: 30, jitter: 20, unpackMin: 6, packMin: 8, workers: 2, slotting: 'abc' };
}

const hm = (s) => { const [h, m] = String(s).split(':').map(Number); return ((h || 0) * 60 + (m || 0)) * 60; };

// Durasi shift (s); melewati tengah malam bila jam selesai <= jam mulai.
export const shiftDuration = (sc) => { const d = hm(sc.end) - hm(sc.start); return d > 0 ? d : d + 86400; };

// Kunci i18n masalah yang mencegah shift dimulai, atau null.
export function shiftProblem(S, sc) {
    const zc = S.layout.zoneCount;
    if (!zc.in || !zc.stg || !zc.out) return 'sh.needZones';
    if (!S.layout.slots.some((s) => !s.zone)) return 'sh.needStorage';
    for (const k of ['inEvery', 'orderEvery', 'shipEvery', 'clusterEvery']) if (!(sc[k] > 0)) return 'sh.badInterval';
    if (!(sc.inQty >= 1) || !(sc.orderQty >= 1)) return 'sh.badQty';
    if (!(sc.unpackMin >= 0) || !(sc.packMin >= 0) || !(sc.workers >= 1)) return 'sh.badWork';
    return null;
}

// RNG ber-seed: shift yang di-reset lalu dimulai lagi dengan seed sama mendapat pola kedatangan truk,
// order, kelas ABC dan durasi kerja yang identik, sehingga perbandingan antar-parameter adil.
let rand = Math.random;
function mulberry32(a) {
    return () => {
        a |= 0; a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Snapshot kondisi gudang (data murni) untuk tombol Reset: palet, pose AGV, baterai, waktu.
export function takeSnapshot(S, seed) {
    const idx = new Map(S.loads.map((L, i) => [L, i]));
    return {
        seed, time: S.time,
        loads: S.loads.filter((L) => !L.carried).map((L) => ({ x: L.x, z: L.z, yaw: L.yaw, bottom: L.bottom, mass: L.mass, sup: L.supportedBy ? idx.get(L.supportedBy) : null, i: idx.get(L) })),
        agv: { x: S.agv.x, z: S.agv.z, yaw: S.agv.yaw, forkY: S.agv.forkY },
        batt: { ...S.batt, charger: null },
        units: (S.fleet || []).map((u) => ({ agv: { x: u.agv.x, z: u.agv.z, yaw: u.agv.yaw, forkY: u.agv.forkY }, batt: { ...u.batt, charger: null } })),
    };
}

const jit = (sh, minutes) => minutes * 60 * (1 + (rand() * 2 - 1) * sh.cfg.jitter / 100);

export function startShift(S, sc, seed = (Math.random() * 2 ** 31) | 0) {
    const d = S.dim;
    rand = mulberry32(seed);
    const nx = Math.ceil(d.AL / HEAT_RES), nz = Math.ceil(d.AW / HEAT_RES);
    const sh = {
        cfg: { ...sc }, seed, running: true, finished: false, t0: S.time, dur: shiftDuration(sc), startSec: hm(sc.start),
        next: { in: S.time, order: S.time + jit({ cfg: sc }, sc.orderEvery) / 2, ship: S.time + sc.shipEvery * 60, cluster: S.time + sc.clusterEvery * 60 },
        waitingIn: [], orders: [], pendingPicks: [], clusterReq: 0, orderSeq: 0, truckSeq: 0, dispatchT: 0,
        workers: new Array(Math.max(1, Math.round(sc.workers))).fill(S.time),   // waktu tiap pekerja staging bebas
        stats: {
            samples: [], stateT: { work: 0, charge: 0, idle: 0 }, flowDone: Object.fromEntries(FLOWS.map((f) => [f, 0])),
            failed: 0, hourly: [], hourlyState: [], tasks: [], dockToStock: [], orderReady: [], dockWait: [],
            stgWait: [], workBusy: 0, unpacked: 0, packed: 0,
            arrived: 0, shipped: 0, ordersIn: 0, ordersDone: 0, heat: new Float32Array(nx * nz), heatNx: nx, heatNz: nz, heatRes: HEAT_RES, sampleT: 0,
        },
    };
    S.shift = sh;
    classifySlots(S);
    // Stok awal: gudang yang memakai ABC sudah tertata (80% palet di kelas lokasinya); kebijakan lain acak
    for (const L of S.loads) {
        const s = slotOfLoad(S, L);
        L.flow = s && s.zone === 'in' ? 'in' : 'stock';
        if (L.flow === 'in') L.arrivedAt = S.time;
        L.abc = sc.slotting === 'abc' && s && !s.zone && rand() < 0.8 ? sh.slotClass.get(s) : randomAbc();
    }
    for (const u of units(S)) u.auto.running = true;   // seluruh armada ikut bekerja
    sample(S);
    sh.stats.capStart = capacity(S);
    return sh;
}

export function stopShift(S, finished = false) {
    const sh = S.shift;
    if (!sh) return;
    if (sh.running) sh.stats.capEnd = capacity(S);
    sh.running = false;
    sh.finished = finished;
    sh.endT = S.time;
}

function randomAbc() {
    const r = rand();
    return r < ABC_SHARE.A ? 'A' : r < ABC_SHARE.A + ABC_SHARE.B ? 'B' : 'C';
}

// Kelas lokasi storage: diurutkan menurut jarak ke slot staging/outbound terdekat; porsi posisi terdekat
// = kelas A, berikutnya B, sisanya C (porsi sama dengan porsi palet).
function classifySlots(S) {
    const sh = S.shift, exits = S.layout.slots.filter((s) => s.zone === 'stg' || s.zone === 'out');
    const store = storageSlots(S);
    const dist = new Map(store.map((s) => [s, exits.length ? Math.min(...exits.map((e) => Math.hypot(e.x - s.x, e.z - s.z))) : 0]));
    const sorted = [...store].sort((p, q) => dist.get(p) - dist.get(q));
    sh.slotClass = new Map();
    sorted.forEach((s, i) => {
        const f = i / Math.max(1, sorted.length);
        sh.slotClass.set(s, f < ABC_SHARE.A ? 'A' : f < ABC_SHARE.A + ABC_SHARE.B ? 'B' : 'C');
    });
    sh.slotDist = dist;
}

// Kapasitas gudang: posisi palet & terisi per area (storage = level per slot; staging 1 per slot).
export function capacity(S) {
    const out = {};
    for (const area of ['store', 'in', 'stg', 'out']) {
        const slots = area === 'store' ? storageSlots(S) : zoneSlots(S, area);
        const per = area === 'stg' ? 1 : S.cfg.maxLevels;
        let used = 0;
        for (const s of slots) used += stackAt(S, s).length;
        out[area] = { used, cap: slots.length * per };
    }
    const sh = S.shift;
    if (sh && sh.slotClass) {   // palet stok di kelas lokasi yang tidak sesuai kelas barangnya
        let n = 0, bad = 0;
        for (const s of storageSlots(S)) for (const L of stackAt(S, s)) { n++; if (L.abc && L.abc !== sh.slotClass.get(s)) bad++; }
        out.misplaced = n ? bad / n : 0;
    }
    return out;
}

// Jam dinding shift (detik sejak 00:00) untuk waktu sim t.
export const clockOf = (sh, t) => (sh.startSec + (t - sh.t0)) % 86400;

// ----------------------------------------------------------------------

function slotOfLoad(S, L) {
    let best = null;
    for (const s of S.layout.slots) if (Math.abs(s.x - L.x) <= S.dim.pw / 2 && Math.abs(s.z - L.z) <= S.dim.pd / 2) { best = s; break; }
    return best;
}

// Palet yang bisa diambil di slot: rak = semua level, tumpukan lantai = paling atas saja.
function accessible(S, slot) {
    const st = stackAt(S, slot);
    if (!st.length) return [];
    return slot.rack ? st : [st[st.length - 1]];
}

// Level tujuan berikutnya di slot (null bila penuh).
function nextLevel(S, slot) {
    const st = stackAt(S, slot), max = S.cfg.maxLevels;
    if (slot.zone === 'stg') return st.length ? null : 1;   // area kerja: satu palet per slot
    if (slot.rack) {
        const used = new Set(st.map((L) => levelOf(S, L.bottom, slot)));
        for (let k = 1; k <= max; k++) if (!used.has(k)) return k;
        return null;
    }
    const lv = st.length ? levelOf(S, st[st.length - 1].bottom, slot) : 0;
    return lv < max ? lv + 1 : null;
}

// Slot tujuan di antara `slots` dengan level kosong terendah, lalu terdekat ke (x, z).
function bestDest(S, slots, x, z, exclude = null) {
    let best = null, key = Infinity;
    for (const s of slots) {
        if (s === exclude || avoided(S, s)) continue;
        const lv = nextLevel(S, s);
        if (!lv) continue;
        const k = lv * 1000 + Math.hypot(s.x - x, s.z - z);
        if (k < key) { key = k; best = s; }
    }
    return best;
}

const zoneSlots = (S, z) => S.layout.slots.filter((s) => s.zone === z);
const storageSlots = (S) => S.layout.slots.filter((s) => !s.zone);

// Palet yang bisa diambil dari kumpulan slot dengan status flow tertentu (urut terdekat ke AGV).
function sources(S, slots, flow) {
    const out = [];
    for (const s of slots) if (!avoided(S, s)) for (const L of accessible(S, s)) if (L.flow === flow && !L.skip && !busyWork(S, L)) out.push({ slot: s, L });
    const a = S.agv;
    return out.sort((p, q) => Math.hypot(p.slot.x - a.x, p.slot.z - a.z) - Math.hypot(q.slot.x - a.x, q.slot.z - a.z));
}

// Slot yang baru saja membuat tugas gagal (mis. jalan aksesnya tertutup) dihindari sementara.
const AVOID_S = 1800;
const AVOID_FLEET_S = 300;
const avoided = (S, s) => {
    const sh = S.shift, t = sh.avoid && sh.avoid.get(s);
    return (t !== undefined && S.time < t) || Boolean(sh.reserved && sh.reserved.has(s));   // reserved = dipakai tugas lain (armada)
};

// Palet masih dikerjakan / menunggu pekerja di staging.
export const busyWork = (S, L) => Boolean(L.work && S.time < L.work.end);

// Palet tiba di staging: antre ke pekerja yang paling cepat bebas.
function startWork(S, L) {
    const sh = S.shift, c = sh.cfg;
    const kind = L.flow === 'out' ? 'pack' : 'unpack';
    if (L.work && L.work.kind === kind) return;                 // sudah pernah (mis. dipindah ulang)
    const dur = (kind === 'pack' ? c.packMin : c.unpackMin) * 60 * (1 + (rand() * 2 - 1) * c.jitter / 100);
    let w = 0;
    for (let k = 1; k < sh.workers.length; k++) if (sh.workers[k] < sh.workers[w]) w = k;
    const start = Math.max(S.time, sh.workers[w]);
    sh.workers[w] = start + dur;
    L.work = { kind, start, end: start + dur, at: S.time };
    sh.stats.stgWait.push(start - S.time);
    sh.stats.workBusy += dur;
    sh.stats[kind === 'pack' ? 'packed' : 'unpacked']++;
}

const pick = (arr) => arr[Math.floor(rand() * arr.length)];

// Satu tugas berikutnya, atau null bila tidak ada pekerjaan yang bisa dikerjakan.
// Dipilih pekerjaan yang paling lama menunggu (FIFO antar flow) supaya inbound dan outbound sama-sama
// terlayani saat gudang sibuk; flow yang mengosongkan staging mendapat bonus, clustering hanya saat senggang.
function nextTask(S) {
    const sh = S.shift, now = S.time;
    const stg = zoneSlots(S, 'stg'), store = storageSlots(S);
    const orderT = (id) => { const o = sh.orders.find((q) => q.id === id); return o ? o.t : now; };
    const cand = [];
    const add = (flow, src, dst, age) => { if (src && dst) cand.push({ flow, src, dst, score: age + (STG_BONUS[flow] || 0) }); };
    for (const src of sources(S, stg, 'out').slice(0, 1)) add('load', src, bestDest(S, zoneSlots(S, 'out'), src.slot.x, src.slot.z), now - orderT(src.L.order));
    for (const src of sources(S, stg, 'in').slice(0, 1)) add('putaway', src, putawayDest(S, src), now - (src.L.arrivedAt ?? now));
    for (const src of sources(S, zoneSlots(S, 'in'), 'in').slice(0, 1)) add('unload', src, bestDest(S, stg, src.slot.x, src.slot.z), now - (src.L.arrivedAt ?? now));
    if (sh.pendingPicks.length) {
        // permintaan mengikuti kelas barang: palet fast moving lebih sering dipesan
        const src = weighted(sources(S, store, 'stock'), (q) => ABC_WEIGHT[q.L.abc] || 1);
        if (src) add('pick', src, bestDest(S, stg, src.slot.x, src.slot.z), now - orderT(sh.pendingPicks[0]));
    }
    if (!cand.length && sh.clusterReq) {
        if (sh.cfg.slotting === 'abc') {
            // re-slotting: palet yang paling salah tempat (A jauh / C dekat) dipindah ke kelas lokasinya
            const rank = { A: 0, B: 1, C: 2 };
            const mis = sources(S, store, 'stock').filter((q) => q.L.abc !== sh.slotClass.get(q.slot))
                .sort((p, q) => Math.abs(rank[q.L.abc] - rank[sh.slotClass.get(q.slot)]) - Math.abs(rank[p.L.abc] - rank[sh.slotClass.get(p.slot)]));
            for (const src of mis.slice(0, 5)) {
                const dst = classDest(S, src.L.abc, src.slot.x, src.slot.z, src.slot, true);
                if (dst) { add('cluster', src, dst, 0); break; }
            }
        } else {
            const src = pick(sources(S, store, 'stock'));
            if (src) add('cluster', src, pick(store.filter((s) => s !== src.slot && nextLevel(S, s))), 0);
        }
    }
    if (!cand.length) return null;
    const c = cand.reduce((p, q) => (q.score > p.score ? q : p));
    const meta = { flow: c.flow, L: c.src.L };
    if (c.flow === 'pick') { meta.order = sh.pendingPicks.shift(); c.src.L.flow = 'out'; }
    if (c.flow === 'cluster') sh.clusterReq--;
    return pushTask(S, { slot: c.src.slot, level: levelOf(S, c.src.L.bottom, c.src.slot) }, { slot: c.dst, level: null }, meta);
}

// Pilih acak berbobot.
function weighted(arr, w) {
    if (!arr.length) return null;
    let tot = 0;
    for (const q of arr) tot += w(q);
    let r = rand() * tot;
    for (const q of arr) { r -= w(q); if (r <= 0) return q; }
    return arr[arr.length - 1];
}

// Slot storage dengan level kosong di kelas lokasi tertentu (lalu kelas terdekat bila penuh).
function classDest(S, cls, x, z, exclude = null, strict = false) {
    const sh = S.shift, store = storageSlots(S);
    const order = { A: ['A', 'B', 'C'], B: ['B', 'A', 'C'], C: ['C', 'B', 'A'] }[cls] || ['A', 'B', 'C'];
    for (const k of strict ? [cls] : order) {
        const dst = bestDest(S, store.filter((s) => sh.slotClass.get(s) === k), x, z, exclude);
        if (dst) return dst;
    }
    return null;
}

// Tujuan putaway menurut kebijakan slotting.
function putawayDest(S, src) {
    const pol = S.shift.cfg.slotting, store = storageSlots(S);
    if (pol === 'abc') return classDest(S, src.L.abc, src.slot.x, src.slot.z);
    if (pol === 'random') return pick(store.filter((s) => nextLevel(S, s))) || null;
    return bestDest(S, store, src.slot.x, src.slot.z);
}

// Palet tertinggal di garpu setelah tugas gagal: letakkan di slot terdekat yang cocok dengan statusnya.
function recoverTask(S, only = null) {
    const L = S.carried[0].load, a = S.agv;
    const pref = L.flow === 'out' ? [zoneSlots(S, 'stg'), storageSlots(S)] : [storageSlots(S), zoneSlots(S, 'stg')];
    for (const slots of pref) {
        const dst = bestDest(S, slots.filter((s) => !(s.rack && S.carried.length > 1)), a.x, a.z);
        if (dst) { const t = pushTask(S, { carried: true }, { slot: dst, level: null }, { flow: 'recover', L }); if (only) t.only = only; return t; }
    }
    return null;
}

// Slot yang sedang dipakai tugas aktif (asal/tujuan): tidak boleh disentuh truk.
// Slot yang dipakai tugas aktif. near = juga slot tetangga sebaris (armada: AGV yang docking di sana
// menutup depan slot sebelahnya, jadi jangan beri tugas ke slot itu dulu).
function busySlots(S, near = false) {
    const out = new Set(), L = S.layout;
    for (const t of S.auto.queue) {
        if (!['run', 'wait', 'hold'].includes(t.status)) continue;
        for (const s of [t.from.slot, t.to.slot]) {
            if (!s) continue;
            out.add(s);
            if (!near || !L.grid) continue;
            for (const db of [-1, 1]) { const n = L.grid[s.row * L.nx + s.bay + db]; if (n && s.bay + db >= 0 && s.bay + db < L.nx) out.add(n); }
        }
    }
    return out;
}

// Unit armada (atau satu "unit" semu dari state S bila tanpa armada).
const units = (S) => S.fleet || [{ id: 1, agv: S.agv, carried: S.carried, auto: S.auto, batt: S.batt }];
// Parkir menganggur di charger (armada) dihitung idle walau sambil mengecas: AGV tetap siap dipakai.
const stateOf = (u) => {
    const C = u.auto.charge;
    if (C) return C.park ? 'idle' : 'charge';
    return u.auto.job && u.auto.running ? 'work' : 'idle';
};

// Palet inbound yang menunggu -> slot IN yang punya tempat (tidak di bawah AGV).
function unloadTrucks(S) {
    const sh = S.shift;
    if (!sh.waitingIn.length) return;
    const d = S.dim;
    const parts = S.fleet ? S.fleet.flatMap((u) => unitShapes(S, u)) : (() => { const q = agvShapes(S, S.agv, S.agv.forkY); return [q.body, ...q.tines, ...q.carried]; })();
    const hitsAgv = (s) => {
        const o = obb(s.x, s.z, d.pd / 2, d.pw / 2, Math.PI / 2);
        return parts.some((p) => obbOverlap(o, p.o));
    };
    let opened = false;
    while (sh.waitingIn.length) {
        const busy = busySlots(S);
        const slot = zoneSlots(S, 'in').filter((s) => nextLevel(S, s) && !hitsAgv(s) && !busy.has(s))
            .sort((p, q) => nextLevel(S, p) - nextLevel(S, q))[0];
        if (!slot) break;
        const w = sh.waitingIn.shift();
        const mass = PALLET_MASS + S.cfg.boxMassMin + rand() * (S.cfg.boxMassMax - S.cfg.boxMassMin);
        const st = stackAt(S, slot);
        const L = S.spawnLoad(slot, levelBottom(S, slot, nextLevel(S, slot)), mass, st[st.length - 1] || null);
        L.flow = 'in';
        L.abc = randomAbc();
        L.arrivedAt = w.t;
        sh.stats.arrived++;
        sh.stats.dockWait.push(S.time - w.t);
        if (!opened) { S.openDoor('in', slot.x, slot.z); opened = true; }
    }
}

function shipOut(S) {
    const sh = S.shift;
    let n = 0, door = null;
    const busy = busySlots(S);
    for (const s of zoneSlots(S, 'out')) {
        if (busy.has(s)) continue;   // AGV sedang menaruh di sini: tunggu truk berikutnya
        for (const L of stackAt(S, s)) {
            if (L.flow !== 'out') continue;
            const o = sh.orders.find((q) => q.id === L.order);
            if (o) { o.shipped++; if (o.shipped >= o.qty && !o.shippedAt) o.shippedAt = S.time; }
            S.removeLoad(L);
            n++;
            door = s;
        }
    }
    if (n) { sh.stats.shipped += n; S.openDoor('out', door.x, door.z); }
    return n;
}

// Status tugas berubah -> statistik & status palet.
function trackTasks(S) {
    const sh = S.shift, st = sh.stats;
    for (const t of S.auto.queue) {
        if (!t.shift || t.shift.done || !['done', 'fail', 'cancel'].includes(t.status)) continue;
        t.shift.done = true;
        const { flow, L } = t.shift;
        if (t.status === 'done' && t.to.slot && t.to.slot.zone === 'stg') startWork(S, L);
        if (flow === 'recover') {
            if (t.status === 'done' && L.flow === 'in' && !slotOfLoad(S, L)?.zone) L.flow = 'stock';
            continue;
        }
        if (t.status === 'done') {
            st.flowDone[flow]++;
            const h = Math.floor((S.time - sh.t0) / 3600);
            while (st.hourly.length <= h) st.hourly.push(Object.fromEntries(FLOWS.map((f) => [f, 0])));
            st.hourly[h][flow]++;
            st.tasks.push({ t: S.time - sh.t0, flow, label: t.label, dur: t.elapsed, dist: t.dist, energy: t.energy || 0, abc: L && L.abc, agv: t.agv || 1 });
            if (flow === 'putaway') { L.flow = 'stock'; if (L.arrivedAt !== undefined) st.dockToStock.push(S.time - L.arrivedAt); }
            if (flow === 'pick') L.order = t.shift.order;
            if (flow === 'load') {
                const o = sh.orders.find((q) => q.id === L.order);
                if (o) { o.loaded++; if (o.loaded >= o.qty) { st.ordersDone++; st.orderReady.push(S.time - o.t); } }
            }
        } else {
            st.failed++;
            sh.avoid ??= new Map();
            // armada: kegagalan sering karena AGV lain (klaim rute, docking di sebelah) -> hindari slot lebih singkat
            const avoidS = S.fleet && S.fleet.length > 1 ? AVOID_FLEET_S : AVOID_S;
            for (const s of [t.from.slot, t.to.slot]) if (s) sh.avoid.set(s, S.time + avoidS);
            if (L) L.skip = true;                       // jangan dipilih lagi (hindari gagal berulang)
            if (flow === 'pick') { L.flow = 'stock'; sh.pendingPicks.unshift(t.shift.order); }
            if (flow === 'cluster') sh.clusterReq++;
        }
    }
    // Rapikan antrian: simpan beberapa tugas selesai terakhir saja (statistik sudah dicatat)
    const fin = S.auto.queue.filter((t) => ['done', 'fail', 'cancel'].includes(t.status));
    if (fin.length > KEEP_FINISHED) {
        const drop = new Set(fin.slice(0, fin.length - KEEP_FINISHED));
        S.auto.queue = S.auto.queue.filter((t) => !drop.has(t));
    }
}

export const agvState = (S) => (S.auto.charge || (S.batt && S.batt.charging) ? 'charge' : S.auto.job && S.auto.running ? 'work' : 'idle');

function sample(S) {
    const sh = S.shift, st = sh.stats;
    const count = (z, f) => S.loads.filter((L) => !L.carried && (!f || L.flow === f) && (() => { const s = slotOfLoad(S, L); return s && (z === 'store' ? !s.zone : s.zone === z); })()).length;
    st.samples.push({
        t: S.time - sh.t0, soc: (() => { const us = units(S); return us.reduce((m, u) => m + (u.batt ? u.batt.soc : 100), 0) / us.length; })(),
        inN: count('in'), stgN: count('stg'), outN: count('out'), stock: count('store'),
        waitingIn: sh.waitingIn.length, picks: sh.pendingPicks.length, state: agvState(S),
        socs: units(S).map((u) => (u.batt ? +u.batt.soc.toFixed(1) : 100)),
        stgWork: S.loads.filter((L) => busyWork(S, L)).length,
        storeUtil: (() => { const c = capacity(S).store; return c.cap ? 100 * c.used / c.cap : 0; })(),
    });
}

// Satu langkah shift; dipanggil sebelum tickAuto di tiap langkah fisika.
export function tickShift(S, dt) {
    const sh = S.shift;
    if (!sh || !sh.running) return;
    const st = sh.stats, c = sh.cfg;

    // Statistik kontinu: status AGV, heatmap lalu lintas, sampel per menit
    const h = Math.floor((S.time - sh.t0) / 3600);
    while (st.hourlyState.length <= h) st.hourlyState.push({ work: 0, charge: 0, idle: 0 });
    st.unitT ??= {};
    for (const u of units(S)) {   // waktu per status dijumlah untuk seluruh armada (utilisasi = rata-rata)
        const state = stateOf(u);
        st.stateT[state] += dt;
        st.hourlyState[h][state] += dt;
        const ut = (st.unitT[u.id] ??= { work: 0, charge: 0, idle: 0 });
        ut[state] += dt;
        if (Math.abs(u.agv.v) > 0.01) {
            const i = Math.floor((u.agv.x + S.dim.AL / 2) / HEAT_RES), j = Math.floor((u.agv.z + S.dim.AW / 2) / HEAT_RES);
            if (i >= 0 && j >= 0 && i < st.heatNx && j < st.heatNz) st.heat[j * st.heatNx + i] += dt;
        }
    }
    st.sampleT += dt;
    if (st.sampleT >= SAMPLE_EVERY) { st.sampleT -= SAMPLE_EVERY; sample(S); }

    if (S.time - sh.t0 >= sh.dur) { sample(S); stopShift(S, true); return; }

    // Kejadian terjadwal
    if (S.time >= sh.next.in) {
        sh.truckSeq++;
        for (let k = 0; k < c.inQty; k++) sh.waitingIn.push({ t: S.time, truck: sh.truckSeq });
        sh.next.in += jit(sh, c.inEvery);
    }
    if (S.time >= sh.next.order) {
        const o = { id: ++sh.orderSeq, t: S.time, qty: c.orderQty, loaded: 0, shipped: 0 };
        sh.orders.push(o);
        for (let k = 0; k < c.orderQty; k++) sh.pendingPicks.push(o.id);
        st.ordersIn++;
        sh.next.order += jit(sh, c.orderEvery);
    }
    if (S.time >= sh.next.ship) { shipOut(S); sh.next.ship += jit(sh, c.shipEvery); }
    if (S.time >= sh.next.cluster) { sh.clusterReq++; sh.next.cluster += jit(sh, c.clusterEvery); }

    // Bongkar truk, catat tugas, lalu beri tugas baru bila AGV bebas (dicek tiap 0.5 s)
    sh.dispatchT += dt;
    if (sh.dispatchT < 0.5) return;
    sh.dispatchT = 0;
    unloadTrucks(S);
    trackTasks(S);
    // AGV bebas (SOC tertinggi dulu); jumlah tugas menunggu dijaga <= jumlah AGV bebas
    // Parkir/charging bisa disela bila SOC cukup (opportunity charging di armada)
    const okSoc = (u) => !u.batt || u.batt.soc >= S.cfg.chargeAt + 10;
    const free = units(S).filter((u) => u.auto.running && !u.auto.job && !u.auto.held && !u.auto.clearOut && !(u.auto.coolUntil > S.time)
        && (!u.auto.charge || (S.fleet && S.fleet.length > 1 && okSoc(u) && (u.auto.charge.park || ['charging', 'settle'].includes(u.auto.charge.phase)))))
        .sort((p, q) => (q.batt ? q.batt.soc : 0) - (p.batt ? p.batt.soc : 0));
    if (!free.length) return;
    const sel = S.unit;
    let waiting = S.auto.queue.filter((t) => t.status === 'wait' && !t.only).length;
    for (const u of free) {
        if (S.fleet) { if (S.unit) saveUnit(S, S.unit); bindUnit(S, u); }
        sh.reserved = busySlots(S, S.fleet && S.fleet.length > 1);
        if (S.carried.length) { if (!S.auto.queue.some((t) => t.status === 'wait' && t.only === u.id)) recoverTask(S, u.id); }
        else if (waiting < free.length && nextTask(S)) { waiting++; interruptCharge(S); u.idleT = 0; }
        else if (S.fleet && S.fleet.length > 1 && !S.auto.charge) {
            u.idleT = (u.idleT || 0) + 0.5;
            if (u.idleT > 2) { parkIdle(S); u.idleT = -20; }   // menganggur: minggir ke charger (gagal -> coba lagi 20 s kemudian)
        }
        sh.reserved = null;
    }
    if (S.fleet && sel) { saveUnit(S, S.unit); bindUnit(S, sel); }
}

// Ringkasan angka utama untuk panel & laporan.
export function shiftKpis(S) {
    const sh = S.shift, st = sh.stats;
    const el = Math.max(1, (sh.running ? S.time : sh.endT ?? S.time) - sh.t0);
    const done = FLOWS.reduce((m, f) => m + st.flowDone[f], 0);
    const tot = st.stateT.work + st.stateT.charge + st.stateT.idle || 1;
    const avg = (a) => (a.length ? a.reduce((m, x) => m + x, 0) / a.length : null);
    const pct = (a, p) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
    const energy = st.tasks.reduce((m, t) => m + t.energy, 0);
    return {
        elapsed: el, done, perHour: done / (el / 3600), failed: st.failed,
        util: st.stateT.work / tot, charge: st.stateT.charge / tot, idle: st.stateT.idle / tot,
        arrived: st.arrived, shipped: st.shipped, ordersIn: st.ordersIn, ordersDone: st.ordersDone,
        backlogIn: sh.waitingIn.length, backlogPicks: sh.pendingPicks.length,
        dockToStock: { avg: avg(st.dockToStock), p90: pct(st.dockToStock, 0.9), n: st.dockToStock.length },
        orderReady: { avg: avg(st.orderReady), p90: pct(st.orderReady, 0.9), n: st.orderReady.length },
        dockWait: { avg: avg(st.dockWait), p90: pct(st.dockWait, 0.9), n: st.dockWait.length },
        stgWait: { avg: avg(st.stgWait), p90: pct(st.stgWait, 0.9), n: st.stgWait.length },
        workUtil: Math.min(1, st.workBusy / (sh.workers.length * el)), unpacked: st.unpacked, packed: st.packed,
        stgWork: S.loads.filter((L) => busyWork(S, L)).length,
        energyPerTask: done ? energy / done : null,
        dist: st.tasks.reduce((m, t) => m + t.dist, 0),
    };
}
