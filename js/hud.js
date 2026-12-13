// Panel telemetri, asisten docking, notifikasi (toast), dan peringatan parameter.
import { $, clamp, DEG } from './utils.js';
import { TINE_T, MAST_T, ALIGN_TOL, MIN_INSERT } from './constants.js';
import { lateralSlack } from './pallet.js';
import { obb, toWorld, obbOverlap, pointInObb, angleDiffMod } from './geometry.js';
import { agvShapes, supportUnder, forkActive, effectiveCapacity, collectChain } from './physics.js';
import { slotAt, addressAt, levelOf } from './address.js';
import { tr } from './i18n.js';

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
    $('hAgvName').textContent = `AGV-${String(S.unit ? S.unit.id : 1).padStart(2, '0')}`;   // ikut AGV terpilih (armada)

    // Penggerak
    $('hSpeed').innerHTML = `${a.v.toFixed(2)} <small>m/s</small>`;
    setBar('hSpeedBar', Math.abs(a.v) / S.cfg.maxSpeed, a.v < 0 ? 'var(--warn)' : 'var(--info)');
    if (S.safetyT > 0) setTag('hDriveTag', tr('drive.stabBrake'), 'err');
    else if (S.blockedT > 0) setTag('hDriveTag', tr('drive.blocked'), 'warn', S.blockedBy);
    else if (S.ctrl) setTag('hDriveTag', tr('drive.auto'), 'info');
    else if (S.limited) setTag('hDriveTag', tr('drive.limited'), 'warn', tr('drive.limitedTip'));
    else setTag('hDriveTag', tr('drive.normal'), 'ok');
    $('hSteer').textContent = `${(a.steer * DEG).toFixed(0)}°`;
    $('hPos').textContent = `X ${a.x.toFixed(2)}  Z ${a.z.toFixed(2)}  ${(((-a.yaw * DEG) % 360 + 360) % 360).toFixed(0)}°`;
    const ahead = slotAhead(S);
    $('hAhead').textContent = ahead ? ahead.id : '-';

    // Garpu
    $('hFork').textContent = `${a.forkY.toFixed(3)} / ${d.maxLift.toFixed(2)} m`;
    setBar('hForkBar', a.forkY / d.maxLift, 'var(--accent)');
    $('hLoad').textContent = S.carried.length ? tr('load.fromAddr', { n: S.carried.length, addr: S.carriedFrom || tr('outside') }) : '-';
    // Kapasitas efektif: saat kosong dihitung pada load center rated
    const cap = effectiveCapacity(S, S.carried.length ? S.loadLC : S.cfg.loadCenter, a.forkY);
    const util = S.loadMass / cap;
    $('hMass').textContent = `${Math.round(S.loadMass)} / ${Math.round(cap)} kg`;
    $('hMass').title = S.carried.length ? tr('load.lcTip', { lc: S.loadLC.toFixed(2) }) : '';
    setBar('hMassBar', util, util < 0.75 ? 'var(--ok)' : util < 0.95 ? 'var(--warn)' : 'var(--err)');
    if (!S.carried.length) setTag('hLoadTag', tr('load.empty'), 'dim');
    else if (util >= 0.95) setTag('hLoadTag', tr('load.limit'), 'err');
    else if (util >= 0.75) setTag('hLoadTag', tr('load.heavy'), 'warn');
    else setTag('hLoadTag', tr('load.carrying'), 'info');

    // Stabilitas
    const st = Math.min(1, S.stab / 0.8);
    setTag('hStab', tr(st < 0.6 ? 'stab.safe' : st < 1 ? 'stab.caution' : 'stab.limit'), st < 0.6 ? 'ok' : st < 1 ? 'warn' : 'err');
    setBar('hStabBar', st, st < 0.6 ? 'var(--ok)' : st < 1 ? 'var(--warn)' : 'var(--err)');

    // Status di bar atas
    const moving = Math.abs(a.v) > 0.01 || forkActive(S, keys) || Boolean(S.ctrl);
    const alert = S.blockedT > 0 || S.safetyT > 0;
    $('simState').className = `chip ${alert ? 'alert' : moving ? 'ok' : ''}`;
    $('simStateText').textContent = tr(S.blockedT > 0 ? 'state.blocked' : S.safetyT > 0 ? 'state.estop' : S.batt && S.batt.charging ? 'state.charging' : S.ctrl ? 'state.auto' : moving ? 'state.moving' : 'state.idle');
    const t = Math.floor(S.time);
    const p2 = (n) => String(n).padStart(2, '0');
    $('simClock').textContent = `T+${p2(Math.floor(t / 3600))}:${p2(Math.floor(t / 60) % 60)}:${p2(t % 60)}`;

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
    $('info').textContent = tr('top.info', { slots: lay.slots.length, rows: lay.rows.length, bays: lay.nx, loads: S.loads.length, lift: S.dim.maxLift.toFixed(2) });
}

