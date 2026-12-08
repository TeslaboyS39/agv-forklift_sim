// Helper umum yang dipakai lintas modul.

export const $ = (id) => document.getElementById(id);

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Mendekatkan v ke t dengan langkah maksimum dv (tanpa melewati t).
export const approach = (v, t, dv) => (v > t ? Math.max(t, v - dv) : Math.min(t, v + dv));

export const DEG = 180 / Math.PI;
