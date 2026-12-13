// Membangun dunia simulasi: lantai, dinding, marka jalan, palet awal, dan AGV.
// Menghasilkan objek state simulasi (S) yang dipakai physics, view, dan HUD.
import * as THREE from 'three';
import { DECK_T, PALLET_MASS } from './constants.js';
import { deriveDims } from './config.js';
import { renderer, scene, sun } from './graphics.js';
import { shadowAll, disposeGroup, makeConcreteTexture, makeHazardTexture } from './scene-utils.js';
import { makeAgv } from './agv-model.js';
import { settleLoad, findCollision } from './physics.js';
import { makeUnit, otherShapes, bindUnit, MAX_AGVS } from './fleet.js';
import { chargerGeom, PILE } from './chargers.js';
import { createBattery } from './battery.js';
import { ZONE_COLOR, ZONE_PREFIX, dockDoors } from './zones.js';
import { BEAM_H, BEAM_D, UPRIGHT_W, UPRIGHT_D, levelBottom } from './rack.js';
import { obb } from './geometry.js';

let worldGroup = null;   // semua objek dunia, dibuang saat parameter diganti
let doors = [];          // pintu dock: { zone, x, z, curtain, open, hold } untuk animasi buka/tutup

export function buildWorld(cfg, layout) {
    if (worldGroup) { scene.remove(worldGroup); disposeGroup(worldGroup); }
    worldGroup = new THREE.Group();
    scene.add(worldGroup);
    doors = [];
    const d = deriveDims(cfg);

    buildEnvironment(d, layout);

    const S = {
        cfg, layout, dim: d, res: makeLoadAssets(d), loads: [], carried: [],
        agv: { x: 0, z: 0, yaw: 0, v: 0, steer: 0, forkY: 0, spin: 0 },
        forkTarget: null, stab: 0, limited: false, safetyT: 0, blockedT: 0, blockedBy: '',
        paused: false, follow: true, lastFollow: null, scanAngle: 0, time: 0,
        events: [], carriedFrom: null, selected: null,
        loadMass: 0, loadLC: 0,   // massa total & load center muatan yang dibawa
        notify: () => {},
        chargers: [], obstacles: [],   // charging station: geometri + pile sebagai rintangan statis
    };
    (cfg.chargers || []).forEach((c, i) => {
        const g = chargerGeom(c, d);
        S.chargers.push({ ...c, ...g, id: i + 1 });
        S.obstacles.push({ o: g.pile.o, h: PILE.height, kind: 'charger' });
        buildCharger(g, i + 1);
    });
    buildRacks(S, layout);
    buildNoGo(S, layout);

    // Isi awal gudang: slot storage terisi acak 1..maxLevels palet; inbound penuh 1 level (barang baru
    // datang), outbound & staging kosong
    const yaw = Math.PI / 2;   // sisi panjang palet searah Z
    for (const s of layout.slots) {
        if (s.zone === 'out' || s.zone === 'stg') continue;
        if (s.rack) {   // rak: tiap level terisi acak (independen), palet di atas beam
            for (let k = 1; k <= cfg.maxLevels; k++) if (Math.random() * 100 < cfg.fillPercent) addLoad(S, s.x, s.z, yaw, levelBottom(S, s, k), null);
            continue;
        }
        if (!s.zone && Math.random() * 100 >= cfg.fillPercent) continue;
        const n = s.zone === 'in' ? 1 : 1 + Math.floor(Math.random() * cfg.maxLevels);
        let below = null;
        for (let k = 0; k < n; k++) below = addLoad(S, s.x, s.z, yaw, k * d.loadH, below);
    }

    // AGV mulai terparkir di charger pertama; tanpa charger: di jalan silang kiri, menghadap +Z
    // Armada: AGV ke-i mulai di charger ke-i; sisanya berjajar di jalan silang kiri/kanan (pose bebas tabrakan)
    const n = Math.max(1, Math.min(MAX_AGVS, Math.round(cfg.agvCount) || 1));
    S.fleet = [];
    for (let i = 0; i < n; i++) {
        if (i) Object.assign(S, { agv: { x: 0, z: 0, yaw: 0, v: 0, steer: 0, forkY: 0, spin: 0 }, carried: [], forkTarget: null, ctrl: null, stab: 0, limited: false, safetyT: 0, blockedT: 0, blockedBy: '', loadMass: 0, loadLC: 0 });
        S.parts = makeAgv(d);
        if (n > 1) S.parts.group.add(numberPlate(i + 1, d));
        worldGroup.add(S.parts.group);
        const u = makeUnit(S, i + 1);
        S.others = otherShapes(S, u);
        const pose = startPose(S, cfg, d, i);
        Object.assign(S.agv, pose);
        S.batt = createBattery(cfg, S.agv.forkY);
        u.batt = S.batt;
        S.fleet.push(u);
    }
    S.others = [];
    S.sel = 0;
    bindUnit(S, S.fleet[0]);
    return S;
}

