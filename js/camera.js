// Kamera: posisi awal di belakang AGV dan mode ikuti (orbit tetap bisa dipakai).
import * as THREE from 'three';
import { $ } from './utils.js';
import { tr } from './i18n.js';
import { camera, controls } from './graphics.js';

export function resetCamera(S) {
    const a = S.agv;
    camera.position.set(a.x - Math.cos(a.yaw) * 7 + 3, 6, a.z + Math.sin(a.yaw) * 7 + 3);
    controls.target.set(a.x, 0.5, a.z);
    camera.lookAt(a.x, 0.5, a.z);
    S.lastFollow = new THREE.Vector3(a.x, 0, a.z);
}

// Mode ikuti: kamera dan target orbit digeser sebesar perpindahan AGV.
export function updateCamera(S) {
    if (S && S.follow) {
        const cur = new THREE.Vector3(S.agv.x, 0, S.agv.z);
        const delta = cur.clone().sub(S.lastFollow);
        camera.position.add(delta);
        controls.target.add(delta);
        S.lastFollow = cur;
    }
    controls.update();
}

export function toggleFollow(S) {
    if (!S) return;
    S.follow = !S.follow;
    if (S.follow) S.lastFollow = new THREE.Vector3(S.agv.x, 0, S.agv.z);
    updateCamLabel(S);
}

export function updateCamLabel(S) {
    $('btnCamText').textContent = tr(!S || S.follow ? 'top.camFollow' : 'top.camFree');
    $('btnCam').classList.toggle('on', !S || Boolean(S.follow));
}
