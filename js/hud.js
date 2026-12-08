// Panel telemetri, asisten docking, notifikasi (toast), dan peringatan parameter.
import { $, clamp, DEG } from './utils.js';
import { TINE_T, MAST_T, ALIGN_TOL, MIN_INSERT } from './constants.js';
import { obb, toWorld, obbOverlap, pointInObb, angleDiffMod } from './geometry.js';
import { agvShapes, supportUnder, forkActive, effectiveCapacity, collectChain } from './physics.js';
import { slotAt, addressAt } from './address.js';

function setTag(id, text, cls, title = '') {
    const el = $(id);
    el.textContent = text;
    el.className = `tag ${cls}`;
    el.title = title;
}

function setBar(id, frac, color) {
    const el = $(id);
    el.style.width = `${(clamp(frac, 0, 1) * 100).toFixed(0)}%`;
    el.style.background = color;
}

export function updateHud(S, keys) {
    const a = S.agv, d = S.dim;

    // Penggerak
    $('hSpeed').innerHTML = `${a.v.toFixed(2)} <small>m/s</small>`;
    setBar('hSpeedBar', Math.abs(a.v) / S.cfg.maxSpeed, a.v < 0 ? 'var(--warn)' : 'var(--info)');
    if (S.safetyT > 0) setTag('hDriveTag', 'Rem stabilitas', 'err');
    else if (S.blockedT > 0) setTag('hDriveTag', 'Terhalang', 'warn', S.blockedBy);
    else if (S.ctrl) setTag('hDriveTag', 'Otomatis', 'info');
    else if (S.limited) setTag('hDriveTag', 'Dibatasi', 'warn', 'Kecepatan dibatasi karena garpu tinggi / membawa muatan');
    else setTag('hDriveTag', 'Normal', 'ok');
    $('hSteer').textContent = `${(a.steer * DEG).toFixed(0)}°`;
    $('hPos').textContent = `X ${a.x.toFixed(2)}  Z ${a.z.toFixed(2)}  ${(((-a.yaw * DEG) % 360 + 360) % 360).toFixed(0)}°`;
    const ahead = slotAhead(S);
    $('hAhead').textContent = ahead ? ahead.id : '-';

    // Garpu
    $('hFork').textContent = `${a.forkY.toFixed(3)} / ${d.maxLift.toFixed(2)} m`;
    setBar('hForkBar', a.forkY / d.maxLift, 'var(--accent)');
    $('hLoad').textContent = S.carried.length ? `${S.carried.length} palet dari ${S.carriedFrom || 'luar slot'}` : '-';
    // Kapasitas efektif: saat kosong dihitung pada load center rated
    const cap = effectiveCapacity(S, S.carried.length ? S.loadLC : S.cfg.loadCenter, a.forkY);
    const util = S.loadMass / cap;
    $('hMass').textContent = `${Math.round(S.loadMass)} / ${Math.round(cap)} kg`;
    $('hMass').title = S.carried.length ? `Load center aktual ${S.loadLC.toFixed(2)} m` : '';
    setBar('hMassBar', util, util < 0.75 ? 'var(--ok)' : util < 0.95 ? 'var(--warn)' : 'var(--err)');
    if (!S.carried.length) setTag('hLoadTag', 'Kosong', 'dim');
    else if (util >= 0.95) setTag('hLoadTag', 'Batas kapasitas', 'err');
    else if (util >= 0.75) setTag('hLoadTag', 'Beban berat', 'warn');
    else setTag('hLoadTag', 'Membawa', 'info');

    // Stabilitas
    const st = Math.min(1, S.stab / 0.8);
    setTag('hStab', st < 0.6 ? 'Aman' : st < 1 ? 'Hati-hati' : 'Batas', st < 0.6 ? 'ok' : st < 1 ? 'warn' : 'err');
    setBar('hStabBar', st, st < 0.6 ? 'var(--ok)' : st < 1 ? 'var(--warn)' : 'var(--err)');

    // Status di bar atas
    const moving = Math.abs(a.v) > 0.01 || forkActive(S, keys) || Boolean(S.ctrl);
    const alert = S.blockedT > 0 || S.safetyT > 0;
    $('simState').className = `chip ${alert ? 'alert' : moving ? 'ok' : ''}`;
    $('simStateText').textContent = S.blockedT > 0 ? 'TERHALANG' : S.safetyT > 0 ? 'REM DARURAT' : S.ctrl ? 'OTOMATIS' : moving ? 'BERGERAK' : 'SIAGA';
    const t = Math.floor(S.time);
    $('simClock').textContent = `T+${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;

    $('assist').innerHTML = assistText(S);
}

// Slot pertama di depan ujung garpu (pindai sampai 2 m), atau null.
function slotAhead(S) {
    const a = S.agv, d = S.dim, tip = d.L / 2 + MAST_T + d.forkLen;
    for (let s = -d.forkLen; s <= 2; s += 0.1) {
        const [x, z] = toWorld(a.x, a.z, a.yaw, tip + s, 0);
        const slot = slotAt(S, x, z);
        if (slot) return slot;
    }
    return null;
}

export function setInfo(S) {
    const lay = S.layout;
    $('info').textContent = `${lay.slots.length} slot (${lay.rows.length} baris × ${lay.nx} bay) · ${S.loads.length} palet · angkat maks ${S.dim.maxLift.toFixed(2)} m`;
}

const mark = (ok, okText, noText) => (ok ? `<span class="ok">&#10003; ${okText}</span>` : `<span class="no">&#10007; ${noText}</span>`);

// Panduan langkah demi langkah untuk mengambil / meletakkan palet.
function assistText(S) {
    const a = S.agv, d = S.dim;
    if (S.carried.length) {
        const bs = agvShapes(S, a, a.forkY).carried[0];
        const { h, sups } = supportUnder(S, bs.o);
        const stable = h === 0 || sups.some((L) => pointInObb(L.o, bs.x, bs.z));
        const dest = addressAt(S, bs.x, bs.z, h);
        return `Membawa ${Math.round(S.loadMass)} kg. Akan diletakkan di: <b>${dest || 'luar slot'}</b><br>`
            + `Jarak ke ${h > 0 ? 'tumpukan' : 'lantai'} di bawah: <b>${(bs.y0 - h).toFixed(2)} m</b><br>`
            + `${mark(stable, 'posisi stabil untuk diletakkan', 'belum lurus di atas tumpukan')}<br>${S.ctrl ? 'Dikendalikan mode otomatis.' : 'Tekan <b>F</b> untuk meletakkan.'}`;
    }

    // Cari palet terdekat di depan garpu
    const reach = d.forkLen + 1.5;
    const [px, pz] = toWorld(a.x, a.z, a.yaw, d.L / 2 + MAST_T + reach / 2, 0);
    const probe = obb(px, pz, reach / 2, d.spread / 2 + d.tineW / 2, a.yaw);
    const hx = Math.cos(a.yaw), hz = -Math.sin(a.yaw);
    let best = null, bestDist = Infinity;
    for (const L of S.loads) {
        if (L.carried || !obbOverlap(probe, L.o)) continue;
        const dist = (L.x - a.x) * hx + (L.z - a.z) * hz;
        if (dist < bestDist) { bestDist = dist; best = L; }
    }
    if (!best) return 'Tidak ada palet di depan garpu.';

    // Level tumpukan dengan pocket terdekat dari tinggi garpu saat ini
    const stack = S.loads.filter((L) => !L.carried && Math.hypot(L.x - best.x, L.z - best.z) < 0.05);
    let lvl = stack[0], need = Infinity;
    for (const L of stack) {
        const lo = L.bottom, hi = L.bottom + d.pocketTop - TINE_T;
        const diff = a.forkY < lo ? lo - a.forkY : a.forkY > hi ? hi - a.forkY : 0;
        if (Math.abs(diff) < Math.abs(need)) { need = diff; lvl = L; }
    }
    const level = Math.round(lvl.bottom / d.loadH) + 1;
    const ang = angleDiffMod(a.yaw, best.yaw) * DEG;
    const lat = (best.x - a.x) * Math.sin(a.yaw) + (best.z - a.z) * Math.cos(a.yaw);
    const latTol = d.pw / 2 - d.spread / 2 - d.tineW / 2;
    const tip = d.L / 2 + MAST_T + d.forkLen;
    const ins = clamp((tip - (bestDist - d.pd / 2)) / d.pd, 0, 1);
    // Perkiraan beban bila level ini diangkat (ikut semua palet di atasnya), garpu masuk penuh
    const chain = collectChain(S, lvl);
    const mass = chain.reduce((m, L) => m + L.mass, 0);
    const cap = effectiveCapacity(S, d.pd / 2, a.forkY);
    return `Palet di depan: <b>${addressAt(S, lvl.x, lvl.z, lvl.bottom) || 'luar slot'}</b> (tumpukan ${stack.length})<br>`
        + `${mark(mass <= cap, `beban ${Math.round(mass)} kg (${chain.length} palet)`, `beban ${Math.round(mass)} kg (${chain.length} palet) &gt; ${Math.round(cap)} kg`)}<br>`
        + `${mark(ang < ALIGN_TOL * DEG, `sudut ${ang.toFixed(1)}°`, `sudut ${ang.toFixed(1)}°, luruskan`)}<br>`
        + `${mark(Math.abs(lat) <= latTol, `samping ${Math.abs(lat).toFixed(2)} m`, `geser ${lat > 0 ? 'kanan' : 'kiri'} ${Math.abs(lat).toFixed(2)} m`)}<br>`
        + `${mark(need === 0, 'tinggi garpu pas pocket', `${need > 0 ? 'naikkan' : 'turunkan'} ${Math.abs(need).toFixed(2)} m (tekan ${level})`)}<br>`
        + `${mark(ins >= MIN_INSERT, `garpu masuk ${(ins * 100).toFixed(0)}%, tekan R`, `garpu masuk ${(ins * 100).toFixed(0)}%`)}`;
}

let toastTimer = 0, lastToast = '', lastToastAt = 0;
// kind: 'warn' (oranye) untuk peringatan, 'info' (biru) untuk kejadian normal.
export function warn(msg, kind = 'warn') {
    const now = performance.now();
    if (msg === lastToast && now - lastToastAt < 1500) return;
    lastToast = msg; lastToastAt = now;
    const t = $('toast');
    t.textContent = msg;
    t.className = `panel ${kind}`;
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.display = 'none'; }, 2200);
}

let noticeTimer = 0;
export function showNotice(warnings) {
    const n = $('notice');
    clearTimeout(noticeTimer);
    if (!warnings.length) { n.style.display = 'none'; return; }
    n.innerHTML = warnings.map((x) => `&#9888; ${x}`).join('<br>');
    n.style.display = 'block';
    noticeTimer = setTimeout(() => { n.style.display = 'none'; }, 9000);
}