// Pose awal AGV ke-i: parkir charger ke-i, atau slot bebas di jalan silang ujung (maju per 0.3 m).
function startPose(S, cfg, d, i) {
    if (S.chargers[i]) return { ...S.chargers[i].park };
    for (const x of [-d.AL / 2 + cfg.pathWidth / 2, d.AL / 2 - cfg.pathWidth / 2]) {
        for (let z = -d.AW / 2 + d.L; z < d.AW / 2 - d.L / 2; z += 0.3) {
            const p = { x: x - (d.L / 2 - d.axleX) * 0, z, yaw: -Math.PI / 2 };
            if (!findCollision(S, p, 0)) return p;
        }
    }
    return { x: -d.AL / 2 + cfg.pathWidth / 2, z: 0, yaw: -Math.PI / 2 };
}

// Pelat nomor AGV di atas mast (multi-AGV).
function numberPlate(n, d) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#14171b';
    g.beginPath(); g.arc(32, 32, 30, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#f2b01e'; g.lineWidth = 4; g.stroke();
    g.fillStyle = '#f2b01e';
    g.font = 'bold 38px Consolas, monospace';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(String(n), 32, 34);
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
    sp.scale.set(0.55, 0.55, 1);
    sp.position.set(0, d.mastH + 0.45, 0);
    sp.renderOrder = 10;
    return sp;
}

