// Helper umum yang dipakai lintas modul.

export const $ = (id) => document.getElementById(id);

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Mendekatkan v ke t dengan langkah maksimum dv (tanpa melewati t).
export const approach = (v, t, dv) => (v > t ? Math.max(t, v - dv) : Math.min(t, v + dv));

export const DEG = 180 / Math.PI;

// Durasi dalam detik -> "45.2 s", "3m 07s", "1h 02m" (satuan netral bahasa).
export function fmtDuration(sec) {
    if (sec < 60) return `${sec.toFixed(1)} s`;
    const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    const pad = (n) => String(n).padStart(2, '0');
    return h ? `${h}h ${pad(m)}m` : `${m}m ${pad(s % 60)}s`;
}
