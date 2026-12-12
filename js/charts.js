// Chart kanvas ringan untuk laporan shift (tanpa library): batang bertumpuk, garis, heatmap.
// Spesifikasi tanda: garis 2px, ujung batang membulat 4px di sisi data, celah 2px antar segmen,
// grid & sumbu samar, legenda HTML di atas chart (teks memakai warna teks, bukan warna seri),
// tooltip hover pada setiap batang / crosshair pada garis.
const INK = '#d3d8de', INK2 = '#8a929c', GRID = 'rgba(255,255,255,0.07)', SURFACE = '#14171b';
const FONT = '11px "Segoe UI", system-ui, sans-serif';
const PAD = { l: 44, r: 12, t: 10, b: 26 };

let tip = null;
function tooltip() {
    if (!tip) {
        tip = document.createElement('div');
        tip.className = 'chart-tip';
        document.body.appendChild(tip);
    }
    return tip;
}
const hideTip = () => { if (tip) tip.style.display = 'none'; };
function showTip(e, html) {
    const t = tooltip();
    t.innerHTML = html;
    t.style.display = 'block';
    const w = t.offsetWidth, h = t.offsetHeight;
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + w > innerWidth - 8) x = e.clientX - w - 14;
    if (y + h > innerHeight - 8) y = e.clientY - h - 14;
    t.style.left = `${x}px`;
    t.style.top = `${y}px`;
}