function buildEnvironment(d, layout) {
    const AL = d.AL, AW = d.AW;

    // Kabut agar batas luar menyatu dengan latar gelap
    const span = Math.max(AL, AW);
    scene.fog = new THREE.Fog(0x15181c, span * 1.2, span * 3.5);

    // Lantai luar + lantai beton gudang (sambungan slab tiap 5 m)
    const outer = new THREE.Mesh(new THREE.PlaneGeometry(AL + 80, AW + 80), new THREE.MeshStandardMaterial({ color: 0x24282d, roughness: 1 }));
    outer.rotation.x = -Math.PI / 2; outer.position.y = -0.02; outer.receiveShadow = true;
    worldGroup.add(outer);
    const concrete = makeConcreteTexture(renderer);
    concrete.repeat.set(AL / 5, AW / 5);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(AL, AW), new THREE.MeshStandardMaterial({ map: concrete, roughness: 0.85 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true;
    worldGroup.add(floor);

    // Dinding batas beton + strip hazard kuning-hitam (juga batas tabrakan)
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x5d636b, roughness: 0.9 });
    const hazard = makeHazardTexture();
    const wh = 0.9, wt = 0.2, capH = 0.14;
    const addWall = (len, x, z, alongX) => {
        const w = new THREE.Mesh(alongX ? new THREE.BoxGeometry(len, wh, wt) : new THREE.BoxGeometry(wt, wh, len), wallMat);
        w.position.set(x, wh / 2, z);
        const tex = hazard.clone(); tex.needsUpdate = true; tex.repeat.set(len / 0.6, 1);
        const capMat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 });
        const cap = new THREE.Mesh(alongX ? new THREE.BoxGeometry(len, capH, wt + 0.01) : new THREE.BoxGeometry(wt + 0.01, capH, len), capMat);
        cap.position.set(x, wh + capH / 2, z);
        worldGroup.add(w, cap);
    };
    for (const s of [-1, 1]) {
        addWall(AL + 2 * wt, 0, s * (AW / 2 + wt / 2), true);
        addWall(AW, s * (AL / 2 + wt / 2), 0, false);
    }

    // Jalan (aisle): area lebih gelap, garis tepi kuning, garis panduan putih putus-putus
    const aisleMat = new THREE.MeshStandardMaterial({ color: 0x30353b, roughness: 0.95, transparent: true, opacity: 0.35 });
    const tapeMat = new THREE.MeshStandardMaterial({ color: 0xf2b01e, roughness: 0.6 });
    const dashMat = new THREE.LineDashedMaterial({ color: 0xe8eaed, dashSize: 0.5, gapSize: 0.4 });
    const TAPE = 0.08;
    const addPlane = (x0, x1, z0, z1, y, mat) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(x1 - x0, z1 - z0), mat);
        m.rotation.x = -Math.PI / 2;
        m.position.set((x0 + x1) / 2, y, (z0 + z1) / 2);
        m.receiveShadow = true;
        worldGroup.add(m);
    };
    for (const a of layout.aisles) {
        addPlane(a.x0, a.x1, a.z0, a.z1, 0.003, aisleMat);
        if (a.dir === 'x') {
            addPlane(a.x0, a.x1, a.z0, a.z0 + TAPE, 0.006, tapeMat);
            addPlane(a.x0, a.x1, a.z1 - TAPE, a.z1, 0.006, tapeMat);
        } else {
            addPlane(a.x0, a.x0 + TAPE, a.z0, a.z1, 0.006, tapeMat);
            addPlane(a.x1 - TAPE, a.x1, a.z0, a.z1, 0.006, tapeMat);
        }
        const cx = (a.x0 + a.x1) / 2, cz = (a.z0 + a.z1) / 2;
        const pts = a.dir === 'x'
            ? [new THREE.Vector3(a.x0 + 0.3, 0.006, cz), new THREE.Vector3(a.x1 - 0.3, 0.006, cz)]
            : [new THREE.Vector3(cx, 0.006, a.z0 + 0.3), new THREE.Vector3(cx, 0.006, a.z1 - 0.3)];
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), dashMat);
        line.computeLineDistances();
        worldGroup.add(line);
    }

    // Garis slot palet di lantai (satu LineSegments untuk semua slot)
    const sp = [];
    const hx = d.pw / 2 + 0.05, hz = d.pd / 2 + 0.05;
    const corners = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]];
    for (const s of layout.slots) {
        for (let i = 0; i < 4; i++) {
            const p = corners[i], q = corners[(i + 1) % 4];
            sp.push(s.x + p[0], 0.005, s.z + p[1], s.x + q[0], 0.005, s.z + q[1]);
        }
    }
    const slotGeo = new THREE.BufferGeometry();
    slotGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    worldGroup.add(new THREE.LineSegments(slotGeo, new THREE.LineBasicMaterial({ color: 0xd9dde2, transparent: true, opacity: 0.7 })));

    buildFloorLabels(d, layout);
    const doorNo = { in: 0, out: 0 };   // nomor pintu per zona: DOCK IN 1, DOCK OUT 1, ...
    for (const door of dockDoors(layout, d)) buildDockDoor(d, door, ++doorNo[door.zone]);

    // Matahari/bayangan menyesuaikan ukuran area
    const ext = span / 2 + 5;
    Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 1, far: 120 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.position.set(AL * 0.25, 40, AW * 0.35);
    sun.target.position.set(0, 0, 0);
}

