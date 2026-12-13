// Entry point: menghubungkan form parameter, dunia, fisika, HUD, kamera, dan loop utama.
import { $ } from './utils.js';
import { DT } from './constants.js';
import { readConfig, validate } from './config.js';
import { renderer, scene, camera } from './graphics.js';
import { buildWorld, spawnLoad, removeLoad, openDoor, animateDoors, syncWork, restoreSnapshot } from './world.js';
import { step, findCollision, agvShapes } from './physics.js';
import { syncVisuals } from './view.js';
import { updateHud, setInfo, warn, showNotice } from './hud.js';
import { resetCamera, updateCamera, toggleFollow, updateCamLabel } from './camera.js';
import { keys, clearKeys, initInput } from './input.js';
import { addressAt } from './address.js';
import { initMinimap, setupMinimap, drawMinimap } from './minimap.js';
import { initSelection, setupSelection, selectSlot, updateSlotInfo, animateSelection } from './selection.js';
import { createAuto, tickAuto, addTask, startAuto, pauseAuto, requestCharge } from './autopilot.js';
import { initTaskUi, updateTaskUi, resetTaskUi } from './tasks-ui.js';
import { resetPathView, updatePathView } from './path-view.js';
import { initViewCube, updateViewCube, renderViewCube, showViewCube, refreshViewCubeLabels } from './viewcube.js';
import { tr, initLangSwitch, onLangChange } from './i18n.js';
import { initPreview, renderPreview, getChargers, getZones, getRackRows, getRoads, getNoGo, getHoles } from './preview.js';
import { tickBattery } from './battery.js';
import { initEnergyUi, resetEnergyUi, updateEnergyUi } from './energy-ui.js';
import { tickShift, shiftKpis, defaultShiftCfg } from './shift.js';
import { forEachUnit, bindUnit, saveUnit, otherShapes } from './fleet.js';
import { initShiftUi, updateShiftUi, openReport, showReport, reportOpen, renderReport, applyShiftCfg, applyCostCfg } from './shift-ui.js';
import { initScenario, collect, applyData } from './scenario.js';
import { initWelcome, showWelcome, welcomeOpen, renderWelcome } from './welcome.js';
import { saveRecent, patchRecent, newId, thumbOf } from './projects.js';

let S = null;   // state simulasi aktif
let project = { id: newId(), name: '' };   // proyek aktif (daftar proyek terakhir di halaman awal)
let simSpeed = 1;       // pengali waktu simulasi (1x..200x)
let simPaused = false;  // jeda dari tombol di bar atas (terpisah dari S.paused saat form terbuka)
const STEP_BUDGET_MS = 30;   // batas waktu fisika per frame; sisa waktu dibuang bila PC tidak sanggup

// ----- Workspace: icon rail membuka satu pane di dock; klik ikon aktif menutup dock -----
const UI_KEY = 'agvSim.ui';
const ui = { pane: 'tasks', dock: true, map: true, ...JSON.parse(localStorage.getItem(UI_KEY) || '{}') };
function applyUi() {
    $('dock').classList.toggle('collapsed', !ui.dock);
    for (const p of document.querySelectorAll('.pane')) p.classList.toggle('on', p.id === `pane-${ui.pane}`);
    for (const b of document.querySelectorAll('.rail-btn[data-pane]')) b.classList.toggle('on', ui.dock && b.dataset.pane === ui.pane);
    $('mapOverlay').classList.toggle('hidden', !ui.map);
    $('btnMap').classList.toggle('on', ui.map);
    localStorage.setItem(UI_KEY, JSON.stringify(ui));
}
function openPane(name) {
    if (reportOpen()) { showReport(false); ui.pane = name; ui.dock = true; applyUi(); return; }   // dari view laporan: buka pane
    if (ui.dock && ui.pane === name) ui.dock = false;
    else { ui.pane = name; ui.dock = true; }
    applyUi();
}

function setSimSpeed(v) {
    simSpeed = v;
    for (const b of $('speedSeg').children) b.classList.toggle('on', +b.dataset.speed === v);
    updateStatusBar();
}
function setSimPaused(p) {
    simPaused = p;
    $('btnPause').classList.toggle('paused', p);
    $('btnPause').innerHTML = p
        ? '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" class="fill"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z" class="fill"/></svg>';
    $('btnPause').title = tr(p ? 'sim.play' : 'sim.pause');
    updateStatusBar();
    if (S) updateShiftUi(S);
}
function updateStatusBar() {
    $('sbSpeed').textContent = simPaused ? tr('sim.paused') : tr('sim.speedLabel', { v: simSpeed });
    $('sbRoute').textContent = S ? tr('sb.route', { mode: tr(`route.${S.cfg.routeMode}`) }) : '';
}

