// Input keyboard. `keys` menyimpan tombol yang sedang ditekan (berdasarkan event.code).
import { setForkLevel } from './physics.js';
import { warn } from './hud.js';
import { tr } from './i18n.js';

export const keys = {};

const GAME_KEYS = new Set([
    'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF', 'Space',
    'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight',
]);

export function clearKeys() {
    for (const k in keys) keys[k] = false;
}

// getSim: fungsi yang mengembalikan state simulasi aktif (atau null).
// onManual: dipanggil saat tombol kemudi/garpu ditekan (untuk menjeda mode otomatis).
export function initInput({ getSim, onToggleCamera, onManual, onCycleUnit }) {
    window.addEventListener('keydown', (e) => {
        const S = getSim();
        if (!S || S.paused) return;
        if (e.target instanceof HTMLInputElement) return;    // sedang mengetik alamat
        const drive = GAME_KEYS.has(e.code) && !e.code.startsWith('Shift');
        if ((drive || /^Digit[1-9]$/.test(e.code)) && onManual) onManual();
        if (GAME_KEYS.has(e.code)) { keys[e.code] = true; e.preventDefault(); }
        if (e.code === 'KeyC' && !e.repeat) onToggleCamera();
        // [ / ] = AGV sebelumnya / berikutnya (armada)
        if ((e.code === 'BracketLeft' || e.code === 'BracketRight') && onCycleUnit) { onCycleUnit(e.code === 'BracketLeft' ? -1 : 1); e.preventDefault(); }
        const m = /^Digit([1-9])$/.exec(e.code);
        if (m && !setForkLevel(S, +m[1])) warn(tr('ph.maxLevel', { max: S.cfg.maxLevels }));
    });
    window.addEventListener('keyup', (e) => { keys[e.code] = false; });
    window.addEventListener('blur', clearKeys);
}
