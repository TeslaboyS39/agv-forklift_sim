// Ekspor / impor setup lengkap sebagai file JSON, supaya parameter yang disusun lama tidak hilang saat
// cache/cookies browser dibersihkan: semua field form, keadaan preview (charger, zona, baris rak, jalan,
// no-go), parameter simulasi shift, asumsi biaya (ROI), dan nama proyek. Data yang sama dipakai
// daftar proyek terakhir di halaman awal (projects.js / welcome.js).
import { $ } from './utils.js';
import { tr } from './i18n.js';
import { FIELDS } from './config.js';
import { getPreviewState, setPreviewState } from './preview.js';

const FORMAT = 'agv-forklift-sim/setup';   // id format lama dipertahankan agar file ekspor lama tetap bisa diimpor
const VERSION = 1;
const SELECTS = ['routeMode', 'palletType', 'palletRunners', 'storageFormat'];
const SHIFT_KEY = 'agvSim.shift';
const COST_KEY = 'agvSim.cost';
let hooks = null;

// Nilai bawaan form (dari markup) untuk "proyek baru" dan template.
const DEFAULTS = {};
export function captureDefaults() {
    for (const f of [...FIELDS, ...SELECTS]) DEFAULTS[f] = $(f).value;
}

export function collect(name = '') {
    const form = {};
    for (const f of [...FIELDS, ...SELECTS]) form[f] = $(f).value;
    return {
        format: FORMAT, version: VERSION, saved: new Date().toISOString(), name,
        form,
        preview: getPreviewState(),
        shift: JSON.parse(localStorage.getItem(SHIFT_KEY) || 'null'),
        cost: JSON.parse(localStorage.getItem(COST_KEY) || 'null'),
    };
}

// Terapkan data setup ke form + preview (+ shift & biaya bila ada). false = bukan data setup.
// base = 'defaults': field yang tidak ada diisi nilai bawaan (template / proyek baru).
export function applyData(data, base = null) {
    if (!data || (data.format && data.format !== FORMAT) || !data.form) return false;
    for (const f of [...FIELDS, ...SELECTS]) {
        const v = data.form[f] !== undefined ? data.form[f] : base === 'defaults' ? DEFAULTS[f] : undefined;
        if (v !== undefined && $(f)) $(f).value = v;
    }
    if (data.shift) { localStorage.setItem(SHIFT_KEY, JSON.stringify(data.shift)); hooks.onShiftLoaded(data.shift); }
    if (data.cost) hooks.onCostLoaded(data.cost);
    setPreviewState(data.preview || {});   // juga menggambar ulang preview; bisa di-undo
    return true;
}

// Baca file JSON setup; mengembalikan data atau null.
export async function readSetupFile(file) {
    try {
        const data = JSON.parse(await file.text());
        return data && data.format === FORMAT && data.form ? data : null;
    } catch { return null; }
}

export function initScenario(opts) {
    hooks = opts;   // { notify, onShiftLoaded, onCostLoaded, getName, onImported }
    captureDefaults();
    $('btnExport').addEventListener('click', () => {
        const data = collect(opts.getName());
        const a = document.createElement('a');
        const stamp = data.saved.slice(0, 16).replace(/[:T]/g, '-');
        const slug = (data.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'forkcast';
        a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
        a.download = `${slug}-setup-${stamp}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        opts.notify(tr('sc.exported'));
    });
    $('btnImport').addEventListener('click', () => $('importFile').click());
    $('importFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        const data = await readSetupFile(file);
        if (!data || !applyData(data)) { opts.notify(tr('sc.badFile')); return; }
        if (opts.onImported) opts.onImported(data, file.name);
        opts.notify(tr('sc.imported', { name: file.name }));
    });
}
