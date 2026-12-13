// Perencana rute Hybrid A* untuk AGV kemudi-belakang (tanpa Three.js).
// State = titik poros depan (poros tetap) + yaw; titik ini bergerak searah hadap, sama seperti fisika.
// Tabrakan dicek dengan titik-titik sampel footprint (bodi, garpu/muatan) pada occupancy grid 2D.
// Perencanaan berjalan bertahap (generator) supaya tidak membekukan tampilan.
import { MAST_T, MAX_STEER } from './constants.js';
import { tr } from './i18n.js';
import { toWorld } from './geometry.js';
import { planSolids } from './fleet.js';

const RES = 0.05;             // resolusi occupancy grid (m)
const MARGIN = 0.05;          // jarak aman minimum ke palet / dinding (m)
const XY_RES = 0.1;           // diskretisasi posisi untuk closed set (m)
const YAW_BINS = 72;          // diskretisasi arah (5°)
const STEP = 0.35;            // panjang satu primitif gerak (m)
const SUB = 0.07;             // sub-langkah cek tabrakan (m)
const H_RES = 0.2;            // resolusi grid heuristik (m)
const MAX_EXPAND = 250000;
const CHUNK = 150;            // ekspansi per giliran sebelum yield

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Occupancy grid: 1 = dekat palet / dinding (dan blok slot pada mode rute 'strict').
export function buildOccupancy(S, margin = MARGIN) {
    const d = S.dim;
    const nx = Math.ceil(d.AL / RES), nz = Math.ceil(d.AW / RES);
    const x0 = -d.AL / 2, z0 = -d.AW / 2;
    const occ = new Uint8Array(nx * nz);
    const m = Math.ceil(margin / RES);
    for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) if (i < m || j < m || i >= nx - m || j >= nz - m) occ[j * nx + i] = 1;
    }
    // palet + pile charger + tiang rak (beam tidak: berada di dalam baris rak yang ditutup blockStorage,
    // dan garpu/muatan saat berjalan lewat di bawah beam level 2)
    const solids = [...S.loads.filter((L) => !L.carried), ...(S.obstacles || []).filter((ob) => !ob.y0), ...planSolids(S)];
    for (const L of solids) {
        const o = L.o, hx = o.hx + margin, hz = o.hz + margin;
        const ex = hx * Math.abs(o.c) + hz * Math.abs(o.s), ez = hx * Math.abs(o.s) + hz * Math.abs(o.c);
        const i0 = Math.max(0, Math.floor((o.cx - ex - x0) / RES)), i1 = Math.min(nx - 1, Math.floor((o.cx + ex - x0) / RES));
        const j0 = Math.max(0, Math.floor((o.cz - ez - z0) / RES)), j1 = Math.min(nz - 1, Math.floor((o.cz + ez - z0) / RES));
        for (let j = j0; j <= j1; j++) {
            const dz = z0 + (j + 0.5) * RES - o.cz;
            for (let i = i0; i <= i1; i++) {
                const dx = x0 + (i + 0.5) * RES - o.cx;
                if (Math.abs(dx * o.c - dz * o.s) <= hx && Math.abs(dx * o.s + dz * o.c) <= hz) occ[j * nx + i] = 1;
            }
        }
    }
    // Mode strict: semua slot ditutup. Baris rak selalu ditutup (AGV tidak bisa menerobos di bawah beam).
    const strict = S.cfg.routeMode === 'strict';
    if (strict || S.layout.rack.rows) blockStorage(S, occ, nx, nz, x0, z0, margin, strict ? null : (sl) => sl.rack);
    return { occ, nx, nz, x0, z0 };
}

