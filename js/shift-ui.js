// UI simulasi shift: panel konfigurasi + KPI langsung, modal laporan (chart) dan ekspor CSV.
import { $, fmtDuration } from './utils.js';
import { tr, getLang } from './i18n.js';
import {
    defaultShiftCfg, shiftProblem, startShift, stopShift, shiftKpis, clockOf, shiftDuration, takeSnapshot,
    FLOWS, FLOW_COLOR, STATES, STATE_COLOR, ABC, capacity, CHARGE_EFF,
} from './shift.js';
import { COST_FIELDS, defaultCostCfg, costEstimate } from './cost.js';
import { stackedBars, lines, heatmap, RAMP_LEGEND } from './charts.js';
import { ZONE_COLOR } from './zones.js';
import { drawRackFrames } from './minimap.js';

const KEY = 'agvSim.shift';
const FIELDS = ['start', 'end', 'inEvery', 'inQty', 'orderEvery', 'orderQty', 'shipEvery', 'clusterEvery', 'slotting', 'unpackMin', 'packMin', 'workers', 'jitter'];
const TEXT = new Set(['start', 'end', 'slotting']);
let getSim = () => null;
let ui = null;        // callback dari main.js (pause, reset, ...)
let prevRun = null;   // ringkasan run sebelum Reset terakhir, untuk tabel perbandingan di laporan
let lastRender = 0;   // waktu nyata render laporan terakhir (laporan terbuka saat shift berjalan: 1x per 2 s)
let unitFilter = null; // filter laporan: null = semua AGV, atau id AGV
const COST_KEY = 'agvSim.cost';

// Asumsi biaya (tersimpan; nilai awal mengikuti bahasa saat pertama dipakai)
export function getCostCfg() {
    return { ...defaultCostCfg(getLang()), ...JSON.parse(localStorage.getItem(COST_KEY) || '{}') };
}
export function applyCostCfg(c) {
    const v = { ...defaultCostCfg(getLang()), ...(c || {}) };
    localStorage.setItem(COST_KEY, JSON.stringify(v));
    for (const f of COST_FIELDS) $(`cost_${f}`).value = v[f];
}
function readCostCfg() {
    const c = {};
    for (const f of COST_FIELDS) { const v = $(`cost_${f}`).value; c[f] = f === 'currency' ? v : Math.max(0, parseFloat(v) || 0); }
    return c;
}