function showSetup(show) {
    $('setup').style.display = show ? 'flex' : 'none';
    $('btnResume').style.display = show && S ? 'inline-block' : 'none';
    showViewCube(!show);
    if (show) renderPreview();
    if (S) S.paused = show;
    clearKeys();
}

// true = simulasi dimulai; false = ada error (ditampilkan di form setup).
function startSimulation(e) {
    if (e) e.preventDefault();
    const cfg = readConfig();
    cfg.chargers = getChargers();
    cfg.zones = getZones();
    cfg.rackRows = getRackRows();
    cfg.roads = getRoads();
    cfg.noGo = getNoGo();
    cfg.holes = getHoles();
    const { errors, warnings, layout } = validate(cfg);
    if (errors.length) {
        $('formMsg').innerHTML = errors.map((x) => `<div class="err">&#10007; ${x}</div>`).join('');
        return false;
    }
    // Simpan ke proyek terakhir (thumbnail hanya bila preview tergambar)
    project.name = $('projName').value.trim() || tr('wl.untitled');
    const thumb = thumbOf($('previewMap'));
    saveRecent({ id: project.id, name: project.name, data: collect(project.name), ...(thumb ? { thumb } : {}) });
    $('projLabel').textContent = project.name;
    $('formMsg').innerHTML = '';
    S = buildWorld(cfg, layout);
    newAutos();
    // Saat shift berjalan, notifikasi info (tugas selesai, ambil/letakkan) disembunyikan agar tidak membanjiri layar
    S.notify = (msg, kind) => { S.lastNotice = msg; if (!(kind === 'info' && S.shift && S.shift.running)) warn(msg, kind); };
    S.spawnLoad = (slot, bottom, mass, sup) => spawnLoad(S, slot, bottom, mass, sup);
    S.removeLoad = (L) => removeLoad(S, L);
    S.openDoor = openDoor;
    syncVisuals(S, 0);
    resetCamera(S);
    setInfo(S);
    setupMinimap(S);
    setupSelection(S);
    selectSlot(S, null);
    resetPathView();
    resetTaskUi();
    updateTaskUi(S);
    resetEnergyUi(S);
    updateEnergyUi(S);
    updateShiftUi(S);
    updateFleetBar();
    updateStatusBar();
    showSetup(false);
    showWelcome(false);
    if (reportOpen()) renderReport();
    showNotice(warnings);
    return true;
}

// ----- Halaman awal & proyek -----
function openSetupFor(name, id = null) {
    project = { id: id || newId(), name };
    $('projName').value = name;
    $('formMsg').innerHTML = '';
    showWelcome(false);
    showSetup(true);
}
// Ringkasan shift (selesai atau masih berjalan) ke kartu proyek di halaman awal.
function saveRunKpi() {
    if (!S || !S.shift) return;
    const k = shiftKpis(S);
    patchRecent(project.id, { kpi: { done: k.done, perHour: k.perHour, util: k.util } });
}
function goHome() {
    saveRunKpi();
    $('setup').style.display = 'none';
    showViewCube(false);
    clearKeys();
    if (S) S.paused = true;
    showWelcome(true);
}

// Ubah kejadian fisika (ambil/letakkan) menjadi notifikasi beralamat.
function drainEvents() {
    for (const e of S.events.splice(0)) {
        const addr = addressAt(S, e.x, e.z, e.bottom) || tr('outside');
        const what = e.count > 1 ? tr('ev.many', { n: e.count }) : tr('ev.one');
        if (e.type === 'pick') {
            S.carriedFrom = addr;
            if (!(S.shift && S.shift.running)) warn(tr('ev.pick', { what, addr }), 'info');
        } else {
            S.carriedFrom = null;
            if (!(S.shift && S.shift.running)) warn(tr('ev.place', { what, addr }), 'info');
        }
    }
}

$('setupForm').addEventListener('submit', startSimulation);
$('btnResume').addEventListener('click', () => showSetup(false));
$('btnSetup').addEventListener('click', () => showSetup(true));
$('btnHome').addEventListener('click', goHome);
$('btnSetupHome').addEventListener('click', goHome);
$('btnReportView').addEventListener('click', () => showReport(!reportOpen()));
$('btnCam').addEventListener('click', () => toggleFollow(S));
for (const b of document.querySelectorAll('.rail-btn[data-pane]')) b.addEventListener('click', () => openPane(b.dataset.pane));
for (const b of document.querySelectorAll('.dock-close')) b.addEventListener('click', () => { ui.dock = false; applyUi(); });
$('btnMap').addEventListener('click', () => { ui.map = !ui.map; applyUi(); });
$('btnMapClose').addEventListener('click', () => { ui.map = false; applyUi(); });
$('speedSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-speed]');
    if (b) setSimSpeed(+b.dataset.speed);
});
$('btnPause').addEventListener('click', () => setSimPaused(!simPaused));
applyUi();
initViewCube();