// Mode rute 'strict' (prioritas keselamatan): seluruh area slot, kosong maupun terisi, dianggap rintangan,
// sehingga AGV hanya melintas di jalan (aisle) dan jalan silang. Celah antar slot dalam satu baris dan
// antar baris yang saling membelakangi ikut ditutup; sisi muka slot (menghadap jalan) tidak diperlebar.
// Slot yang sedang ditempati AGV (bodi/garpu/muatan) dikecualikan supaya AGV bisa keluar dari slot
// setelah mengambil / meletakkan palet; masuk ke slot tetap ditangani docking di autopilot.
// only(sl) opsional: hanya slot yang lolos filter ini yang ditutup (dipakai untuk baris rak).
function blockStorage(S, occ, nx, nz, x0, z0, margin, only = null) {
    const d = S.dim, g = S.cfg.boxGap, a = S.agv;
    const pts = [];
    for (let s = -d.L / 2; s <= d.L / 2 + MAST_T + d.forkLen + 1e-9; s += 0.2) pts.push(toWorld(a.x, a.z, a.yaw, s, 0));
    const clear = d.W / 2 + margin + 0.1;
    // Slot rak: hanya slot yang benar-benar dilalui garis tengah AGV yang dibebaskan, supaya rute tidak
    // mengayunkan garpu / bodi ke bay rak tetangga (ada beam di atasnya)
    const near = (sl) => {
        const c = sl.rack ? margin + 0.1 : clear;
        return pts.some(([x, z]) => Math.abs(x - sl.x) <= d.pw / 2 + c && Math.abs(z - sl.z) <= d.pd / 2 + c);
    };
    const fill = (xa, xb, za, zb) => {
        const i0 = Math.max(0, Math.floor((xa - x0) / RES)), i1 = Math.min(nx - 1, Math.floor((xb - x0) / RES));
        const j0 = Math.max(0, Math.floor((za - z0) / RES)), j1 = Math.min(nz - 1, Math.floor((zb - z0) / RES));
        for (let j = j0; j <= j1; j++) occ.fill(1, j * nx + i0, j * nx + i1 + 1);
    };
    for (const sl of S.layout.slots) {
        if ((only && !only(sl)) || near(sl)) continue;
        const back = g / 2 + margin;   // sisi belakang slot (menuju baris pasangannya)
        const za = sl.face > 0 ? sl.z - d.pd / 2 - back : sl.z - d.pd / 2 - margin;
        const zb = sl.face > 0 ? sl.z + d.pd / 2 + margin : sl.z + d.pd / 2 + back;
        fill(sl.x - d.pw / 2 - g / 2 - margin, sl.x + d.pw / 2 + g / 2 + margin, za, zb);
    }
}

// Titik sampel footprint AGV (relatif titik poros depan): tepi tiap persegi + garis tengahnya.
function footprint(S) {
    const d = S.dim, front = d.L / 2 + MAST_T;
    const rects = [[-d.L / 2, front, -d.W / 2, d.W / 2]];
    if (S.carried.length) {
        for (const cr of S.carried) {
            // muatan dibawa hampir lurus terhadap AGV; ambil kotak pembatasnya
            const c = Math.abs(Math.cos(cr.dyaw)), s = Math.abs(Math.sin(cr.dyaw));
            const ex = d.pd / 2 * c + d.pw / 2 * s, ez = d.pd / 2 * s + d.pw / 2 * c;
            rects.push([cr.lx - ex, cr.lx + ex, cr.lz - ez, cr.lz + ez]);
        }
    } else {
        const hw = d.spread / 2 + d.tineW / 2;
        rects.push([front, front + d.forkLen, -hw, hw]);
    }
    const px = [], pz = [], cx = [], cz = [], cr = [];
    const add = (x, z) => { px.push(x - d.axleX); pz.push(z); };
    for (const [xa, xb, za, zb] of rects) {
        // lingkaran penutup untuk uji cepat "pasti bebas"
        const len = xb - xa, wid = zb - za, ncir = Math.max(1, Math.ceil(len / wid)), sp = len / ncir;
        for (let k = 0; k < ncir; k++) { cx.push(xa + sp * (k + 0.5) - d.axleX); cz.push((za + zb) / 2); cr.push(Math.hypot(wid / 2, sp / 2)); }
        const nx = Math.max(1, Math.ceil((xb - xa) / 0.08)), nz = Math.max(1, Math.ceil((zb - za) / 0.08));
        for (let k = 0; k <= nx; k++) { const x = xa + (xb - xa) * k / nx; add(x, za); add(x, zb); }
        for (let k = 1; k < nz; k++) { const z = za + (zb - za) * k / nz; add(xa, z); add(xb, z); }
        const nc = Math.max(1, Math.ceil((xb - xa) / 0.3));
        for (let k = 1; k < nc; k++) add(xa + (xb - xa) * k / nc, (za + zb) / 2);
    }
    return { px: Float64Array.from(px), pz: Float64Array.from(pz), cx, cz, cr };
}