// Label alamat yang "dicat" di lantai: kode slot di depan tiap slot (sisi jalan akses)
// dan huruf baris besar di kedua ujung baris. Satu tekstur kanvas untuk seluruh gudang.
function buildFloorLabels(d, layout) {
    const ppm = Math.min(80, 4096 / Math.max(d.AL, d.AW));   // piksel per meter
    const c = document.createElement('canvas');
    c.width = Math.ceil(d.AL * ppm);
    c.height = Math.ceil(d.AW * ppm);
    const g = c.getContext('2d');
    const px = (x) => (x + d.AL / 2) * ppm, py = (z) => (z + d.AW / 2) * ppm;
    g.textAlign = 'center';
    g.textBaseline = 'middle';

    // Zona: lantai diwarnai; staging (area manusia <-> robot) diberi arsir diagonal
    for (const s of layout.slots) {
        if (!s.zone) continue;
        const x0 = px(s.x - d.pw / 2 - 0.05), y0 = py(s.z - d.pd / 2 - 0.05), w = (d.pw + 0.1) * ppm, h = (d.pd + 0.1) * ppm;
        g.fillStyle = ZONE_COLOR[s.zone] + '40';
        g.fillRect(x0, y0, w, h);
        if (s.zone === 'stg') {
            g.save();
            g.beginPath();
            g.rect(x0, y0, w, h);
            g.clip();
            g.strokeStyle = ZONE_COLOR.stg + '90';
            g.lineWidth = 0.04 * ppm;
            for (let k = -h; k < w; k += 0.25 * ppm) { g.beginPath(); g.moveTo(x0 + k, y0 + h); g.lineTo(x0 + k + h, y0); g.stroke(); }
            g.restore();
        }
    }

    // Kode slot, diputar agar terbaca dari jalan aksesnya (atas teks = arah menuju slot)
    g.font = `700 ${Math.min(0.26, d.pw * 0.3) * ppm}px Consolas, monospace`;
    for (const s of layout.slots) {
        g.fillStyle = s.zone ? ZONE_COLOR[s.zone] : 'rgba(240, 242, 245, 0.95)';
        g.save();
        g.translate(px(s.x), py(s.z + s.face * (d.pd / 2 + 0.25)));
        if (s.face < 0) g.rotate(Math.PI);
        g.fillText(s.id, 0, 0);
        g.restore();
    }

    // Huruf baris di jalan silang, kiri dan kanan
    g.font = `800 ${Math.min(0.7, d.pd * 0.7) * ppm}px "Segoe UI", Arial, sans-serif`;
    g.fillStyle = 'rgba(242, 176, 30, 0.9)';
    for (const r of layout.rows) {
        g.fillText(r.label, px(layout.x0 - 0.6), py(r.z));
        g.fillText(r.label, px(layout.x1 + 0.6), py(r.z));
    }

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const m = new THREE.Mesh(
        new THREE.PlaneGeometry(d.AL, d.AW),
        new THREE.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false, roughness: 0.8 }),
    );
    m.rotation.x = -Math.PI / 2;
    m.position.y = 0.007;
    m.receiveShadow = true;
    worldGroup.add(m);
}

// Geometri & material palet + box, dipakai bersama oleh semua muatan.
function makeLoadAssets(d) {
    const P = d.pallet, legH = d.ph - DECK_T;
    const box = new THREE.BoxGeometry(d.pd * 0.96, d.bh, d.pw * 0.96);
    return {
        deck: new THREE.BoxGeometry(d.pd, DECK_T, d.pw),
        // 2-way: stringer utuh; 4-way: blok + papan bawah tipis sepanjang tiap baris blok
        stringer: new THREE.BoxGeometry(d.pd, legH, P.rw),
        block: new THREE.BoxGeometry(P.bl, legH - BOTTOM_T, P.rw),
        bottom: new THREE.BoxGeometry(d.pd, BOTTOM_T, P.rw),
        box,
        boxEdges: new THREE.EdgesGeometry(box),
        tape: new THREE.BoxGeometry(d.pd * 0.96 + 0.004, 0.004, Math.min(0.08, d.pw * 0.1)),
        legH,
        palletMat: new THREE.MeshStandardMaterial({ color: 0xa97c4f, roughness: 0.9 }),
        boxMats: [0xb8925c, 0xad8752, 0xc09d68, 0xa8824f].map((col) => new THREE.MeshStandardMaterial({ color: col, roughness: 0.85 })),
        tapeMat: new THREE.MeshStandardMaterial({ color: 0x8f6d3e, roughness: 0.5 }),
        edgeMat: new THREE.LineBasicMaterial({ color: 0x6b4f2e }),
    };
}

// Area no-go (area kerja manusia): lantai bergaris merah + pagar rendah kuning. Seluruh persegi menjadi
// rintangan fisik (kind 'nogo'), sehingga planner menghindarinya dan AGV manual pun tertahan.
const FENCE_H = 1.1;
function buildNoGo(S, layout) {
    if (!layout.noGo.length) return;
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(240,82,75,0.18)';
    g.fillRect(0, 0, 64, 64);
    g.strokeStyle = 'rgba(240,82,75,0.75)';
    g.lineWidth = 6;
    for (let x = -64; x < 128; x += 22) { g.beginPath(); g.moveTo(x, 64); g.lineTo(x + 64, 0); g.stroke(); }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    const postMat = new THREE.MeshStandardMaterial({ color: 0xf2b01e, roughness: 0.5 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0xf2b01e, roughness: 0.5 });
    for (const r of layout.noGo) {
        const w = r.x1 - r.x0, h = r.z1 - r.z0, cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2;
        const t = tex.clone();
        t.needsUpdate = true;
        t.repeat.set(w / 1.2, h / 1.2);
        const floor = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: t, transparent: true, roughness: 0.9 }));
        floor.rotation.x = -Math.PI / 2;
        floor.position.set(cx, 0.007, cz);
        worldGroup.add(floor);
        const grp = new THREE.Group();
        const edges = [[r.x0, r.z0, r.x1, r.z0], [r.x1, r.z0, r.x1, r.z1], [r.x1, r.z1, r.x0, r.z1], [r.x0, r.z1, r.x0, r.z0]];
        for (const [ax, az, bx, bz] of edges) {
            const len = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.round(len / 1.5));
            for (let k = 0; k < n; k++) {
                const p = new THREE.Mesh(new THREE.BoxGeometry(0.06, FENCE_H, 0.06), postMat);
                p.position.set(ax + (bx - ax) * k / n, FENCE_H / 2, az + (bz - az) * k / n);
                grp.add(p);
            }
            for (const y of [0.5, FENCE_H - 0.03]) {
                const rail = new THREE.Mesh(new THREE.BoxGeometry(len, 0.05, 0.04), railMat);
                rail.position.set((ax + bx) / 2, y, (az + bz) / 2);
                rail.rotation.y = -Math.atan2(bz - az, bx - ax);
                grp.add(rail);
            }
        }
        shadowAll(grp);
        worldGroup.add(grp);
        S.obstacles.push({ o: obb(cx, cz, w / 2, h / 2, 0), h: FENCE_H, kind: 'nogo' });
    }
}

