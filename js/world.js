// Membangun dunia simulasi: lantai, dinding, marka jalan, palet awal, dan AGV.
// Menghasilkan objek state simulasi (S) yang dipakai physics, view, dan HUD.
import * as THREE from 'three';
import { DECK_T, PALLET_MASS } from './constants.js';
import { deriveDims } from './config.js';
import { renderer, scene, sun } from './graphics.js';
import { shadowAll, disposeGroup, makeConcreteTexture, makeHazardTexture } from './scene-utils.js';
import { makeAgv } from './agv-model.js';
import { settleLoad } from './physics.js';
import { chargerGeom, PILE } from './chargers.js';
import { createBattery } from './battery.js';

let worldGroup = null;   // semua objek dunia, dibuang saat parameter diganti

export function buildWorld(cfg, layout) {
    if (worldGroup) { scene.remove(worldGroup); disposeGroup(worldGroup); }
    worldGroup = new THREE.Group();
    scene.add(worldGroup);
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

    // Isi awal gudang: tiap slot terisi acak 1..maxLevels palet
    const yaw = Math.PI / 2;   // sisi panjang palet searah Z
    for (const s of layout.slots) {
        if (Math.random() * 100 >= cfg.fillPercent) continue;
        const n = 1 + Math.floor(Math.random() * cfg.maxLevels);
        let below = null;
        for (let k = 0; k < n; k++) below = addLoad(S, s.x, s.z, yaw, k * d.loadH, below);
    }

    // AGV mulai terparkir di charger pertama; tanpa charger: di jalan silang kiri, menghadap +Z
    S.parts = makeAgv(d);
    worldGroup.add(S.parts.group);
    const home = S.chargers[0] ? S.chargers[0].park : { x: -d.AL / 2 + cfg.pathWidth / 2, z: -d.AW / 2 + d.L / 2 + 0.3, yaw: -Math.PI / 2 };
    Object.assign(S.agv, { x: home.x, z: home.z, yaw: home.yaw });
    S.batt = createBattery(cfg, S.agv.forkY);

    return S;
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

    // Kode slot, diputar agar terbaca dari jalan aksesnya (atas teks = arah menuju slot)
    g.font = `700 ${Math.min(0.26, d.pw * 0.3) * ppm}px Consolas, monospace`;
    g.fillStyle = 'rgba(240, 242, 245, 0.95)';
    for (const s of layout.slots) {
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
    const sw = d.pw * 0.12;
    const box = new THREE.BoxGeometry(d.pd * 0.96, d.bh, d.pw * 0.96);
    return {
        deck: new THREE.BoxGeometry(d.pd, DECK_T, d.pw),
        stringer: new THREE.BoxGeometry(d.pd, d.ph - DECK_T, sw),
        box,
        boxEdges: new THREE.EdgesGeometry(box),
        tape: new THREE.BoxGeometry(d.pd * 0.96 + 0.004, 0.004, Math.min(0.08, d.pw * 0.1)),
        sw,
        palletMat: new THREE.MeshStandardMaterial({ color: 0xa97c4f, roughness: 0.9 }),
        boxMats: [0xb8925c, 0xad8752, 0xc09d68, 0xa8824f].map((col) => new THREE.MeshStandardMaterial({ color: col, roughness: 0.85 })),
        tapeMat: new THREE.MeshStandardMaterial({ color: 0x8f6d3e, roughness: 0.5 }),
        edgeMat: new THREE.LineBasicMaterial({ color: 0x6b4f2e }),
    };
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

// Satu muatan = palet (dek + 3 stringer) + box kardus.
function addLoad(S, x, z, yaw, bottom, supportedBy) {
    const d = S.dim, r = S.res;
    const g = new THREE.Group();
    const deck = new THREE.Mesh(r.deck, r.palletMat);
    deck.position.y = d.ph - DECK_T / 2;
    g.add(deck);
    for (const k of [-1, 0, 1]) {   // stringer: pocket terbuka searah sumbu panjang palet
        const s = new THREE.Mesh(r.stringer, r.palletMat);
        s.position.set(0, (d.ph - DECK_T) / 2, k * (d.pw / 2 - r.sw / 2));
        g.add(s);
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
