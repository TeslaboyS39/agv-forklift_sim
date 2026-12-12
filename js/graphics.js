// Renderer, scene, kamera, kontrol orbit, dan pencahayaan global.
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { $ } from './utils.js';

export const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const host = $('container');   // viewport di antara panel dock dan inspector
renderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
host.appendChild(renderer.domElement);

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0x15181c);

export const camera = new THREE.PerspectiveCamera(60, (host.clientWidth || 1) / (host.clientHeight || 1), 0.1, 500);
camera.position.set(25, 25, 25);

export const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.1;
controls.maxPolarAngle = Math.PI * 0.49;
controls.minDistance = 2;
controls.maxDistance = 150;

scene.add(new THREE.HemisphereLight(0xe4ebf2, 0x2c3036, 0.9));
export const sun = new THREE.DirectionalLight(0xfff4e6, 0.7);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.bias = -0.0005;
sun.shadow.normalBias = 0.02;   // cegah shadow acne (garis-garis) di permukaan miring/berputar seperti roda
scene.add(sun, sun.target);

// Ukuran kanvas mengikuti viewport (berubah saat panel dock dibuka/ditutup atau jendela diubah).
new ResizeObserver(() => {
    const w = host.clientWidth, h = host.clientHeight;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
}).observe(host);
