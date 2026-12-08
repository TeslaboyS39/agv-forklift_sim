// Garis rute rencana autopilot di lantai (pita tipis), diperbarui saat rute berubah.
import * as THREE from 'three';
import { scene } from './graphics.js';

const WIDTH = 0.08;
const mat = new THREE.MeshBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide });
let mesh = null, ver = -1;

function clear() {
    if (!mesh) return;
    scene.remove(mesh);
    mesh.geometry.dispose();
    mesh = null;
}

export function resetPathView() {
    clear();
    ver = -1;
}

export function updatePathView(S) {
    const A = S.auto;
    if (!A || A.pathVer === ver) return;
    ver = A.pathVer;
    clear();
    const P = A.path;
    if (!P || P.length < 2) return;
    const pos = new Float32Array(P.length * 6), idx = [];
    P.forEach((p, i) => {
        // tegak lurus arah lintasan (dari titik tetangga), bukan dari yaw AGV
        const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)];
        let tx = b.x - a.x, tz = b.z - a.z;
        const n = Math.hypot(tx, tz) || 1;
        tx /= n; tz /= n;
        const ox = -tz * WIDTH / 2, oz = tx * WIDTH / 2;
        pos.set([p.x + ox, 0.012, p.z + oz, p.x - ox, 0.012, p.z - oz], i * 6);
        if (i) idx.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i);
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    mesh = new THREE.Mesh(g, mat);
    mesh.renderOrder = 2;
    scene.add(mesh);
}
