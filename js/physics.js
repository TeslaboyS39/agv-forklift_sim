// Fisika simulasi: kinematika AGV, tabrakan, serta ambil/letakkan palet.
// Modul ini tidak bergantung pada Three.js; ia hanya mengubah state S.
// Mesh disinkronkan terpisah oleh view.js (lihat flag L.dirty).
// Kejadian ambil/letakkan dicatat ke S.events sebagai data; main.js yang memformatnya.
import { clamp, approach } from './utils.js';
import {
    TINE_T, MAST_T, ALIGN_TOL, MIN_INSERT, ACCEL, BRAKE, ROLL_DECEL,
    MAX_STEER, STEER_RATE, STEER_RETURN, LIFT_SPEED, PRECISION, G, EPS, DT,
    DERATE_FROM, DERATE_PER_M, LIFT_LOADED_DROP,
} from './constants.js';
import { obb, toWorld, obbOverlap, pointInObb, angleDiffMod } from './geometry.js';
import { tr } from './i18n.js';
import { hitsRunner } from './pallet.js';
import { slotAt } from './address.js';
import { levelPitch } from './rack.js';

// Perbarui footprint tabrakan muatan setelah posisinya berubah.
export function settleLoad(S, L) {
    L.o = obb(L.x, L.z, S.dim.pd / 2, S.dim.pw / 2, L.yaw);
    L.dirty = true;
}

// ----------------------------------------------------------------------
// Bentuk tabrakan
// ----------------------------------------------------------------------

// Bentuk tabrakan AGV (bodi+mast, 2 garpu, muatan yang dibawa) pada pose p.
export function agvShapes(S, p, forkY, carriedList = S.carried) {
    const d = S.dim;
    const [bx, bz] = toWorld(p.x, p.z, p.yaw, MAST_T / 2, 0);
    const body = { o: obb(bx, bz, d.L / 2 + MAST_T / 2, d.W / 2, p.yaw), y0: 0, y1: d.mastH };
    const tines = [-1, 1].map((sg) => {
        const [tx, tz] = toWorld(p.x, p.z, p.yaw, d.L / 2 + MAST_T + d.forkLen / 2, sg * d.spread / 2);
        return { o: obb(tx, tz, d.forkLen / 2, d.tineW / 2, p.yaw), y0: forkY, y1: forkY + TINE_T };
    });
    const carried = carriedList.map((cr) => {
        const [lx, lz] = toWorld(p.x, p.z, p.yaw, cr.lx, cr.lz);
        const yaw = p.yaw + cr.dyaw, b = forkY + cr.dy;
        return { load: cr.load, x: lx, z: lz, yaw, o: obb(lx, lz, d.pd / 2, d.pw / 2, yaw), y0: b, y1: b + d.loadH };
    });
    return { body, tines, carried };
}

function inBounds(S, o) {
    const ex = o.hx * Math.abs(o.c) + o.hz * Math.abs(o.s);
    const ez = o.hx * Math.abs(o.s) + o.hz * Math.abs(o.c);
    return Math.abs(o.cx) + ex <= S.dim.AL / 2 + EPS && Math.abs(o.cz) + ez <= S.dim.AW / 2 + EPS;
}

const yOver = (s, y0, y1) => s.y1 > y0 + EPS && s.y0 < y1 - EPS;

