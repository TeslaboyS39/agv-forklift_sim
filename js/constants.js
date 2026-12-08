// Konstanta fisika dan geometri simulasi (satuan SI: m, s, rad).
import { DEG } from './utils.js';

export const TINE_T = 0.04;               // tebal garpu
export const DECK_T = 0.03;               // tebal dek atas palet
export const MAST_T = 0.12;               // tebal mast + carriage di depan bodi
export const ALIGN_TOL = 10 / DEG;        // toleransi sudut garpu vs palet
export const MIN_INSERT = 0.6;            // garpu harus masuk >= 60% panjang palet

export const ACCEL = 0.8;                 // m/s^2
export const BRAKE = 2.5;                 // m/s^2
export const ROLL_DECEL = 0.6;            // m/s^2, perlambatan saat gas dilepas
export const MAX_STEER = 1.0;             // rad
export const STEER_RATE = 1.6;            // rad/s
export const STEER_RETURN = 2.4;          // rad/s, kemudi kembali ke tengah
export const LIFT_SPEED = 0.3;            // m/s
export const PRECISION = 0.3;             // faktor kecepatan mode presisi (Shift)

export const PALLET_MASS = 25;           // kg, palet kayu kosong
export const DERATE_FROM = 3.0;           // m, di atas tinggi ini kapasitas mulai turun
export const DERATE_PER_M = 0.05;         // penurunan kapasitas per meter di atas DERATE_FROM
export const LIFT_LOADED_DROP = 0.35;     // kecepatan angkat turun s.d. 35% pada beban penuh

export const G = 9.81;
export const EPS = 1e-4;
export const DT = 1 / 120;                // langkah fisika tetap
