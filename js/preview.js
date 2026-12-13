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
import { drawRackFrames, drawNoGo } from './minimap.js';
import { computeLayout, cutColumns, fullRoad } from './layout.js';

const W = 340, PAD = 12;
const OK = '#3fb950', BAD = '#f0524b';

let chargers = defaultChargers();
let zones = null;          // { kode sel Baris-Bay: 'in' | 'out' | 'stg' }; null = isi bawaan saat render pertama
let tool = 'charger';      // alat aktif: 'charger' | 'in' | 'out' | 'stg' | 'storage'
let rackRows = new Set();  // format hybrid: label baris (seluruh baris) atau kode sel (blok slot) yang menjadi rak
let roads = [];            // jalan silang tambahan { c0, c1, r0, r1 } (island), lihat layout.js
let noGo = [];             // area no-go { x0, z0, x1, z1 } (m)
let holes = new Set();     // kode sel yang dihapus dengan alat Storage (lantai kosong), lihat layout.js
let dragRect = null;       // persegi yang sedang ditarik (alat jalan / no-go / storage) { x0, z0, x1, z1, px, pz, mode }
const undoStack = [];      // riwayat keadaan preview untuk Undo (maks. 50)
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
export const getRoads = () => roads.map((r) => ({ ...r }));

// Keadaan preview lengkap (untuk undo dan ekspor/impor skenario).
export function getPreviewState() {
    return JSON.parse(JSON.stringify({ chargers, zones: zones || {}, rackRows: [...rackRows], roads, noGo, holes: [...holes] }));
}
export function setPreviewState(st, record = true) {
    if (record) pushUndo();
    chargers = st.chargers || defaultChargers();
    zones = st.zones || null;
    rackRows = new Set(st.rackRows || []);
    roads = st.roads || [];
    noGo = st.noGo || [];
    holes = new Set(st.holes || []);
    renderPreview();
}
function pushUndo() {
    undoStack.push(JSON.stringify(getPreviewState()));
    if (undoStack.length > 50) undoStack.shift();
    const b = $('btnUndoLayout');
    if (b) b.disabled = false;
}
function undo() {
    const s = undoStack.pop();
    if (s) setPreviewState(JSON.parse(s), false);
    $('btnUndoLayout').disabled = !undoStack.length;
}
export const getNoGo = () => noGo.map((r) => ({ ...r }));
export const getHoles = () => [...holes];

// Deret slot tak terputus di baris slot s (berhenti di jalan / no-go / lantai kosong): satu blok rak.
function runOf(s) {
    const L = last.layout, at = (i) => (i >= 0 && i < L.nx ? L.grid[s.row * L.nx + i] : null);
    let a = s.bay, b = s.bay;
    while (at(a - 1)) a--;
    while (at(b + 1)) b++;
    const out = [];
    for (let i = a; i <= b; i++) out.push(at(i));
    return out;
}

// Alat Storage: mode dari sel awal drag. Slot zona -> 'reset' (jadi storage), slot storage -> 'erase'
// (hapus slot), sel tanpa slot -> 'add' (kembalikan slot yang dihapus).
function storageMode(p) {
    const s = slotUnder(p);
    return s ? (s.zone ? 'reset' : 'erase') : 'add';
}
const STORAGE_COLOR = { reset: '#f2b01e', erase: '#f0524b', add: '#3fb950' };

// Terapkan alat Storage ke semua sel di kotak (koordinat dunia).
function applyStorage(r, mode) {
    const g = gridRange(r);
    if (!g) return false;
    const L = last.layout, inG = (q) => q.row >= g.r0 && q.row <= g.r1 && q.bay >= g.c0 && q.bay <= g.c1;
    let n = 0;
    if (mode === 'add') { for (const h of L.holes || []) if (inG(h) && holes.delete(h.id)) n++; return n > 0; }
    for (const s of L.slots) {
        if (!inG(s)) continue;
        if (mode === 'reset') { if (zones[s.cell]) { delete zones[s.cell]; n++; } }
        else { holes.add(s.cell); delete zones[s.cell]; rackRows.delete(s.cell); n++; }
    }
    return n > 0;
}
const snap = (v) => Math.round(v * 2) / 2;   // grid 0.5 m untuk area no-go