// Nama bagian yang bertabrakan pada pose p, atau null bila bebas.
export function findCollision(S, p, forkY, skipAgv = null) {
    const d = S.dim;
    const sh = agvShapes(S, p, forkY);
    if (!inBounds(S, sh.body.o)) return tr('col.bodyWall');
    for (const t of sh.tines) if (!inBounds(S, t.o)) return tr('col.forkWall');
    for (const c of sh.carried) if (!inBounds(S, c.o)) return tr('col.loadWall');
    // Rintangan statis: pile charger & tiang rak (dari lantai), beam rak (y0..h)
    for (const ob of S.obstacles || []) {
        const y0 = ob.y0 || 0, k = ob.kind === 'charger' ? 'Charger' : ob.kind === 'nogo' ? 'NoGo' : 'Rack';
        if (yOver(sh.body, y0, ob.h) && obbOverlap(sh.body.o, ob.o)) return tr(`col.body${k}`);
        for (const t of sh.tines) if (yOver(t, y0, ob.h) && obbOverlap(t.o, ob.o)) return tr(`col.fork${k}`);
        for (const c of sh.carried) if (yOver(c, y0, ob.h) && obbOverlap(c.o, ob.o)) return tr(`col.load${k}`);
    }
    // AGV lain di armada (bentuk dihitung sekali per langkah, lihat fleet.otherShapes)
    for (const q of S.others || []) {
        if (q.unit.id === skipAgv) continue;
        for (const part of [sh.body, ...sh.tines, ...sh.carried]) if (yOver(part, q.y0, q.y1) && obbOverlap(part.o, q.o)) { S.hitAgv = q.unit.id; return tr('col.agv', { n: q.unit.id }); }
    }
    for (const L of S.loads) {
        if (L.carried) continue;
        const ly0 = L.bottom, ly1 = L.bottom + d.loadH;
        if (yOver(sh.body, ly0, ly1) && obbOverlap(sh.body.o, L.o)) return tr('col.bodyPallet');
        for (const t of sh.tines) {
            if (!obbOverlap(t.o, L.o)) continue;
            // Garpu sejajar arah masuk palet dan berada di celah antar stringer/blok boleh masuk ke
            // pocket (di bawah dek atas); selain itu palet padat dari dasarnya.
            const solid0 = inPocket(d, p.yaw, L, t.o) ? ly0 + d.pocketTop : ly0;
            if (t.y1 > solid0 + EPS && t.y0 < ly1 - EPS) return tr('col.forkPallet');
        }
        for (const c of sh.carried) if (yOver(c, ly0, ly1) && obbOverlap(c.o, L.o)) return tr('col.loadPallet');
    }
    return null;
}

// Arah masuk garpu terhadap palet: 'x' (dari ujung), 'z' (dari samping, hanya palet 4-way), atau null.
export function entryAxis(d, yaw, L) {
    const raw = angleDiffMod(yaw, L.yaw);              // 0..90°
    if (raw < ALIGN_TOL) return 'x';
    if (d.pallet.z && Math.PI / 2 - raw < ALIGN_TOL) return 'z';
    return null;
}

// Garpu (OBB to) sejajar arah masuk dan tidak menumpuk stringer/blok palet L.
function inPocket(d, yaw, L, to) {
    const ax = entryAxis(d, yaw, L);
    if (!ax) return false;
    const dx = to.cx - L.x, dz = to.cz - L.z;
    // Lateral dalam koordinat palet: sumbu Z lokal untuk masuk searah X, sumbu X lokal untuk masuk dari samping
    const lat = ax === 'x' ? dx * Math.sin(L.yaw) + dz * Math.cos(L.yaw) : dx * Math.cos(L.yaw) - dz * Math.sin(L.yaw);
    return !hitsRunner(d.pallet[ax].solids, lat, d.tineW);
}

// Permukaan tertinggi di bawah footprint o yang tidak lebih tinggi dari maxY (lantai = 0), beserta
// muatan penopangnya. Di slot rak, beam tiap level juga permukaan (shelf = true bila beam yang tertinggi).
export function supportUnder(S, o, maxY = Infinity) {
    let h = 0, sups = [], shelf = false;
    for (const L of S.loads) {
        if (L.carried || !obbOverlap(o, L.o, 0.01)) continue;
        const top = L.bottom + S.dim.loadH;
        if (top > maxY + EPS) continue;
        if (top > h + EPS) { h = top; sups = [L]; } else if (Math.abs(top - h) <= EPS) sups.push(L);
    }
    const slot = slotAt(S, o.cx, o.cz);
    if (slot && slot.rack) {
        const p = S.layout.rack.pitch;
        const top = Math.min(S.layout.rack.levels - 1, Math.floor((maxY + EPS) / p)) * p;
        if (top > h + EPS) { h = top; sups = []; shelf = true; }
    }
    return { h, sups, shelf };
}

