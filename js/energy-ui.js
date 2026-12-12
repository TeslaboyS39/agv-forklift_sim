// UI baterai: chip di bar atas, KPI di inspector, dan pane "Energi" (detail, kebijakan cas live, total sesi).
import { $, fmtDuration } from './utils.js';
import { usableKwh, batteryEta } from './battery.js';
import { requestCharge } from './autopilot.js';
import { tr } from './i18n.js';

const socColor = (S, soc) => (soc < Math.max(5, S.cfg.chargeAt * 0.5) ? 'var(--err)' : soc < S.cfg.chargeAt ? 'var(--warn)' : 'var(--ok)');
const fmtW = (w) => (Math.abs(w) >= 1000 ? `${(w / 1000).toFixed(2)} kW` : `${Math.round(w)} W`);

export function initEnergyUi({ getSim, notify, onChange }) {
    $('btnCharge').addEventListener('click', () => {
        const S = getSim();
        if (!S) return;
        const err = requestCharge(S);
        if (err) notify(err);
        onChange();
    });
    // Ambang cas bisa diubah saat simulasi berjalan (form parameter ikut sinkron)
    const policy = () => {
        const S = getSim();
        if (!S) return;
        const at = parseFloat($('liveChargeAt').value), resume = parseFloat($('liveResumeAt').value);
        const bad = !(at >= 0 && at < 100 && resume > at && resume <= 100);
        $('enPolicyMsg').textContent = bad ? tr('v.resume') : '';
        if (bad) return;
        S.cfg.chargeAt = at;
        S.cfg.resumeAt = resume;
        $('chargeAt').value = at;
        $('resumeAt').value = resume;
        S.auto.warnedLow = false;
    };
    $('liveChargeAt').addEventListener('change', policy);
    $('liveResumeAt').addEventListener('change', policy);
}

// Isi ulang kolom kebijakan dari cfg (saat simulasi baru dibangun).
export function resetEnergyUi(S) {
    $('liveChargeAt').value = S.cfg.chargeAt;
    $('liveResumeAt').value = S.cfg.resumeAt;
    $('enPolicyMsg').textContent = '';
}

export function updateEnergyUi(S) {
    const B = S.batt, A = S.auto;
    const soc = B.soc, col = socColor(S, soc);

    // Bar atas
    $('topBattText').textContent = `${soc.toFixed(0)}%`;
    $('topBattFill').style.width = `${soc}%`;
    $('topBattFill').style.background = col;
    $('topBatt').classList.toggle('charging', B.charging);

    // Inspector
    $('hSoc').innerHTML = `${soc.toFixed(1)}<small>%</small>`;
    $('hSocBar').style.width = `${soc}%`;
    $('hSocBar').style.background = col;
    $('hPower').textContent = B.charging ? `+${fmtW(B.netW)}` : fmtW(B.drawW);

    // Pane Energi
    const tag = $('enTag');
    if (B.charging) { tag.textContent = tr('bt.charging'); tag.className = 'tag ok'; }
    else if (soc <= 0) { tag.textContent = tr('bt.emptyTag'); tag.className = 'tag err'; }
    else if (B.speedFactor < 1) { tag.textContent = tr('bt.limp'); tag.className = 'tag err'; }
    else if (soc < S.cfg.chargeAt) { tag.textContent = tr('bt.low'); tag.className = 'tag warn'; }
    else if (B.charger) { tag.textContent = tr('bt.full'); tag.className = 'tag ok'; }
    else { tag.textContent = tr('bt.discharging'); tag.className = 'tag dim'; }

    $('enSoc').textContent = soc.toFixed(1);
    const eta = batteryEta(B);
    $('enEta').textContent = tr(eta.kind === 'full' ? 'en.toFull' : 'en.runtime', { t: fmtDuration(eta.s) });
    $('enSocBar').style.width = `${soc}%`;
    $('enSocBar').style.background = col;
    $('enMarkLow').style.left = `${S.cfg.chargeAt}%`;
    $('enMarkResume').style.left = `${S.cfg.resumeAt}%`;
    $('enMarkLow').title = tr('setup.chargeAt');
    $('enMarkResume').title = tr('setup.resumeAt');

    const usable = usableKwh(B);
    $('enSoh').textContent = `${B.soh.toFixed(3)} %`;
    $('enKwh').textContent = `${(usable * soc / 100).toFixed(2)} / ${usable.toFixed(2)} kWh`;
    $('enPower').textContent = B.charging ? `+${fmtW(B.netW)}` : `−${fmtW(B.drawW)}`;
    $('enCurrent').textContent = `${(B.netW / B.volt).toFixed(1)} A`;
    $('enAvg').textContent = fmtW(B.avgW);
    $('enEfc').textContent = B.efc.toFixed(3);
    $('enUsed').textContent = `${B.dischargedKwh.toFixed(3)} kWh`;
    $('enCharged').textContent = `${B.chargedKwh.toFixed(3)} kWh`;
    $('enCharges').textContent = String(A.charges);
    $('enChargeTime').textContent = fmtDuration(B.chargeTime);
    const done = A.queue.filter((t) => t.status === 'done');
    $('enPerTask').textContent = done.length ? `${(done.reduce((s, t) => s + (t.energy || 0), 0) / done.length).toFixed(3)} kWh` : '-';

    const btn = $('btnCharge');
    btn.disabled = !S.chargers.length || Boolean(A.charge) || (B.charger && soc >= 99.95);
    btn.textContent = tr(A.charge ? 'bt.goingBtn' : 'bt.goBtn');
}
