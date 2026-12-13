// Minimap 2D tampak atas: jalan, slot (diwarnai sesuai jumlah level), AGV, dan slot terpilih.
// Orientasi sama dengan dunia: +X ke kanan, +Z ke bawah.
import { $, clamp } from './utils.js';
import { MAST_T } from './constants.js';
import { toWorld } from './geometry.js';
import { slotAt, slotLevels } from './address.js';
import { ZONE_COLOR, dockDoors } from './zones.js';

const CSS_W = 280;       // lebar kanvas (px CSS), overlay di pojok viewport
const PAD = 10;

let canvas = null, ctx = null, base = null;   // base = lapisan statis (dibuat ulang per build)
let view = null;                              // { scale, ox, oy, w, h, dpr }
let hover = null;

// Rak tampak atas: garis beam (biru) sepanjang tiap bay + titik tiang. rect(x0,z0,x1,z1) -> [px,py,w,h].
// Area no-go: merah transparan bergaris.
export function drawNoGo(g, lay, rect) {
    for (const r of lay.noGo || []) {
        const [x, y, w, h] = rect(r.x0, r.z0, r.x1, r.z1);
        g.save();
        g.fillStyle = 'rgba(240, 82, 75, 0.18)';
        g.fillRect(x, y, w, h);
        g.beginPath(); g.rect(x, y, w, h); g.clip();
        g.strokeStyle = 'rgba(240, 82, 75, 0.6)';
        g.lineWidth = 1;
        for (let k = -h; k < w; k += 6) { g.beginPath(); g.moveTo(x + k, y + h); g.lineTo(x + k + h, y); g.stroke(); }
        g.restore();
        g.strokeStyle = '#f0524b';
        g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
}

export function drawRackFrames(g, lay, d, rect) {
    const R = lay.rack;
    if (!R || !R.rows) return;
    g.fillStyle = '#58a6ff';
    const seen = new Set();
    for (const b of R.beams) {
        const key = `${b.x0}|${b.z}`;
        if (seen.has(key)) continue;   // satu garis per bay (beam di semua level bertumpuk)
        seen.add(key);
        g.fillRect(...rect(b.x0, b.z - 0.04, b.x1, b.z + 0.04));
    }
    for (const u of R.uprights) g.fillRect(...rect(u.x - 0.08, u.z - 0.08, u.x + 0.08, u.z + 0.08));
}

// Daftarkan event mouse sekali. onSelect(slot|null) dipanggil saat peta diklik.
export function initMinimap({ getSim, onSelect }) {
    canvas = $('minimap');
    ctx = canvas.getContext('2d');
    const slotFromEvent = (e) => {
        const S = getSim();
        if (!S || !view) return null;
        const r = canvas.getBoundingClientRect();
        const [x, z] = fromPx(S, e.clientX - r.left, e.clientY - r.top);
        return slotAt(S, x, z);
    };
    canvas.addEventListener('mousemove', (e) => {
        hover = slotFromEvent(e);
        $('mapCursor').textContent = hover ? hover.id : '';
    });
    canvas.addEventListener('mouseleave', () => { hover = null; $('mapCursor').textContent = ''; });
    canvas.addEventListener('click', (e) => onSelect(slotFromEvent(e)));
}

const toPx = (S, x, z) => [view.ox + (x + S.dim.AL / 2) * view.scale, view.oy + (z + S.dim.AW / 2) * view.scale];
const fromPx = (S, px, py) => [(px - view.ox) / view.scale - S.dim.AL / 2, (py - view.oy) / view.scale - S.dim.AW / 2];

// Hitung skala & gambar lapisan statis untuk gudang yang baru dibangun.
export function setupMinimap(S) {
    const d = S.dim, lay = S.layout;
    const w = CSS_W, h = clamp(Math.round(CSS_W * d.AW / d.AL), 110, 240);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    const scale = Math.min((w - 2 * PAD) / d.AL, (h - 2 * PAD) / d.AW);
    view = { scale, w, h, dpr, ox: (w - d.AL * scale) / 2, oy: (h - d.AW * scale) / 2 };

    base = document.createElement('canvas');
    base.width = canvas.width;
    base.height = canvas.height;
    const g = base.getContext('2d');
    g.scale(dpr, dpr);
    g.fillStyle = '#0f1215';
    g.fillRect(0, 0, w, h);
    const rect = (x0, z0, x1, z1) => {
        const [a, b] = toPx(S, x0, z0), [c, e] = toPx(S, x1, z1);
        return [a, b, c - a, e - b];
    };

    // Lantai, jalan, dinding
    g.fillStyle = '#2a2f36';
    g.fillRect(...rect(-d.AL / 2, -d.AW / 2, d.AL / 2, d.AW / 2));
    g.fillStyle = '#1d2126';
    for (const a of lay.aisles) g.fillRect(...rect(a.x0, a.z0, a.x1, a.z1));
    drawNoGo(g, lay, rect);
    g.strokeStyle = '#f2b01e';
    g.lineWidth = 1.5;
    g.strokeRect(...rect(-d.AL / 2, -d.AW / 2, d.AL / 2, d.AW / 2));

    // Garis slot
    g.strokeStyle = 'rgba(217, 221, 226, 0.35)';
    g.lineWidth = 1;
    for (const s of lay.slots) {
        const r = rect(s.x - d.pw / 2, s.z - d.pd / 2, s.x + d.pw / 2, s.z + d.pd / 2);
        if (s.zone) { g.fillStyle = ZONE_COLOR[s.zone] + '33'; g.fillRect(...r); g.strokeStyle = ZONE_COLOR[s.zone] + 'aa'; }
        else g.strokeStyle = 'rgba(217, 221, 226, 0.35)';
        g.strokeRect(...r);
    }
    drawRackFrames(g, lay, d, rect);
    // Pintu dock
    for (const door of dockDoors(lay, d)) {
        const horiz = door.wall === 'N' || door.wall === 'S', hw = door.width / 2, th = 0.3;
        g.fillStyle = ZONE_COLOR[door.zone];
        g.fillRect(...(horiz ? rect(door.x - hw, door.z - th, door.x + hw, door.z + th) : rect(door.x - th, door.z - hw, door.x + th, door.z + hw)));
    }

    // Charging station: area parkir (garis hijau putus-putus) + pile (kotak hijau) + nomor
    for (const c of S.chargers || []) drawCharger(g, (x, z) => toPx(S, x, z), c, '#3fb950', scale);

    // Huruf baris di kiri
    g.fillStyle = '#f2b01e';
    g.font = `700 ${clamp(d.pd * scale * 0.9, 8, 12)}px Consolas, monospace`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const r of lay.rows) {
        const [px, py] = toPx(S, lay.x0 - 0.8, r.z);
        g.fillText(r.label, px, py);
    }
}