// Tinggi titik berat gabungan AGV + muatan (massa sebenarnya, kg).
function cgHeight(S, forkY) {
    let m = S.cfg.agvMass, mh = m * 0.4 * S.dim.H;
    for (const cr of S.carried) { m += cr.load.mass; mh += cr.load.mass * (forkY + cr.dy + S.dim.loadH / 2); }
    return mh / m;
}

// ----------------------------------------------------------------------
// Massa & kapasitas
// ----------------------------------------------------------------------

// Kapasitas efektif (kg) untuk load center lc (m dari muka garpu) pada tinggi garpu forkY.
// Turun bila lc > load center rated (kapasitas x LC rated / LC aktual) dan di atas DERATE_FROM.
export function effectiveCapacity(S, lc, forkY) {
    const c = S.cfg;
    const byLc = c.capacity * Math.min(1, c.loadCenter / Math.max(lc, 1e-3));
    return byLc * Math.max(0, 1 - DERATE_PER_M * Math.max(0, forkY - DERATE_FROM));
}

// Palet L beserta semua yang bertumpuk di atasnya (yang ikut terangkat).
export function collectChain(S, L) {
    const chain = [L];
    for (let i = 0; i < chain.length; i++) {
        for (const M of S.loads) if (!M.carried && M.supportedBy === chain[i] && !chain.includes(M)) chain.push(M);
    }
    return chain;
}

// Massa total & load center (jarak titik berat dari muka garpu) sekumpulan muatan pada pose AGV.
export function chainLoadInfo(S, chain) {
    const a = S.agv, face = S.dim.L / 2 + MAST_T;
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
    let mass = 0, moment = 0;
    for (const M of chain) {
        const lx = (M.x - a.x) * c - (M.z - a.z) * s;
        mass += M.mass;
        moment += M.mass * (lx - face);
    }
    return { mass, lc: mass ? moment / mass : 0 };
}

// ----------------------------------------------------------------------
// Langkah fisika
// ----------------------------------------------------------------------
const precise = (keys) => keys.ShiftLeft || keys.ShiftRight;