const hhmm = (sec) => { const s = Math.floor(sec) % 86400; return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`; };
const fmtMin = (s) => (s === null || s === undefined ? '-' : fmtDuration(s));

function readCfg() {
    const c = {};
    for (const f of FIELDS) { const v = $(`sh_${f}`).value; c[f] = TEXT.has(f) ? v : parseFloat(v); }
    return c;
}

// Isi field panel shift (dari localStorage atau impor setup).
export function applyShiftCfg(c) {
    const v = { ...defaultShiftCfg(), ...(c || {}) };
    for (const f of FIELDS) $(`sh_${f}`).value = v[f];
}

export function initShiftUi(opts) {
    getSim = opts.getSim;
    ui = opts;
    applyShiftCfg(JSON.parse(localStorage.getItem(KEY) || '{}'));
    $('pane-shift').addEventListener('change', () => localStorage.setItem(KEY, JSON.stringify(readCfg())));
    $('btnShift').addEventListener('click', () => {
        const S = getSim();
        if (!S) return;
        if (S.shift && S.shift.running) { stopShift(S); opts.onChange(); updateShiftUi(S); return; }
        const c = readCfg();
        const p = shiftProblem(S, c);
        $('shMsg').textContent = p ? tr(p) : '';
        if (p) return;
        // Setelah Reset: mulai dari snapshot yang sama dengan seed yang sama (perbandingan adil).
        // Selain itu: snapshot baru dari kondisi gudang saat ini.
        if (!S.resetPending || !S.shiftSnap) S.shiftSnap = takeSnapshot(S, (Math.random() * 2 ** 31) | 0);
        S.resetPending = false;
        startShift(S, c, S.shiftSnap.seed);
        opts.onStart();
        updateShiftUi(S);
    });
    $('btnShiftPause').addEventListener('click', () => { opts.togglePause(); updateShiftUi(getSim()); });
    $('btnShiftReset').addEventListener('click', () => {
        const S = getSim();
        if (!S || !S.shiftSnap) return;
        if (S.shift) prevRun = { cfg: { ...S.shift.cfg }, kpis: shiftKpis(S), cap: S.shift.running ? null : S.shift.stats.capEnd, seed: S.shift.seed };
        if (S.shift && S.shift.running) stopShift(S);
        S.shift = null;
        opts.onReset(S.shiftSnap);
        S.resetPending = true;
        $('shMsg').textContent = '';
        updateShiftUi(S);
        if (reportOpen()) renderReport();   // laporan terbuka: kembali ke keadaan kosong
    });
    $('btnReportClose').addEventListener('click', () => showReport(false));
    $('btnGoShift').addEventListener('click', () => { showReport(false); if (opts.openShift) opts.openShift(); });
    $('btnCsvSamples').addEventListener('click', () => exportCsv('samples'));
    $('btnCsvTasks').addEventListener('click', () => exportCsv('tasks'));
    applyCostCfg(getCostCfg());
    $('btnCostEdit').addEventListener('click', () => $('costForm').classList.toggle('on'));
    $('costForm').addEventListener('input', () => { localStorage.setItem(COST_KEY, JSON.stringify(readCostCfg())); renderCost(); });
    $('rpUnitSeg').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-u]');
        if (!b) return;
        unitFilter = b.dataset.u ? +b.dataset.u : null;
        renderReport();
    });
    addEventListener('resize', () => { if (reportOpen()) renderReport(); });
}

export function updateShiftUi(S) {
    const sh = S && S.shift;
    const running = Boolean(sh && sh.running);
    for (const f of FIELDS) $(`sh_${f}`).disabled = running;
    $('btnShift').textContent = tr(running ? 'sh.stop' : 'sh.start');
    $('btnShift').classList.toggle('primary', !running);
    $('btnShiftPause').disabled = !running;
    $('btnShiftPause').textContent = tr(ui && ui.isPaused() ? 'sh.resume' : 'sh.pause');
    $('btnShiftReset').disabled = !(S && S.shiftSnap);
    const tag = $('shTag');
    if (!sh) { tag.textContent = tr(S && S.resetPending ? 'sh.ready' : 'sh.idle'); tag.className = 'tag dim'; }
    else if (running && ui && ui.isPaused()) { tag.textContent = tr('sh.paused'); tag.className = 'tag warn'; }
    else if (running) { tag.textContent = tr('sh.running'); tag.className = 'tag info'; }
    else { tag.textContent = tr(sh.finished ? 'sh.finished' : 'sh.stopped'); tag.className = `tag ${sh.finished ? 'ok' : 'warn'}`; }
    const live = $('shLive');
    if (!sh) { live.innerHTML = S && S.resetPending ? `<p class="hint">${tr('sh.resetDone')}</p>` : ''; return; }
    const k = shiftKpis(S);
    const prog = Math.min(1, k.elapsed / sh.dur);
    const row = (label, val) => `<div class="kv"><span>${label}</span><span class="val">${val}</span></div>`;
    live.innerHTML = `<div class="sub-head">${tr('sh.live')}</div>`
        + `<div class="kv"><span>${hhmm(clockOf(sh, sh.t0))} → ${hhmm(clockOf(sh, sh.t0 + sh.dur))}</span><span class="val">${hhmm(clockOf(sh, sh.t0 + k.elapsed))}</span></div>`
        + `<div class="bar"><div style="width:${prog * 100}%;background:var(--accent)"></div></div>`
        + row(tr('sh.kDone'), `${k.done} · ${k.perHour.toFixed(1)}/h`)
        + row(tr('sh.kUtil'), `${(k.util * 100).toFixed(0)}% · ${tr('sh.kCharge')} ${(k.charge * 100).toFixed(0)}%`)
        + row(tr('sh.kArrived'), `${k.arrived} / ${k.shipped}`)
        + row(tr('sh.kOrders'), `${k.ordersDone} / ${k.ordersIn}`)
        + row(tr('sh.kBacklog'), `${k.backlogIn} · ${k.backlogPicks}`)
        + row(tr('sh.kStg'), `${k.stgWork} · ${tr('sh.kPeople')} ${(k.workUtil * 100).toFixed(0)}%`)
        + row(tr('sh.kD2S'), fmtMin(k.dockToStock.avg))
        + (k.failed ? row(tr('sh.kFailed'), k.failed) : '');
    if (reportOpen() && running && performance.now() - lastRender > 2000) renderReport();
}

// View laporan (ikon rail). Tanpa shift: tampil keadaan kosong dengan ajakan membuka panel shift.
export const reportOpen = () => $('report').style.display === 'flex';
export function showReport(show) {
    $('report').style.display = show ? 'flex' : 'none';
    if (show) renderReport();
    if (ui && ui.onReportToggle) ui.onReportToggle(show);
}
export const openReport = () => showReport(true);

function legend(el, items) {
    $(el).innerHTML = items.map(([label, color]) => `<span><i style="background:${color}"></i>${label}</span>`).join('');
}

export function renderReport() {
    const S = getSim();
    $('report').classList.toggle('empty', !(S && S.shift));
    $('rpTitle').textContent = tr('rp.view');
    if (!S || !S.shift) return;
    lastRender = performance.now();
    const sh = S.shift, st = sh.stats;
    const ids = Object.keys(st.unitT || {}).map(Number).sort((a, b) => a - b);
    const fleet = ids.length > 1;
    if (!ids.includes(unitFilter)) unitFilter = null;
    const U = unitFilter;
    const k = shiftKpis(S, U), kAll = shiftKpis(S);   // k = AGV terfilter; kAll = seluruh armada / gudang
    const tasks = U ? st.tasks.filter((t) => t.agv === U) : st.tasks;
    const nUnits = U ? 1 : Math.max(1, ids.length);
    const clock = (t) => hhmm(clockOf(sh, sh.t0 + t));
    $('rpTitle').textContent = tr('rp.title', { from: hhmm(sh.startSec), to: hhmm(sh.startSec + sh.dur), state: tr(sh.running ? 'sh.running' : sh.finished ? 'sh.finished' : 'sh.stopped') });
    // Filter AGV (armada): Semua | AGV 1 | AGV 2 ...
    $('rpFilter').style.display = fleet ? '' : 'none';
    $('rpUnitSeg').innerHTML = [null, ...ids].map((id) => `<button type="button" data-u="${id ?? ''}" class="${id === U ? 'on' : ''}">${id ? `AGV ${id}` : tr('rp.all')}</button>`).join('');
    renderCost();

    // KPI utama (metrik AGV mengikuti filter, metrik gudang tidak)
    const tile = (label, val, sub = '') => `<div class="tile"><small>${label}</small><b>${val}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
    const mins = (s) => `${(s / 60).toFixed(1)} min`;
    $('rpTiles').innerHTML = tile(tr('rp.tasks'), k.done, `${k.perHour.toFixed(1)} ${tr('rp.perHour')}`)
        + tile(tr(fleet && !U ? 'rp.utilFleet' : 'rp.util'), `${(k.util * 100).toFixed(0)}%`, `${tr('sh.kCharge')} ${(k.charge * 100).toFixed(0)}% · ${tr('rp.idle')} ${(k.idle * 100).toFixed(0)}%`)
        + (fleet ? tile(tr('rp.traffic'), mins(k.traffic), tr('rp.trafficSub', { pct: (k.trafficShare * 100).toFixed(0), n: k.yields }))
            + tile(tr('rp.chgq'), mins(k.chgq), tr('rp.recoveries', { n: k.recoveries })) : '')
        + tile(tr('rp.dist'), `${(k.dist / 1000).toFixed(2)} km`, k.energyPerTask !== null ? `${k.energyPerTask.toFixed(3)} kWh/${tr('rp.task')}` : '');
    const kw = kAll;
    $('rpTiles').innerHTML += tile(tr('rp.inOut'), `${kw.arrived} / ${kw.shipped}`, `${tr('rp.inOutSub')} · ${tr('rp.backlogIn', { n: kw.backlogIn })}`)
        + tile(tr('rp.orders'), `${kw.ordersDone} / ${kw.ordersIn}`, tr('rp.ordersSub', { n: kw.backlogPicks }))
        + tile(tr('rp.d2s'), fmtMin(kw.dockToStock.avg), `p90 ${fmtMin(kw.dockToStock.p90)}`)
        + tile(tr('rp.orderReady'), fmtMin(kw.orderReady.avg), `p90 ${fmtMin(kw.orderReady.p90)}`)
        + tile(tr('rp.failed'), kw.failed, tr('rp.failedSub', { ok: kw.retriedOk, stuck: kw.stuck }))
        + tile(tr('rp.people'), `${(kw.workUtil * 100).toFixed(0)}%`, tr('rp.peopleSub', { u: kw.unpacked, p: kw.packed }))
        + tile(tr('rp.stgWait'), fmtMin(kw.stgWait.avg), `p90 ${fmtMin(kw.stgWait.p90)}`);
    const cs = st.capStart.store, ce = (sh.running ? capacity(S) : st.capEnd || capacity(S)).store;
    $('rpTiles').innerHTML += tile(tr('rp.storeTile'), `${Math.round(100 * cs.used / (cs.cap || 1))}% → ${Math.round(100 * ce.used / (ce.cap || 1))}%`, tr('rp.storeSub', { a: cs.used, b: ce.used, cap: ce.cap }));

    // Throughput per jam (per flow)
    const hourly = st.hourly.map(() => Object.fromEntries(FLOWS.map((f) => [f, 0])));
    for (const t of tasks) { const h = Math.floor(t.t / 3600); if (hourly[h]) hourly[h][t.flow]++; }
    const hours = hourly.map((_, i) => clock(i * 3600));
    legend('lgThroughput', FLOWS.map((f) => [tr(`flow.${f}`), FLOW_COLOR[f]]));
    stackedBars($('chThroughput'), {
        categories: hours.length ? hours : ['-'],
        series: FLOWS.map((f) => ({ label: tr(`flow.${f}`), color: FLOW_COLOR[f], values: hourly.map((hh) => hh[f]) })),
        tipTitle: (i) => `${clock(i * 3600)}–${clock((i + 1) * 3600)}`, totalLabel: tr('rp.total'),
    });
    // Waktu AGV per jam (bekerja / mengecas / idle), dalam menit
    legend('lgState', STATES.map((s) => [tr(`state2.${s}`), STATE_COLOR[s]]));
    const hs = U ? (st.unitHourly[U] || []) : st.hourlyState;
    stackedBars($('chState'), {
        categories: hs.length ? hs.map((_, i) => clock(i * 3600)) : ['-'],
        series: STATES.map((s) => ({ label: tr(`state2.${s}`), color: STATE_COLOR[s], values: hs.map((hh) => hh[s] / 60 / nUnits) })),
        fmt: (v) => `${v.toFixed(1)} min`, axisFmt: (v) => `${Math.round(v)}`, yMax: 60,
        tipTitle: (i) => `${clock(i * 3600)}–${clock((i + 1) * 3600)}`, totalLabel: tr('rp.total'),
    });
    const xs = st.samples.map((p) => p.t);
    // Per AGV (armada): tugas, porsi waktu, jarak, lalu lintas (baris AGV terfilter ditebalkan)
    $('rpUnits').parentElement.style.display = fleet ? '' : 'none';
    if (fleet) {
        $('rpUnits').innerHTML = `<thead><tr><th>AGV</th><th>${tr('rp.count')}</th><th>${tr('state2.work')}</th><th>${tr('state2.charge')}</th><th>${tr('state2.idle')}</th><th>${tr('rp.dist')}</th><th>${tr('rp.trafficCol')}</th><th>${tr('rp.yieldsCol')}</th><th>${tr('rp.chgqCol')}</th></tr></thead><tbody>`
            + ids.map((id) => {
                const u = st.unitT[id], tot = u.work + u.charge + u.idle || 1, ts = st.tasks.filter((t) => t.agv === id);
                return `<tr${id === U ? ' class="sel"' : ''}><td>${id}</td><td>${ts.length}</td><td>${Math.round(100 * u.work / tot)}%</td><td>${Math.round(100 * u.charge / tot)}%</td><td>${Math.round(100 * u.idle / tot)}%</td><td>${(ts.reduce((m, t) => m + t.dist, 0) / 1000).toFixed(2)} km</td><td>${mins(u.traffic || 0)}</td><td>${u.yields || 0}</td><td>${mins(u.chgq || 0)}</td></tr>`;
            }).join('') + '</tbody>';
    }
    // SOC baterai (satu seri: rata-rata armada, atau AGV terfilter)
    const socOf = (p) => (U && p.socs ? p.socs[U - 1] ?? p.soc : p.soc);
    lines($('chSoc'), { x: xs, series: [{ label: U ? `SOC AGV ${U}` : 'SOC', color: STATE_COLOR.charge, values: st.samples.map(socOf) }], yMax: 100, fmt: (v) => `${Math.round(v)}%`, xFmt: clock });
    // Isi zona
    legend('lgZones', [['IN', ZONE_COLOR.in], ['STG', ZONE_COLOR.stg], ['OUT', ZONE_COLOR.out]]);
    lines($('chZones'), {
        x: xs, xFmt: clock, fmt: (v) => String(Math.round(v)),
        series: [['IN', 'inN', ZONE_COLOR.in], ['STG', 'stgN', ZONE_COLOR.stg], ['OUT', 'outN', ZONE_COLOR.out]].map(([label, key, color]) => ({ label, color, values: st.samples.map((p) => p[key]) })),
    });
    // Antrian pekerjaan (palet menunggu di truk, picking tertunda)
    // Tiga seri: warna zona (IN / STG / OUT) yang lolos validasi CVD untuk semua pasangan
    const bl = [[tr('rp.blIn'), ZONE_COLOR.in, 'waitingIn'], [tr('rp.blStg'), ZONE_COLOR.stg, 'stgWork'], [tr('rp.blPick'), ZONE_COLOR.out, 'picks']];
    legend('lgBacklog', bl.map(([l, c]) => [l, c]));
    lines($('chBacklog'), {
        x: xs, xFmt: clock, fmt: (v) => String(Math.round(v)),
        series: bl.map(([label, color, key]) => ({ label, color, values: st.samples.map((p) => p[key] || 0) })),
    });
    // Utilisasi storage (satu seri, %)
    lines($('chStore'), { x: xs, series: [{ label: tr('rp.storeUtil'), color: ZONE_COLOR.in, values: st.samples.map((p) => p.storeUtil || 0) }], yMax: 100, fmt: (v) => `${v.toFixed(0)}%`, xFmt: clock });
    // Kapasitas awal vs akhir (atau sekarang bila shift masih berjalan)
    const c0 = st.capStart, c1 = sh.running ? capacity(S) : st.capEnd || capacity(S);
    const pc = (q) => (q.cap ? `${q.used} / ${q.cap} <small>(${Math.round(100 * q.used / q.cap)}%)</small>` : '-');
    const capRow = (label, key) => {
        const dlt = c1[key].used - c0[key].used;
        return `<tr><td>${label}</td><td>${pc(c0[key])}</td><td>${pc(c1[key])}</td><td>${dlt > 0 ? '+' : ''}${dlt}</td></tr>`;
    };
    $('rpCap').innerHTML = `<thead><tr><th>${tr('rp.area')}</th><th>${tr('rp.start')}</th><th>${tr(sh.running ? 'rp.now' : 'rp.end')}</th><th>Δ</th></tr></thead><tbody>`
        + capRow(tr('tool.storage'), 'store') + capRow('IN', 'in') + capRow('STG', 'stg') + capRow('OUT', 'out')
        + `<tr><td>${tr('rp.misplaced')}</td><td>${(100 * (c0.misplaced || 0)).toFixed(0)}%</td><td>${(100 * (c1.misplaced || 0)).toFixed(0)}%</td><td></td></tr></tbody>`;
    // ABC: jumlah picking & jarak rata-rata tugas picking per kelas
    const picks = tasks.filter((t) => t.flow === 'pick');
    $('rpAbc').innerHTML = `<thead><tr><th>${tr('rp.class')}</th><th>${tr('rp.picks')}</th><th>${tr('rp.share')}</th><th>${tr('rp.avgDist')}</th></tr></thead><tbody>`
        + ABC.map((k) => {
            const ts = picks.filter((t) => t.abc === k);
            const dist = ts.length ? ts.reduce((m, t) => m + t.dist, 0) / ts.length : null;
            return `<tr><td>${tr(`abc.${k}`)}</td><td>${ts.length}</td><td>${picks.length ? Math.round(100 * ts.length / picks.length) : 0}%</td><td>${dist === null ? '-' : dist.toFixed(1) + ' m'}</td></tr>`;
        }).join('') + `<tr><td colspan="4" class="note">${tr('rp.slottingUsed', { p: tr(`slot.${sh.cfg.slotting}`) })}</td></tr></tbody>`;

    // Heatmap lalu lintas
    const lay = S.layout, d = S.dim;
    heatmap($('chHeat'), {
        AL: d.AL, AW: d.AW, heat: U ? st.unitHeat[U] || new Float32Array(st.heatNx * st.heatNz) : st.heat, nx: st.heatNx, nz: st.heatNz, res: st.heatRes,
        drawBase: (g, toPx) => {
            const rect = (x0, z0, x1, z1) => { const [a, b] = toPx(x0, z0), [c, e] = toPx(x1, z1); return [a, b, c - a, e - b]; };
            g.fillStyle = '#1d2126'; g.fillRect(...rect(-d.AL / 2, -d.AW / 2, d.AL / 2, d.AW / 2));
            g.strokeStyle = 'rgba(217,221,226,0.25)';
            for (const s of lay.slots) g.strokeRect(...rect(s.x - d.pw / 2, s.z - d.pd / 2, s.x + d.pw / 2, s.z + d.pd / 2));
            drawRackFrames(g, lay, d, rect);
        },
        tip: (x, z, v) => `<b>X ${x.toFixed(1)} · Z ${z.toFixed(1)}</b><div class="row"><span>${tr('rp.heatTip')}</span><b>${fmtDuration(v)}</b></div>`,
    });
    $('lgHeat').innerHTML = `<span>${tr('rp.heatLow')}</span><span class="ramp" style="background:linear-gradient(90deg,${RAMP_LEGEND.join(',')})"></span><span>${tr('rp.heatHigh')}</span>`;

    // Perbandingan dengan run sebelum Reset (parameter yang berubah + KPI utama)
    const cmp = $('rpCmp');
    cmp.parentElement.style.display = prevRun ? '' : 'none';
    if (prevRun) {
        const p = prevRun.kpis, k = kAll;
        const changed = Object.keys(sh.cfg).filter((key) => key !== 'seed' && String(sh.cfg[key]) !== String(prevRun.cfg[key]))
            .map((key) => `${tr(`sh.${key === 'start' ? 'startT' : key === 'end' ? 'endT' : key}`).replace(/<[^>]+>/g, '')}: ${prevRun.cfg[key]} → ${sh.cfg[key]}`);
        const r = (label, a, b, f, better) => {
            const dl = a === null || b === null ? '' : b - a;
            const cls = dl === '' || Math.abs(dl) < 1e-9 ? '' : (dl > 0) === (better === 'up') ? 'good' : 'bad';
            return `<tr><td>${label}</td><td>${a === null ? '-' : f(a)}</td><td>${b === null ? '-' : f(b)}</td><td class="${cls}">${dl === '' ? '' : (dl > 0 ? '+' : '') + f(dl)}</td></tr>`;
        };
        const n1 = (v) => v.toFixed(1), pc = (v) => `${(v * 100).toFixed(0)}%`, mn = (v) => `${(v / 60).toFixed(1)} min`;
        cmp.innerHTML = `<thead><tr><th>${tr('rp.metric')}</th><th>${tr('rp.prev')}</th><th>${tr('rp.this')}</th><th>Δ</th></tr></thead><tbody>`
            + r(tr('rp.perHour'), p.perHour, k.perHour, n1, 'up') + r(tr('rp.util'), p.util, k.util, pc, 'down')
            + r(tr('rp.d2s'), p.dockToStock.avg, k.dockToStock.avg, mn, 'down') + r(tr('rp.orderReady'), p.orderReady.avg, k.orderReady.avg, mn, 'down')
            + r(tr('rp.shipped'), p.shipped, k.shipped, (v) => String(Math.round(v)), 'up') + r(tr('rp.failed'), p.failed, k.failed, (v) => String(Math.round(v)), 'down')
            + r(tr('rp.dist'), p.dist / 1000, k.dist / 1000, (v) => `${v.toFixed(2)} km`, 'down')
            + `<tr><td colspan="4" class="note">${changed.length ? tr('rp.changed', { list: changed.join(' · ') }) : tr('rp.noChange')}${prevRun.seed === sh.seed ? '' : ' ' + tr('rp.otherSeed')}</td></tr></tbody>`;
    }

    // Tabel per flow (juga tampilan tabel untuk chart throughput)
    const byFlow = FLOWS.map((f) => {
        const ts = tasks.filter((t) => t.flow === f);
        const avg = (key) => (ts.length ? ts.reduce((m, t) => m + t[key], 0) / ts.length : null);
        return `<tr><td><i style="background:${FLOW_COLOR[f]}"></i>${tr(`flow.${f}`)}</td><td>${ts.length}</td><td>${fmtMin(avg('dur'))}</td><td>${avg('dist') === null ? '-' : avg('dist').toFixed(1) + ' m'}</td><td>${avg('energy') === null ? '-' : avg('energy').toFixed(3) + ' kWh'}</td></tr>`;
    }).join('');
    $('rpTable').innerHTML = `<thead><tr><th>${tr('rp.flow')}</th><th>${tr('rp.count')}</th><th>${tr('rp.avgDur')}</th><th>${tr('rp.avgDist')}</th><th>${tr('rp.avgEnergy')}</th></tr></thead><tbody>${byFlow}</tbody>`;
    const lt = (label, q) => `<tr><td>${label}</td><td>${q.n}</td><td>${fmtMin(q.avg)}</td><td>${fmtMin(q.p90)}</td></tr>`;
    $('rpLead').innerHTML = `<thead><tr><th>${tr('rp.metric')}</th><th>n</th><th>${tr('rp.avg')}</th><th>p90</th></tr></thead><tbody>`
        + lt(tr('rp.d2s'), kw.dockToStock) + lt(tr('rp.orderReady'), kw.orderReady) + lt(tr('rp.dockWait'), kw.dockWait) + lt(tr('rp.stgWait'), kw.stgWait) + '</tbody>';
}

