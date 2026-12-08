// Panel "Tugas otomatis": input alamat asal/tujuan, antrian tugas, tombol mulai/jeda/batal,
// serta tombol "Jadikan asal/tujuan" untuk slot yang dipilih di peta / scene.
import { $ } from './utils.js';
import { addTask, removeTask, clearFinished, startAuto, pauseAuto, cancelJob, PHASE_TEXT } from './autopilot.js';
import { stackAt, levelOf } from './address.js';

const STATUS = {
    wait: ['Menunggu', 'dim'],
    run: ['Berjalan', 'info'],
    done: ['Selesai', 'ok'],
    fail: ['Gagal', 'err'],
    cancel: ['Batal', 'warn'],
};

let listSig = '';

export function initTaskUi({ getSim, notify }) {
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
        if (S.auto.running) pauseAuto(S);
        else if (!startAuto(S)) notify('Antrian kosong: tambahkan tugas dulu.');
        updateTaskUi(S);
    });
    $('btnCancelTask').addEventListener('click', () => {
        const S = getSim();
        if (S && S.auto.job) { cancelJob(S); updateTaskUi(S); }
    });
    $('btnClearTasks').addEventListener('click', () => {
        const S = getSim();
        if (S) { clearFinished(S); updateTaskUi(S); }
    });
    $('taskList').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-id]');
        const S = getSim();
        if (b && S) { removeTask(S, +b.dataset.id); updateTaskUi(S); }
    });

    // Slot terpilih -> isi kolom asal (palet teratas) / tujuan
    $('btnSetFrom').addEventListener('click', () => {
        const S = getSim();
        if (!S || !S.selected) return;
        const st = stackAt(S, S.selected);
        from.value = st.length ? `${S.selected.id}-${levelOf(S, st[st.length - 1].bottom)}` : S.selected.id;
    });
    $('btnSetTo').addEventListener('click', () => {
        const S = getSim();
        if (S && S.selected) to.value = S.selected.id;
    });
}

// Dipanggil berkala (tick HUD). Daftar hanya digambar ulang bila isinya berubah,
// supaya klik pada tombol hapus tidak hilang.
export function updateTaskUi(S) {
    const A = S.auto, J = A.job;
    const sig = JSON.stringify(A.queue.map((t) => [t.id, t.label, t.status, t.msg]));
    if (sig !== listSig) {
        listSig = sig;
        $('taskList').innerHTML = A.queue.length
            ? A.queue.map((t) => {
                const [txt, cls] = STATUS[t.status];
                return `<li class="task"><span class="tid">#${t.id}</span><span class="tl">${t.label}</span>`
                    + `<span class="tag ${cls}">${txt}</span>`
                    + (t.status === 'run' ? '<span></span>' : `<button class="x" data-id="${t.id}" title="Hapus">&times;</button>`)
                    + (t.msg ? `<div class="tmsg">${t.msg}</div>` : '') + '</li>';
            }).join('')
            : '<li class="hint">Belum ada tugas. Contoh: dari <b>A-05-2</b> ke <b>C-10</b>.</li>';
    }

    const tag = $('autoTag');
    if (A.running) { tag.textContent = 'Otomatis'; tag.className = 'tag info'; }
    else if (J) { tag.textContent = 'Dijeda'; tag.className = 'tag warn'; }
    else { tag.textContent = 'Manual'; tag.className = 'tag dim'; }

    $('autoPhase').innerHTML = J
        ? `<span class="${A.running ? 'run' : ''}">${A.running ? '&#9654;' : '&#10073;&#10073;'}</span> ${PHASE_TEXT[J.phase] || J.phase}`
          + `${J.sub === 'back' ? ' (meluruskan)' : ''} &middot; <b>${J.task.label}</b>`
        : '';
    const waiting = A.queue.some((t) => t.status === 'wait');
    const btn = $('btnAuto');
    btn.textContent = A.running ? 'Jeda' : J ? 'Lanjutkan' : 'Mulai otomatis';
    btn.disabled = !A.running && !J && !waiting;
    $('btnCancelTask').disabled = !J;

    $('slotActions').style.display = S.selected ? 'flex' : 'none';
}

export function resetTaskUi() { listSig = ''; }