// Simulasi shift: palet baru dari truk inbound (mesh dibuat seperti isi awal), lalu massanya diatur.
export function spawnLoad(S, slot, bottom, mass, supportedBy = null) {
    const L = addLoad(S, slot.x, slot.z, Math.PI / 2, bottom, supportedBy);
    L.mass = mass;
    return L;
}

// Reset simulasi shift: kembalikan palet, pose AGV dan baterai ke snapshot (shift.takeSnapshot).
export function restoreSnapshot(S, snap) {
    for (const L of S.loads) if (L.mesh) worldGroup.remove(L.mesh);
    S.loads = [];
    S.carried = [];
    S.loadMass = 0;
    S.loadLC = 0;
    const byIdx = new Map();
    for (const q of [...snap.loads].sort((a, b) => a.bottom - b.bottom)) {
        const L = addLoad(S, q.x, q.z, q.yaw, q.bottom, q.sup === null ? null : byIdx.get(q.sup) || null);
        L.mass = q.mass;
        byIdx.set(q.i, L);
    }
    if (S.fleet && snap.units && snap.units.length === S.fleet.length) {
        S.fleet.forEach((u, i) => {
            Object.assign(u.agv, snap.units[i].agv, { v: 0, steer: 0 });
            Object.assign(u, { batt: { ...snap.units[i].batt }, carried: [], loadMass: 0, loadLC: 0, ctrl: null, forkTarget: null, blockedT: 0, blockedBy: '' });
        });
        bindUnit(S, S.fleet[S.sel] || S.fleet[0]);
    } else {
        Object.assign(S.agv, snap.agv, { v: 0, steer: 0 });
        S.batt = { ...snap.batt };
    }
    S.time = snap.time;
    S.events = [];
    S.ctrl = null;
    S.forkTarget = null;
    for (const dr of doors) { dr.hold = 0; dr.open = 0; dr.curtain.scale.y = 1; dr.curtain.position.y = 0; }
}

// Palet diangkut truk outbound: hapus dari scene dan state.
export function removeLoad(S, L) {
    if (L.mesh) worldGroup.remove(L.mesh);
    S.loads = S.loads.filter((M) => M !== L);
    for (const M of S.loads) if (M.supportedBy === L) M.supportedBy = null;
}