// Estimasi biaya & ROI (seluruh armada, tidak ikut filter AGV): biaya per pemindahan palet AGV vs baseline
// forklift manual berawak dengan throughput yang sama, penghematan per shift / bulan, payback.
function renderCost() {
    const S = getSim();
    if (!S || !S.shift) return;
    const sh = S.shift, k = shiftKpis(S), c = readCostCfg();
    const n = Math.max(1, Object.keys(sh.stats.unitT || {}).length);
    const e = costEstimate(k, sh.dur, n, c, CHARGE_EFF);
    const nf = new Intl.NumberFormat(getLang() === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 0 });
    const nf2 = new Intl.NumberFormat(getLang() === 'id' ? 'id-ID' : 'en-US', { maximumFractionDigits: 2 });
    const money = (v) => (v === null || !isFinite(v) ? '-' : `${v < 0 ? '−' : ''}${c.currency} ${(Math.abs(v) >= 100 ? nf : nf2).format(Math.abs(v))}`);
    const tile = (label, val, sub, cls = '') => `<div class="tile"><small>${label}</small><b class="${cls}">${val}</b><span>${sub}</span></div>`;
    const good = (v) => (v > 0 ? 'good' : v < 0 ? 'bad' : '');
    $('rpCost').innerHTML = tile(tr('cost.perMove'), money(e.agvPerMove), tr('cost.vsManual', { v: money(e.manualPerMove) }))
        + tile(tr('cost.saveShift'), money(e.saveShift), tr('cost.savePct', { pct: (e.savePct * 100).toFixed(0) }), good(e.saveShift))
        + tile(tr('cost.saveMonth'), money(e.saveMonth), tr('cost.saveYear', { v: money(e.saveYear) }), good(e.saveMonth))
        + tile(tr('cost.payback'), e.payback !== null ? tr('cost.months', { n: e.payback.toFixed(1) }) : '-', tr(c.setup > 0 ? (e.saveMonth > 0 ? 'cost.paybackSub' : 'cost.noSave') : 'cost.noSetup'));
    const row = (label, a, b) => `<tr><td>${label}</td><td>${a}</td><td>${b}</td></tr>`;
    $('rpCostTable').innerHTML = `<thead><tr><th>${tr('cost.item')}</th><th>${tr('cost.agvCol', { n })}</th><th>${tr('cost.manualCol', { n: e.ops })}</th></tr></thead><tbody>`
        + row(tr('cost.equip'), `${money(e.agv.lease)} <small>(${n} × ${money(c.agvShift)})</small>`, `${money(e.manual.forklifts)} <small>(${e.ops} × ${money(c.forkliftShift)})</small>`)
        + row(tr('cost.labour'), `${money(e.agv.supervision)} <small>(${c.supervisor} FTE)</small>`, `${money(e.manual.labour)} <small>(${e.ops} × ${e.H.toFixed(1)} h)</small>`)
        + row(tr('cost.energy'), `${money(e.agv.energy)} <small>(${e.gridKwh.toFixed(1)} kWh)</small>`, `<small>${tr('cost.inForklift')}</small>`)
        + `<tr class="sum"><td>${tr('cost.total')}</td><td>${money(e.agv.total)}</td><td>${money(e.manual.total)}</td></tr>`
        + row(tr('cost.perMoveRow', { n: e.moves }), money(e.agvPerMove), money(e.manualPerMove))
        + `<tr><td colspan="3" class="note">${tr('cost.note', { ops: e.ops, rate: c.manualRate, ph: k.perHour.toFixed(1), eff: Math.round(CHARGE_EFF * 100) })}${e.frac < 0.999 ? ' ' + tr('cost.prorated', { pct: Math.round(e.frac * 100) }) : ''}</td></tr></tbody>`;
}

