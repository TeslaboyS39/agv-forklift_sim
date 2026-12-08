// Helper Three.js: bayangan, pembersihan memori, dan tekstur prosedural.
import * as THREE from 'three';

export function shadowAll(obj) {
    obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
}

export function disposeGroup(g) {
    g.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) [].concat(o.material).forEach((m) => { if (m.map) m.map.dispose(); m.dispose(); });
    });
}

// Beton dengan bintik halus dan garis sambungan slab di tepi (satu tile = satu slab).
export function makeConcreteTexture(renderer) {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#8e9297';
    g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 3000; i++) {
        const v = 110 + Math.floor(Math.random() * 50);
        g.fillStyle = `rgba(${v},${v},${v + 4},0.22)`;
        g.fillRect(Math.random() * 256, Math.random() * 256, 1 + Math.random() * 2, 1 + Math.random() * 2);
    }
    g.strokeStyle = 'rgba(45,49,54,0.6)';
    g.lineWidth = 2;
    g.strokeRect(1, 1, 254, 254);
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
}

// Garis diagonal kuning-hitam (hazard).
export function makeHazardTexture() {
    const c = document.createElement('canvas');
    c.width = c.height = 64;
    const g = c.getContext('2d');
    g.fillStyle = '#1c1c1c';
    g.fillRect(0, 0, 64, 64);
    g.fillStyle = '#f2b01e';
    for (let x = -64; x < 128; x += 32) {
        g.beginPath();
        g.moveTo(x, 64); g.lineTo(x + 16, 64); g.lineTo(x + 80, 0); g.lineTo(x + 64, 0);
        g.closePath(); g.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
}
