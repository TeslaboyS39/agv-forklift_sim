// Halaman awal (seperti start screen aplikasi desktop): proyek baru, buka file, template bawaan,
// proyek terakhir (thumbnail + KPI run terakhir), dan About. Tidak ada login: data tetap di browser.
import { $ } from './utils.js';
import { tr, getLang } from './i18n.js';
import { listRecent, removeRecent, TEMPLATES } from './projects.js';
import { readSetupFile } from './scenario.js';

let opts = null;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function initWelcome(o) {
    opts = o;   // { hasSim, onNew, onTemplate, onOpenData, onRun, onResume }
    $('wlNew').addEventListener('click', () => opts.onNew());
    $('wlOpen').addEventListener('click', () => $('wlFile').click());
    $('wlResume').addEventListener('click', () => opts.onResume());
    $('wlFile').addEventListener('change', async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        const data = await readSetupFile(file);
        if (!data) { $('wlMsg').textContent = tr('sc.badFile'); return; }
        $('wlMsg').textContent = '';
        opts.onOpenData(data, data.name || file.name.replace(/\.json$/i, ''), null);
    });
    $('wlTemplates').addEventListener('click', (e) => {
        const b = e.target.closest('[data-tpl]');
        if (b) opts.onTemplate(TEMPLATES.find((t) => t.id === b.dataset.tpl));
    });
    $('wlRecent').addEventListener('click', (e) => {
        const card = e.target.closest('[data-pid]');
        if (!card) return;
        const p = listRecent().find((q) => q.id === card.dataset.pid);
        if (!p) { renderWelcome(); return; }
        if (e.target.closest('.wl-del')) { removeRecent(p.id); renderWelcome(); return; }
        if (e.target.closest('.wl-run')) { opts.onRun(p); return; }
        opts.onOpenData(p.data, p.name, p.id);
    });
    $('wlAboutBtn').addEventListener('click', () => {
        const a = $('wlAbout');
        a.hidden = !a.hidden;
        $('wlAboutBtn').classList.toggle('on', !a.hidden);
    });
}

export function showWelcome(show) {
    $('welcome').style.display = show ? 'flex' : 'none';
    if (show) renderWelcome();
}
export const welcomeOpen = () => $('welcome').style.display === 'flex';

// Ringkasan ukuran & armada dari data form.
function meta(d) {
    const f = (d && d.form) || {};
    const agv = +f.agvCount || 1;
    return `${f.areaLength}×${f.areaWidth} m · ${tr(agv > 1 ? 'wl.agvs' : 'wl.agv', { n: agv })} · ${tr(`fmt.${f.storageFormat || 'ground'}Short`)}`;
}

export function renderWelcome() {
    $('wlResume').style.display = opts && opts.hasSim() ? '' : 'none';
    $('wlTemplates').innerHTML = TEMPLATES.map((t) => `<button type="button" class="wl-tpl" data-tpl="${t.id}">`
        + `<b>${tr(`tpl.${t.id}`)}</b><span>${tr(`tpl.${t.id}Desc`)}</span></button>`).join('');
    const list = listRecent();
    const fmtDate = (s) => { try { return new Date(s).toLocaleString(getLang() === 'id' ? 'id-ID' : 'en-GB', { dateStyle: 'medium', timeStyle: 'short' }); } catch { return ''; } };
    $('wlRecent').innerHTML = list.length
        ? list.map((p) => {
            const k = p.kpi;
            return `<div class="wl-card" data-pid="${esc(p.id)}" tabindex="0" title="${tr('wl.openTip')}">`
                + `<div class="wl-thumb">${p.thumb ? `<img src="${p.thumb}" alt="">` : ''}`
                + `<button type="button" class="wl-run" title="${tr('wl.runTip')}"><svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z" class="fill"/></svg></button>`
                + `<button type="button" class="wl-del" title="${tr('wl.delTip')}">&times;</button></div>`
                + `<div class="wl-info"><b>${esc(p.name)}</b><span>${meta(p.data)}</span>`
                + `<span class="dim">${fmtDate(p.updated)}</span>`
                + (k ? `<span class="kpi">${tr('wl.kpi', { n: k.done, h: k.perHour.toFixed(1), u: Math.round(k.util * 100) })}</span>` : `<span class="dim">${tr('wl.noRun')}</span>`)
                + '</div></div>';
        }).join('')
        : `<div class="wl-empty">${tr('wl.empty')}</div>`;
}