// Dipakai juga oleh preview peta di form parameter (preview.js). toPx: (x, z) -> [px, py].
export function drawCharger(g, toPx, c, color, scale, label = String(c.id ?? '')) {
    g.save();
    g.strokeStyle = color;
    g.lineWidth = 1;
    g.setLineDash([3, 2]);
    g.beginPath();
    c.corners.forEach(([x, z], i) => { const [px, py] = toPx(x, z); if (i) g.lineTo(px, py); else g.moveTo(px, py); });
    g.closePath();
    g.stroke();
    g.setLineDash([]);
    const o = c.pile.o;
    g.fillStyle = color;
    g.beginPath();
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([sx, sz], i) => {
        const [px, py] = toPx(o.cx + sx * o.hx * o.c + sz * o.hz * o.s, o.cz - sx * o.hx * o.s + sz * o.hz * o.c);
        if (i) g.lineTo(px, py); else g.moveTo(px, py);
    });
    g.closePath();
    g.fill();
    if (label) {
        const [px, py] = toPx(c.park.x, c.park.z);
        g.font = `700 ${clamp(scale * 0.55, 8, 12)}px Consolas, monospace`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(`⚡${label}`, px, py);
    }
    g.restore();
}

export function drawMinimap(S) {
    if (!view) return;
    const d = S.dim, lay = S.layout;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(base, 0, 0);
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    const slotRect = (s) => {
        const [a, b] = toPx(S, s.x - d.pw / 2, s.z - d.pd / 2);
        return [a, b, d.pw * view.scale, d.pd * view.scale];
    };

    // Isi slot: makin tinggi tumpukan makin pekat
    const levels = slotLevels(S);
    for (const s of lay.slots) {
        const n = levels[s.index];
        if (!n) continue;
        const alpha = 0.3 + 0.7 * n / S.cfg.maxLevels;
        ctx.fillStyle = s.zone ? ZONE_COLOR[s.zone] + Math.round(alpha * 255).toString(16).padStart(2, '0') : `rgba(242, 176, 30, ${alpha})`;
        ctx.fillRect(...slotRect(s));
    }

    // Slot di-hover dan terpilih
    ctx.lineWidth = 1.5;
    if (hover) { ctx.strokeStyle = '#ffffff'; ctx.strokeRect(...slotRect(hover)); }
    if (S.selected) {
        ctx.strokeStyle = '#58a6ff';
        ctx.lineWidth = 2;
        const [x, y, w, h] = slotRect(S.selected);
        ctx.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
    }

    // Mode otomatis: rute rencana, slot asal (hijau) dan tujuan (ungu) tugas aktif
    const A = S.auto;
    if (A && A.path && A.path.length > 1) {
        ctx.strokeStyle = '#58a6ff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        A.path.forEach((p, i) => { const [px, py] = toPx(S, p.x, p.z); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
        ctx.stroke();
    }
    if (A && A.job) {
        ctx.lineWidth = 2;
        for (const [slot, col] of [[A.job.task.from.slot, '#3fb950'], [A.job.task.to.slot, '#bc8cff']]) {
            if (!slot) continue;   // tugas pemulihan: palet sudah di garpu
            const [x, y, w, h] = slotRect(slot);
            ctx.strokeStyle = col;
            ctx.strokeRect(x - 1.5, y - 1.5, w + 3, h + 3);
        }
    }

    // AGV: bodi + garpu, dengan muatan bila membawa (semua AGV armada; yang terpilih bergaris putih)
    const list = S.fleet || [{ id: 1, agv: S.agv, carried: S.carried }];
    for (const u of list) drawAgv(S, ctx, d, u, list.length > 1, u === S.unit);
}

