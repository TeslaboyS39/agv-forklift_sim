// Ekspor / impor setup lengkap sebagai file JSON, supaya parameter yang disusun lama tidak hilang saat
// cache/cookies browser dibersihkan: semua field form, keadaan preview (charger, zona, baris rak, jalan,
// no-go) dan parameter simulasi shift.
import { $ } from './utils.js';
import { tr } from './i18n.js';
import { FIELDS } from './config.js';
import { getPreviewState, setPreviewState } from './preview.js';

const FORMAT = 'agv-forklift-sim/setup';
const VERSION = 1;
const SELECTS = ['routeMode', 'palletType', 'palletRunners', 'storageFormat'];
const SHIFT_KEY = 'agvSim.shift';

function collect() {
    const form = {};
    for (const f of [...FIELDS, ...SELECTS]) form[f] = $(f).value;
    return {
        format: FORMAT, version: VERSION, saved: new Date().toISOString(),
        form,
        preview: getPreviewState(),
        shift: JSON.parse(localStorage.getItem(SHIFT_KEY) || 'null'),
    };
}

export function initScenario({ notify, onShiftLoaded }) {
    $('btnExport').addEventListener('click', () => {
        const data = collect();
        const a = document.createElement('a');
        const stamp = data.saved.slice(0, 16).replace(/[:T]/g, '-');
        a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        a.download = `agv-setup-${stamp}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        notify(tr('sc.exported'));
    });
    $('btnImport').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        let data;
        try { data = JSON.parse(await file.text()); } catch { notify(tr('sc.badFile')); return; }
        if (!data || data.format !== FORMAT || !data.form) { notify(tr('sc.badFile')); return; }
        // Hanya field yang dikenal; nilai lain diabaikan
        for (const f of [...FIELDS, ...SELECTS]) if (data.form[f] !== undefined && $(f)) $(f).value = data.form[f];
        if (data.shift) { localStorage.setItem(SHIFT_KEY, JSON.stringify(data.shift)); onShiftLoaded(data.shift); }
        setPreviewState(data.preview || {});   // juga menggambar ulang preview; bisa di-undo
        notify(tr('sc.imported', { name: file.name }));
    });
}