function stepDrive(S, keys, dt) {
    const a = S.agv, d = S.dim;
    const prec = precise(keys) ? PRECISION : 1;
    const fwd = keys.KeyW || keys.ArrowUp, back = keys.KeyS || keys.ArrowDown;
    const left = keys.KeyA || keys.ArrowLeft, right = keys.KeyD || keys.ArrowRight;

    // Kemudi dengan laju terbatas, kembali ke tengah bila dilepas.
    // Mode otomatis (S.ctrl): target sudut kemudi & kecepatan dari autopilot.
    const ctrl = S.ctrl;
    const sIn = (left ? 1 : 0) - (right ? 1 : 0);
    const steerTarget = ctrl ? clamp(ctrl.steer, -MAX_STEER, MAX_STEER) : sIn * MAX_STEER;
    const rate = ctrl || sIn ? STEER_RATE : STEER_RETURN;
    a.steer += clamp(steerTarget - a.steer, -rate * dt, rate * dt);

    // Batas kecepatan: turun saat garpu tinggi / membawa muatan (fitur keselamatan AGV)
    const liftFrac = clamp((a.forkY - 0.3) / Math.max(0.05, d.maxLift - 0.3), 0, 1);
    // Baterai lemah (BMS): mode limp di bawah 5%, berhenti di 0% (lihat battery.js)
    const batt = S.batt ? S.batt.speedFactor : 1;
    const vmax = S.cfg.maxSpeed * (1 - 0.7 * liftFrac) * (S.carried.length ? 0.8 : 1) * prec * batt;
    const vrev = vmax * 0.5;
    S.limited = vmax < S.cfg.maxSpeed * 0.99;

    // Gaya dorong & rem tetap, jadi percepatan turun sebanding massa total (F = m a)
    const k = S.cfg.agvMass / (S.cfg.agvMass + S.loadMass);
    const acc = ACCEL * k, brk = BRAKE * k;

    let v = a.v;
    if (ctrl) {
        const tv = clamp(ctrl.speed, -vrev, vmax);
        v = approach(v, tv, (Math.abs(tv) < Math.abs(v) || tv * v < 0 ? brk : acc) * dt);
    } else if (keys.Space) v = approach(v, 0, brk * dt);
    else if (fwd && !back) v = v < 0 ? approach(v, 0, brk * dt) : v + acc * dt;
    else if (back && !fwd) v = v > 0 ? approach(v, 0, brk * dt) : v - acc * dt;
    else v = approach(v, 0, ROLL_DECEL * dt);
    if (v > vmax) v = Math.max(vmax, a.v - brk * dt);
    if (v < -vrev) v = Math.min(-vrev, a.v + brk * dt);

    // Penjaga stabilitas lateral (anti terguling saat belok)
    S.stab = Math.abs(v * v * Math.tan(a.steer) / d.wheelbase) * cgHeight(S, a.forkY) / (G * d.W / 2);
    if (S.stab > 0.8) { v = approach(v, 0, brk * dt); S.safetyT = 0.6; }
    a.v = v;
    if (v === 0) return;

    // Model sepeda kemudi-belakang: poros depan bergerak searah hadap
    const yawRate = v * Math.tan(a.steer) / d.wheelbase;
    const ny = a.yaw + yawRate * dt;
    const [ax, az] = toWorld(a.x, a.z, a.yaw, d.axleX, 0);
    const nax = ax + Math.cos(a.yaw) * v * dt, naz = az - Math.sin(a.yaw) * v * dt;
    const p = { x: nax - d.axleX * Math.cos(ny), z: naz + d.axleX * Math.sin(ny), yaw: ny };

    S.hitAgv = null;
    let hit = findCollision(S, p, a.forkY);
    if (hit && S.hitAgv) {
        // Menempel AGV lain: gerakan yang jelas menjauh (pusat makin jauh) tetap boleh, supaya kontak tidak
        // mengunci keduanya. Penetrasi sesaat dari ayunan buritan diabaikan.
        const id = S.hitAgv, u = S.fleet.find((x) => x.id === id);
        const gain = Math.hypot(p.x - u.agv.x, p.z - u.agv.z) - Math.hypot(a.x - u.agv.x, a.z - u.agv.z);
        if (gain > 0.5 * Math.abs(v) * dt) {
            S.hitAgv = null;
            hit = findCollision(S, p, a.forkY, id);   // cek ulang tanpa AGV itu (pallet/dinding tetap berlaku)
        }
    }
    if (hit) {
        // AGV lain: berhenti seperti scanner keselamatan (bukan tabrakan, tanpa notifikasi)
        if (Math.abs(v) > 0.3 && !S.hitAgv) S.notify(tr('ph.collision', { what: hit }));
        a.v = 0;
        S.blockedT = 0.3; S.blockedBy = hit;
        return;
    }
    a.x = p.x; a.z = p.z; a.yaw = p.yaw;
    a.spin -= v * dt / d.wheelR;
}

function forkVelocity(S, keys) {
    const prec = precise(keys) ? PRECISION : 1;
    // Naik lebih lambat saat berbeban; turun tidak terpengaruh
    const upSpeed = LIFT_SPEED * (1 - LIFT_LOADED_DROP * clamp(S.loadMass / S.cfg.capacity, 0, 1)) * (S.batt ? S.batt.liftFactor : 1);
    if (keys.KeyR || keys.KeyF) {
        S.forkTarget = null;
        if (keys.KeyR && !keys.KeyF) return upSpeed * prec;
        if (keys.KeyF && !keys.KeyR) return -LIFT_SPEED * prec;
        return 0;
    }
    if (S.forkTarget !== null) {
        const diff = S.forkTarget - S.agv.forkY;
        if (Math.abs(diff) < 1e-4) { S.forkTarget = null; return 0; }
        return Math.sign(diff) * Math.min(diff > 0 ? upSpeed : LIFT_SPEED, Math.abs(diff) / DT);
    }
    return 0;
}

