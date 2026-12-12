// Pemilihan slot: klik di scene 3D (palet atau lantai), penanda 3D, dan panel info slot.
import * as THREE from 'three';
import { $ } from './utils.js';
import { camera, renderer, scene } from './graphics.js';
import { disposeGroup } from './scene-utils.js';
import { slotAt, stackAt, levelOf } from './address.js';
import { tr } from './i18n.js';
import { ZONE_COLOR } from './zones.js';

let marker = null;
let pulse = 0;

// Daftarkan klik pada kanvas 3D sekali. Klik = tekan-lepas tanpa geser (bukan drag orbit).
export function initSelection({ getSim, onSelect }) {
    const dom = renderer.domElement;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const floor = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    let down = null;
    dom.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, button: e.button }; });
    dom.addEventListener('pointerup', (e) => {
        const S = getSim();
        if (!S || S.paused || !down || down.button !== 0 || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 5) return;
        const r = dom.getBoundingClientRect();
        ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
        ray.setFromCamera(ndc, camera);

        // Utamakan palet yang terkena sinar; bila tidak ada, titik di lantai
        let slot = null;
        const hit = ray.intersectObjects(S.loads.filter((L) => !L.carried).map((L) => L.mesh), true)[0];
        if (hit) {
            let o = hit.object;
            while (o && !o.userData.load) o = o.parent;
            if (o) slot = slotAt(S, o.userData.load.x, o.userData.load.z);
        } else {
            const p = new THREE.Vector3();
            if (ray.ray.intersectPlane(floor, p)) slot = slotAt(S, p.x, p.z);
        }
        onSelect(slot);
    });
}

// Buat ulang penanda sesuai ukuran palet gudang yang baru dibangun.
export function setupSelection(S) {
    if (marker) { scene.remove(marker); disposeGroup(marker); }
    const d = S.dim;
    const hx = d.pw / 2 + 0.12, hz = d.pd / 2 + 0.12, t = 0.06;
    const mat = new THREE.MeshBasicMaterial({ color: 0x58a6ff, transparent: true, opacity: 0.9, depthWrite: false });
    marker = new THREE.Group();
    for (const [w, h, x, z] of [[2 * hx, t, 0, -hz], [2 * hx, t, 0, hz], [t, 2 * hz, -hx, 0], [t, 2 * hz, hx, 0]]) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
        m.rotation.x = -Math.PI / 2;
        m.position.set(x, 0.009, z);
        marker.add(m);
    }
    marker.visible = false;
    scene.add(marker);
}

export function selectSlot(S, slot) {
    if (!S) return;
    S.selected = slot;
    marker.visible = Boolean(slot);
    if (slot) marker.position.set(slot.x, 0, slot.z);
    updateSlotInfo(S);
}

// Penanda berdenyut pelan agar mudah terlihat.
export function animateSelection(dt) {
    if (!marker || !marker.visible) return;
    pulse += dt * 4;
    marker.children[0].material.opacity = 0.55 + 0.4 * Math.sin(pulse);
}

export function updateSlotInfo(S) {
    const el = $('slotInfo');
    const slot = S.selected;
    if (!slot) {
        el.innerHTML = `<span class="hint">${tr('slot.hint')}</span>`;
        return;
    }
    const stack = stackAt(S, slot);
    const byLevel = new Map(stack.map((L) => [levelOf(S, L.bottom, slot), L]));
    const max = S.cfg.maxLevels;
    let rows = '';
    for (let lv = max; lv >= 1; lv--) {
        const L = byLevel.get(lv);
        // pekerjaan staging (simulasi shift): status packing/unpacking
        const w = L && L.work, wk = !w ? '' : S.time < w.start ? ` · ${tr('work.queued')}` : S.time < w.end ? ` · ${tr(`work.${w.kind}`)} ${Math.round(100 * (S.time - w.start) / (w.end - w.start))}%` : w.kind === 'pack' ? ` · ${tr('work.packed')}` : '';
        rows += `<div class="lvl${L ? ' on' : ''}"><span>${slot.id}-${lv}</span><span>${L ? `${Math.round(L.mass)} kg${wk}` : tr('slot.empty')}</span></div>`;
    }
    const total = stack.reduce((m, L) => m + L.mass, 0);
    const dist = Math.hypot(slot.x - S.agv.x, slot.z - S.agv.z);
    el.innerHTML = `<div class="slot-head"><span class="addr">${slot.id}</span>`
        + (slot.zone ? `<span class="tag dim" style="color:${ZONE_COLOR[slot.zone]}">${tr(`tool.${slot.zone}`)}</span>` : '')
        + `<span class="tag ${stack.length ? 'info' : 'dim'}">${stack.length ? tr('slot.levels', { n: stack.length, max }) : tr('slot.emptyTag')}</span></div>`
        + rows
        + (stack.length ? `<div class="kv"><span>${tr('slot.stackMass')}</span><span class="val">${Math.round(total)} kg</span></div>` : '')
        + `<div class="kv"><span>${tr('slot.dist')}</span><span class="val">${dist.toFixed(1)} m</span></div>`;
}