// Siapkan kanvas seukuran lebar kontainernya (tinggi tetap), DPR-aware.
function setup(canvas, height) {
    const w = canvas.parentElement.clientWidth || 400, dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${height}px`;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(height * dpr);
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, height);
    g.font = FONT;
    return { g, w, h: height };
}

// Skala "rapi" untuk sumbu Y: kelipatan 1/2/5.
function niceMax(v, ticks = 4) {
    if (!(v > 0)) return { max: 1, step: 0.25 };
    const raw = v / ticks, p = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map((k) => k * p).find((s) => s >= raw);
    return { max: Math.ceil(v / step) * step, step };
}

function axes(g, w, h, max, step, fmt) {
    g.strokeStyle = GRID;
    g.lineWidth = 1;
    g.fillStyle = INK2;
    g.textAlign = 'right';
    g.textBaseline = 'middle';
    const H = h - PAD.t - PAD.b;
    for (let v = 0; v <= max + 1e-9; v += step) {
        const y = Math.round(PAD.t + H - (v / max) * H) + 0.5;
        g.beginPath(); g.moveTo(PAD.l, y); g.lineTo(w - PAD.r, y); g.stroke();
        g.fillText(fmt(v), PAD.l - 6, y);
    }
}

// Batang bertumpuk. opts: { categories[], series:[{label,color,values[]}], fmt(v), height, tipTitle(i) }
export function stackedBars(canvas, opts) {
    const { g, w, h } = setup(canvas, opts.height || 200);
    const n = opts.categories.length;
    const totals = opts.categories.map((_, i) => opts.series.reduce((m, s) => m + (s.values[i] || 0), 0));
    const { max, step } = niceMax(opts.yMax ?? Math.max(...totals, 0));
    const fmt = opts.fmt || ((v) => String(Math.round(v)));
    axes(g, w, h, max, step, opts.axisFmt || fmt);
    const H = h - PAD.t - PAD.b, W = w - PAD.l - PAD.r;
    const slot = W / Math.max(1, n), bw = Math.min(36, slot * 0.62);
    const rects = [];
    g.textAlign = 'center';
    g.textBaseline = 'top';
    for (let i = 0; i < n; i++) {
        const x = PAD.l + slot * i + (slot - bw) / 2;
        let y = PAD.t + H;
        const segs = opts.series.map((s) => ({ s, v: s.values[i] || 0 })).filter((q) => q.v > 0);
        segs.forEach((q, k) => {
            const sh = (q.v / max) * H;
            const top = k === segs.length - 1;
            const gap = k > 0 ? 2 : 0;                    // celah permukaan 2px antar segmen
            g.fillStyle = q.s.color;
            roundTop(g, x, y - sh, bw, Math.max(0, sh - gap), top ? Math.min(4, sh / 2) : 0);
            y -= sh;
        });
        rects.push({ x, w: bw, i });
        if (n <= 16 || i % Math.ceil(n / 16) === 0) { g.fillStyle = INK2; g.fillText(opts.categories[i], x + bw / 2, PAD.t + H + 6); }
    }
    canvas.onmousemove = (e) => {
        const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left;
        const hit = rects.find((q) => mx >= q.x - 4 && mx <= q.x + q.w + 4);
        if (!hit) { hideTip(); return; }
        const i = hit.i;
        showTip(e, `<b>${opts.tipTitle ? opts.tipTitle(i) : opts.categories[i]}</b>`
            + opts.series.map((s) => `<div class="row"><i style="background:${s.color}"></i><span>${s.label}</span><b>${fmt(s.values[i] || 0)}</b></div>`).join('')
            + (opts.series.length > 1 ? `<div class="row tot"><span>${opts.totalLabel || 'Total'}</span><b>${fmt(totals[i])}</b></div>` : ''));
    };
    canvas.onmouseleave = hideTip;
}

function roundTop(g, x, y, w, h, r) {
    if (h <= 0) return;
    g.beginPath();
    g.moveTo(x, y + h);
    g.lineTo(x, y + r);
    g.arcTo(x, y, x + r, y, r);
    g.lineTo(x + w - r, y);
    g.arcTo(x + w, y, x + w, y + r, r);
    g.lineTo(x + w, y + h);
    g.closePath();
    g.fill();
}

// Garis. opts: { x[] (detik), series:[{label,color,values[]}], fmt(v), xFmt(t), yMax, height }
export function lines(canvas, opts) {
    const { g, w, h } = setup(canvas, opts.height || 180);
    const n = opts.x.length;
    const all = opts.series.flatMap((s) => s.values);
    const { max, step } = niceMax(opts.yMax ?? Math.max(...all, 1));
    const fmt = opts.fmt || ((v) => String(Math.round(v)));
    axes(g, w, h, max, step, fmt);
    const H = h - PAD.t - PAD.b, W = w - PAD.l - PAD.r;
    const x0 = opts.x[0] ?? 0, x1 = Math.max(opts.x[n - 1] ?? 1, x0 + 1);
    const px = (t) => PAD.l + ((t - x0) / (x1 - x0)) * W, py = (v) => PAD.t + H - (v / max) * H;
    // label waktu di sumbu X (5 titik)
    g.fillStyle = INK2;
    g.textAlign = 'center';
    g.textBaseline = 'top';
    for (let k = 0; k <= 4; k++) { const t = x0 + (x1 - x0) * k / 4; g.fillText(opts.xFmt(t), Math.min(w - PAD.r - 14, Math.max(PAD.l + 14, px(t))), PAD.t + H + 6); }
    g.lineWidth = 2;
    g.lineJoin = 'round';
    for (const s of opts.series) {
        g.strokeStyle = s.color;
        g.beginPath();
        s.values.forEach((v, i) => (i ? g.lineTo(px(opts.x[i]), py(v)) : g.moveTo(px(opts.x[i]), py(v))));
        g.stroke();
    }
    // Hover: crosshair + titik + tooltip
    const base = g.getImageData(0, 0, canvas.width, canvas.height);
    canvas.onmousemove = (e) => {
        if (!n) return;
        const r = canvas.getBoundingClientRect(), mx = e.clientX - r.left;
        const t = x0 + ((mx - PAD.l) / W) * (x1 - x0);
        let i = 0;
        for (let k = 1; k < n; k++) if (Math.abs(opts.x[k] - t) < Math.abs(opts.x[i] - t)) i = k;
        g.putImageData(base, 0, 0);
        const X = px(opts.x[i]);
        g.strokeStyle = 'rgba(255,255,255,0.25)';
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(X, PAD.t); g.lineTo(X, PAD.t + H); g.stroke();
        for (const s of opts.series) {
            g.fillStyle = s.color;
            g.strokeStyle = SURFACE;
            g.lineWidth = 2;
            g.beginPath(); g.arc(X, py(s.values[i]), 4, 0, Math.PI * 2); g.fill(); g.stroke();
        }
        showTip(e, `<b>${opts.xFmt(opts.x[i])}</b>` + opts.series.map((s) => `<div class="row"><i style="background:${s.color}"></i><span>${s.label}</span><b>${fmt(s.values[i])}</b></div>`).join(''));
    };
    canvas.onmouseleave = () => { g.putImageData(base, 0, 0); hideTip(); };
}

// Heatmap lalu lintas di atas denah. heat: Float32Array (nx*nz), cells dalam meter; drawBase(g, toPx) menggambar denah.
// Skala sekuensial satu warna (biru), terang = sering dilalui.
const RAMP = ['#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3', '#9dc8f7', '#b6d5f8', '#cce3fd'];
export function heatmap(canvas, opts) {
    const { g, w } = setup(canvas, 10);
    const { AL, AW } = opts;
    const h = Math.round(w * AW / AL);
    const s2 = setup(canvas, Math.min(360, Math.max(140, h)));
    const sc = Math.min((s2.w - 16) / AL, (s2.h - 16) / AW);
    const ox = (s2.w - AL * sc) / 2, oy = (s2.h - AW * sc) / 2;
    const toPx = (x, z) => [ox + (x + AL / 2) * sc, oy + (z + AW / 2) * sc];
    opts.drawBase(s2.g, toPx, sc);
    const max = Math.max(...opts.heat, 1e-9);
    for (let j = 0; j < opts.nz; j++) {
        for (let i = 0; i < opts.nx; i++) {
            const v = opts.heat[j * opts.nx + i];
            if (v <= 0) continue;
            const k = Math.min(RAMP.length - 1, Math.floor(Math.sqrt(v / max) * RAMP.length));
            s2.g.fillStyle = RAMP[k];
            s2.g.globalAlpha = 0.85;
            const [x, y] = toPx(-AL / 2 + i * opts.res, -AW / 2 + j * opts.res);
            s2.g.fillRect(x, y, opts.res * sc + 0.5, opts.res * sc + 0.5);
        }
    }
    s2.g.globalAlpha = 1;
    canvas.onmousemove = (e) => {
        const r = canvas.getBoundingClientRect();
        const x = (e.clientX - r.left - ox) / sc - AL / 2, z = (e.clientY - r.top - oy) / sc - AW / 2;
        const i = Math.floor((x + AL / 2) / opts.res), j = Math.floor((z + AW / 2) / opts.res);
        if (i < 0 || j < 0 || i >= opts.nx || j >= opts.nz) { hideTip(); return; }
        showTip(e, opts.tip(x, z, opts.heat[j * opts.nx + i]));
    };
    canvas.onmouseleave = hideTip;
    void g;
}

export const RAMP_LEGEND = RAMP;