// Apakah garpu sedang/akan bergerak (dipakai indikator status).
export const forkActive = (S, keys) => Boolean(keys.KeyR || keys.KeyF || S.forkTarget !== null);

function stepFork(S, keys, dt) {
    const a = S.agv, d = S.dim;
    const vy = forkVelocity(S, keys);
    if (vy === 0) return;
    const ny = clamp(a.forkY + vy * dt, 0, d.maxLift);
    if (ny === a.forkY) { S.forkTarget = null; return; }

    // Mengangkat: garpu menyentuh dek atas palet -> palet (dan tumpukan di atasnya) terangkat
    if (vy > 0 && !S.carried.length) {
        const sh = agvShapes(S, a, a.forkY);
        const oldTop = a.forkY + TINE_T, newTop = ny + TINE_T;
        let best = null;
        for (const L of S.loads) {
            if (L.carried) continue;
            const ceil = L.bottom + d.pocketTop;
            if (oldTop > ceil + EPS || newTop <= ceil + EPS) continue;
            if (!sh.tines.some((t) => obbOverlap(t.o, L.o))) continue;
            if (!best || L.bottom < best.bottom) best = L;
        }
        if (best) {
            const chk = insertionCheck(S, best, sh);
            if (!chk.ok) { S.notify(chk.msg); S.forkTarget = null; return; }
            const chain = collectChain(S, best);
            const info = chainLoadInfo(S, chain);
            const cap = effectiveCapacity(S, info.lc, ny);
            if (info.mass > cap) {
                S.notify(tr('ph.overload', { kg: Math.round(info.mass), n: chain.length, cap: Math.round(cap), lc: info.lc.toFixed(2) }));
                S.forkTarget = null;
                return;
            }
            attach(S, chain, best.bottom + d.pocketTop - TINE_T);
            const hit = findCollision(S, a, ny);
            if (hit) { detach(S, a.forkY); S.notify(tr('ph.cantLift', { what: hit })); S.forkTarget = null; return; }
            a.forkY = ny;
            S.events.push({ type: 'pick', x: best.x, z: best.z, bottom: best.bottom, count: S.carried.length });
            return;
        }
    }

    // Menurunkan muatan: berhenti di permukaan bawah lalu terlepas dari garpu
    if (vy < 0 && S.carried.length) {
        const bs = agvShapes(S, a, ny).carried[0];
        const { h, sups, shelf } = supportUnder(S, bs.o, a.forkY + S.carried[0].dy);
        if (bs.y0 <= h + EPS) {
            const sup = sups.find((L) => pointInObb(L.o, bs.x, bs.z));
            if (h > 0 && !sup && !shelf) { S.notify(tr('ph.unstable')); S.forkTarget = null; return; }
            const contact = h - S.carried[0].dy;
            const base = S.carried[0].load, count = S.carried.length;
            base.supportedBy = sup || null;
            detach(S, contact);
            a.forkY = contact;
            S.forkTarget = null;
            S.events.push({ type: 'place', x: base.x, z: base.z, bottom: base.bottom, count });
            return;
        }
    }

    // Menaikkan muatan: kapasitas turun di ketinggian tertentu
    if (vy > 0 && S.carried.length && S.loadMass > effectiveCapacity(S, S.loadLC, ny)) {
        S.notify(tr('ph.capAtHeight', { h: ny.toFixed(2), cap: Math.round(effectiveCapacity(S, S.loadLC, ny)), kg: Math.round(S.loadMass) }));
        S.forkTarget = null;
        return;
    }

    const hit = findCollision(S, a, ny);
    if (hit) { S.forkTarget = null; S.blockedT = 0.3; S.blockedBy = hit; return; }
    a.forkY = ny;
}

