// Proyek: daftar "terakhir dibuka" (tersimpan di localStorage browser) dan template bawaan untuk halaman awal.
// Isi proyek = data setup yang sama dengan file ekspor JSON (scenario.js), plus nama, thumbnail, dan
// ringkasan KPI run shift terakhir. Tidak ada server: semua tetap di browser pengguna.

const KEY = 'forkcast.recent';
const MAX_RECENT = 8;

export function listRecent() {
    try { return JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { return []; }
}

function store(list) {
    // localStorage penuh (thumbnail): buang proyek tertua lalu coba lagi
    for (let n = list.length; n > 0; n--) {
        try { localStorage.setItem(KEY, JSON.stringify(list.slice(0, n))); return; } catch { /* coba lebih sedikit */ }
    }
}

// Simpan / perbarui proyek (paling baru di atas). p = { id, name, data, thumb?, kpi? }
export function saveRecent(p) {
    const list = listRecent();
    const old = list.find((q) => q.id === p.id) || {};
    const next = { ...old, ...p, updated: new Date().toISOString() };
    store([next, ...list.filter((q) => q.id !== p.id)].slice(0, MAX_RECENT));
}

export function patchRecent(id, patch) {
    const list = listRecent();
    const p = list.find((q) => q.id === id);
    if (!p) return;
    Object.assign(p, patch);
    store(list);
}

export function removeRecent(id) {
    store(listRecent().filter((q) => q.id !== id));
}

export const newId = () => `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;

// Thumbnail kecil dari kanvas preview layout (JPEG supaya hemat tempat).
export function thumbOf(canvas, w = 240) {
    if (!canvas || !canvas.width) return null;
    const h = Math.round(w * canvas.height / canvas.width);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.fillStyle = '#0f1215';
    g.fillRect(0, 0, w, h);
    g.drawImage(canvas, 0, 0, w, h);
    try { return c.toDataURL('image/jpeg', 0.75); } catch { return null; }
}

// Template bawaan: nilai form yang berbeda dari bawaan + keadaan preview (null = zona & charger bawaan).
// Semua sudah lolos validate() (lihat CLAUDE.md: uji headless).
export const TEMPLATES = [
    { id: 'starter', form: {}, preview: {} },
    {
        id: 'fleet',
        form: { areaLength: 40, areaWidth: 26, agvCount: 2, routeMode: 'strict' },
        preview: { chargers: [{ wall: 'W', t: 0 }, { wall: 'E', t: 0 }] },
        shift: { inQty: 4, orderQty: 4 },
    },
    {
        id: 'rack',
        form: { areaLength: 36, areaWidth: 24, agvCount: 2, storageFormat: 'hybrid', maxLevels: 4, fillPercent: 45 },
        preview: { chargers: [{ wall: 'W', t: 0 }, { wall: 'E', t: 0 }], rackRows: ['C', 'D', 'E'] },
    },
];
