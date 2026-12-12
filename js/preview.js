// Preview peta 2D di form parameter: layout gudang dihitung ulang setiap kali parameter diubah,
// dan charging station diletakkan dengan klik di dekat dinding (klik charger yang ada = hapus).
// Charger yang menjadi tidak valid setelah parameter diubah digambar merah; validate() menolaknya saat mulai.
import { $, clamp } from './utils.js';
import { MAST_T } from './constants.js';
import { readConfig, validate, deriveDims } from './config.js';
import { toWorld, pointInObb } from './geometry.js';
import { chargerGeom, chargerProblem, snapToWall, nearestValid, defaultChargers, MAX_CHARGERS } from './chargers.js';
import { drawCharger } from './minimap.js';
import { tr } from './i18n.js';
import { ZONE_TYPES, ZONE_COLOR, pruneZones, dockDoors } from './zones.js';
import { slotAt } from './address.js';
import { drawRackFrames } from './minimap.js';

const W = 340, PAD = 12;
const OK = '#3fb950', BAD = '#f0524b';

let chargers = defaultChargers();
let zones = null;          // { kode sel Baris-Bay: 'in' | 'out' | 'stg' }; null = isi bawaan saat render pertama
let tool = 'charger';      // alat aktif: 'charger' | 'in' | 'out' | 'stg' | 'storage'
let rackRows = new Set();  // label baris rak (format hybrid)
let painting = null;       // tipe yang sedang dicat saat drag (null = tidak sedang drag)
let canvas, ctx, view = null, ghost = null, last = null, hoverSlot = null;   // last = { d, layout } hasil render terakhir

export const getChargers = () => chargers.map((c) => ({ ...c }));
export const getZones = () => ({ ...(zones || {}) });

// Zona bawaan agar simulasi shift langsung jalan: baris pertama dibagi IN (awal), STG (tengah), OUT (akhir).
function defaultZones(layout) {
    const row = layout.slots.filter((s) => s.row === layout.slots[0].row);
    const n = Math.min(4, Math.floor(row.length / 4));
    if (n < 1) return {};
    const z = {}, mid = Math.floor((row.length - n) / 2);
    for (let k = 0; k < n; k++) {
        z[row[k].cell] = 'in';
        z[row[mid + k].cell] = 'stg';
        z[row[row.length - 1 - k].cell] = 'out';
    }
    return z;
}
export const getRackRows = () => [...rackRows];

// Slot (layout preview terakhir) di bawah titik dunia p.
function slotUnder(p) {
    return last && p ? slotAt({ layout: last.layout, dim: last.d }, p[0], p[1]) : null;
}

// Cat satu slot dengan alat zona aktif; true bila berubah.
function paint(s, type) {
    if (!s) return false;
    const key = s.cell, cur = zones[key] || null, next = type === 'storage' ? null : type;
    if (cur === next) return false;
    if (next) zones[key] = next; else delete zones[key];
    return true;
}

export function initPreview() {
    canvas = $('previewMap');
    ctx = canvas.getContext('2d');
    $('setupForm').addEventListener('input', renderPreview);
    $('previewTools').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-tool]');
        if (b) { tool = b.dataset.tool; ghost = null; renderPreview(); }
    });
    // Alat zona: klik / drag di atas slot untuk mengecat
    canvas.addEventListener('mousedown', (e) => {
        if (tool === 'charger') return;
        if (tool === 'rack') {   // klik slot = baris itu menjadi / batal rak
            const s = slotUnder(worldAt(e));
            if (!s) return;
            const lab = last.layout.rows[s.row].label;
            if (rackRows.has(lab)) rackRows.delete(lab); else rackRows.add(lab);
            renderPreview();
            return;
        }
        painting = tool;
        if (paint(slotUnder(worldAt(e)), painting)) renderPreview();
    });
    window.addEventListener('mouseup', () => { painting = null; });
    canvas.addEventListener('mousemove', (e) => {
        const p = worldAt(e);
        if (tool !== 'charger') {
            ghost = null;
            hoverSlot = slotUnder(p);
            canvas.style.cursor = hoverSlot ? 'crosshair' : 'default';
            if (painting) paint(hoverSlot, painting);
            renderPreview();
            return;
        }
        ghost = p && hitCharger(p) < 0 ? snapGhost(p) : null;
        canvas.style.cursor = p && (ghost || hitCharger(p) >= 0) ? 'pointer' : 'default';
        renderPreview();
    });
    canvas.addEventListener('mouseleave', () => { ghost = null; hoverSlot = null; renderPreview(); });
    canvas.addEventListener('click', (e) => {
        const p = worldAt(e);
        if (!p || tool !== 'charger') return;
        const hit = hitCharger(p);
        if (hit >= 0) chargers.splice(hit, 1);
        else {
            const c = snapGhost(p);
            if (!c) return;
            if (chargers.length >= MAX_CHARGERS) { flash(tr('ch.max', { max: MAX_CHARGERS })); return; }
            const prob = chargerProblem(c, last.d, last.layout, [...chargers, c]);
            if (prob) { flash(tr(prob === 'overlap' ? 'ch.badOverlap' : 'ch.badAisle')); return; }
            chargers.push(c);
        }
        ghost = null;
        renderPreview();
    });
    $('chargerList').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-i]');
        if (b) { chargers.splice(+b.dataset.i, 1); renderPreview(); }
    });
    renderPreview();
}

