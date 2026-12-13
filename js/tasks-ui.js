// Panel "Tugas otomatis": input alamat asal/tujuan, antrian tugas, tombol mulai/jeda/batal,
// serta tombol "Jadikan asal/tujuan" untuk slot yang dipilih di peta / scene.
import { $, fmtDuration } from './utils.js';
import { addTask, removeTask, clearFinished, startAuto, pauseAuto, cancelJob, phaseText, retryTask, retryAllFailed, recoverUnit } from './autopilot.js';
import { forEachUnit } from './fleet.js';
import { tr } from './i18n.js';
import { stackAt, levelOf } from './address.js';
import { releaseStuck, MAX_TRIES } from './shift.js';

// status -> kelas tag; teksnya tr('st.<status>')
const STATUS = { wait: 'dim', run: 'info', hold: 'warn', done: 'ok', fail: 'err', cancel: 'warn' };

let listSig = '';
let filter = 'all';   // filter daftar: all | active | done | fail (perlu tindakan: gagal permanen + batal)
// Tugas shift yang gagal tapi masih akan dicoba ulang otomatis: dihitung "aktif", bukan "gagal".
const pending = (t) => t.status === 'fail' && t.shift && !t.shift.stuck;
const FILTERS = {
    all: () => true,
    active: (t) => ['wait', 'run', 'hold'].includes(t.status) || pending(t),
    done: (t) => t.status === 'done',
    fail: (t) => (t.status === 'fail' && !pending(t)) || t.status === 'cancel',
};
const canRetry = (t) => (t.status === 'fail' || t.status === 'cancel') && (!t.shift || t.shift.stuck);
const retryOne = (S, t) => (t.shift ? releaseStuck(S, t) : retryTask(S, t.id));
const p2 = (n) => String(Math.floor(n)).padStart(2, '0');
const clock = (t) => `T+${p2(t / 3600)}:${p2((t / 60) % 60)}`;

export function initTaskUi({ getSim, notify, onRecover }) {
    const from = $('taskFrom'), to = $('taskTo');
    const add = () => {
        const S = getSim();
        if (!S) return;
        const r = addTask(S, from.value, to.value);
        $('taskMsg').textContent = r.error || '';
        if (r.error) return;
        from.value = '';
        to.value = '';
        from.focus();
        updateTaskUi(S);
    };
    for (const el of [from, to]) el.addEventListener('input', () => { el.value = el.value.toUpperCase(); });
    from.addEventListener('keydown', (e) => { if (e.key === 'Enter') to.focus(); });
    to.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    $('btnAddTask').addEventListener('click', add);

    $('btnAuto').addEventListener('click', () => {
        const S = getSim();
        if (!S) return;
        // Armada: tombol ini menjalankan / menjeda semua AGV sekaligus
        if (S.auto.running) forEachUnit(S, () => pauseAuto(S));
        else {
            let ok = false;
            forEachUnit(S, () => { ok = startAuto(S) || ok; });
            if (!ok) notify(tr('task.queueEmpty'));
        }
        updateTaskUi(S);
    });
    $('btnCancelTask').addEventListener('click', () => {
        const S = getSim();
        if (S && (S.auto.job || S.auto.charge)) { cancelJob(S); updateTaskUi(S); }
    });
    // Mode rute bisa diganti kapan saja; berlaku mulai perencanaan rute berikutnya.
    $('routeSeg').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-route]');
        const S = getSim();
        if (!b || !S) return;
        S.cfg.routeMode = b.dataset.route;
        $('routeMode').value = b.dataset.route;   // form parameter ikut sinkron
        updateTaskUi(S);
    });
    $('btnClearTasks').addEventListener('click', () => {
        const S = getSim();
        if (S) { clearFinished(S); updateTaskUi(S); }
    });
    $('taskList').addEventListener('click', (e) => {
        const S = getSim();
        if (!S) return;
        const r = e.target.closest('button[data-retry]');
        if (r) { const t = S.auto.queue.find((x) => x.id === +r.dataset.retry); if (t) retryOne(S, t); updateTaskUi(S); return; }
        const b = e.target.closest('button[data-id]');
        if (b) { removeTask(S, +b.dataset.id); updateTaskUi(S); }
    });
    $('taskFilter').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-f]');
        const S = getSim();
        if (!b) return;
        filter = b.dataset.f;
        listSig = '';
        if (S) updateTaskUi(S);
    });
    $('btnRetryFailed').addEventListener('click', () => {
        const S = getSim();
        if (!S) return;
        const stuck = S.auto.queue.filter((t) => t.shift && canRetry(t));
        const n = retryAllFailed(S) + stuck.filter((t) => releaseStuck(S, t)).length;
        notify(tr(n ? 'task.retried' : 'task.noRetry', { n }), n ? 'info' : undefined);
        updateTaskUi(S);
    });
    // Pulihkan AGV terpilih yang macet: lepas dari kontak, tugas kembali ke antrian, lalu lanjut otomatis
    $('btnRecover').addEventListener('click', () => {
        const S = getSim();
        if (!S) return;
        recoverUnit(S);
        notify(tr('task.recoveredNote', { n: S.unit ? S.unit.id : 1 }), 'info');
        if (onRecover) onRecover();
        updateTaskUi(S);
    });

    // Slot terpilih -> isi kolom asal (palet teratas) / tujuan
    $('btnSetFrom').addEventListener('click', () => {
        const S = getSim();
        if (!S || !S.selected) return;
        const st = stackAt(S, S.selected);
        from.value = st.length ? `${S.selected.id}-${levelOf(S, st[st.length - 1].bottom, S.selected)}` : S.selected.id;
    });
    $('btnSetTo').addEventListener('click', () => {
        const S = getSim();
        if (S && S.selected) to.value = S.selected.id;
    });
}