const mark = (ok, okText, noText) => (ok ? `<span class="ok">&#10003; ${okText}</span>` : `<span class="no">&#10007; ${noText}</span>`);

// Panduan langkah demi langkah untuk mengambil / meletakkan palet.
function assistText(S) {
    const a = S.agv, d = S.dim;
    if (S.carried.length) {
        const bs = agvShapes(S, a, a.forkY).carried[0];
        const { h, sups, shelf } = supportUnder(S, bs.o, bs.y0);
        const stable = h === 0 || shelf || sups.some((L) => pointInObb(L.o, bs.x, bs.z));
        const dest = addressAt(S, bs.x, bs.z, h);
        return `${tr('as.carrying', { kg: Math.round(S.loadMass), dest: dest || tr('outside') })}<br>`
            + `${tr(h > 0 ? 'as.distStack' : 'as.distFloor', { d: (bs.y0 - h).toFixed(2) })}<br>`
            + `${mark(stable, tr('as.stableOk'), tr('as.stableNo'))}<br>${tr(S.ctrl ? 'as.autoCtl' : 'as.pressF')}`;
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
    if (!best) return tr('as.none');

    // Level tumpukan dengan pocket terdekat dari tinggi garpu saat ini
    const stack = S.loads.filter((L) => !L.carried && Math.hypot(L.x - best.x, L.z - best.z) < 0.05);
    let lvl = stack[0], need = Infinity;
    for (const L of stack) {
        const lo = L.bottom, hi = L.bottom + d.pocketTop - TINE_T;
        const diff = a.forkY < lo ? lo - a.forkY : a.forkY > hi ? hi - a.forkY : 0;
        if (Math.abs(diff) < Math.abs(need)) { need = diff; lvl = L; }
    }
    const level = levelOf(S, lvl.bottom, slotAt(S, lvl.x, lvl.z));
    // Sudut terhadap arah masuk terdekat (palet 4-way: ujung atau samping)
    const raw = angleDiffMod(a.yaw, best.yaw);
    const side = Boolean(d.pallet.z) && raw > Math.PI / 4;
    const ang = (side ? Math.PI / 2 - raw : raw) * DEG;
    const lat = (best.x - a.x) * Math.sin(a.yaw) + (best.z - a.z) * Math.cos(a.yaw);
    const latTol = lateralSlack(d.pallet[side ? 'z' : 'x'].gaps, d.spread, d.tineW);
    const depth = side ? d.pw : d.pd;
    const tip = d.L / 2 + MAST_T + d.forkLen;
    const ins = clamp((tip - (bestDist - depth / 2)) / depth, 0, 1);
    // Perkiraan beban bila level ini diangkat (ikut semua palet di atasnya), garpu masuk penuh
    const chain = collectChain(S, lvl);
    const mass = chain.reduce((m, L) => m + L.mass, 0);
    const cap = effectiveCapacity(S, d.pd / 2, a.forkY);
    const mp = { kg: Math.round(mass), n: chain.length, cap: Math.round(cap) };
    const a1 = { a: ang.toFixed(1) }, dl = { d: Math.abs(lat).toFixed(2) }, ip = { p: (ins * 100).toFixed(0) };
    return `${tr('as.ahead', { addr: addressAt(S, lvl.x, lvl.z, lvl.bottom) || tr('outside'), n: stack.length })}<br>`
        + `${mark(mass <= cap, tr('as.massOk', mp), tr('as.massNo', mp))}<br>`
        + `${mark(ang < ALIGN_TOL * DEG, tr('as.angOk', a1), tr('as.angNo', a1))}<br>`
        + (latTol < 0 ? `${mark(false, '', tr('as.noFit'))}<br>`
            : `${mark(Math.abs(lat) <= latTol, tr('as.latOk', dl), tr(lat > 0 ? 'as.latRight' : 'as.latLeft', dl))}<br>`)
        + `${mark(need === 0, tr('as.hOk'), tr(need > 0 ? 'as.hUp' : 'as.hDown', { d: Math.abs(need).toFixed(2), lvl: level }))}<br>`
        + `${mark(ins >= MIN_INSERT, tr('as.insOk', ip), tr('as.insNo', ip))}`;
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