// Pekerjaan manusia di staging (shift): bar progres di atas box selama unpacking/packing,
// lalu box diberi stretch wrap transparan setelah packing selesai. Dipanggil tiap frame.
const WORK_COLOR = { unpack: 0x338ced, pack: 0xe76624 };
let workRes = null;
export function syncWork(S) {
    const d = S.dim;
    if (!workRes) {
        workRes = {
            bar: new THREE.BoxGeometry(1, 0.025, 0.09),
            bg: new THREE.MeshBasicMaterial({ color: 0x14171b }),
            fill: { unpack: new THREE.MeshBasicMaterial({ color: WORK_COLOR.unpack }), pack: new THREE.MeshBasicMaterial({ color: WORK_COLOR.pack }) },
            wait: new THREE.MeshBasicMaterial({ color: 0x5d656f }),
            wrapMat: new THREE.MeshStandardMaterial({ color: 0xe8eef5, transparent: true, opacity: 0.35, roughness: 0.25, metalness: 0, depthWrite: false }),
        };
    }
    const R = workRes;
    for (const L of S.loads) {
        const w = L.work;
        if (!w || !L.mesh) continue;
        const done = S.time >= w.end;
        if (!L.workBar && !done) {
            const len = Math.min(d.pw, d.pd) * 0.8, y = d.ph + d.bh + 0.08;
            const g = new THREE.Group();
            const bg = new THREE.Mesh(R.bar, R.bg);
            bg.scale.set(len + 0.04, 1, 1.3);
            const fill = new THREE.Mesh(R.bar, R.fill[w.kind]);
            fill.position.y = 0.012;
            g.add(bg, fill);
            g.position.y = y;
            L.mesh.add(g);
            L.workBar = { g, fill, len, kind: w.kind };
        }
        if (L.workBar) {
            const B = L.workBar;
            if (done || B.kind !== w.kind) { L.mesh.remove(B.g); L.workBar = null; }
            else {
                const p = S.time < w.start ? 0 : (S.time - w.start) / (w.end - w.start);
                B.fill.material = S.time < w.start ? R.wait : R.fill[w.kind];   // abu-abu = menunggu pekerja
                const s = Math.max(0.02, S.time < w.start ? 1 : p);
                B.fill.scale.set(B.len * s, 1, 1);
                B.fill.position.x = -B.len * (1 - s) / 2;
            }
        }
        if (done && w.kind === 'pack' && !L.wrapped) {
            const wrap = new THREE.Mesh(S.res.box, R.wrapMat);
            wrap.scale.set(1.03, 1.02, 1.03);
            wrap.position.y = d.ph + d.bh / 2;
            L.mesh.add(wrap);
            L.wrapped = true;
        }
    }
}

// Buka pintu dock zona terdekat dari (x, z) selama beberapa detik.
export function openDoor(zone, x, z) {
    let best = null, bd = Infinity;
    for (const dr of doors) {
        if (dr.zone !== zone) continue;
        const dd = Math.hypot(dr.x - x, dr.z - z);
        if (dd < bd) { bd = dd; best = dr; }
    }
    if (best) best.hold = 4;
}

// Animasi pintu (per frame, waktu nyata): naik ~1 s, tahan, lalu turun.
export function animateDoors(dt) {
    for (const dr of doors) {
        dr.hold = Math.max(0, dr.hold - dt);
        const target = dr.hold > 0 ? 1 : 0;
        if (dr.open === target) continue;
        dr.open = Math.max(0, Math.min(1, dr.open + Math.sign(target - dr.open) * dt));
        const s = 1 - 0.88 * dr.open;
        dr.curtain.scale.y = s;
        dr.curtain.position.y = dr.H * (1 - s);
    }
}

// Rak selektif: tiang biru + beam oranye (InstancedMesh), serta rintangan fisik di S.obstacles:
// tiang padat dari lantai, beam hanya pada rentang tingginya (garpu/muatan bisa lewat di atas/bawahnya).
function buildRacks(S, layout) {
    const R = layout.rack;
    if (!R || !R.rows) return;
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
    const unit = new THREE.BoxGeometry(1, 1, 1);
    const ups = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ color: 0x2f6fb3, roughness: 0.5, metalness: 0.5 }), R.uprights.length);
    R.uprights.forEach((u, i) => {
        ups.setMatrixAt(i, m.compose(p.set(u.x, R.height / 2, u.z), q, sc.set(UPRIGHT_W, R.height, UPRIGHT_D)));
        S.obstacles.push({ o: obb(u.x, u.z, UPRIGHT_W / 2, UPRIGHT_D / 2, 0), y0: 0, h: R.height, kind: 'rack' });
    });
    const beams = new THREE.InstancedMesh(unit, new THREE.MeshStandardMaterial({ color: 0xe8741e, roughness: 0.5, metalness: 0.4 }), Math.max(1, R.beams.length));
    beams.count = R.beams.length;
    R.beams.forEach((b, i) => {
        const len = b.x1 - b.x0 - UPRIGHT_W, cx = (b.x0 + b.x1) / 2;
        beams.setMatrixAt(i, m.compose(p.set(cx, b.top - BEAM_H / 2, b.z), q, sc.set(len, BEAM_H, BEAM_D)));
        S.obstacles.push({ o: obb(cx, b.z, len / 2, BEAM_D / 2, 0), y0: b.top - BEAM_H, h: b.top, kind: 'rack' });
    });
    for (const im of [ups, beams]) { im.castShadow = true; im.receiveShadow = true; worldGroup.add(im); }
}

