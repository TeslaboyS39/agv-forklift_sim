// Entry point: menghubungkan form parameter, dunia, fisika, HUD, kamera, dan loop utama.
import { $ } from './utils.js';
import { DT } from './constants.js';
import { readConfig, validate } from './config.js';
import { renderer, scene, camera } from './graphics.js';
import { buildWorld } from './world.js';
import { step, findCollision, agvShapes } from './physics.js';
import { syncVisuals } from './view.js';
import { updateHud, setInfo, warn, showNotice } from './hud.js';
import { resetCamera, updateCamera, toggleFollow } from './camera.js';
import { keys, clearKeys, initInput } from './input.js';
import { addressAt } from './address.js';
import { initMinimap, setupMinimap, drawMinimap } from './minimap.js';
import { initSelection, setupSelection, selectSlot, updateSlotInfo, animateSelection } from './selection.js';
import { createAuto, tickAuto, addTask, startAuto, pauseAuto } from './autopilot.js';
import { initTaskUi, updateTaskUi, resetTaskUi } from './tasks-ui.js';
import { resetPathView, updatePathView } from './path-view.js';

let S = null;   // state simulasi aktif

function showSetup(show) {
    $('setup').style.display = show ? 'flex' : 'none';
    $('rightCol').style.display = show ? 'none' : 'flex';
    $('help').style.display = show ? 'none' : 'block';
    $('taskPanel').style.display = show ? 'none' : 'block';
    $('topbar').style.display = show ? 'none' : 'flex';
    $('btnResume').style.display = show && S ? 'inline-block' : 'none';
    if (S) S.paused = show;
    clearKeys();
}

function startSimulation(e) {
    e.preventDefault();
    const cfg = readConfig();
    const { errors, warnings, layout } = validate(cfg);
    if (errors.length) {
        $('formMsg').innerHTML = errors.map((x) => `<div class="err">&#10007; ${x}</div>`).join('');
        return;
    }
    $('formMsg').innerHTML = '';
    S = buildWorld(cfg, layout);
    S.auto = createAuto();
    S.notify = (msg, kind) => { S.lastNotice = msg; warn(msg, kind); };
    syncVisuals(S, 0);
    resetCamera(S);
    setInfo(S);
    setupMinimap(S);
    setupSelection(S);
    selectSlot(S, null);
    resetPathView();
    resetTaskUi();
    updateTaskUi(S);
    showSetup(false);
    showNotice(warnings);
}

// Ubah kejadian fisika (ambil/letakkan) menjadi notifikasi beralamat.
function drainEvents() {
    for (const e of S.events.splice(0)) {
        const addr = addressAt(S, e.x, e.z, e.bottom) || 'luar slot';
        const what = e.count > 1 ? `${e.count} palet` : 'Palet';
        if (e.type === 'pick') {
            S.carriedFrom = addr;
            warn(`${what} diambil dari ${addr}`, 'info');
        } else {
            S.carriedFrom = null;
            warn(`${what} diletakkan di ${addr}`, 'info');
        }
    }
}

$('setupForm').addEventListener('submit', startSimulation);
$('btnResume').addEventListener('click', () => showSetup(false));
$('btnSetup').addEventListener('click', () => showSetup(true));
$('btnCam').addEventListener('click', () => toggleFollow(S));
$('btnHelp').addEventListener('click', () => {
    const h = $('help');
    h.style.display = h.style.display === 'none' ? 'block' : 'none';
});
initInput({
    getSim: () => S,
    onToggleCamera: () => toggleFollow(S),
    onManual: () => {
        if (!S.auto.running) return;
        pauseAuto(S);
        warn('Mode otomatis dijeda: kendali manual.');
        updateTaskUi(S);
    },
});
initTaskUi({ getSim: () => S, notify: (m) => warn(m) });
initMinimap({ getSim: () => S, onSelect: (slot) => selectSlot(S, slot) });
initSelection({ getSim: () => S, onSelect: (slot) => selectSlot(S, slot) });

// Satu langkah tetap: autopilot (bila aktif) lalu fisika.
function simStep(dt) {
    tickAuto(S, dt);
    step(S, keys, dt);
}

// Loop utama: fisika langkah tetap (DT), render dan HUD per frame.
let last = performance.now(), acc = 0, frame = 0;
function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (S && !S.paused) {
        acc += dt;
        while (acc >= DT) { simStep(DT); acc -= DT; }
        drainEvents();
        syncVisuals(S, dt);
        animateSelection(dt);
        drawMinimap(S);
        updatePathView(S);
        if (frame++ % 5 === 0) { updateHud(S, keys); updateSlotInfo(S); updateTaskUi(S); }
    }
    updateCamera(S);
    renderer.render(scene, camera);
}
requestAnimationFrame(loop);

// Hook untuk pengujian otomatis dari console / headless browser (tidak dipakai UI).
window.__agvSim = {
    get S() { return S; },
    keys,
    step: (dt) => simStep(dt),
    addTask: (from, to) => addTask(S, from, to),
    startAuto: () => startAuto(S),
    pauseAuto: () => pauseAuto(S),
    findCollision: (p, forkY) => findCollision(S, p, forkY),
    agvShapes: (p, forkY) => agvShapes(S, p, forkY),
    selectSlot: (slot) => selectSlot(S, slot),
};
