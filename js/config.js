// Parameter simulasi: membaca form, validasi, dan dimensi turunan.
import { $, clamp } from './utils.js';
import { DECK_T, MAST_T, PALLET_MASS } from './constants.js';
import { computeLayout } from './layout.js';
import { tr } from './i18n.js';
import { chargerProblem } from './chargers.js';

// id input di form; label untuk pesan error ada di i18n.js sebagai 'f.<id>'
export const FIELDS = [
    'areaLength', 'areaWidth', 'pathWidth', 'boxGap', 'maxLevels', 'fillPercent',
    'agvLength', 'agvWidth', 'agvHeight', 'maxSpeed', 'agvMass', 'capacity', 'loadCenter',
    'paletteLength', 'paletteWidth', 'palletHeight', 'boxHeight', 'boxMassMin', 'boxMassMax',
    'battCapacity', 'battVoltage', 'battSoc', 'battSoh', 'chargePower', 'chargeAt', 'resumeAt',
];
const ZERO_OK = new Set(['boxGap', 'fillPercent', 'boxMassMin', 'battSoc', 'chargeAt']);

export function readConfig() {
    const c = {};
    for (const f of FIELDS) c[f] = parseFloat($(f).value);
    c.routeMode = $('routeMode').value === 'strict' ? 'strict' : 'shortcut';   // rute autopilot, lihat planner.js:blockStorage
    return c;
}

// Dimensi turunan AGV, garpu, palet, dan area yang dipakai fisika & model 3D.
export function deriveDims(c) {
    const L = c.agvLength, W = c.agvWidth, H = c.agvHeight;
    const wheelR = clamp(H * 0.12, 0.08, 0.2);
    const axleX = L / 2 - wheelR - 0.05;      // poros depan (penggerak, tidak berbelok)
    const rearX = -L / 2 + wheelR + 0.05;     // poros belakang (kemudi)
    const loadH = c.palletHeight + c.boxHeight;
    const tineW = clamp(c.paletteWidth * 0.12, 0.05, 0.15);
    return {
        L, W, H, wheelR, axleX, rearX, wheelbase: Math.max(0.3, axleX - rearX),
        mastH: Math.max(H * 1.2, 1.6),
        carriageH: clamp(H * 0.5, 0.5, 0.9),
        forkLen: c.paletteLength * 0.95,
        tineW,
        spread: Math.max(Math.min(c.paletteWidth * 0.5, W * 0.8), tineW * 2),
        pd: c.paletteLength, pw: c.paletteWidth, ph: c.palletHeight, bh: c.boxHeight, loadH,
        pocketTop: c.palletHeight - DECK_T,
        maxLift: (c.maxLevels - 1) * loadH + 0.35,
        AL: c.areaLength, AW: c.areaWidth,
    };
}

// Mengembalikan { errors, warnings, layout }. Menormalkan maxLevels & fillPercent di c.
export function validate(c) {
    const errors = [], warnings = [];
    for (const f of FIELDS) {
        const v = c[f];
        if (!isFinite(v) || v < 0 || (v === 0 && !ZERO_OK.has(f))) errors.push(tr(ZERO_OK.has(f) ? 'v.mustNum0' : 'v.mustPos', { f: tr(`f.${f}`) }));
    }
    if (errors.length) return { errors, warnings };
    c.maxLevels = Math.round(c.maxLevels);
    c.fillPercent = Math.min(100, c.fillPercent);
    if (c.maxLevels < 1 || c.maxLevels > 9) errors.push(tr('v.levels'));
    if (c.palletHeight < 0.1) errors.push(tr('v.palletH'));
    if (c.agvHeight < 0.4) errors.push(tr('v.agvH'));
    if (c.agvWidth + 0.2 > c.pathWidth) errors.push(tr('v.aisle'));
    const d = deriveDims(c);
    const totalLen = d.L + MAST_T + d.forkLen;
    if (c.areaWidth < totalLen + 0.6) errors.push(tr('v.areaW', { need: (totalLen + 0.6).toFixed(2) }));
    const layout = computeLayout(c);
    if (!layout.slots.length) errors.push(tr('v.noSlots'));
    const turnNeed = totalLen + 0.3;
    if (c.pathWidth < turnNeed) warnings.push(tr('v.turn', { need: turnNeed.toFixed(2) }));
    // Mode otomatis: AGV + muatan harus bisa berputar di jalan (diagonal footprint + ruang aman)
    const autoNeed = Math.hypot(d.L + MAST_T + c.paletteLength + 0.05, d.W) + 0.2;
    if (c.pathWidth >= turnNeed && c.pathWidth < autoNeed) warnings.push(tr('v.autoTurn', { need: autoNeed.toFixed(2) }));
    if (c.boxGap < 0.1) warnings.push(tr('v.gap'));
    if (d.W < c.paletteWidth * 0.5) warnings.push(tr('v.narrow'));

    // Massa & kapasitas
    if (c.boxMassMin > c.boxMassMax) errors.push(tr('v.massOrder'));
    const lc = c.paletteLength / 2;   // pusat beban palet saat garpu masuk penuh
    const capAtLc = c.capacity * Math.min(1, c.loadCenter / lc);
    if (lc > c.loadCenter) warnings.push(tr('v.lc', { lc: lc.toFixed(2), rated: c.loadCenter, cap: Math.round(capAtLc) }));
    const heaviest = PALLET_MASS + c.boxMassMax;
    if (heaviest > capAtLc) warnings.push(tr('v.heaviest', { kg: Math.round(heaviest), cap: Math.round(capAtLc) }));
    else if (c.maxLevels > 1 && heaviest * c.maxLevels > capAtLc) warnings.push(tr('v.stack', { n: c.maxLevels, kg: Math.round(heaviest * c.maxLevels), cap: Math.round(capAtLc) }));
    // Charging station (diatur di preview peta): harus menempel dinding di depan jalan, tidak bertumpuk
    (c.chargers || []).forEach((ch, i) => {
        const p = chargerProblem(ch, d, layout, c.chargers);
        if (p) errors.push(tr(p === 'overlap' ? 'v.chargerOverlap' : 'v.chargerAisle', { n: i + 1 }));
    });
    if (!(c.chargers || []).length) warnings.push(tr('v.noCharger'));

    // Baterai
    for (const f of ['battSoc', 'battSoh', 'chargeAt', 'resumeAt']) if (c[f] > 100) errors.push(tr('v.pct', { f: tr(`f.${f}`) }));
    if (c.battSoh < 50) errors.push(tr('v.soh'));
    if (c.resumeAt <= c.chargeAt) errors.push(tr('v.resume'));
    if (c.battSoc <= c.chargeAt) warnings.push(tr('v.socLow'));
    return { errors, warnings, layout };
}