function drawAgv(S, ctx, d, u, numbered, selected) {
    const a = u.agv;
    const poly = (pts, fill, stroke) => {
        ctx.beginPath();
        pts.forEach(([lx, lz], i) => {
            const [wx, wz] = toWorld(a.x, a.z, a.yaw, lx, lz);
            const [px, py] = toPx(S, wx, wz);
            if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        });
        ctx.closePath();
        if (fill) { ctx.fillStyle = fill; ctx.fill(); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 1; ctx.stroke(); }
    };
    const front = d.L / 2 + MAST_T;
    if (u.carried.length) {
        const cx = front + d.pd / 2;
        poly([[cx - d.pd / 2, -d.pw / 2], [cx + d.pd / 2, -d.pw / 2], [cx + d.pd / 2, d.pw / 2], [cx - d.pd / 2, d.pw / 2]], 'rgba(184,146,92,0.9)', '#111');
    } else {
        for (const sg of [-1, 1]) {
            const z = sg * d.spread / 2;
            poly([[front, z - d.tineW / 2], [front + d.forkLen, z - d.tineW / 2], [front + d.forkLen, z + d.tineW / 2], [front, z + d.tineW / 2]], '#c9d1d9');
        }
    }
    poly([[-d.L / 2, -d.W / 2], [front, -d.W / 2], [front, d.W / 2], [-d.L / 2, d.W / 2]], '#f2b01e', selected && numbered ? '#ffffff' : '#111');
    poly([[front - 0.1, 0], [front - d.L * 0.45, -d.W * 0.3], [front - d.L * 0.45, d.W * 0.3]], '#111');   // panah arah
    if (numbered) {
        const [px, py] = toPx(S, a.x, a.z);
        ctx.fillStyle = '#fff';
        ctx.font = '700 10px Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(u.id), px, py);
    }
}
