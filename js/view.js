// Menyalin state fisika ke mesh Three.js setiap frame.
import { agvShapes } from './physics.js';

export function syncVisuals(S, dt) {
    const a = S.agv, d = S.dim, P = S.parts;

    // AGV, carriage, mast teleskopik, roda
    P.group.position.set(a.x, 0, a.z);
    P.group.rotation.y = a.yaw;
    P.carriage.position.y = a.forkY;
    P.inner.position.y = Math.max(0, a.forkY + d.carriageH - d.mastH);
    for (const w of P.wheels) {
        w.spinner.rotation.z = a.spin;
        if (w.steer) w.pivot.rotation.y = -a.steer;   // kemudi belakang berbelok berlawanan
    }

    // Muatan yang dibawa mengikuti garpu
    for (const c of agvShapes(S, a, a.forkY).carried) {
        c.load.mesh.position.set(c.x, c.y0, c.z);
        c.load.mesh.rotation.y = c.yaw;
    }

    // Muatan diam yang posisinya baru berubah (baru dibuat / baru diletakkan)
    for (const L of S.loads) {
        if (!L.dirty || L.carried) continue;
        L.mesh.position.set(L.x, L.bottom, L.z);
        L.mesh.rotation.y = L.yaw;
        L.dirty = false;
    }

    // Lampu beacon berputar
    S.scanAngle += dt * 3;
    P.scanLight.intensity = Math.sin(S.scanAngle) * 0.5 + 0.5;
    P.scanLight.position.set(P.lamp.position.x + Math.sin(S.scanAngle) * 0.2, P.lamp.position.y, Math.cos(S.scanAngle) * 0.2);
}