// Titik di dekat dinding -> charger; bila tidak valid, digeser ke posisi valid terdekat (bila ada).
function snapGhost(p) {
    const raw = snapToWall(p[0], p[1], last.d);
    return raw && (nearestValid(raw, last.d, last.layout, chargers) || raw);
}

let flashTimer = 0;
function flash(msg) {
    const el = $('previewFlash');
    el.textContent = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { el.textContent = ''; }, 2500);
}

function worldAt(e) {
    if (!view || !last) return null;
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left - view.ox) / view.scale - last.d.AL / 2;
    const z = (e.clientY - r.top - view.oy) / view.scale - last.d.AW / 2;
    return [x, z];
}

// Indeks charger yang area parkir / pile-nya diklik, atau -1.
function hitCharger([x, z]) {
    if (!last) return -1;
    return chargers.findIndex((c) => {
        const g = chargerGeom(c, last.d);
        return pointInObb(g.area, x, z) || pointInObb(g.pile.o, x, z);
    });
}

export function renderPreview() {
    if (!canvas) return;
    const cfg = readConfig();
    cfg.chargers = chargers;
    cfg.zones = zones || {};
    cfg.rackRows = [...rackRows];
    let { errors = [], warnings = [], layout } = validate(cfg);
    if (!zones && layout && layout.slots.length) {
        zones = defaultZones(layout);
        cfg.zones = zones;
        ({ errors = [], warnings = [], layout } = validate(cfg));
    }
    const msg = $('previewMsg');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const ok = layout && isFinite(cfg.areaLength) && isFinite(cfg.areaWidth) && cfg.areaLength > 0 && cfg.areaWidth > 0;
    const h = ok ? clamp(Math.round(W * cfg.areaWidth / cfg.areaLength), 140, 300) : 160;
    canvas.style.width = `${W}px`;
    canvas.style.height = `${h}px`;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0f1215';
    ctx.fillRect(0, 0, W, h);

    // Pesan validasi langsung (maks. 3), error dulu
    msg.innerHTML = [...errors.map((x) => `<div class="err">&#10007; ${x}</div>`), ...warnings.map((x) => `<div class="warn">&#9888; ${x}</div>`)]
        .slice(0, 3).join('');
    if (!ok) {
        view = null; last = null;
        ctx.fillStyle = '#5f6873';
        ctx.font = '12px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(tr('preview.invalid'), W / 2, h / 2);
        $('previewInfo').textContent = '';
        renderList(null);
        return;
    }
    const d = deriveDims(cfg);
    zones = pruneZones(zones || {}, layout);   // sel yang hilang setelah parameter diubah
    last = { d, layout };
    // Alat "baris rak" hanya untuk format hybrid
    if (cfg.storageFormat !== 'hybrid' && tool === 'rack') tool = 'charger';
    for (const b of $('previewTools').children) {
        b.classList.toggle('on', b.dataset.tool === tool);
        if (b.dataset.tool === 'rack') b.style.display = cfg.storageFormat === 'hybrid' ? '' : 'none';
    }
    rackRows = new Set([...rackRows].filter((lab) => layout.rows.some((r) => r.label === lab)));
    const scale = Math.min((W - 2 * PAD) / d.AL, (h - 2 * PAD) / d.AW);
    view = { scale, ox: (W - d.AL * scale) / 2, oy: (h - d.AW * scale) / 2 };
    const toPx = (x, z) => [view.ox + (x + d.AL / 2) * scale, view.oy + (z + d.AW / 2) * scale];
    const rect = (x0, z0, x1, z1) => { const [a, b] = toPx(x0, z0), [c, e] = toPx(x1, z1); return [a, b, c - a, e - b]; };

    ctx.fillStyle = '#2a2f36';
    ctx.fillRect(...rect(-d.AL / 2, -d.AW / 2, d.AL / 2, d.AW / 2));
    ctx.fillStyle = '#1d2126';
    for (const a of layout.aisles) ctx.fillRect(...rect(a.x0, a.z0, a.x1, a.z1));
    ctx.strokeStyle = '#f2b01e';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(...rect(-d.AL / 2, -d.AW / 2, d.AL / 2, d.AW / 2));
    ctx.strokeStyle = 'rgba(217, 221, 226, 0.45)';
    ctx.lineWidth = 1;
    for (const s of layout.slots) {
        const r = rect(s.x - d.pw / 2, s.z - d.pd / 2, s.x + d.pw / 2, s.z + d.pd / 2);
        ctx.fillStyle = s.zone ? ZONE_COLOR[s.zone] + 'aa' : 'rgba(242, 176, 30, 0.28)';
        ctx.fillRect(...r);
        ctx.strokeRect(...r);
    }
    drawRackFrames(ctx, layout, d, rect);
    if (hoverSlot && tool === 'rack') {
        const r = layout.rows[hoverSlot.row];
        ctx.strokeStyle = '#58a6ff';
        ctx.lineWidth = 2;
        ctx.strokeRect(...rect(layout.x0, r.z - d.pd / 2 - 0.1, layout.x1, r.z + d.pd / 2 + 0.1));
        ctx.lineWidth = 1;
    } else if (hoverSlot && tool !== 'charger') {
        const s = layout.slots.find((q) => q.cell === hoverSlot.cell);
        if (s) {
            ctx.strokeStyle = tool === 'storage' ? '#f2b01e' : ZONE_COLOR[tool];
            ctx.lineWidth = 2;
            ctx.strokeRect(...rect(s.x - d.pw / 2, s.z - d.pd / 2, s.x + d.pw / 2, s.z + d.pd / 2));
            ctx.lineWidth = 1;
        }
    }
    // Pintu dock otomatis di dinding terdekat tiap kelompok slot inbound/outbound
    for (const door of dockDoors(layout, d)) {
        const horiz = door.wall === 'N' || door.wall === 'S';
        const hw = door.width / 2, th = 0.35;
        const r = horiz ? rect(door.x - hw, door.z - th, door.x + hw, door.z + th) : rect(door.x - th, door.z - hw, door.x + th, door.z + hw);
        ctx.fillStyle = ZONE_COLOR[door.zone];
        ctx.fillRect(...r);
    }
    ctx.fillStyle = '#f2b01e';
    ctx.font = `700 ${clamp(d.pd * scale * 0.9, 8, 12)}px Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const r of layout.rows) { const [px, py] = toPx(layout.x0 - 0.8, r.z); ctx.fillText(r.label, px, py); }

    // Charger: hijau valid, merah tidak valid
    chargers.forEach((c, i) => {
        const g = chargerGeom(c, d);
        drawCharger(ctx, toPx, { ...g, id: i + 1 }, chargerProblem(c, d, layout, chargers) ? BAD : OK, scale);
    });
    if (ghost) {
        const g = chargerGeom(ghost, d);
        const bad = chargers.length >= MAX_CHARGERS || chargerProblem(ghost, d, layout, [...chargers, ghost]);
        ctx.globalAlpha = 0.55;
        drawCharger(ctx, toPx, g, bad ? BAD : OK, scale, '+');
        ctx.globalAlpha = 1;
    }

    // Posisi awal AGV: terparkir di charger pertama, atau di jalan silang kiri
    const home = chargers[0] ? chargerGeom(chargers[0], d).park : { x: -d.AL / 2 + cfg.pathWidth / 2, z: -d.AW / 2 + d.L / 2 + 0.3, yaw: -Math.PI / 2 };
    const front = d.L / 2 + MAST_T;
    const poly = (pts, fill) => {
        ctx.beginPath();
        pts.forEach(([lx, lz], i) => { const [px, py] = toPx(...toWorld(home.x, home.z, home.yaw, lx, lz)); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
    };
    for (const sg of [-1, 1]) {
        const z = sg * d.spread / 2;
        poly([[front, z - d.tineW / 2], [front + d.forkLen, z - d.tineW / 2], [front + d.forkLen, z + d.tineW / 2], [front, z + d.tineW / 2]], '#c9d1d9');
    }
    poly([[-d.L / 2, -d.W / 2], [front, -d.W / 2], [front, d.W / 2], [-d.L / 2, d.W / 2]], '#f2b01e');
    poly([[front - 0.1, 0], [front - d.L * 0.45, -d.W * 0.3], [front - d.L * 0.45, d.W * 0.3]], '#111');

    $('previewInfo').textContent = tr('preview.info', { slots: layout.slots.length, rows: layout.rows.length, bays: layout.nx, ch: chargers.length });
    renderList(d, layout);
    const zc = layout.zoneCount;
    $('zoneSummary').innerHTML = ZONE_TYPES.map((z) => `<span><i style="background:${ZONE_COLOR[z]}"></i>${tr(`tool.${z}`)} <b>${zc[z]}</b></span>`).join('')
        + `<span><i style="background:#f2b01e"></i>${tr('tool.storage')} <b>${layout.slots.length - zc.in - zc.out - zc.stg}</b></span>`;
}

function renderList(d, layout) {
    const el = $('chargerList');
    if (!chargers.length) { el.innerHTML = `<li class="hint">${tr('ch.none')}</li>`; return; }
    const wallName = { N: tr('wall.N'), S: tr('wall.S'), W: tr('wall.W'), E: tr('wall.E') };
    el.innerHTML = chargers.map((c, i) => {
        const bad = d && chargerProblem(c, d, layout, chargers);
        return `<li class="${bad ? 'bad' : ''}"><span>&#9889; ${tr('ch.label', { n: i + 1 })}</span>`
            + `<span class="val">${wallName[c.wall]} &middot; ${c.t.toFixed(1)} m</span>`
            + `<button type="button" class="x" data-i="${i}" title="${tr('ch.remove')}">&times;</button></li>`;
    }).join('');
}