// Dipanggil berkala (tick HUD). Daftar hanya digambar ulang bila isinya berubah,
// supaya klik pada tombol hapus tidak hilang.
// Durasi & jarak tugas (null bila tugas belum pernah berjalan).
const metrics = (t) => (t.elapsed === undefined ? null
    : `&#9201; ${fmtDuration(t.elapsed)} &middot; ${t.dist.toFixed(1)} m &middot; ${(t.energy || 0).toFixed(3)} kWh${t.mode ? ` &middot; ${tr(`route.${t.mode}`)}` : ''}`);

// Bila tugas selesai memakai lebih dari satu mode rute: rata-rata per mode untuk perbandingan.
function byMode(done) {
    const groups = new Map();
    for (const t of done) {
        if (!t.mode || t.mode === 'mixed') continue;
        const g = groups.get(t.mode) || { n: 0, time: 0, dist: 0 };
        g.n++; g.time += t.elapsed; g.dist += t.dist;
        groups.set(t.mode, g);
    }
    if (groups.size < 2) return '';
    return [...groups].map(([mode, g]) => `<span class="by-mode">${tr('task.byMode', {
        mode: tr(`route.${mode}`), n: g.n, avg: fmtDuration(g.time / g.n), dist: (g.dist / g.n).toFixed(1),
    })}</span>`).join('');
}