// Syarat mengangkat: sejajar, kedua garpu di bawah palet, dan masuk cukup dalam.
function insertionCheck(S, L, sh) {
    const a = S.agv, d = S.dim;
    const ax = entryAxis(d, a.yaw, L);
    if (!ax) return { ok: false, msg: tr(d.pallet.z ? 'ph.notAligned' : 'ph.notAligned2way') };
    const ang = angleDiffMod(a.yaw, L.yaw);            // 0..90°, ~90° saat masuk dari samping
    const halfAcross = ax === 'x' ? d.pw / 2 : d.pd / 2;
    const hx = Math.cos(a.yaw), hz = -Math.sin(a.yaw);    // arah depan
    const sx = Math.sin(a.yaw), sz = Math.cos(a.yaw);     // arah kanan
    const ext = d.pd / 2 * Math.abs(Math.cos(ang)) + d.pw / 2 * Math.abs(Math.sin(ang));
    const lc = L.x * hx + L.z * hz;
    let minRatio = 1;
    for (const t of sh.tines) {
        const tc = t.o.cx * hx + t.o.cz * hz;
        const overlap = Math.min(tc + d.forkLen / 2, lc + ext) - Math.max(tc - d.forkLen / 2, lc - ext);
        minRatio = Math.min(minRatio, overlap / (2 * ext));
        const lat = (t.o.cx - L.x) * sx + (t.o.cz - L.z) * sz;
        if (Math.abs(lat) + d.tineW / 2 > halfAcross + 0.01) return { ok: false, msg: tr('ph.notUnder') };
    }
    if (minRatio < MIN_INSERT) return { ok: false, msg: tr('ph.notDeep', { p: (Math.max(0, minRatio) * 100).toFixed(0), min: MIN_INSERT * 100 }) };
    return { ok: true };
}

// Pasang rangkaian muatan (palet dasar = chain[0]) ke carriage.
function attach(S, chain, contactForkY) {
    const a = S.agv;
    const info = chainLoadInfo(S, chain);
    S.loadMass = info.mass;
    S.loadLC = info.lc;
    chain[0].supportedBy = null;
    const c = Math.cos(a.yaw), s = Math.sin(a.yaw);
    S.carried = chain.map((M) => {
        M.carried = true;
        const dx = M.x - a.x, dz = M.z - a.z;
        return { load: M, lx: dx * c - dz * s, lz: dx * s + dz * c, dy: M.bottom - contactForkY, dyaw: M.yaw - a.yaw };
    });
}

// Lepaskan semua muatan pada tinggi garpu tertentu.
function detach(S, forkY) {
    for (const s of agvShapes(S, S.agv, forkY).carried) {
        const L = s.load;
        L.x = s.x; L.z = s.z; L.yaw = s.yaw; L.bottom = s.y0; L.carried = false;
        settleLoad(S, L);
    }
    S.carried = [];
    S.loadMass = 0;
    S.loadLC = 0;
}

// Satu langkah fisika tetap.
const NO_KEYS = {};

export function step(S, keys, dt) {
    if (S.ctrl) keys = NO_KEYS;   // mode otomatis: keyboard diabaikan
    stepDrive(S, keys, dt);
    stepFork(S, keys, dt);
    S.time += dt;
    S.safetyT = Math.max(0, S.safetyT - dt);
    S.blockedT = Math.max(0, S.blockedT - dt);
}

// Target tinggi garpu untuk level n. Tanpa muatan: tengah pocket level n.
// Dengan muatan: muatan 5 cm di atas level n. Mengembalikan false bila level di luar batas.
export function setForkLevel(S, n) {
    if (n > S.cfg.maxLevels) return false;
    const d = S.dim, a = S.agv;
    // Pitch level mengikuti slot di depan garpu (rak atau tumpukan lantai)
    const [tx, tz] = toWorld(a.x, a.z, a.yaw, d.L / 2 + MAST_T + d.forkLen + d.pd / 2, 0);
    const base = (n - 1) * levelPitch(S, slotAt(S, tx, tz));
    S.forkTarget = clamp(S.carried.length ? base + 0.05 - S.carried[0].dy : base + (d.pocketTop - TINE_T) / 2, 0, d.maxLift);
    return true;
}