// Kolom bay & baris yang tersentuh persegi dunia (alat jalan): { c0, c1, r0, r1 } atau null.
function gridRange(r) {
    if (!last) return null;
    const L = last.layout, d = last.d;
    const xa = Math.min(r.x0, r.x1), xb = Math.max(r.x0, r.x1), za = Math.min(r.z0, r.z1), zb = Math.max(r.z0, r.z1);
    const cols = [], rs = [];
    for (let i = 0; i < L.nx; i++) { const x = L.sx + i * L.pitch; if (x + d.pw / 2 >= xa && x - d.pw / 2 <= xb) cols.push(i); }
    L.rows.forEach((row, ri) => { if (row.z + d.pd / 2 >= za && row.z - d.pd / 2 <= zb) rs.push(ri); });
    if (!cols.length || !rs.length) return null;
    return { c0: cols[0], c1: cols[cols.length - 1], r0: rs[0], r1: rs[rs.length - 1] };
}
const inRect = (x, z, a) => x >= a.x0 && x <= a.x1 && z >= a.z0 && z <= a.z1;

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
        const p0 = worldAt(e);
        if (tool === 'aisle' || tool === 'nogo' || tool === 'storage') {   // tarik persegi; klik = hapus / satu sel
            if (!p0) return;
            dragRect = { x0: snap(p0[0]), z0: snap(p0[1]), x1: snap(p0[0]), z1: snap(p0[1]), px: p0[0], pz: p0[1], raw: [p0[0], p0[1], p0[0], p0[1]] };
            if (tool === 'storage') dragRect.mode = storageMode(p0);
            return;
        }
        if (tool === 'rack') {   // klik slot = bloknya (deret slot tak terputus di baris itu) menjadi / batal rak
            const s = slotUnder(worldAt(e));
            if (!s) return;
            const lab = last.layout.rows[s.row].label, run = runOf(s);
            pushUndo();
            const on = rackRows.has(lab) || run.some((q) => rackRows.has(q.cell));
            if (rackRows.has(lab)) {   // seluruh baris -> blok lain di baris itu tetap rak
                rackRows.delete(lab);
                for (const q of last.layout.slots) if (q.row === s.row && !run.includes(q)) rackRows.add(q.cell);
            }
            for (const q of run) { if (on) rackRows.delete(q.cell); else rackRows.add(q.cell); }
            renderPreview();
            return;
        }
        const s0 = slotUnder(p0);
        if (!s0) return;
        pushUndo();   // satu langkah undo untuk seluruh sapuan drag
        painting = tool;
        if (paint(s0, painting)) renderPreview();
    });
    window.addEventListener('mouseup', () => {
        painting = null;
        if (!dragRect) return;
        const r = dragRect;
        dragRect = null;
        const click = Math.hypot(r.raw[2] - r.raw[0], r.raw[3] - r.raw[1]) < 0.4;
        if (tool === 'storage') {
            const before = JSON.stringify(getPreviewState());
            if (applyStorage({ x0: r.raw[0], z0: r.raw[1], x1: r.raw[2], z1: r.raw[3] }, r.mode)) {
                undoStack.push(before);
                if (undoStack.length > 50) undoStack.shift();
                $('btnUndoLayout').disabled = false;
            }
        } else if (tool === 'aisle') {
            if (click) {   // klik jalan yang ada = hapus
                const a = last && last.layout.aisles.find((q) => q.road && inRect(r.px, r.pz, q));
                if (a) { pushUndo(); roads = roads.filter((q) => !(q.c0 === a.road.c0 && q.r0 === a.road.r0 && q.c1 === a.road.c1 && q.r1 === a.road.r1)); }
            } else {
                const g = gridRange({ x0: r.raw[0], z0: r.raw[1], x1: r.raw[2], z1: r.raw[3] });
                if (g) { pushUndo(); roads.push(g); } else flash(tr('tool.aisleBad'));
            }
        } else if (click) {
            const k = noGo.findIndex((q) => inRect(r.px, r.pz, q));
            if (k >= 0) { pushUndo(); noGo.splice(k, 1); }
        } else if (Math.abs(r.x1 - r.x0) >= 0.5 && Math.abs(r.z1 - r.z0) >= 0.5) {
            pushUndo();
            noGo.push({ x0: Math.min(r.x0, r.x1), z0: Math.min(r.z0, r.z1), x1: Math.max(r.x0, r.x1), z1: Math.max(r.z0, r.z1) });
        }
        renderPreview();
    });
    canvas.addEventListener('mousemove', (e) => {
        const p = worldAt(e);
        if (tool === 'aisle' || tool === 'nogo' || tool === 'storage') {
            ghost = null; hoverSlot = tool === 'storage' && !dragRect ? slotUnder(p) : null;
            if (dragRect && p) { dragRect.x1 = snap(p[0]); dragRect.z1 = snap(p[1]); dragRect.raw[2] = p[0]; dragRect.raw[3] = p[1]; }
            canvas.style.cursor = p ? 'crosshair' : 'default';
            renderPreview();
            return;
        }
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
    $('btnRandomLayout').addEventListener('click', () => { pushUndo(); randomLayout(); });
    $('btnClearLayout').addEventListener('click', () => { if (!roads.length && !noGo.length && !holes.size) return; pushUndo(); roads = []; noGo = []; holes = new Set(); renderPreview(); });
    $('btnUndoLayout').addEventListener('click', undo);
    $('btnUndoLayout').disabled = true;
    // Ctrl+Z saat form setup terbuka (bukan saat mengetik di input)
    window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && $('setup').style.display !== 'none' && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) { e.preventDefault(); undo(); }
    });
    canvas.addEventListener('click', (e) => {
        const p = worldAt(e);
        if (!p || tool !== 'charger') return;
        const hit = hitCharger(p);
        if (hit >= 0) { pushUndo(); chargers.splice(hit, 1); }
        else {
            const c = snapGhost(p);
            if (!c) return;
            if (chargers.length >= MAX_CHARGERS) { flash(tr('ch.max', { max: MAX_CHARGERS })); return; }
            const prob = chargerProblem(c, last.d, last.layout, [...chargers, c]);
            if (prob) { flash(tr(prob === 'overlap' ? 'ch.badOverlap' : prob === 'nogo' ? 'ch.badNoGo' : 'ch.badAisle')); return; }
            pushUndo();
            chargers.push(c);
        }
        ghost = null;
        renderPreview();
    });
    $('chargerList').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-i]');
        if (b) { pushUndo(); chargers.splice(+b.dataset.i, 1); renderPreview(); }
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
    cfg.roads = roads;
    cfg.noGo = noGo;
    cfg.holes = [...holes];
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
    roads = layout.roads.map((r) => ({ ...r }));   // dijepit ke grid; yang tidak valid lagi dibuang
    last = { d, layout };
    // Alat "baris rak" hanya untuk format hybrid
    if (cfg.storageFormat !== 'hybrid' && tool === 'rack') tool = 'charger';
    for (const b of $('previewTools').children) {
        b.classList.toggle('on', b.dataset.tool === tool);
        if (b.dataset.tool === 'rack') b.style.display = cfg.storageFormat === 'hybrid' ? '' : 'none';
    }
    rackRows = new Set([...rackRows].filter((k) => layout.rows.some((r) => r.label === k) || layout.slots.some((s) => s.cell === k)));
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
    // Sel yang dihapus (lantai kosong): garis putus-putus samar, bisa dikembalikan dengan alat Storage
    if (tool === 'storage' && layout.holes.length) {
        ctx.setLineDash([2, 2]);
        ctx.strokeStyle = 'rgba(217, 221, 226, 0.22)';
        for (const q of layout.holes) ctx.strokeRect(...rect(q.x - d.pw / 2, q.z - d.pd / 2, q.x + d.pw / 2, q.z + d.pd / 2));
        ctx.setLineDash([]);
    }
    drawRackFrames(ctx, layout, d, rect);
    drawNoGo(ctx, layout, rect);
    if (dragRect) {
        ctx.setLineDash([4, 3]);
        ctx.lineWidth = 1.5;
        if (tool === 'aisle' || tool === 'storage') {   // pratinjau sel yang terkena (jalan: dilebarkan ke lebar jalan)
            const g = gridRange({ x0: dragRect.raw[0], z0: dragRect.raw[1], x1: dragRect.raw[2], z1: dragRect.raw[3] });
            if (g) {
                if (tool === 'aisle' && g.c1 - g.c0 + 1 < layout.cutW) g.c1 = Math.min(layout.nx - 1, g.c0 + layout.cutW - 1);
                const col = tool === 'aisle' ? '#58a6ff' : STORAGE_COLOR[dragRect.mode];
                ctx.strokeStyle = col;
                ctx.fillStyle = col + '2e';
                const rr = rect(layout.sx + g.c0 * layout.pitch - d.pw / 2, layout.rows[g.r0].z - d.pd / 2, layout.sx + g.c1 * layout.pitch + d.pw / 2, layout.rows[g.r1].z + d.pd / 2);
                ctx.fillRect(...rr);
                ctx.strokeRect(...rr);
            }
        } else {
            ctx.strokeStyle = '#f0524b';
            ctx.strokeRect(...rect(Math.min(dragRect.x0, dragRect.x1), Math.min(dragRect.z0, dragRect.z1), Math.max(dragRect.x0, dragRect.x1), Math.max(dragRect.z0, dragRect.z1)));
        }
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
    }
    if (hoverSlot && tool === 'rack') {   // blok yang akan ikut berubah (tidak menembus jalan / lantai kosong)
        const run = runOf(layout.grid[hoverSlot.row * layout.nx + hoverSlot.bay] || hoverSlot);
        const a = run[0], b = run[run.length - 1];
        ctx.strokeStyle = '#58a6ff';
        ctx.lineWidth = 2;
        ctx.strokeRect(...rect(a.x - d.pw / 2 - 0.1, a.z - d.pd / 2 - 0.1, b.x + d.pw / 2 + 0.1, b.z + d.pd / 2 + 0.1));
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

// Acak bentuk layout: ukuran gudang, island (jalan silang tambahan), dan 0-2 area kerja manusia (no-go)
// di ujung island. Diulang sampai valid; zona & charger kembali ke bawaan.
function randomLayout() {
    const rnd = (a, b, step = 1) => a + Math.floor(Math.random() * ((b - a) / step + 1)) * step;
    for (let tries = 0; tries < 30; tries++) {
        $('areaLength').value = rnd(24, 48, 2);
        $('areaWidth').value = rnd(16, 30, 2);
        const cfg = readConfig();
        const m = cutColumns(cfg);
        const L0 = computeLayout({ ...cfg, zones: {}, roads: [], noGo: [] });
        if (L0.nx < 8 || L0.rows.length < 2) continue;
        // island: panjang acak 6..14 kolom
        const nc = [];
        for (let k = rnd(6, 14); k + m <= L0.nx - 4; k += m + rnd(6, 14)) nc.push(k);
        // sebagian jalan hanya memotong sebagian baris (island tidak seragam)
        const nr = L0.rows.length;
        const rd = nc.map((k) => {
            const full = fullRoad(k, m, nr);
            if (nr >= 4 && Math.random() < 0.4) { const half = 2 * Math.floor(nr / 4); return Math.random() < 0.5 ? { ...full, r1: half - 1 } : { ...full, r0: half }; }
            return full;
        });
        const L1 = computeLayout({ ...cfg, zones: {}, roads: rd, noGo: [] });
        // no-go: blok slot di ujung island, bukan di pasangan baris pertama (zona bawaan)
        const ng = [];
        const nNoGo = rnd(0, 2), pairs = [];
        for (let r = 2; r + 1 < L1.rows.length; r += 2) pairs.push(r);
        for (let n = 0; n < nNoGo && pairs.length; n++) {
            const r = pairs.splice(Math.floor(Math.random() * pairs.length), 1)[0];
            const ends = [0, ...nc.map((k) => k + m)], starts = ends[Math.floor(Math.random() * ends.length)];
            const len = rnd(2, 4), i0 = starts, i1 = Math.min(L1.nx - 1, i0 + len - 1);
            const za = L1.rows[r].z - cfg.paletteLength / 2, zb = L1.rows[r + 1].z + cfg.paletteLength / 2;
            const xa = L1.sx + i0 * L1.pitch - cfg.paletteWidth / 2 - cfg.boxGap / 2, xb = L1.sx + i1 * L1.pitch + cfg.paletteWidth / 2 + cfg.boxGap / 2;
            ng.push({ x0: xa, z0: za, x1: xb, z1: zb });
        }
        roads = rd; noGo = ng; zones = null; chargers = defaultChargers(); holes = new Set();
        if (cfg.storageFormat === 'hybrid') rackRows = new Set(L1.rows.filter(() => Math.random() < 0.5).map((r) => r.label));
        const full = { ...cfg, chargers, zones: {}, rackRows: [...rackRows], roads, noGo, holes: [] };
        const v = validate(full);
        if (!v.errors.length && v.layout.slots.length >= 24) break;
    }
    renderPreview();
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