function download(name, text) {
    const a = document.createElement('a');
    // BOM UTF-8: tanpa ini Excel membaca file sebagai ANSI dan "→" jadi "â†’"
    a.href = URL.createObjectURL(new Blob(['﻿' + text], { type: 'text/csv;charset=utf-8' }));
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportCsv(kind) {
    const S = getSim();
    if (!S || !S.shift) return;
    const sh = S.shift, st = sh.stats;
    const clock = (t) => hhmm(clockOf(sh, sh.t0 + t));
    if (kind === 'samples') {
        const n = Math.max(0, ...st.samples.map((p) => (p.socs || []).length));
        const per = n > 1 ? Array.from({ length: n }, (_, i) => [`agv${i + 1}_soc_pct`, `agv${i + 1}_state`]).flat() : [];
        const rows = [['time', 'sim_s', 'soc_pct', 'in_pallets', 'stg_pallets', 'out_pallets', 'stock_pallets', 'inbound_waiting', 'picks_pending', 'staging_in_work', 'storage_util_pct', 'agv_state', ...per]];
        for (const p of st.samples) {
            const extra = n > 1 ? Array.from({ length: n }, (_, i) => [p.socs ? p.socs[i] : '', p.states ? p.states[i] : '']).flat() : [];
            rows.push([clock(p.t), p.t.toFixed(0), p.soc.toFixed(2), p.inN, p.stgN, p.outN, p.stock, p.waitingIn, p.picks, p.stgWork || 0, (p.storeUtil || 0).toFixed(1), p.state, ...extra]);
        }
        download('shift-timeseries.csv', rows.map((r) => r.join(',')).join('\n'));
    } else {
        const rows = [['time', 'sim_s', 'agv', 'flow', 'abc_class', 'task', 'duration_s', 'distance_m', 'energy_kwh']];
        for (const t of st.tasks) rows.push([clock(t.t), t.t.toFixed(0), t.agv || 1, t.flow, t.abc || '', `"${t.label}"`, t.dur.toFixed(1), t.dist.toFixed(2), t.energy.toFixed(4)]);
        download('shift-tasks.csv', rows.map((r) => r.join(',')).join('\n'));
    }
}

export { shiftDuration };