// Pintu dock (visual): kusen + header kuning-hitam + rolling door berwarna zona, dan kode di lantai.
function buildDockDoor(d, door, n) {
    const grp = new THREE.Group();
    const horiz = door.wall === 'N' || door.wall === 'S';
    grp.position.set(door.x, 0, door.z);
    grp.rotation.y = horiz ? 0 : Math.PI / 2;   // lokal +X = sepanjang dinding
    const H = 3.0, post = 0.15, hw = door.width / 2;
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x3a3f46, roughness: 0.6, metalness: 0.4 });
    const doorMat = new THREE.MeshStandardMaterial({ color: new THREE.Color(ZONE_COLOR[door.zone]).multiplyScalar(0.55), roughness: 0.5, metalness: 0.3 });
    for (const sg of [-1, 1]) {
        const p = new THREE.Mesh(new THREE.BoxGeometry(post, H, 0.2), frameMat);
        p.position.set(sg * (hw + post / 2), H / 2, 0);
        grp.add(p);
    }
    const head = new THREE.Mesh(new THREE.BoxGeometry(door.width + 2 * post, 0.35, 0.22), frameMat);
    head.position.y = H + 0.175;
    grp.add(head);
    // Rolling door: bilah horizontal dalam satu grup "curtain" yang digulung ke atas saat dibuka
    const curtain = new THREE.Group();
    for (let y = 0.1; y < H; y += 0.25) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(door.width, 0.22, 0.06), doorMat);
        slat.position.set(0, y + 0.11, 0);
        curtain.add(slat);
    }
    grp.add(curtain);
    doors.push({ zone: door.zone, x: door.x, z: door.z, curtain, H, open: 0, hold: 0 });
    shadowAll(grp);
    worldGroup.add(grp);

    // Kode dock di lantai, di depan pintu
    const lc = document.createElement('canvas');
    lc.width = 256; lc.height = 64;
    const g = lc.getContext('2d');
    g.fillStyle = ZONE_COLOR[door.zone];
    g.font = '800 40px Consolas, monospace';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(`DOCK ${ZONE_PREFIX[door.zone]} ${n}`, 128, 32);
    const label = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 0.4), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(lc), transparent: true, depthWrite: false }));
    label.rotation.x = -Math.PI / 2;
    const inward = { N: [0, 1], S: [0, -1], W: [1, 0], E: [-1, 0] }[door.wall];
    label.position.set(door.x + inward[0] * 0.6, 0.009, door.z + inward[1] * 0.6);
    if (!horiz) label.rotation.z = Math.PI / 2;
    worldGroup.add(label);
}

