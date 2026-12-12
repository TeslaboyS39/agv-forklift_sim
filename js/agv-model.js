// Model 3D AGV forklift. Frame lokal: +X = depan (arah garpu), +Y = atas, +Z = kanan.
import * as THREE from 'three';
import { MAST_T, TINE_T } from './constants.js';
import { shadowAll } from './scene-utils.js';

export function makeAgv(d) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0xf2b01e, roughness: 0.45, metalness: 0.15 });
    const housingMat = new THREE.MeshStandardMaterial({ color: 0x2b3036, roughness: 0.6, metalness: 0.2 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1b1d20, roughness: 0.8 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x8a9096, metalness: 0.6, roughness: 0.4 });
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x3a4047, metalness: 0.5, roughness: 0.5 });
    const forkMat = new THREE.MeshStandardMaterial({ color: 0x151617, metalness: 0.5, roughness: 0.5 });
    const ledMat = new THREE.MeshStandardMaterial({ color: 0x1f6feb, emissive: 0x2f81f7, emissiveIntensity: 1.2 });
    const box = (w, h, dd, mat, x, y, z) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, dd), mat);
        m.position.set(x, y, z);
        return m;
    };

    // Bodi: sasis kuning safety, rumah kontrol abu gelap, bumper hitam, strip LED status
    const clr = d.wheelR * 0.6;
    // Sasis sedikit lebih sempit dari lebar AGV supaya muka luar roda (di W/2) menonjol 3 cm dan tidak
    // sebidang dengan sisi sasis (sebelumnya sebidang -> z-fighting kuning/hitam di roda).
    const chassisW = d.W - 0.06;
    const chassisH = d.H * 0.5 - clr;
    const housingH = d.H - clr - chassisH;
    const housingTop = clr + chassisH + housingH;
    g.add(box(d.L, chassisH, chassisW, bodyMat, 0, clr + chassisH / 2, 0));
    g.add(box(d.L * 0.55, housingH, d.W * 0.9, housingMat, -d.L * 0.2, clr + chassisH + housingH / 2, 0));
    g.add(box(0.06, chassisH * 0.4, d.W * 1.02, darkMat, -d.L / 2 - 0.03, clr + chassisH * 0.3, 0));
    for (const sg of [-1, 1]) g.add(box(d.L * 0.5, 0.025, 0.01, ledMat, -d.L * 0.2, housingTop - 0.06, sg * (d.W * 0.45 + 0.006)));

    // Pemindai LiDAR keselamatan (depan dan belakang)
    const lidarGeo = new THREE.CylinderGeometry(0.055, 0.055, 0.08, 20);
    for (const x of [d.L / 2 - 0.08, -d.L / 2 + 0.08]) {
        const l = new THREE.Mesh(lidarGeo, darkMat);
        l.position.set(x, clr + chassisH + 0.04, 0);
        g.add(l);
    }

    // Roda: depan = penggerak, belakang = kemudi. pivot (belok) > spinner (putar) > mesh.
    const ww = Math.min(0.15, d.W * 0.15);
    const wheelGeo = new THREE.CylinderGeometry(d.wheelR, d.wheelR, ww, 32);
    const wheels = [];
    for (const [x, steer] of [[d.axleX, false], [d.rearX, true]]) {
        for (const sg of [-1, 1]) {
            const pivot = new THREE.Group();
            pivot.position.set(x, d.wheelR, sg * (d.W / 2 - ww / 2));
            const spinner = new THREE.Group();
            const m = new THREE.Mesh(wheelGeo, darkMat);
            m.rotation.x = Math.PI / 2;
            spinner.add(m, box(d.wheelR * 1.6, d.wheelR * 0.3, ww * 1.1, steelMat, 0, 0, 0));
            pivot.add(spinner);
            g.add(pivot);
            wheels.push({ pivot, spinner, steer });
        }
    }

    // Mast luar (tetap) dan mast dalam (teleskopik)
    const mastX = d.L / 2 + MAST_T / 2;
    for (const sg of [-1, 1]) g.add(box(0.07, d.mastH, 0.07, mastMat, mastX, d.mastH / 2, sg * d.W * 0.38));
    g.add(box(0.07, 0.07, d.W * 0.76 + 0.07, mastMat, mastX, d.mastH, 0));
    const inner = new THREE.Group();
    for (const sg of [-1, 1]) inner.add(box(0.05, d.mastH, 0.05, steelMat, mastX - 0.01, d.mastH / 2, sg * d.W * 0.3));
    inner.add(box(0.05, 0.05, d.W * 0.6 + 0.05, steelMat, mastX - 0.01, d.mastH, 0));
    g.add(inner);

    // Carriage + garpu (origin = muka depan mast, garpu ke arah +X)
    const carriage = new THREE.Group();
    carriage.position.x = d.L / 2 + MAST_T;
    const bw = Math.max(d.spread + d.tineW + 0.1, d.W * 0.7);
    carriage.add(box(0.04, 0.16, bw, darkMat, -0.02, 0.08, 0));
    for (const sg of [-1, 1]) carriage.add(box(0.03, d.carriageH, 0.03, darkMat, -0.02, d.carriageH / 2, sg * bw / 2));
    carriage.add(box(0.03, 0.03, bw, darkMat, -0.02, d.carriageH, 0));
    for (const sg of [-1, 1]) {
        carriage.add(box(d.forkLen, TINE_T, d.tineW, forkMat, d.forkLen / 2, TINE_T / 2, sg * d.spread / 2));
        carriage.add(box(0.04, 0.3, d.tineW, forkMat, 0.02, 0.15, sg * d.spread / 2));
    }
    g.add(carriage);

    // Tiang + lampu beacon kuning
    const poleX = -d.L / 2 + 0.15;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.3, 16), steelMat);
    pole.position.set(poleX, d.H + 0.15, 0);
    const lamp = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.07, 0.12, 16),
        new THREE.MeshStandardMaterial({ color: 0xffa000, emissive: 0xff9800, emissiveIntensity: 1, transparent: true, opacity: 0.9 }),
    );
    lamp.position.set(poleX, d.H + 0.36, 0);
    const scanLight = new THREE.PointLight(0xffa000, 1, 5);
    scanLight.position.copy(lamp.position);
    g.add(pole, lamp, scanLight);

    shadowAll(g);
    return { group: g, wheels, carriage, inner, lamp, scanLight };
}
