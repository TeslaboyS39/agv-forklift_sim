// View cube gaya CAD (mirip ViewCube Autodesk): kubus orientasi kamera di pojok kanan atas.
// - 26 area klik: 6 sisi, 12 tepi, 8 sudut (potongan kubus 3x3x3). Klik = putar kamera ke arah itu.
// - Tombol Home: kembali ke tampilan isometrik (sudut depan-kanan-atas).
// - Saat menghadap lurus ke satu sisi, muncul panah segitiga untuk pindah ke sisi sebelahnya.
// - Seret kubus untuk memutar kamera; cincin kompas N/E/S/W di bawah kubus (N = -Z, atas peta).
// Target orbit dan jarak kamera tetap, jadi mode ikuti tetap berjalan.
// Tampilan ATAS sama orientasinya dengan peta gudang (X ke kanan, Z ke bawah).
// Kamera utama tidak bisa ke bawah lantai (maxPolarAngle), jadi sisi BAWAH tidak bisa diklik dan
// tepi/sudut bawah dibatasi ke sudut polar maksimum.
import * as THREE from 'three';
import { $ } from './utils.js';
import { camera, controls } from './graphics.js';
import { tr } from './i18n.js';

const SIZE = 150;            // px, ukuran kanvas
const ANIM_T = 0.45;         // s, durasi animasi putar kamera
const EPS_PHI = 1e-3;        // polar minimum (tepat di atas)
const BAND = 0.34;           // lebar pita tepi/sudut pada kubus ukuran 2
const FACE_ON_TOL = 2.5 * Math.PI / 180;
const DRAG_RATE = 0.012;     // rad per px saat menyeret kubus
const HOME_DIR = new THREE.Vector3(1, 1, 1).normalize();

const C_FACE = 0xe3e6ea, C_EDGE = 0xc9ced4, C_HOVER = 0x8cc4ff;

// Sisi kubus: normal + kunci label i18n. Urutan sisi BoxGeometry: +X, -X, +Y, -Y, +Z, -Z.
const FACES = [
    { n: [1, 0, 0], key: 'cube.right' }, { n: [-1, 0, 0], key: 'cube.left' },
    { n: [0, 1, 0], key: 'cube.top' }, { n: [0, -1, 0], key: 'cube.bottom' },
    { n: [0, 0, 1], key: 'cube.front' }, { n: [0, 0, -1], key: 'cube.back' },
];

let cubeRenderer, cubeScene, cubeCam, group, cells = [], hovered = null, anim = null;
let drag = null, arrowsSig = '';
const faceMats = [];   // material berlabel per sisi (untuk ganti bahasa)
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
const sph = new THREE.Spherical();

function labelTexture(text) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#f4f5f7');
    grad.addColorStop(1, '#d7dbe0');
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 256);
    g.fillStyle = '#3d434a';
    let size = 64;
    g.font = `600 ${size}px "Segoe UI", system-ui, sans-serif`;
    while (g.measureText(text).width > 220 && size > 30) { size -= 4; g.font = `600 ${size}px "Segoe UI", system-ui, sans-serif`; }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 128, 132);
    const t = new THREE.CanvasTexture(c);
    t.anisotropy = 4;
    return t;
}

function letterTexture(ch) {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = ch === 'N' ? '#f2b01e' : '#aab1b9';
    g.font = '700 46px "Segoe UI", system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(ch, 32, 34);
    return new THREE.CanvasTexture(c);
}

// Potongan kubus 3x3x3 tanpa sel tengah. Arah (i,j,k) tiap sel = arah pandang bila sel diklik.
function buildCube() {
    group = new THREE.Group();
    const pos = (v) => (v === 0 ? 0 : v * (1 - BAND / 2));
    const len = (v) => (v === 0 ? 2 - 2 * BAND : BAND);
    const edgeMat = new THREE.LineBasicMaterial({ color: 0x7d858e, transparent: true, opacity: 0.35 });
    for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
            for (let k = -1; k <= 1; k++) {
                const nonZero = Math.abs(i) + Math.abs(j) + Math.abs(k);
                if (!nonZero) continue;
                const geo = new THREE.BoxGeometry(len(i), len(j), len(k));
                const base = nonZero === 1 ? C_FACE : C_EDGE;
                let mat;
                if (nonZero === 1) {
                    // sel sisi: label hanya di permukaan luar
                    const fi = FACES.findIndex((f) => f.n[0] === i && f.n[1] === j && f.n[2] === k);
                    const plain = new THREE.MeshLambertMaterial({ color: base });
                    const lab = new THREE.MeshLambertMaterial({ color: 0xffffff, map: labelTexture(tr(FACES[fi].key)) });
                    faceMats[fi] = lab;
                    mat = FACES.map((_, s) => (s === fi ? lab : plain));
                } else mat = new THREE.MeshLambertMaterial({ color: base });
                const m = new THREE.Mesh(geo, mat);
                m.position.set(pos(i), pos(j), pos(k));
                m.userData = { dir: new THREE.Vector3(i, j, k).normalize(), bottomFace: nonZero === 1 && j === -1, base };
                m.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat));
                group.add(m);
                cells.push(m);
            }
        }
    }
    // garis tepi luar kubus lebih tegas
    group.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(2.002, 2.002, 2.002)),
        new THREE.LineBasicMaterial({ color: 0x5b636c })));
    cubeScene.add(group);

    // cincin kompas di bawah kubus
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.62, 1.86, 72),
        new THREE.MeshBasicMaterial({ color: 0x8b949e, transparent: true, opacity: 0.55, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -1.02;
    cubeScene.add(ring);
    for (const [ch, x, z] of [['N', 0, -1], ['E', 1, 0], ['S', 0, 1], ['W', -1, 0]]) {
        const p = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.42),
            new THREE.MeshBasicMaterial({ map: letterTexture(ch), transparent: true, depthWrite: false, side: THREE.DoubleSide }));
        p.rotation.x = -Math.PI / 2;
        p.position.set(x * 2.05, -1.02, z * 2.05);
        cubeScene.add(p);
    }
}

