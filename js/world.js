// Membangun dunia simulasi: lantai, dinding, marka jalan, palet awal, dan AGV.
// Menghasilkan objek state simulasi (S) yang dipakai physics, view, dan HUD.
import * as THREE from 'three';
import { DECK_T, PALLET_MASS } from './constants.js';
import { deriveDims } from './config.js';
import { renderer, scene, sun } from './graphics.js';
import { shadowAll, disposeGroup, makeConcreteTexture, makeHazardTexture } from './scene-utils.js';
import { makeAgv } from './agv-model.js';
import { settleLoad } from './physics.js';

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
    };

    // Isi awal gudang: tiap slot terisi acak 1..maxLevels palet
    const yaw = Math.PI / 2;   // sisi panjang palet searah Z
    for (const s of layout.slots) {
        if (Math.random() * 100 >= cfg.fillPercent) continue;
        const n = 1 + Math.floor(Math.random() * cfg.maxLevels);
        let below = null;
        for (let k = 0; k < n; k++) below = addLoad(S, s.x, s.z, yaw, k * d.loadH, below);
    }

    // AGV di jalan silang kiri, menghadap +Z
    S.parts = makeAgv(d);
    worldGroup.add(S.parts.group);
    Object.assign(S.agv, { x: -d.AL / 2 + cfg.pathWidth / 2, z: -d.AW / 2 + d.L / 2 + 0.3, yaw: -Math.PI / 2 });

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
