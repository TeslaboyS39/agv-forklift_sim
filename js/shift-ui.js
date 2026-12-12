// UI simulasi shift: panel konfigurasi + KPI langsung, modal laporan (chart) dan ekspor CSV.
import { $, fmtDuration } from './utils.js';
import { tr } from './i18n.js';
import {
    defaultShiftCfg, shiftProblem, startShift, stopShift, shiftKpis, clockOf, shiftDuration,
    FLOWS, FLOW_COLOR, STATES, STATE_COLOR,
} from './shift.js';
import { stackedBars, lines, heatmap, RAMP_LEGEND } from './charts.js';
import { ZONE_COLOR } from './zones.js';
import { drawRackFrames } from './minimap.js';

const KEY = 'agvSim.shift';
const FIELDS = ['start', 'end', 'inEvery', 'inQty', 'orderEvery', 'orderQty', 'shipEvery', 'clusterEvery', 'unpackMin', 'packMin', 'workers', 'jitter'];
let getSim = () => null;
let lastRender = 0;   // waktu nyata render laporan terakhir (laporan terbuka saat shift berjalan: 1x per 2 s)

const hhmm = (sec) => { const s = Math.floor(sec) % 86400; return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`; };
const fmtMin = (s) => (s === null || s === undefined ? '-' : fmtDuration(s));

function readCfg() {
    const c = {};
    for (const f of FIELDS) { const v = $(`sh_${f}`).value; c[f] = f === 'start' || f === 'end' ? v : parseFloat(v); }
    return c;
}

export function initShiftUi(opts) {
    getSim = opts.getSim;
    const saved = { ...defaultShiftCfg(), ...JSON.parse(localStorage.getItem(KEY) || '{}') };
    for (const f of FIELDS) $(`sh_${f}`).value = saved[f];
    $('pane-shift').addEventListener('change', () => localStorage.setItem(KEY, JSON.stringify(readCfg())));
    $('btnShift').addEventListener('click', () => {
        const S = getSim();
        if (!S) return;
        if (S.shift && S.shift.running) { stopShift(S); opts.onChange(); updateShiftUi(S); return; }
        const c = readCfg();
        const p = shiftProblem(S, c);
        $('shMsg').textContent = p ? tr(p) : '';
        if (p) return;
        startShift(S, c);
        opts.onStart();
        updateShiftUi(S);
    });
    $('btnReport').addEventListener('click', () => openReport());
    $('btnReportClose').addEventListener('click', () => { $('report').style.display = 'none'; });
    $('report').addEventListener('click', (e) => { if (e.target.id === 'report') $('report').style.display = 'none'; });
    $('btnCsvSamples').addEventListener('click', () => exportCsv('samples'));
    $('btnCsvTasks').addEventListener('click', () => exportCsv('tasks'));
    addEventListener('resize', () => { if ($('report').style.display === 'flex') renderReport(); });
}

export function updateShiftUi(S) {
    const sh = S && S.shift;
    const running = Boolean(sh && sh.running);
    for (const f of FIELDS) $(`sh_${f}`).disabled = running;
    $('btnShift').textContent = tr(running ? 'sh.stop' : 'sh.start');
    $('btnShift').classList.toggle('primary', !running);
    $('btnReport').disabled = !sh;
    const tag = $('shTag');
    if (!sh) { tag.textContent = tr('sh.idle'); tag.className = 'tag dim'; }
    else if (running) { tag.textContent = tr('sh.running'); tag.className = 'tag info'; }
    else { tag.textContent = tr(sh.finished ? 'sh.finished' : 'sh.stopped'); tag.className = `tag ${sh.finished ? 'ok' : 'warn'}`; }
    const live = $('shLive');
    if (!sh) { live.innerHTML = ''; return; }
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
    if ($('report').style.display === 'flex' && running && performance.now() - lastRender > 2000) renderReport();
}

export function openReport() {
    const S = getSim();
    if (!S || !S.shift) return;
    $('report').style.display = 'flex';
    renderReport();
}

function legend(el, items) {
    $(el).innerHTML = items.map(([label, color]) => `<span><i style="background:${color}"></i>${label}</span>`).join('');
}

export function renderReport() {
    const S = getSim();
    if (!S || !S.shift) return;
    lastRender = performance.now();
    const sh = S.shift, st = sh.stats, k = shiftKpis(S);
    const clock = (t) => hhmm(clockOf(sh, sh.t0 + t));
    $('rpTitle').textContent = tr('rp.title', { from: hhmm(sh.startSec), to: hhmm(sh.startSec + sh.dur), state: tr(sh.running ? 'sh.running' : sh.finished ? 'sh.finished' : 'sh.stopped') });

    // KPI utama
    const tile = (label, val, sub = '') => `<div class="tile"><small>${label}</small><b>${val}</b>${sub ? `<span>${sub}</span>` : ''}</div>`;
    $('rpTiles').innerHTML = tile(tr('rp.tasks'), k.done, `${k.perHour.toFixed(1)} ${tr('rp.perHour')}`)
        + tile(tr('rp.util'), `${(k.util * 100).toFixed(0)}%`, `${tr('sh.kCharge')} ${(k.charge * 100).toFixed(0)}% · ${tr('rp.idle')} ${(k.idle * 100).toFixed(0)}%`)
        + tile(tr('rp.inOut'), `${k.arrived} / ${k.shipped}`, tr('rp.inOutSub'))
        + tile(tr('rp.orders'), `${k.ordersDone} / ${k.ordersIn}`, tr('rp.ordersSub', { n: k.backlogPicks }))
        + tile(tr('rp.d2s'), fmtMin(k.dockToStock.avg), `p90 ${fmtMin(k.dockToStock.p90)}`)
        + tile(tr('rp.orderReady'), fmtMin(k.orderReady.avg), `p90 ${fmtMin(k.orderReady.p90)}`)
        + tile(tr('rp.dist'), `${(k.dist / 1000).toFixed(2)} km`, k.energyPerTask !== null ? `${k.energyPerTask.toFixed(3)} kWh/${tr('rp.task')}` : '')
        + tile(tr('rp.failed'), k.failed, tr('rp.backlogIn', { n: k.backlogIn }))
        + tile(tr('rp.people'), `${(k.workUtil * 100).toFixed(0)}%`, tr('rp.peopleSub', { u: k.unpacked, p: k.packed }))
        + tile(tr('rp.stgWait'), fmtMin(k.stgWait.avg), `p90 ${fmtMin(k.stgWait.p90)}`);

    // Throughput per jam (per flow)
    const hours = st.hourly.map((_, i) => clock(i * 3600));
    legend('lgThroughput', FLOWS.map((f) => [tr(`flow.${f}`), FLOW_COLOR[f]]));
    stackedBars($('chThroughput'), {
        categories: hours.length ? hours : ['-'],
        series: FLOWS.map((f) => ({ label: tr(`flow.${f}`), color: FLOW_COLOR[f], values: st.hourly.map((hh) => hh[f]) })),
        tipTitle: (i) => `${clock(i * 3600)}–${clock((i + 1) * 3600)}`, totalLabel: tr('rp.total'),
    });
    // Waktu AGV per jam (bekerja / mengecas / idle), dalam menit
    legend('lgState', STATES.map((s) => [tr(`state2.${s}`), STATE_COLOR[s]]));
    stackedBars($('chState'), {
        categories: st.hourlyState.length ? st.hourlyState.map((_, i) => clock(i * 3600)) : ['-'],
        series: STATES.map((s) => ({ label: tr(`state2.${s}`), color: STATE_COLOR[s], values: st.hourlyState.map((hh) => hh[s] / 60) })),
        fmt: (v) => `${v.toFixed(1)} min`, axisFmt: (v) => `${Math.round(v)}`, yMax: 60,
        tipTitle: (i) => `${clock(i * 3600)}–${clock((i + 1) * 3600)}`, totalLabel: tr('rp.total'),
    });
    const xs = st.samples.map((p) => p.t);
    // SOC baterai (satu seri: tanpa legenda)
    lines($('chSoc'), { x: xs, series: [{ label: 'SOC', color: STATE_COLOR.charge, values: st.samples.map((p) => p.soc) }], yMax: 100, fmt: (v) => `${Math.round(v)}%`, xFmt: clock });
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
    // Heatmap lalu lintas
    const lay = S.layout, d = S.dim;
    heatmap($('chHeat'), {
        AL: d.AL, AW: d.AW, heat: st.heat, nx: st.heatNx, nz: st.heatNz, res: st.heatRes,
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

    // Tabel per flow (juga tampilan tabel untuk chart throughput)
    const byFlow = FLOWS.map((f) => {
        const ts = st.tasks.filter((t) => t.flow === f);
        const avg = (key) => (ts.length ? ts.reduce((m, t) => m + t[key], 0) / ts.length : null);
        return `<tr><td><i style="background:${FLOW_COLOR[f]}"></i>${tr(`flow.${f}`)}</td><td>${ts.length}</td><td>${fmtMin(avg('dur'))}</td><td>${avg('dist') === null ? '-' : avg('dist').toFixed(1) + ' m'}</td><td>${avg('energy') === null ? '-' : avg('energy').toFixed(3) + ' kWh'}</td></tr>`;
    }).join('');
    $('rpTable').innerHTML = `<thead><tr><th>${tr('rp.flow')}</th><th>${tr('rp.count')}</th><th>${tr('rp.avgDur')}</th><th>${tr('rp.avgDist')}</th><th>${tr('rp.avgEnergy')}</th></tr></thead><tbody>${byFlow}</tbody>`;
    const lt = (label, q) => `<tr><td>${label}</td><td>${q.n}</td><td>${fmtMin(q.avg)}</td><td>${fmtMin(q.p90)}</td></tr>`;
    $('rpLead').innerHTML = `<thead><tr><th>${tr('rp.metric')}</th><th>n</th><th>${tr('rp.avg')}</th><th>p90</th></tr></thead><tbody>`
        + lt(tr('rp.d2s'), k.dockToStock) + lt(tr('rp.orderReady'), k.orderReady) + lt(tr('rp.dockWait'), k.dockWait) + lt(tr('rp.stgWait'), k.stgWait) + '</tbody>';
}

function download(name, text) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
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
        const rows = [['time', 'sim_s', 'soc_pct', 'in_pallets', 'stg_pallets', 'out_pallets', 'stock_pallets', 'inbound_waiting', 'picks_pending', 'staging_in_work', 'agv_state']];
        for (const p of st.samples) rows.push([clock(p.t), p.t.toFixed(0), p.soc.toFixed(2), p.inN, p.stgN, p.outN, p.stock, p.waitingIn, p.picks, p.stgWork || 0, p.state]);
        download('shift-timeseries.csv', rows.map((r) => r.join(',')).join('\n'));
    } else {
        const rows = [['time', 'sim_s', 'flow', 'task', 'duration_s', 'distance_m', 'energy_kwh']];
        for (const t of st.tasks) rows.push([clock(t.t), t.t.toFixed(0), t.flow, `"${t.label}"`, t.dur.toFixed(1), t.dist.toFixed(2), t.energy.toFixed(4)]);
        download('shift-tasks.csv', rows.map((r) => r.join(',')).join('\n'));
    }
}

export { shiftDuration };