export function updateTaskUi(S) {
    const A = S.auto, J = A.job;
    // Metrik tugas yang sedang berjalan diperbarui di tempat (lihat bawah), bukan lewat sig.
    const sig = filter + JSON.stringify(A.queue.map((t) => [t.id, t.label, t.agv, t.status, t.msg, t.shift && t.shift.stuck, t.status === 'run' || metrics(t)]));
    if (sig !== listSig) {
        listSig = sig;
        // jumlah per filter (label tombol)
        for (const b of $('taskFilter').children) {
            const f = b.dataset.f;
            b.classList.toggle('on', f === filter);
            b.innerHTML = `${tr(`task.f.${f}`)}<b>${A.queue.filter(FILTERS[f]).length}</b>`;
        }
        const list = A.queue.filter(FILTERS[filter]);
        // aktif dulu (urutan antrian), lalu yang sudah selesai terbaru di atas: tidak perlu menggulir jauh
        const open = list.filter(FILTERS.active), fin = list.filter((t) => !FILTERS.active(t)).reverse();
        $('taskList').innerHTML = list.length
            ? [...open, ...fin].map((t) => {
                const pend = pending(t);
                const cls = pend ? 'warn' : STATUS[t.status], txt = tr(pend ? 'st.retry' : `st.${t.status}`);
                const m = t.status === 'run' ? '' : metrics(t);
                const sh = t.shift, att = sh && sh.attempt > 1 && t.status !== 'fail' ? ` <small class="agv-tag">${tr('task.attempt', { n: sh.attempt, max: MAX_TRIES })}</small>` : '';
                // keterangan gagal shift: kapan dicoba lagi, atau sudah menyerah (perlu tombol ulangi)
                const note = sh && t.status === 'fail'
                    ? (sh.stuck ? tr('task.stuckNote', { max: MAX_TRIES }) : tr('task.retryAt', { n: sh.attempt || 1, max: MAX_TRIES, at: clock(sh.retryAt || S.time) }))
                    : '';
                return `<li class="task${sh && sh.stuck && t.status === 'fail' ? ' stuck' : ''}"><span class="tid">#${t.id}</span><span class="tl">${t.label}${t.agv && S.fleet && S.fleet.length > 1 ? ` <small class="agv-tag">AGV ${t.agv}</small>` : ''}${att}</span>`
                    + `<span class="tag ${cls}">${txt}</span>`
                    + (t.status === 'run' || t.status === 'hold' ? '<span></span>'
                        : `<span class="acts">${canRetry(t) ? `<button class="rt" data-retry="${t.id}" title="${tr('task.retry')}">&#8635;</button>` : ''}<button class="x" data-id="${t.id}" title="${tr('task.remove')}">&times;</button></span>`)
                    + (t.status === 'run' || m ? `<div class="tmeta" data-meta="${t.id}">${m || ''}</div>` : '')
                    + (t.msg ? `<div class="tmsg${pend ? ' pend' : ''}">${t.msg}${note ? ` · ${note}` : ''}</div>` : '') + '</li>';
            }).join('')
            : `<li class="hint">${tr(A.queue.length ? 'task.emptyFilter' : 'task.empty')}</li>`;
        $('btnRetryFailed').disabled = !A.queue.some(canRetry);
    }
    if (J && J.task.elapsed !== undefined) {
        const el = $('taskList').querySelector(`[data-meta="${J.task.id}"]`);
        if (el) el.innerHTML = metrics(J.task);
    }

    // Ringkasan: jumlah selesai, total & rata-rata durasi, total jarak
    const done = A.queue.filter((t) => t.status === 'done');
    const total = done.reduce((s, t) => s + t.elapsed, 0), dist = done.reduce((s, t) => s + t.dist, 0);
    $('taskStats').innerHTML = done.length
        ? tr('task.stats', { done: done.length, total: A.queue.length, time: fmtDuration(total), avg: fmtDuration(total / done.length), dist: dist.toFixed(1) })
          + byMode(done)
        : '';

    const tag = $('autoTag');
    const C = A.charge;
    if (C && A.running) { tag.textContent = tr('mode.charge'); tag.className = 'tag ok'; }
    else if (A.running) { tag.textContent = tr('mode.auto'); tag.className = 'tag info'; }
    else if (J || C) { tag.textContent = tr('mode.paused'); tag.className = 'tag warn'; }
    else { tag.textContent = tr('mode.manual'); tag.className = 'tag dim'; }

    $('autoPhase').innerHTML = C
        ? `<span class="${A.running ? 'run' : ''}">${A.running ? '&#9654;' : '&#10073;&#10073;'}</span> ${tr(`chg.${C.phase}`, { n: C.c.id })}`
          + (A.held ? ` &middot; ${tr('task.held', { label: A.held.task.label })}` : '')
        : J
        ? `<span class="${A.running ? 'run' : ''}">${A.running ? '&#9654;' : '&#10073;&#10073;'}</span> ${phaseText(A.evade ? 'go-evade' : J.phase)}`
          + `${J.sub === 'back' ? tr('task.realign') : ''} &middot; <b>${J.task.label}</b>`
        : '';
    const waiting = A.queue.some((t) => t.status === 'wait');
    const btn = $('btnAuto');
    btn.textContent = tr(A.running ? 'task.pause' : J || C ? 'task.resume' : 'task.start');
    btn.disabled = !A.running && !J && !C && !A.held && !waiting;
    $('btnCancelTask').disabled = !J && !C;
    $('btnRecover').disabled = !J && !C && !A.clearOut && !S.carried.length;

    for (const b of $('routeSeg').children) b.classList.toggle('on', b.dataset.route === S.cfg.routeMode);
    $('slotActions').style.display = S.selected ? 'flex' : 'none';
}

export function resetTaskUi() { listSig = ''; }
