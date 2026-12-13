// Model baterai AGV (fungsi murni, tanpa Three.js / DOM). Dipanggil tiap langkah fisika setelah step().
//
// Daya keluar (W) = aux + traksi + angkat:
//   traksi = |v| * (m g Crr + m * max(0, percepatan searah gerak)) / eta_drive   (tanpa regen saat rem)
//   angkat = (muatan + carriage) g * v_naik / eta_hidrolik                         (turun = tanpa daya)
//   aux    = kontroler, LiDAR, lampu (konstan)
// Mengecas: AGV diam di posisi parkir charger. Daya cas mengikuti profil CC-CV sederhana: penuh sampai
// SOC 80%, lalu turun linier sampai 20% daya pada SOC 100%. Efisiensi cas diterapkan pada energi masuk.
// Kapasitas pakai = kapasitas nominal x SOH. SOH turun perlahan per siklus penuh ekuivalen (EFC).
// Perlindungan BMS: di bawah LIMP_SOC kecepatan & angkat dibatasi, di 0% AGV tidak bisa berjalan/mengangkat.
import { G } from './constants.js';
import { angleDiffMod } from './geometry.js';
import { chargerTaken } from './fleet.js';

export const AUX_W = 250;              // W, beban listrik konstan
export const CRR = 0.015;              // koefisien hambatan gulir (roda poliuretan di beton)
export const ETA_DRIVE = 0.85;
export const ETA_LIFT = 0.6;
export const ETA_CHARGE = 0.93;
export const CARRIAGE_MASS = 150;      // kg, carriage + garpu + mast dalam yang ikut terangkat
export const TAPER_FROM = 80;          // %, awal fase CV (daya cas mulai turun)
export const SOH_FADE_PER_EFC = 0.0067;// % SOH per siklus penuh ekuivalen (~3000 siklus -> -20%)
export const LIMP_SOC = 5;             // %, di bawah ini mode limp
export const LIMP_FACTOR = 0.3;

// Toleransi "terhubung ke charger": posisi & arah relatif pose parkir (kontak cas di satu sisi AGV).
export const DOCK_TOL = { lat: 0.15, along: 0.6, yaw: 8 * Math.PI / 180 };

export function createBattery(cfg, forkY = 0) {
    return {
        capKwh: cfg.battCapacity, soh: cfg.battSoh, soc: cfg.battSoc, volt: cfg.battVoltage,
        drawW: AUX_W, chargeW: 0, netW: 0, charging: false, charger: null,
        dischargedKwh: 0, chargedKwh: 0, efc: 0, chargeTime: 0,
        avgW: 1500,                    // rata-rata bergerak daya keluar (estimasi sisa waktu)
        speedFactor: 1, liftFactor: 1,
        prevV: 0, prevFork: forkY,
    };
}

export const usableKwh = (B) => B.capKwh * B.soh / 100;

// Charger tempat AGV sedang parkir (dalam toleransi), atau null.
export function chargerAt(S, p = S.agv) {
    for (const c of S.chargers || []) {
        const q = c.park;
        const dx = p.x - q.x, dz = p.z - q.z;
        const along = dx * Math.cos(q.yaw) - dz * Math.sin(q.yaw);
        const lat = dx * Math.sin(q.yaw) + dz * Math.cos(q.yaw);
        if (Math.abs(lat) <= DOCK_TOL.lat && Math.abs(along) <= DOCK_TOL.along && angleDiffMod(p.yaw, q.yaw, 2 * Math.PI) <= DOCK_TOL.yaw) return c;
    }
    return null;
}

export function tickBattery(S, dt) {
    const B = S.batt;
    if (!B) return;
    const a = S.agv, cfg = S.cfg;
    const m = cfg.agvMass + S.loadMass;
    const speed = Math.abs(a.v), accMot = (speed - Math.abs(B.prevV)) / dt;
    const trac = speed * (m * G * CRR + m * Math.max(0, accMot)) / ETA_DRIVE;
    const vy = (a.forkY - B.prevFork) / dt;
    const lift = vy > 0 ? (S.loadMass + CARRIAGE_MASS) * G * vy / ETA_LIFT : 0;
    B.prevV = a.v;
    B.prevFork = a.forkY;
    B.drawW = AUX_W + trac + lift;

    const usable = usableKwh(B);
    B.charger = speed < 0.01 ? chargerAt(S) : null;
    B.charging = Boolean(B.charger) && B.soc < 100;
    const taper = B.soc <= TAPER_FROM ? 1 : 1 - 0.8 * (B.soc - TAPER_FROM) / (100 - TAPER_FROM);
    B.chargeW = B.charging ? cfg.chargePower * 1000 * taper * ETA_CHARGE : 0;
    B.netW = B.chargeW - B.drawW;

    const dKwh = B.netW * dt / 3.6e6;
    if (dKwh < 0) {
        B.dischargedKwh -= dKwh;
        const dEfc = -dKwh / Math.max(1e-6, usable);
        B.efc += dEfc;
        B.soh = Math.max(50, B.soh - SOH_FADE_PER_EFC * dEfc);
    } else B.chargedKwh += dKwh;
    if (B.charging) B.chargeTime += dt;
    B.soc = Math.min(100, Math.max(0, B.soc + dKwh / Math.max(1e-6, usable) * 100));
    B.avgW += (B.drawW - B.avgW) * Math.min(1, dt / 60);

    B.speedFactor = B.liftFactor = B.soc <= 0 ? 0 : B.soc < LIMP_SOC ? LIMP_FACTOR : 1;
}

// Estimasi: sisa waktu kerja (s) pada daya rata-rata, atau waktu sampai penuh saat mengecas.
export function batteryEta(B) {
    const usable = usableKwh(B) * 3.6e6;
    if (B.charging && B.netW > 1) return { kind: 'full', s: (100 - B.soc) / 100 * usable / B.netW };
    return { kind: 'run', s: B.soc / 100 * usable / Math.max(AUX_W, B.avgW) };
}

// Charger terdekat (jarak lurus) dari AGV.
export function nearestCharger(S) {
    let best = null, bd = Infinity;
    for (const c of S.chargers || []) {
        if (chargerTaken(S, c)) continue;   // dipakai / dituju AGV lain
        const dd = Math.hypot(c.park.x - S.agv.x, c.park.z - S.agv.z);
        if (dd < bd) { bd = dd; best = c; }
    }
    return best;
}