// Bahasa: terjemahkan markup statis, lalu gambar ulang teks dinamis saat bahasa diganti.
initLangSwitch();
initPreview();
updateCamLabel(S);
onLangChange(() => {
    updateCamLabel(S);
    setSimPaused(simPaused);
    refreshViewCubeLabels();
    renderPreview();
    if ($('formMsg').innerHTML) $('formMsg').innerHTML = '';   // pesan validasi lama masih bahasa sebelumnya
    if (welcomeOpen()) renderWelcome();
    if (reportOpen()) renderReport();
    if (!S) return;
    setInfo(S);
    resetTaskUi();
    updateTaskUi(S);
    updateSlotInfo(S);
    updateHud(S, keys);
    updateEnergyUi(S);
    updateShiftUi(S);
});
initInput({
    getSim: () => S,
    onToggleCamera: () => toggleFollow(S),
    onCycleUnit: (dir) => { if (S && S.fleet && S.fleet.length > 1) selectUnit((S.sel + dir + S.fleet.length) % S.fleet.length); },
    onManual: () => {
        if (!S.auto.running) return;
        pauseAuto(S);
        warn(tr('ap.pausedManual'));
        updateTaskUi(S);
    },
});
initTaskUi({ getSim: () => S, notify: (m, k) => warn(m, k), onRecover: () => updateFleetBar() });
initEnergyUi({ getSim: () => S, notify: (m) => warn(m), onChange: () => { updateTaskUi(S); updateEnergyUi(S); } });
initShiftUi({
    getSim: () => S,
    onStart: () => { updateTaskUi(S); if (simSpeed < 20) setSimSpeed(20); warn(tr('sh.started'), 'info'); },
    onChange: () => updateTaskUi(S),
    togglePause: () => setSimPaused(!simPaused),
    isPaused: () => simPaused,
    onReset: (snap) => {
        restoreSnapshot(S, snap);
        newAutos();
        syncVisuals(S, 0);
        resetPathView();
        selectSlot(S, null);
        resetTaskUi();
        updateTaskUi(S);
        updateEnergyUi(S);
        setSimPaused(false);
        warn(tr('sh.resetDone'), 'info');
    },
    openShift: () => { ui.pane = 'shift'; ui.dock = true; applyUi(); },
    onReportToggle: (on) => { $('btnReportView').classList.toggle('on', on); $('rail').classList.toggle('report-mode', on); },
});
initScenario({
    notify: (m) => { $('formMsg').innerHTML = `<div class="ok">&#10003; ${m}</div>`; },
    onShiftLoaded: (c) => applyShiftCfg(c),
    onCostLoaded: (c) => applyCostCfg(c),
    getName: () => $('projName').value.trim(),
    // impor dari form setup = proyek baru dengan nama dari file
    onImported: (data, file) => { project = { id: newId(), name: data.name || file.replace(/\.json$/i, '') }; $('projName').value = project.name; },
});
initWelcome({
    hasSim: () => Boolean(S),
    onNew: () => { applyData({ form: {}, preview: {}, shift: defaultShiftCfg() }, 'defaults'); openSetupFor(''); },
    onTemplate: (t) => { applyData({ form: t.form, preview: t.preview, shift: { ...defaultShiftCfg(), ...(t.shift || {}) } }, 'defaults'); openSetupFor(tr(`tpl.${t.id}`)); },
    onOpenData: (data, name, id) => { applyData(data); openSetupFor(name, id); },
    // jalankan langsung dari kartu proyek; bila setup tidak valid, form setup terbuka dengan pesannya
    onRun: (p) => { applyData(p.data); project = { id: p.id, name: p.name }; $('projName').value = p.name; if (!startSimulation()) openSetupFor(p.name, p.id); },
    onResume: () => { showWelcome(false); showViewCube(true); if (S) S.paused = false; },
});
// Halaman awal saat aplikasi dibuka (form setup lewat "Proyek baru" / template / proyek terakhir)
$('setup').style.display = 'none';
showWelcome(true);
setSimSpeed(1);
setSimPaused(false);
initMinimap({ getSim: () => S, onSelect: (slot) => selectSlot(S, slot) });
initSelection({ getSim: () => S, onSelect: (slot) => selectSlot(S, slot) });

// Autopilot baru untuk tiap AGV, dengan satu antrian tugas bersama.
function newAutos() {
    const shared = { queue: [], seq: 0 };
    forEachUnit(S, (u) => { S.auto = createAuto(shared); if (u) u.auto = S.auto; });
}

