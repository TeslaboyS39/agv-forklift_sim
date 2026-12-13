// Estimasi biaya & ROI (fungsi murni, tanpa DOM): menerjemahkan metrik shift (kWh, jam kerja, jumlah
// tugas) menjadi biaya per pemindahan palet, lalu membandingkannya dengan baseline forklift manual
// berawak yang menangani throughput yang sama.
//   AGV    = sewa/biaya operasional per AGV per shift + listrik (energi baterai / efisiensi charger)
//            + pengawasan armada (porsi FTE x jam x upah)
//   manual = operator yang dibutuhkan (ceil(tugas per jam / produktivitas operator)) x jam x upah
//            + biaya forklift manual per shift (sewa + energi/BBM) per operator
// Shift yang dihentikan lebih awal: biaya per shift diprorata dengan porsi durasi yang berjalan.

export const COST_FIELDS = ['currency', 'kwh', 'agvShift', 'wage', 'supervisor', 'manualRate', 'forkliftShift', 'shiftsMonth', 'setup'];

// Nilai awal mengikuti bahasa saat pertama dipakai (Rupiah untuk ID, dolar untuk EN); setelah itu tersimpan.
export function defaultCostCfg(lang) {
    return lang === 'id'
        ? { currency: 'Rp', kwh: 1500, agvShift: 1200000, wage: 40000, supervisor: 0.25, manualRate: 20, forkliftShift: 400000, shiftsMonth: 26, setup: 0 }
        : { currency: '$', kwh: 0.15, agvShift: 120, wage: 22, supervisor: 0.25, manualRate: 20, forkliftShift: 60, shiftsMonth: 26, setup: 0 };
}

// k = shiftKpis(S) (seluruh armada), dur = durasi shift terjadwal (s), nAgv = jumlah AGV, c = asumsi biaya,
// eff = efisiensi charger. Mengembalikan rincian biaya AGV vs manual, biaya per pemindahan, penghematan.
export function costEstimate(k, dur, nAgv, c, eff) {
    const H = k.elapsed / 3600;
    const frac = Math.min(1, k.elapsed / dur) || 1;
    const moves = k.done;
    const gridKwh = (k.batteryKwh || 0) / eff;
    const agv = { lease: nAgv * c.agvShift * frac, energy: gridKwh * c.kwh, supervision: c.supervisor * H * c.wage };
    agv.total = agv.lease + agv.energy + agv.supervision;
    const ops = Math.max(1, Math.ceil(k.perHour / Math.max(0.1, c.manualRate) - 1e-9));
    const manual = { labour: ops * H * c.wage, forklifts: ops * c.forkliftShift * frac };
    manual.total = manual.labour + manual.forklifts;
    const perMove = (x) => (moves ? x / moves : null);
    const saveShift = (manual.total - agv.total) / frac;   // per shift penuh
    const saveMonth = saveShift * c.shiftsMonth;
    return {
        H, frac, moves, gridKwh, ops, agv, manual,
        agvPerMove: perMove(agv.total), manualPerMove: perMove(manual.total),
        saveShift, saveMonth, saveYear: saveMonth * 12,
        savePct: manual.total ? (manual.total - agv.total) / manual.total : 0,
        payback: c.setup > 0 && saveMonth > 0 ? c.setup / saveMonth : null,   // bulan
    };
}