// Transformasi jarak Euclid (Felzenszwalb): jarak tiap sel ke sel terisi terdekat (m).
function distanceField(grid) {
    const { occ, nx, nz } = grid, INF = 1e20, n = Math.max(nx, nz);
    const D = new Float64Array(nx * nz);
    for (let k = 0; k < D.length; k++) D[k] = occ[k] ? 0 : INF;
    const f = new Float64Array(n), out = new Float64Array(n), v = new Int32Array(n), zz = new Float64Array(n + 1);
    const pass = (len, get, set) => {
        for (let q = 0; q < len; q++) f[q] = get(q);
        let k = 0; v[0] = 0; zz[0] = -INF; zz[1] = INF;
        const sect = (q) => ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
        for (let q = 1; q < len; q++) {
            let s = sect(q);
            while (s <= zz[k]) { k--; s = sect(q); }
            k++; v[k] = q; zz[k] = s; zz[k + 1] = INF;
        }
        k = 0;
        for (let q = 0; q < len; q++) { while (zz[k + 1] < q) k++; out[q] = (q - v[k]) ** 2 + f[v[k]]; }
        for (let q = 0; q < len; q++) set(q, out[q]);
    };
    for (let j = 0; j < nz; j++) pass(nx, (q) => D[j * nx + q], (q, val) => { D[j * nx + q] = val; });
    for (let i = 0; i < nx; i++) pass(nz, (q) => D[q * nx + i], (q, val) => { D[q * nx + i] = val; });
    for (let k = 0; k < D.length; k++) D[k] = Math.sqrt(D[k]) * RES;
    return D;
}

function makeChecker(grid, fp) {
    const { occ, nx, nz, x0, z0 } = grid, { px, pz } = fp, n = px.length;
    const D = grid.dist || (grid.dist = distanceField(grid));
    const nc = fp.cx.length;
    return (ax, az, yaw) => {
        const c = Math.cos(yaw), s = Math.sin(yaw);
        // Uji cepat: semua lingkaran penutup jauh dari rintangan -> pasti bebas
        let sure = true;
        for (let k = 0; k < nc && sure; k++) {
            const i = Math.floor((ax + fp.cx[k] * c + fp.cz[k] * s - x0) / RES);
            const j = Math.floor((az - fp.cx[k] * s + fp.cz[k] * c - z0) / RES);
            if (i < 0 || j < 0 || i >= nx || j >= nz || D[j * nx + i] <= fp.cr[k] + 1.5 * RES) sure = false;
        }
        if (sure) return false;
        for (let k = 0; k < n; k++) {
            const i = Math.floor((ax + px[k] * c + pz[k] * s - x0) / RES);
            const j = Math.floor((az - px[k] * s + pz[k] * c - z0) / RES);
            if (i < 0 || j < 0 || i >= nx || j >= nz || occ[j * nx + i]) return true;
        }
        return false;
    };
}