// Pilih AGV yang ditampilkan di HUD / panel energi / kamera dan dikemudikan keyboard.
function selectUnit(i) {
    if (!S || !S.fleet || !S.fleet[i] || i === S.sel) return;
    saveUnit(S, S.unit);
    S.sel = i;
    bindUnit(S, S.fleet[i]);
    resetPathView();
    clearKeys();
    resetCamera(S);
    updateHud(S, keys); updateTaskUi(S); updateEnergyUi(S); updateFleetBar();
}

// Chip armada di bar atas: nomor, status, SOC; klik = pilih AGV ([ / ] di keyboard).
// Tombol dibuat sekali lalu diperbarui di tempat: innerHTML ulang tiap tick membuat klik hilang bila
// elemen diganti di antara mousedown dan mouseup.
function updateFleetBar() {
    const el = $('fleetBar');
    if (!S || !S.fleet || S.fleet.length < 2) { el.innerHTML = ''; el.style.display = 'none'; return; }
    el.style.display = '';
    if (el.children.length !== S.fleet.length) {
        el.innerHTML = S.fleet.map((u, i) => `<button type="button" data-u="${i}"><b>${u.id}</b><i></i></button>`).join('');
    }
    S.fleet.forEach((u, i) => {
        const A = u.auto, st = A.charge ? 'chg' : A.job && A.running ? 'run' : A.job ? 'hold' : 'idle';
        const soc = u.batt ? Math.round(u.batt.soc) : 100;
        const b = el.children[i], cls = `${i === S.sel ? 'on' : ''} ${st}`;
        if (b.className !== cls) b.className = cls;
        b.title = tr('fleet.tip', { n: u.id, st: tr(`fleet.${st}`), soc });
        b.lastChild.style.width = `${soc}%`;
    });
}
// pointerdown: langsung bereaksi (tidak menunggu mouseup)
$('fleetBar').addEventListener('pointerdown', (e) => { const b = e.target.closest('button[data-u]'); if (b && e.button === 0) selectUnit(+b.dataset.u); });

// Satu langkah tetap untuk tiap AGV: autopilot (bila aktif), fisika, baterai. Keyboard hanya untuk AGV terpilih.
const NO_KEYS = {};
function simStep(dt) {
    tickShift(S, dt);
    const t0 = S.time;
    forEachUnit(S, (u) => {
        S.others = u ? otherShapes(S, u) : [];
        S.time = t0;
        tickAuto(S, dt);
        step(S, !u || u === S.fleet[S.sel] ? keys : NO_KEYS, dt);
        tickBattery(S, dt);
    });
    S.time = t0 + dt;
    S.others = S.fleet && S.fleet.length > 1 ? otherShapes(S, S.unit) : [];
}

// Loop utama: fisika langkah tetap (DT), render dan HUD per frame.
let last = performance.now(), acc = 0, frame = 0;
function loop(now) {
    requestAnimationFrame(loop);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (S && !S.paused) {
        if (!simPaused) acc += dt * simSpeed;
        const t0 = performance.now();
        while (acc >= DT) {
            simStep(DT);
            acc -= DT;
            if (performance.now() - t0 > STEP_BUDGET_MS) { acc = 0; break; }   // PC tidak sanggup: perlambat
        }
        drainEvents();
        if (S.shift && S.shift.finished && !S.shift.reported) {
            S.shift.reported = true; updateShiftUi(S); warn(tr('sh.done'), 'info'); openReport();
            saveRunKpi();
        }
        forEachUnit(S, () => syncVisuals(S, dt / (S.fleet ? S.fleet.length : 1)));   // dt dibagi: animasi bersama (beacon) tidak makin cepat
        animateDoors(dt * Math.min(simSpeed, 4));
        if (S.shift) syncWork(S);
        animateSelection(dt);
        drawMinimap(S);
        updatePathView(S);
        if (frame++ % 5 === 0) { updateHud(S, keys); updateSlotInfo(S); updateTaskUi(S); updateEnergyUi(S); updateShiftUi(S); updateStatusBar(); updateFleetBar(); }
    }
    updateViewCube(dt);
    updateCamera(S);
    renderer.render(scene, camera);
    if (S) renderViewCube();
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
    requestCharge: () => requestCharge(S),
    tickShift: (dt) => tickShift(S, dt),
    selectUnit: (i) => selectUnit(i),
    setSimSpeed: (v) => setSimSpeed(v),
    findCollision: (p, forkY) => findCollision(S, p, forkY),
    agvShapes: (p, forkY) => agvShapes(S, p, forkY),
    selectSlot: (slot) => selectSlot(S, slot),
};
