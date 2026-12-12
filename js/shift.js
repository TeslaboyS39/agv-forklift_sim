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
import { pushTask } from './autopilot.js';
import { levelBottom } from './rack.js';

export const FLOWS = ['unload', 'putaway', 'cluster', 'pick', 'load'];
// Divalidasi untuk buta warna (urutan tumpukan ini) di permukaan gelap; unload/putaway/load = warna zona
export const FLOW_COLOR = { unload: '#338ced', putaway: '#00a888', cluster: '#d28e05', pick: '#9887ef', load: '#e76624' };
export const STATE_COLOR = { work: '#338ced', charge: '#0aac23', idle: '#5d656f' };
export const STATES = ['work', 'charge', 'idle'];
const STG_BONUS = { load: 600, putaway: 600 };   // s: staging dikosongkan lebih dulu (buffer kecil)
const SAMPLE_EVERY = 60;      // s waktu sim antar sampel deret waktu
const HEAT_RES = 0.5;         // m per sel heatmap lalu lintas
const KEEP_FINISHED = 40;     // tugas selesai yang tetap tampil di antrian

export function defaultShiftCfg() {
    return { start: '08:00', end: '16:00', inEvery: 20, inQty: 2, orderEvery: 20, orderQty: 2, shipEvery: 30, clusterEvery: 30, jitter: 20, unpackMin: 6, packMin: 8, workers: 2 };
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

const jit = (sh, minutes) => minutes * 60 * (1 + (Math.random() * 2 - 1) * sh.cfg.jitter / 100);

export function startShift(S, sc) {
    const d = S.dim;
    const nx = Math.ceil(d.AL / HEAT_RES), nz = Math.ceil(d.AW / HEAT_RES);
    const sh = {
        cfg: { ...sc }, running: true, finished: false, t0: S.time, dur: shiftDuration(sc), startSec: hm(sc.start),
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
    for (const L of S.loads) {
        const s = slotOfLoad(S, L);
        L.flow = s && s.zone === 'in' ? 'in' : 'stock';
        if (L.flow === 'in') L.arrivedAt = S.time;
    }
    S.shift = sh;
    S.auto.running = true;
    sample(S);
    return sh;
}

export function stopShift(S, finished = false) {
    const sh = S.shift;
    if (!sh) return;
    sh.running = false;
    sh.finished = finished;
    sh.endT = S.time;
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
        if (s === exclude) continue;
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
    for (const s of slots) for (const L of accessible(S, s)) if (L.flow === flow && !L.skip && !busyWork(S, L)) out.push({ slot: s, L });
    const a = S.agv;
    return out.sort((p, q) => Math.hypot(p.slot.x - a.x, p.slot.z - a.z) - Math.hypot(q.slot.x - a.x, q.slot.z - a.z));
}

// Palet masih dikerjakan / menunggu pekerja di staging.
export const busyWork = (S, L) => Boolean(L.work && S.time < L.work.end);

// Palet tiba di staging: antre ke pekerja yang paling cepat bebas.
function startWork(S, L) {
    const sh = S.shift, c = sh.cfg;
    const kind = L.flow === 'out' ? 'pack' : 'unpack';
    if (L.work && L.work.kind === kind) return;                 // sudah pernah (mis. dipindah ulang)
    const dur = (kind === 'pack' ? c.packMin : c.unpackMin) * 60 * (1 + (Math.random() * 2 - 1) * c.jitter / 100);
    let w = 0;
    for (let k = 1; k < sh.workers.length; k++) if (sh.workers[k] < sh.workers[w]) w = k;
    const start = Math.max(S.time, sh.workers[w]);
    sh.workers[w] = start + dur;
    L.work = { kind, start, end: start + dur, at: S.time };
    sh.stats.stgWait.push(start - S.time);
    sh.stats.workBusy += dur;
    sh.stats[kind === 'pack' ? 'packed' : 'unpacked']++;
}

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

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
    for (const src of sources(S, stg, 'in').slice(0, 1)) add('putaway', src, bestDest(S, store, src.slot.x, src.slot.z), now - (src.L.arrivedAt ?? now));
    for (const src of sources(S, zoneSlots(S, 'in'), 'in').slice(0, 1)) add('unload', src, bestDest(S, stg, src.slot.x, src.slot.z), now - (src.L.arrivedAt ?? now));
    if (sh.pendingPicks.length) {
        const c = sources(S, store, 'stock');
        const src = c.length ? pick(c.slice(0, Math.max(3, Math.ceil(c.length / 3)))) : null;   // acak di antara yang cukup dekat
        if (src) add('pick', src, bestDest(S, stg, src.slot.x, src.slot.z), now - orderT(sh.pendingPicks[0]));
    }
    if (!cand.length && sh.clusterReq) {
        const src = pick(sources(S, store, 'stock'));
        if (src) add('cluster', src, pick(store.filter((s) => s !== src.slot && nextLevel(S, s))), 0);
    }
    if (!cand.length) return null;
    const c = cand.reduce((p, q) => (q.score > p.score ? q : p));
    const meta = { flow: c.flow, L: c.src.L };
    if (c.flow === 'pick') { meta.order = sh.pendingPicks.shift(); c.src.L.flow = 'out'; }
    if (c.flow === 'cluster') sh.clusterReq--;
    return pushTask(S, { slot: c.src.slot, level: levelOf(S, c.src.L.bottom, c.src.slot) }, { slot: c.dst, level: null }, meta);
}

// Palet tertinggal di garpu setelah tugas gagal: letakkan di slot terdekat yang cocok dengan statusnya.
function recoverTask(S) {
    const L = S.carried[0].load, a = S.agv;
    const pref = L.flow === 'out' ? [zoneSlots(S, 'stg'), storageSlots(S)] : [storageSlots(S), zoneSlots(S, 'stg')];
    for (const slots of pref) {
        const dst = bestDest(S, slots.filter((s) => !(s.rack && S.carried.length > 1)), a.x, a.z);
        if (dst) return pushTask(S, { carried: true }, { slot: dst, level: null }, { flow: 'recover', L });
    }
    return null;
}

// Slot yang sedang dipakai tugas aktif (asal/tujuan): tidak boleh disentuh truk.
function busySlots(S) {
    const t = S.auto.job && S.auto.job.task;
    return new Set(t ? [t.from.slot, t.to.slot].filter(Boolean) : []);
}

// Palet inbound yang menunggu -> slot IN yang punya tempat (tidak di bawah AGV).
function unloadTrucks(S) {
    const sh = S.shift;
    if (!sh.waitingIn.length) return;
    const sh0 = agvShapes(S, S.agv, S.agv.forkY), d = S.dim;
    const hitsAgv = (s) => {
        const o = obb(s.x, s.z, d.pd / 2, d.pw / 2, Math.PI / 2);
        return obbOverlap(o, sh0.body.o) || sh0.tines.some((t) => obbOverlap(o, t.o)) || sh0.carried.some((c) => obbOverlap(o, c.o));
    };
    let opened = false;
    while (sh.waitingIn.length) {
        const busy = busySlots(S);
        const slot = zoneSlots(S, 'in').filter((s) => nextLevel(S, s) && !hitsAgv(s) && !busy.has(s))
            .sort((p, q) => nextLevel(S, p) - nextLevel(S, q))[0];
        if (!slot) break;
        const w = sh.waitingIn.shift();
        const mass = PALLET_MASS + S.cfg.boxMassMin + Math.random() * (S.cfg.boxMassMax - S.cfg.boxMassMin);
        const st = stackAt(S, slot);
        const L = S.spawnLoad(slot, levelBottom(S, slot, nextLevel(S, slot)), mass, st[st.length - 1] || null);
        L.flow = 'in';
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
            st.tasks.push({ t: S.time - sh.t0, flow, label: t.label, dur: t.elapsed, dist: t.dist, energy: t.energy || 0 });
            if (flow === 'putaway') { L.flow = 'stock'; if (L.arrivedAt !== undefined) st.dockToStock.push(S.time - L.arrivedAt); }
            if (flow === 'pick') L.order = t.shift.order;
            if (flow === 'load') {
                const o = sh.orders.find((q) => q.id === L.order);
                if (o) { o.loaded++; if (o.loaded >= o.qty) { st.ordersDone++; st.orderReady.push(S.time - o.t); } }
            }
        } else {
            st.failed++;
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
        t: S.time - sh.t0, soc: S.batt ? S.batt.soc : 100,
        inN: count('in'), stgN: count('stg'), outN: count('out'), stock: count('store'),
        waitingIn: sh.waitingIn.length, picks: sh.pendingPicks.length, state: agvState(S),
        stgWork: S.loads.filter((L) => busyWork(S, L)).length,
    });
}

// Satu langkah shift; dipanggil sebelum tickAuto di tiap langkah fisika.
export function tickShift(S, dt) {
    const sh = S.shift;
    if (!sh || !sh.running) return;
    const st = sh.stats, c = sh.cfg;

    // Statistik kontinu: status AGV, heatmap lalu lintas, sampel per menit
    const state = agvState(S);
    st.stateT[state] += dt;
    const h = Math.floor((S.time - sh.t0) / 3600);
    while (st.hourlyState.length <= h) st.hourlyState.push({ work: 0, charge: 0, idle: 0 });
    st.hourlyState[h][state] += dt;
    if (Math.abs(S.agv.v) > 0.01) {
        const i = Math.floor((S.agv.x + S.dim.AL / 2) / HEAT_RES), j = Math.floor((S.agv.z + S.dim.AW / 2) / HEAT_RES);
        if (i >= 0 && j >= 0 && i < st.heatNx && j < st.heatNz) st.heat[j * st.heatNx + i] += dt;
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
    const A = S.auto;
    if (!A.running || A.job || A.held || A.charge || A.queue.some((t) => t.status === 'wait')) return;
    if (S.carried.length) { recoverTask(S); return; }
    nextTask(S);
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