// Charging station: pile di dinding (rangka abu, panel depan, layar & LED hijau, simbol petir),
// marka parkir hijau di lantai, dan nomor charger di lantai.
function buildCharger(g, n) {
    const grp = new THREE.Group();
    grp.position.set(g.pile.x, 0, g.pile.z);
    grp.rotation.y = g.park.yaw;   // lokal +X = sepanjang dinding
    // sgn: tanda lokal +Z relatif normal dinding, supaya panel depan menghadap ke dalam gudang
    const [nx, nz] = g.normal;
    const lz = [Math.sin(g.park.yaw), Math.cos(g.park.yaw)];
    const sgn = lz[0] * nx + lz[1] * nz >= 0 ? 1 : -1;
    const W = PILE.width, D = PILE.depth, H = PILE.height;
    const body = new THREE.Mesh(new THREE.BoxGeometry(W, H, D), new THREE.MeshStandardMaterial({ color: 0x3a4048, roughness: 0.6, metalness: 0.3 }));
    body.position.y = H / 2;
    const panel = new THREE.Mesh(new THREE.BoxGeometry(W * 0.84, H * 0.7, 0.02), new THREE.MeshStandardMaterial({ color: 0xd9dde2, roughness: 0.5 }));
    panel.position.set(0, H * 0.52, sgn * (D / 2 + 0.01));
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(W * 0.5, H * 0.14), new THREE.MeshStandardMaterial({ color: 0x0d2a14, emissive: 0x3fb950, emissiveIntensity: 0.6 }));
    screen.position.set(0, H * 0.7, sgn * (D / 2 + 0.021));
    if (sgn < 0) screen.rotation.y = Math.PI;
    const led = new THREE.Mesh(new THREE.BoxGeometry(W * 0.9, 0.03, 0.03), new THREE.MeshStandardMaterial({ color: 0x3fb950, emissive: 0x3fb950, emissiveIntensity: 1.4 }));
    led.position.set(0, H + 0.015, 0);
    // simbol petir di panel
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const x2 = c.getContext('2d');
    x2.fillStyle = '#f2b01e';
    x2.beginPath();
    [[72, 8], [30, 70], [60, 70], [48, 120], [98, 52], [66, 52], [84, 8]].forEach(([px, py], i) => (i ? x2.lineTo(px, py) : x2.moveTo(px, py)));
    x2.closePath();
    x2.fill();
    const bolt = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.22), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(c), transparent: true }));
    bolt.position.set(0, H * 0.4, sgn * (D / 2 + 0.022));
    if (sgn < 0) bolt.rotation.y = Math.PI;
    grp.add(body, panel, screen, led, bolt);
    shadowAll(grp);
    worldGroup.add(grp);

    // Marka parkir: garis hijau di sekeliling area parkir + nomor charger
    const pts = [];
    const cs = g.corners;
    for (let i = 0; i < 4; i++) { const p = cs[i], q = cs[(i + 1) % 4]; pts.push(p[0], 0.007, p[1], q[0], 0.007, q[1]); }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    worldGroup.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x3fb950 })));
    const lc = document.createElement('canvas');
    lc.width = 256; lc.height = 64;
    const lg = lc.getContext('2d');
    lg.fillStyle = 'rgba(63,185,80,0.9)';
    lg.font = '700 44px Consolas, monospace';
    lg.textAlign = 'center';
    lg.textBaseline = 'middle';
    lg.fillText(`CHG ${n}`, 128, 34);
    const label = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.25), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(lc), transparent: true, depthWrite: false }));
    label.rotation.x = -Math.PI / 2;
    label.rotation.z = g.park.yaw;
    label.position.set(g.park.x, 0.008, g.park.z);
    worldGroup.add(label);
}

const BOTTOM_T = 0.022;   // tebal papan bawah palet blok (visual saja)

// Satu muatan = palet (dek + stringer / blok sesuai d.pallet) + box kardus.
function addLoad(S, x, z, yaw, bottom, supportedBy) {
    const d = S.dim, r = S.res;
    const g = new THREE.Group();
    const deck = new THREE.Mesh(r.deck, r.palletMat);
    deck.position.y = d.ph - DECK_T / 2;
    g.add(deck);
    const P = d.pallet;
    for (const [z0, z1] of P.x.solids) {
        const zc = (z0 + z1) / 2;
        if (P.type === '2way') {   // stringer: pocket terbuka searah sumbu panjang palet
            const s = new THREE.Mesh(r.stringer, r.palletMat);
            s.position.set(0, r.legH / 2, zc);
            g.add(s);
            continue;
        }
        const b = new THREE.Mesh(r.bottom, r.palletMat);
        b.position.set(0, BOTTOM_T / 2, zc);
        g.add(b);
        for (const [x0, x1] of P.z.solids) {   // 3 blok per baris; celah di antaranya = pocket samping
            const k = new THREE.Mesh(r.block, r.palletMat);
            k.position.set((x0 + x1) / 2, BOTTOM_T + (r.legH - BOTTOM_T) / 2, zc);
            g.add(k);
        }
    }
    const box = new THREE.Mesh(r.box, r.boxMats[Math.floor(Math.random() * r.boxMats.length)]);
    box.position.y = d.ph + d.bh / 2;
    const edges = new THREE.LineSegments(r.boxEdges, r.edgeMat);
    edges.position.copy(box.position);
    const tape = new THREE.Mesh(r.tape, r.tapeMat);
    tape.position.y = d.ph + d.bh + 0.002;
    g.add(box, edges, tape);
    shadowAll(g);
    worldGroup.add(g);
    const mass = PALLET_MASS + S.cfg.boxMassMin + Math.random() * (S.cfg.boxMassMax - S.cfg.boxMassMin);
    const L = { x, z, yaw, bottom, mass, carried: false, supportedBy, mesh: g, o: null, dirty: true };
    g.userData.load = L;   // untuk klik/raycast di selection.js
    settleLoad(S, L);
    S.loads.push(L);
    return L;
}