// Heuristik: jarak Dijkstra 2D (8 arah) dari titik tujuan, menghindari area dekat rintangan.
function heuristicGrid(S, grid, gx, gz) {
    const d = S.dim;
    const nx = Math.ceil(d.AL / H_RES), nz = Math.ceil(d.AW / H_RES);
    const x0 = -d.AL / 2, z0 = -d.AW / 2;
    const rad = Math.max(0.1, Math.min(d.W / 2, d.L / 2 + MAST_T - d.axleX) - 0.05);
    const D = grid.dist || (grid.dist = distanceField(grid));
    const blocked = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) {
        for (let i = 0; i < nx; i++) {
            const fi = Math.min(grid.nx - 1, Math.floor(((i + 0.5) * H_RES) / RES)), fj = Math.min(grid.nz - 1, Math.floor(((j + 0.5) * H_RES) / RES));
            blocked[j * nx + i] = D[fj * grid.nx + fi] <= rad ? 1 : 0;
        }
    }
    const dist = new Float64Array(nx * nz).fill(Infinity);
    const cell = (x, z) => Math.min(nz - 1, Math.max(0, Math.floor((z - z0) / H_RES))) * nx + Math.min(nx - 1, Math.max(0, Math.floor((x - x0) / H_RES)));
    const heap = new Heap();
    const g0 = cell(gx, gz);
    dist[g0] = 0;
    heap.push(g0, 0);
    while (heap.size) {
        const [c, dc] = heap.pop();
        if (dc > dist[c]) continue;
        const ci = c % nx, cj = (c - ci) / nx;
        for (let v = -1; v <= 1; v++) {
            for (let u = -1; u <= 1; u++) {
                if (!u && !v) continue;
                const a = ci + u, b = cj + v;
                if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
                const k = b * nx + a;
                if (blocked[k]) continue;
                const nd = dc + (u && v ? Math.SQRT2 : 1) * H_RES;
                if (nd < dist[k]) { dist[k] = nd; heap.push(k, nd); }
            }
        }
    }
    // Sel terblokir (pendekatan kasar) diberi nilai tetangga terdekat + 1 sel
    for (let pass = 0; pass < 3; pass++) {
        for (let j = 0; j < nz; j++) {
            for (let i = 0; i < nx; i++) {
                const k = j * nx + i;
                if (!blocked[k]) continue;
                let best = dist[k];
                for (let v = -1; v <= 1; v++) {
                    for (let u = -1; u <= 1; u++) {
                        const a = i + u, b = j + v;
                        if (a >= 0 && b >= 0 && a < nx && b < nz) best = Math.min(best, dist[b * nx + a] + H_RES * 1.5);
                    }
                }
                dist[k] = best;
            }
        }
    }
    return (x, z) => dist[cell(x, z)];
}

// Binary min-heap sederhana (id, prioritas).
class Heap {
    constructor() { this.ids = []; this.pr = []; }
    get size() { return this.ids.length; }
    push(id, p) {
        const { ids, pr } = this;
        let i = ids.length;
        ids.push(id); pr.push(p);
        while (i > 0) {
            const up = (i - 1) >> 1;
            if (pr[up] <= p) break;
            ids[i] = ids[up]; pr[i] = pr[up]; i = up;
        }
        ids[i] = id; pr[i] = p;
    }
    pop() {
        const { ids, pr } = this;
        const top = [ids[0], pr[0]];
        const id = ids.pop(), p = pr.pop();
        const n = ids.length;
        if (n) {
            let i = 0;
            for (;;) {
                let c = 2 * i + 1;
                if (c >= n) break;
                if (c + 1 < n && pr[c + 1] < pr[c]) c++;
                if (pr[c] >= p) break;
                ids[i] = ids[c]; pr[i] = pr[c]; i = c;
            }
            ids[i] = id; pr[i] = p;
        }
        return top;
    }
}

const axleOf = (S, p) => ({ x: p.x + S.dim.axleX * Math.cos(p.yaw), z: p.z - S.dim.axleX * Math.sin(p.yaw), yaw: p.yaw });
export const centerOfAxle = (S, q) => ({ x: q.x - S.dim.axleX * Math.cos(q.yaw), z: q.z + S.dim.axleX * Math.sin(q.yaw), yaw: q.yaw });

// Apakah pose AGV (pusat) bebas tabrakan menurut occupancy grid saat ini.
export function poseFree(S, p, grid = buildOccupancy(S)) {
    const q = axleOf(S, p);
    return !makeChecker(grid, footprint(S))(q.x, q.z, q.yaw);
}