export function initViewCube() {
    const host = $('viewCube');
    cubeRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    cubeRenderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    cubeRenderer.setSize(SIZE, SIZE);
    host.appendChild(cubeRenderer.domElement);

    cubeScene = new THREE.Scene();
    cubeCam = new THREE.OrthographicCamera(-2.45, 2.45, 2.45, -2.45, 0.1, 30);
    cubeScene.add(cubeCam);
    cubeScene.add(new THREE.AmbientLight(0xffffff, 0.72));
    const key = new THREE.DirectionalLight(0xffffff, 0.45);
    key.position.set(-1, 2, 3);   // relatif kamera kubus: cahaya dari kiri-atas layar
    cubeCam.add(key);
    buildCube();

    // Tombol Home + 4 panah segitiga (ditampilkan saat menghadap lurus satu sisi)
    host.insertAdjacentHTML('beforeend',
        '<button class="vc-home" type="button"><svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 11.5 12 4l9 7.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M5.5 10v9.5h5v-6h3v6h5V10" fill="currentColor"/></svg></button>'
        + ['up', 'down', 'left', 'right'].map((d) => `<button class="vc-arrow ${d}" type="button" data-dir="${d}"></button>`).join(''));
    host.querySelector('.vc-home').addEventListener('click', () => rotateToDir(HOME_DIR));
    for (const b of host.querySelectorAll('.vc-arrow')) b.addEventListener('click', () => stepFace(b.dataset.dir));
    refreshViewCubeLabels();

    const el = cubeRenderer.domElement;
    el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        drag = { x: e.clientX, y: e.clientY, moved: false };
        el.setPointerCapture(e.pointerId);
    });
    el.addEventListener('pointermove', (e) => {
        if (!drag) { setHover(pick(e)); return; }
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 3) return;
        drag.moved = true;
        drag.x = e.clientX; drag.y = e.clientY;
        orbitBy(-dx * DRAG_RATE, -dy * DRAG_RATE);
        setHover(null);
    });
    el.addEventListener('pointerup', (e) => {
        const wasDrag = drag && drag.moved;
        drag = null;
        if (wasDrag) return;
        const c = pick(e);
        if (c && !c.userData.bottomFace) rotateToDir(c.userData.dir);
    });
    el.addEventListener('pointerleave', () => { if (!drag) setHover(null); });
}

// Label sisi mengikuti bahasa aktif.
export function refreshViewCubeLabels() {
    FACES.forEach((f, i) => {
        const m = faceMats[i];
        if (!m) return;
        if (m.map) m.map.dispose();
        m.map = labelTexture(tr(f.key));
        m.needsUpdate = true;
    });
    const host = $('viewCube');
    host.title = tr('cube.tip');
    host.querySelector('.vc-home').title = tr('cube.home');
}

function pick(e) {
    const r = cubeRenderer.domElement.getBoundingClientRect();
    ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    raycaster.setFromCamera(ndc, cubeCam);
    const hit = raycaster.intersectObjects(cells, false)[0];
    return hit ? hit.object : null;
}

function tint(cell, color) {
    const mats = Array.isArray(cell.material) ? cell.material : [cell.material];
    for (const m of mats) m.color.set(m.map ? (color === null ? 0xffffff : color) : (color === null ? cell.userData.base : color));
}

function setHover(c) {
    if (c === hovered) return;
    if (hovered) tint(hovered, null);
    hovered = c && !c.userData.bottomFace ? c : null;
    if (hovered) tint(hovered, C_HOVER);
    cubeRenderer.domElement.style.cursor = hovered ? 'pointer' : 'default';
}