/**
 * Rencanakan rute dari pose AGV saat ini ke wilayah tujuan.
 * margin: jarak aman ke rintangan (m); maxExpand: batas ekspansi node.
 * goal: { x, z, yaw } pose pusat AGV nominal; tol: { lat, alongMin, alongMax, yaw }
 * (along/lat diukur relatif arah hadap tujuan). Generator: yield null selama bekerja,
 * return { path } (titik poros depan {x,z,yaw,dir}) atau { error }.
 */
export const planStats = { expanded: 0 };

export function* planPath(S, goal, tol, margin = MARGIN, maxExpand = MAX_EXPAND) {
    const d = S.dim, wb = d.wheelbase;
    const fp = footprint(S);     // diambil sekarang: muatan yang dibawa saat rencana dibuat
    const grid = buildOccupancy(S, margin);
    yield null;
    grid.dist = distanceField(grid);
    yield null;
    const collide = makeChecker(grid, fp);
    const start = axleOf(S, S.agv);
    const G = axleOf(S, goal);
    const gfx = Math.cos(G.yaw), gfz = -Math.sin(G.yaw), grx = Math.sin(G.yaw), grz = Math.cos(G.yaw);

    // Pastikan wilayah tujuan punya setidaknya satu pose bebas
    let anyFree = false;
    for (let a = tol.alongMin; a <= tol.alongMax + 1e-9 && !anyFree; a += 0.05) {
        anyFree = !collide(G.x + gfx * a, G.z + gfz * a, G.yaw);
    }
    if (!anyFree) return { error: tr('pl.noFree') };

    const hfun = heuristicGrid(S, grid, G.x, G.z);
    yield null;
    if (!isFinite(hfun(start.x, start.z))) return { error: tr('pl.notConnected') };

    const isGoal = (x, z, yaw) => {
        if (Math.abs(wrap(yaw - G.yaw)) > tol.yaw) return false;
        const dx = x - G.x, dz = z - G.z;
        const along = dx * gfx + dz * gfz, lat = dx * grx + dz * grz;
        return Math.abs(lat) <= tol.lat && along >= tol.alongMin && along <= tol.alongMax;
    };
    const heur = (x, z, yaw) => 1.6 * Math.max(hfun(x, z), Math.hypot(x - G.x, z - G.z)) + 0.3 * Math.abs(wrap(yaw - G.yaw));

    // Node disimpan di array paralel
    const NX = [], NZ = [], NY = [], NG = [], NP = [], NS = [], ND = [], NL = [];
    const addNode = (x, z, yaw, g, parent, steer, dir, len) => {
        NX.push(x); NZ.push(z); NY.push(yaw); NG.push(g); NP.push(parent); NS.push(steer); ND.push(dir); NL.push(len);
        return NX.length - 1;
    };
    const keyOf = (x, z, yaw) => {
        const i = Math.floor((x - grid.x0) / XY_RES), j = Math.floor((z - grid.z0) / XY_RES);
        const k = Math.floor(((wrap(yaw) + Math.PI) / (2 * Math.PI)) * YAW_BINS) % YAW_BINS;
        return (j * 100000 + i) * YAW_BINS + k;
    };
    const steers = [-1, -0.5, 0, 0.5, 1].map((k) => k * 0.85 * MAX_STEER);
    const best = new Map(), closed = new Set();
    const heap = new Heap();
    const s0 = addNode(start.x, start.z, start.yaw, 0, -1, 0, 0, 0);
    heap.push(s0, heur(start.x, start.z, start.yaw));
    if (isGoal(start.x, start.z, start.yaw)) return { path: [{ ...start, dir: 1 }] };

    const finish = (n) => ({ path: reconstruct(n) });
    const reconstruct = (n) => {
        const chain = [];
        for (let k = n; k >= 0; k = NP[k]) chain.push(k);
        chain.reverse();
        const pts = [{ x: NX[chain[0]], z: NZ[chain[0]], yaw: NY[chain[0]], dir: 0 }];
        for (let c = 1; c < chain.length; c++) {
            const k = chain[c], p = chain[c - 1];
            let x = NX[p], z = NZ[p], yaw = NY[p];
            const dir = ND[k], kap = Math.tan(NS[k]) / wb, nsub = Math.max(1, Math.round(NL[k] / SUB)), ds = NL[k] / nsub;
            for (let s = 0; s < nsub; s++) {
                x += dir * ds * Math.cos(yaw); z -= dir * ds * Math.sin(yaw); yaw += dir * ds * kap;
                pts.push({ x, z, yaw, dir });
            }
        }
        if (pts.length > 1) pts[0].dir = pts[1].dir;
        return pts;
    };

    // Tembakan lurus: bila sudah searah tujuan dan hampir segaris, coba maju/mundur lurus ke wilayah tujuan.
    const straightShot = (n) => {
        const x = NX[n], z = NZ[n], yaw = NY[n];
        if (Math.abs(wrap(yaw - G.yaw)) > tol.yaw) return -1;
        const dx = x - G.x, dz = z - G.z;
        const along = dx * gfx + dz * gfz;
        const target = along < tol.alongMin ? tol.alongMin + 0.02 : along > tol.alongMax ? tol.alongMax - 0.02 : along;
        const err = wrap(yaw - G.yaw);
        const len = Math.abs(target - along) / Math.max(0.5, Math.cos(err));
        if (len > 10) return -1;
        const dir = target >= along ? 1 : -1;
        const nsub = Math.max(1, Math.ceil(len / SUB)), ds = len / nsub;
        let cx = x, cz = z;
        for (let s = 0; s < nsub; s++) {
            cx += dir * ds * Math.cos(yaw); cz -= dir * ds * Math.sin(yaw);
            if (collide(cx, cz, yaw)) return -1;
        }
        if (!isGoal(cx, cz, yaw)) return -1;
        return addNode(cx, cz, yaw, NG[n] + len, n, 0, dir, len);
    };

    let expanded = 0;
    while (heap.size) {
        const [n] = heap.pop();
        const key = keyOf(NX[n], NZ[n], NY[n]);
        if (closed.has(key)) continue;
        closed.add(key);
        planStats.expanded = expanded + 1;
        if (++expanded > maxExpand) return { error: tr('pl.limit') };
        if (expanded % CHUNK === 0) yield null;

        const shot = straightShot(n);
        if (shot >= 0) return finish(shot);

        for (const dir of [1, -1]) {
            for (const st of steers) {
                const kap = Math.tan(st) / wb;
                let x = NX[n], z = NZ[n], yaw = NY[n], ok = true, len = 0, hitGoal = false;
                const nsub = Math.round(STEP / SUB);
                for (let s = 0; s < nsub; s++) {
                    x += dir * SUB * Math.cos(yaw); z -= dir * SUB * Math.sin(yaw); yaw += dir * SUB * kap;
                    len += SUB;
                    if (collide(x, z, yaw)) {
                        // Primitif terpotong: tetap dipakai bila sempat bergerak >= 2 sub-langkah (ruang sempit)
                        x -= dir * SUB * Math.cos(yaw - dir * SUB * kap); z += dir * SUB * Math.sin(yaw - dir * SUB * kap); yaw -= dir * SUB * kap;
                        len -= SUB;
                        ok = len >= 2 * SUB - 1e-9;
                        break;
                    }
                    if (isGoal(x, z, yaw)) { hitGoal = true; break; }
                }
                if (!ok) continue;
                let g = NG[n] + len * (dir < 0 ? 1.4 : 1) + 0.15 * Math.abs(st) * len + 0.3 * Math.abs(st - NS[n]);
                if (ND[n] && dir !== ND[n]) g += 1.5;   // pindah arah (maju <-> mundur)
                if (hitGoal) return finish(addNode(x, z, yaw, g, n, st, dir, len));
                const k = keyOf(x, z, yaw);
                if (closed.has(k) || (best.has(k) && best.get(k) <= g)) continue;
                best.set(k, g);
                heap.push(addNode(x, z, yaw, g, n, st, dir, len), g + heur(x, z, yaw));
            }
        }
    }
    return { error: tr('pl.notFound') };
}