// Arah pandang (dari target ke kamera) saat ini.
const viewDir = (out) => out.copy(camera.position).sub(controls.target).normalize();

function rotateToDir(dir) {
    tmp.copy(camera.position).sub(controls.target);
    sph.setFromVector3(tmp);
    const phi = THREE.MathUtils.clamp(Math.acos(THREE.MathUtils.clamp(dir.y, -1, 1)), EPS_PHI, controls.maxPolarAngle);
    // tepat di atas: azimut 0 supaya DEPAN di bawah layar (sama dengan peta)
    const theta = Math.abs(dir.x) < 1e-6 && Math.abs(dir.z) < 1e-6 ? 0 : Math.atan2(dir.x, dir.z);
    let dTheta = (theta - sph.theta) % (2 * Math.PI);
    if (dTheta > Math.PI) dTheta -= 2 * Math.PI;
    if (dTheta < -Math.PI) dTheta += 2 * Math.PI;
    anim = { t: 0, r: sph.radius, theta0: sph.theta, dTheta, phi0: sph.phi, dPhi: phi - sph.phi };
    controls.enabled = false;
}

function orbitBy(dTheta, dPhi) {
    anim = null;
    controls.enabled = true;
    tmp.copy(camera.position).sub(controls.target);
    sph.setFromVector3(tmp);
    sph.theta += dTheta;
    sph.phi = THREE.MathUtils.clamp(sph.phi + dPhi, EPS_PHI, controls.maxPolarAngle);
    camera.position.copy(controls.target).add(tmp.setFromSpherical(sph));
    camera.lookAt(controls.target);
}

// Arah layar (atas/bawah/kiri/kanan) -> sumbu dunia terdekat; null bila ke bawah lantai.
function screenAxis(dir) {
    camera.updateMatrixWorld();
    const v = tmp2.set(dir === 'right' ? 1 : dir === 'left' ? -1 : 0, dir === 'up' ? 1 : dir === 'down' ? -1 : 0, 0)
        .transformDirection(camera.matrixWorld);
    const ax = [Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)];
    const i = ax.indexOf(Math.max(...ax));
    const out = new THREE.Vector3();
    out.setComponent(i, Math.sign(v.getComponent(i)));
    return out.y < 0 ? null : out;
}

// Panah: kamera berpindah ke sisi yang berada di arah panah (sisi itu jadi menghadap kamera).
function stepFace(dir) {
    const a = screenAxis(dir);
    if (a) rotateToDir(a);
}

// Sisi yang sedang dihadap lurus (memperhitungkan batas polar kamera), atau null.
function faceOn() {
    const v = viewDir(tmp);
    for (const f of FACES) {
        if (f.n[1] < 0) continue;
        const phi = f.n[1] > 0 ? 0 : controls.maxPolarAngle;
        const theta = f.n[1] > 0 ? Math.atan2(v.x, v.z) : Math.atan2(f.n[0], f.n[2]);
        tmp2.setFromSphericalCoords(1, phi, theta);
        if (tmp2.angleTo(v) < FACE_ON_TOL) return f;
    }
    return null;
}

// Dipanggil tiap frame sebelum controls.update() (lihat main.js).
export function updateViewCube(dt) {
    if (!anim) return;
    anim.t = Math.min(1, anim.t + dt / ANIM_T);
    const k = anim.t < 0.5 ? 2 * anim.t * anim.t : 1 - (-2 * anim.t + 2) ** 2 / 2;   // ease in-out
    sph.set(anim.r, anim.phi0 + anim.dPhi * k, anim.theta0 + anim.dTheta * k);
    camera.position.copy(controls.target).add(tmp.setFromSpherical(sph));
    camera.lookAt(controls.target);
    if (anim.t >= 1) { anim = null; controls.enabled = true; }
}

export function renderViewCube() {
    // Kamera kubus melihat dari arah yang sama dengan kamera utama.
    viewDir(tmp).multiplyScalar(10);
    cubeCam.position.copy(tmp);
    cubeCam.up.copy(camera.up);
    cubeCam.lookAt(0, 0, 0);
    cubeRenderer.render(cubeScene, cubeCam);

    // Panah hanya saat menghadap lurus satu sisi dan tidak sedang beranimasi
    const f = anim ? null : faceOn();
    const sig = f ? ['up', 'down', 'left', 'right'].map((d) => (screenAxis(d) ? 1 : 0)).join('') : '';
    if (sig !== arrowsSig) {
        arrowsSig = sig;
        for (const b of $('viewCube').querySelectorAll('.vc-arrow')) {
            const i = ['up', 'down', 'left', 'right'].indexOf(b.dataset.dir);
            b.style.display = sig && sig[i] === '1' ? 'block' : 'none';
        }
    }
}

export function showViewCube(show) {
    $('viewCube').style.display = show ? 'block' : 'none';
}
